#!/usr/bin/env bash
# Land a worktree agent's branch on the current branch (main checkout), commit by commit (linear history, messages and
# trailers kept). Conflicts in append-mostly shared files are resolved by a union merge; anything else aborts.
#   bash tools/agent/land.sh <branch|sha>
# Union allowlist (LAND_UNION overrides, an ERE on the path): */i18n/*.ts, docs/PROGRESS.md, docs/DECISIONS.md, docs/PRODUCT-GAPS.md, src/**/index.ts barrels (verify catches a bad union).
# docs/UNVERIFIED.md is generated: on a conflict it is regenerated from the merged PROGRESS.md.
# After a union, i18n files are refused if a key now appears twice (two agents gave one key different values).
# Never lands into a dirty listed file: git's own "local changes would be overwritten" refusal stops the pick.
# Exit: 0 landed, 1 aborted (tree restored to the pre-land HEAD), 2 usage.
main() {
  local branch="${1:-}"
  [ -n "$branch" ] || { echo "usage: land.sh <branch|sha>" >&2; return 2; }
  git rev-parse --verify -q "$branch^{commit}" >/dev/null || { echo "land: no such branch or commit: $branch" >&2; return 2; }
  local union='(^|/)i18n/[a-z][a-z]\.ts$|^docs/PROGRESS\.md$|^docs/DECISIONS\.md$|^docs/PRODUCT-GAPS\.md$|(^|/)src/([a-z]+/)?index\.ts$'
  [ -n "${LAND_UNION:-}" ] && union="$LAND_UNION"
  local here; here="$(cd "$(dirname "$0")" && pwd)"
  local start; start="$(git rev-parse HEAD)"
  local errf bf of tf
  errf="$(git rev-parse --git-path land.err)"; bf="$(git rev-parse --git-path land.base)"; of="$(git rev-parse --git-path land.ours)"; tf="$(git rev-parse --git-path land.theirs)"
  trap 'rm -f "$errf" "$bf" "$of" "$tf"' RETURN
  local commits; commits="$(git rev-list --reverse --no-merges "HEAD..$branch")"
  [ -n "$commits" ] || { echo "land: nothing to land ($branch is already in HEAD)"; return 0; }
  local n=0 c f files bad
  for c in $commits; do
    if git cherry-pick --allow-empty --keep-redundant-commits "$c" >/dev/null 2>"$errf"; then
      n=$((n + 1)); continue
    fi
    files="$(git diff --name-only --diff-filter=U)"
    if [ -z "$files" ]; then
      echo "land: FAIL cherry-pick $(git log -1 --format='%h %s' "$c") refused:" >&2
      sed 's/^/  /' "$errf" >&2
      git cherry-pick --abort >/dev/null 2>&1; git reset -q --keep "$start" 2>/dev/null
      return 1
    fi
    bad=""
    for f in $files; do
      if [ "$f" = docs/UNVERIFIED.md ]; then continue; fi
      if ! printf '%s\n' "$f" | grep -Eq "$union"; then bad="$bad $f"; fi
    done
    if [ -n "$bad" ]; then
      echo "land: FAIL $(git log -1 --format='%h %s' "$c"): real conflict in$bad (resolve by hand or re-run that agent on HEAD)" >&2
      git cherry-pick --abort >/dev/null 2>&1; git reset -q --keep "$start" 2>/dev/null
      return 1
    fi
    for f in $files; do
      [ "$f" = docs/UNVERIFIED.md ] && continue
      git show ":1:$f" >"$bf" 2>/dev/null || : >"$bf"
      if ! git show ":2:$f" >"$of" 2>/dev/null || ! git show ":3:$f" >"$tf" 2>/dev/null; then
        echo "land: FAIL $(git log -1 --format='%h %s' "$c"): delete/modify conflict in $f (resolve by hand)" >&2
        git cherry-pick --abort >/dev/null 2>&1; git reset -q --keep "$start" 2>/dev/null
        return 1
      fi
      git merge-file --union -p "$of" "$bf" "$tf" >"$f"
      git add -- "$f"
      echo "land: union-merged $f ($(git log -1 --format=%h "$c"))"
    done
    if printf '%s\n' "$files" | grep -qx docs/UNVERIFIED.md; then
      node tools/unverified.mjs >/dev/null && git add docs/UNVERIFIED.md && echo "land: regenerated docs/UNVERIFIED.md"
    fi
    if ! node "$here/i18n-dupes.mjs" $files; then
      echo "land: FAIL union left duplicate i18n keys (two agents set one key differently); aborted" >&2
      git cherry-pick --abort >/dev/null 2>&1; git reset -q --keep "$start" 2>/dev/null
      return 1
    fi
    GIT_EDITOR=true git cherry-pick --continue >/dev/null || { git cherry-pick --abort >/dev/null 2>&1; git reset -q --keep "$start"; return 1; }
    n=$((n + 1))
  done
  echo "land: $n commit(s) from $branch on $(git rev-parse --abbrev-ref HEAD) @ $(git rev-parse --short HEAD); next: pnpm verify, node tools/check-docs.mjs"
}
main "$@"; exit $?
