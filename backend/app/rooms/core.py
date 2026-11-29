"""Config, health probes, session lifecycle and the end-of-game summary."""

import logging
import time
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FuturesTimeout

import google.auth
from fastapi import APIRouter
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from .. import sessions
from ..config import COLLECTIONS, settings
from ..errors import NotConfigured, require, translate
from ..gcp import gcs, metadata
from ..gcp.fs import ambient_client, ambient_sa
from ..hood import Hood
from ..impersonate import creds_for
from ._base import fail

router = APIRouter(prefix="/api", tags=["core"])


@router.get("/config")
def config():
    s = settings()
    return {
        "ok": True,
        "data": {
            "project_id": s.project_id,
            "region": s.region,
            "bucket": s.bucket,
            "firebase": s.firebase,
            "collections": COLLECTIONS,
        },
        "error": None,
        "under_the_hood": None,
    }


PROBE_TIMEOUT_S = 10


def _request():
    from google.auth.transport.requests import Request

    return Request()


def _probe_firestore(hood: Hood):
    with hood.op(
        "firestore",
        "firestore.documents.list",
        COLLECTIONS["leaderboard"],
        acting_sa=ambient_sa(),
        token_source="adc (game core)",
    ) as op:
        list(
            ambient_client()
            .collection(COLLECTIONS["leaderboard"])
            .limit(1)
            .stream(timeout=PROBE_TIMEOUT_S)
        )
        op.note = "read one leaderboard doc"


def _probe_storage(hood: Hood):
    """Probe with objects.list, not buckets.get.

    sa-storage holds roles/storage.objectAdmin, which covers objects and deliberately
    not bucket metadata. Reading the bucket resource would 403 -- correctly -- so the
    probe asks the question this identity is actually allowed to ask.
    """
    s = settings()
    require(s.bucket, "BUCKET", "Create the crates bucket and set BUCKET (setup.md §4)")
    client, token_source = gcs.client_as(s.sa_storage)
    with hood.op(
        "storage",
        "storage.objects.list",
        f"gs://{s.bucket}/crates/",
        acting_sa=s.sa_storage,
        token_source=token_source,
    ) as op:
        page = client.list_blobs(
            s.bucket, prefix="crates/", max_results=1, timeout=PROBE_TIMEOUT_S
        )
        op.note = f"{len(list(page))} object(s) visible"


def _probe_iam(hood: Hood):
    s = settings()
    with hood.op(
        "iamcredentials",
        "iamcredentials.serviceAccounts.generateAccessToken",
        s.sa_reactor,
        acting_sa=ambient_sa(),
        token_source="adc (game core)",
    ) as op:
        creds, _ = creds_for(s.sa_reactor)
        creds.refresh(_request())
        op.note = "minted a short-lived token for the reactor's service account"


@router.get("/health/trace")
def health_trace():
    """Step-by-step timings of the credential and client setup path.

    When something upstream hangs, "which call, and for how long" is the only
    question worth answering, and the answer belongs in the logs of the machine that
    is actually stuck rather than in a guess.
    """
    log = logging.getLogger("trace")
    steps = []

    def step(name, fn):
        t0 = time.perf_counter()
        try:
            value = fn()
            ms = round((time.perf_counter() - t0) * 1000)
            steps.append({"step": name, "ms": ms, "ok": True, "value": str(value)[:120]})
        except Exception as exc:  # noqa: BLE001
            ms = round((time.perf_counter() - t0) * 1000)
            steps.append({"step": name, "ms": ms, "ok": False, "error": f"{type(exc).__name__}: {exc}"[:300]})
        log.warning("trace step=%s %s", name, steps[-1])
        return steps[-1]

    s = settings()

    step("metadata.identity", metadata.identity)
    step("google.auth.default", lambda: google.auth.default()[1])
    step("impersonate.creds_for(sa-storage)", lambda: creds_for(s.sa_storage)[1])
    step("storage.objects.list", lambda: len(list(
        gcs.client_as(s.sa_storage)[0]
        .list_blobs(s.bucket, prefix="crates/", max_results=1, timeout=8))))
    step("firestore.read", lambda: len(list(
        ambient_client().collection(COLLECTIONS["leaderboard"]).limit(1).stream(timeout=8))))

    return {"ok": True, "data": {"steps": steps}, "error": None, "under_the_hood": None}


