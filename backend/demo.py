"""Isolated UI walkthrough: deterministic fixtures, no provider imports or calls.

Run explicitly with `uvicorn backend.demo:app --host 127.0.0.1`.
This module never imports the production app or falls through to its routes.
"""
from pathlib import Path
from fastapi import FastAPI
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

FRONTEND = Path(__file__).resolve().parent.parent / "frontend"
SESSION = "s-00000000000000000000000000000000"


def create_app():
    app = FastAPI(title="Cloud Crew — simulated UI walkthrough")
    pings = 0

    def envelope(data, room="lobby", method="fixture.read"):
        return {"ok": True, "data": data, "simulated": True, "under_the_hood": {
            "room": room, "request_id": "demo-fixture", "ops": [{
                "service": "SIMULATED", "method": method, "resource": "in-memory fixture only",
                "acting_sa": "none — no credentials", "token_source": "none",
                "latency_ms": 0, "status": "200 OK",
                "note": "SIMULATION: no Google Cloud operation occurred; fixture latency is not a measurement.",
            }],
        }}

    @app.get("/api/config")
    def config():
        return envelope({"demo": True, "firebase": None, "collections": {}})

    @app.get("/api/health/deps")
    def health():
        return envelope({"services": [{"name": "simulated fixture server", "ok": True, "latency_ms": 0}]})

    @app.post("/api/session/start")
    def start():
        nonlocal pings
        pings = 0
        return envelope({"session_id": SESSION})

    @app.post("/api/reactor/ping")
    def ping():
        nonlocal pings
        if pings >= 80:
            return JSONResponse(status_code=429, content={"ok": False, "simulated": True,
                "error": {"kind": "demo_limit", "message_verbatim": "Demo limit: restart the lobby session."}})
        pings += 1
        return envelope({"instance_id": "SIMULATED-reactor-1", "environment": "demo",
            "request_count": pings, "cold_start": pings == 1}, "reactor", "simulated.reactor.ping")

    @app.post("/api/reactor/complete")
    def complete():
        return envelope({"score_delta": 0, "distinct_instances": 1,
            "instances": ["SIMULATED-reactor-1"], "latency_ms": 0}, "reactor", "simulated.reactor.complete")

    @app.api_route("/api/{path:path}", methods=["GET", "POST", "PUT", "DELETE", "PATCH"])
    def unsupported(path: str):
        return JSONResponse(status_code=501, content={"ok": False, "simulated": True,
            "error": {"kind": "demo_only", "message_verbatim": "This walkthrough supports the Reactor console only.",
                "missing_setup_step": "Use the separate production server for real cloud gameplay."}})

    @app.get("/")
    def index():
        return FileResponse(FRONTEND / "index.html")

    app.mount("/", StaticFiles(directory=FRONTEND), name="static")
    return app


app = create_app()
