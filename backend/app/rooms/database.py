"""DATABASE -- Cloud SQL for Postgres.

Two tasks, both against a real database. The roster repair runs real SQL assembled
from server-side fragments and compares the result set to a reference query, because a
join on the wrong key does not error -- it quietly answers a different question. The
index task measures a real sequential scan, creates a real index, and measures again.

Tables are per session, prefixed cc_, and dropped when the deck is closed.
"""

import json

from fastapi import APIRouter
from pydantic import BaseModel, Field

from .. import scoring, sessions
from ..config import settings
from ..gcp import sql
from ..hood import Hood
from ._base import fail

router = APIRouter(prefix="/api/db", tags=["database"])

ROOM = "database"

SCAN_ROWS = 150_000
NEEDLE = "scan-0099999"
SPEEDUP_TARGET = 5.0

# The client sends fragment ids only. The SQL is assembled here, from this list, so
# nothing the browser says can reach the database as text.
FRAGMENTS = [
    {"id": "f_id_id", "text": "r.id = d.id"},
    {"id": "f_deck_id", "text": "r.deck_id = d.id"},
    {"id": "f_name_label", "text": "r.name = d.label"},
    {"id": "f_id_label", "text": "r.id = d.label"},
]
_FRAG = {f["id"]: f["text"] for f in FRAGMENTS}
CORRECT_FRAGMENT = "f_deck_id"


def _open(hood: Hood):
    s = settings()
    with hood.op("cloudsql", "cloudsql.instances.connect",
                 s.instance_connection_name, acting_sa=s.sa_database,
                 token_source="impersonated") as op:
        conn, token_source = sql.connect()
        op.token_source = token_source
        op.note = "TLS tunnel via the SQL Admin API"
    return conn


class SessionBody(BaseModel):
    session_id: str = ""
    player: str = Field(default="unknown crew", max_length=40)


@router.post("/open")
def open_deck(body: SessionBody):
    """Create this session's tables. Safe to call again."""
    s = settings()
    hood = Hood(ROOM)
    conn = None
    try:
        conn = _open(hood)
        roster, decks, scans = (sql.table(body.session_id, k) for k in ("roster", "decks", "scans"))

        with hood.op("cloudsql", "sql.ddl", f"{roster}, {decks}, {scans}",
                     acting_sa=s.sa_database, token_source="impersonated") as op:
            sql.run(conn, f"DROP TABLE IF EXISTS {roster}")
            sql.run(conn, f"DROP TABLE IF EXISTS {decks}")
            sql.run(conn, f"DROP TABLE IF EXISTS {scans}")
            sql.run(conn, f"CREATE TABLE {decks} (id INT PRIMARY KEY, label TEXT NOT NULL)")
            sql.run(conn, f"""CREATE TABLE {roster} (
                id INT PRIMARY KEY, name TEXT NOT NULL, deck_id INT NOT NULL)""")
            sql.run(conn, f"""INSERT INTO {decks} VALUES
                (1,'REACTOR'),(2,'STORAGE BAY'),(3,'CREW LOG'),(4,'ADMIN')""")
            sql.run(conn, f"""INSERT INTO {roster} VALUES
                (1,'Rex',3),(2,'Nova',1),(3,'Juno',4),(4,'Vega',2),(5,'Pike',1)""")
            sql.run(conn, f"CREATE TABLE {scans} (id INT PRIMARY KEY, note TEXT NOT NULL)")
            sql.run(conn, f"""INSERT INTO {scans}
                SELECT g, 'scan-' || lpad(g::text, 7, '0') FROM generate_series(1, {SCAN_ROWS}) g""")
            conn.commit()
            op.note = f"2 lookup tables and {SCAN_ROWS:,} scan rows"

        sql.register(conn, [roster, decks, scans])
        sessions.track(body.session_id, sessions.SQL_TABLES_CREATED, roster, decks, scans)
        sessions.track(body.session_id, sessions.SAS_USED, s.sa_database)
        return hood.envelope(data={
            "tables": [roster, decks, scans], "scan_rows": SCAN_ROWS,
            "fragments": FRAGMENTS, "needle": NEEDLE,
            "connect_ms": hood.ops[0].latency_ms, "ddl_ms": hood.ops[-1].latency_ms,
        })
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)
    finally:
        if conn is not None:
            conn.close()


