#!/usr/bin/env bash
# Runs lint, typecheck, test, stubs and privacy checks; logs to .cache/verify-<step>.log; one summary line.
cd "$(dirname "$0")/.." || exit 1
mkdir -p .cache
summary=()
failed=0
run_step() {
  local name="$1"; shift
  local log=".cache/verify-$name.log"
  if "$@" >"$log" 2>&1; then
    summary+=("$name ok")
  else
    summary+=("$name FAIL")
    failed=1
    echo "--- $name failed (last 30 lines of $log) ---"
    tail -n 30 "$log"
  fi
}
run_step lint pnpm lint
run_step typecheck pnpm typecheck
run_step test pnpm test
run_step stubs pnpm check:stubs
run_step privacy node tools/privacy/check.mjs
(IFS=,; echo "verify: ${summary[*]}" | sed 's/,/, /g')
exit $failed
