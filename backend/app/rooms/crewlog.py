"""CREW LOG -- Firestore.

Flush telemetry before the relay window closes. Rows can go one at a time, which
costs one network round trip each, or in a single batched commit, which costs one
round trip for the lot.

That is the whole lesson and it is not a trick: Firestore's batch writer sends up to
500 operations in one request, so sixty rows is sixty trips or one. The clock in the
room is spent on real latency, so the player loses to physics rather than to a rule
we invented.
"""

from datetime import datetime, timezone

from fastapi import APIRouter
from pydantic import BaseModel, Field

from .. import scoring, sessions
from ..config import COLLECTIONS, settings
from ..gcp.fs import TIMEOUT_S, client_as, doc_path
from google.cloud.firestore_v1.base_query import FieldFilter
from ..hood import Hood
from ._base import fail

router = APIRouter(prefix="/api/crewlog", tags=["crewlog"])

ROOM = "crew_log"

# Firestore caps a batched write at 500 operations. We stay well inside it.
MAX_ROWS = 200


class ReportBody(BaseModel):
    session_id: str = ""
    player: str = Field(default="unknown crew", max_length=40)
    text: str = Field(default="", max_length=500)


@router.post("/report")
def file_report(body: ReportBody):
    """One row, one round trip."""
    s = settings()
    hood = Hood(ROOM)
    try:
        client, token_source = client_as(s.sa_crewlog)
        collection = COLLECTIONS["crew_reports"]
        text = body.text.strip() or "(empty reading)"

        with hood.op(
            "firestore",
            "firestore.documents.create",
            f"{collection}/(auto-id)",
            acting_sa=s.sa_crewlog,
            token_source=token_source,
        ) as op:
            _, ref = client.collection(collection).add(
                {
                    "player": body.player,
                    "session_id": body.session_id,
                    "text": text,
                    "ts": datetime.now(timezone.utc),
                },
                timeout=TIMEOUT_S,
            )
            op.resource = doc_path(collection, ref.id)
            op.note = "one document, one round trip"

        latency = hood.last_latency()
        sessions.track(body.session_id, sessions.FS_DOCS_WRITTEN, f"{collection}/{ref.id}")
        sessions.track(body.session_id, sessions.SAS_USED, s.sa_crewlog)

        return hood.envelope(
            data={"doc_path": f"{collection}/{ref.id}", "rows": 1, "latency_ms": latency}
        )
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)


class FlushBody(BaseModel):
    session_id: str = ""
    player: str = Field(default="unknown crew", max_length=40)
    rows: int = Field(default=60, ge=1, le=MAX_ROWS)


@router.post("/flush")
def flush_batch(body: FlushBody):
    """Many rows, still one round trip."""
    s = settings()
    hood = Hood(ROOM)
    try:
        client, token_source = client_as(s.sa_crewlog)
        collection = COLLECTIONS["crew_reports"]
        now = datetime.now(timezone.utc)

        batch = client.batch()
        for i in range(body.rows):
            ref = client.collection(collection).document()
            batch.set(
                ref,
                {
                    "player": body.player,
                    "session_id": body.session_id,
                    "text": f"telemetry row {i + 1}/{body.rows}",
                    "ts": now,
                },
            )

        with hood.op(
            "firestore",
            "firestore.documents.batchWrite",
            f"{collection} x{body.rows}",
            acting_sa=s.sa_crewlog,
            token_source=token_source,
        ) as op:
            batch.commit(timeout=TIMEOUT_S)
            op.note = f"{body.rows} documents committed in one request"

        latency = hood.last_latency()
        correct = True
        score_delta = scoring.task_score(correct, latency)

        sessions.track(body.session_id, sessions.FS_DOCS_WRITTEN, f"{collection} x{body.rows}")
        sessions.track(body.session_id, sessions.SAS_USED, s.sa_crewlog)
        sessions.add_score(body.session_id, ROOM, score_delta)
        sessions.record_event(
            body.session_id, body.player, ROOM, "flush_telemetry",
            correct, latency, score_delta, f"{collection} x{body.rows}",
        )

        return hood.envelope(
            data={
                "rows": body.rows,
                "latency_ms": latency,
                "per_row_ms": round(latency / body.rows, 2),
                "score_delta": score_delta,
            }
        )
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)


# Measured against the real service on 2026-09-01: a single commit carried 2,000
# writes without complaint, so the widely-repeated "500 per batch" is not a wall we
# can honestly put in front of the player. Firestore bounds a commit by request size,
# not by a fixed count. What actually costs time is round trips, so the task is a
# latency target and the player finds the shape of the curve by measuring it.
CHUNK_ROWS = 600
CHUNK_TARGET_MS = 800


class ChunkBody(BaseModel):
    session_id: str = ""
    player: str = Field(default="unknown crew", max_length=40)
    rows: int = Field(default=750, ge=1, le=2000)
    chunk_size: int = Field(default=500, ge=1, le=2000)


