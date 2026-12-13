
"""
Chat (group) endpoints.

Every change to a group (created, someone added / removed / left, renamed) is also stored as a
"system" message and pushed live, so every member's phone updates at once ("Alice added Bob") and
a phone that was offline sees it after the reconnect sync, like any other message.

Owner: Gelan
"""
from fastapi import APIRouter, Depends, HTTPException, status, Response
from sqlalchemy.orm import Session

from app import database, models
from app.oauth2 import get_current_user
from app.realtime import protocol
from app.repository import group as group_repo
from app.repository import message as message_repo
from app.schemas.group import (
    GroupCreate,
    GroupOut,
    GroupSummary,
    GroupUpdate,
    MemberAdd,
    MemberOut,
)
from app.schemas.message import MessageOut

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
                last_seen_at=member.user.last_seen_at,
                last_read_message_id=member.last_read_message_id,
            )
            for member in group.members
        ],
    )


def _value_error_to_http(error: ValueError) -> HTTPException:
    """Repository ValueErrors -> 400 for rules about direct chats, else 404."""
    message = str(error)
    if "direct chat" in message or "different users" in message:
        return HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=message)
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=message)


@router.post(
    "",
    response_model=GroupOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_group(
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

    # The first line of the chat. Pushing it is also what makes the new group appear in the
    # other members' chat lists right away, without them refreshing.
    await protocol.deliver_system_event(db, group.group_id, user.user_id,
                                        {"event": "created", "name": group.name})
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
        raise _value_error_to_http(error)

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

        last_message = message_repo.last_visible(db, group.group_id)
        last_read_id = membership.last_read_message_id or 0

        summaries.append(
            GroupSummary(
                group_id=group.group_id,
                name=group.name,
                description=group.description,
                is_direct=group.is_direct,
                created_at=group.created_at,
                last_message=last_message.content if last_message else None,
                last=MessageOut.model_validate(last_message) if last_message else None,
                unread_count=message_repo.unread_count(db, group.group_id, user.user_id, last_read_id),
                last_read_message_id=membership.last_read_message_id,
                member_ids=group_repo.member_ids(db, group.group_id),
            )
        )

    return summaries


@router.get("/{group_id}", response_model=GroupOut)
def get_group_details(
    group: models.Group = Depends(require_member),
):
    """Return one group's details and members."""
    return _group_out(group)


@router.patch("/{group_id}", response_model=GroupOut)
async def update_group(
    request: GroupUpdate,
    group: models.Group = Depends(require_member),
    db: Session = Depends(database.get_db),
    user: models.User = Depends(get_current_user),
):
    """Rename a group or change its description (any member may, like WhatsApp's default)."""
    old_name, old_description = group.name, group.description
    try:
        group = group_repo.update_group(db, group.group_id, request.name, request.description)
    except ValueError as error:
        raise _value_error_to_http(error)

    if group.name != old_name:
        await protocol.deliver_system_event(db, group.group_id, user.user_id,
                                            {"event": "renamed", "name": group.name})
    if group.description != old_description:
        await protocol.deliver_system_event(db, group.group_id, user.user_id,
                                            {"event": "described"})
    db.expire(group, ["members"])
    return _group_out(group)


@router.post("/{group_id}/members", response_model=GroupOut)
async def add_group_member(
    request: MemberAdd,
    group: models.Group = Depends(require_member),
    db: Session = Depends(database.get_db),
    user: models.User = Depends(get_current_user),
):
    """Add a user to a normal group, never to a direct chat."""
    already = group_repo.is_member(db, group.group_id, request.user_id)
    try:
        group_repo.add_member(db, group.group_id, request.user_id)
    except ValueError as error:
        raise _value_error_to_http(error)

    if not already:
        # The new member is a member now, so they receive it too: the chat pops into their list.
        await protocol.deliver_system_event(db, group.group_id, user.user_id,
                                            {"event": "added", "user_id": request.user_id})
    db.expire(group, ["members"])
    return _group_out(group)


@router.delete(
    "/{group_id}/members/{user_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def remove_group_member(
    user_id: int,
    group: models.Group = Depends(require_member),
    db: Session = Depends(database.get_db),
    user: models.User = Depends(get_current_user),
):
    """Remove a user from a normal group, never from a direct chat. Removing yourself = leaving."""
    try:
        group_repo.remove_member(db, group.group_id, user_id)
    except ValueError as error:
        raise _value_error_to_http(error)

    event = {"event": "left"} if user_id == user.user_id else {"event": "removed", "user_id": user_id}
    # Also sent to the person who left / was removed, so their phone closes the chat at once.
    await protocol.deliver_system_event(db, group.group_id, user.user_id, event, also_to=(user_id,))
    return Response(status_code=status.HTTP_204_NO_CONTENT)
