# Cloud Crew

**Live: <https://cloud-crew-5lvu57ecdq-nw.a.run.app>** — running on Cloud Run in
europe-west2, which is itself part of the lesson.

A top-down arcade game that teaches Google Cloud by refusing to pretend.

You walk a spaceship. The ship is a real GCP project. Each of its nine decks is one
core service, and the deck's task performs that service's actual operation against real
infrastructure. Press **Tab** anywhere and the UNDER THE HOOD overlay shows you the
API method that just ran, the real resource name it touched, which service account
acted, and the measured milliseconds.

## The one rule

**The game never simulates.** Every task performs a real GCP operation and displays
the real result and the real latency. If a task cannot be real, it does not go in the
game. This has consequences the code takes seriously:

- Run it on your laptop and the Reactor room tells you outright that there is no
  autoscaler there, instead of animating a fake needle.
- Provision half the project and the lobby shows you exactly which system is offline
  and which section of `setup.md` fixes it. No room ever fakes a success.
- Put a crate on the wrong shelf and it still uploads, because Cloud Storage would
  have accepted it too. You just score zero and get told what it would cost you.
- The end-of-run debrief does not replay what we hoped happened. It re-lists the
  bucket live, so "already purged" means the object is genuinely gone.

## The ship

```mermaid
graph TB
    subgraph ship["THE SHIP — one Cloud Run container, europe-west2"]
        direction TB
        R["REACTOR<br/><i>traffic surge</i>"]
        S["STORAGE BAY<br/><i>sort the crates</i>"]
        C["CREW LOG<br/><i>file your report</i>"]
        A["ADMIN<br/><i>badges, access matrix</i>"]
        D["DATABASE<br/><i>repair the query, add the index</i>"]
    end

    R -->|"metadata server<br/>+ heartbeat doc"| CR["Cloud Run<br/>autoscaling, concurrency=1"]
    S -->|"objects.insert<br/>per-object storage class"| GCS["Cloud Storage<br/>1-day lifecycle purge"]
    C -->|"documents.create"| FS["Firestore<br/>native mode"]
    A -->|"generateAccessToken<br/>then a real 403"| IAM["IAM<br/>per-deck service accounts"]
    D -->|"real DDL, DML and EXPLAIN ANALYZE"| SQL["Cloud SQL<br/>Postgres, smallest tier"]

    FS -->|"onSnapshot, read-only"| B["Browser<br/>Phaser 3 + Firebase web SDK"]
    CR --> B

    classDef live fill:#0e2a35,stroke:#35d6f0,color:#cfe3ff
    classDef svc fill:#101a2e,stroke:#2a3a5c,color:#cfe3ff
    class R,S,C,A,D live
    class CR,GCS,FS,IAM,SQL,B svc
```

| # | Mission | Deck | Mechanic | What really happens |
|---|---|---|---|---|
| 1 | 01 Solar Flare ▲ | Reactor | burst vs ramp | 40 real requests; cold starts wreck the mean |
| 2 | 01 | Storage Bay | drag and drop | real uploads at each storage class, under a budget |
| 3 | 01 | Crew Log | two strategies | 60 rows, one at a time or one batched commit |
| 4 | 02 Lockdown ▲▲ | Admin | badge swipe | real impersonation; real 403 or the real file |
| 5 | 02 | Admin | predict-then-verify grid | nine cells, nine real calls, graded against Google |
| 6 | 03 Manifest Repair ▲▲▲ | Database | fragment assembly | real SQL on real Postgres; the wrong key still returns rows |
| 7 | 03 | Database | before / after | real `CREATE INDEX`, measured with `EXPLAIN ANALYZE` |
| 8 | 04 Quota Storm ▲▲▲▲ | Crew Log | dial the chunk size | real commits; find the latency curve yourself |
| 9 | 04 | Storage Bay | type a name | real `buckets.insert` and a real 409 from the global namespace |
| 10 | 05 Blackout ▲▲▲▲▲ | Reactor | sort real payloads | five deliberate failures: 403, 404, 409, 412, 400 |
| 11 | 05 | Storage Bay | TTL dial | a real V4 signed URL, really fetched alive and dead |
| 12 | 06 Shakedown ▲▲▲▲ | Storage Bay | pick a precondition | a real 412, or a real lost update you can read back |
| 13 | 06 | Crew Log | predict the bill | 60 reads versus 1, for the same answer |
| 14 | 06 | Admin | classify six outcomes | the oracle says yes and the read still 404s |
| 15 | 07 Deep Dive ▲▲▲▲▲ | Reactor | read the spec, predict the wall | live revision config; real shed load at the ceiling |
| 16 | 07 | Database | choose the index | Postgres correctly ignores the one you built |
| 17 | 08 Signals ▲▲▲▲ | Comms Relay | ack or nack | real redelivery, real dead-lettering at five attempts |
| 18 | 08 | Bridge | compose a filter | one incident among seven real log entries |
| 19 | 09 Ledger ▲▲▲▲▲ | Observatory | price it first | real bytes-scanned; LIMIT saves you nothing |
| 20 | 09 | Vault | order the operations | rotate without the consumer reading a dead version |

