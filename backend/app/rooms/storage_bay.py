"""STORAGE BAY -- Cloud Storage.

Stow four crates under a budget. Each crate has a size, how often the crew reads it,
and how long it must be kept; each shelf is a real storage class with real London list
prices. The cheapest shelf is different for every crate, and one of them is a trap:
the crate nobody will ever read still does not belong on Archive, because Archive
bills a twelve month minimum and that crate is gone in two.

Every drop performs a real upload with that storage class. A crate on the wrong shelf
is still uploaded, because Cloud Storage would have accepted it too -- it just costs
you the budget.
"""

import datetime as dt
import json
import re

from fastapi import APIRouter
from pydantic import BaseModel, Field

from .. import scoring, sessions
from ..config import settings
from ..errors import require
from ..gcp import gcs
from ..impersonate import creds_for
from ..hood import Hood
from . import pricing
from ._base import fail

router = APIRouter(prefix="/api/storage", tags=["storage"])

ROOM = "storage_bay"

# Mission 01 is the teaching level, so the budget leaves room for one small slip:
# the optimum is 144.84 and the cheapest possible single mistake lands at 148.44.
# Later missions tighten their own thresholds rather than this one.
BUDGET_USD = 150.00

CRATES = [
    {
        "id": "hull-scans",
        "label": "Hull scan feed",
        "size_gib": 40,
        "reads_per_month": 30,
        "keep_months": 12,
    },
    {
        "id": "audit-ledger",
        "label": "Audit ledger",
        "size_gib": 100,
        "reads_per_month": 0.5,
        "keep_months": 12,
    },
    {
        "id": "tax-records",
        "label": "Tax records",
        "size_gib": 500,
        "reads_per_month": 0,
        "keep_months": 84,
    },
    {
        "id": "flare-dump",
        "label": "Flare telemetry",
        "size_gib": 400,
        "reads_per_month": 0,
        "keep_months": 2,
    },
]

_BY_ID = {c["id"]: c for c in CRATES}


@router.get("/crates")
def list_crates():
    """The manifest and the price list. Enough to work it out, no answers."""
    return {
        "ok": True,
        "data": {
            "crates": CRATES,
            "budget_usd": BUDGET_USD,
            "currency": pricing.CURRENCY,
            "shelves": [
                {
                    "name": name,
                    "storage_per_gib_month": spec["storage"],
                    "retrieval_per_gib": spec["retrieval"],
                    "min_months": spec["min_months"],
                }
                for name, spec in pricing.CLASSES.items()
            ],
            "prices_as_of": pricing.PRICES_AS_OF,
            "prices_source": pricing.PRICES_SOURCE,
        },
        "error": None,
        "under_the_hood": None,
    }


class DropBody(BaseModel):
    session_id: str = ""
    player: str = "unknown crew"
    crate_id: str
    shelf: str


