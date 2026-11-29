"""Cloud Crew -- one container serving the game and the API.

The ship is a GCP project. Walk it, do the tasks, and every task is a real call.
"""

import pathlib

from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .quotas import SessionQuotaMiddleware

from .rooms import (
    admin, bridge, comms, core, crewlog, database, observatory, reactor,
    storage_bay, vault,
)

FRONTEND = pathlib.Path(__file__).resolve().parents[2] / "frontend"

app = FastAPI(title="Cloud Crew", docs_url="/api/docs")
app.add_middleware(SessionQuotaMiddleware)


@app.middleware("http")
async def revalidate_static(request, call_next):
    """Make the browser revalidate game files instead of serving a stale ES module.

    Everything here is small and ETag'd, so revalidation costs a 304 and saves the
    confusion of editing a scene and watching the old one run.
    """
    response = await call_next(request)
    if not request.url.path.startswith("/api"):
        response.headers.setdefault("Cache-Control", "no-cache")
    return response

app.include_router(core.router)
app.include_router(reactor.router)
app.include_router(storage_bay.router)
app.include_router(crewlog.router)
app.include_router(admin.router)
app.include_router(database.router)
# Phase 4 decks. Each reports "not provisioned" until scripts/provision.sh has run.
app.include_router(observatory.router)
app.include_router(comms.router)
app.include_router(bridge.router)
app.include_router(vault.router)


@app.get("/api/healthz")
def healthz():
    """Liveness only. The interesting one is /api/health/deps.

    Deliberately under /api: Google's frontend intercepts a bare /healthz on Cloud
    Run and answers it with its own 404 before the request ever reaches the container.
    """
    return {"ok": True}


@app.get("/")
def index():
    return FileResponse(FRONTEND / "index.html")


# Mounted last so /api/* wins.
app.mount("/", StaticFiles(directory=FRONTEND), name="static")
