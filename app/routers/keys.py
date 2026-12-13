"""
End-to-end encryption key endpoints (bonus feature). All need the Authorization: Bearer header.

    GET  /keys/me              -> my public key + my password-locked private key (404 if none yet)
    PUT  /keys/me              -> store them, once (409 if this account already has keys)
    GET  /groups/{id}/keys     -> my sealed copies of this chat's keys + members' public keys
    POST /groups/{id}/keys     -> a new key version, or copies of the current one for members

The messages themselves are encrypted and decrypted in the browser (frontend/src/crypto/).
The server only stores what these endpoints receive, and none of it can decrypt a message:
public keys are public, and everything secret was encrypted on a phone before it got here.

Owner: Yehia
"""
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app import database, models
from app.oauth2 import get_current_user
from app.repository import keys as keys_repo
from app.routers.groups import require_member
from app.schemas.keys import ChatKeysIn, ChatKeysOut, UserKeyIn, UserKeyOut

router = APIRouter(tags=["encryption"])


@router.get("/keys/me", response_model=UserKeyOut)
def get_my_key(db: Session = Depends(database.get_db),
               user: models.User = Depends(get_current_user)):
    row = keys_repo.get_user_key(db, user.user_id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No encryption key yet")
    return row


@router.put("/keys/me", response_model=UserKeyOut, status_code=status.HTTP_201_CREATED)
def put_my_key(body: UserKeyIn, db: Session = Depends(database.get_db),
               user: models.User = Depends(get_current_user)):
    try:
        return keys_repo.create_user_key(db, user.user_id, body.public_key, body.key_backup)
    except keys_repo.KeyConflict as e:
        raise HTTPException(status.HTTP_409_CONFLICT, str(e))


@router.get("/groups/{group_id}/keys", response_model=ChatKeysOut)
def get_chat_keys(group: models.Group = Depends(require_member),
                  db: Session = Depends(database.get_db),
                  user: models.User = Depends(get_current_user)):
    return keys_repo.chat_keys_for(db, group.group_id, user.user_id)


@router.post("/groups/{group_id}/keys", response_model=ChatKeysOut)
def add_chat_keys(body: ChatKeysIn,
                  group: models.Group = Depends(require_member),
                  db: Session = Depends(database.get_db),
                  user: models.User = Depends(get_current_user)):
    try:
        keys_repo.add_chat_keys(db, group.group_id, user.user_id, body.version,
                                [(k.user_id, k.sealed_key) for k in body.keys])
    except keys_repo.KeyConflict as e:
        raise HTTPException(status.HTTP_409_CONFLICT, str(e))
    return keys_repo.chat_keys_for(db, group.group_id, user.user_id)
