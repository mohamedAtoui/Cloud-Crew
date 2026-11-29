"""REACTOR -- Cloud Run.

Task: traffic surge. Every ping is answered by some container instance, which reads
its own id from the metadata server and stamps a heartbeat into Firestore. The wall
gauge counts distinct instances seen in the last 60 seconds, so the player watches
Google's autoscaler spin containers up under load and let them go when the load stops.

Running locally there is exactly one process and no autoscaler. The room says so
rather than pretending -- that honesty is the whole point of the ship.
"""

import base64
import json
import random
import secrets
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter
from google.cloud.firestore_v1 import FieldFilter
from pydantic import BaseModel, Field

from .. import scoring, sessions
from ..config import COLLECTIONS, settings
from ..gcp import gcs, metadata, runadmin
from ..gcp.fs import TIMEOUT_S, client_as
from ..impersonate import creds_for
from ..hood import Hood
from ._base import fail

router = APIRouter(prefix="/api/reactor", tags=["reactor"])

ROOM = "reactor"
WINDOW_S = 60
STALE_AFTER_S = 600


class PingBody(BaseModel):
    session_id: str = ""
    player: str = "unknown crew"


@router.post("/ping")
def ping(body: PingBody):
    """One unit of load. Real work, on purpose.

    The service runs with concurrency=1, so each in-flight request occupies a whole
    instance -- which is exactly why mashing the button forces Google to start more
    of them.
    """
    s = settings()
    hood = Hood(ROOM)
    try:
        with hood.op(
            "metadata",
            "computeMetadata/v1/instance/id",
            "metadata.google.internal",
            acting_sa="the container itself",
            token_source="metadata server",
        ) as op:
            me = metadata.register_request()
            op.note = f"instance {me['instance_id']} ({me['environment']})"

        client, token_source = client_as(s.sa_reactor)
        collection = COLLECTIONS["reactor_instances"]
        now = datetime.now(timezone.utc)

        with hood.op(
            "firestore",
            "firestore.documents.write",
            f"{collection}/{me['instance_id']}",
            acting_sa=s.sa_reactor,
            token_source=token_source,
        ) as op:
            doc = client.collection(collection).document(me["instance_id"])
            payload = {
                "instance_id": me["instance_id"],
                "environment": me["environment"],
                "zone": me["zone"],
                "last_seen": now,
                "request_count": me["request_count"],
            }
            if me["cold_start"]:
                payload["first_seen"] = now
                payload["cold_start_at"] = now
            doc.set(payload, merge=True)
            op.note = "heartbeat; the wall gauge is a realtime listener on this collection"

        sessions.track(body.session_id, sessions.INSTANCES_SEEN, me["instance_id"])
        sessions.track(body.session_id, sessions.SAS_USED, s.sa_reactor)

        return hood.envelope(
            data={
                **me,
                "served_by_note": (
                    "This response came from that container instance."
                    if me["environment"] == "cloud-run"
                    else "Local mode: one uvicorn process, no autoscaler exists here. "
                    "Deploy to Cloud Run to watch this climb."
                ),
            }
        )
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)


class CompleteBody(BaseModel):
    session_id: str = ""
    player: str = "unknown crew"


@router.post("/complete")
def complete(body: CompleteBody):
    """Score the surge from Firestore, not from whatever the browser claims."""
    s = settings()
    hood = Hood(ROOM)
    try:
        client, token_source = client_as(s.sa_reactor)
        collection = COLLECTIONS["reactor_instances"]
        cutoff = datetime.now(timezone.utc) - timedelta(seconds=WINDOW_S)

        with hood.op(
            "firestore",
            "firestore.documents.list",
            collection,
            acting_sa=s.sa_reactor,
            token_source=token_source,
        ) as op:
            docs = [d.to_dict() for d in client.collection(collection).stream()]
            live = [d for d in docs if _last_seen(d) and _last_seen(d) >= cutoff]
            op.note = f"{len(live)} instance(s) seen in the last {WINDOW_S}s"

        instances = sorted({d["instance_id"] for d in live if d.get("instance_id")})
        latency = hood.last_latency()
        score_delta = scoring.reactor_score(len(instances))

        sessions.add_score(body.session_id, ROOM, score_delta)
        sessions.record_event(
            body.session_id, body.player, ROOM, "traffic_surge",
            bool(instances), latency, score_delta, f"{len(instances)} instances",
        )

        return hood.envelope(
            data={
                "instances": instances,
                "distinct_instances": len(instances),
                "window_seconds": WINDOW_S,
                "score_delta": score_delta,
                "latency_ms": latency,
            }
        )
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)


def _last_seen(doc: dict):
    value = doc.get("last_seen")
    return value if isinstance(value, datetime) else None


