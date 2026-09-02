"""Shared plumbing for room routers."""

from fastapi.responses import JSONResponse

from ..errors import ErrorInfo, NotConfigured, translate
from ..hood import Hood


def fail(hood: Hood, exc: Exception, status: int = 502) -> JSONResponse:
    """Turn a real failure into an honest envelope the panel can render."""
    if isinstance(exc, NotConfigured):
        info = ErrorInfo(
            kind="not_configured",
            message_verbatim=str(exc),
            missing_setup_step=exc.step,
        )
        status = 503
    else:
        info = translate(exc)
    return JSONResponse(status_code=status, content=hood.envelope(error=info.as_dict()))
