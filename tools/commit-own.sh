#!/usr/bin/env bash
# Commit only the listed paths, so another agent's staged files in the same checkout are never swept in.
#   bash tools/commit-own.sh -m "<msg>" -- <paths...>
# Refuses if a listed path already has staged changes (someone else may have staged it; this script stages nothing
# itself and lets `git commit --only` take the paths' working-tree state). Runs check-docs as a warning first.
# Also warns (COMMIT_OWN_HOT_LINES, default 120) when a shared hot file (i18n/*.ts, store.ts, PROGRESS.md) has a big diff,
# and refuses (tools/agent/agents.mjs guard) hot files while other registered shared-checkout agents are open.
main() {
  local msg="" paths=()
  while [ $# -gt 0 ]; do
    case "$1" in
      -m) msg="$2"; shift 2 ;;
      --) shift; paths=("$@"); break ;;
      *) echo "usage: commit-own.sh -m <msg> -- <paths...>" >&2; return 2 ;;
    esac
  done
  if [ -z "$msg" ] || [ ${#paths[@]} -eq 0 ]; then echo "usage: commit-own.sh -m <msg> -- <paths...>" >&2; return 2; fi
  # Every commit says what was checked (loop metric "trailers"): a Verified: or Unverified: line is required.
  if ! printf '%s\n' "$msg" | grep -qE '^(Verified|Unverified):'; then
    echo "commit-own: refusing, add a 'Verified: <what ran>' or 'Unverified: <what still needs a device>' line" >&2
    return 2
  fi
  # Registered agents (tools/agent/agents.mjs): refuse paths another open agent declared, and shared hot files while
  # other shared-checkout agents are open (CREWMAP_AGENT=<id> names the committer; unset = the lead). Not in worktrees.
  node "$(dirname "$0")/agent/agents.mjs" guard -- "${paths[@]}" || return 1
  local staged; staged="$(git diff --cached --name-only -- "${paths[@]}")"
  if [ -n "$staged" ]; then
    echo "commit-own: refusing, these listed paths are already staged (by another agent?):" >&2
    echo "$staged" | sed 's/^/  /' >&2
    return 1
  fi
  node tools/check-docs.mjs >/dev/null 2>&1 || echo "commit-own: warning: check-docs reports problems (node tools/check-docs.mjs)" >&2
  # Shared hot files collect other agents' hunks in the same working tree; a big diff there is probably not all yours.
  local hot="${COMMIT_OWN_HOT_LINES:-120}" p lines
  for p in "${paths[@]}"; do
    case "$p" in
      */i18n/*.ts|*/store.ts|*/companions.ts|*/engine.ts|*/PROGRESS.md|PROGRESS.md|docs/DECISIONS.md|docs/UNVERIFIED.md|docs/PRODUCT-GAPS.md) ;;
      *) continue ;;
    esac
    lines="$(git diff --numstat HEAD -- "$p" 2>/dev/null | awk '{s+=$1+$2} END {print s+0}')"
    if [ "${lines:-0}" -gt "$hot" ]; then
      echo "commit-own: warning: shared file $p has $lines changed lines (> $hot); check the hunks are all yours (git diff -- $p):" >&2
      git diff --stat HEAD -- "$p" >&2
    fi
  done
  # New files must be known to git for --only; intent-to-add records no content, so nothing else gets staged.
  git add -N -- "${paths[@]}" 2>/dev/null
  git commit --only -m "$msg" -- "${paths[@]}"
}
main "$@"; exit $?
