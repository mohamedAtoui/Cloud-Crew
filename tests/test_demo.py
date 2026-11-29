from pathlib import Path
import importlib.util
from fastapi.testclient import TestClient


def test_fixture_server_never_falls_through_to_live_routes():
    spec = importlib.util.spec_from_file_location("cloud_crew_demo", Path(__file__).parents[1] / "backend/demo.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    client = TestClient(module.create_app())
    assert client.get("/api/config").json()["data"]["demo"] is True
    assert client.get("/api/config").json()["data"]["firebase"] is None
    assert client.post("/api/session/start").json()["simulated"] is True
    first = client.post("/api/reactor/ping").json()
    assert first["data"]["cold_start"] is True
    assert first["under_the_hood"]["ops"][0]["service"] == "SIMULATED"
    for _ in range(79):
        assert client.post("/api/reactor/ping").status_code == 200
    assert client.post("/api/reactor/ping").status_code == 429
    assert client.post("/api/storage/crate", json={}).status_code == 501
    assert client.get("/api/session/not-real/summary").status_code == 501
    assert client.get("/").status_code == 200
