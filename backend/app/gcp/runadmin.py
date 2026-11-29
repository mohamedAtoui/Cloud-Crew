"""Cloud Run Admin API, read-only.

The REACTOR deck asks the service about itself: how many requests one container will
take, how far it is allowed to scale, whether anything is kept warm. Those are the
numbers that decide what a burst of traffic actually does, and reading them live means
the deck teaches the deployment that exists rather than the one in our source.

Read-only on purpose. The game *is* this Cloud Run service, so changing its
configuration would redeploy the thing the player is currently standing in and
disrupt everyone else playing. The deck predicts and measures instead.
"""

import google.auth.transport.requests
import httpx

from ..config import settings
from ..errors import require
from ..impersonate import creds_for

API = "https://run.googleapis.com/v2"
_SETUP = "Enable run.googleapis.com and grant sa-reactor roles/run.viewer (setup.md §6d)"


def service_name() -> str:
    s = settings()
    project = require(s.project_id, "PROJECT_ID", "Set PROJECT_ID (setup.md §2)")
    return f"projects/{project}/locations/{s.region}/services/cloud-crew"


def get_service(sa_email: str) -> tuple[dict, str]:
    """Fetch the live service resource. Returns (json, token_source)."""
    creds, token_source = creds_for(sa_email)
    creds.refresh(google.auth.transport.requests.Request())
    with httpx.Client(timeout=10) as http:
        r = http.get(
            f"{API}/{service_name()}",
            headers={"Authorization": f"Bearer {creds.token}"},
        )
    if r.status_code == 404:
        raise LookupError(
            f"no Cloud Run service 'cloud-crew' in {settings().region}. {_SETUP}"
        )
    r.raise_for_status()
    return r.json(), token_source


def spec_of(svc: dict) -> dict:
    """The handful of fields that decide how a burst behaves."""
    tpl = svc.get("template", {}) or {}
    scaling = tpl.get("scaling", {}) or {}
    return {
        "concurrency": tpl.get("maxInstanceRequestConcurrency"),
        "min_instances": scaling.get("minInstanceCount", 0),
        "max_instances": scaling.get("maxInstanceCount"),
        "timeout": tpl.get("timeout"),
        "execution_environment": tpl.get("executionEnvironment"),
        "service_account": tpl.get("serviceAccount"),
        "revision": svc.get("latestReadyRevision", "").rsplit("/", 1)[-1],
        "uri": svc.get("uri"),
    }
