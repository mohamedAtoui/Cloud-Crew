"""Session bookkeeping: what real resources did this player actually touch?

The end-of-game summary is the payoff for the whole "never simulate" rule, so this
module records real resource names as they are created. The summary endpoint then
re-checks them against live GCP rather than trusting this record -- see
rooms/core.py, which lists the bucket for real to prove the crates were purged.
"""

import logging
import secrets
from datetime import datetime, timezone
from functools import wraps

from google.cloud import firestore

from .gcp.fs import TIMEOUT_S, ambient_client

log = logging.getLogger(__name__)


def best_effort(fn):
    """Bookkeeping must never sink a room whose real operation already succeeded.

    If the storage room genuinely uploaded an object, the player is entitled to see
    that result even if writing our own session record afterwards fails. The failure
    is logged rather than swallowed silently.
    """

    @wraps(fn)
    def wrapper(*args, **kwargs):
        try:
            return fn(*args, **kwargs)
        except Exception as exc:  # noqa: BLE001
            log.warning("session bookkeeping (%s) failed: %s", fn.__name__, exc)
            return None

    return wrapper


SESSIONS = "sessions"
EVENTS = "events"
LEADERBOARD = "leaderboard"

# Kinds of real resource we track for the summary screen.
GCS_OBJECTS = "gcs_objects"
SQL_TABLES_CREATED = "sql_tables_created"
SQL_TABLES_DROPPED = "sql_tables_dropped"
FS_DOCS_WRITTEN = "fs_docs_written"
INSTANCES_SEEN = "instances_seen"
SAS_USED = "sas_used"


def new_id() -> str:
    return "s-" + secrets.token_hex(16)


def _now():
    return datetime.now(timezone.utc)


def start(player: str) -> dict:
    session_id = new_id()
    doc = {
        "player": player,
        "started_at": _now(),
        "finished_at": None,
        "score": 0,
        "quota_usage": {},
        "rooms_completed": [],
        "resources": {
            GCS_OBJECTS: [],
            SQL_TABLES_CREATED: [],
            SQL_TABLES_DROPPED: [],
            FS_DOCS_WRITTEN: [],
            INSTANCES_SEEN: [],
            SAS_USED: [],
        },
    }
    ambient_client().collection(SESSIONS).document(session_id).set(doc, timeout=TIMEOUT_S)
    return {"session_id": session_id, "player": player, "started_at": doc["started_at"].isoformat()}


@best_effort
def track(session_id: str, kind: str, *refs: str) -> None:
    """Append real resource identifiers to the session record."""
    if not session_id or not refs:
        return
    ambient_client().collection(SESSIONS).document(session_id).update(
        {f"resources.{kind}": firestore.ArrayUnion(list(refs))}, timeout=TIMEOUT_S
    )


@best_effort
def add_score(session_id: str, room: str, delta: int) -> None:
    if not session_id:
        return
    ambient_client().collection(SESSIONS).document(session_id).update(
        {
            "score": firestore.Increment(delta),
            "rooms_completed": firestore.ArrayUnion([room]),
        },
        timeout=TIMEOUT_S,
    )


@best_effort
def record_event(
    session_id: str,
    player: str,
    room: str,
    task: str,
    correct: bool,
    latency_ms: int,
    score_delta: int,
    resource: str,
) -> None:
    """Append one flat event doc.

    Deliberately flat and columnar: this collection is the seam for a future
    BigQuery deck (stream it out with a Firestore export). Do not nest anything
    here without thinking about that.
    """
    ambient_client().collection(EVENTS).add(
        {
            "session_id": session_id,
            "player": player,
            "room": room,
            "task": task,
            "correct": correct,
            "latency_ms": latency_ms,
            "score_delta": score_delta,
            "resource": resource,
            "ts": _now(),
        },
        timeout=TIMEOUT_S,
    )


def get(session_id: str) -> dict | None:
    snap = ambient_client().collection(SESSIONS).document(session_id).get(timeout=TIMEOUT_S)
    return snap.to_dict() if snap.exists else None


def finish(session_id: str) -> dict:
    client = ambient_client()
    ref = client.collection(SESSIONS).document(session_id)
    snap = ref.get(timeout=TIMEOUT_S)
    if not snap.exists:
        raise LookupError(f"session {session_id} not found")
    data = snap.to_dict()
    ref.update({"finished_at": _now()}, timeout=TIMEOUT_S)
    entry = {
        "player": data.get("player", "unknown crew"),
        "score": data.get("score", 0),
        "finished_at": _now(),
    }
    client.collection(LEADERBOARD).document(session_id).set(entry, timeout=TIMEOUT_S)
    return {
        "score": entry["score"],
        "player": entry["player"],
        "leaderboard_doc": f"{LEADERBOARD}/{session_id}",
    }
