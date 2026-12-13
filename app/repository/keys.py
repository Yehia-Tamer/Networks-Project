"""
Database queries for end-to-end encryption keys. No HTTP here.

Nothing in these tables lets the server read a message:
    user_keys          public keys (public by design) + private keys locked with the user's password
    chat_key_versions  which versions of a chat's key exist, and who made each
    sealed_chat_keys   each version of each chat key, encrypted separately for each member

Owner: Yehia
"""
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import models
from app.repository import group as group_repo


class KeyConflict(Exception):
    """Someone else created this key version first, or the version is out of date."""


# ---------------------------------------------------------------------------
# User key pairs
# ---------------------------------------------------------------------------

def get_user_key(db: Session, user_id: int) -> models.UserKey | None:
    return db.get(models.UserKey, user_id)


def create_user_key(db: Session, user_id: int, public_key: str, key_backup: str) -> models.UserKey:
    """Store a user's key pair ONCE. Replacing it would make every chat key sealed for the old
    public key unreadable, so a second call raises KeyConflict."""
    if get_user_key(db, user_id) is not None:
        raise KeyConflict("This account already has an encryption key")
    row = models.UserKey(user_id=user_id, public_key=public_key, key_backup=key_backup)
    db.add(row)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise KeyConflict("This account already has an encryption key")
    db.refresh(row)
    return row


def public_keys(db: Session, user_ids: list[int]) -> dict[int, str]:
    rows = db.execute(select(models.UserKey.user_id, models.UserKey.public_key)
                      .where(models.UserKey.user_id.in_(user_ids)))
    return {uid: key for uid, key in rows}


# ---------------------------------------------------------------------------
# Chat keys
# ---------------------------------------------------------------------------

def latest_version(db: Session, group_id: int) -> int | None:
    return db.scalar(select(func.max(models.ChatKeyVersion.version))
                     .where(models.ChatKeyVersion.group_id == group_id))


def holders(db: Session, group_id: int, version: int) -> set[int]:
    """Users who have a sealed copy of this version."""
    return set(db.scalars(select(models.SealedChatKey.user_id).where(
        models.SealedChatKey.group_id == group_id, models.SealedChatKey.version == version)))


def chat_keys_for(db: Session, group_id: int, user_id: int) -> dict:
    """Everything a member's phone needs to read and write in this chat (ChatKeysOut)."""
    latest = latest_version(db, group_id)
    members = group_repo.member_ids(db, group_id)
    keys = public_keys(db, members)
    have_latest = holders(db, group_id, latest) if latest else set()
    mine = db.scalars(select(models.SealedChatKey).where(
        models.SealedChatKey.group_id == group_id, models.SealedChatKey.user_id == user_id)
        .order_by(models.SealedChatKey.version))
    return {
        "group_id": group_id,
        "latest_version": latest,
        # A person who left still holds the newest key: whoever sends next makes a fresh one,
        # so the person who left cannot read anything sent from now on.
        "needs_rotation": bool(have_latest - set(members)),
        "my_keys": [{"version": k.version, "sealed_key": k.sealed_key, "sealed_by": k.sealed_by}
                    for k in mine],
        "members": [{"user_id": uid, "public_key": keys.get(uid), "has_latest": uid in have_latest}
                    for uid in members],
    }


def add_chat_keys(db: Session, group_id: int, sealer_id: int, version: int,
                  sealed: list[tuple[int, str]]) -> None:
    """Store sealed copies of one version of a chat key.

    version == latest + 1  -> a NEW key. The (group_id, version) primary key lets only one phone
                              create it. The sealer must include a copy for themselves.
                              A phone that loses the race arrives when its version is already the
                              latest, so its upload is treated as the case below: it changes no
                              existing copy (or is refused if it was never given that version).
                              Either way the phone then uses the copy the server returns.
    version == latest      -> copies of the current key for members who were missing it
                              (they joined, or set up encryption, after it was made). Only someone
                              who holds this version can hand it out. Existing copies are kept.
    Copies for people who are not members are ignored.
    """
    latest = latest_version(db, group_id) or 0
    members = set(group_repo.member_ids(db, group_id))
    wanted = {uid: key for uid, key in sealed if uid in members}

    if version == latest + 1:
        if sealer_id not in wanted:
            raise KeyConflict("A new key must include a copy for yourself")
        db.add(models.ChatKeyVersion(group_id=group_id, version=version, created_by=sealer_id))
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            raise KeyConflict("Another member created this key version first")
        existing = set()
    elif version == latest:
        if sealer_id not in holders(db, group_id, version):
            raise KeyConflict("You do not hold this key version")
        existing = holders(db, group_id, version)
    else:
        raise KeyConflict(f"Version {version} is out of date; the newest is {latest}")

    for uid, key in wanted.items():
        if uid not in existing:
            db.add(models.SealedChatKey(group_id=group_id, version=version, user_id=uid,
                                        sealed_key=key, sealed_by=sealer_id))
    try:
        db.commit()
    except IntegrityError:
        db.rollback()  # two phones filled in the same member at once: theirs is just as good
