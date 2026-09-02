"""OBSERVATORY -- BigQuery.

A long-range sensor array that bills you for the volume of space it sweeps. That is
not a metaphor: BigQuery charges for bytes scanned, and because storage is columnar,
`SELECT *` reads every column of every row you touch while naming three columns reads
three. The bill is decided by the shape of the query, not by how many rows come back.

The deck exploits a seam the game already had. `sessions.record_event` writes
deliberately flat documents to `events` so that a Firestore export could point at
BigQuery later -- so the table you are querying is the real record of everyone who has
played this, including the run you are in.

Two things make this teachable and cheap at once: a dry run prices a query without
running it or costing anything, and `maximumBytesBilled` makes Google refuse a query
that would cost more than you said. The player declares a budget; the server enforces
its own ceiling regardless, because a player-declared budget is a lesson, not a
guardrail.
"""

from fastapi import APIRouter
from google.api_core import exceptions as gexc
from google.cloud import bigquery
from pydantic import BaseModel, Field

from .. import sessions
from ..config import settings
from ..errors import NotConfigured, require
from ..hood import Hood
from ..impersonate import creds_for
from ._base import fail

router = APIRouter(prefix="/api/observatory", tags=["observatory"])

ROOM = "observatory"

SETUP_STEP = "Create the BigQuery dataset and load the events table (setup.md §15)"

# Whatever the player declares, the server never lets a single query bill more than
# this. The free tier is 1 TiB/month across everyone playing.
HARD_CAP_BYTES = 200 * 1024 * 1024        # 200 MiB

QUERIES = [
    {
        "id": "star",
        "label": "SELECT *",
        "sql": "SELECT * FROM `{table}`",
        "why": "every column of every row",
    },
    {
        "id": "star_limit",
        "label": "SELECT * ... LIMIT 10",
        "sql": "SELECT * FROM `{table}` LIMIT 10",
        "why": "the one people expect to be cheap",
    },
    {
        "id": "columns",
        "label": "SELECT room, ms",
        "sql": "SELECT room, ms FROM `{table}`",
        "why": "two columns, all rows",
    },
    {
        "id": "counted",
        "label": "SELECT room, COUNT(*)",
        "sql": "SELECT room, COUNT(*) AS n FROM `{table}` GROUP BY room ORDER BY n DESC",
        "why": "an aggregate over one column",
    },
]
_BY_ID = {q["id"]: q for q in QUERIES}


def _client() -> tuple[bigquery.Client, str]:
    s = settings()
    project = require(s.project_id, "PROJECT_ID", "Set PROJECT_ID (setup.md §2)")
    creds, token_source = creds_for(s.sa_scanner)
    return bigquery.Client(project=project, credentials=creds), token_source


def _table() -> str:
    s = settings()
    return f"{s.project_id}.{s.bq_dataset}.events"


class ScanBody(BaseModel):
    session_id: str = ""
    player: str = "unknown crew"
    query_id: str = "star"
    dry_run: bool = True
    budget_mib: int = Field(default=200, ge=1, le=1024)


@router.post("/queries")
def list_queries():
    hood = Hood(ROOM)
    return hood.envelope(data={
        "table": _table(),
        "queries": [{k: v for k, v in q.items() if k != "sql"} for q in QUERIES],
        "hard_cap_mib": HARD_CAP_BYTES // (1024 * 1024),
    })


@router.post("/scan")
def scan(body: ScanBody):
    """Price a query for free, or run it under a cap Google itself enforces."""
    s = settings()
    hood = Hood(ROOM)
    try:
        spec = _BY_ID.get(body.query_id)
        if spec is None:
            raise LookupError(f"no query {body.query_id!r} on this deck")

        client, token_source = _client()
        sql = spec["sql"].format(table=_table())

        declared = min(body.budget_mib * 1024 * 1024, HARD_CAP_BYTES)
        cfg = bigquery.QueryJobConfig(
            dry_run=body.dry_run,
            use_query_cache=False,          # a cached query scans nothing and teaches nothing
        )
        if not body.dry_run:
            cfg.maximum_bytes_billed = declared

        method = "bigquery.jobs.query (dryRun)" if body.dry_run else "bigquery.jobs.query"
        refused = None
        bytes_processed = 0
        rows = []

        try:
            with hood.op(
                "bigquery", method, _table(),
                acting_sa=s.sa_scanner, token_source=token_source,
            ) as op:
                job = client.query(sql, job_config=cfg)
                if body.dry_run:
                    # A dry run never executes: it returns the estimate and stops.
                    bytes_processed = job.total_bytes_processed
                    op.note = f"estimated {bytes_processed:,} bytes, scanned nothing"
                else:
                    result = job.result(timeout=25)
                    bytes_processed = job.total_bytes_processed or 0
                    rows = [dict(r) for r in list(result)[:12]]
                    op.note = f"billed {bytes_processed:,} bytes"
        except gexc.Forbidden as exc:
            if "maximumBytesBilled" not in str(exc) and "exceed" not in str(exc).lower():
                raise
            refused = str(exc)
        except gexc.BadRequest as exc:
            if "maximumBytesBilled" not in str(exc):
                raise
            refused = str(exc)

        mib = bytes_processed / (1024 * 1024)
        return hood.envelope(data={
            "query_id": body.query_id,
            "label": spec["label"],
            "sql": sql,
            "dry_run": body.dry_run,
            "bytes": bytes_processed,
            "mib": round(mib, 3),
            # $6.25 per TiB, Google's on-demand analysis price.
            "usd": round(bytes_processed / (1024 ** 4) * 6.25, 6),
            "declared_mib": declared // (1024 * 1024),
            "refused": refused,
            "rows": rows,
        })
    except gexc.NotFound as exc:
        return fail(hood, NotConfigured(str(exc), SETUP_STEP))
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)
