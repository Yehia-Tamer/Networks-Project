"""
Tests for the bonus raw TCP / UDP gateway (app/realtime/gateway.py), on real sockets on this
machine. Each test opens the gateway on a free port, talks to it like tools/relay_cli.py does,
and closes it again.

Owner: Yehia
"""
import asyncio
import json
import socket
from datetime import datetime, timezone

import pytest

from app import JWTtoken, models
from app.database import SessionLocal
from app.realtime.gateway import MAX_SYNC_DATAGRAM, Gateway, UDPConnection
from app.realtime.manager import manager
from app.schemas.message import MessageOut
from app.schemas.ws import SyncBatchFrame


@pytest.fixture
def token():
    """A real user in the app's own (in-memory) database, and a login token for them."""
    import app.main  # noqa: F401  (creates the tables on the app's engine)

    with SessionLocal() as db:
        user = models.User(username=f"gw{id(db)}", email=f"gw{id(db)}@example.com", hashed_password="x")
        db.add(user)
        db.commit()
        return JWTtoken.create_access_token({"sub": str(user.user_id)})


async def _with_gateway(test):
    gw = Gateway()
    await gw.start(host="127.0.0.1", port=0)
    assert gw.port, gw.error
    try:
        await test(gw.port, gw)
    finally:
        await gw.stop()


def test_tcp_needs_hello_then_echoes(token):
    async def test(port, _gw):
        # Without hello: refused and closed.
        r, w = await asyncio.open_connection("127.0.0.1", port)
        w.write(b'{"type":"echo","seq":1}\n')
        await w.drain()
        assert json.loads(await r.readline())["code"] == "not_authenticated"
        assert await r.readline() == b""  # the server closed it
        w.close()

        # With hello: welcome, then the echo comes back unchanged.
        r, w = await asyncio.open_connection("127.0.0.1", port)
        w.write((json.dumps({"type": "hello", "token": token}) + "\n").encode())
        w.write(b'{"type":"echo","seq":42,"payload":"abc"}\n')
        await w.drain()
        frames = [json.loads(await asyncio.wait_for(r.readline(), 2)) for _ in range(2)]
        frames = [f for f in frames if f["type"] in ("welcome", "echo")]
        assert frames[0]["type"] == "welcome" and frames[0]["transport"] == "tcp"
        assert frames[-1] == {**frames[-1], "type": "echo", "seq": 42, "payload": "abc"}
        assert manager.stats()["active_tcp"] == 1
        w.close()
        await asyncio.sleep(0.1)
        assert manager.stats()["active_tcp"] == 0

    asyncio.run(_with_gateway(test))


def test_udp_session_lifecycle(token):
    async def test(port, gw):
        loop = asyncio.get_running_loop()
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.setblocking(False)
        sock.connect(("127.0.0.1", port))

        async def ask(frame: dict) -> dict:
            await loop.sock_sendall(sock, json.dumps(frame).encode())
            return json.loads(await asyncio.wait_for(loop.sock_recv(sock, 65535), 2))

        assert (await ask({"type": "echo", "seq": 1}))["code"] == "not_authenticated"
        assert (await ask({"type": "hello", "token": token}))["type"] == "welcome"
        assert len(gw.udp.sessions) == 1

        reply = await ask({"type": "echo", "seq": 7, "payload": "x" * 1000})
        while reply["type"] != "echo":  # presence frames may come first
            reply = json.loads(await asyncio.wait_for(loop.sock_recv(sock, 65535), 2))
        assert reply["seq"] == 7 and len(reply["payload"]) == 1000

        await loop.sock_sendall(sock, b'{"type":"bye"}')
        await asyncio.sleep(0.1)
        assert gw.udp.sessions == {}
        sock.close()

    asyncio.run(_with_gateway(test))


def test_udp_cuts_a_big_sync_batch_to_one_datagram():
    """500 messages do not fit in one datagram: the UDP connection keeps what fits in
    MAX_SYNC_DATAGRAM and says has_more, so the client asks for the rest."""
    now = datetime.now(timezone.utc)
    messages = [MessageOut(message_id=i, group_id=1, sender_id=1, client_msg_id=f"{i:036d}",
                           content="hello there", time_sent=now) for i in range(1, 101)]
    conn = UDPConnection(transport=None, addr=("127.0.0.1", 1), user_id=1)

    cut = conn.prepare(SyncBatchFrame(messages=messages, has_more=False))

    assert 0 < len(cut.messages) < 100
    assert cut.has_more is True
    assert len(cut.model_dump_json()) <= MAX_SYNC_DATAGRAM
    assert [m.message_id for m in cut.messages] == list(range(1, len(cut.messages) + 1))


def test_small_sync_batch_is_left_alone():
    frame = SyncBatchFrame(messages=[], has_more=False)
    conn = UDPConnection(transport=None, addr=("127.0.0.1", 1), user_id=1)
    assert conn.prepare(frame) is frame
