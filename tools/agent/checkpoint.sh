#!/usr/bin/env bash
# Commits whatever each agent worktree holds as a "wip" commit on its own branch, then prints where every branch stands.
# Run it after a usage limit, a crash or before closing a session: nothing stays only in a working tree.
#   bash tools/agent/checkpoint.sh          checkpoint and list
#   bash tools/agent/checkpoint.sh --list   list only
# Only run it while no agent is writing in those worktrees.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
source "$ROOT/tools/env.sh" >/dev/null 2>&1
for w in "$ROOT"/.claude/worktrees/*/; do
  [ -e "$w/.git" ] || continue
  if [ "${1:-}" != "--list" ] && [ -n "$(git -C "$w" status --porcelain)" ]; then
    git -C "$w" add -A && git -C "$w" commit -q -m "wip: checkpoint (not finished)

Unverified: nothing in this commit has been checked" >/dev/null 2>&1 || echo "checkpoint: commit FAILED in $w (run git commit there to see why)"
  fi
  n="$(git -C "$ROOT" rev-list --count "main..$(git -C "$w" rev-parse HEAD)" 2>/dev/null || echo '?')"
  echo "$(basename "$w") ahead=$n dirty=$(git -C "$w" status --porcelain | wc -l | tr -d ' ') $(git -C "$w" log --oneline -1 | cut -c1-70)"
done
