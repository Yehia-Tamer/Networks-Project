"""
Bonus: the chat protocol over RAW TCP and RAW UDP, for the UDP vs TCP comparison.

Phone browsers can only speak HTTP and WebSocket (both on TCP), so they cannot send a UDP packet.
This module opens two extra ports on the laptop that speak the SAME JSON frames as /ws, without
HTTP or WebSocket around them:

    TCP  port RAW_PORT (default 9000)   one JSON frame per line, ending in "\\n"
    UDP  port RAW_PORT (default 9000)   one JSON frame per datagram

(TCP 9000 and UDP 9000 are different ports: the transport protocol is part of the address.)

A terminal client (tools/relay_cli.py) logs in over REST, then talks to these ports. Its messages
are saved and fanned out exactly like a phone's (realtime/protocol.py), so a message typed in the
terminal over UDP appears live on the phones, and the metrics page shows UDP/TCP traffic.

What each transport gives us, and what we had to add for UDP:
    TCP  connection, ordering, retransmission and "is the other side gone?" come from the kernel.
         First line must be {"type": "hello", "token": ...}; we answer `welcome`.
    UDP  no connection: we remember each client by its (ip, port) after a valid `hello`.
         No "closed" event: a client that sends nothing for UDP_IDLE_SECONDS is dropped
         (clients ping every 10 s), or it says `bye`.
         No retransmission: the CLIENT resends a `send` until it gets the `ack`; our unique
         (sender_id, client_msg_id) key already turns resends into no-ops, so no duplicates.
         Datagram size: a sync_batch is cut to fit one Wi-Fi frame (MAX_SYNC_DATAGRAM); the client
         asks again for the rest, so a lost datagram is just asked for again.

Set RAW_PORT=off in .env to not open these ports.

Owner: Yehia
"""
import asyncio
import json
import logging
import os
import time

from pydantic import ValidationError

from app.schemas.ws import (
    ByeFrame, ErrorFrame, HelloFrame, ServerFrame, SyncBatchFrame, WelcomeFrame, parse_client_frame,
)

from . import protocol
from .manager import BaseConnection, manager

log = logging.getLogger("chat.gateway")

UDP_IDLE_SECONDS = 45        # no datagram for this long = the client is gone
HELLO_TIMEOUT_SECONDS = 10   # a TCP client must say hello this quickly
MAX_TCP_LINE = 128 * 1024    # longest frame we read from TCP
# Keep each sync datagram inside one Wi-Fi frame: 1500 MTU - 20 (IPv4) - 8 (UDP) = 1472 bytes.
# Bigger datagrams are split into IP fragments, and losing any fragment loses the whole datagram.
MAX_SYNC_DATAGRAM = 1400


def raw_port() -> int | None:
    """The port from .env, or None when the gateway is switched off."""
    value = os.getenv("RAW_PORT", "9000").strip().lower()
    if value in ("", "0", "off", "false", "no"):
        return None
    return int(value)


# ---------------------------------------------------------------------------
# The two connection kinds (same send() as WebSocket / SSE, see manager.py)
# ---------------------------------------------------------------------------

def fit_sync_batch(frame: ServerFrame, limit: int) -> ServerFrame:
    """A sync_batch can hold 500 messages: far too big for one datagram. Keep only as many as
    fit in `limit` bytes and say has_more, so the client asks for the next part.
    Used by raw UDP here and by the in-app UDP option (realtime/webrtc.py)."""
    if not isinstance(frame, SyncBatchFrame) or len(frame.model_dump_json()) <= limit:
        return frame
    kept = []
    for message in frame.messages:
        trial = SyncBatchFrame(messages=[*kept, message], has_more=True)
        if kept and len(trial.model_dump_json()) > limit:
            break
        kept.append(message)  # always at least one, even if that one alone is big
    return SyncBatchFrame(messages=kept, has_more=True)


class TCPConnection(BaseConnection):
    protocol = "tcp"

    def __init__(self, writer: asyncio.StreamWriter, user_id: int, peer: str):
        super().__init__(user_id, peer)
        self.writer = writer

    async def send(self, frame: ServerFrame) -> int:
        data = (frame.model_dump_json() + "\n").encode()
        self.writer.write(data)
        await self.writer.drain()  # waits if the phone is slow to read (TCP flow control)
        return len(data)


