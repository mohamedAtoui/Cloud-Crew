# Operating Cloud Crew

## Workload limits versus billing

`backend/app/quotas.py` defines session workload limits. A Firestore transaction
reads the session and atomically reserves request, reactor, document-row, and
resource-setup allowances. Multiple Cloud Run instances share that record. A
retry or unsuccessful room call still consumes an attempt. Limits count requests
or declared row workloads, not individual downstream SDK retries or billable units.

Task requests require an existing session. Finished/older-than-two-hours sessions
can use only dedicated close/finish routes, with a separate cleanup allowance.
The store fails closed. Payloads above 64 KiB are rejected before JSON parsing or
cloud work. These controls do not authenticate a person or prevent them creating
new sessions. Health probes and session creation are not covered by the per-session
counter. Restrict an operator demo at the hosting layer before public exposure.

Billing alerts notify an operator; they do not stop charges. Cloud Run instance
limits, BigQuery maximum bytes billed, IAM restrictions, service quotas, and this
application's attempt limits constrain particular workloads. None is a universal
dollar cap. The Storage Bay's in-game budget models fictional crate sizes; actual
uploads are small metadata objects and have a separate real cloud bill.

## Cleanup checks

The session summary lists tracked resource names. It re-lists the session's GCS
prefix and reports each object as present, absent, or unknown. Listing errors must
never be rendered as successful deletion. `gcs_cleanup_verified` means only a
successful GCS listing found no objects. It says nothing about SQL or other services.

SQL rows in the summary distinguish a recorded drop from missing cleanup bookkeeping;
they are not live SQL existence checks. Use the Database finish, Comms close, and
Vault close actions before ending the demonstration. Check residual tables, Pub/Sub
resources, secret versions, and storage objects in the project console afterward.
Long-lived baseline resources (including Cloud SQL) keep incurring charges until
an operator explicitly decommissions them.

The one-day bucket lifecycle rule schedules deletion asynchronously; it is not an
immediate purge guarantee. Inspect lifecycle configuration and verify absence
rather than assuming a resource disappeared because time passed.

## Offline verification

`pytest` uses fake tasks and patched cloud clients. No cloud identity or paid
resource operation is needed. A future Firestore-emulator integration test should
verify transaction contention across workers; the current pure counter tests do
not claim to reproduce production concurrency.
