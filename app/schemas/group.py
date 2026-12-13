
"""
Pydantic schemas for chats (groups) and their members.

Owner: Gelan
"""
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from .message import MessageOut


class GroupCreate(BaseModel):
    """Request body for creating a group."""
    name: str = Field(min_length=1, max_length=100)
    description: str | None = None
    member_ids: list[int] = Field(default_factory=list)


class GroupUpdate(BaseModel):
    """PATCH /groups/{id}: rename a group or change its description. Leave a field out to keep it."""
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=100)
    description: str | None = Field(default=None, max_length=500)


class MemberAdd(BaseModel):
    """Request body for adding a member to a group."""
    user_id: int = Field(gt=0)


class MemberOut(BaseModel):
    """Public information about a group member."""
    model_config = ConfigDict(from_attributes=True)

    user_id: int
    username: str
    display_name: str | None = None
    joined_at: datetime
    last_seen_at: datetime | None = None
    # How far this member has read. Phones use the others' positions for the read ticks.
    last_read_message_id: int | None = None


class GroupOut(BaseModel):
    """Full information about a group, including its members."""
    model_config = ConfigDict(from_attributes=True)

    group_id: int
    name: str | None
    description: str | None
    is_direct: bool
    created_by: int | None
    created_at: datetime
    members: list[MemberOut]


class GroupSummary(BaseModel):
    """A group as displayed in the chat list."""
    model_config = ConfigDict(from_attributes=True)

    group_id: int
    name: str | None
    description: str | None
    is_direct: bool
    created_at: datetime
    last_message: str | None = None        # kept for older phones: just the text
    last: MessageOut | None = None          # the whole newest message (phones decrypt it)
    unread_count: int = 0
    last_read_message_id: int | None = None  # my own read position in this chat
    member_ids: list[int] = Field(default_factory=list)
