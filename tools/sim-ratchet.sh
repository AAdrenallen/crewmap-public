#!/usr/bin/env bash
# `pnpm verify` step (D136): the simulator ratchet. Fails when any modelled metric (data, duplicates, delivery,
# staleness, sockets, keep-alives, radio wake-ups) is worse than tools/replay/baseline.json beyond its noise tolerance.
# Skipped when its inputs are byte-identical to the last passing run (stamp in .cache/); RATCHET_FORCE=1 always runs.
# A better run may replace the baseline: `pnpm sim:ratchet -- --update` (refused while anything is worse).
main() {
  cd "$(dirname "$0")/.." || return 1
  mkdir -p .cache
  local files hash stamp=.cache/sim-ratchet.pass
  files="$(git ls-files -co --exclude-standard -- packages/p2p/src packages/shared/src relay/src tools/replay/src tools/replay/baseline.json tools/replay/package.json pnpm-lock.yaml | sort)"
  # shellcheck disable=SC2086
  hash="$(printf '%s\n' "$files" | while IFS= read -r f; do [ -f "$f" ] && { printf '%s\n' "$f"; cat -- "$f"; }; done | sha1sum | cut -c1-40)"
  if [ "${RATCHET_FORCE:-}" != 1 ] && [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$hash" ]; then
    echo "sim:ratchet: inputs unchanged since the last pass (skipped; RATCHET_FORCE=1 runs it)"
    return 0
  fi
  RATCHET_JOBS="${RATCHET_JOBS:-4}" pnpm -s sim:ratchet || return 1
  echo "$hash" >"$stamp"
}
main "$@"; exit $?
