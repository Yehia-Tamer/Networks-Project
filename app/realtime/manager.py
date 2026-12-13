"""
ConnectionManager: keeps every open connection in memory, per user, and counts traffic.

One user can have several connections at once (two phones, or two browser tabs), so we keep
    user_id -> set of connections
A connection is one of four kinds, and all of them have the same `send(frame)` method, so the rest
of the code never needs to know which transport a phone is using:
    "ws"   WebSocket        protocol 1                      (here)
    "sse"  Server-Sent Events + HTTP POST, protocol 2       (here)
    "tcp"  raw TCP socket, bonus UDP-vs-TCP comparison      (realtime/gateway.py)
    "udp"  raw UDP datagrams, bonus UDP-vs-TCP comparison   (realtime/gateway.py)
    "rtc"  UDP from the phone app, over a WebRTC data channel (realtime/webrtc.py)

Everything is in memory, so run uvicorn with ONE worker: a second worker would have its own
manager and would not know about phones connected to the first one.

The counters, recent events and timing samples kept here are what GET /metrics shows.

Owner: Yehia
"""
import asyncio
import itertools
import statistics
import time
from collections import defaultdict, deque

from fastapi import WebSocket

from app.schemas.ws import PresenceFrame, ServerFrame, sse_event

PROTOCOLS = ("ws", "sse", "tcp", "udp", "rtc")
EVENT_LOG_SIZE = 300        # newest events kept for the metrics page's live feed
TIMING_SAMPLES = 500        # newest "time to save" samples kept, per protocol
SERIES_SECONDS = 120        # the metrics charts show the last 2 minutes, one point per second

_connection_ids = itertools.count(1)


# ---------------------------------------------------------------------------
# The kinds of connection
# ---------------------------------------------------------------------------

class BaseConnection:
    """What every connection has: who it is, where it comes from and how much it carried."""
    protocol = "?"

    def __init__(self, user_id: int, peer: str = ""):
        self.id = next(_connection_ids)    # stable id for the metrics page
        self.user_id = user_id
        self.peer = peer                   # "ip:port" of the phone
        self.connected_at = time.time()
        self.last_activity = self.connected_at   # anything sent or received
        self.last_heard = self.connected_at      # last frame FROM the phone (UDP idle timeout)
        self.frames_in = 0
        self.frames_out = 0
        self.bytes_in = 0
        self.bytes_out = 0

    def prepare(self, frame: ServerFrame) -> ServerFrame:
        """Last chance to change a frame before it is sent (UDP uses it to make it fit a datagram)."""
        return frame

    async def send(self, frame: ServerFrame) -> int:
        """Send one frame and return how many bytes went out."""
        raise NotImplementedError

    def info(self) -> dict:
        now = time.time()
        return {
            "id": self.id,
            "user_id": self.user_id,
            "protocol": self.protocol,
            "peer": self.peer,
            "connected_for": round(now - self.connected_at, 1),
            "idle_for": round(now - self.last_activity, 1),
            "frames_in": self.frames_in,
            "frames_out": self.frames_out,
            "bytes_in": self.bytes_in,
            "bytes_out": self.bytes_out,
        }


def peer_of(client) -> str:
    """Starlette's request.client / websocket.client -> "ip:port"."""
    return f"{client.host}:{client.port}" if client else ""


class WebSocketConnection(BaseConnection):
    """Protocol 1: frames go out as JSON text on the open WebSocket."""
    protocol = "ws"

    def __init__(self, websocket: WebSocket, user_id: int):
        super().__init__(user_id, peer_of(websocket.client))
        self.websocket = websocket

    async def send(self, frame: ServerFrame) -> int:
        text = frame.model_dump_json()
        await self.websocket.send_text(text)
        return len(text.encode())