# --------------------------------------------------------------------- triage
#
# Five real calls, each engineered to fail in a different, repeatable way. Nothing is
# mocked: the payloads the player sorts are the ones Google actually returned.

CAUSES = [
    {"id": "denied", "label": "no permission"},
    {"id": "missing", "label": "not there"},
    {"id": "taken", "label": "name taken"},
    {"id": "precondition", "label": "changed under you"},
    {"id": "unindexed", "label": "needs an index"},
]


class TriageBody(BaseModel):
    session_id: str = ""
    player: str = "unknown crew"


def _status_from(text: str) -> str:
    head = text[:60]
    for code, label in (("404", "404 NotFound"), ("409", "409 Conflict"),
                        ("412", "412 PreconditionFailed"), ("403", "403 Forbidden"),
                        ("400", "400 FailedPrecondition")):
        if head.startswith(code) or f" {code} " in head:
            return label
    return "ERROR"


def _capture(hood: Hood, cause, service, method, resource, acting_sa, token_source, fn):
    """Run something expected to fail and keep whatever came back."""
    with hood.op(service, method, resource,
                 acting_sa=acting_sa, token_source=token_source) as op:
        try:
            fn()
            op.note = "unexpectedly succeeded"
        except Exception as exc:  # noqa: BLE001
            text = str(exc)
            op.status = _status_from(text)
            op.error_verbatim = text[:500]
    last = hood.ops[-1]
    return {
        "id": cause,
        "card": secrets.token_hex(3),
        "status": last.status,
        "verbatim": (last.error_verbatim or "")[:500],
        "method": method,
        "resource": resource,
        "latency_ms": last.latency_ms,
    }


@router.post("/triage/deal")
def triage_deal(body: TriageBody):
    """Deal five genuine failures."""
    s = settings()
    hood = Hood(ROOM)
    try:
        client, token_source = gcs.client_as(s.sa_storage)
        smith, smith_tok = gcs.client_as(s.sa_bucketsmith)
        intern = s.badge_sa("intern")
        intern_creds, intern_tok = creds_for(intern)
        fsc, fs_tok = client_as(s.sa_crewlog)

        def missing():
            client.bucket(s.bucket).blob("nowhere/ghost.txt").download_as_text(timeout=10)

        def denied():
            (gcs.client_as_credentials(intern_creds).bucket(s.bucket)
                .blob("admin/cargo-manifest.txt").download_as_text(timeout=10))

        def precondition():
            # "create only if absent", aimed at something that is very much present.
            blob = client.bucket(s.bucket).blob("admin/cargo-manifest.txt")
            blob.upload_from_string("overwrite attempt", if_generation_match=0, timeout=10)

        def unindexed():
            q = (fsc.collection(COLLECTIONS["crew_reports"])
                 .where(filter=FieldFilter("player", "==", "nobody"))
                 .order_by("ts"))
            list(q.limit(1).stream(timeout=10))

        cards = [
            _capture(hood, "missing", "storage", "storage.objects.get",
                     f"gs://{s.bucket}/nowhere/ghost.txt", s.sa_storage, token_source, missing),
            _capture(hood, "denied", "storage", "storage.objects.get",
                     f"gs://{s.bucket}/admin/cargo-manifest.txt", intern, intern_tok, denied),
            _capture(hood, "taken", "storage", "storage.buckets.insert",
                     "gs://test", s.sa_bucketsmith, smith_tok,
                     lambda: smith.create_bucket("test")),
            _capture(hood, "precondition", "storage", "storage.objects.insert",
                     f"gs://{s.bucket}/admin/cargo-manifest.txt", s.sa_storage,
                     token_source, precondition),
            _capture(hood, "unindexed", "firestore", "firestore.documents.runQuery",
                     COLLECTIONS["crew_reports"], s.sa_crewlog, fs_tok, unindexed),
        ]

        # The true cause travels back in an opaque token rather than on the cards, so
        # the panel cannot mark its own homework.
        random.shuffle(cards)
        token = base64.b64encode(
            json.dumps({c["card"]: c.pop("id") for c in cards}).encode()
        ).decode()
        return hood.envelope(data={"cards": cards, "causes": CAUSES, "token": token})
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)


class TriageAnswer(BaseModel):
    session_id: str = ""
    player: str = "unknown crew"
    token: str = ""
    answers: dict[str, str] = {}


