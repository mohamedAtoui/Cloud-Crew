"""COMMS RELAY -- Pub/Sub.

Pneumatic message tubes. Five messages go in, two of them are poison, and the deck is
about what happens to a message you do not acknowledge.

The part people get wrong: a subscriber that nacks and a subscriber that crashed look
identical from Pub/Sub's side. Both simply fail to ack, so both get the message again.
At-least-once delivery is not a promise you will see a message once -- it is a promise
you will see it at least once, and the deliveryAttempt counter on each pull is the
evidence.

Everything is session-scoped: its own topic, subscription and dead-letter topic, all
named with the session id and deleted on close. The subscriptions also carry a real
one-day expiration policy, so anything an abandoned run leaves behind Google reaps.
"""

from contextlib import contextmanager

from fastapi import APIRouter
from google.api_core import exceptions as gexc
from google.cloud import pubsub_v1
from google.protobuf.duration_pb2 import Duration
from pydantic import BaseModel, Field

from ..config import settings
from ..errors import NotConfigured, require
from ..hood import Hood
from ..impersonate import creds_for
from ._base import fail

router = APIRouter(prefix="/api/comms", tags=["comms"])

ROOM = "comms"
SETUP_STEP = "Enable pubsub.googleapis.com and create sa-tubes (setup.md §16)"

# Every call carries this. Without it the client retries a missing API for the better
# part of a minute and the deck looks hung rather than unprovisioned -- the same reason
# gcp/fs.py pins its own deadline.
CALL_TIMEOUT_S = 8

# retry=None matters as much as the timeout. The generated clients wrap calls in a
# retry policy whose own deadline outlives the per-attempt timeout, so without this an
# unreachable API still burns half a minute before giving up.
NO_RETRY = None

ACK_DEADLINE_S = 10          # Pub/Sub's minimum; redelivery cannot be faster than this
MAX_ATTEMPTS = 5             # after this many failed deliveries, Google dead-letters it

CARGO = [
    {"id": "m1", "text": "hull temp nominal", "poison": False},
    {"id": "m2", "text": "coolant pressure nominal", "poison": False},
    {"id": "m3", "text": "<< CORRUPT FRAME >>", "poison": True},
    {"id": "m4", "text": "nav fix acquired", "poison": False},
    {"id": "m5", "text": "<< CORRUPT FRAME >>", "poison": True},
]


def _names(session_id: str) -> dict:
    s = settings()
    project = require(s.project_id, "PROJECT_ID", "Set PROJECT_ID (setup.md §2)")
    safe = "".join(c for c in (session_id or "anon") if c.isalnum())[:12].lower() or "anon"
    return {
        "project": project,
        "topic": f"projects/{project}/topics/cc-tube-{safe}",
        "dead": f"projects/{project}/topics/cc-dead-{safe}",
        "sub": f"projects/{project}/subscriptions/cc-sub-{safe}",
        "dead_sub": f"projects/{project}/subscriptions/cc-deadsub-{safe}",
    }


@contextmanager
def _clients():
    """Publisher and subscriber, guaranteed closed.

    Both hold gRPC channels on non-daemon threads. Leave one open and uvicorn's reloader
    hangs on "waiting for background tasks to complete", and on Cloud Run the container
    never exits -- which on a service billed by instance time is not a small bug.
    """
    s = settings()
    creds, token_source = creds_for(s.sa_tubes)
    pub = pubsub_v1.PublisherClient(credentials=creds)
    sub = pubsub_v1.SubscriberClient(credentials=creds)
    try:
        yield pub, sub, token_source
    finally:
        try:
            sub.close()
        finally:
            pub.transport.close()


class CommsBody(BaseModel):
    session_id: str = ""
    player: str = "unknown crew"


@router.post("/open")
def open_relay(body: CommsBody):
    """Build the tube, the dead-letter tube, and a subscription wired between them."""
    s = settings()
    hood = Hood(ROOM)
    try:
        n = _names(body.session_id)
        with _clients() as (pub, sub, token_source):
            for key in ("topic", "dead"):
                with hood.op("pubsub", "pubsub.topics.create", n[key],
                             acting_sa=s.sa_tubes, token_source=token_source) as op:
                    try:
                        pub.create_topic(request={"name": n[key]}, timeout=CALL_TIMEOUT_S, retry=NO_RETRY)
                        op.note = "created"
                    except gexc.AlreadyExists:
                        op.note = "already there"

            with hood.op("pubsub", "pubsub.subscriptions.create", n["sub"],
                         acting_sa=s.sa_tubes, token_source=token_source) as op:
                try:
                    sub.create_subscription(request={
                        "name": n["sub"],
                        "topic": n["topic"],
                        "ack_deadline_seconds": ACK_DEADLINE_S,
                        "dead_letter_policy": {
                            "dead_letter_topic": n["dead"],
                            "max_delivery_attempts": MAX_ATTEMPTS,
                        },
                        "expiration_policy": {"ttl": Duration(seconds=86400)},
                    }, timeout=CALL_TIMEOUT_S, retry=NO_RETRY)
                    op.note = f"ack deadline {ACK_DEADLINE_S}s, dead-letter after {MAX_ATTEMPTS}"
                except gexc.AlreadyExists:
                    op.note = "already there"

            with hood.op("pubsub", "pubsub.subscriptions.create", n["dead_sub"],
                         acting_sa=s.sa_tubes, token_source=token_source) as op:
                try:
                    sub.create_subscription(request={
                        "name": n["dead_sub"], "topic": n["dead"],
                        "expiration_policy": {"ttl": Duration(seconds=86400)},
                    }, timeout=CALL_TIMEOUT_S, retry=NO_RETRY)
                    op.note = "so you can read what got dead-lettered"
                except gexc.AlreadyExists:
                    op.note = "already there"

            published = []
            for m in CARGO:
                with hood.op("pubsub", "pubsub.topics.publish", n["topic"],
                             acting_sa=s.sa_tubes, token_source=token_source) as op:
                    fut = pub.publish(n["topic"], m["text"].encode(),
                                      cargo_id=m["id"], poison=str(m["poison"]).lower())
                    mid = fut.result(timeout=CALL_TIMEOUT_S)
                    op.note = f"message {mid}"
                published.append({"id": m["id"], "message_id": mid})

        return hood.envelope(data={
            "topic": n["topic"], "subscription": n["sub"], "dead_letter": n["dead"],
            "ack_deadline_s": ACK_DEADLINE_S, "max_delivery_attempts": MAX_ATTEMPTS,
            "published": published,
        })
    except gexc.NotFound as exc:
        return fail(hood, NotConfigured(str(exc), SETUP_STEP))
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)


