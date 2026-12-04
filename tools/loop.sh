#!/usr/bin/env bash
# One pass of the improvement loop's bookkeeping (docs/IMPROVEMENT-LOOP.md), no phone needed:
#   verify -> regenerate UNVERIFIED.md -> doc consistency -> handoff freshness -> trailers -> what to do next.
# Prints failures and one summary line; exits non-zero if verify, docs or handoff failed.
# LOOP_SKIP_VERIFY=1 skips `pnpm verify` (use when you just ran it). LOOP_TRAILER_SINCE=<ref> (default HEAD~10).
main() {
  cd "$(dirname "$0")/.." || exit 1
  source tools/env.sh >/dev/null 2>&1
  local summary=() failed=0

  echo "== $(git rev-parse --abbrev-ref HEAD) @ $(git rev-parse --short HEAD), $(git status --porcelain | wc -l | tr -d ' ') dirty path(s), $(git rev-list --count '@{u}..HEAD' 2>/dev/null || echo '?') unpushed"

  if [ "${LOOP_SKIP_VERIFY:-}" = 1 ]; then
    summary+=("verify skipped")
  elif bash tools/verify.sh; then
    summary+=("verify ok")
  else
    summary+=("verify FAIL"); failed=1
  fi

  node tools/unverified.mjs
  if git diff --quiet -- docs/UNVERIFIED.md; then summary+=("ledger current")
  else summary+=("ledger regenerated (commit docs/UNVERIFIED.md)"); fi

  if node tools/check-docs.mjs; then summary+=("docs ok"); else summary+=("docs FAIL"); failed=1; fi
  if node tools/check-handoff.mjs; then summary+=("handoff ok"); else summary+=("handoff FAIL"); failed=1; fi

  echo "== trailers since ${LOOP_TRAILER_SINCE:-HEAD~10}"
  node tools/trailer-report.mjs "${LOOP_TRAILER_SINCE:-HEAD~10}"
  node tools/check-commits.mjs "${LOOP_TRAILER_SINCE:-HEAD~10}"

  echo "== quality metrics (tools/loop/metrics.mjs; worst one is the next self-improvement task)"
  node tools/loop/metrics.mjs 5 || true

  # Definition of done for every decision id cited in the recent commits: an unwired feature shows here, not at the owner.
  echo "== done-check (decision ids in ${LOOP_TRAILER_SINCE:-HEAD~10}..HEAD)"
  local ids id notdone=0
  ids="$(git log --format=%s "${LOOP_TRAILER_SINCE:-HEAD~10}..HEAD" | grep -oE '\bD[0-9]{2,3}\b' | sort -u)"
  for id in $ids; do
    node tools/done-check.mjs "$id" | grep -E '^FAIL|: FAIL' && notdone=$((notdone + 1))
  done
  [ "$notdone" -eq 0 ] && summary+=("done-check ok ($(echo $ids | wc -w | tr -d ' ') ids)") || summary+=("done-check: $notdone not done")
  local act; act="$(node tools/agent/agents.mjs active)"
  [ -n "$act" ] && { echo "== open agents (tools/agent/agents.mjs)"; echo "$act"; }
  node tools/agent/agents.mjs suggest feature
  node tools/device/failure-sig.mjs --top 3
  node tools/loop/perf-hygiene.mjs || true

  echo "== next"
  node tools/loop/next-iteration.mjs || true
  node tools/next-gap.mjs
  echo "next DECISIONS id: $(node tools/decision-id.mjs next) (claim it with: node tools/decision-id.mjs reserve \"<title>\")"
  local res; res="$(node tools/decision-id.mjs list)"
  [ -n "$res" ] && echo "open id reservations:" && echo "$res"

  local open_items; open_items=$(grep -c '^- \[ \]' docs/UNVERIFIED.md)
  if [ "$open_items" -gt "${LOOP_LEDGER_CAP:-40}" ]; then
    echo "ledger over cap ($open_items > ${LOOP_LEDGER_CAP:-40}): with a phone free, pick PRODUCT-GAPS #1 (device burn-down) before new features"
  fi
  echo "== newest unverified device checks ($open_items open)"
  grep '^- \[ \]' docs/UNVERIFIED.md | tail -n 5 | sed -E 's/^- \[ \] //; s/ \([^()]*(\([^()]*\))?[^()]*\)$//; s/^/  /'

  if [ -f .cache/device-runs.tsv ]; then
    echo "== last device runs"; tail -n 3 .cache/device-runs.tsv
  else
    echo "== no .cache/device-runs.tsv yet (LEARNINGS-TASKS 4): no device result counts as evidence"
  fi

  (IFS=,; echo "loop: ${summary[*]}" | sed 's/,/, /g')
  return $failed
}
main "$@"; exit $?