class RunBody(SessionBody):
    fragment_id: str


@router.post("/run")
def run_query(body: RunBody):
    """Run the player's assembled query and the reference, and compare."""
    s = settings()
    hood = Hood(ROOM)
    conn = None
    try:
        if body.fragment_id not in _FRAG:
            raise LookupError(f"unknown fragment {body.fragment_id!r}")
        conn = _open(hood)
        roster, decks = sql.table(body.session_id, "roster"), sql.table(body.session_id, "decks")

        def query(fragment):
            return (f"SELECT r.name, d.label FROM {roster} r "
                    f"JOIN {decks} d ON {fragment} ORDER BY r.name")

        mine = query(_FRAG[body.fragment_id])
        with hood.op("cloudsql", "sql.select", roster,
                     acting_sa=s.sa_database, token_source="impersonated") as op:
            count, rows = sql.run(conn, mine)
            op.note = f"{count} row(s)"
        latency = hood.last_latency()

        _, reference = sql.run(conn, query(_FRAG[CORRECT_FRAGMENT]))
        correct = rows == reference
        score_delta = scoring.task_score(correct, latency) if correct else 0

        sessions.add_score(body.session_id, ROOM, score_delta)
        sessions.record_event(body.session_id, body.player, ROOM, "repair",
                              correct, latency, score_delta, roster)
        return hood.envelope(data={
            "sql": mine, "rowcount": count,
            "rows": [list(r) for r in rows[:8]],
            "expected_rowcount": len(reference),
            "correct": correct, "latency_ms": latency, "score_delta": score_delta,
        })
    except LookupError as exc:
        return fail(hood, exc, status=400)
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)
    finally:
        if conn is not None:
            conn.close()


class ScanBody(SessionBody):
    phase: str = "before"


@router.post("/scan")
def scan(body: ScanBody):
    """Look for one row among 150,000. Optionally build the index first."""
    s = settings()
    hood = Hood(ROOM)
    conn = None
    try:
        conn = _open(hood)
        scans = sql.table(body.session_id, "scans")
        idx = f"{scans}_note_idx"

        if body.phase == "index":
            with hood.op("cloudsql", "sql.createIndex", idx,
                         acting_sa=s.sa_database, token_source="impersonated") as op:
                sql.run(conn, f"CREATE INDEX IF NOT EXISTS {idx} ON {scans} (note)")
                conn.commit()
                op.note = "b-tree on note"
            return hood.envelope(data={"phase": "index", "latency_ms": hood.last_latency()})

        # EXPLAIN ANALYZE so the number is the database's own execution time. A plain
        # round trip is ~20 ms of network either way, which would bury the very
        # difference the task exists to show.
        with hood.op("cloudsql", "sql.explainAnalyze", f"{scans} WHERE note = ?",
                     acting_sa=s.sa_database, token_source="impersonated") as op:
            _, plan = sql.run(
                conn,
                f"EXPLAIN (ANALYZE, FORMAT JSON) SELECT id FROM {scans} WHERE note = %s",
                (NEEDLE,),
            )
            op.note = f"scanned {SCAN_ROWS:,} rows"

        doc = plan[0][0]
        doc = json.loads(doc) if isinstance(doc, str) else doc
        exec_ms = float(doc[0]["Execution Time"])
        node = doc[0]["Plan"]["Node Type"]
        rows_read = doc[0]["Plan"].get("Actual Rows", 0)

        return hood.envelope(data={
            "phase": body.phase, "exec_ms": round(exec_ms, 3),
            "round_trip_ms": hood.last_latency(),
            "node": node, "rows": rows_read,
        })
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)
    finally:
        if conn is not None:
            conn.close()


