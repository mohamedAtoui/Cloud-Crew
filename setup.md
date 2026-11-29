# Setting up Cloud Crew

From a fresh Google Cloud account to a public URL you can walk around in.

Every command here was checked against current Google Cloud documentation. Where a
step genuinely needs a human (billing, OAuth), it says so rather than pretending a
flag exists.

**Cost:** everything except §7 has **no always-on billable resource** -- Cloud Run
scales to zero and the Firestore and Cloud Storage usage sits inside the free tiers.
Only the Cloud SQL instance in §7 costs money to leave running, about £8-10/month.
Stop or delete it between sessions; §7 has the commands.

Two extras the later missions need, both in §6c: a `crewBucketSmith` custom role (so
the bucket-naming task can create and delete buckets and nothing else), and a
self-signing grant on `sa-storage` so it can mint V4 signed URLs.

---

## Conventions

```bash
export PROJECT_ID=sus-central1          # must be globally unique; pick another if taken
export REGION=europe-west2              # London
export BUCKET=$PROJECT_ID-crew
export DEV_EMAIL="you@example.com"      # the Google account you log in with
```

---

## §1 Install the tools

```bash
brew install --cask google-cloud-sdk
brew install python@3.12
```

Python 3.12 specifically: `grpcio`, which Firestore depends on, has reliable wheels
there. Node is only needed for `npx firebase-tools` in §8 and §9.

---

## §2 Log in and create the project

```bash
gcloud auth login
gcloud projects create $PROJECT_ID
```

**Human step:** link a billing account. Google requires this before most APIs will
work, and it is deliberately not scriptable without an existing billing account id.
Open <https://console.cloud.google.com/billing/linkedaccount?project=sus-central1>
and link one. New accounts get a free trial credit, and a trial is never charged
without you explicitly upgrading.

If you already know your billing account id, this works instead:

```bash
gcloud billing accounts list
gcloud billing projects link $PROJECT_ID --billing-account=XXXXXX-XXXXXX-XXXXXX
```

Then point the tools at the project and get Application Default Credentials, which
is what the game uses when you run it on your laptop:

```bash
gcloud config set project $PROJECT_ID
gcloud auth application-default login
gcloud auth application-default set-quota-project $PROJECT_ID
```

---

## §3 Enable the APIs

```bash
gcloud services enable \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  iam.googleapis.com \
  iamcredentials.googleapis.com \
  firestore.googleapis.com \
  storage.googleapis.com \
  firebase.googleapis.com
```

`iamcredentials` is the one people forget. Without it no room can act as its own
service account, and the game will tell you so in the lobby rather than guessing.

---

## §4 The crates bucket

```bash
gcloud storage buckets create gs://$BUCKET \
  --location=$REGION \
  --uniform-bucket-level-access

gcloud storage buckets update gs://$BUCKET --lifecycle-file=infra/lifecycle.json
```

The lifecycle rule deletes every object after one day, so playing the game does not
slowly fill a bucket. Crates are capped at about 1 KiB each, which matters because
Coldline and Archive bill a 90- and 365-day minimum: deleting a tiny object early
costs a fraction of a penny, and the game says so in the room.

---

## §5 Firestore

```bash
gcloud firestore databases create --location=$REGION --type=firestore-native
```

This creates the `(default)` database in Standard edition, which is the one the free
tier applies to. Do not create it as Enterprise edition.

---

## §6 Service accounts

Each room acts as its own identity holding only what that room needs. This is what
makes the ADMIN deck's 403s real instead of theatre.

