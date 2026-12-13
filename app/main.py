"""
Entry point of the backend. Creates the FastAPI app, sets up CORS and plugs in every router.

Run it:
    on this laptop only : uvicorn app.main:app --reload
    for the phones      : uvicorn app.main:app --host 0.0.0.0 --port 8000   (no --reload, one worker)

On startup it also:
    - creates missing tables and adds columns added since (app/migrations.py)
    - starts the once-a-second sampler behind the metrics charts (realtime/manager.py)
    - opens the bonus raw TCP + UDP ports, default 9000 (realtime/gateway.py; RAW_PORT=off skips it)
And on shutdown closes the phones' WebRTC (UDP) connections (realtime/webrtc.py).

Owner: Yehia. Nobody else needs to edit this file: every router is already included below.
"""
import asyncio
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app import models  # noqa: F401  (importing it registers the tables on Base)
from app.database import Base, engine
from app.migrations import add_missing_columns
from app.realtime.gateway import gateway
from app.realtime import webrtc
from app.realtime.manager import manager
from app.routers import auth, groups, keys, messages, metrics, rtc, stream, users, ws

# Create any missing tables, then add any missing columns (never changes or drops existing ones).
Base.metadata.create_all(bind=engine)
add_missing_columns(engine)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    sampler = asyncio.get_running_loop().create_task(manager.sample_forever())
    await gateway.start()
    yield
    sampler.cancel()
    await gateway.stop()
    await webrtc.close_all()


app = FastAPI(title="Real Time Chat API", lifespan=lifespan)

# ---------------------------------------------------------------------------
# CORS
# The React app is served from port 5173 and calls this API on port 8000. A different port
# counts as a different "origin", so the phone's browser blocks the calls unless we allow it.
# The regex allows port 5173 on localhost and on any private Wi-Fi / hotspot address
# (192.168.x.x, 10.x.x.x, 172.16-31.x.x), so nothing has to change when the laptop's IP changes.
# (CORS does not apply to WebSockets, so /ws is not affected by this.)
# ---------------------------------------------------------------------------
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=(
        r"http://(localhost|127\.0\.0\.1"
        r"|192\.168\.\d{1,3}\.\d{1,3}"
        r"|10\.\d{1,3}\.\d{1,3}\.\d{1,3}"
        r"|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}):5173"
    ),
    allow_methods=["*"],
    allow_headers=["*"],  # needed for the Authorization: Bearer header
)


@app.get("/", status_code=200)
def root():
    return {"message": "I LOVE YEHIA"}


# ---------------------------------------------------------------------------
# Routers (one per file in app/routers/). Owners are listed in each file.
# ---------------------------------------------------------------------------
app.include_router(auth.router)      # /auth/register, /auth/login
app.include_router(users.router)     # /users ...             (Eyad)
app.include_router(groups.router)    # /groups ...            (Gelan)
app.include_router(messages.router)  # /messages, /sync ...   (Maryam)
app.include_router(keys.router)      # /keys, /groups/{id}/keys  end-to-end encryption (Yehia)
app.include_router(metrics.router)   # /metrics               (Eyad)
app.include_router(ws.router)        # /ws      protocol 1    (Yehia)
app.include_router(stream.router)    # /stream  protocol 2    (Yehia)
app.include_router(rtc.router)       # /rtc     the app's UDP option, over WebRTC (Yehia)
