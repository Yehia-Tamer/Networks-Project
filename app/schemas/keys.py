"""
Shapes for end-to-end encryption keys. The server only ever stores and forwards these: every key
in here is either PUBLIC or ENCRYPTED in the browser, so the server cannot read any message.

    UserKeyIn / UserKeyOut   a user's X25519 public key + their private key, locked with their password
    ChatKeysOut              what a member needs to read a chat: their sealed copies of its keys
    ChatKeysIn               a new key version, or copies of the current one for members who lack it

Owner: Yehia
"""
import base64
import binascii
import json
from typing import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict, Field

from .message import Id


def _check_public_key(value: str) -> str:
    """An X25519 public key is exactly 32 bytes; we send it as base64."""
    try:
        raw = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError):
        raise ValueError("public_key must be base64")
    if len(raw) != 32:
        raise ValueError("public_key must be 32 bytes")
    return value


def _check_backup(value: str) -> str:
    """The backup is a small JSON object made by the browser (frontend/src/crypto/e2e.js)."""
    try:
        data = json.loads(value)
    except ValueError:
        raise ValueError("key_backup must be JSON")
    if not isinstance(data, dict) or not {"salt", "nonce", "ciphertext"} <= data.keys():
        raise ValueError("key_backup needs salt, nonce and ciphertext")
    return value


def _check_sealed(value: str) -> str:
    """ephemeral public key (32) + nonce (12) + encrypted 32-byte key with its 16-byte tag = 92 bytes."""
    try:
        raw = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError):
        raise ValueError("sealed_key must be base64")
    if len(raw) != 92:
        raise ValueError("sealed_key must be 92 bytes")
    return value


PublicKey = Annotated[str, Field(max_length=64), AfterValidator(_check_public_key)]
KeyBackup = Annotated[str, Field(max_length=2000), AfterValidator(_check_backup)]
SealedKey = Annotated[str, Field(max_length=200), AfterValidator(_check_sealed)]


class UserKeyIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    public_key: PublicKey
    key_backup: KeyBackup


class UserKeyOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    user_id: int
    public_key: str
    key_backup: str


class SealedKeyIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    user_id: Id
    sealed_key: SealedKey


class ChatKeysIn(BaseModel):
    """version = latest + 1 creates a new key (if two phones race, the first one wins and the
    other phone must use the copy the server returns).
    version = latest adds copies of the current key for members who do not have one yet."""
    model_config = ConfigDict(extra="forbid")
    version: Annotated[int, Field(ge=1)]
    keys: Annotated[list[SealedKeyIn], Field(min_length=1, max_length=200)]


class MySealedKey(BaseModel):
    version: int
    sealed_key: str
    sealed_by: int | None


class MemberKeyInfo(BaseModel):
    user_id: int
    public_key: str | None   # None: this member has not set up encryption yet
    has_latest: bool         # do they have a sealed copy of the newest version?


class ChatKeysOut(BaseModel):
    group_id: int
    latest_version: int | None     # None: nobody has sent an encrypted message here yet
    needs_rotation: bool           # someone holding the newest key has left: make a new version
    my_keys: list[MySealedKey]
    members: list[MemberKeyInfo]