```bash
# V1 rooms
for SA in sa-runtime sa-reactor sa-storage sa-crewlog; do
  gcloud iam service-accounts create $SA --display-name="Cloud Crew $SA"
done

SA_EMAIL() { echo "$1@$PROJECT_ID.iam.gserviceaccount.com"; }

# Firestore access for the rooms that use it, plus the game's own bookkeeping.
for SA in sa-runtime sa-reactor sa-crewlog; do
  gcloud projects add-iam-policy-binding $PROJECT_ID \
    --member="serviceAccount:$(SA_EMAIL $SA)" \
    --role="roles/datastore.user" --condition=None
done

# The storage room gets object access on one bucket only, not project-wide.
gcloud storage buckets add-iam-policy-binding gs://$BUCKET \
  --member="serviceAccount:$(SA_EMAIL sa-storage)" \
  --role="roles/storage.objectAdmin"

# The runtime identity and you both need to be able to impersonate the room accounts.
for SA in sa-reactor sa-storage sa-crewlog; do
  gcloud iam service-accounts add-iam-policy-binding $(SA_EMAIL $SA) \
    --member="serviceAccount:$(SA_EMAIL sa-runtime)" \
    --role="roles/iam.serviceAccountTokenCreator"
  gcloud iam service-accounts add-iam-policy-binding $(SA_EMAIL $SA) \
    --member="user:$DEV_EMAIL" \
    --role="roles/iam.serviceAccountTokenCreator"
done
```

### §6b Badge accounts (the ADMIN deck)

```bash
for SA in sa-admin sa-badge-engineer sa-badge-captain sa-badge-intern; do
  gcloud iam service-accounts create $SA --display-name="Cloud Crew $SA"
done

# The engineer badge can read objects; the captain badge can read Firestore;
# the intern badge gets nothing at all, which is the entire lesson.
gcloud storage buckets add-iam-policy-binding gs://$BUCKET \
  --member="serviceAccount:$(SA_EMAIL sa-badge-engineer)" \
  --role="roles/storage.objectViewer"

gcloud projects add-iam-policy-binding $PROJECT_ID \
  --member="serviceAccount:$(SA_EMAIL sa-badge-captain)" \
  --role="roles/datastore.viewer" --condition=None

gcloud projects add-iam-policy-binding $PROJECT_ID \
  --member="serviceAccount:$(SA_EMAIL sa-admin)" \
  --role="roles/iam.serviceAccountViewer" --condition=None

for SA in sa-admin sa-badge-engineer sa-badge-captain sa-badge-intern; do
  gcloud iam service-accounts add-iam-policy-binding $(SA_EMAIL $SA) \
    --member="serviceAccount:$(SA_EMAIL sa-runtime)" \
    --role="roles/iam.serviceAccountTokenCreator"
  gcloud iam service-accounts add-iam-policy-binding $(SA_EMAIL $SA) \
    --member="user:$DEV_EMAIL" \
    --role="roles/iam.serviceAccountTokenCreator"
done
```

### §6c Bucket smith and signed URLs (missions 04 and 05)

```bash
# Create and delete buckets, and nothing else. The narrowness is the lesson.
gcloud iam roles create crewBucketSmith --project=$PROJECT_ID \
  --title="Cloud Crew bucket smith" \
  --permissions=storage.buckets.create,storage.buckets.get,storage.buckets.delete,storage.buckets.list

gcloud iam service-accounts create sa-bucketsmith --display-name="Cloud Crew sa-bucketsmith"
gcloud projects add-iam-policy-binding $PROJECT_ID \
  --member="serviceAccount:$(SA_EMAIL sa-bucketsmith)" \
  --role="projects/$PROJECT_ID/roles/crewBucketSmith" --condition=None

for MEMBER in "serviceAccount:$(SA_EMAIL sa-runtime)" "user:$DEV_EMAIL"; do
  gcloud iam service-accounts add-iam-policy-binding $(SA_EMAIL sa-bucketsmith) \
    --member="$MEMBER" --role="roles/iam.serviceAccountTokenCreator"
done
```

The service account binding above is created *after* the account exists; if you script
this in one go, allow a few seconds, or the binding fails saying the account does not
exist. IAM is eventually consistent and will happily tell you something is missing when
it is merely new.