class UDPConnection(BaseConnection):
    protocol = "udp"

    def __init__(self, transport: asyncio.DatagramTransport, addr, user_id: int):
        super().__init__(user_id, f"{addr[0]}:{addr[1]}")
        self.transport = transport
        self.addr = addr

    def prepare(self, frame: ServerFrame) -> ServerFrame:
        return fit_sync_batch(frame, MAX_SYNC_DATAGRAM)

    async def send(self, frame: ServerFrame) -> int:
        data = frame.model_dump_json().encode()
        self.transport.sendto(data, self.addr)  # fire and forget: UDP never says if it arrived
        return len(data)


# ---------------------------------------------------------------------------
# Shared: what to do once a client is logged in (also used by realtime/webrtc.py)
# ---------------------------------------------------------------------------

async def register_connection(conn: BaseConnection) -> None:
    if manager.connect(conn):
        await manager.broadcast_presence(conn.user_id, online=True)
    await manager.send_to_connection(conn, WelcomeFrame(user_id=conn.user_id, transport=conn.protocol))
    await manager.send_presence_snapshot(conn)


async def unregister_connection(conn: BaseConnection) -> None:
    if manager.disconnect(conn):
        protocol.save_last_seen(conn.user_id)
        await manager.broadcast_presence(conn.user_id, online=False)


async def handle_raw_frame(conn: BaseConnection, raw: bytes | str) -> None:
    """One frame from a logged-in TCP / UDP client: count it, check it, handle it."""
    manager.count_frame_in(raw, conn)
    try:
        frame = parse_client_frame(raw)
    except ValidationError as e:
        await manager.send_to_connection(conn, ErrorFrame(
            code="invalid_frame", detail=str(e.errors(include_url=False)[:3])))
        return
    await protocol.handle_frame(conn, frame)


# ---------------------------------------------------------------------------
# TCP
# ---------------------------------------------------------------------------

