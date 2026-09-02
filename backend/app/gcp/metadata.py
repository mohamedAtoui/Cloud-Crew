"""Cloud Run metadata server.

The REACTOR room counts distinct container instance ids to visualise real
autoscaling. The id comes from the metadata server, which only exists on Google
infrastructure -- so running locally we say so plainly rather than inventing a
fleet of imaginary containers.
"""

import os
import socket
import time

import httpx

_METADATA_ROOT = "http://metadata.google.internal/computeMetadata/v1"
_HEADERS = {"Metadata-Flavor": "Google"}

_BOOTED_AT = time.time()
_served = 0
_identity_cache: dict | None = None


def identity() -> dict:
    """Who is this container? Cached -- an instance id never changes mid-life."""
    global _identity_cache
    if _identity_cache is None:
        _identity_cache = _probe()
    return _identity_cache


def _probe() -> dict:
    try:
        with httpx.Client(timeout=0.3) as http:
            instance_id = http.get(f"{_METADATA_ROOT}/instance/id", headers=_HEADERS).text.strip()
            zone = http.get(f"{_METADATA_ROOT}/instance/zone", headers=_HEADERS).text.strip()
        return {
            "instance_id": instance_id,
            "environment": "cloud-run",
            "zone": zone.rsplit("/", 1)[-1],
            "source": "metadata.google.internal/computeMetadata/v1/instance/id",
        }
    except Exception:
        # Honest local mode: one uvicorn process, no autoscaler, and we say so.
        return {
            "instance_id": f"local-{socket.gethostname()}-{os.getpid()}",
            "environment": "local",
            "zone": "n/a",
            "source": "no metadata server -- running outside Cloud Run",
        }


def register_request() -> dict:
    """Record one served reactor ping and report cold-start facts."""
    global _served
    _served += 1
    return {
        **identity(),
        "cold_start": _served == 1,
        "process_age_s": round(time.time() - _BOOTED_AT, 1),
        "request_count": _served,
    }