---

## §7 Cloud SQL (the DATABASE deck) -- the only monthly cost

```bash
export DB_PASS="$(openssl rand -base64 24)"
echo "save this: $DB_PASS"

gcloud services enable sqladmin.googleapis.com

gcloud sql instances create crew-db \
  --database-version=POSTGRES_17 \
  --edition=enterprise \
  --tier=db-f1-micro \
  --region=$REGION \
  --availability-type=zonal \
  --storage-type=HDD \
  --storage-size=10 \
  --no-backup

gcloud sql databases create crewdb --instance=crew-db
gcloud sql users create crew --instance=crew-db --password="$DB_PASS"

gcloud iam service-accounts create sa-database --display-name="Cloud Crew sa-database"
gcloud projects add-iam-policy-binding $PROJECT_ID \
  --member="serviceAccount:$(SA_EMAIL sa-database)" \
  --role="roles/cloudsql.client" --condition=None

# Without these the DATABASE deck cannot act as its own identity and every query
# fails on generateAccessToken rather than on anything to do with SQL.
for MEMBER in "serviceAccount:$(SA_EMAIL sa-runtime)" "user:$DEV_EMAIL"; do
  gcloud iam service-accounts add-iam-policy-binding $(SA_EMAIL sa-database) \
    --member="$MEMBER" --role="roles/iam.serviceAccountTokenCreator"
done
```

`db-f1-micro` is a shared-core tier with no SLA. That is the correct choice for a
game and the wrong choice for production.

**Turning the meter down.** Stopping suspends compute charges but you still pay for
storage and the reserved public IP:

```bash
gcloud sql instances patch crew-db --activation-policy=NEVER   # stop
gcloud sql instances patch crew-db --activation-policy=ALWAYS  # start
```

For a pause longer than a week, deleting is the only true zero. Recreating is this
section again, about ten minutes:

```bash
gcloud sql instances delete crew-db
```

---

## §8 Register with Firebase (needed for the realtime screens)

The Firestore web SDK needs the project registered with Firebase and a web app
created. This is a real requirement, not an optional nicety: without it the
leaderboard, the crew log mirror and the reactor gauge cannot listen.

**Human step first.** Adding Firebase to a project returns a flat
`403 The caller does not have permission` until the Google account has accepted the
Firebase terms of service at least once — being project Owner is not enough, and the
error message does not mention terms at all. Open
<https://console.firebase.google.com/>, choose **Add project**, pick the existing
`sus-central1`, and accept. Once is enough, ever.

You can finish there in the console (it creates the web app too), or come back and
run:

```bash
npx firebase-tools login
npx firebase-tools projects:addfirebase $PROJECT_ID
npx firebase-tools apps:create WEB cloud-crew --project $PROJECT_ID
npx firebase-tools apps:sdkconfig WEB --project $PROJECT_ID
```

Copy `apiKey`, `appId` and `authDomain` from the output into your `.env`.

These values are public by design -- they identify the project, they do not
authorise anything. The security boundary is `infra/firestore.rules`, deployed next.

---

## §9 Deploy the security rules

```bash
cd infra
npx firebase-tools deploy --only firestore:rules --project $PROJECT_ID
cd ..
```

Public read on three collections, no client writes anywhere, deny-all default.

---

## §10 Seed the fixed content

```bash
cp .env.example .env      # then fill in the values from §8
.venv/bin/python scripts/seed.py
```

Creates the cargo manifest object and the captain's log document that the V2 ADMIN
badges will read (or fail to read).

---

## §11 Budget alert at £5

```bash
gcloud services enable billingbudgets.googleapis.com
gcloud billing budgets create \
  --billing-account=XXXXXX-XXXXXX-XXXXXX \
  --display-name="cloud-crew" \
  --budget-amount=5.00GBP \
  --threshold-rule=percent=0.5 \
  --threshold-rule=percent=0.9 \
  --threshold-rule=percent=1.0
```