async def handle_tcp_client(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    host, port = writer.get_extra_info("peername")[:2]
    peer = f"{host}:{port}"
    conn = None
    try:
        # 1. The first line must be a valid hello.
        first = await asyncio.wait_for(reader.readline(), HELLO_TIMEOUT_SECONDS)
        user_id = _user_from_hello(first)
        if user_id is None:
            writer.write((ErrorFrame(code="not_authenticated",
                                     detail='Send {"type":"hello","token":"<jwt>"} first')
                          .model_dump_json() + "\n").encode())
            await writer.drain()
            return
        conn = TCPConnection(writer, user_id, peer)
        manager.count_frame_in(first, conn)
        await register_connection(conn)

        # 2. One frame per line until the client closes the connection.
        while line := await reader.readline():
            if line.strip():
                await handle_raw_frame(conn, line)
    except (asyncio.TimeoutError, asyncio.IncompleteReadError, ConnectionError, ValueError):
        pass  # gone, too slow to say hello, or a line longer than MAX_TCP_LINE
    finally:
        if conn is not None:
            await unregister_connection(conn)
        writer.close()


# ---------------------------------------------------------------------------
# UDP
# ---------------------------------------------------------------------------

class UDPGateway(asyncio.DatagramProtocol):
    """One object receives every datagram on the UDP port; we tell clients apart by address."""

    def __init__(self):
        self.transport: asyncio.DatagramTransport | None = None
        self.sessions: dict[tuple, UDPConnection] = {}
        self.datagrams_in = 0
        self.invalid = 0          # not JSON / not a known frame
        self.unauthenticated = 0  # a frame from an address that never said hello
        self.expired = 0          # sessions dropped for being silent too long

    def connection_made(self, transport):
        self.transport = transport

    def datagram_received(self, data: bytes, addr):
        # Called by the event loop for every datagram, and it cannot await: start a task.
        self.datagrams_in += 1
        manager.run_in_background(self._on_datagram(data, addr))

    async def _on_datagram(self, data: bytes, addr) -> None:
        conn = self.sessions.get(addr)
        try:
            frame = parse_client_frame(data)
        except ValidationError:
            self.invalid += 1
            if conn is not None:
                await handle_raw_frame(conn, data)  # counts it and answers invalid_frame
            return

        if isinstance(frame, HelloFrame):
            user_id = protocol.user_id_from_token(frame.token)
            if user_id is None:
                self._reply(addr, ErrorFrame(code="not_authenticated", detail="Bad or expired token"))
                return
            if conn is not None and conn.user_id != user_id:
                await self._drop(addr)  # same address, different account: start over
                conn = None
            if conn is None:
                conn = self.sessions[addr] = UDPConnection(self.transport, addr, user_id)
                manager.count_frame_in(data, conn)
                await register_connection(conn)
            else:
                manager.count_frame_in(data, conn)  # a repeated hello (the welcome was lost)
                await manager.send_to_connection(conn, WelcomeFrame(user_id=user_id, transport="udp"))
            return

        if conn is None:
            self.unauthenticated += 1
            self._reply(addr, ErrorFrame(code="not_authenticated",
                                         detail='Send {"type":"hello","token":"<jwt>"} first'))
            return

        if isinstance(frame, ByeFrame):
            manager.count_frame_in(data, conn)
            await self._drop(addr)
            return

        await handle_raw_frame(conn, data)

    def _reply(self, addr, frame: ServerFrame) -> None:
        """Answer an address that is not logged in (so it is not counted under any user)."""
        if self.transport is not None:
            self.transport.sendto(frame.model_dump_json().encode(), addr)

    async def _drop(self, addr) -> None:
        conn = self.sessions.pop(addr, None)
        if conn is not None:
            await unregister_connection(conn)

    async def expire_idle_forever(self, every: float = 5.0) -> None:
        """UDP never tells us a client left. Drop sessions that have been silent too long."""
        while True:
            await asyncio.sleep(every)
            now = time.time()
            for addr, conn in list(self.sessions.items()):
                if now - conn.last_heard > UDP_IDLE_SECONDS:
                    self.expired += 1
                    manager.log("udp_timeout", user_id=conn.user_id, peer=conn.peer)
                    await self._drop(addr)

    def stats(self) -> dict:
        return {"udp_sessions": len(self.sessions), "udp_datagrams_in": self.datagrams_in,
                "udp_invalid": self.invalid, "udp_unauthenticated": self.unauthenticated,
                "udp_expired": self.expired}


def _user_from_hello(raw: bytes) -> int | None:
    try:
        frame = parse_client_frame(raw)
    except ValidationError:
        return None
    if not isinstance(frame, HelloFrame):
        return None
    return protocol.user_id_from_token(frame.token)


# ---------------------------------------------------------------------------
# Start / stop (called from app/main.py on startup and shutdown)
# ---------------------------------------------------------------------------

class Gateway:
    def __init__(self):
        self.port: int | None = None
        self.tcp_server: asyncio.base_events.Server | None = None
        self.udp: UDPGateway | None = None
        self.udp_transport = None
        self._reaper: asyncio.Task | None = None
        self.error = ""

    async def start(self, host: str = "0.0.0.0", port: int | None = None) -> None:
        port = raw_port() if port is None else port
        if port is None:
            return
        loop = asyncio.get_running_loop()
        try:
            self.tcp_server = await asyncio.start_server(handle_tcp_client, host, port, limit=MAX_TCP_LINE)
            self.udp_transport, self.udp = await loop.create_datagram_endpoint(
                UDPGateway, local_addr=(host, self.tcp_server.sockets[0].getsockname()[1]))
        except OSError as e:
            # Port taken (a second server running?): the chat still works without the bonus ports.
            self.error = str(e)
            log.warning("Raw TCP/UDP gateway not started: %s", e)
            await self.stop()
            return
        self.port = self.tcp_server.sockets[0].getsockname()[1]
        self._reaper = loop.create_task(self.udp.expire_idle_forever())
        log.info("Raw gateway listening on TCP %s and UDP %s", self.port, self.port)

    async def stop(self) -> None:
        if self._reaper:
            self._reaper.cancel()
        if self.udp_transport:
            self.udp_transport.close()
        if self.tcp_server:
            self.tcp_server.close()
        self.tcp_server = self.udp_transport = self._reaper = None

    def stats(self) -> dict:
        return {"enabled": self.port is not None, "port": self.port, "error": self.error,
                **(self.udp.stats() if self.udp else {})}


gateway = Gateway()
