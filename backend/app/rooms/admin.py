"""ADMIN -- IAM.

Three badges, three doors. Each badge is a real service account holding a different
set of roles, and every swipe really mints a token for it and really attempts the
read. A badge without the permission gets a genuine 403 from Google, printed in the
game word for word.

Nothing here is a lookup table. The truth is whatever the API says, which is why the
matrix task can ask the player to predict it first.
"""

import google.auth.transport.requests
from fastapi import APIRouter
from pydantic import BaseModel, Field

from .. import scoring, sessions
from ..config import settings
from ..errors import require
from ..gcp import gcs
from ..gcp.fs import client_as as fs_client_as
from ..hood import Hood
from ..impersonate import creds_for
from ._base import fail

router = APIRouter(prefix="/api/admin", tags=["admin"])

ROOM = "admin"

MANIFEST_OBJECT = "admin/cargo-manifest.txt"
LOG_DOC = ("admin_secrets", "captains_log")

BADGES = [
    {"id": "engineer", "label": "ENGINEER", "sa": "sa-badge-engineer",
     "roles": ["roles/storage.objectViewer (bucket only)"]},
    {"id": "captain", "label": "CAPTAIN", "sa": "sa-badge-captain",
     "roles": ["roles/datastore.viewer"]},
    {"id": "intern", "label": "INTERN", "sa": "sa-badge-intern",
     "roles": []},
]

DOORS = [
    {"id": "cargo", "label": "CARGO", "service": "storage"},
    {"id": "log", "label": "LOG", "service": "firestore"},
    {"id": "keys", "label": "KEY SAFE", "service": "iamcredentials"},
]

_BADGE = {b["id"]: b for b in BADGES}
_DOOR = {d["id"]: d for d in DOORS}

TOKEN_URL = (
    "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/{sa}:generateAccessToken"
)


def _badge_sa(badge_id: str) -> str:
    s = settings()
    return f"{_BADGE[badge_id]['sa']}@{s.project_id}.iam.gserviceaccount.com"


def _try_door(hood: Hood, badge_id: str, door_id: str) -> dict:
    """One real attempt. Returns what actually happened, denial included."""
    s = settings()
    sa = _badge_sa(badge_id)
    creds, token_source = creds_for(sa)

    if door_id == "cargo":
        method, resource = "storage.objects.get", f"gs://{s.bucket}/{MANIFEST_OBJECT}"
        service = "storage"
    elif door_id == "log":
        method = "firestore.documents.get"
        resource = f"{LOG_DOC[0]}/{LOG_DOC[1]}"
        service = "firestore"
    else:
        method = "iamcredentials.serviceAccounts.generateAccessToken"
        resource = s.sa_reactor
        service = "iamcredentials"

    payload = None
    with hood.op(service, method, resource, acting_sa=sa,
                 token_source=token_source, expect_denied=True) as op:
        if door_id == "cargo":
            client = gcs.client_as_credentials(creds)
            payload = client.bucket(s.bucket).blob(MANIFEST_OBJECT).download_as_text(timeout=10)
        elif door_id == "log":
            client, _ = fs_client_as(sa)
            snap = client.collection(LOG_DOC[0]).document(LOG_DOC[1]).get(timeout=10)
            payload = (snap.to_dict() or {}).get("text") if snap.exists else None
        else:
            # Escalation attempt: can this badge mint a token for another identity?
            request = google.auth.transport.requests.Request()
            creds.refresh(request)
            resp = request(
                url=TOKEN_URL.format(sa=s.sa_reactor),
                method="POST",
                headers={"Authorization": f"Bearer {creds.token}",
                         "Content-Type": "application/json"},
                body=b'{"scope":["https://www.googleapis.com/auth/cloud-platform"]}',
            )
            # Recorded rather than raised: the escalation attempt returns a real
            # status and a real body, and a refusal here is the expected answer, not
            # an exception. Raising would also lose the true status code, because the
            # hood infers 403 from the exception class name.
            if resp.status >= 400:
                op.status = f"{resp.status} Forbidden" if resp.status == 403 else str(resp.status)
                op.error_verbatim = resp.data.decode("utf-8", "replace")[:400]
            else:
                payload = "token minted"
        op.note = f"badge {badge_id} at door {door_id}"

    last = hood.ops[-1]
    opened = last.status == "200 OK"
    return {
        "badge": badge_id,
        "door": door_id,
        "opened": opened,
        "status": last.status,
        "acting_sa": sa,
        "payload": payload if opened else None,
        "error_verbatim": last.error_verbatim,
        "latency_ms": last.latency_ms,
    }


@router.get("/badges")
def list_badges():
    s = settings()
    return {
        "ok": True,
        "data": {
            "badges": [{**b, "sa_email": _badge_sa(b["id"])} for b in BADGES],
            "doors": DOORS,
            "project_id": s.project_id,
        },
        "error": None,
        "under_the_hood": None,
    }


class SwipeBody(BaseModel):
    session_id: str = ""
    player: str = Field(default="unknown crew", max_length=40)
    badge: str
    door: str