class SSEConnection(BaseConnection):
    """Protocol 2: frames are put in a queue; routers/stream.py takes them out and writes them
    to the open HTTP response as Server-Sent Events."""
    protocol = "sse"

    def __init__(self, user_id: int, peer: str = ""):
        super().__init__(user_id, peer)
        self.queue: asyncio.Queue[str] = asyncio.Queue()

    async def send(self, frame: ServerFrame) -> int:
        text = sse_event(frame)
        self.queue.put_nowait(text)
        return len(text.encode())


# ---------------------------------------------------------------------------
# The manager
# ---------------------------------------------------------------------------

class ConnectionManager:
    def __init__(self):
        self.connections: dict[int, set[BaseConnection]] = defaultdict(set)

        # Counters read by GET /metrics. "in" = phone -> server, "out" = server -> phone.
        self.started_at = time.time()
        self.messages_in = 0      # chat messages received (any transport)
        self.messages_out = 0     # chat messages delivered to a phone (one per receiving connection)
        self.frames_in = 0        # every frame received
        self.frames_out = 0       # every frame / event sent
        self.bytes_in = 0
        self.bytes_out = 0
        self.encrypted_in = 0     # messages whose content was end-to-end encrypted ("e2e1:...")
        self.encrypted_bytes = 0  # content bytes of those messages
        self.plain_bytes = 0      # content bytes of the plain-text ones
        self.typing_in = 0
        self.reads_in = 0
        self.errors_out = 0
        self.connections_total = 0
        self.connections_peak = 0
        # The same totals split by transport: {"ws": {...}, "sse": {...}, ...}
        self.by_protocol = {p: {"messages_in": 0, "frames_in": 0, "frames_out": 0,
                                "bytes_in": 0, "bytes_out": 0} for p in PROTOCOLS}

        # Time from "message arrived" to "committed to the database", and the fan-out after it.
        self.save_ms: dict[str, deque] = {p: deque(maxlen=TIMING_SAMPLES) for p in PROTOCOLS}
        self.fanout_ms: deque = deque(maxlen=TIMING_SAMPLES)

        # Live feed for the metrics page: newest last. Each event has a growing id so the page can
        # ask "what happened after event N".
        self.events: deque = deque(maxlen=EVENT_LOG_SIZE)
        self._event_ids = itertools.count(1)

        # One point per second for the charts (filled by sample_forever()).
        self.series: deque = deque(maxlen=SERIES_SECONDS)

        # Background tasks we started (kept so Python does not garbage-collect them early).
        self._tasks: set[asyncio.Task] = set()

    # ----- connect / disconnect ------------------------------------------------

    def connect(self, conn: BaseConnection) -> bool:
        """Register a connection. Returns True if this user just came online
        (it is their first open connection)."""
        first = len(self.connections[conn.user_id]) == 0
        self.connections[conn.user_id].add(conn)
        self.connections_total += 1
        self.connections_peak = max(self.connections_peak, self.connection_count())
        self.log("connect", user_id=conn.user_id, protocol=conn.protocol, peer=conn.peer)
        return first

    def disconnect(self, conn: BaseConnection) -> bool:
        """Remove ONLY this one connection; every other phone keeps working.
        Returns True if this user just went offline (it was their last connection)."""
        conns = self.connections.get(conn.user_id)
        if not conns or conn not in conns:
            return False
        conns.discard(conn)
        self.log("disconnect", user_id=conn.user_id, protocol=conn.protocol, peer=conn.peer,
                 seconds=round(time.time() - conn.connected_at, 1))
        if conns:
            return False
        del self.connections[conn.user_id]
        return True

    def is_online(self, user_id: int) -> bool:
        return user_id in self.connections

    def online_user_ids(self) -> list[int]:
        return list(self.connections.keys())

    def all_connections(self) -> list[BaseConnection]:
        return [c for conns in self.connections.values() for c in conns]

    def connection_count(self) -> int:
        return sum(len(c) for c in self.connections.values())

    # ----- sending ---------------------------------------------------------------

    async def send_to_user(self, user_id: int, frame: ServerFrame, *, skip=None) -> int:
        """Send a frame to every open connection of one user (all their phones / tabs).
        Returns how many connections it went to."""
        sent = 0
        # list(...) copies the set, because a failed connection is removed while we loop.
        for conn in list(self.connections.get(user_id, ())):
            if conn is not skip and await self.send_to_connection(conn, frame):
                sent += 1
        return sent

    async def send_to_users(self, user_ids, frame: ServerFrame, *, skip=None) -> int:
        """Send a frame to several users, e.g. every member of a group.
        Members who are offline are simply skipped: they get it later through sync."""
        sent = 0
        for user_id in user_ids:
            sent += await self.send_to_user(user_id, frame, skip=skip)
        return sent

    async def send_to_connection(self, conn: BaseConnection, frame: ServerFrame) -> bool:
        """Send to one connection. If that socket is already dead, drop it instead of crashing,
        so one broken phone never stops the message from reaching the others."""
        frame = conn.prepare(frame)
        try:
            sent = await conn.send(frame)
        except Exception:
            self.disconnect(conn)
            return False
        self.frames_out += 1
        self.bytes_out += sent
        conn.frames_out += 1
        conn.bytes_out += sent
        conn.last_activity = time.time()
        proto = self.by_protocol.get(conn.protocol)
        if proto:
            proto["frames_out"] += 1
            proto["bytes_out"] += sent
        if frame.type == "message":
            self.messages_out += 1
        elif frame.type == "sync_batch":
            self.messages_out += len(frame.messages)
        elif frame.type == "error":
            self.errors_out += 1
        return True

    async def broadcast_presence(self, user_id: int, online: bool) -> None:
        """Tell everyone who is connected that user_id came online / went offline (green dots).
        We tell all connected users: simple, and fine for a small team chat."""
        frame = PresenceFrame(user_id=user_id, online=online)
        for other_id in self.online_user_ids():
            if other_id != user_id:
                await self.send_to_user(other_id, frame)

    async def send_presence_snapshot(self, conn: BaseConnection) -> None:
        """Tell a phone that just connected who is ALREADY online. broadcast_presence only
        announces changes, so without this a new connection would show everyone as offline
        until they happen to reconnect."""
        for other_id in self.online_user_ids():
            if other_id != conn.user_id:
                await self.send_to_connection(conn, PresenceFrame(user_id=other_id, online=True))

    def run_in_background(self, coro) -> None:
        """Start a coroutine without waiting for it (used when an SSE stream closes, where we
        are no longer allowed to await, and for every UDP datagram)."""
        task = asyncio.get_running_loop().create_task(coro)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    # ----- counters --------------------------------------------------------------

    def count_frame_in(self, raw: str | bytes, conn: BaseConnection | None = None) -> None:
        size = len(raw.encode() if isinstance(raw, str) else raw)
        self.frames_in += 1
        self.bytes_in += size
        if conn is not None:
            conn.frames_in += 1
            conn.bytes_in += size
            conn.last_activity = conn.last_heard = time.time()
            proto = self.by_protocol.get(conn.protocol)
            if proto:
                proto["frames_in"] += 1
                proto["bytes_in"] += size

    def count_http_in(self, nbytes: int, protocol: str = "sse") -> None:
        """An HTTP request that carried a message (POST /messages): counted as one frame in for
        protocol 2, so the WebSocket vs SSE byte comparison includes the sending side."""
        self.frames_in += 1
        self.bytes_in += nbytes
        proto = self.by_protocol[protocol]
        proto["frames_in"] += 1
        proto["bytes_in"] += nbytes

    def count_message_in(self, content: str = "", protocol: str = "ws") -> None:
        self.messages_in += 1
        if protocol in self.by_protocol:
            self.by_protocol[protocol]["messages_in"] += 1
        size = len(content.encode())
        if content.startswith("e2e1:"):
            self.encrypted_in += 1
            self.encrypted_bytes += size
        else:
            self.plain_bytes += size

    def record_save(self, protocol: str, save_ms: float, fanout_ms: float | None = None) -> None:
        if protocol in self.save_ms:
            self.save_ms[protocol].append(save_ms)
        if fanout_ms is not None:
            self.fanout_ms.append(fanout_ms)

    # ----- live event feed --------------------------------------------------------

    def log(self, event_type: str, **fields) -> None:
        """Add one event to the metrics page's live feed (never message text: it may be private,
        and with end-to-end encryption the server could not read it anyway)."""
        self.events.append({"id": next(self._event_ids), "t": round(time.time(), 3),
                            "type": event_type, **fields})

    def events_after(self, after_id: int, limit: int = 100) -> list[dict]:
        newer = [e for e in self.events if e["id"] > after_id]
        return newer[-limit:]

    # ----- one point per second for the charts -------------------------------------

    def take_sample(self) -> dict:
        conns = self.all_connections()
        point = {
            "t": round(time.time(), 1),
            "messages": self.messages_in + self.messages_out,
            "bytes": self.bytes_in + self.bytes_out,
            "connections": {p: sum(c.protocol == p for c in conns) for p in PROTOCOLS},
        }
        self.series.append(point)
        return point

    async def sample_forever(self, every: float = 1.0) -> None:
        """Started once on startup (app/main.py): one chart point per second, so the metrics
        page has the last two minutes the moment it opens."""
        while True:
            self.take_sample()
            await asyncio.sleep(every)

    def rates(self, window: float = 5.0) -> tuple[float, float]:
        """Messages and bytes per second over the last `window` seconds of samples."""
        if len(self.series) < 2:
            return 0.0, 0.0
        newest = self.series[-1]
        base = next((p for p in self.series if newest["t"] - p["t"] <= window), self.series[0])
        dt = newest["t"] - base["t"]
        if dt <= 0.5:
            return 0.0, 0.0
        return (newest["messages"] - base["messages"]) / dt, (newest["bytes"] - base["bytes"]) / dt

    # ----- snapshot for GET /metrics ------------------------------------------------

    @staticmethod
    def summarize(samples) -> dict | None:
        values = sorted(samples)
        if not values:
            return None

        def pct(p):
            return values[min(len(values) - 1, int(round(p / 100 * (len(values) - 1))))]

        return {"n": len(values), "avg": round(statistics.fmean(values), 2),
                "p50": round(pct(50), 2), "p95": round(pct(95), 2), "max": round(values[-1], 2)}

    def stats(self) -> dict:
        """Snapshot of the counters, for GET /metrics. Totals since the server started:
        to get "per second", compare two snapshots (or use rates())."""
        all_conns = self.all_connections()
        by_proto_count = {p: sum(c.protocol == p for c in all_conns) for p in PROTOCOLS}
        return {
            "uptime_seconds": round(time.time() - self.started_at, 1),
            "online_users": len(self.connections),
            "active_connections": len(all_conns),
            "active_websocket": by_proto_count["ws"],
            "active_sse": by_proto_count["sse"],
            "active_tcp": by_proto_count["tcp"],
            "active_udp": by_proto_count["udp"],
            "active_rtc": by_proto_count["rtc"],
            "connections_total": self.connections_total,
            "connections_peak": self.connections_peak,
            "messages_in": self.messages_in,
            "messages_out": self.messages_out,
            "frames_in": self.frames_in,
            "frames_out": self.frames_out,
            "bytes_in": self.bytes_in,
            "bytes_out": self.bytes_out,
            "encrypted_in": self.encrypted_in,
            "encrypted_bytes": self.encrypted_bytes,
            "plain_bytes": self.plain_bytes,
            "typing_in": self.typing_in,
            "reads_in": self.reads_in,
            "errors_out": self.errors_out,
            "by_protocol": {p: {**v, "active": by_proto_count[p]} for p, v in self.by_protocol.items()},
        }


# The one shared instance. Import it everywhere:  from app.realtime.manager import manager
manager = ConnectionManager()

# Older code imports the type under this name.
Connection = BaseConnection