Honest caveat: this needs the Billing Account Administrator role **on the billing
account**, not just on the project, and the currency suffix must match your billing
account's currency. If it errors, set the budget in the console instead --
Billing → Budgets & alerts → Create budget. It takes a minute and works every time.

---

## §12 Run it locally, against the real project

```bash
python3.12 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt
.venv/bin/uvicorn backend.app.main:app --reload --port 8080
```

Open <http://localhost:8080>. The lobby's SHIP SYSTEMS panel probes every dependency
for real; anything red names the section of this file that fixes it. That board is
the setup checklist.

The Reactor will tell you plainly that there is no autoscaler on your laptop. That is
true, so the game says it instead of drawing a fake needle.

---

## §13 Deploy to Cloud Run

```bash
gcloud run deploy cloud-crew \
  --source . \
  --region=$REGION \
  --allow-unauthenticated \
  --service-account="$(SA_EMAIL sa-runtime)" \
  --concurrency=1 \
  --min-instances=0 \
  --max-instances=5 \
  --cpu=1 \
  --memory=512Mi \
  --timeout=30 \
  --no-cpu-boost \
  --set-env-vars="PROJECT_ID=$PROJECT_ID,REGION=$REGION,BUCKET=$BUCKET,FIREBASE_API_KEY=$FIREBASE_API_KEY,FIREBASE_APP_ID=$FIREBASE_APP_ID,FIREBASE_AUTH_DOMAIN=$FIREBASE_AUTH_DOMAIN"
```

The flags are the lesson, not just configuration:

| Flag | Why the game needs it |
|---|---|
| `--concurrency=1` | One request per container, so a burst genuinely forces scale-out. Without this the Reactor room would be a lie. |
| `--max-instances=5` | Caps both the demo and the bill. |
| `--min-instances=0` | Scales to zero, so an idle ship costs nothing and cold starts are real. |
| `--no-cpu-boost` | Startup CPU boost is on by default; disabling it keeps cold starts observable. |

The first `--source` deploy will offer to create an Artifact Registry repository and
enable Cloud Build. Say yes.

---

## §14 Prove the autoscaling is real

```bash
URL=$(gcloud run services describe cloud-crew --region=$REGION --format='value(status.url)')
scripts/smoke.sh $URL
```

Then check the same claim three independent ways. They should agree:

1. **In game** -- the Reactor gauge climbs toward 5 distinct instance ids, with cold
   start flags on the new ones, then falls back once you stop.
2. **Console** -- Cloud Run → cloud-crew → Metrics → Container instance count shows
   the same spike at the same moment.
3. **Logs** -- `gcloud run services logs read cloud-crew --region=$REGION` shows
   requests spread across those instance ids.

Three sources agreeing is the proof the needle is not decorative.

---

## Cost guardrails, in one place

- Cloud Run: `--min-instances=0`, `--max-instances=5`. Idle costs nothing.
- Cloud Storage: 1-day lifecycle delete, crates capped at ~1 KiB.
- Firestore: usage is far inside the free daily quota; reactor heartbeats are pruned.
- Cloud SQL: the only always-on cost, optional, stoppable, deletable.
- Budget alert at £5, and a free trial is never charged without an explicit upgrade.
- BigQuery: 1 TiB/month query free; the deck caps every query at 200 MiB server-side
  and its dry runs scan nothing.
- Pub/Sub: 10 GiB/month free; sessions use kilobytes, and subscriptions self-expire
  after a day.
- Cloud Logging: 50 GiB/month ingestion free; the deck writes seven small entries.
- **Secret Manager: the one that can accrue.** Six active versions free, then
  $0.06/version/month indefinitely. The VAULT deck destroys its secret on the way out,
  and §18 has the command to sweep any a crashed run left behind. Check it occasionally.
- Nothing else billable is enabled anywhere in this file.

---

