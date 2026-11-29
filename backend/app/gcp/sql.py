"""Cloud SQL for Postgres, reached through the Cloud SQL Python Connector.

The connector opens a TLS tunnel using an ephemeral certificate it fetches from the
SQL Admin API, so there is no firewall rule and no authorised network -- the deck's own
service account is the credential. That first handshake costs a second or so on a cold
container, which is why it is recorded as its own hood op rather than buried inside a
query's timing and reported as "the database is slow".
"""

import threading

import pg8000.dbapi  # noqa: F401  (registers the driver the connector asks for)
from google.cloud.sql.connector import Connector

from ..config import settings
from ..errors import require
from ..impersonate import creds_for

_lock = threading.Lock()
_connector: Connector | None = None

STEP = "Create the Cloud SQL instance and set INSTANCE_CONNECTION_NAME (setup.md §7)"


def _get_connector() -> tuple[Connector, str]:
    global _connector
    creds, token_source = creds_for(settings().sa_database)
    with _lock:
        if _connector is None:
            _connector = Connector(credentials=creds)
    return _connector, token_source


def connect() -> tuple[object, str]:
    """A fresh DBAPI connection, plus how the token was obtained."""
    s = settings()
    icn = require(s.instance_connection_name, "INSTANCE_CONNECTION_NAME", STEP)
    require(s.db_pass, "DB_PASS", STEP)
    connector, token_source = _get_connector()
    conn = connector.connect(
        icn, "pg8000", user=s.db_user, password=s.db_pass, db=s.db_name,
    )
    return conn, token_source


def run(conn, sql: str, args: tuple = ()) -> tuple[int, list]:
    """Execute one statement and return (rowcount, rows)."""
    cur = conn.cursor()
    cur.execute(sql, args)
    rows = cur.fetchall() if cur.description else []
    count = len(rows) if cur.description else cur.rowcount
    cur.close()
    return count, rows


def table(session_id: str, kind: str) -> str:
    """Per-session table names, prefixed so the sweeper can recognise its own."""
    safe = "".join(ch for ch in (session_id or "anon") if ch.isalnum())[:12].lower() or "anon"
    return f"cc_{kind}_{safe}"


def drop_session_tables(conn, session_id: str) -> list[str]:
    dropped = []
    for kind in ("roster", "decks", "scans"):
        name = table(session_id, kind)
        run(conn, f"DROP TABLE IF EXISTS {name}")
        dropped.append(name)
    conn.commit()
    unregister(conn, dropped)
    return dropped


REGISTRY = "cc_registry"


def ensure_registry(conn) -> None:
    run(conn, f"""CREATE TABLE IF NOT EXISTS {REGISTRY} (
        table_name TEXT PRIMARY KEY,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now())""")
    conn.commit()


def register(conn, names: list[str]) -> None:
    ensure_registry(conn)
    for name in names:
        run(conn, f"""INSERT INTO {REGISTRY} (table_name) VALUES (%s)
                      ON CONFLICT (table_name) DO UPDATE SET created_at = now()""", (name,))
    conn.commit()


def unregister(conn, names: list[str]) -> None:
    ensure_registry(conn)
    for name in names:
        run(conn, f"DELETE FROM {REGISTRY} WHERE table_name = %s", (name,))
    conn.commit()


def sweep_orphans(conn, older_than_hours: int = 6) -> list[str]:
    """Drop tables this game made and forgot about.

    Age comes from our own registry, not from the catalogue: Postgres does not record
    a table's creation time, and the relation age trick some snippets use measures
    transaction age, which would happily delete a session that started five minutes
    ago. Only rows we wrote, only once they are genuinely stale.
    """
    ensure_registry(conn)
    _, rows = run(conn, f"""
        SELECT table_name FROM {REGISTRY}
        WHERE created_at < now() - make_interval(hours => %s)""", (older_than_hours,))
    dropped = []
    for (name,) in rows:
        run(conn, f"DROP TABLE IF EXISTS {name}")
        run(conn, f"DELETE FROM {REGISTRY} WHERE table_name = %s", (name,))
        dropped.append(name)
    conn.commit()
    return dropped
