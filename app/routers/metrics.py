"""
GET /metrics: live numbers read from the ConnectionManager (app/realtime/manager.py).

Owner: Eyad.

One call returns everything the metrics page draws:
    totals        messages / frames / bytes in and out since the server started (+ per protocol)
    rates         messages and bytes per second over the last 5 s
    series        one point per second for the last 2 minutes (the charts)
    connections   every open connection: who, which protocol, from which ip:port, traffic
    timings       time to save a message (per protocol) and to fan it out, avg / p50 / p95
    events        what happened since ?after_event=N (connects, messages, syncs, errors...)
    gateway       the bonus raw TCP / UDP ports
    webrtc        the app's UDP option: open peers and the simulated packet loss

The page polls every second with ?after_event=<newest id it has>, so each poll only carries the
new events.
"""
from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import database, models
from app.oauth2 import get_current_user
from app.realtime import webrtc
from app.realtime.gateway import gateway
from app.realtime.manager import PROTOCOLS, manager

router = APIRouter(tags=["metrics"])

WINDOW = 5.0  # seconds used for the rates


@router.get("/metrics")
def metrics(
    after_event: int = Query(0, ge=0, description="Only events newer than this id"),
    db: Session = Depends(database.get_db),
    current_user=Depends(get_current_user),
):
    stats = manager.stats()
    msgs_per_s, bytes_per_s = manager.rates(WINDOW)
    connections = [c.info() for c in manager.all_connections()]
    events = manager.events_after(after_event)

    # Names for everyone mentioned, in one query.
    ids = {c["user_id"] for c in connections} | {e["user_id"] for e in events if "user_id" in e}
    names = {}
    if ids:
        rows = db.execute(select(models.User.user_id, models.User.username, models.User.display_name)
                          .where(models.User.user_id.in_(ids)))
        names = {uid: (display or username) for uid, username, display in rows}

    series = list(manager.series)
    return {
        **stats,  # uptime, online users, active connections (per protocol), totals
        "uptime_seconds": int(stats["uptime_seconds"]),
        "messages_per_second": round(msgs_per_s, 2),
        "bytes_per_second": round(bytes_per_s, 1),
        "series": {
            "t": [p["t"] for p in series],
            "messages": [p["messages"] for p in series],
            "bytes": [p["bytes"] for p in series],
            "connections": {proto: [p["connections"][proto] for p in series] for proto in PROTOCOLS},
        },
        "connections": sorted(connections, key=lambda c: c["connected_for"], reverse=True),
        "timings": {
            "save_ms": {p: manager.summarize(manager.save_ms[p]) for p in PROTOCOLS},
            "fanout_ms": manager.summarize(manager.fanout_ms),
        },
        "events": events,
        "last_event_id": manager.events[-1]["id"] if manager.events else 0,
        "names": {str(k): v for k, v in names.items()},
        "gateway": gateway.stats(),
        "webrtc": webrtc.stats(),
    }
