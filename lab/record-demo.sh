#!/usr/bin/env bash
# Record-friendly demo runner.
#
# Runs the full Experiment Isolation loop with a pause between each step so you
# can narrate while screen-recording. It does NOT start the lab; run
# `bash lab/run.sh` first and leave it running.
#
# Usage:
#   bash lab/record-demo.sh
#
# To restore the 100% collision baseline after recording:
#   bash lab/run.sh reset

set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

LAB_DIR="$ROOT/lab"
ENV_FILE="$LAB_DIR/.env"
OUT="$LAB_DIR/dashboard"
PYTHON="${PYTHON:-python3}"

if [ ! -f "$ENV_FILE" ]; then
  echo "Missing lab/.env. Start the lab first: bash lab/run.sh" >&2
  exit 1
fi

# Load the lab's generated credentials.
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

if [ -z "${LAB_DEV_ENV_KEY:-}" ]; then
  echo "LAB_DEV_ENV_KEY is missing from lab/.env. Re-run: bash lab/run.sh" >&2
  exit 1
fi

export PYTHONPATH="$ROOT/skills/experiment-isolation/scripts${PYTHONPATH:+:$PYTHONPATH}"

step() {
  printf '\n\n============================================================\n'
  printf '%s\n' "$1"
  printf '============================================================\n'
  printf 'Press Enter to run this step...'
  read -r _
}

pause() {
  printf '\nPress Enter to continue...'
  read -r _
}

fail() {
  printf '\nERROR: %s\n' "$1" >&2
  exit 1
}

printf 'Experiment Isolation — recording run\n'
printf 'Dashboard:  http://localhost:8022\n'
printf 'Storefront: http://localhost:8020\n'
printf 'Flagsmith:  http://localhost:8010\n'
printf '\nIf the dashboard is not showing the 100%% collision baseline, run:\n'
printf '  bash lab/run.sh reset\n'
printf '\nPress Enter to begin...'
read -r _

step "STEP 1 — AUDIT: find experiments that share users (expect exit 10)"
"$PYTHON" -m engine.cli audit \
  --env "$LAB_DEV_ENV_KEY" \
  --samples 500 \
  --threshold 0.05 \
  --out "$OUT/audit.json"
status=$?
if [ "$status" -ne 0 ] && [ "$status" -ne 10 ]; then
  fail "audit exited $status (expected 0 or 10)."
fi
printf '\nAudit exit code: %s\n' "$status"
printf '10 is the expected stop signal: a collision was found.\n'
pause

step "STEP 2 — PLAN: split the shared audience into disjoint bucket ranges"
"$PYTHON" -m engine.cli plan \
  --audit "$OUT/audit.json" \
  --out "$OUT/plan.json" \
  || fail "plan failed. Check lab/dashboard/audit.json."
pause

TOKEN="$("$PYTHON" - "$OUT/plan.json" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as handle:
    print(json.load(handle)["approval_token"])
PY
)" || fail "could not read approval_token from plan.json."

step "STEP 3 — REFUSAL: apply with a wrong approval token (expect exit 10, zero changes)"
"$PYTHON" -m engine.cli apply \
  --plan "$OUT/plan.json" \
  --approve "wrong-token" \
  --out "$OUT/apply.json"
status=$?
if [ "$status" -ne 10 ]; then
  fail "wrong-token apply exited $status; expected refusal exit 10."
fi
printf '\nApply exit code: %s\n' "$status"
printf '10 = refused. Nothing was changed.\n'
pause

step "STEP 4 — APPLY: same plan, correct approval token"
"$PYTHON" -m engine.cli apply \
  --plan "$OUT/plan.json" \
  --approve "$TOKEN" \
  --out "$OUT/apply.json" \
  || fail "apply failed. The lab may be in a partial state; inspect plan.json/apply.json."
pause

step "STEP 5 — VERIFY: re-sample and prove overlap is 0%"
"$PYTHON" -m engine.cli verify \
  --plan "$OUT/plan.json" \
  --samples 500 \
  --workers 2 \
  --out "$OUT/verify.json" \
  || fail "verify failed. Inspect lab/dashboard/verify.json."
pause

step "STEP 6 — RECEIPT: compact before/after evidence"
"$PYTHON" -m engine.cli receipt \
  --audit "$OUT/audit.json" \
  --plan "$OUT/plan.json" \
  --apply "$OUT/apply.json" \
  --verify "$OUT/verify.json" \
  --out "$OUT/receipt.json" \
  || fail "receipt failed."

printf '\nReceipt token count:\n'
"$PYTHON" "$ROOT/skills/experiment-isolation/scripts/token_count.py" "$OUT/receipt.json"

printf '\n\nDone.\n'
printf 'Switch to http://localhost:8022 and click Refresh to show the after state (0%% overlap).\n'
printf 'To restore the 100%% collision baseline for another take: bash lab/run.sh reset\n'