@router.post("/swipe")
def swipe(body: SwipeBody):
    hood = Hood(ROOM)
    try:
        if body.badge not in _BADGE:
            raise LookupError(f"no badge {body.badge!r}")
        if body.door not in _DOOR:
            raise LookupError(f"no door {body.door!r}")

        result = _try_door(hood, body.badge, body.door)

        sessions.track(body.session_id, sessions.SAS_USED, result["acting_sa"])
        sessions.record_event(
            body.session_id, body.player, ROOM, f"swipe:{body.badge}->{body.door}",
            result["opened"], result["latency_ms"], 0, result["acting_sa"],
        )
        return hood.envelope(data=result)
    except LookupError as exc:
        return fail(hood, exc, status=400)
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)


class MatrixBody(BaseModel):
    session_id: str = ""
    player: str = Field(default="unknown crew", max_length=40)
    # "engineer:cargo" -> True means the player predicts it opens.
    predictions: dict[str, bool] = {}


@router.post("/matrix")
def matrix(body: MatrixBody):
    """Run every badge against every door and score the player's predictions."""
    hood = Hood(ROOM)
    try:
        cells = []
        right = 0
        for badge in BADGES:
            for door in DOORS:
                key = f"{badge['id']}:{door['id']}"
                actual = _try_door(hood, badge["id"], door["id"])
                predicted = bool(body.predictions.get(key, False))
                ok = predicted == actual["opened"]
                right += ok
                cells.append({
                    "key": key,
                    "badge": badge["id"],
                    "door": door["id"],
                    "predicted": predicted,
                    "opened": actual["opened"],
                    "status": actual["status"],
                    "right": ok,
                })

        total = len(cells)
        correct = right >= total - 1          # one slip allowed out of nine
        latency = hood.total_ms
        score_delta = scoring.task_score(correct, latency) if correct else 0

        sessions.add_score(body.session_id, ROOM, score_delta)
        sessions.record_event(
            body.session_id, body.player, ROOM, "matrix",
            correct, latency, score_delta, f"{right}/{total} predicted",
        )
        return hood.envelope(
            data={"cells": cells, "right": right, "total": total,
                  "correct": correct, "latency_ms": latency, "score_delta": score_delta}
        )
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)


# ---------------------------------------------------------------------------
# ORACLE -- what IAM says you can do, versus what happens when you try.
#
# testIamPermissions answers a question about *policy*. The real call answers policy
# plus service enforcement plus whether the thing is even there. They disagree in a way
# that matters: Cloud Storage returns 404 for an object you are not allowed to know
# about, so the oracle can tell you that you hold storage.objects.get and the read can
# still come back "not found".
#
# Knowing which of the two questions you asked is most of debugging access.
# ---------------------------------------------------------------------------

ORACLE_PERM = "storage.objects.get"

# One object that exists, one that never did. Same permission, different answers.
ORACLE_TARGETS = [
    {"id": "manifest", "object": MANIFEST_OBJECT, "label": "the cargo manifest", "exists": True},
    {"id": "ghost", "object": "admin/does-not-exist.txt", "label": "a file that was never there",
     "exists": False},
]


class OracleBody(BaseModel):
    session_id: str = ""
    player: str = "unknown crew"


@router.post("/oracle")
def oracle(body: OracleBody):
    """Ask, then try. Both for real, for every badge."""
    s = settings()
    hood = Hood(ROOM)
    try:
        require(s.bucket, "BUCKET", "Create the crates bucket and set BUCKET (setup.md §4)")
        rows = []

        for badge in BADGES:
            sa = _badge_sa(badge["id"])
            creds, token_source = creds_for(sa)
            client = gcs.client_as_credentials(creds)
            bucket = client.bucket(s.bucket)

            # 1. The oracle: does policy say this identity holds the permission?
            allowed = False
            with hood.op(
                "storage", "storage.buckets.testIamPermissions", f"gs://{s.bucket}",
                acting_sa=sa, token_source=token_source, expect_denied=True,
            ) as op:
                held = bucket.test_iam_permissions([ORACLE_PERM], timeout=10)
                allowed = ORACLE_PERM in held
                op.note = f"policy says {ORACLE_PERM}: {'held' if allowed else 'not held'}"

            # 2. The truth: actually try it, on something real and something absent.
            for target in ORACLE_TARGETS:
                status = "200 OK"
                verbatim = None
                try:
                    with hood.op(
                        "storage", "storage.objects.get",
                        f"gs://{s.bucket}/{target['object']}",
                        acting_sa=sa, token_source=token_source, expect_denied=False,
                    ) as op:
                        bucket.blob(target["object"]).download_as_text(timeout=10)
                        op.note = "read it"
                except Exception as exc:  # noqa: BLE001
                    status = hood.ops[-1].status
                    verbatim = str(exc)[:300]

                rows.append({
                    "badge": badge["id"],
                    "badge_label": badge["label"],
                    "target": target["id"],
                    "target_label": target["label"],
                    "oracle_allows": allowed,
                    "real_status": status,
                    "real_code": status.split()[0],
                    "verbatim": verbatim,
                })

        # The classification the player has to match.
        for r in rows:
            if r["real_code"] == "200":
                r["truth"] = "worked"
            elif r["real_code"] == "404":
                r["truth"] = "missing"
            else:
                r["truth"] = "denied"

        sessions.track(body.session_id, sessions.SAS_USED, s.sa_admin)
        return hood.envelope(data={
            "permission": ORACLE_PERM,
            "rows": [
                {k: v for k, v in r.items() if k != "truth"} | {"truth": r["truth"]}
                for r in rows
            ],
        })
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)