Every one ends in a real Google Cloud call. Difficulty climbs by tightening real
thresholds -- shorter clocks, fewer attempts, less slack -- never by hiding how the
service behaves.

## Every write goes through the backend

The browser talks to Firestore directly, but only to **read** — the leaderboard, the
crew log mirror, the reactor gauge. `infra/firestore.rules` allows public reads on
exactly those three collections and denies client writes everywhere. Writes go through
FastAPI, which authenticates as a per-room service account.

Each room impersonates its own identity holding only that room's permissions. It is
least privilege for its own sake, and it is also what makes the Admin deck's denials
real rather than staged.

## Architecture

```
backend/app/
  hood.py         the UNDER THE HOOD recorder every endpoint reports through
  impersonate.py  cached per-service-account impersonation
  errors.py       real failures translated into "here is the setup step that fixes it"
  sessions.py     what real resources this run touched (the seam for a future BigQuery deck)
  gcp/            thin clients: firestore, storage, cloud sql, metadata server
  rooms/          one router per deck
frontend/js/
  hood.js         the Tab overlay
  hud.js          the HUD and minimap, in DOM so the text stays sharp
  mapscreen.js    the whole ship on M, drawn from the same MAP the scene builds from
  shipmap.js      the ship, one character per tile
  missions.js     nine missions, twenty objectives, one mechanic each
  state.js        mission progression; completion keyed by mission:task
  scenes/         Boot, Lobby, Ship, UI
  panels/         one panel per task, registered by task id
```

Every API response carries the same envelope, which is what makes the overlay
possible at all:

```jsonc
{
  "ok": true,
  "data": { },
  "error": null,
  "under_the_hood": {
    "room": "storage_bay",
    "total_ms": 214,
    "ops": [{
      "service": "storage",
      "method": "storage.objects.insert",
      "resource": "gs://sus-central1-crew/crates/s-ab12/tax-records.json",
      "acting_sa": "sa-storage@sus-central1.iam.gserviceaccount.com",
      "token_source": "impersonated (cache hit)",
      "latency_ms": 142,
      "status": "200 OK"
    }]
  }
}
```

## Running it

`setup.md` takes a fresh Google Cloud account to a public URL. Short version:

```bash
python3.12 -m venv .venv && .venv/bin/pip install -r backend/requirements.txt
cp .env.example .env          # fill in after setup.md §8
.venv/bin/uvicorn backend.app.main:app --reload --port 8080
```

The lobby's SHIP SYSTEMS board probes every dependency for real, so it doubles as
the setup checklist.

## Cost

Cloud Run scales to zero, and the Firestore and Cloud Storage usage sits inside the
free tiers. Crates are ~1 KiB and purged daily, and the bucket-naming task deletes
anything it manages to create. The one standing cost is the Cloud SQL instance behind
the Database deck, about £8-10/month; `setup.md` §7 has the commands to stop or delete
it between sessions, and a £5 budget alert.

## Not built, on purpose

Memorystore, a load balancer navigation room, a Gemini hint terminal, multiplayer,
impostor mode. The seams are designed — the events
collection is deliberately flat so a BigQuery export can point at it later — but none
of it is stubbed, because a stub would be a simulation.

## Controls

**WASD** or arrows to walk · **Tab** for UNDER THE HOOD · **M** for the ship map ·
**L** back to the lobby · **F** for the debrief · **Esc** to close
