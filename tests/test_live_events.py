"""
Tests for the "livelier" parts of the protocol: system messages, reactions / replies, unread
counts that ignore reactions, read receipts, and the new frame types.

Owner: Yehia
"""
import json

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app import database, models
from app.migrations import add_missing_columns
from app.oauth2 import get_current_user
from app.repository import message as message_repo
from app.schemas.ws import parse_client_frame

UUIDS = [f"00000000-0000-4000-8000-{i:012d}" for i in range(20)]


@pytest.fixture
def client_for(db):
    from app.main import app

    def override():
        yield db

    def make(user):
        app.dependency_overrides[database.get_db] = override
        app.dependency_overrides[get_current_user] = lambda: user
        return TestClient(app)

    yield make
    app.dependency_overrides.clear()


def system_events(db, group_id):
    rows = db.query(models.Message).filter_by(group_id=group_id, kind="system").all()
    return [json.loads(m.content) for m in rows]


def test_group_changes_become_system_messages(client_for, db, chat):
    alice, bob, carol = chat["alice"], chat["bob"], chat["carol"]
    with client_for(alice) as client:
        created = client.post("/groups", json={"name": "Lab", "member_ids": [bob.user_id]}).json()
        gid = created["group_id"]
        client.post(f"/groups/{gid}/members", json={"user_id": carol.user_id})
        client.patch(f"/groups/{gid}", json={"name": "Lab 2"})
        client.delete(f"/groups/{gid}/members/{bob.user_id}")
    with client_for(carol) as client:
        client.delete(f"/groups/{gid}/members/{carol.user_id}")

    assert [e["event"] for e in system_events(db, gid)] == ["created", "added", "renamed", "removed", "left"]


def test_adding_someone_twice_writes_one_line(client_for, db, chat):
    with client_for(chat["alice"]) as client:
        gid = chat["group"].group_id
        client.post(f"/groups/{gid}/members", json={"user_id": chat["carol"].user_id})
        client.post(f"/groups/{gid}/members", json={"user_id": chat["carol"].user_id})
    assert len(system_events(db, gid)) == 1


def test_direct_chat_cannot_be_renamed(client_for, db, chat):
    with client_for(chat["alice"]) as client:
        direct = client.post(f"/groups/direct/{chat['bob'].user_id}").json()
        assert client.patch(f"/groups/{direct['group_id']}", json={"name": "x"}).status_code == 400


def test_reaction_must_point_at_a_message():
    with pytest.raises(ValidationError):
        parse_client_frame(json.dumps({"type": "send", "client_msg_id": UUIDS[0], "group_id": 1,
                                       "content": "👍", "kind": "reaction"}))
    frame = parse_client_frame(json.dumps({"type": "send", "client_msg_id": UUIDS[0], "group_id": 1,
                                           "content": "👍", "kind": "reaction", "reply_to_id": 5}))
    assert frame.kind == "reaction" and frame.reply_to_id == 5


def test_phones_cannot_send_system_messages():
    with pytest.raises(ValidationError):
        parse_client_frame(json.dumps({"type": "send", "client_msg_id": UUIDS[0], "group_id": 1,
                                       "content": "x", "kind": "system"}))


def test_new_frames_parse():
    assert parse_client_frame('{"type":"typing","group_id":3}').group_id == 3
    assert parse_client_frame('{"type":"echo","seq":1,"payload":"abc"}').payload == "abc"
    assert parse_client_frame('{"type":"hello","token":"t"}').token == "t"
    assert parse_client_frame('{"type":"bye"}').type == "bye"


def test_reply_to_another_chat_is_refused(client_for, db, chat):
    alice, bob, group = chat["alice"], chat["bob"], chat["group"]
    other = models.Group(name="Other", created_by=bob.user_id)
    db.add(other)
    db.flush()
    db.add(models.GroupMember(group_id=other.group_id, user_id=bob.user_id))
    db.commit()
    elsewhere, _ = message_repo.create_message(db, bob.user_id, other.group_id, UUIDS[1], "secret")

    with client_for(alice) as client:
        r = client.post("/messages", json={"group_id": group.group_id, "client_msg_id": UUIDS[2],
                                           "content": "re", "reply_to_id": elsewhere.message_id})
    assert r.status_code == 422


def test_unread_count_ignores_reactions_and_my_own_messages(client_for, db, chat):
    alice, bob, group = chat["alice"], chat["bob"], chat["group"]
    hello, _ = message_repo.create_message(db, alice.user_id, group.group_id, UUIDS[3], "hello")
    message_repo.create_message(db, bob.user_id, group.group_id, UUIDS[4], "👍",
                                kind="reaction", reply_to_id=hello.message_id)
    message_repo.create_message(db, bob.user_id, group.group_id, UUIDS[5], "hi alice")

    with client_for(alice) as client:
        summary = client.get("/groups").json()[0]
    assert summary["unread_count"] == 1              # only bob's text
    assert summary["last"]["content"] == "hi alice"  # reactions are never the preview
    assert set(summary["member_ids"]) == {alice.user_id, bob.user_id}


def test_members_carry_their_read_position(client_for, db, chat):
    alice, bob, group = chat["alice"], chat["bob"], chat["group"]
    m, _ = message_repo.create_message(db, alice.user_id, group.group_id, UUIDS[6], "hi")
    with client_for(bob) as client:
        assert client.post(f"/groups/{group.group_id}/read", json={"message_id": m.message_id}).status_code == 204
        members = client.get(f"/groups/{group.group_id}").json()["members"]
    assert {x["user_id"]: x["last_read_message_id"] for x in members}[bob.user_id] == m.message_id


def test_mark_read_reports_whether_it_moved(db, chat):
    bob, group = chat["bob"], chat["group"]
    assert message_repo.mark_read(db, group.group_id, bob.user_id, 10) is True
    assert message_repo.mark_read(db, group.group_id, bob.user_id, 10) is False
    assert message_repo.mark_read(db, group.group_id, bob.user_id, 4) is False


def test_migration_adds_missing_columns_once():
    """An old database (messages without kind / reply_to_id) gets the columns on startup."""
    from sqlalchemy import create_engine, inspect, text

    engine = create_engine("sqlite://")
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE messages (message_id INTEGER PRIMARY KEY, content TEXT)"))
        conn.execute(text("INSERT INTO messages (content) VALUES ('old')"))

    assert add_missing_columns(engine) == ["messages.kind", "messages.reply_to_id"]
    assert add_missing_columns(engine) == []  # second startup: nothing to do
    assert {c["name"] for c in inspect(engine).get_columns("messages")} >= {"kind", "reply_to_id"}
    with engine.connect() as conn:
        assert conn.execute(text("SELECT kind FROM messages")).scalar() == "text"
