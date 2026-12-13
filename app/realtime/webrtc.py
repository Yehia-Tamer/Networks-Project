"""
The phone app's UDP option: our chat protocol over a WebRTC data channel.

Browsers cannot open a raw UDP socket, but WebRTC data channels travel over UDP (Wireshark shows
UDP packets carrying DTLS and SCTP between the phone and the laptop). The phone opens its channel
with ordered=false and maxRetransmits=0, so nothing is ever retransmitted below us: a lost packet
stays lost and packets may arrive out of order, exactly like UDP. Everything that makes the chat
reliable on top of that is ours:

    phone -> server   every `send` waits in the outbox until its `ack`; with no ack after 1.5 s it
                      is sent again with the same client_msg_id, and the database's unique key
                      turns the copy into a no-op (frontend/src/realtime/useChat.jsx)
    server -> phone   every frame carries a per-connection packet number `pkt` (RTCConnection).
                      A jump in pkt tells the phone something was lost, and it asks for a `sync`
                      from the last point where it had everything. Lost `sync_batch` answers are
                      asked for again; lost read receipts are resent until the server echoes them.
    big frames        a sync_batch is cut to MAX_SYNC_BYTES so it fits in one packet; losing any
                      piece of a bigger message would lose all of it

Connecting ("signalling") goes over normal HTTP: the phone POSTs its offer (SDP: its addresses and
keys) to /rtc/offer and gets the server's answer back (routers/rtc.py). After that, HTTP is not used.

SimulatedLoss can drop a share of the packets on purpose (Metrics page, or RTC_SIMULATED_LOSS in
.env), to show the reliability layer working on a clean Wi-Fi.

aiortc is the Python WebRTC library. It is imported only when a phone first connects, so the
rest of the server runs without it.

Owner: Yehia
"""
import logging
import os
import random

from app.schemas.ws import ServerFrame

from .gateway import fit_sync_batch, handle_raw_frame, register_connection, unregister_connection
from .manager import BaseConnection, manager

log = logging.getLogger("chat.webrtc")

# Stay well inside one Wi-Fi frame (1,500 bytes) after DTLS, SCTP, UDP and IP headers.
MAX_SYNC_BYTES = 1100


class Unavailable(Exception):
    """aiortc is not installed on this laptop."""


def _aiortc():
    try:
        from aiortc import RTCConfiguration, RTCPeerConnection, RTCSessionDescription
    except ImportError as e:  # pragma: no cover - depends on the laptop
        raise Unavailable(str(e))
    return RTCConfiguration, RTCPeerConnection, RTCSessionDescription


# ---------------------------------------------------------------------------
# Losing packets on purpose (for the demo and the report)
# ---------------------------------------------------------------------------

class SimulatedLoss:
    """Drops this share of the packets in each direction before they reach the code above."""

    def __init__(self):
        self.rate = float(os.getenv("RTC_SIMULATED_LOSS", "0") or 0)
        self.dropped_in = 0
        self.dropped_out = 0

    def drop(self) -> bool:
        return self.rate > 0 and random.random() < self.rate


loss = SimulatedLoss()


# ---------------------------------------------------------------------------
# The connection
# ---------------------------------------------------------------------------

class RTCConnection(BaseConnection):
    protocol = "rtc"

    def __init__(self, channel, user_id: int, peer: str):
        super().__init__(user_id, peer)
        self.channel = channel
        self.pkt = 0  # frames sent on this connection; the phone checks for gaps

    def prepare(self, frame: ServerFrame) -> ServerFrame:
        return fit_sync_batch(frame, MAX_SYNC_BYTES)

    async def send(self, frame: ServerFrame) -> int:
        if self.channel.readyState != "open":
            raise ConnectionError("data channel closed")
        self.pkt += 1
        body = frame.model_dump_json()
        data = '{"pkt":%d,%s' % (self.pkt, body[1:])  # the same JSON, with "pkt" first
        if loss.drop():
            loss.dropped_out += 1  # it left our code; the "network" lost it
        else:
            self.channel.send(data)
        return len(data.encode())


# ---------------------------------------------------------------------------
# Answering a phone's offer
# ---------------------------------------------------------------------------

_peers: set = set()  # open peer connections, closed on shutdown


def _remote_address(pc) -> str:
    """The phone's ip:port on the UDP path ICE picked (private aiortc fields, so best effort)."""
    try:
        ice = pc.sctp.transport.transport._connection
        pair = next(iter(ice._nominated.values()))
        return f"{pair.remote_addr[0]}:{pair.remote_addr[1]}"
    except Exception:
        return ""


async def answer(offer_sdp: str, offer_type: str, user_id: int, http_peer: str) -> dict:
    """Accept a phone's offer and return our answer. The phone then connects over UDP and opens
    its data channel; from that moment it is a connection like any other (manager.py)."""
    RTCConfiguration, RTCPeerConnection, RTCSessionDescription = _aiortc()
    # No STUN / TURN servers: on one Wi-Fi network the laptop's own addresses are enough.
    pc = RTCPeerConnection(RTCConfiguration(iceServers=[]))
    _peers.add(pc)
    session: dict = {}

    async def end():
        conn = session.pop("conn", None)
        if conn is not None:
            await unregister_connection(conn)
        _peers.discard(pc)
        await pc.close()

    @pc.on("datachannel")
    def on_datachannel(channel):
        conn = RTCConnection(channel, user_id, _remote_address(pc) or f"{http_peer.split(':')[0]} (UDP)")
        session["conn"] = conn

        @channel.on("message")
        def on_message(message):
            if loss.drop():
                loss.dropped_in += 1
                return
            manager.run_in_background(handle_raw_frame(conn, message))

        @channel.on("close")
        def on_close():
            manager.run_in_background(end())

        manager.run_in_background(register_connection(conn))

    @pc.on("connectionstatechange")
    async def on_state():
        if pc.connectionState in ("failed", "closed"):
            await end()

    await pc.setRemoteDescription(RTCSessionDescription(sdp=offer_sdp, type=offer_type))
    # aiortc gathers our addresses here, so the answer already lists them all (no trickle ICE).
    await pc.setLocalDescription(await pc.createAnswer())
    return {"sdp": pc.localDescription.sdp, "type": pc.localDescription.type}


async def close_all() -> None:
    for pc in list(_peers):
        await pc.close()
    _peers.clear()


def available() -> bool:
    try:
        _aiortc()
        return True
    except Unavailable:
        return False


def stats() -> dict:
    return {"available": available(), "peers": len(_peers), "simulated_loss": loss.rate,
            "dropped_in": loss.dropped_in, "dropped_out": loss.dropped_out}
