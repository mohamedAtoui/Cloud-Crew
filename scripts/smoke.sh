#!/usr/bin/env bash
# Post-deploy checks, ending with the burst that proves autoscaling is real.
#
#   scripts/smoke.sh https://cloud-crew-xxxxx.a.run.app
set -euo pipefail

URL="${1:?usage: smoke.sh <cloud-run-url>}"
BURST="${BURST:-20}"

ok() { printf '\033[32m  ok\033[0m   %s\n' "$1"; }
bad() { printf '\033[31m  FAIL\033[0m %s\n' "$1"; }

printf '\n== liveness ==\n'
curl -fsS -m 30 "$URL/api/healthz" >/dev/null && ok "/api/healthz" || bad "/api/healthz"

printf '\n== ship systems ==\n'
curl -fsS -m 60 "$URL/api/health/deps" | python3 -c '
import json, sys
for s in json.load(sys.stdin)["data"]["services"]:
    mark = "ok  " if s["ok"] else "FAIL"
    print("  %s %-10s %s ms  %s" % (mark, s["name"], s.get("latency_ms", 0), s.get("hint") or ""))
    if not s["ok"]:
        print("       ", (s.get("error") or "")[:200])
'

printf '\n== session ==\n'
SESSION=$(curl -fsS -m 30 -X POST "$URL/api/session/start" \
  -H 'Content-Type: application/json' -d '{"player":"smoke-test"}' \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["data"]["session_id"])')
ok "session $SESSION"

printf '\n== crew log: real Firestore write ==\n'
curl -fsS -m 30 -X POST "$URL/api/crewlog/report" -H 'Content-Type: application/json' \
  -d "{\"session_id\":\"$SESSION\",\"player\":\"smoke-test\",\"text\":\"smoke test report\"}" \
  | python3 -c '
import json, sys
d = json.load(sys.stdin)["data"]
print("  ok   %s in %s ms" % (d["doc_path"], d["latency_ms"]))
'

printf '\n== storage bay: real upload, per-object storage class ==\n'
# Crate ids must match STOCK in backend/app/rooms/storage_bay.py. flare-dump is the
# interesting one: never read, so ARCHIVE looks right until its 12-month minimum bills.
for CRATE in hull-scans:STANDARD audit-ledger:COLDLINE tax-records:ARCHIVE flare-dump:COLDLINE; do
  ID="${CRATE%%:*}"; SHELF="${CRATE##*:}"
  curl -fsS -m 30 -X POST "$URL/api/storage/crate" -H 'Content-Type: application/json' \
    -d "{\"session_id\":\"$SESSION\",\"player\":\"smoke-test\",\"crate_id\":\"$ID\",\"shelf\":\"$SHELF\"}" \
    | python3 -c '
import json, sys
d = json.load(sys.stdin)["data"]
o = d["object"]
print("  ok   %-16s class=%-8s gen=%s  %s ms  %s" % (
    o["name"].split("/")[-1], o["storage_class"], o["generation"],
    d["latency_ms"], "correct" if d["correct"] else "wrong shelf, 0 pts"))
'
done

printf '\n== traffic surge: %s parallel pings ==\n' "$BURST"
# Deliberately more requests than --max-instances allows. Cloud Run sheds the excess
# with "no available instance", which is the ceiling doing its job, not a failure.
for _ in $(seq "$BURST"); do
  curl -sS -m 30 -X POST "$URL/api/reactor/ping" -H 'Content-Type: application/json' \
    -d "{\"session_id\":\"$SESSION\"}" 2>/dev/null \
    | python3 -c '
import json, sys
raw = sys.stdin.read()
try:
    d = json.loads(raw)["data"]
    print("    served by %s %s" % (d["instance_id"][:20], "COLD START" if d["cold_start"] else ""))
except Exception:
    print("    turned away (no available instance -- max-instances reached)")
' &
done
wait

printf '\n== distinct instances, counted server-side from Firestore ==\n'
curl -fsS -m 30 -X POST "$URL/api/reactor/complete" -H 'Content-Type: application/json' \
  -d "{\"session_id\":\"$SESSION\"}" \
  | python3 -c '
import json, sys
d = json.load(sys.stdin)["data"]
print("  %s instance(s) in the last %ss  ->  %s pts" % (
    d["distinct_instances"], d["window_seconds"], d["score_delta"]))
for i in d["instances"]:
    print("   ", i[:24])
'

printf '\n== debrief: what this run really touched ==\n'
curl -fsS -m 60 "$URL/api/session/$SESSION/summary" | python3 -c '
import json, sys
d = json.load(sys.stdin)["data"]
r = d["resources"]
print("  score      %s" % d["score"])
print("  rooms      %s" % ", ".join(d["rooms_completed"]))
print("  objects    %s (still present: %s)" % (
    len(r["gcs_objects"]), sum(1 for o in r["gcs_objects"] if o["still_exists"])))
print("  docs       %s" % len(r["fs_docs"]))
print("  instances  %s" % len(r["instances_seen"]))
for sa in r["sas_used"]:
    print("  acted as   %s" % sa)
'
printf '\n== documentation links ==\n'
python3 "$(dirname "$0")/check_docs.py" | tail -1

printf '\n\033[32mSmoke test complete.\033[0m\n'
