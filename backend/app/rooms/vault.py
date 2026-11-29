"""VAULT -- Secret Manager.

Rotate the reactor's access code without the reactor ever reading a dead one.

The shape people miss: a secret is a container, versions hold the material, and
`latest` is an alias that moves the instant you add a version. So the order of
operations is the whole problem. Disable before the consumer has been pointed at the
new version and you have caused an outage; destroy before you have verified and you
cannot undo it.

Two identities on purpose. sa-vaultkeeper can create, add, disable and destroy but
deliberately holds no accessor role -- it manages secrets it cannot read. sa-reactor is
the consumer and can only read. The split is the least-privilege lesson, and it is why
the failures below are real 403s rather than staged ones.

Cleanup here is load-bearing, not hygiene: Google's free tier is six active versions,
and every version left behind bills $0.06/month forever. /close destroys them.
"""

from fastapi import APIRouter
from google.api_core import exceptions as gexc
from google.cloud import secretmanager
from pydantic import BaseModel

from ..config import settings
from ..errors import NotConfigured, require
from ..hood import Hood
from ..impersonate import creds_for
from ._base import fail

router = APIRouter(prefix="/api/vault", tags=["vault"])

ROOM = "vault"
SETUP_STEP = "Enable secretmanager.googleapis.com and create sa-vaultkeeper (setup.md §18)"

OLD_CODE = "reactor-code-alpha-7"
NEW_CODE = "reactor-code-beta-2"


def _secret_id(session_id: str) -> str:
    safe = "".join(c for c in (session_id or "anon") if c.isalnum())[:12].lower() or "anon"
    return f"cc-code-{safe}"


def _client(sa: str) -> tuple[secretmanager.SecretManagerServiceClient, str]:
    creds, token_source = creds_for(sa)
    return secretmanager.SecretManagerServiceClient(credentials=creds), token_source


def _parent() -> str:
    s = settings()
    project = require(s.project_id, "PROJECT_ID", "Set PROJECT_ID (setup.md §2)")
    return f"projects/{project}"


class VaultBody(BaseModel):
    session_id: str = ""
    player: str = "unknown crew"


@router.post("/open")
def open_vault(body: VaultBody):
    """Create the secret and its first version, and grant the reactor read access."""
    s = settings()
    hood = Hood(ROOM)
    try:
        keeper, token_source = _client(s.sa_vaultkeeper)
        sid = _secret_id(body.session_id)
        name = f"{_parent()}/secrets/{sid}"

        with hood.op("secretmanager", "secretmanager.secrets.create", name,
                     acting_sa=s.sa_vaultkeeper, token_source=token_source) as op:
            try:
                keeper.create_secret(request={
                    "parent": _parent(), "secret_id": sid,
                    "secret": {"replication": {"automatic": {}}},
                })
                op.note = "container created -- it holds no material yet"
            except gexc.AlreadyExists:
                op.note = "already there"

        with hood.op("secretmanager", "secretmanager.versions.add", f"{name}/versions",
                     acting_sa=s.sa_vaultkeeper, token_source=token_source) as op:
            v1 = keeper.add_secret_version(request={
                "parent": name, "payload": {"data": OLD_CODE.encode()},
            })
            op.note = f"version {v1.name.rsplit('/', 1)[-1]} -- 'latest' now points here"

        # The consumer is a different identity, and only it can read.
        with hood.op("secretmanager", "secretmanager.secrets.setIamPolicy", name,
                     acting_sa=s.sa_vaultkeeper, token_source=token_source) as op:
            policy = keeper.get_iam_policy(request={"resource": name})
            policy.bindings.add(
                role="roles/secretmanager.secretAccessor",
                members=[f"serviceAccount:{s.sa_reactor}"],
            )
            keeper.set_iam_policy(request={"resource": name, "policy": policy})
            op.note = f"only {s.sa_reactor} may read the payload"

        return hood.envelope(data={
            "secret": name,
            "version": v1.name.rsplit("/", 1)[-1],
            "consumer": s.sa_reactor,
            "keeper": s.sa_vaultkeeper,
        })
    except gexc.NotFound as exc:
        return fail(hood, NotConfigured(str(exc), SETUP_STEP))
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)