@router.post("/crate")
def drop_crate(body: DropBody):
    s = settings()
    hood = Hood(ROOM)
    try:
        require(s.bucket, "BUCKET", "Create the crates bucket and set BUCKET (setup.md §4)")

        crate = _BY_ID.get(body.crate_id)
        if crate is None:
            raise LookupError(f"no crate with id {body.crate_id!r}")
        shelf = body.shelf.upper()
        if shelf not in pricing.SHELVES:
            raise ValueError(f"{body.shelf!r} is not a shelf in this bay")

        cost = pricing.cost_of(
            crate["size_gib"], crate["reads_per_month"], crate["keep_months"], shelf
        )
        best, best_cost = pricing.cheapest(
            crate["size_gib"], crate["reads_per_month"], crate["keep_months"]
        )
        correct = shelf == best

        client, token_source = gcs.client_as(s.sa_storage)
        name = f"crates/{body.session_id or 'no-session'}/{crate['id']}.json"

        # Deliberately tiny: the cost model is about the crate's stated size, while the
        # real object stays about a kilobyte so the actual bill rounds to nothing.
        payload = json.dumps({**crate, "shelf": shelf, "player": body.player})

        blob = client.bucket(s.bucket).blob(name)
        blob.storage_class = shelf  # per-object class, set before the upload

        with hood.op(
            "storage",
            "storage.objects.insert",
            f"gs://{s.bucket}/{name}",
            acting_sa=s.sa_storage,
            token_source=token_source,
        ) as op:
            blob.upload_from_string(payload, content_type="application/json")
            op.note = f"storageClass={shelf}, {len(payload)} bytes"

        latency = hood.last_latency()
        score_delta = scoring.task_score(correct, latency)

        sessions.track(body.session_id, sessions.GCS_OBJECTS, name)
        sessions.track(body.session_id, sessions.SAS_USED, s.sa_storage)
        sessions.add_score(body.session_id, ROOM, score_delta)
        sessions.record_event(
            body.session_id, body.player, ROOM, f"stow:{crate['id']}",
            correct, latency, score_delta, f"gs://{s.bucket}/{name}",
        )

        return hood.envelope(
            data={
                "object": {
                    "name": blob.name,
                    "bucket": blob.bucket.name,
                    "storage_class": blob.storage_class,
                    "generation": blob.generation,
                    "size_bytes": blob.size,
                    "time_created": blob.time_created.isoformat() if blob.time_created else None,
                },
                "cost_usd": cost,
                "best_shelf": best,
                "best_cost_usd": best_cost,
                "overpaid_usd": round(cost - best_cost, 2),
                "correct": correct,
                "latency_ms": latency,
                "score_delta": score_delta,
            }
        )
    except (LookupError, ValueError) as exc:
        return fail(hood, exc, status=400)
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)


# ---------------------------------------------------------------- bucket namespace

# Google's own bucket naming rules, checked before we bother the API.
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$")
MAX_ATTEMPTS = 6


class ClaimBody(BaseModel):
    session_id: str = ""
    player: str = "unknown crew"
    name: str


@router.post("/claim")
def claim_bucket(body: ClaimBody):
    """Try to create a bucket with this name, then immediately delete it.

    Bucket names are one flat namespace shared by every Google Cloud customer, so a
    common name collides with somebody else's bucket that you will never see. The 409
    is the lesson; the delete keeps the project clean either way.
    """
    s = settings()
    hood = Hood(ROOM)
    try:
        name = body.name.strip().lower()
        if not NAME_RE.match(name) or ".." in name:
            raise ValueError(
                "3-63 chars, lowercase letters, digits, dots, hyphens; must start and end alphanumeric"
            )

        client, token_source = gcs.client_as(s.sa_bucketsmith)
        taken = False
        created = False
        verbatim = None

        with hood.op(
            "storage", "storage.buckets.insert", f"gs://{name}",
            acting_sa=s.sa_bucketsmith, token_source=token_source, expect_denied=False,
        ) as op:
            try:
                client.create_bucket(name, location=s.region or "europe-west2")
                created = True
                op.note = "name was free"
            except Exception as exc:  # noqa: BLE001
                taken = True
                op.status = "409 Conflict"
                op.error_verbatim = str(exc)[:400]
                verbatim = str(exc)[:400]

        deleted = False
        if created:
            # Nothing is left behind: the game claims the name only long enough to
            # prove it was free.
            with hood.op(
                "storage", "storage.buckets.delete", f"gs://{name}",
                acting_sa=s.sa_bucketsmith, token_source=token_source,
            ):
                client.bucket(name).delete()
                deleted = True

        latency = hood.total_ms
        score_delta = scoring.task_score(created, latency) if created else 0
        sessions.add_score(body.session_id, ROOM, score_delta)
        sessions.record_event(
            body.session_id, body.player, ROOM, "claim",
            created, latency, score_delta, f"gs://{name}",
        )
        return hood.envelope(
            data={"name": name, "taken": taken, "created": created, "deleted": deleted,
                  "error_verbatim": verbatim, "latency_ms": latency,
                  "score_delta": score_delta, "max_attempts": MAX_ATTEMPTS}
        )
    except ValueError as exc:
        return fail(hood, exc, status=400)
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)


# ------------------------------------------------------------------- signed URLs

class SignBody(BaseModel):
    session_id: str = ""
    player: str = "unknown crew"
    ttl_s: int = Field(default=10, ge=2, le=120)


