#!/usr/bin/env bash
# Runs lint, typecheck, test, stubs, privacy and the simulator ratchet (D136); logs to .cache/verify-<step>.log; one summary line.
# The first five are independent read-only checks, so they run concurrently. The ratchet runs after them: it is CPU
# bound, and next to vitest it made timing-sensitive tests time out. Output and summary keep the fixed step order.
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
report() {
  local name="$1" ok="$2" log=".cache/verify-$1.log"
  if [ "$ok" = 0 ]; then
    summary+=("$name ok")
  else
    summary+=("$name FAIL")
    failed=1
    echo "--- $name failed (last 30 lines of $log) ---"
    tail -n 30 "$log"
  fi
}
for i in "${!names[@]}"; do
  wait "${pids[$i]}"
  report "${names[$i]}" $?
done
bash tools/sim-ratchet.sh >.cache/verify-ratchet.log 2>&1
report ratchet $?
(IFS=,; echo "verify: ${summary[*]}" | sed 's/,/, /g')
exit $failed
