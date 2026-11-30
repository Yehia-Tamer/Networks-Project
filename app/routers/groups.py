
"""
Chat (group) endpoints.

Owner: Gelan
"""
from fastapi import APIRouter, Depends, HTTPException, status, Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import database, models
from app.oauth2 import get_current_user
from app.repository import group as group_repo
from app.schemas.group import (
    GroupCreate,
    GroupOut,
    GroupSummary,
    MemberAdd,
    MemberOut,
)

router = APIRouter(prefix="/groups", tags=["groups"])


def require_member(
    group_id: int,
    db: Session = Depends(database.get_db),
    user: models.User = Depends(get_current_user),
) -> models.Group:
    """Allow access only if the current user belongs to the requested group."""
    group = db.get(models.Group, group_id)

    if group is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Group not found",
        )

    if not group_repo.is_member(db, group_id, user.user_id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You are not a member of this chat",
        )

    return group


def _group_out(group: models.Group) -> GroupOut:
    """Convert a database group into the API response format."""
    return GroupOut(
        group_id=group.group_id,
        name=group.name,
        description=group.description,
        is_direct=group.is_direct,
        created_by=group.created_by,
        created_at=group.created_at,
        members=[
            MemberOut(
                user_id=member.user.user_id,
                username=member.user.username,
                display_name=member.user.display_name,
                joined_at=member.joined_at,
            )
            for member in group.members
        ],
    )


@router.post(
    "",
    response_model=GroupOut,
    status_code=status.HTTP_201_CREATED,
)
def create_group(
    request: GroupCreate,
    db: Session = Depends(database.get_db),
    user: models.User = Depends(get_current_user),
):
    """Create a group and automatically add its creator."""
    try:
        group = group_repo.create_group(
            db=db,
            creator_id=user.user_id,
            name=request.name,
            description=request.description,
            member_ids=request.member_ids,
        )
    except ValueError as error:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(error),
        )

    return _group_out(group)


@router.post(
    "/direct/{user_id}",
    response_model=GroupOut,
)
def open_direct_chat(
    user_id: int,
    db: Session = Depends(database.get_db),
    user: models.User = Depends(get_current_user),
):
    """Return an existing direct chat or create a new one."""
    try:
        group = group_repo.get_or_create_direct(
            db=db,
            user_a=user.user_id,
            user_b=user_id,
        )
    except ValueError as error:
        error_message = str(error)

        if "different users" in error_message:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=error_message,
            )

        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=error_message,
        )

    return _group_out(group)


@router.get("", response_model=list[GroupSummary])
def get_my_groups(
    db: Session = Depends(database.get_db),
    user: models.User = Depends(get_current_user),
):
    """Return the current user's chats with their last message and unread count."""
    groups = group_repo.list_user_groups(db, user.user_id)

    summaries = []

    for group in groups:
        membership = db.get(
            models.GroupMember,
            (group.group_id, user.user_id),
        )

        last_message = db.scalar(
            select(models.Message)
            .where(models.Message.group_id == group.group_id)
            .order_by(models.Message.message_id.desc())
            .limit(1)
        )

        last_read_id = membership.last_read_message_id or 0

        unread_count = db.scalar(
            select(func.count(models.Message.message_id))
            .where(
                models.Message.group_id == group.group_id,
                models.Message.message_id > last_read_id,
            )
        )

        summaries.append(
            GroupSummary(
                group_id=group.group_id,
                name=group.name,
                description=group.description,
                is_direct=group.is_direct,
                created_at=group.created_at,
                last_message=last_message.content if last_message else None,
                unread_count=unread_count or 0,
            )
        )

    return summaries


@router.get("/{group_id}", response_model=GroupOut)
def get_group_details(
    group: models.Group = Depends(require_member),
):
    """Return one group's details and members."""
    return _group_out(group)


@router.post("/{group_id}/members", response_model=GroupOut)
def add_group_member(
    request: MemberAdd,
    group: models.Group = Depends(require_member),
    db: Session = Depends(database.get_db),
):
    """Add a user to a normal group, never to a direct chat."""
    try:
        group_repo.add_member(db, group.group_id, request.user_id)

    except ValueError as error:
        error_message = str(error)

        if "direct chat" in error_message:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=error_message,
            )

        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=error_message,
        )

    db.expire(group, ["members"])
    return _group_out(group)


@router.delete(
    "/{group_id}/members/{user_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
def remove_group_member(
    user_id: int,
    group: models.Group = Depends(require_member),
    db: Session = Depends(database.get_db),
):
    """Remove a user from a normal group, never from a direct chat."""
    try:
        group_repo.remove_member(db, group.group_id, user_id)

    except ValueError as error:
        error_message = str(error)

        if "direct chat" in error_message:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=error_message,
            )

        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=error_message,
        )

    return Response(status_code=status.HTTP_204_NO_CONTENT)