## 15. OBSERVATORY deck — BigQuery

`scripts/provision.sh` enables the API, creates the `cc_analytics` dataset and grants
`sa-scanner` the two roles it needs. One thing it cannot do for you is fill the table:
the deck queries the `events` collection, which lives in Firestore.

Export it and load it:

```bash
gcloud firestore export gs://$BUCKET/exports/events \
  --collection-ids=events --project "$PROJECT_ID"

# The export path is printed by the command above; it ends in a timestamp.
bq --project_id="$PROJECT_ID" load \
  --source_format=DATASTORE_BACKUP \
  cc_analytics.events \
  "gs://$BUCKET/exports/events/<timestamp>/all_namespaces/kind_events/all_namespaces_kind_events.export_metadata"
```

That is a snapshot, not a live feed, and the deck says so rather than implying the data
is current. Re-run it whenever you want the table to catch up.

**Cost.** The free tier is 1 TiB of query per month and 10 GiB of storage. The deck's
queries are capped server-side at 200 MiB each regardless of what the player declares
(`HARD_CAP_BYTES` in `rooms/observatory.py`), and dry runs scan nothing at all.

## 16. COMMS RELAY deck — Pub/Sub

Provisioned by the script. One step in there is worth reading twice:

```bash
# Dead-lettering is performed by Pub/Sub's own service agent, not by sa-tubes.
service-${PROJECT_NUMBER}@gcp-sa-pubsub.iam.gserviceaccount.com
```

Without `roles/pubsub.publisher` and `roles/pubsub.subscriber` on that agent, Google
**accepts your dead-letter policy and then silently never applies it**. Nothing errors;
messages just get redelivered forever. It is the most common Pub/Sub misconfiguration
there is, which is why the deck exists.

Topics and subscriptions are named per session and deleted when you leave the deck.
They also carry a real 1-day `expirationPolicy`, so an abandoned run cleans itself up.

**Cost.** Free tier is 10 GiB of messages per month, with a minimum 1 KB assessed per
request. A session uses about fifty.

## 17. BRIDGE deck — Cloud Logging

Provisioned by the script: `sa-lookout` gets `logging.logWriter` to write the incident
and `logging.viewer` to search for it.

Two honest caveats the deck states in-game rather than hiding:

- **Log ingestion is eventually consistent.** An entry can take a few seconds to become
  searchable. If a correct filter returns nothing, wait and run it again.
- Running locally there are no `cloud_run_revision` logs, because there is no Cloud Run
  revision. The deck writes to a `global` resource so it works either way.

**Cost.** Free tier is 50 GiB of ingestion per month. The deck writes seven small
entries per attempt.

## 18. VAULT deck — Secret Manager

Provisioned by the script, with a custom `crewVaultKeeper` role that can create, add,
disable and destroy versions — and **deliberately cannot read them**. The keeper
managing a secret it is not allowed to open is the lesson; do not add
`secretmanager.secretAccessor` to it.

**Cost — this is the one to watch.** The free tier is **six active secret versions**.
Past that it is **$0.06 per active version per month, indefinitely**. The deck destroys
its secret when you leave it, and that cleanup is load-bearing rather than tidiness: a
run that dies mid-task can leave a version behind that bills forever.

To find and remove any strays:

```bash
gcloud secrets list --project "$PROJECT_ID" --filter="name~cc-code-" --format="value(name)"
gcloud secrets delete <name> --project "$PROJECT_ID" --quiet
```

## 19. REACTOR deck — reading its own configuration

Mission 07 reads the live Cloud Run revision through the Admin API, so `sa-reactor`
needs `roles/run.viewer` (the script grants it). It is read-only on purpose: the game
*is* this Cloud Run service, and rewriting its own configuration would redeploy the room
the player is standing in and disrupt everyone else playing.

Running locally there is no revision to read, and the deck says exactly that instead of
reporting a spec that describes somewhere else.
