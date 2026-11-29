# Simulated interface walkthrough

![Simulated Cloud Crew walkthrough](demo.gif)

This animation is assembled from four unmodified browser screenshots captured on
29 November 2026: lobby, ship, Reactor console after eight fixture requests, and
Under the Hood. It demonstrates the interface, **not Google Cloud execution**.
The gold banner remains visible throughout. Fixture trace latency is zero by
design; the console's measured round trip is only the local HTTP request.

## Reproduce locally

After installing the project's dependencies:

```bash
.venv/bin/uvicorn backend.demo:app --host 127.0.0.1 --port 8001
```

1. Open `http://127.0.0.1:8001` and launch.
2. Choose **Preview Reactor after launch**, then **Console**.
3. Send a ping or burst; press Tab to inspect the simulated trace.
4. Use Escape to close overlays or return to the lobby to reset the fixture count.

`backend/demo.py` is a separate application. It imports no cloud providers, reads
no credentials, disables the Firebase client, keeps state in memory, and never
falls through to live production routes. It supports the Reactor console only;
other API operations return an explicit unsupported response. Pings are capped at
80 per lobby session. Do not deploy this fixture server as the real game.

## Real-service recording

For evidence of cloud gameplay, use the normal production app in a disposable,
operator-provisioned project. Record a real task, its API trace, an expected IAM
denial, and the room cleanup actions. Verify remaining resources using the
[operations checklist](operations.md). A live-service recording is still pending;
no cloud provisioning or paid execution was run for this cleanup.
