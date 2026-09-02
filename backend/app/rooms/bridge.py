"""BRIDGE -- Cloud Logging.

The window you look out of. Something went wrong a moment ago; find it using nothing
but a log filter.

The deck writes the needle for real first -- structured entries at several severities,
one of them the incident -- then hands you the query language and gets out of the way.
A filter that is too broad comes back with everything and tells you nothing; one that
is too narrow comes back empty. Both are the same mistake in opposite directions, and
both are what debugging a production system actually feels like.

The filter is composed from parts on the server rather than accepted as free text.
That keeps a browser from writing arbitrary queries against the project's logs, and it
still leaves every real decision -- which resource, which severity operator, which
field -- to the player.
"""

import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter
from google.api_core import exceptions as gexc
from google.cloud.logging_v2.services.logging_service_v2 import LoggingServiceV2Client
from google.cloud.logging_v2.types import LogEntry, ListLogEntriesRequest
from google.protobuf import struct_pb2
from pydantic import BaseModel

from ..config import settings
from ..errors import NotConfigured, require
from ..hood import Hood
from ..impersonate import creds_for
from ._base import fail

router = APIRouter(prefix="/api/bridge", tags=["bridge"])

ROOM = "bridge"
SETUP_STEP = "Enable logging.googleapis.com and create sa-lookout (setup.md §17)"

LOG_ID = "cloud-crew-bridge"

# An unprovisioned API must fail in seconds and name the missing step, not retry
# silently. retry=None matters as much as the timeout: the client's own retry policy
# has a deadline that outlives any per-attempt timeout.
CALL_TIMEOUT_S = 8
NO_RETRY = None

# The decoy entries and the one that matters. Same log, different severities, so
# severity alone is not enough to find it.
ENTRIES = [
    ("INFO", "hull scan complete", "scanner"),
    ("INFO", "nav fix acquired", "nav"),
    ("WARNING", "coolant pressure drifting", "reactor"),
    ("INFO", "crew log flushed", "crewlog"),
    ("ERROR", "COOLANT LOOP BREACH", "reactor"),
    ("WARNING", "cargo manifest stale", "storage"),
    ("INFO", "telemetry batch sent", "crewlog"),
]

FILTER_PARTS = {
    "severity": {
        "any": "",
        "eq_error": 'severity = "ERROR"',
        "gte_warning": 'severity >= "WARNING"',
        "gte_error": 'severity >= "ERROR"',
    },
    "subsystem": {
        "any": "",
        "reactor": 'jsonPayload.subsystem = "reactor"',
        "storage": 'jsonPayload.subsystem = "storage"',
        "crewlog": 'jsonPayload.subsystem = "crewlog"',
    },
    "window": {
        "any": "",
        "last_10m": "__WINDOW__",
    },
}


@contextmanager
def _client():
    """The generated Logging client, guaranteed closed and guaranteed to give up.

    Deliberately not google.cloud.logging.Client: the handwritten one wraps its calls
    in a retry policy this deck cannot bound, so against a project where the API is not
    enabled it spends half a minute failing instead of saying so. The generated client
    takes an explicit timeout and retry on every method.

    It also holds a gRPC channel on non-daemon threads, so leaving one open wedges
    uvicorn's reloader and stops a Cloud Run container from ever exiting.
    """
    s = settings()
    project = require(s.project_id, "PROJECT_ID", "Set PROJECT_ID (setup.md §2)")
    creds, token_source = creds_for(s.sa_lookout)
    client = LoggingServiceV2Client(credentials=creds)
    try:
        yield client, project, token_source
    finally:
        client.transport.close()


class BridgeBody(BaseModel):
    session_id: str = ""
    player: str = "unknown crew"


@router.post("/seed")
def seed(body: BridgeBody):
    """Write the incident, and six things that are not the incident."""
    s = settings()
    hood = Hood(ROOM)
    try:
        run = uuid.uuid4().hex[:8]
        with _client() as (client, project, token_source):
            log_name = f"projects/{project}/logs/{LOG_ID}"
            entries = []
            for severity, message, subsystem in ENTRIES:
                payload = struct_pb2.Struct()
                payload.update({
                    "message": message, "subsystem": subsystem,
                    "run": run, "session": body.session_id,
                })
                entries.append(LogEntry(
                    log_name=log_name,
                    resource={"type": "global"},
                    severity=severity,
                    json_payload=payload,
                ))

            with hood.op("logging", "logging.entries.write", f"logs/{LOG_ID}",
                         acting_sa=s.sa_lookout, token_source=token_source) as op:
                client.write_log_entries(
                    request={"entries": entries},
                    timeout=CALL_TIMEOUT_S, retry=NO_RETRY,
                )
                op.note = f"{len(ENTRIES)} structured entries, run {run}"

        return hood.envelope(data={
            "run": run,
            "log": LOG_ID,
            "count": len(ENTRIES),
            "parts": {k: sorted(v) for k, v in FILTER_PARTS.items()},
            "note": "Cloud Logging is eventually consistent -- entries can take a few "
                    "seconds to become searchable. That wait is real, not us stalling.",
        })
    except gexc.NotFound as exc:
        return fail(hood, NotConfigured(str(exc), SETUP_STEP))
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)


class QueryBody(BridgeBody):
    run: str = ""
    severity: str = "any"
    subsystem: str = "any"
    window: str = "any"


@router.post("/query")
def query(body: QueryBody):
    """Run the player's filter against the real log and report what it caught."""
    s = settings()
    hood = Hood(ROOM)
    try:
        project = require(settings().project_id, "PROJECT_ID",
                          "Set PROJECT_ID (setup.md §2)")

        clauses = [
            f'logName = "projects/{project}/logs/{LOG_ID}"',
            f'jsonPayload.run = "{body.run}"' if body.run else "",
            FILTER_PARTS["severity"].get(body.severity, ""),
            FILTER_PARTS["subsystem"].get(body.subsystem, ""),
        ]
        if FILTER_PARTS["window"].get(body.window):
            since = (datetime.now(timezone.utc) - timedelta(minutes=10)).isoformat()
            clauses.append(f'timestamp >= "{since}"')
        flt = "\n".join(c for c in clauses if c)

        with _client() as (client, project, token_source):
            with hood.op("logging", "logging.entries.list", f"logs/{LOG_ID}",
                         acting_sa=s.sa_lookout, token_source=token_source) as op:
                pager = client.list_log_entries(
                    request=ListLogEntriesRequest(
                        resource_names=[f"projects/{project}"],
                        filter=flt, page_size=25,
                    ),
                    timeout=CALL_TIMEOUT_S, retry=NO_RETRY,
                )
                found = list(pager)[:25]
                op.note = f"{len(found)} entr{'y' if len(found) == 1 else 'ies'} matched"

        rows = []
        for e in found:
            payload = dict(e.json_payload) if e.json_payload else {}
            rows.append({
                "severity": getattr(e.severity, "name", str(e.severity)),
                "message": payload.get("message", ""),
                "subsystem": payload.get("subsystem", ""),
                "insert_id": e.insert_id,
            })

        target = [r for r in rows if r["message"] == "COOLANT LOOP BREACH"]
        # Exactly the incident and nothing else: too broad is as wrong as too narrow.
        solved = len(rows) == 1 and len(target) == 1

        return hood.envelope(data={
            "filter": flt,
            "matched": len(rows),
            "rows": rows,
            "found_incident": bool(target),
            "solved": solved,
        })
    except gexc.NotFound as exc:
        return fail(hood, NotConfigured(str(exc), SETUP_STEP))
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)
