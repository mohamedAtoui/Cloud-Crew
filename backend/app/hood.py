"""UNDER THE HOOD recorder.

Every real GCP call the game makes is wrapped here so the player can press Tab and
see exactly what happened: which API method, which resource, which service account
acted, and how many milliseconds it actually took. This is a first-class feature --
if an operation isn't recorded here, it shouldn't be in the game.
"""

import secrets
import time
from contextlib import contextmanager
from datetime import datetime, timezone


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class Op:
    """One real API call, timed."""

    def __init__(self, seq, service, method, resource, acting_sa, token_source):
        self.seq = seq
        self.service = service
        self.method = method
        self.resource = resource
        self.acting_sa = acting_sa
        self.token_source = token_source
        self.latency_ms = 0
        self.status = "pending"
        self.error_verbatim = None
        self.ts = _now_iso()
        self.note = None

    def as_dict(self) -> dict:
        return {
            "seq": self.seq,
            "service": self.service,
            "method": self.method,
            "resource": self.resource,
            "acting_sa": self.acting_sa,
            "token_source": self.token_source,
            "latency_ms": self.latency_ms,
            "status": self.status,
            "error_verbatim": self.error_verbatim,
            "note": self.note,
            "ts": self.ts,
        }


class Hood:
    """Collects the ops performed while serving one request."""

    def __init__(self, room: str):
        self.room = room
        self.request_id = "r-" + secrets.token_hex(3)
        self.ops: list[Op] = []
        self._t0 = time.perf_counter()

    @contextmanager
    def op(
        self,
        service: str,
        method: str,
        resource: str,
        acting_sa: str = "",
        token_source: str = "",
        expect_denied: bool = False,
    ):
        """Time one real call.

        expect_denied=True is for the ADMIN room, where a genuine 403 from IAM is the
        *successful* outcome of the lesson rather than an error -- it gets recorded
        with its real status and swallowed so the handler can present it as gameplay.
        """
        op = Op(len(self.ops) + 1, service, method, resource, acting_sa, token_source)
        self.ops.append(op)
        start = time.perf_counter()
        try:
            yield op
        except Exception as exc:  # noqa: BLE001 - we record every real failure verbatim
            op.latency_ms = round((time.perf_counter() - start) * 1000)
            op.status = _status_of(exc)
            op.error_verbatim = str(exc)
            if expect_denied and op.status.startswith("403"):
                return
            raise
        else:
            op.latency_ms = round((time.perf_counter() - start) * 1000)
            if op.status == "pending":
                op.status = "200 OK"

    @property
    def total_ms(self) -> int:
        return round((time.perf_counter() - self._t0) * 1000)

    def last_latency(self) -> int:
        return self.ops[-1].latency_ms if self.ops else 0

    def as_dict(self) -> dict:
        return {
            "request_id": self.request_id,
            "room": self.room,
            "total_ms": self.total_ms,
            "ops": [o.as_dict() for o in self.ops],
        }

    def envelope(self, data=None, error=None) -> dict:
        return {
            "ok": error is None,
            "data": data,
            "error": error,
            "under_the_hood": self.as_dict(),
        }


def _status_of(exc: Exception) -> str:
    """Best-effort real HTTP status from a Google API exception."""
    code = getattr(exc, "code", None)
    if isinstance(code, int):
        return f"{code} {type(exc).__name__}"
    grpc_code = getattr(exc, "grpc_status_code", None)
    if grpc_code is not None and getattr(grpc_code, "name", "") == "PERMISSION_DENIED":
        return "403 PermissionDenied"
    name = type(exc).__name__
    if "Forbidden" in name or "PermissionDenied" in name:
        return "403 " + name
    if "NotFound" in name:
        return "404 " + name
    return "ERROR " + name