@router.post("/triage/answer")
def triage_answer(body: TriageAnswer):
    hood = Hood(ROOM)
    truth = json.loads(base64.b64decode(body.token or "e30=").decode())
    results = [
        {"card": k, "chosen": v, "actual": truth.get(k), "right": truth.get(k) == v}
        for k, v in body.answers.items()
    ]
    right = sum(r["right"] for r in results)
    total = max(len(results), 1)
    correct = right >= total - 1
    score_delta = scoring.task_score(correct, 0) if correct else 0
    sessions.add_score(body.session_id, ROOM, score_delta)
    sessions.record_event(body.session_id, body.player, ROOM, "triage",
                          correct, 0, score_delta, f"{right}/{total}")
    return hood.envelope(data={"results": results, "right": right, "total": total,
                               "correct": correct, "score_delta": score_delta})


# ---------------------------------------------------------------------------
# CEILING -- read the spec sheet, then find the wall.
#
# Cloud Run's arithmetic is not complicated, but almost nobody does it before their
# first surprise: instances is roughly concurrent requests divided by concurrency,
# hard-capped by max-instances, and everything past that queues and then gets shed.
# This ship runs at concurrency 1 and max 5, so twelve simultaneous requests do not
# produce twelve containers -- they produce five and a pile of refusals.
#
# The spec is read live from the Cloud Run Admin API rather than restated from our
# source, so the deck teaches the deployment that actually exists. It is read-only: the
# game IS this service, and rewriting its own configuration mid-run would redeploy the
# room the player is standing in.
# ---------------------------------------------------------------------------


class SpecBody(BaseModel):
    session_id: str = ""
    player: str = "unknown crew"


@router.post("/spec")
def spec(body: SpecBody):
    """What is this service actually configured to do?"""
    s = settings()
    hood = Hood(ROOM)
    try:
        ident = metadata.identity()
        if ident["environment"] != "cloud-run":
            # Same honesty as the surge task: no autoscaler here, and we say so rather
            # than reading a spec that describes somewhere else.
            return hood.envelope(data={
                "environment": "local",
                "why": "There is no Cloud Run service in front of this process, so there "
                       "is no revision to read and no ceiling to find. Deploy it "
                       "(setup.md §13) and this deck reads the real one.",
            })

        with hood.op(
            "run", "run.projects.locations.services.get", runadmin.service_name(),
            acting_sa=s.sa_reactor, token_source="impersonated",
        ) as op:
            svc, token_source = runadmin.get_service(s.sa_reactor)
            op.token_source = token_source
            op.note = "the live revision, not a constant in our source"

        spec = runadmin.spec_of(svc)
        return hood.envelope(data={"environment": "cloud-run", "spec": spec})
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)


class CeilingBody(BaseModel):
    session_id: str = ""
    player: str = "unknown crew"
    fired: int = Field(default=0, ge=0, le=64)
    predicted_instances: int = Field(default=0, ge=0, le=64)
    predicted_shed: int = Field(default=0, ge=0, le=64)


@router.post("/ceiling")
def ceiling(body: CeilingBody):
    """Grade the prediction against instances Firestore actually recorded."""
    s = settings()
    hood = Hood(ROOM)
    try:
        client, token_source = client_as(s.sa_reactor)
        cutoff = datetime.now(timezone.utc) - timedelta(seconds=WINDOW_S)

        with hood.op(
            "firestore", "firestore.documents.list", COLLECTIONS["reactor_instances"],
            acting_sa=s.sa_reactor, token_source=token_source,
        ) as op:
            docs = list(
                client.collection(COLLECTIONS["reactor_instances"])
                .stream(timeout=TIMEOUT_S)
            )
            live = {
                d.id for d in docs
                if (d.to_dict().get("last_seen") is not None
                    and d.to_dict()["last_seen"] >= cutoff)
            }
            op.note = f"{len(live)} distinct instance(s) in the last {WINDOW_S}s"

        real_instances = len(live)
        # Anything the browser could not get an instance for came back as a refusal.
        real_shed = max(0, body.fired - real_instances) if body.fired else 0

        inst_ok = body.predicted_instances == real_instances
        # Shedding depends on how the burst interleaved, so judge it by direction.
        shed_ok = (body.predicted_shed > 0) == (real_shed > 0)
        passed = inst_ok and shed_ok

        score_delta = scoring.reactor_score(real_instances) + (60 if passed else 0)
        sessions.add_score(body.session_id, ROOM, score_delta)
        sessions.record_event(
            body.session_id, body.player, ROOM, "ceiling",
            correct=passed, latency_ms=hood.total_ms, score_delta=score_delta,
        )

        return hood.envelope(data={
            "fired": body.fired,
            "real_instances": real_instances,
            "real_shed": real_shed,
            "predicted_instances": body.predicted_instances,
            "predicted_shed": body.predicted_shed,
            "instances_ok": inst_ok,
            "shed_ok": shed_ok,
            "passed": passed,
            "score_delta": score_delta,
            "instances": sorted(live),
        })
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)
