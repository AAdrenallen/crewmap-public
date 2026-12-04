#!/usr/bin/env bash
# Deletes stale scratch files (older than 3 days) from the top level of .cache/. Never touches directories,
# *.apk or *.db*. `--dry-run` only lists.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
[ -d .cache ] || exit 0
DRY=0; [ "${1:-}" = --dry-run ] && DRY=1
find .cache -maxdepth 1 -type f -mtime +3 \
  \( -name '*.png' -o -name 'edit-*.cjs' -o -name 'ed*.mjs' -o -name 'fix-*.cjs' -o -name 'maestro[0-9]*.log' \
     -o -name 'm-*.log' -o -name 'err-*.txt' -o -name 'r*.txt' \) \
  ! -name '*.apk' ! -name '*.db*' -print |
while IFS= read -r f; do
  if [ $DRY -eq 1 ]; then echo "would delete $f"; else rm -f -- "$f" && echo "deleted $f"; fi
done