@router.post("/chunk")
def chunk(body: ChunkBody):
    """Commit `rows` documents in batches of `chunk_size`.

    A chunk over Firestore's 500-operation limit is sent anyway: the refusal that comes
    back is Google's, quoted verbatim, which is the entire point of the task.
    """
    s = settings()
    hood = Hood(ROOM)
    try:
        client, token_source = client_as(s.sa_crewlog)
        collection = COLLECTIONS["crew_reports"]
        now = datetime.now(timezone.utc)

        commits = (body.rows + body.chunk_size - 1) // body.chunk_size
        written = 0
        per_commit = []
        failure = None

        for i in range(commits):
            size = min(body.chunk_size, body.rows - written)
            batch = client.batch()
            for j in range(size):
                batch.set(
                    client.collection(collection).document(),
                    {
                        "player": body.player,
                        "session_id": body.session_id,
                        "text": f"chunk {i + 1}/{commits} row {j + 1}",
                        "ts": now,
                    },
                )
            with hood.op(
                "firestore",
                "firestore.documents.batchWrite",
                f"{collection} x{size}",
                acting_sa=s.sa_crewlog,
                token_source=token_source,
                expect_denied=False,
            ) as op:
                try:
                    batch.commit(timeout=TIMEOUT_S)
                    written += size
                    per_commit.append({"rows": size, "ms": 0})
                    op.note = f"commit {i + 1} of {commits}"
                except Exception as exc:  # noqa: BLE001
                    # Recorded, not raised: an over-sized batch failing IS the lesson.
                    op.status = "400 InvalidArgument"
                    op.error_verbatim = str(exc)[:400]
                    failure = str(exc)[:400]
            if per_commit:
                per_commit[-1]["ms"] = hood.ops[-1].latency_ms
            if failure:
                break

        latency = hood.total_ms
        correct = failure is None and written == body.rows and latency <= CHUNK_TARGET_MS
        score_delta = scoring.task_score(correct, latency) if correct else 0

        sessions.track(body.session_id, sessions.FS_DOCS_WRITTEN, f"{collection} x{written}")
        sessions.add_score(body.session_id, ROOM, score_delta)
        sessions.record_event(
            body.session_id, body.player, ROOM, "chunk",
            correct, latency, score_delta, f"{written} rows in {len(per_commit)} commits",
        )

        return hood.envelope(
            data={
                "rows": body.rows, "chunk_size": body.chunk_size,
                "commits_attempted": commits, "commits_ok": len(per_commit),
                "written": written, "target_ms": CHUNK_TARGET_MS,
                "per_commit": per_commit,
                "error_verbatim": failure, "correct": correct,
                "latency_ms": latency, "score_delta": score_delta,
            }
        )
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)


# ---------------------------------------------------------------------------
# TALLY -- what a read actually costs.
#
# Firestore bills you per document read, not per query. Streaming a collection to
# count it reads every document and bills for every one; the count() aggregation
# returns the same number and bills a fraction of it. Nothing else in this game makes
# Firestore's cost model visible, and it is the thing that surprises people on their
# first invoice.
# ---------------------------------------------------------------------------

# Google bills aggregation queries per 1,000 index entries scanned, rounded up, and
# charges a minimum of one document read per query.
AGG_ENTRIES_PER_READ = 1000


class TallyBody(BaseModel):
    session_id: str = ""
    player: str = "unknown crew"
    mode: str = "stream"          # 'stream' or 'aggregate'


@router.post("/tally")
def tally(body: TallyBody):
    """Count the session's rows two ways, and report what each really cost."""
    s = settings()
    hood = Hood(ROOM)
    try:
        collection = COLLECTIONS["crew_reports"]
        client, token_source = client_as(s.sa_crewlog)
        col = client.collection(collection)
        query = col.where(filter=FieldFilter("session_id", "==", body.session_id or "none"))

        if body.mode == "aggregate":
            with hood.op(
                "firestore", "firestore.documents.runAggregationQuery",
                f"{collection} where session_id == {body.session_id}",
                acting_sa=s.sa_crewlog, token_source=token_source,
            ) as op:
                result = query.count().get(timeout=TIMEOUT_S)
                count = int(result[0][0].value)
                # One read per 1,000 index entries, minimum one.
                billed = max(1, -(-count // AGG_ENTRIES_PER_READ))
                op.note = f"{count} rows counted, {billed} document read(s) billed"
        else:
            with hood.op(
                "firestore", "firestore.documents.runQuery",
                f"{collection} where session_id == {body.session_id}",
                acting_sa=s.sa_crewlog, token_source=token_source,
            ) as op:
                docs = list(query.stream(timeout=TIMEOUT_S))
                count = len(docs)
                billed = max(1, count)   # every document that came back is a billed read
                op.note = f"{count} documents streamed, {billed} document read(s) billed"

        return hood.envelope(data={
            "mode": body.mode,
            "count": count,
            "billed_reads": billed,
            "latency_ms": hood.last_latency(),
        })
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)
