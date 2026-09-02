"""Real failures, translated -- never faked.

When a GCP call fails because the ship was never fully built, the game says so and
names the setup step that fixes it. It never invents a success. A player seeing
"SHIP SYSTEM OFFLINE: bucket does not exist -- setup.md §4" has learned something
true; a player seeing a fake green tick has learned something false.
"""

from dataclasses import asdict, dataclass


@dataclass
class ErrorInfo:
    kind: str
    message_verbatim: str
    missing_setup_step: str | None = None

    def as_dict(self) -> dict:
        return asdict(self)


_HINTS = [
    # (substring to look for, kind, setup hint)
    (
        "could not automatically determine credentials",
        "no_credentials",
        "Run: gcloud auth application-default login  (setup.md §2)",
    ),
    (
        "default credentials were not found",
        "no_credentials",
        "Run: gcloud auth application-default login  (setup.md §2)",
    ),
    (
        "has not been used in project",
        "api_disabled",
        "Enable the API named in the error above (setup.md §3)",
    ),
    (
        "SERVICE_DISABLED",
        "api_disabled",
        "Enable the API named in the error above (setup.md §3)",
    ),
    (
        "iam.serviceAccounts.getAccessToken",
        "iam_missing",
        "Grant roles/iam.serviceAccountTokenCreator on that service account (setup.md §6)",
    ),
    (
        # The Phase 4 decks impersonate service accounts that provision.sh creates.
        # Before it has run, impersonation 404s -- which is a provisioning gap, not a
        # mysterious credentials fault, and the panel should say so.
        "Unable to acquire impersonated credentials",
        "not_provisioned",
        "Run scripts/provision.sh to create this deck's service account (setup.md §15-18)",
    ),
    (
        "The specified bucket does not exist",
        "not_provisioned",
        "Create the crates bucket (setup.md §4)",
    ),
    (
        "database (default) does not exist",
        "not_provisioned",
        "Create the Firestore database (setup.md §5)",
    ),
    (
        "The database (default) does not exist",
        "not_provisioned",
        "Create the Firestore database (setup.md §5)",
    ),
    (
        "Cloud SQL instance does not exist",
        "not_provisioned",
        "Create the Cloud SQL instance (setup.md §7) -- this is a V3 room",
    ),
]


def translate(exc: Exception) -> ErrorInfo:
    text = str(exc)
    for needle, kind, hint in _HINTS:
        if needle.lower() in text.lower():
            return ErrorInfo(kind=kind, message_verbatim=text, missing_setup_step=hint)

    name = type(exc).__name__
    if "Forbidden" in name or "PermissionDenied" in name:
        return ErrorInfo(
            kind="permission_denied",
            message_verbatim=text,
            missing_setup_step="Check the IAM role bindings for the acting service account (setup.md §6)",
        )
    if "NotFound" in name:
        return ErrorInfo(
            kind="not_provisioned",
            message_verbatim=text,
            missing_setup_step="A resource this room needs has not been created yet (see setup.md)",
        )
    return ErrorInfo(kind="unexpected", message_verbatim=text)


class NotConfigured(Exception):
    """Raised when required env config is missing -- carries its own setup hint."""

    def __init__(self, what: str, step: str):
        super().__init__(f"{what} is not configured")
        self.step = step


def require(value: str, what: str, step: str) -> str:
    if not value:
        raise NotConfigured(what, step)
    return value
