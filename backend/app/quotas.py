"""Durable session attempt quotas. Limits are not a currency/spending guarantee."""
import json
import re
from datetime import datetime, timedelta, timezone

from fastapi.responses import JSONResponse
from google.cloud import firestore
from starlette.concurrency import run_in_threadpool

from .gcp.fs import TIMEOUT_S, ambient_client

MAX_BODY_BYTES = 64 * 1024
MAX_AGE = timedelta(hours=2)
LIMITS = {"requests": 256, "reactor_pings": 80, "document_rows": 10000,
          "resource_setups": 16, "cleanup_attempts": 24}
CLEANUP_SUFFIXES = ("/comms/close", "/vault/close", "/database/finish")


class QuotaError(Exception):
    def __init__(self, message, status=429):
        super().__init__(message)
        self.status = status


def next_usage(data: dict, path: str, body: dict, now: datetime) -> dict:
    """Pure reservation calculation, called inside a Firestore transaction."""
    cleanup = path.endswith(CLEANUP_SUFFIXES) or bool(re.fullmatch(r"/api/session/[^/]+/finish", path))
    started = data.get("started_at")
    if not isinstance(started, datetime):
        raise QuotaError("Session has no valid start time.", 403)
    if started.tzinfo is None:
        started = started.replace(tzinfo=timezone.utc)
    if not cleanup and (data.get("finished_at") or now - started > MAX_AGE):
        raise QuotaError("Session is finished or expired; only cleanup remains available.", 403)
    usage = dict(data.get("quota_usage", {}))
    charges = {"cleanup_attempts": 1} if cleanup else {"requests": 1}
    if path == "/api/reactor/ping":
        charges["reactor_pings"] = 1
    if path in {"/api/crewlog/flush", "/api/crewlog/chunk"}:
        rows = body.get("rows", 60 if path.endswith("flush") else 750)
        if type(rows) is not int or not 1 <= rows <= 2000:
            raise QuotaError("Document rows must be an integer between 1 and 2000.", 422)
        charges["document_rows"] = rows
    if path.endswith(("/open", "/setup", "/seed", "/claim")):
        charges["resource_setups"] = 1
    for key, amount in charges.items():
        proposed = usage.get(key, 0) + amount
        if proposed > LIMITS[key]:
            raise QuotaError(f"Session {key} limit reached ({LIMITS[key]}).")
        usage[key] = proposed
    return usage


def reserve(session_id: str, path: str, body: dict) -> dict:
    if not re.fullmatch(r"s-[0-9a-f]{8,32}", session_id):
        raise QuotaError("Start a valid session before using a cloud task.", 403)
    client = ambient_client()
    reference = client.collection("sessions").document(session_id)

    @firestore.transactional
    def update(transaction):
        snapshot = reference.get(transaction=transaction, timeout=TIMEOUT_S)
        if not snapshot.exists:
            raise QuotaError("Session not found.", 404)
        usage = next_usage(snapshot.to_dict(), path, body, datetime.now(timezone.utc))
        transaction.update(reference, {"quota_usage": usage})
        return usage

    return update(client.transaction())


class SessionQuotaMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] != "POST" or not scope["path"].startswith("/api/"):
            return await self.app(scope, receive, send)
        body_bytes = bytearray()
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            body_bytes.extend(message.get("body", b""))
            if len(body_bytes) > MAX_BODY_BYTES:
                return await self._fail(scope, receive, send, 413, "Request exceeds 64 KiB.")
            if not message.get("more_body", False):
                break
        raw = bytes(body_bytes)
        try:
            body = json.loads(raw) if raw else {}
            if not isinstance(body, dict):
                raise ValueError("expected object")
        except (ValueError, UnicodeDecodeError):
            return await self._fail(scope, receive, send, 422, "Request must be a JSON object.")
        if scope["path"] != "/api/session/start":
            match = re.fullmatch(r"/api/session/([^/]+)/finish", scope["path"])
            session_id = match.group(1) if match else body.get("session_id", "")
            if not isinstance(session_id, str):
                return await self._fail(scope, receive, send, 403, "Invalid session ID.")
            try:
                await run_in_threadpool(reserve, session_id, scope["path"], body)
            except QuotaError as exc:
                return await self._fail(scope, receive, send, exc.status, str(exc))
            except Exception:
                return await self._fail(scope, receive, send, 503, "Quota store unavailable; cloud task was not started.")
        sent = False

        async def replay():
            nonlocal sent
            if not sent:
                sent = True
                return {"type": "http.request", "body": raw, "more_body": False}
            return await receive()

        return await self.app(scope, replay, send)

    @staticmethod
    async def _fail(scope, receive, send, status, message):
        response = JSONResponse(status_code=status, content={"ok": False, "data": None,
            "error": {"kind": "quota", "message_verbatim": message, "missing_setup_step": None},
            "under_the_hood": None})
        await response(scope, receive, send)
