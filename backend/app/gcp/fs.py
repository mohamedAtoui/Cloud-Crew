"""Firestore clients.

Two flavours: one acting as a room's own service account (for gameplay operations
the player is meant to see attributed), and one acting as the ambient runtime
identity (for game bookkeeping -- sessions, events, leaderboard). Both are real;
the overlay always names which one acted.

Note for the README: these are server client libraries, so they authenticate with
IAM and bypass Firestore security rules entirely. The rules in infra/firestore.rules
govern the browser, which is why every write in this game goes through the backend.
"""

from functools import lru_cache

from google.cloud import firestore

from ..config import settings
from ..errors import require
from ..impersonate import ambient_label, creds_for

# Firestore's default retry deadline is generous enough that an unconfigured project
# looks like a hang. The game would rather fail in seconds and name the missing step.
TIMEOUT_S = 10

_PROJECT_STEP = "Set PROJECT_ID (copy .env.example to .env, then setup.md §2)"


@lru_cache
def ambient_client() -> firestore.Client:
    """Bookkeeping client: runs as the process identity."""
    return firestore.Client(project=require(settings().project_id, "PROJECT_ID", _PROJECT_STEP))


def client_as(sa_email: str) -> tuple[firestore.Client, str]:
    """Gameplay client: runs as a specific room/badge service account."""
    project = require(settings().project_id, "PROJECT_ID", _PROJECT_STEP)
    creds, token_source = creds_for(sa_email)
    return firestore.Client(project=project, credentials=creds), token_source


def ambient_sa() -> str:
    return ambient_label()


def doc_path(collection: str, doc_id: str) -> str:
    return f"projects/{settings().project_id}/databases/(default)/documents/{collection}/{doc_id}"
