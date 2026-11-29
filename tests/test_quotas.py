from datetime import datetime, timedelta, timezone
from unittest.mock import patch
import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from app.quotas import next_usage, LIMITS, QuotaError, SessionQuotaMiddleware

NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)


def session(**kwargs):
    return {"started_at": NOW, "finished_at": None, **kwargs}


def test_limits_and_failure_reservations():
    data = session()
    for _ in range(LIMITS["reactor_pings"]):
        data["quota_usage"] = next_usage(data, "/api/reactor/ping", {}, NOW)
    with pytest.raises(QuotaError, match="limit"):
        next_usage(data, "/api/reactor/ping", {}, NOW)
    assert data["quota_usage"]["reactor_pings"] == 80


def test_rows_and_cleanup_after_expiry():
    data = session(quota_usage={"document_rows": 9999, "requests": 256})
    with pytest.raises(QuotaError):
        next_usage(data, "/api/crewlog/chunk", {"rows": 2000}, NOW)
    expired = session(finished_at=NOW)
    with pytest.raises(QuotaError):
        next_usage(expired, "/api/storage/crate", {}, NOW + timedelta(hours=3))
    assert next_usage(expired, "/api/comms/close", {}, NOW + timedelta(hours=3))["cleanup_attempts"] == 1
    assert next_usage(expired, "/api/db/finish", {}, NOW + timedelta(hours=3))["cleanup_attempts"] == 1


def test_middleware_blocks_before_task_and_preserves_body():
    app = FastAPI()
    app.add_middleware(SessionQuotaMiddleware)
    called = []
    @app.post("/api/task")
    async def task(request: Request):
        called.append(await request.json())
        return {"ok": True}
    client = TestClient(app)
    body = {"session_id": "s-12345678"}
    with patch("app.quotas.reserve", side_effect=QuotaError("limit")):
        assert client.post("/api/task", json=body).status_code == 429
        assert not called
    with patch("app.quotas.reserve", return_value={}) as reserve:
        assert client.post("/api/task", json=body).status_code == 200
        reserve.assert_called_once()
        assert called == [body]
    with patch("app.quotas.reserve", side_effect=RuntimeError("offline")):
        assert client.post("/api/task", json=body).status_code == 503
    assert client.post("/api/task", content=b"x" * 65537).status_code == 413
