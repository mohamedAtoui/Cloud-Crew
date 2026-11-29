"""Cloud Storage client, acting as a given service account."""

from google.cloud import storage

from ..config import settings
from ..impersonate import creds_for


def client_as(sa_email: str) -> tuple[storage.Client, str]:
    creds, token_source = creds_for(sa_email)
    return (
        storage.Client(project=settings().project_id, credentials=creds),
        token_source,
    )


def client_as_credentials(creds) -> storage.Client:
    """A client from credentials the caller already minted.

    The ADMIN deck needs the badge's own credentials object so the denial it gets back
    is the badge's denial, not a fresh impersonation of something else.
    """
    return storage.Client(project=settings().project_id, credentials=creds)
