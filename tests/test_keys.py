"""
Tests for the end-to-end encryption key storage (repository/keys.py, routers/keys.py).
The server never decrypts anything, so these only check WHO may store WHICH keys.

Owner: Yehia
"""
import base64
import json

import pytest
from fastapi.testclient import TestClient

from app import database
from app.oauth2 import get_current_user
from app.repository import group as group_repo
from app.repository import keys as keys_repo

PUBLIC = base64.b64encode(bytes(range(32))).decode()
BACKUP = json.dumps({"kdf": "pbkdf2-sha256", "iterations": 150000, "salt": "AA==", "nonce": "AA==",
                     "ciphertext": "AA=="})


def sealed(n: int) -> str:
    """A fake sealed key of the right size (92 bytes). The server cannot tell it from a real one."""
    return base64.b64encode(bytes([n]) * 92).decode()


@pytest.fixture
def client_for(db):
    from app.main import app

    def make(user):
        app.dependency_overrides[database.get_db] = _yield(db)
        app.dependency_overrides[get_current_user] = lambda: user
        return TestClient(app)

    yield make
    app.dependency_overrides.clear()


def _yield(db):
    def override():
        yield db
    return override


def test_user_key_can_only_be_set_once(client_for, chat):
    with client_for(chat["alice"]) as client:
        assert client.get("/keys/me").status_code == 404
        first = client.put("/keys/me", json={"public_key": PUBLIC, "key_backup": BACKUP})
        assert first.status_code == 201
        again = client.put("/keys/me", json={"public_key": PUBLIC, "key_backup": BACKUP})
        assert again.status_code == 409
        assert client.get("/keys/me").json()["public_key"] == PUBLIC


def test_bad_public_key_is_rejected(client_for, chat):
    with client_for(chat["alice"]) as client:
        short = base64.b64encode(b"x" * 10).decode()
        assert client.put("/keys/me", json={"public_key": short, "key_backup": BACKUP}).status_code == 422


def test_first_version_must_include_the_creator(db, chat):
    alice, bob, group = chat["alice"], chat["bob"], chat["group"]
    with pytest.raises(keys_repo.KeyConflict):
        keys_repo.add_chat_keys(db, group.group_id, alice.user_id, 1, [(bob.user_id, sealed(1))])


def test_only_one_phone_can_create_a_version(db, chat):
    """Two members press send at the same moment and both make a version 1. Only the first one
    is kept, otherwise the two of them would encrypt with different keys. Bob's late upload
    changes nothing, and his phone then uses the copy the server returns (alice's key)."""
    alice, bob, carol, group = chat["alice"], chat["bob"], chat["carol"], chat["group"]
    keys_repo.add_chat_keys(db, group.group_id, alice.user_id, 1,
                            [(alice.user_id, sealed(1)), (bob.user_id, sealed(2))])
    keys_repo.add_chat_keys(db, group.group_id, bob.user_id, 1,
                            [(alice.user_id, sealed(5)), (bob.user_id, sealed(3))])
    mine = keys_repo.chat_keys_for(db, group.group_id, bob.user_id)["my_keys"]
    assert [k["sealed_key"] for k in mine] == [sealed(2)]   # alice's copy, not bob's attempt
    theirs = keys_repo.chat_keys_for(db, group.group_id, alice.user_id)["my_keys"]
    assert [k["sealed_key"] for k in theirs] == [sealed(1)]

    # Someone who was never given version 1 cannot "create" it again either.
    group_repo.add_member(db, group.group_id, carol.user_id)
    with pytest.raises(keys_repo.KeyConflict):
        keys_repo.add_chat_keys(db, group.group_id, carol.user_id, 1, [(carol.user_id, sealed(7))])


def test_fill_in_for_a_new_member(db, chat):
    alice, carol, group = chat["alice"], chat["carol"], chat["group"]
    keys_repo.add_chat_keys(db, group.group_id, alice.user_id, 1, [(alice.user_id, sealed(1))])
    group_repo.add_member(db, group.group_id, carol.user_id)

    info = keys_repo.chat_keys_for(db, group.group_id, alice.user_id)
    assert {m["user_id"]: m["has_latest"] for m in info["members"]}[carol.user_id] is False

    keys_repo.add_chat_keys(db, group.group_id, alice.user_id, 1, [(carol.user_id, sealed(9))])
    assert keys_repo.chat_keys_for(db, group.group_id, carol.user_id)["my_keys"][0]["version"] == 1


def test_someone_without_the_key_cannot_hand_it_out(db, chat):
    alice, bob, group = chat["alice"], chat["bob"], chat["group"]
    keys_repo.add_chat_keys(db, group.group_id, alice.user_id, 1, [(alice.user_id, sealed(1))])
    with pytest.raises(keys_repo.KeyConflict):
        keys_repo.add_chat_keys(db, group.group_id, bob.user_id, 1, [(bob.user_id, sealed(2))])


def test_removing_a_member_asks_for_a_new_key(db, chat):
    """Bob held version 1 and was removed: the next sender must make version 2 without him."""
    alice, bob, group = chat["alice"], chat["bob"], chat["group"]
    keys_repo.add_chat_keys(db, group.group_id, alice.user_id, 1,
                            [(alice.user_id, sealed(1)), (bob.user_id, sealed(2))])
    assert keys_repo.chat_keys_for(db, group.group_id, alice.user_id)["needs_rotation"] is False

    group_repo.remove_member(db, group.group_id, bob.user_id)
    assert keys_repo.chat_keys_for(db, group.group_id, alice.user_id)["needs_rotation"] is True

    # Copies for non-members are ignored, so bob does not get version 2 even if a phone tried.
    keys_repo.add_chat_keys(db, group.group_id, alice.user_id, 2,
                            [(alice.user_id, sealed(3)), (bob.user_id, sealed(4))])
    after = keys_repo.chat_keys_for(db, group.group_id, alice.user_id)
    assert after["latest_version"] == 2 and after["needs_rotation"] is False
    assert keys_repo.holders(db, group.group_id, 2) == {alice.user_id}


def test_non_member_cannot_read_chat_keys(client_for, chat):
    with client_for(chat["carol"]) as client:
        assert client.get(f"/groups/{chat['group'].group_id}/keys").status_code == 403
