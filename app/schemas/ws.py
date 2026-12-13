"""
The real-time protocol: every frame is one JSON object with a "type".

The SAME frames travel over every transport, only the wrapping differs:
    WebSocket  (protocol 1)  one frame per WebSocket text message          routers/ws.py
    SSE        (protocol 2)  server -> phone as `event:` / `data:` lines    routers/stream.py
    raw TCP    (bonus)       one frame per line ("\\n" ends a frame)         realtime/gateway.py
    raw UDP    (bonus)       one frame per datagram                         realtime/gateway.py

Phone -> server : send, sync, read, typing, ping, echo   (+ hello / bye on raw TCP and UDP)
Server -> phone : ack, message, sync_batch, presence, read, typing, error, pong, echo, welcome

How to use (routers/ws.py does exactly this):

    raw = await websocket.receive_text()
    try:
        frame = parse_client_frame(raw)
    except ValidationError as e:
        ...send ErrorFrame(code="invalid_frame") and keep going...
    await protocol.handle_frame(conn, frame)

Owner: Yehia
"""
from datetime import datetime
from typing import Annotated, Literal, Union

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, model_validator

from .message import ClientKind, ClientMsgId, Id, MessageContent, MessageOut, check_reaction_target

# Largest payload an `echo` frame may carry (benchmarks send different sizes).
# A UDP datagram holds at most 65,507 bytes, so stay below that with the JSON around it.
MAX_ECHO_PAYLOAD = 60_000


# ---------------------------------------------------------------------------
# Phone -> server
# ---------------------------------------------------------------------------

class ClientFrame(BaseModel):
    # Reject unknown fields, so a typo like "groupId" fails loudly instead of being ignored.
    model_config = ConfigDict(extra="forbid")


class SendFrame(ClientFrame):
    """A new message. The server answers with `ack` once it is saved.
    kind="reaction": content is one emoji (or "-" = remove), reply_to_id is the message."""
    type: Literal["send"]
    client_msg_id: ClientMsgId
    group_id: Id
    content: MessageContent
    sent_at: datetime | None = None  # phone's clock when "send" was pressed (latency metric)
    kind: ClientKind = "text"
    reply_to_id: Id | None = None

    @model_validator(mode="after")
    def _reaction_needs_target(self):
        check_reaction_target(self.kind, self.reply_to_id)
        return self


class SyncFrame(ClientFrame):
    """Send me every message newer than after_id (0 = everything, e.g. on a new device)."""
    type: Literal["sync"]
    after_id: Annotated[int, Field(ge=0)] = 0


class ReadFrame(ClientFrame):
    """I have read up to message_id in this group. The other members are told (blue ticks)."""
    type: Literal["read"]
    group_id: Id
    message_id: Id


class TypingFrame(ClientFrame):
    """I am typing in this group. Phones send it every few seconds while the user types;
    it is never stored, only passed on to the other members who are online."""
    type: Literal["typing"]
    group_id: Id


class PingFrame(ClientFrame):
    """Keep-alive. The server answers with `pong`."""
    type: Literal["ping"]


class EchoFrame(ClientFrame):
    """Benchmark only: the server sends the same seq + payload straight back. Nothing is stored.
    Used by tools/relay_cli.py to compare UDP, TCP and WebSocket with the same bytes."""
    type: Literal["echo"]
    seq: Annotated[int, Field(ge=0)]
    payload: Annotated[str, Field(max_length=MAX_ECHO_PAYLOAD)] = ""


class HelloFrame(ClientFrame):
    """Raw TCP / UDP only: the first frame, carrying the login token. (A WebSocket gets the token
    in its URL instead, because there is no HTTP request to put it in on raw sockets.)"""
    type: Literal["hello"]
    token: Annotated[str, Field(min_length=1, max_length=2000)]


class ByeFrame(ClientFrame):
    """Raw UDP: "I am leaving". UDP has no connection to close, so without this the server only
    notices a client is gone when it stops pinging (see UDP_IDLE_SECONDS in gateway.py)."""
    type: Literal["bye"]


