"""Per-room service account impersonation.

Every room acts as its own service account holding only the permissions that room
needs. This is what makes the ADMIN room's 403s genuine rather than theatre: the
badge really is a different identity with different roles, and the denial really
comes from Google.

Impersonation mints a short-lived access token via iamcredentials.generateAccessToken.
The first mint for an SA costs real milliseconds; after that google-auth reuses the
token until it nears expiry. We report which of the two happened as `token_source`
so the Tab overlay explains its own latency instead of looking flaky.
"""

import os
import threading

# On Cloud Run the metadata server answers in milliseconds, so the stock 3s x 3
# retry budget only ever costs time when there is no metadata server -- i.e. on a
# developer laptop with no ADC, where we would rather fail quickly and say so.
os.environ.setdefault("GCE_METADATA_TIMEOUT", "1")

import google.auth  # noqa: E402  (must follow the env default above)
from google.auth import impersonated_credentials  # noqa: E402

_SCOPES = ["https://www.googleapis.com/auth/cloud-platform"]

# Two separate locks, and never one taken while holding the other: the ambient
# lookup and the per-account cache are independent concerns.
_source_lock = threading.Lock()
_cache_lock = threading.Lock()

_cache: dict[str, impersonated_credentials.Credentials] = {}
_source_cache: list = []       # one-element cache of the ambient credentials
_source_error: list = []       # remembers a failed lookup so we don't re-pay for it


def source_credentials():
    """The identity this process runs as: sa-runtime on Cloud Run, the developer's
    ADC locally. Both are granted tokenCreator on the room service accounts."""
    with _source_lock:
        if _source_cache:
            return _source_cache[0]
        if _source_error:
            raise _source_error[0]
        try:
            creds, _ = google.auth.default(scopes=_SCOPES)
        except Exception as exc:  # noqa: BLE001
            _source_error.append(exc)
            raise
        _source_cache.append(creds)
        return creds


def ambient_label() -> str:
    """Human label for the un-impersonated identity, used for game bookkeeping ops.

    Purely cosmetic, so it must never raise: if credentials are missing, the caller's
    real operation should be the thing that fails and explains why, not the label on
    the overlay card describing it.
    """
    try:
        creds = source_credentials()
    except Exception:  # noqa: BLE001
        return "no credentials (game core)"
    email = getattr(creds, "service_account_email", None)
    return f"{email} (game core)" if email else "application default credentials (game core)"


def creds_for(sa_email: str) -> tuple[object, str]:
    """Return (credentials, token_source) for acting as `sa_email`."""
    # Resolved before the cache lock is taken, never inside it.
    source = source_credentials()

    with _cache_lock:
        creds = _cache.get(sa_email)
        fresh = creds is None
        if creds is None:
            creds = impersonated_credentials.Credentials(
                source_credentials=source,
                target_principal=sa_email,
                target_scopes=_SCOPES,
                lifetime=3600,  # maximum without an org-policy exception
            )
            _cache[sa_email] = creds

    # `valid` is False before the first mint and once the token nears expiry.
    minted = fresh or not creds.valid
    token_source = "impersonated (minted now)" if minted else "impersonated (cache hit)"
    return creds, token_source
