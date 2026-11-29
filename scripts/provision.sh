#!/usr/bin/env bash
# Provision the V1 ship: APIs, bucket, Firestore, service accounts.
#
# This is setup.md sections 3 to 6, made repeatable. Every step is idempotent, so
# running it twice is safe and a half-finished run can just be re-run.
#
# Prerequisites: gcloud authenticated, project created, billing linked (setup.md §2).
set -euo pipefail

PROJECT_ID="${PROJECT_ID:?set PROJECT_ID}"
REGION="${REGION:-europe-west2}"
BUCKET="${BUCKET:-$PROJECT_ID-crew}"
DEV_EMAIL="${DEV_EMAIL:-$(gcloud config get-value account 2>/dev/null)}"

sa() { echo "$1@$PROJECT_ID.iam.gserviceaccount.com"; }
step() { printf '\n\033[36m==> %s\033[0m\n' "$1"; }

gcloud config set project "$PROJECT_ID" --quiet

step "Enabling APIs (this is the slow one)"
gcloud services enable \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  iam.googleapis.com \
  iamcredentials.googleapis.com \
  firestore.googleapis.com \
  storage.googleapis.com \
  firebase.googleapis.com \
  bigquery.googleapis.com \
  pubsub.googleapis.com \
  logging.googleapis.com \
  secretmanager.googleapis.com \
  --project "$PROJECT_ID"

step "Crates bucket gs://$BUCKET"
if ! gcloud storage buckets describe "gs://$BUCKET" --project "$PROJECT_ID" >/dev/null 2>&1; then
  gcloud storage buckets create "gs://$BUCKET" \
    --project "$PROJECT_ID" --location "$REGION" --uniform-bucket-level-access
fi
gcloud storage buckets update "gs://$BUCKET" --lifecycle-file=infra/lifecycle.json

step "Firestore (default) database, native mode"
if ! gcloud firestore databases describe --database='(default)' --project "$PROJECT_ID" >/dev/null 2>&1; then
  gcloud firestore databases create --location="$REGION" --type=firestore-native --project "$PROJECT_ID"
else
  echo "already exists"
fi

step "Service accounts"
for SA in sa-runtime sa-reactor sa-storage sa-crewlog; do
  if ! gcloud iam service-accounts describe "$(sa $SA)" --project "$PROJECT_ID" >/dev/null 2>&1; then
    gcloud iam service-accounts create "$SA" \
      --display-name="Cloud Crew $SA" --project "$PROJECT_ID"
  else
    echo "$SA already exists"
  fi
done

step "Firestore roles"
for SA in sa-runtime sa-reactor sa-crewlog; do
  gcloud projects add-iam-policy-binding "$PROJECT_ID" \
    --member="serviceAccount:$(sa $SA)" \
    --role="roles/datastore.user" \
    --condition=None --quiet >/dev/null
done

step "Bucket-scoped role for the storage room"
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" \
  --member="serviceAccount:$(sa sa-storage)" \
  --role="roles/storage.objectAdmin" --quiet >/dev/null

step "Impersonation grants (runtime + $DEV_EMAIL)"
for SA in sa-reactor sa-storage sa-crewlog; do
  for MEMBER in "serviceAccount:$(sa sa-runtime)" "user:$DEV_EMAIL"; do
    gcloud iam service-accounts add-iam-policy-binding "$(sa $SA)" \
      --member="$MEMBER" \
      --role="roles/iam.serviceAccountTokenCreator" \
      --project "$PROJECT_ID" --quiet >/dev/null
  done
done

step "Letting $DEV_EMAIL deploy Cloud Run as sa-runtime"
gcloud iam service-accounts add-iam-policy-binding "$(sa sa-runtime)" \
  --member="user:$DEV_EMAIL" \
  --role="roles/iam.serviceAccountUser" \
  --project "$PROJECT_ID" --quiet >/dev/null

step "ADMIN deck: badge service accounts"
for SA in sa-admin sa-badge-engineer sa-badge-captain sa-badge-intern; do
  if ! gcloud iam service-accounts describe "$(sa $SA)" --project "$PROJECT_ID" >/dev/null 2>&1; then
    gcloud iam service-accounts create "$SA" \
      --display-name="Cloud Crew $SA" --project "$PROJECT_ID"
  else
    echo "$SA already exists"
  fi
done

# The engineer can read objects, the captain can read Firestore, and the intern holds
# nothing at all -- the intern's empty hands are the lesson, so grant it nothing.
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" \
  --member="serviceAccount:$(sa sa-badge-engineer)" \
  --role="roles/storage.objectViewer" --quiet >/dev/null

gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:$(sa sa-badge-captain)" \
  --role="roles/datastore.viewer" --condition=None --quiet >/dev/null

gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:$(sa sa-admin)" \
  --role="roles/iam.serviceAccountViewer" --condition=None --quiet >/dev/null

step "ADMIN deck: impersonation grants"
for SA in sa-admin sa-badge-engineer sa-badge-captain sa-badge-intern; do
  for MEMBER in "serviceAccount:$(sa sa-runtime)" "user:$DEV_EMAIL"; do
    gcloud iam service-accounts add-iam-policy-binding "$(sa $SA)" \
      --member="$MEMBER" \
      --role="roles/iam.serviceAccountTokenCreator" \
      --project "$PROJECT_ID" --quiet >/dev/null
  done
done

# ---------------------------------------------------------------------------
# Phase 4 decks. Each gets its own identity holding only what that deck needs,
# same as every deck before it -- which is what keeps the ADMIN deck's refusals real.
# ---------------------------------------------------------------------------