@router.post("/sign")
def sign_url(body: SignBody):
    """Mint a real V4 signed URL for the seeded manifest.

    Impersonated credentials can sign because roles/iam.serviceAccountTokenCreator
    carries signBlob, so the signature is produced by Google's IAM service rather than
    by a private key sitting in this container.
    """
    s = settings()
    hood = Hood(ROOM)
    try:
        creds, token_source = creds_for(s.sa_storage)
        client = gcs.client_as_credentials(creds)
        blob = client.bucket(s.bucket).blob("admin/cargo-manifest.txt")

        with hood.op(
            "iamcredentials", "iamcredentials.serviceAccounts.signBlob",
            f"gs://{s.bucket}/{blob.name}",
            acting_sa=s.sa_storage, token_source=token_source,
        ) as op:
            # Let the impersonated credential sign through its own source identity:
            # google-auth then calls signBlob as sa-runtime, which already holds
            # tokenCreator on this account. Passing an access token instead makes the
            # storage library call signBlob as the storage account on itself, which is
            # a different permission and is denied.
            url = blob.generate_signed_url(
                version="v4",
                expiration=dt.timedelta(seconds=body.ttl_s),
                method="GET",
                credentials=creds,
            )
            op.note = f"v4 signature, ttl {body.ttl_s}s"

        return hood.envelope(
            data={"url": url, "ttl_s": body.ttl_s, "latency_ms": hood.last_latency()}
        )
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)


class FetchBody(BaseModel):
    session_id: str = ""
    player: str = "unknown crew"
    url: str
    phase: str = "early"


@router.post("/fetch")
def fetch_url(body: FetchBody):
    """Really fetch the signed URL and report exactly what Google returned."""
    import httpx

    hood = Hood(ROOM)
    try:
        with hood.op(
            "storage", "GET (signed url)", body.url.split("?")[0],
            acting_sa="nobody -- the signature is the credential",
            token_source="signed url",
        ) as op:
            resp = httpx.get(body.url, timeout=15)
            op.status = f"{resp.status_code} {resp.reason_phrase}"
            if resp.status_code >= 400:
                op.error_verbatim = resp.text[:400]
            op.note = f"{body.phase} fetch"

        return hood.envelope(
            data={"phase": body.phase, "status": resp.status_code,
                  "ok": resp.status_code == 200,
                  "body_head": resp.text[:220],
                  "latency_ms": hood.last_latency()}
        )
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)


# ---------------------------------------------------------------------------
# MANIFEST LOCK -- optimistic concurrency, and the update you lose without it.
#
# Two crew edit the same manifest. The deck really performs the competing write, so
# the generation the player is holding really does go stale underneath them. Send the
# write without a precondition and Cloud Storage accepts it and the other edit is
# genuinely gone -- the deck proves that by reading the object back.
# ---------------------------------------------------------------------------

MANIFEST_BASE = "Hull plating: 4 crates logged.\n"
MANIFEST_OTHER = "Nav computer: course corrected for the flare.\n"
MANIFEST_MINE = "Reactor: coolant topped up.\n"


def _manifest_name(session_id: str) -> str:
    return f"crates/{session_id or 'no-session'}/manifest.txt"


class ManifestOpen(BaseModel):
    session_id: str = ""
    player: str = "unknown crew"


@router.post("/manifest/open")
def manifest_open(body: ManifestOpen):
    """Put the manifest on the shelf and hand back its real generation number."""
    s = settings()
    hood = Hood(ROOM)
    try:
        require(s.bucket, "BUCKET", "Create the crates bucket and set BUCKET (setup.md §4)")
        client, token_source = gcs.client_as(s.sa_storage)
        name = _manifest_name(body.session_id)
        blob = client.bucket(s.bucket).blob(name)

        with hood.op(
            "storage", "storage.objects.insert", f"gs://{s.bucket}/{name}",
            acting_sa=s.sa_storage, token_source=token_source,
        ) as op:
            blob.upload_from_string(MANIFEST_BASE, content_type="text/plain")
            op.note = f"generation {blob.generation}"

        return hood.envelope(data={
            "object": f"gs://{s.bucket}/{name}",
            "generation": str(blob.generation),
            "text": MANIFEST_BASE,
            "your_line": MANIFEST_MINE.strip(),
        })
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)


