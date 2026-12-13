
"""
Database queries for chats (groups) and their members. No HTTP here.

A direct (1-to-1) chat is a group with is_direct=True and exactly 2 members.

Owner: Gelan.
"""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import models


def is_member(db: Session, group_id: int, user_id: int) -> bool:
    """Check whether a user belongs to a group."""
    membership = db.get(models.GroupMember, (group_id, user_id))
    return membership is not None


def member_ids(db: Session, group_id: int) -> list[int]:
    """Return the user IDs of everyone in a group."""
    return list(db.scalars(
        select(models.GroupMember.user_id)
        .where(models.GroupMember.group_id == group_id)
    ))


def create_group(
    db: Session,
    creator_id: int,
    name: str,
    description: str | None,
    member_ids: list[int],
) -> models.Group:
    """Create a group chat. The creator is always added as a member."""
    requested_ids = set(member_ids)
    requested_ids.add(creator_id)

    existing_ids = set(db.scalars(
        select(models.User.user_id)
        .where(models.User.user_id.in_(requested_ids))
    ))

    if existing_ids != requested_ids:
        raise ValueError("One or more user IDs do not exist")

    group = models.Group(
        name=name,
        description=description,
        is_direct=False,
        created_by=creator_id,
    )

    db.add(group)

    try:
        db.flush()

        for user_id in requested_ids:
            db.add(models.GroupMember(
                group_id=group.group_id,
                user_id=user_id,
            ))

        db.commit()
        db.refresh(group)
        return group

    except Exception:
        db.rollback()
        raise


def get_or_create_direct(
    db: Session,
    user_a: int,
    user_b: int,
) -> models.Group:
    """Return the existing direct chat between two users, or create it."""
    if user_a == user_b:
        raise ValueError("A direct chat requires two different users")

    expected_ids = {user_a, user_b}

    existing_users = set(db.scalars(
        select(models.User.user_id)
        .where(models.User.user_id.in_(expected_ids))
    ))

    if existing_users != expected_ids:
        raise ValueError("One or more user IDs do not exist")

    existing_groups = db.scalars(
        select(models.Group)
        .join(models.GroupMember)
        .where(
            models.Group.is_direct.is_(True),
            models.GroupMember.user_id == user_a,
        )
    ).all()

    for group in existing_groups:
        if set(member_ids(db, group.group_id)) == expected_ids:
            return group

    group = models.Group(
        name=None,
        description=None,
        is_direct=True,
        created_by=user_a,
    )

    db.add(group)

    try:
        db.flush()

        db.add_all([
            models.GroupMember(group_id=group.group_id, user_id=user_a),
            models.GroupMember(group_id=group.group_id, user_id=user_b),
        ])

        db.commit()
        db.refresh(group)
        return group

    except Exception:
        db.rollback()
        raise


def add_member(db: Session, group_id: int, user_id: int) -> None:
    """Add a user to a normal group, but never to a direct chat."""
    group = db.get(models.Group, group_id)

    if group is None:
        raise ValueError("Group does not exist")

    if group.is_direct:
        raise ValueError("Cannot add members to a direct chat")

    user = db.get(models.User, user_id)

    if user is None:
        raise ValueError("User does not exist")

    if is_member(db, group_id, user_id):
        return

    try:
        db.add(models.GroupMember(
            group_id=group_id,
            user_id=user_id,
        ))
        db.commit()

    except Exception:
        db.rollback()
        raise


def remove_member(db: Session, group_id: int, user_id: int) -> None:
    """Remove a user from a normal group, never from a direct chat."""
    group = db.get(models.Group, group_id)

    if group is None:
        raise ValueError("Group does not exist")

    if group.is_direct:
        raise ValueError("Cannot remove members from a direct chat")

    membership = db.get(models.GroupMember, (group_id, user_id))

    if membership is None:
        raise ValueError("User is not a member of this group")

    try:
        db.delete(membership)
        db.commit()

    except Exception:
        db.rollback()
        raise


def list_user_groups(db: Session, user_id: int) -> list[models.Group]:
    """Return all groups that a user belongs to, newest-created first."""
    statement = (
        select(models.Group)
        .join(models.GroupMember)
        .where(models.GroupMember.user_id == user_id)
        .order_by(
            models.Group.created_at.desc(),
            models.Group.group_id.desc(),
        )
    )

    return list(db.scalars(statement).all())


def update_group(db: Session, group_id: int, name: str | None = None,
                 description: str | None = None) -> models.Group:
    """Rename a group or change its description. Direct chats have no name to change."""
    group = db.get(models.Group, group_id)

    if group is None:
        raise ValueError("Group does not exist")

    if group.is_direct:
        raise ValueError("Cannot rename a direct chat")

    if name is not None:
        group.name = name.strip()

    if description is not None:
        group.description = description.strip() or None

    db.commit()
    db.refresh(group)
    return group
