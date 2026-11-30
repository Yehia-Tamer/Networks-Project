
"""
Tests for repository/group.py.

Owner: Gelan
"""
import pytest

from app import models
from app.repository import group as group_repo


def test_is_member(db, chat):
    alice = chat["alice"]
    bob = chat["bob"]
    carol = chat["carol"]
    group = chat["group"]

    assert group_repo.is_member(db, group.group_id, alice.user_id) is True
    assert group_repo.is_member(db, group.group_id, bob.user_id) is True
    assert group_repo.is_member(db, group.group_id, carol.user_id) is False


def test_member_ids(db, chat):
    group = chat["group"]
    alice = chat["alice"]
    bob = chat["bob"]

    result = group_repo.member_ids(db, group.group_id)

    assert set(result) == {alice.user_id, bob.user_id}
    assert len(result) == 2


def test_create_group_adds_creator_and_members(db, chat):
    alice = chat["alice"]
    bob = chat["bob"]
    carol = chat["carol"]

    group = group_repo.create_group(
        db,
        creator_id=alice.user_id,
        name="Study Group",
        description="A group for studying",
        member_ids=[bob.user_id, carol.user_id],
    )

    assert group.name == "Study Group"
    assert group.created_by == alice.user_id
    assert group.is_direct is False
    assert set(group_repo.member_ids(db, group.group_id)) == {
        alice.user_id, bob.user_id, carol.user_id
    }


def test_create_group_does_not_duplicate_creator(db, chat):
    alice = chat["alice"]

    group = group_repo.create_group(
        db, alice.user_id, "My Group", None,
        [alice.user_id, alice.user_id],
    )

    assert group_repo.member_ids(db, group.group_id) == [alice.user_id]


def test_create_group_rejects_invalid_user_id(db, chat):
    alice = chat["alice"]

    with pytest.raises(ValueError):
        group_repo.create_group(
            db, alice.user_id, "Invalid Group", None, [9999]
        )

    groups = db.query(models.Group).filter(
        models.Group.name == "Invalid Group"
    ).all()

    assert groups == []


def test_get_or_create_direct_creates_chat(db, chat):
    alice = chat["alice"]
    bob = chat["bob"]

    group = group_repo.get_or_create_direct(db, alice.user_id, bob.user_id)

    assert group.is_direct is True
    assert set(group_repo.member_ids(db, group.group_id)) == {
        alice.user_id, bob.user_id
    }


def test_get_or_create_direct_returns_existing_chat(db, chat):
    alice = chat["alice"]
    bob = chat["bob"]

    first = group_repo.get_or_create_direct(db, alice.user_id, bob.user_id)
    second = group_repo.get_or_create_direct(db, bob.user_id, alice.user_id)

    assert first.group_id == second.group_id


def test_get_or_create_direct_rejects_same_user(db, chat):
    alice = chat["alice"]

    with pytest.raises(ValueError):
        group_repo.get_or_create_direct(db, alice.user_id, alice.user_id)


def test_add_member_successfully(db, chat):
    group = chat["group"]
    carol = chat["carol"]

    group_repo.add_member(db, group.group_id, carol.user_id)

    assert group_repo.is_member(db, group.group_id, carol.user_id)


def test_add_member_does_not_add_duplicate(db, chat):
    group = chat["group"]
    alice = chat["alice"]

    group_repo.add_member(db, group.group_id, alice.user_id)

    assert group_repo.member_ids(db, group.group_id).count(alice.user_id) == 1


def test_add_member_rejects_direct_chat(db, chat):
    alice = chat["alice"]
    bob = chat["bob"]
    carol = chat["carol"]

    direct_chat = group_repo.get_or_create_direct(
        db, alice.user_id, bob.user_id
    )

    with pytest.raises(ValueError, match="direct chat"):
        group_repo.add_member(db, direct_chat.group_id, carol.user_id)

    assert set(group_repo.member_ids(db, direct_chat.group_id)) == {
        alice.user_id, bob.user_id
    }


def test_add_member_rejects_missing_group(db, chat):
    carol = chat["carol"]

    with pytest.raises(ValueError):
        group_repo.add_member(db, 9999, carol.user_id)


def test_add_member_rejects_missing_user(db, chat):
    group = chat["group"]

    with pytest.raises(ValueError):
        group_repo.add_member(db, group.group_id, 9999)


def test_remove_member_successfully(db, chat):
    group = chat["group"]
    bob = chat["bob"]

    group_repo.remove_member(db, group.group_id, bob.user_id)

    assert group_repo.is_member(db, group.group_id, bob.user_id) is False


def test_remove_member_rejects_direct_chat(db, chat):
    alice = chat["alice"]
    bob = chat["bob"]

    direct_chat = group_repo.get_or_create_direct(
        db, alice.user_id, bob.user_id
    )

    with pytest.raises(ValueError, match="direct chat"):
        group_repo.remove_member(db, direct_chat.group_id, bob.user_id)

    assert set(group_repo.member_ids(db, direct_chat.group_id)) == {
        alice.user_id, bob.user_id
    }


def test_remove_member_rejects_missing_group(db, chat):
    bob = chat["bob"]

    with pytest.raises(ValueError):
        group_repo.remove_member(db, 9999, bob.user_id)


def test_remove_member_rejects_non_member(db, chat):
    group = chat["group"]
    carol = chat["carol"]

    with pytest.raises(ValueError):
        group_repo.remove_member(db, group.group_id, carol.user_id)


def test_list_user_groups_returns_only_member_groups(db, chat):
    alice = chat["alice"]
    bob = chat["bob"]
    carol = chat["carol"]

    second_group = group_repo.create_group(
        db,
        creator_id=alice.user_id,
        name="Another Group",
        description=None,
        member_ids=[carol.user_id],
    )

    alice_groups = group_repo.list_user_groups(db, alice.user_id)
    bob_groups = group_repo.list_user_groups(db, bob.user_id)
    carol_groups = group_repo.list_user_groups(db, carol.user_id)

    assert {g.group_id for g in alice_groups} == {
        chat["group"].group_id, second_group.group_id
    }
    assert {g.group_id for g in bob_groups} == {
        chat["group"].group_id
    }
    assert {g.group_id for g in carol_groups} == {
        second_group.group_id
    }


def test_list_user_groups_returns_empty_list(db, chat):
    new_user = models.User(
        username="newuser",
        email="newuser@example.com",
        hashed_password="x",
    )
    db.add(new_user)
    db.commit()

    result = group_repo.list_user_groups(db, new_user.user_id)

    assert result == []
