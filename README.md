# Cloud Crew

A keyboard-controlled spaceship game for learning Google Cloud. Each deck connects
a small task to a real service operation: storage, IAM, Firestore, Cloud Run,
Postgres, Pub/Sub, BigQuery, logging, or Secret Manager.

The **Under the Hood** panel shows the API method, resource, identity, and latency.
Unconfigured services report an error; gameplay does not invent cloud successes.
The original learning-decks implementation is included.

## Run locally

Python 3.12. The frontend is plain JavaScript with a bundled Phaser runtime.

```bash
git clone https://github.com/mohamedAtoui/Cloud-Crew.git
cd Cloud-Crew
uv venv --python 3.12
uv pip install -r backend/requirements.txt
cp .env.example .env
.venv/bin/uvicorn backend.app.main:app --reload
```

Open `http://localhost:8000`. An unconfigured local server can display the lobby,
but real tasks need a provisioned project and credentials. Follow [setup.md](setup.md)
for deployment. Running provisioning or gameplay can incur cloud charges.

## Controls

WASD / arrows to walk, E to use a station, Tab for API traces, M for the ship map,
and Escape to close a panel. The current game requires a keyboard.
See the [simulated interface walkthrough](docs/demo.md) for a recorded preview
and a credential-free local demo. Its separate fixture server makes no cloud calls.

![Simulated interface demo — no cloud operations](docs/demo.gif)

## Enforced limits

A Firestore transaction reserves each session's task attempts before gameplay:
256 requests, 80 reactor pings, 10,000 document rows, and 16 resource setups.
Sessions expire after two hours. A separate 24-attempt allowance keeps cleanup
available after expiry or task exhaustion. Request bodies are limited to 64 KiB.

Failed attempts retain their reservation. An unavailable quota store stops the
request. These are per-session workload controls, **not a dollar spending cap**.
New sessions and unmetered health reads still require hosting-level controls.
See [operations](docs/operations.md) for the limits and cleanup responsibilities.

## Check without a cloud account

```bash
uv pip install pytest
.venv/bin/python -m pytest -q
```

Tests mock cloud boundaries. They cover quota rejection before task execution,
expiry/cleanup access, and unknown cleanup status after a failed object check.
They do not claim that the live services are provisioned or end-to-end verified.

## Structure

- `backend/app/` — API, room operations, quota accounting, and session records.
- `frontend/` — ship, room panels, assets, and API trace overlay.
- `infra/` and `scripts/` — operator-run provisioning and configuration.
- `tests/` — offline regressions; `docs/` — operations and demonstration notes.