class ManifestWrite(BaseModel):
    session_id: str = ""
    player: str = "unknown crew"
    # 'stale' = the generation you were handed, 'current' = re-read it first,
    # 'zero' = only-if-absent, 'none' = no precondition at all.
    precondition: str = Field(default="none")
    predicted_status: str = Field(default="")
    competing: bool = Field(default=True)


@router.post("/manifest/write")
def manifest_write(body: ManifestWrite):
    """Race a real competing write, then apply the player's, precondition and all."""
    s = settings()
    hood = Hood(ROOM)
    try:
        require(s.bucket, "BUCKET", "Create the crates bucket and set BUCKET (setup.md §4)")
        client, token_source = gcs.client_as(s.sa_storage)
        name = _manifest_name(body.session_id)
        bucket = client.bucket(s.bucket)

        # What the player was told last time they looked.
        stale_gen = None
        with hood.op(
            "storage", "storage.objects.get", f"gs://{s.bucket}/{name}",
            acting_sa=s.sa_storage, token_source=token_source,
        ) as op:
            probe = bucket.get_blob(name)
            if probe is None:
                raise LookupError("open the manifest first")
            stale_gen = probe.generation
            op.note = f"generation {stale_gen}"

        # The other crew member's edit. A real second write, so the generation the
        # player is holding really is out of date from here on.
        if body.competing:
            with hood.op(
                "storage", "storage.objects.insert", f"gs://{s.bucket}/{name}",
                acting_sa=s.sa_storage, token_source=token_source,
            ) as op:
                other = bucket.blob(name)
                other.upload_from_string(
                    probe.download_as_text() + MANIFEST_OTHER, content_type="text/plain"
                )
                op.note = "the other crew member's edit landed"

        # Re-reading is a real call and a real choice: it costs you a round trip.
        current_gen = stale_gen
        if body.precondition == "current":
            with hood.op(
                "storage", "storage.objects.get", f"gs://{s.bucket}/{name}",
                acting_sa=s.sa_storage, token_source=token_source,
            ) as op:
                fresh = bucket.get_blob(name)
                current_gen = fresh.generation
                op.note = f"generation {current_gen}"

        match = {
            "stale": stale_gen,
            "current": current_gen,
            "zero": 0,
            "none": None,
        }.get(body.precondition, None)

        # Whatever the player is about to write is built on the text they last saw --
        # which is exactly why dropping the precondition destroys the other edit.
        base = MANIFEST_BASE if body.precondition in ("stale", "zero", "none") \
            else bucket.get_blob(name).download_as_text()
        payload = base + MANIFEST_MINE

        status = "200 OK"
        verbatim = None
        blob = bucket.blob(name)
        try:
            with hood.op(
                "storage", "storage.objects.insert", f"gs://{s.bucket}/{name}",
                acting_sa=s.sa_storage, token_source=token_source,
            ) as op:
                op.note = f"ifGenerationMatch={match if match is not None else 'omitted'}"
                blob.upload_from_string(
                    payload, content_type="text/plain", if_generation_match=match
                )
        except Exception as exc:  # noqa: BLE001
            status = hood.ops[-1].status
            verbatim = str(exc)

        with hood.op(
            "storage", "storage.objects.get", f"gs://{s.bucket}/{name}",
            acting_sa=s.sa_storage, token_source=token_source,
        ) as op:
            final = bucket.get_blob(name)
            final_text = final.download_as_text()
            op.note = f"generation {final.generation}"

        # The whole point: did the other crew member's line survive?
        lost_update = MANIFEST_OTHER.strip() not in final_text
        mine_landed = MANIFEST_MINE.strip() in final_text
        code = status.split()[0]
        predicted_ok = bool(body.predicted_status) and body.predicted_status == code

        return hood.envelope(data={
            "status": status,
            "code": code,
            "verbatim": verbatim,
            "stale_generation": str(stale_gen),
            "final_generation": str(final.generation),
            "final_text": final_text,
            "lost_update": lost_update,
            "mine_landed": mine_landed,
            "predicted_ok": predicted_ok,
            "solved": mine_landed and not lost_update,
        })
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)
