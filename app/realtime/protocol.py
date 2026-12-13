"""
What the server does with each frame. Shared by EVERY transport, so they behave exactly the same
and only the transport differs:
    protocol 1  routers/ws.py        (WebSocket: phone sends frames on the open socket)
    protocol 2  routers/stream.py    (SSE: server pushes) + POST /messages in routers/messages.py
    bonus       realtime/gateway.py  (raw TCP and raw UDP, for the UDP vs TCP comparison)
    bonus       realtime/webrtc.py   (the phone app's UDP option, over a WebRTC data channel)

The rule for "no message loss": the message is committed to the database BEFORE anyone is told
about it (ack to the sender, `message` to the other members). So a message is either saved, or
still in the sending phone's outbox to be resent. Never neither.

Owner: Yehia
"""
import logging
import time

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app import JWTtoken, models
from app.database import SessionLocal
from app.repository import group as group_repo
from app.repository import message as message_repo
from app.repository import user as user_repo
from app.schemas.message import MessageOut
from app.schemas.ws import (
    AckFrame, ByeFrame, EchoFrame, EchoReplyFrame, ErrorFrame, HelloFrame, MessageFrame,
    PingFrame, PongFrame, ReadFrame, ReadReceiptFrame, SendFrame, SyncBatchFrame, SyncFrame,
    TypingFrame, TypingNoticeFrame,
)

from .manager import BaseConnection, manager

log = logging.getLogger("chat.realtime")

# Most messages sent in one sync_batch. If a batch is full, has_more=True and the phone asks again.
SYNC_LIMIT = 500


class NotMemberError(Exception):
    """The user tried to send to / read a group they are not in."""


class BadReferenceError(Exception):
    """reply_to_id points at a message that is not in this chat (or cannot be reacted to)."""


# ---------------------------------------------------------------------------
# Login check for /ws, /stream and the raw TCP / UDP gateway
# ---------------------------------------------------------------------------

def user_id_from_token(token: str) -> int | None:
    """Return the user_id inside a valid JWT, or None if the token is missing, broken or expired.

    Browsers cannot add an Authorization header to a WebSocket or an EventSource, so /ws and
    /stream get the token from ?token= and check it here instead of using get_current_user.
    Raw TCP / UDP clients send it in their first `hello` frame.
    """
    if not token:
        return None
    with SessionLocal() as db:
        try:
            user = JWTtoken.verify_access_token(token, HTTPException(status_code=401), db)
        except (HTTPException, ValueError):
            return None
        return user.user_id


def save_last_seen(user_id: int) -> None:
    """Store when the user went offline. A failure here is logged, never allowed to break the
    disconnect cleanup."""
    try:
        with SessionLocal() as db:
            user_repo.update_last_seen(db, user_id)
    except Exception:
        log.exception("Could not update last_seen for user %s", user_id)


# ---------------------------------------------------------------------------
# Sending a message (used by every transport, and by POST /messages)
# ---------------------------------------------------------------------------

def save_message(db: Session, sender_id: int, group_id: int, client_msg_id: str, content: str,
                 kind: str = "text", reply_to_id: int | None = None,
                 protocol: str = "ws") -> tuple[models.Message, bool]:
    """Check membership (and the reply / reaction target), then save (and commit) the message.

    Returns (message, created). created=False means the phone RESENT a message we already have
    (same sender + client_msg_id): we return the original instead of storing a copy.
    """
    started = time.perf_counter()
    if not group_repo.is_member(db, group_id, sender_id):
        raise NotMemberError()
    if reply_to_id is not None:
        target = message_repo.get_in_group(db, group_id, reply_to_id)
        # You can reply to anything in the chat, but only react to real messages.
        if target is None or (kind == "reaction" and target.kind != "text"):
            raise BadReferenceError()
    manager.count_message_in(content, protocol)
    message, created = message_repo.create_message(
        db, sender_id, group_id, client_msg_id, content, kind=kind, reply_to_id=reply_to_id)
    save_ms = (time.perf_counter() - started) * 1000
    if created:
        manager.record_save(protocol, save_ms)
        manager.log("message", user_id=sender_id, group_id=group_id, protocol=protocol,
                    message_id=message.message_id, kind=kind, bytes=len(content.encode()),
                    e2e=content.startswith("e2e1:"), save_ms=round(save_ms, 2))
    else:
        manager.log("duplicate", user_id=sender_id, group_id=group_id, protocol=protocol,
                    message_id=message.message_id)
    return message, created


async def deliver_message(db: Session, message: models.Message, also_to: tuple[int, ...] = ()) -> int:
    """Push a newly saved message to every online connection of every member, the sender's own
    devices included (each phone matches its own message by client_msg_id).
    Offline members get it later, when their phone connects and syncs.
    also_to: extra users who should see it although they are not members any more
    (someone who was just removed sees "Alice removed you")."""
    started = time.perf_counter()
    frame = MessageFrame(message=MessageOut.model_validate(message))
    users = set(group_repo.member_ids(db, message.group_id)) | set(also_to)
    sent = await manager.send_to_users(users, frame)
    manager.fanout_ms.append((time.perf_counter() - started) * 1000)
    return sent


async def deliver_system_event(db: Session, group_id: int, actor_id: int, event: dict,
                               also_to: tuple[int, ...] = ()) -> models.Message:
    """Store a system line ("Alice added Bob") and push it to everyone concerned."""
    message = message_repo.create_system_message(db, group_id, actor_id, event)
    manager.log("group", user_id=actor_id, group_id=group_id, event=event.get("event"))
    await deliver_message(db, message, also_to=also_to)
    return message


