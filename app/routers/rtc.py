"""
The phone app's UDP option (realtime/webrtc.py): connecting, and the loss switch for demos.

    POST /rtc/offer   the phone's WebRTC offer -> the server's answer. Normal REST with the
                      Authorization header, so the login check is the same as everywhere else.
    PUT  /rtc/loss    drop this share of UDP packets on purpose (0 to 0.5), to show that our
                      acks, resends and resyncs still deliver every message exactly once.

Owner: Yehia
"""
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, ConfigDict, Field

from app import models
from app.oauth2 import get_current_user
from app.realtime import webrtc
from app.realtime.manager import peer_of

router = APIRouter(prefix="/rtc", tags=["realtime"])


class RtcOffer(BaseModel):
    model_config = ConfigDict(extra="forbid")
    sdp: Annotated[str, Field(min_length=1, max_length=20_000)]
    type: Literal["offer"]


class RtcAnswer(BaseModel):
    sdp: str
    type: str


class LossSetting(BaseModel):
    model_config = ConfigDict(extra="forbid")
    rate: Annotated[float, Field(ge=0, le=0.5)]


@router.post("/offer", response_model=RtcAnswer)
async def offer(body: RtcOffer, request: Request, user: models.User = Depends(get_current_user)):
    try:
        return await webrtc.answer(body.sdp, body.type, user.user_id, peer_of(request.client))
    except webrtc.Unavailable:
        raise HTTPException(status.HTTP_501_NOT_IMPLEMENTED,
                            "The server can't do UDP yet: run  pip install aiortc  and restart it")


@router.put("/loss")
def set_loss(body: LossSetting, user: models.User = Depends(get_current_user)):
    webrtc.loss.rate = body.rate
    return webrtc.stats()