class FinishBody(SessionBody):
    before_ms: float = 0
    after_ms: float = 0


@router.post("/finish")
def finish(body: FinishBody):
    """Score the speedup and drop this session's tables."""
    s = settings()
    hood = Hood(ROOM)
    conn = None
    try:
        # Compared on the database's own execution time, in thousandths of a
        # millisecond, so the ratio reflects the plan and not the network.
        speedup = (body.before_ms / body.after_ms) if body.after_ms else 0
        correct = speedup >= SPEEDUP_TARGET

        conn = _open(hood)
        with hood.op("cloudsql", "sql.dropTable", sql.table(body.session_id, "*"),
                     acting_sa=s.sa_database, token_source="impersonated") as op:
            dropped = sql.drop_session_tables(conn, body.session_id)
            op.note = f"dropped {len(dropped)}"

        score_delta = scoring.task_score(correct, 0) if correct else 0
        sessions.track(body.session_id, sessions.SQL_TABLES_DROPPED, *dropped)
        sessions.add_score(body.session_id, ROOM, score_delta)
        sessions.record_event(body.session_id, body.player, ROOM, "index",
                              correct, body.after_ms, score_delta, f"{speedup:.1f}x")
        return hood.envelope(data={
            "speedup": round(speedup, 1), "target": SPEEDUP_TARGET,
            "correct": correct, "dropped": dropped, "score_delta": score_delta,
        })
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)
    finally:
        if conn is not None:
            conn.close()


# ---------------------------------------------------------------------------
# PLAN -- the planner decides, not you.
#
# Four candidate indexes, one query. Building an index does not mean Postgres will use
# it: it costs the alternatives and picks. Index a column where nine rows in ten share
# the same value, then query that value, and a sequential scan is genuinely the cheaper
# plan -- so Postgres correctly ignores what you built.
#
# The player predicts the node type before the index exists. The number that teaches
# most is the gap between the planner's estimated rows and the actual rows, which is
# what a stale ANALYZE looks like from the inside.
# ---------------------------------------------------------------------------

PLAN_ROWS = 50_000          # db-f1-micro is shared-core; this is enough to be honest
PLAN_HOT = "routine"        # the value ~90% of rows share
PLAN_RARE = "breach"        # the value that genuinely selects a handful

PLAN_INDEXES = [
    {"id": "none", "label": "no index", "cols": None,
     "why": "leave it alone and let it scan"},
    {"id": "kind", "label": "(kind)", "cols": "kind",
     "why": "index the column in the WHERE clause"},
    {"id": "kind_deck", "label": "(kind, deck)", "cols": "kind, deck",
     "why": "composite, filter column first"},
    {"id": "deck_kind", "label": "(deck, kind)", "cols": "deck, kind",
     "why": "composite, the other way round"},
]
_PLAN_IDX = {i["id"]: i for i in PLAN_INDEXES}


class PlanSetup(SessionBody):
    pass