class StepBody(VaultBody):
    action: str = "read_latest"
    version: str = "latest"


@router.post("/step")
def step(body: StepBody):
    """One real operation. The order you choose them in is the whole task."""
    s = settings()
    hood = Hood(ROOM)
    try:
        sid = _secret_id(body.session_id)
        name = f"{_parent()}/secrets/{sid}"
        keeper, keeper_src = _client(s.sa_vaultkeeper)

        result = {"action": body.action}

        if body.action in ("read_latest", "read_pinned"):
            # The consumer reads, not the keeper -- the keeper is not allowed to.
            reactor, reactor_src = _client(s.sa_reactor)
            ver = "latest" if body.action == "read_latest" else body.version
            target = f"{name}/versions/{ver}"
            status = "200 OK"
            payload = None
            try:
                with hood.op("secretmanager", "secretmanager.versions.access", target,
                             acting_sa=s.sa_reactor, token_source=reactor_src) as op:
                    resp = reactor.access_secret_version(request={"name": target})
                    payload = resp.payload.data.decode()
                    op.note = f"read {resp.name.rsplit('/', 1)[-1]}"
            except Exception as exc:  # noqa: BLE001
                status = hood.ops[-1].status
                result["verbatim"] = str(exc)[:300]
            result |= {"status": status, "payload": payload, "version": ver}

        elif body.action == "add_version":
            with hood.op("secretmanager", "secretmanager.versions.add", f"{name}/versions",
                         acting_sa=s.sa_vaultkeeper, token_source=keeper_src) as op:
                v = keeper.add_secret_version(request={
                    "parent": name, "payload": {"data": NEW_CODE.encode()}})
                op.note = f"version {v.name.rsplit('/', 1)[-1]} -- 'latest' moved to it"
            result |= {"status": "200 OK", "version": v.name.rsplit("/", 1)[-1]}

        elif body.action in ("disable", "destroy"):
            target = f"{name}/versions/{body.version}"
            method = f"secretmanager.versions.{body.action}"
            with hood.op("secretmanager", method, target,
                         acting_sa=s.sa_vaultkeeper, token_source=keeper_src) as op:
                if body.action == "disable":
                    keeper.disable_secret_version(request={"name": target})
                    op.note = "reversible"
                else:
                    keeper.destroy_secret_version(request={"name": target})
                    op.note = "irreversible -- the material is gone"
            result |= {"status": "200 OK", "version": body.version}

        elif body.action == "keeper_read":
            # Proves the split: the identity that manages the secret cannot read it.
            target = f"{name}/versions/latest"
            status = "200 OK"
            try:
                with hood.op("secretmanager", "secretmanager.versions.access", target,
                             acting_sa=s.sa_vaultkeeper, token_source=keeper_src,
                             expect_denied=True) as op:
                    keeper.access_secret_version(request={"name": target})
                    op.note = "read it (unexpected -- the keeper should not hold accessor)"
            except Exception as exc:  # noqa: BLE001
                status = hood.ops[-1].status
                result["verbatim"] = str(exc)[:300]
            result |= {"status": status}

        else:
            raise LookupError(f"no vault action {body.action!r}")

        return hood.envelope(data=result)
    except gexc.NotFound as exc:
        return fail(hood, NotConfigured(str(exc), SETUP_STEP))
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)


@router.post("/close")
def close_vault(body: VaultBody):
    """Destroy the secret. Not hygiene: an active version bills until it is gone."""
    s = settings()
    hood = Hood(ROOM)
    try:
        keeper, token_source = _client(s.sa_vaultkeeper)
        name = f"{_parent()}/secrets/{_secret_id(body.session_id)}"
        with hood.op("secretmanager", "secretmanager.secrets.delete", name,
                     acting_sa=s.sa_vaultkeeper, token_source=token_source) as op:
            try:
                keeper.delete_secret(request={"name": name})
                op.note = "secret and every version destroyed"
            except gexc.NotFound:
                op.note = "already gone"
        return hood.envelope(data={"deleted": name})
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)
