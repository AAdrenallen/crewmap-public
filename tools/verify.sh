#!/usr/bin/env bash
# Runs lint, typecheck, test, stubs and privacy checks; logs to .cache/verify-<step>.log; one summary line.
# Steps are independent read-only checks, so they run concurrently; output and summary keep the fixed step order.
cd "$(dirname "$0")/.." || exit 1
mkdir -p .cache
names=(lint typecheck test stubs privacy)
cmds=("pnpm lint" "pnpm typecheck" "pnpm test" "pnpm check:stubs" "node tools/privacy/check.mjs")
pids=()
for i in "${!names[@]}"; do
  ${cmds[$i]} >".cache/verify-${names[$i]}.log" 2>&1 &
  pids+=($!)
done
summary=()
failed=0
for i in "${!names[@]}"; do
  name="${names[$i]}"
  log=".cache/verify-$name.log"
  if wait "${pids[$i]}"; then
    summary+=("$name ok")
  else
    summary+=("$name FAIL")
    failed=1
    echo "--- $name failed (last 30 lines of $log) ---"
    tail -n 30 "$log"
  fi
done
(IFS=,; echo "verify: ${summary[*]}" | sed 's/,/, /g')
exit $failed