@router.post("/plan/setup")
def plan_setup(body: PlanSetup):
    """Build a deliberately skewed table, and tell the planner the truth about it."""
    hood = Hood(ROOM)
    conn = None
    try:
        s = settings()
        conn = _open(hood)
        t = sql.table(body.session_id, "skew")

        with hood.op("cloudsql", "sql.createTable", t,
                     acting_sa=s.sa_database, token_source="impersonated") as op:
            sql.run(conn, f"DROP TABLE IF EXISTS {t}")
            sql.run(conn, f"CREATE TABLE {t} (id int primary key, kind text, deck text, note text)")
            # 90% routine, 10% breach: the skew is the whole lesson.
            sql.run(conn, f"""
                INSERT INTO {t}
                SELECT g,
                       CASE WHEN g %% 10 = 0 THEN %s ELSE %s END,
                       'deck-' || (g %% 9),
                       'row ' || g
                FROM generate_series(1, {PLAN_ROWS}) g
            """, (PLAN_RARE, PLAN_HOT))
            conn.commit()
            op.note = f"{PLAN_ROWS:,} rows, 90% {PLAN_HOT}"

        # Without this the planner is working from guesses, and every estimate below
        # would be wrong for a reason that has nothing to do with the index.
        with hood.op("cloudsql", "sql.analyze", t,
                     acting_sa=s.sa_database, token_source="impersonated") as op:
            sql.run(conn, f"ANALYZE {t}")
            conn.commit()
            op.note = "statistics refreshed"

        sql.register(conn, [t])
        return hood.envelope(data={
            "table": t, "rows": PLAN_ROWS,
            "hot": PLAN_HOT, "rare": PLAN_RARE,
            "indexes": PLAN_INDEXES,
        })
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)
    finally:
        if conn is not None:
            conn.close()


class PlanRun(SessionBody):
    index_id: str = "none"
    target: str = PLAN_HOT          # which value to search for
    predicted_node: str = ""


@router.post("/plan/run")
def plan_run(body: PlanRun):
    """Build the chosen index for real, then read Postgres's own plan for the query."""
    hood = Hood(ROOM)
    conn = None
    try:
        s = settings()
        spec = _PLAN_IDX.get(body.index_id)
        if spec is None:
            raise LookupError(f"no candidate index {body.index_id!r}")
        target = PLAN_RARE if body.target == PLAN_RARE else PLAN_HOT

        conn = _open(hood)
        t = sql.table(body.session_id, "skew")
        idx = f"{t}_cand"

        with hood.op("cloudsql", "sql.dropIndex", idx,
                     acting_sa=s.sa_database, token_source="impersonated") as op:
            sql.run(conn, f"DROP INDEX IF EXISTS {idx}")
            conn.commit()
            op.note = "clearing the previous candidate"

        if spec["cols"]:
            with hood.op("cloudsql", "sql.createIndex", f"{idx} ON {t} ({spec['cols']})",
                         acting_sa=s.sa_database, token_source="impersonated") as op:
                sql.run(conn, f"CREATE INDEX {idx} ON {t} ({spec['cols']})")
                conn.commit()
                op.note = f"b-tree on ({spec['cols']})"

        with hood.op("cloudsql", "sql.explainAnalyze", f"{t} WHERE kind = '{target}'",
                     acting_sa=s.sa_database, token_source="impersonated") as op:
            _, plan = sql.run(
                conn,
                f"EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) "
                f"SELECT id, note FROM {t} WHERE kind = %s",
                (target,),
            )
            op.note = f"searching for {target!r}"

        doc = plan[0][0]
        doc = json.loads(doc) if isinstance(doc, str) else doc
        root = doc[0]["Plan"]
        node = root["Node Type"]
        # An Index Scan often sits under a Bitmap Heap Scan or a Gather; name the plan
        # by what it actually did rather than by the top node alone.
        used_index = _plan_mentions_index(root, idx)

        return hood.envelope(data={
            "index_id": body.index_id,
            "index_label": spec["label"],
            "target": target,
            "node": node,
            "used_index": used_index,
            "exec_ms": round(float(doc[0]["Execution Time"]), 3),
            "planned_rows": root.get("Plan Rows"),
            "actual_rows": root.get("Actual Rows"),
            "predicted_ok": bool(body.predicted_node) and (
                (body.predicted_node == "index") == used_index),
            "plan_json": json.dumps(doc[0]["Plan"], indent=1)[:2400],
        })
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)
    finally:
        if conn is not None:
            conn.close()


def _plan_mentions_index(node: dict, idx: str) -> bool:
    """Walk the plan tree: an index scan can be nested under a bitmap or a gather."""
    if node.get("Index Name") == idx:
        return True
    return any(_plan_mentions_index(c, idx) for c in node.get("Plans", []))