# ---------------------------------------------------------------------------
# Read receipts and typing: passed on to the other members, live
# ---------------------------------------------------------------------------

async def mark_read_and_tell(db: Session, group_id: int, user_id: int, message_id: int,
                             reply_to: BaseConnection | None = None) -> None:
    """Save "user read up to message_id" and, if it moved, tell every member's phones.
    The sender's ticks turn blue right away; the reader's OTHER phones clear their badge.
    Over the app's UDP option a `read` can be lost, so the phone resends it until it hears its own
    receipt back: when nothing moved (a resend), that phone alone still gets the receipt."""
    if not group_repo.is_member(db, group_id, user_id):
        raise NotMemberError()
    manager.reads_in += 1
    frame = ReadReceiptFrame(group_id=group_id, user_id=user_id, message_id=message_id)
    if message_repo.mark_read(db, group_id, user_id, message_id):
        await manager.send_to_users(group_repo.member_ids(db, group_id), frame)
    elif reply_to is not None and reply_to.protocol == "rtc":
        await manager.send_to_connection(reply_to, frame)


async def tell_typing(db: Session, group_id: int, user_id: int) -> None:
    """Show "… is typing" on the other members' phones. Never stored."""
    if not group_repo.is_member(db, group_id, user_id):
        raise NotMemberError()
    manager.typing_in += 1
    frame = TypingNoticeFrame(group_id=group_id, user_id=user_id)
    others = [uid for uid in group_repo.member_ids(db, group_id) if uid != user_id]
    await manager.send_to_users(others, frame)


# ---------------------------------------------------------------------------
# Sync: catching up after being offline
# ---------------------------------------------------------------------------

async def send_sync(conn: BaseConnection, after_id: int) -> tuple[int, bool]:
    """Send one sync_batch with the user's messages newer than after_id (in ALL their chats).

    Returns (last message_id sent, has_more). message_id only grows, so "everything after id N"
    is exact, unlike timestamps (phone clocks differ, two messages can share a millisecond).
    """
    with SessionLocal() as db:
        rows = message_repo.get_after_for_user(db, conn.user_id, after_id, limit=SYNC_LIMIT)
        messages = [MessageOut.model_validate(m) for m in rows]
    has_more = len(messages) == SYNC_LIMIT
    await manager.send_to_connection(conn, SyncBatchFrame(messages=messages, has_more=has_more))
    if messages:
        manager.log("sync", user_id=conn.user_id, protocol=conn.protocol, count=len(messages),
                    after_id=after_id)
    last_id = messages[-1].message_id if messages else after_id
    return last_id, has_more


# ---------------------------------------------------------------------------
# One incoming frame (any transport except the SSE stream, which only sends)
# ---------------------------------------------------------------------------

async def handle_frame(conn: BaseConnection, frame) -> None:
    """Do what one (already validated) frame asks. Any problem becomes an `error` frame for this
    phone only: the socket stays open and no other phone is affected."""
    client_msg_id = frame.client_msg_id if isinstance(frame, SendFrame) else None
    try:
        match frame:
            case PingFrame():
                await manager.send_to_connection(conn, PongFrame())
            case EchoFrame():
                await manager.send_to_connection(conn, EchoReplyFrame(
                    seq=frame.seq, payload=frame.payload, server_time=time.time()))
            case SendFrame():
                await _handle_send(conn, frame)
            case SyncFrame():
                await send_sync(conn, frame.after_id)
            case ReadFrame():
                with SessionLocal() as db:
                    await mark_read_and_tell(db, frame.group_id, conn.user_id, frame.message_id, reply_to=conn)
            case TypingFrame():
                with SessionLocal() as db:
                    await tell_typing(db, frame.group_id, conn.user_id)
            case HelloFrame() | ByeFrame():
                pass  # only meaningful on raw TCP / UDP, which handle them before calling this
    except NotMemberError:
        await manager.send_to_connection(conn, ErrorFrame(
            code="not_member", detail="You are not a member of this chat",
            client_msg_id=client_msg_id))
    except BadReferenceError:
        await manager.send_to_connection(conn, ErrorFrame(
            code="bad_reference", detail="That message is not in this chat",
            client_msg_id=client_msg_id))
    except Exception:
        log.exception("Failed to handle a %s frame from user %s", frame.type, conn.user_id)
        manager.log("error", user_id=conn.user_id, protocol=conn.protocol, frame=frame.type)
        await manager.send_to_connection(conn, ErrorFrame(
            code="server_error", detail="The server could not handle this frame",
            client_msg_id=client_msg_id))


async def _handle_send(conn: BaseConnection, frame: SendFrame) -> None:
    with SessionLocal() as db:
        message, created = save_message(db, conn.user_id, frame.group_id, frame.client_msg_id,
                                        frame.content, kind=frame.kind,
                                        reply_to_id=frame.reply_to_id, protocol=conn.protocol)
        # 1. Saved -> ack the sender first (the phone turns the message from "sending" to "sent").
        await manager.send_to_connection(conn, AckFrame(
            client_msg_id=message.client_msg_id,
            message_id=message.message_id,
            time_sent=message.time_sent,
        ))
        # 2. Then fan out. A resent duplicate was already delivered the first time, so skip it.
        if created:
            await deliver_message(db, message)
