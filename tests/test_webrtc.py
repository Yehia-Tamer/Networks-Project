"""
Tests for the phone app's UDP option (app/realtime/webrtc.py).

The last test opens a real WebRTC connection on this machine: a Python WebRTC peer plays the
phone, opens an unordered, never-retransmitted data channel (like the app does), and talks to
the server's answer() over UDP.

Owner: Yehia
"""
import asyncio
import json

import pytest

from app.realtime import webrtc
from app.realtime.manager import manager
from app.realtime.webrtc import MAX_SYNC_BYTES, RTCConnection
from app.schemas.ws import PongFrame, SyncBatchFrame


class FakeChannel:
    def __init__(self, state="open"):
        self.readyState = state
        self.sent = []

    def send(self, data):
        self.sent.append(data)


@pytest.fixture(autouse=True)
def no_simulated_loss():
    webrtc.loss.rate = 0
    yield
    webrtc.loss.rate = 0


def test_every_frame_gets_the_next_packet_number():
    channel = FakeChannel()
    conn = RTCConnection(channel, user_id=1, peer="x")
    asyncio.run(conn.send(PongFrame()))
    asyncio.run(conn.send(PongFrame()))
    frames = [json.loads(d) for d in channel.sent]
    assert [f["pkt"] for f in frames] == [1, 2]
    assert all(f["type"] == "pong" for f in frames)


def test_a_dropped_frame_still_uses_its_number():
    """With simulated loss, the number is used up but nothing is sent: the phone sees pkt jump
    from 1 to 3 and knows frame 2 went missing."""
    channel = FakeChannel()
    conn = RTCConnection(channel, user_id=1, peer="x")
    asyncio.run(conn.send(PongFrame()))
    webrtc.loss.rate = 1
    asyncio.run(conn.send(PongFrame()))
    webrtc.loss.rate = 0
    asyncio.run(conn.send(PongFrame()))
    assert [json.loads(d)["pkt"] for d in channel.sent] == [1, 3]


def test_closed_channel_raises_so_the_manager_drops_it():
    conn = RTCConnection(FakeChannel(state="closed"), user_id=1, peer="x")
    with pytest.raises(ConnectionError):
        asyncio.run(conn.send(PongFrame()))


def test_big_sync_batches_are_cut_to_fit_one_packet():
    from datetime import datetime, timezone

    from app.schemas.message import MessageOut

    now = datetime.now(timezone.utc)
    messages = [MessageOut(message_id=i, group_id=1, sender_id=1, client_msg_id=f"{i:036d}",
                           content="a message of a normal length", time_sent=now) for i in range(1, 60)]
    cut = RTCConnection(FakeChannel(), 1, "x").prepare(SyncBatchFrame(messages=messages, has_more=False))
    assert cut.has_more and 0 < len(cut.messages) < 59
    assert len(cut.model_dump_json()) <= MAX_SYNC_BYTES


def test_a_phone_connects_over_udp_and_gets_numbered_frames():
    aiortc = pytest.importorskip("aiortc")

    async def run():
        phone = aiortc.RTCPeerConnection(aiortc.RTCConfiguration(iceServers=[]))
        channel = phone.createDataChannel("relay", ordered=False, maxRetransmits=0)
        inbox: asyncio.Queue = asyncio.Queue()
        opened = asyncio.Event()
        channel.on("open", opened.set)
        channel.on("message", lambda m: inbox.put_nowait(json.loads(m)))

        await phone.setLocalDescription(await phone.createOffer())
        reply = await webrtc.answer(phone.localDescription.sdp, "offer", 4242, "127.0.0.1:5000")
        await phone.setRemoteDescription(aiortc.RTCSessionDescription(**reply))
        await asyncio.wait_for(opened.wait(), 15)

        channel.send(json.dumps({"type": "echo", "seq": 7, "payload": "over udp"}))
        frames = []
        while not any(f["type"] == "echo" for f in frames):
            frames.append(await asyncio.wait_for(inbox.get(), 5))

        echo = next(f for f in frames if f["type"] == "echo")
        assert echo["payload"] == "over udp"
        assert [f["pkt"] for f in frames] == list(range(1, len(frames) + 1))  # welcome, ..., echo
        assert manager.stats()["active_rtc"] == 1

        await phone.close()
        for _ in range(50):
            if manager.stats()["active_rtc"] == 0:
                break
            await asyncio.sleep(0.1)
        assert manager.stats()["active_rtc"] == 0
        await webrtc.close_all()

    import app.main  # noqa: F401  (creates the tables used when the connection closes)
    asyncio.run(run())