step "Phase 4 service accounts"
for SA in sa-scanner sa-tubes sa-lookout sa-vaultkeeper; do
  if ! gcloud iam service-accounts describe "$(sa $SA)" --project "$PROJECT_ID" >/dev/null 2>&1; then
    gcloud iam service-accounts create "$SA" \
      --display-name="Cloud Crew $SA" --project "$PROJECT_ID"
  else
    echo "$SA already exists"
  fi
done

step "OBSERVATORY: BigQuery dataset"
if ! bq --project_id="$PROJECT_ID" show --dataset "$PROJECT_ID:cc_analytics" >/dev/null 2>&1; then
  bq --project_id="$PROJECT_ID" --location="$REGION" mk --dataset \
    --description="Cloud Crew analytics -- the events every run writes" \
    "$PROJECT_ID:cc_analytics"
else
  echo "dataset already exists"
fi

# The deck reads and never writes. jobUser lets it start a query; dataViewer scopes it
# to this one dataset and nothing else in the project.
gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:$(sa sa-scanner)" \
  --role="roles/bigquery.jobUser" --condition=None --quiet >/dev/null
bq --project_id="$PROJECT_ID" add-iam-policy-binding \
  --member="serviceAccount:$(sa sa-scanner)" \
  --role="roles/bigquery.dataViewer" "$PROJECT_ID:cc_analytics" >/dev/null 2>&1 \
  || echo "  note: grant roles/bigquery.dataViewer on cc_analytics by hand"

step "COMMS RELAY: Pub/Sub"
# A narrow custom role rather than roles/pubsub.editor: the deck creates and tears down
# its own session-scoped tubes and needs nothing beyond that.
if ! gcloud iam roles describe crewTubeWright --project="$PROJECT_ID" >/dev/null 2>&1; then
  gcloud iam roles create crewTubeWright --project="$PROJECT_ID" \
    --title="Cloud Crew tube wright" \
    --permissions=pubsub.topics.create,pubsub.topics.get,pubsub.topics.delete,pubsub.topics.list,pubsub.topics.publish,pubsub.topics.attachSubscription,pubsub.subscriptions.create,pubsub.subscriptions.get,pubsub.subscriptions.delete,pubsub.subscriptions.list,pubsub.subscriptions.consume,pubsub.subscriptions.update \
    --stage=GA >/dev/null
fi
gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:$(sa sa-tubes)" \
  --role="projects/$PROJECT_ID/roles/crewTubeWright" --condition=None --quiet >/dev/null

# The one everybody forgets. Dead-lettering is performed by Pub/Sub's own service agent,
# not by your identity -- without these two grants the policy is accepted and then
# silently never fires, which is the worst kind of broken.
PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"
PUBSUB_AGENT="service-${PROJECT_NUMBER}@gcp-sa-pubsub.iam.gserviceaccount.com"
for ROLE in roles/pubsub.publisher roles/pubsub.subscriber; do
  gcloud projects add-iam-policy-binding "$PROJECT_ID" \
    --member="serviceAccount:$PUBSUB_AGENT" \
    --role="$ROLE" --condition=None --quiet >/dev/null
done

step "BRIDGE: Cloud Logging"
for ROLE in roles/logging.logWriter roles/logging.viewer; do
  gcloud projects add-iam-policy-binding "$PROJECT_ID" \
    --member="serviceAccount:$(sa sa-lookout)" \
    --role="$ROLE" --condition=None --quiet >/dev/null
done

step "VAULT: Secret Manager"
# The keeper manages secrets and deliberately cannot read them. That split is the lesson
# the deck teaches, so do not be tempted to add secretmanager.secretAccessor here.
if ! gcloud iam roles describe crewVaultKeeper --project="$PROJECT_ID" >/dev/null 2>&1; then
  gcloud iam roles create crewVaultKeeper --project="$PROJECT_ID" \
    --title="Cloud Crew vault keeper" \
    --permissions=secretmanager.secrets.create,secretmanager.secrets.get,secretmanager.secrets.delete,secretmanager.secrets.list,secretmanager.secrets.update,secretmanager.secrets.getIamPolicy,secretmanager.secrets.setIamPolicy,secretmanager.versions.add,secretmanager.versions.get,secretmanager.versions.list,secretmanager.versions.enable,secretmanager.versions.disable,secretmanager.versions.destroy \
    --stage=GA >/dev/null
fi
gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:$(sa sa-vaultkeeper)" \
  --role="projects/$PROJECT_ID/roles/crewVaultKeeper" --condition=None --quiet >/dev/null

step "REACTOR: permission to read its own Cloud Run config"
gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:$(sa sa-reactor)" \
  --role="roles/run.viewer" --condition=None --quiet >/dev/null

step "Phase 4 impersonation grants"
for SA in sa-scanner sa-tubes sa-lookout sa-vaultkeeper; do
  for MEMBER in "serviceAccount:$(sa sa-runtime)" "user:$DEV_EMAIL"; do
    gcloud iam service-accounts add-iam-policy-binding "$(sa $SA)" \
      --member="$MEMBER" \
      --role="roles/iam.serviceAccountTokenCreator" \
      --project "$PROJECT_ID" --quiet >/dev/null
  done
done

printf '\n\033[32mShip provisioned.\033[0m Next: setup.md §8 (Firebase web app), §9 (rules), §13 (deploy).\n'
printf 'OBSERVATORY also needs the events table loaded -- setup.md \u00a715.\n'