class PullBody(CommsBody):
    ack: list[str] = Field(default_factory=list)
    nack: list[str] = Field(default_factory=list)


@router.post("/pull")
def pull(body: PullBody):
    """Settle whatever the player decided last round, then pull again for real."""
    s = settings()
    hood = Hood(ROOM)
    try:
        n = _names(body.session_id)
        with _clients() as (_pub, sub, token_source):
            if body.ack:
                with hood.op("pubsub", "pubsub.subscriptions.acknowledge", n["sub"],
                             acting_sa=s.sa_tubes, token_source=token_source) as op:
                    sub.acknowledge(
                        request={"subscription": n["sub"], "ack_ids": body.ack},
                        timeout=CALL_TIMEOUT_S, retry=NO_RETRY)
                    op.note = f"{len(body.ack)} acked -- gone for good"

            if body.nack:
                with hood.op("pubsub", "pubsub.subscriptions.modifyAckDeadline", n["sub"],
                             acting_sa=s.sa_tubes, token_source=token_source) as op:
                    sub.modify_ack_deadline(request={
                        "subscription": n["sub"], "ack_ids": body.nack,
                        "ack_deadline_seconds": 0,
                    }, timeout=CALL_TIMEOUT_S, retry=NO_RETRY)
                    op.note = f"{len(body.nack)} nacked -- back in the queue immediately"

            with hood.op("pubsub", "pubsub.subscriptions.pull", n["sub"],
                         acting_sa=s.sa_tubes, token_source=token_source) as op:
                resp = sub.pull(request={"subscription": n["sub"], "max_messages": 10},
                                timeout=CALL_TIMEOUT_S, retry=NO_RETRY)
                op.note = f"{len(resp.received_messages)} message(s)"

            messages = [{
                "ack_id": r.ack_id,
                "cargo_id": r.message.attributes.get("cargo_id", "?"),
                "poison": r.message.attributes.get("poison") == "true",
                "text": r.message.data.decode(errors="replace"),
                "delivery_attempt": r.delivery_attempt,
            } for r in resp.received_messages]

            with hood.op("pubsub", "pubsub.subscriptions.pull", n["dead_sub"],
                         acting_sa=s.sa_tubes, token_source=token_source) as op:
                dead = sub.pull(request={"subscription": n["dead_sub"], "max_messages": 10},
                                timeout=CALL_TIMEOUT_S, retry=NO_RETRY)
                op.note = f"{len(dead.received_messages)} dead-lettered"

            dead_ids = [r.message.attributes.get("cargo_id", "?")
                        for r in dead.received_messages]
            if dead.received_messages:
                sub.acknowledge(request={
                    "subscription": n["dead_sub"],
                    "ack_ids": [r.ack_id for r in dead.received_messages],
                }, timeout=CALL_TIMEOUT_S, retry=NO_RETRY)

        return hood.envelope(data={
            "messages": messages,
            "dead_lettered": dead_ids,
            "max_delivery_attempts": MAX_ATTEMPTS,
        })
    except gexc.NotFound as exc:
        return fail(hood, NotConfigured(str(exc), SETUP_STEP))
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)


@router.post("/close")
def close_relay(body: CommsBody):
    """Take the tubes down again. Session-scoped means session-scoped."""
    s = settings()
    hood = Hood(ROOM)
    try:
        n = _names(body.session_id)
        removed = []
        with _clients() as (pub, sub, token_source):
            for key in ("sub", "dead_sub"):
                with hood.op("pubsub", "pubsub.subscriptions.delete", n[key],
                             acting_sa=s.sa_tubes, token_source=token_source) as op:
                    try:
                        sub.delete_subscription(request={"subscription": n[key]},
                                                timeout=CALL_TIMEOUT_S, retry=NO_RETRY)
                        removed.append(n[key])
                        op.note = "deleted"
                    except gexc.NotFound:
                        op.note = "already gone"
            for key in ("topic", "dead"):
                with hood.op("pubsub", "pubsub.topics.delete", n[key],
                             acting_sa=s.sa_tubes, token_source=token_source) as op:
                    try:
                        pub.delete_topic(request={"topic": n[key]}, timeout=CALL_TIMEOUT_S, retry=NO_RETRY)
                        removed.append(n[key])
                        op.note = "deleted"
                    except gexc.NotFound:
                        op.note = "already gone"
        return hood.envelope(data={"removed": removed})
    except Exception as exc:  # noqa: BLE001
        return fail(hood, exc)
