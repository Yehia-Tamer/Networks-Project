
"""
API tests for the groups router.

Owner: Gelan
"""
import pytest
from fastapi.testclient import TestClient

from app import database
from app.oauth2 import get_current_user
from app.repository import group as group_repo


@pytest.fixture
def client_factory(db):
    """Create an API test client for a chosen logged-in user."""
    from app.main import app

    original_overrides = app.dependency_overrides.copy()

    def create_client(user):
        def override_get_db():
            yield db

        def override_get_current_user():
            return user

        app.dependency_overrides[database.get_db] = override_get_db
        app.dependency_overrides[get_current_user] = (
            override_get_current_user
        )

        return TestClient(app)

    yield create_client

    app.dependency_overrides.clear()
    app.dependency_overrides.update(original_overrides)


def test_member_can_view_group(client_factory, chat):
    """A group member should be able to view the group."""
    alice = chat["alice"]
    group = chat["group"]

    with client_factory(alice) as client:
        response = client.get(f"/groups/{group.group_id}")

    assert response.status_code == 200
    assert response.json()["group_id"] == group.group_id


def test_non_member_cannot_view_group(client_factory, chat):
    """A user who is not a member should receive 403."""
    carol = chat["carol"]
    group = chat["group"]

    with client_factory(carol) as client:
        response = client.get(f"/groups/{group.group_id}")

    assert response.status_code == 403


def test_cannot_add_member_to_direct_chat(client_factory, db, chat):
    """A third person must not be added to a direct chat."""
    alice = chat["alice"]
    bob = chat["bob"]
    carol = chat["carol"]

    direct_chat = group_repo.get_or_create_direct(
        db,
        alice.user_id,
        bob.user_id,
    )

    with client_factory(alice) as client:
        response = client.post(
            f"/groups/{direct_chat.group_id}/members",
            json={"user_id": carol.user_id},
        )

    assert response.status_code == 400
    assert "direct chat" in response.json()["detail"]

    assert set(
        group_repo.member_ids(db, direct_chat.group_id)
    ) == {alice.user_id, bob.user_id}


def test_cannot_remove_member_from_direct_chat(client_factory, db, chat):
    """A member must not be removed from a direct chat."""
    alice = chat["alice"]
    bob = chat["bob"]

    direct_chat = group_repo.get_or_create_direct(
        db,
        alice.user_id,
        bob.user_id,
    )

    with client_factory(alice) as client:
        response = client.delete(
            f"/groups/{direct_chat.group_id}/members/{bob.user_id}"
        )

    assert response.status_code == 400
    assert "direct chat" in response.json()["detail"]

    assert set(
        group_repo.member_ids(db, direct_chat.group_id)
    ) == {alice.user_id, bob.user_id}