AnyClientFrameType = Union[
    SendFrame, SyncFrame, ReadFrame, TypingFrame, PingFrame, EchoFrame, HelloFrame, ByeFrame,
]

# Pydantic picks the right class by looking at "type" first.
AnyClientFrame = Annotated[AnyClientFrameType, Field(discriminator="type")]
_client_frame_adapter = TypeAdapter(AnyClientFrame)


def parse_client_frame(raw: str | bytes) -> AnyClientFrameType:
    """Turn the raw JSON text from the socket into a frame object.

    Raises pydantic.ValidationError if the JSON is broken, "type" is unknown,
    or a field is missing / wrong.
    """
    return _client_frame_adapter.validate_json(raw)


# ---------------------------------------------------------------------------
# Server -> phone
# (each has its "type" filled in already, so you only pass the other fields)
# ---------------------------------------------------------------------------

class AckFrame(BaseModel):
    """Your message is saved. The phone matches it by client_msg_id and marks it "sent"."""
    type: Literal["ack"] = "ack"
    client_msg_id: str
    message_id: int
    time_sent: datetime


class MessageFrame(BaseModel):
    """A new message in one of your chats (text, reaction or system event)."""
    type: Literal["message"] = "message"
    message: MessageOut


class SyncBatchFrame(BaseModel):
    """Catch-up after (re)connecting. If has_more, send `sync` again with the last id."""
    type: Literal["sync_batch"] = "sync_batch"
    messages: list[MessageOut]
    has_more: bool


class PresenceFrame(BaseModel):
    """Someone came online or went offline."""
    type: Literal["presence"] = "presence"
    user_id: int
    online: bool


class ReadReceiptFrame(BaseModel):
    """user_id has read up to message_id in group_id. Sent to every member (the reader's other
    phones too, so their unread badges clear as well)."""
    type: Literal["read"] = "read"
    group_id: int
    user_id: int
    message_id: int


class TypingNoticeFrame(BaseModel):
    """user_id is typing in group_id. Phones show it for a few seconds unless it is repeated."""
    type: Literal["typing"] = "typing"
    group_id: int
    user_id: int


ErrorCode = Literal[
    "invalid_frame",      # broken JSON, unknown type, missing or wrong field
    "not_member",         # tried to send to / read a group you are not in
    "bad_reference",      # reply_to_id is not a message in this chat (or not one you can react to)
    "not_authenticated",  # raw TCP / UDP: the first frame was not a valid `hello`
    "server_error",       # something failed on our side (e.g. database down)
]


class ErrorFrame(BaseModel):
    """Something was rejected. client_msg_id is set when it was a `send`."""
    type: Literal["error"] = "error"
    code: ErrorCode
    detail: str
    client_msg_id: str | None = None


class PongFrame(BaseModel):
    type: Literal["pong"] = "pong"


class EchoReplyFrame(BaseModel):
    """Answer to `echo`: the same seq and payload, plus the server's clock."""
    type: Literal["echo"] = "echo"
    seq: int
    payload: str
    server_time: float


class WelcomeFrame(BaseModel):
    """Raw TCP / UDP: the `hello` was accepted. From now on this socket / address is user_id."""
    type: Literal["welcome"] = "welcome"
    user_id: int
    transport: str


ServerFrame = (AckFrame | MessageFrame | SyncBatchFrame | PresenceFrame | ReadReceiptFrame
               | TypingNoticeFrame | ErrorFrame | PongFrame | EchoReplyFrame | WelcomeFrame)


# ---------------------------------------------------------------------------
# Protocol 2 (SSE) helper
# ---------------------------------------------------------------------------

def sse_event(frame: ServerFrame) -> str:
    """Format a server frame as one Server-Sent Event, ready to yield from a StreamingResponse.

        event: message
        data: {"type": "message", "message": {...}}
        <blank line>
    """
    return f"event: {frame.type}\ndata: {frame.model_dump_json()}\n\n"