@router.get("/health/deps")
def health_deps():
    """One real probe per dependency, run concurrently and strictly time-boxed.

    This is the ship-systems board in the lobby. Every green tick is backed by an
    actual API call. Probes are bounded because an unconfigured project must fail
    fast and say what is missing -- a lobby that hangs teaches nothing.
    """
    s = settings()
    hood = Hood("lobby")

    if not s.project_id:
        return hood.envelope(
            data={
                "project_id": "",
                "services": [
                    {
                        "name": name,
                        "ok": False,
                        "latency_ms": 0,
                        "hint": "Set PROJECT_ID (copy .env.example to .env, then setup.md §2)",
                        "error": "PROJECT_ID is not set, so there is no project to call.",
                    }
                    for name in ("firestore", "storage", "iam")
                ],
            }
        )

    probes = {"firestore": _probe_firestore, "storage": _probe_storage, "iam": _probe_iam}
    services = []

    pool = ThreadPoolExecutor(max_workers=len(probes))
    try:
        futures = {name: pool.submit(fn, hood) for name, fn in probes.items()}
        # One shared deadline for the whole board. Waiting on each future in turn with
        # its own timeout would stack them, and three stalled probes would blow past
        # Cloud Run's request timeout instead of reporting three honest failures.
        deadline = time.monotonic() + PROBE_TIMEOUT_S + 2
        for name, future in futures.items():
            entry = {"name": name, "ok": True, "latency_ms": 0}
            try:
                future.result(timeout=max(0.1, deadline - time.monotonic()))
            except FuturesTimeout:
                entry.update(
                    ok=False,
                    hint="The service did not answer in time. Check network or setup.md.",
                    error=f"probe exceeded {PROBE_TIMEOUT_S}s",
                )
            except NotConfigured as exc:
                entry.update(ok=False, hint=exc.step, error=str(exc))
            except Exception as exc:  # noqa: BLE001
                info = translate(exc)
                entry.update(ok=False, hint=info.missing_setup_step, error=info.message_verbatim)
            services.append(entry)
    finally:
        pool.shutdown(wait=False)

    # Attribute each probe's measured latency back to its service.
    by_service = {"firestore": "firestore", "storage": "storage", "iamcredentials": "iam"}
    for op in hood.ops:
        name = by_service.get(op.service)
        for entry in services:
            if entry["name"] == name:
                entry["latency_ms"] = op.latency_ms

    order = list(probes)
    services.sort(key=lambda e: order.index(e["name"]))
    return hood.envelope(data={"services": services, "project_id": s.project_id})


class StartBody(BaseModel):
    player: str = Field(default="unknown crew", max_length=40)


@router.post("/session/start")
def session_start(body: StartBody):
    hood = Hood("lobby")
    try:
        with hood.op(
            "firestore",
            "firestore.documents.create",
            f"{sessions.SESSIONS}/(new)",
            acting_sa=ambient_sa(),
            token_source="adc (game core)",
        ):
            data = sessions.start(body.player.strip() or "unknown crew")
        return hood.envelope(data=data)
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)


@router.post("/session/{session_id}/finish")
def session_finish(session_id: str):
    hood = Hood("lobby")
    try:
        with hood.op(
            "firestore",
            "firestore.documents.write",
            f"{sessions.LEADERBOARD}/{session_id}",
            acting_sa=ambient_sa(),
            token_source="adc (game core)",
        ):
            data = sessions.finish(session_id)
        return hood.envelope(data=data)
    except LookupError as exc:
        return JSONResponse(
            status_code=404,
            content=hood.envelope(
                error={"kind": "not_found", "message_verbatim": str(exc), "missing_setup_step": None}
            ),
        )
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)


@router.get("/session/{session_id}/summary")
def session_summary(session_id: str):
    """The real-resource manifest.

    Rather than replaying what we recorded, this re-checks live GCP: it lists the
    bucket to see which crates still exist. That is how the player watches the
    lifecycle rule and the cleanup actually work instead of taking our word for it.
    """
    s = settings()
    hood = Hood("lobby")
    try:
        data = sessions.get(session_id)
        if data is None:
            raise LookupError(f"session {session_id} not found")

        res = data.get("resources", {})
        recorded_objects = list(res.get(sessions.GCS_OBJECTS, []))
        alive: set[str] | None = None

        if recorded_objects and s.bucket:
            try:
                client, token_source = gcs.client_as(s.sa_storage)
                with hood.op(
                    "storage",
                    "storage.objects.list",
                    f"gs://{s.bucket}/crates/{session_id}/",
                    acting_sa=s.sa_storage,
                    token_source=token_source,
                ) as op:
                    blobs = list(
                        client.list_blobs(s.bucket, prefix=f"crates/{session_id}/")
                    )
                    alive = {b.name for b in blobs}
                    op.note = f"{len(alive)} object(s) still present right now"
            except Exception:  # noqa: BLE001 - summary still renders if listing fails
                alive = None

        return hood.envelope(
            data={
                "player": data.get("player"),
                "score": data.get("score", 0),
                "rooms_completed": data.get("rooms_completed", []),
                "quota_usage": data.get("quota_usage", {}),
                "gcs_cleanup_verified": alive is not None and not alive,
                "resources": {
                    "gcs_objects": [
                        {"name": n, "still_exists": (n in alive) if alive is not None else None,
                         "check_status": "checked" if alive is not None else "unavailable"} for n in recorded_objects
                    ],
                    "sql_tables": [
                        {"name": t, "dropped": t in res.get(sessions.SQL_TABLES_DROPPED, [])}
                        for t in res.get(sessions.SQL_TABLES_CREATED, [])
                    ],
                    "fs_docs": res.get(sessions.FS_DOCS_WRITTEN, []),
                    "instances_seen": res.get(sessions.INSTANCES_SEEN, []),
                    "sas_used": res.get(sessions.SAS_USED, []),
                },
            }
        )
    except LookupError as exc:
        return JSONResponse(
            status_code=404,
            content=hood.envelope(
                error={"kind": "not_found", "message_verbatim": str(exc), "missing_setup_step": None}
            ),
        )
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)
