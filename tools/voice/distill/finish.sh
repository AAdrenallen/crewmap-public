#!/usr/bin/env bash
# Everything after the teaching run: dev scores, quantised packs, final test, release gate, recordings. Waits for run.sh to
# end first. Finished steps are skipped, so it can be started again.   bash tools/voice/distill/finish.sh   (log: runs/finish.log)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; source "$HERE/../../env.sh"
V="${CREWMAP_VOICE_HOME:-$TROOT/.tools/voice}"; source "$V/env.sh"
if [ "${1:-}" != fg ]; then nohup bash "$0" fg >> "$V/runs/finish.log" 2>&1 < /dev/null & disown; echo "started; log: $V/runs/finish.log"; exit 0; fi
while kill -0 "$(cat "$V/runs/lock/pid" 2>/dev/null || echo 0)" 2>/dev/null && [ -d "$V/runs/lock" ]; do sleep 30; done
S="$V/runs/student1"; [ -f "$S/DONE" ] || { echo "$(date) training has not finished (no $S/DONE)"; exit 1; }
cd "$HERE"; R="$W/runs"; TODAY="$TROOT/.cache/voice-hybrid"; TODAY="$(cygpath -m "$TODAY")"; LAST="$(basename "$(ls -d "$S"/step* | tail -1)")"
q() { grep -v --line-buffered "MIOpen\|Warn\|warn\|attn_output\|return Var\|Loading weights\|^ *$" || true; }
echo "== $(date) dev scores"; "$PY" dev.py "$R/student1/step012000" "$R/student1/$LAST" 2>&1 | q
for mb in 70 100; do
  [ -f "$V/runs/q$mb/DONE" ] && continue
  echo "== $(date) $mb MB pack"; "$PY" quantize.py "$R/student1/$LAST" "$R/q$mb" --sens "$R/sens.json" --mb $mb --learn "$([ $mb = 70 ] && echo 1200 || echo 0)" 2>&1 | q; touch "$V/runs/q$mb/DONE"
done
echo "== $(date) final test"; L="$W/data/lines/test.jsonl,plain.jsonl"
"$PY" evaluate.py --lines "$L" --out "$R/final" today="$TODAY:raw" app="$TODAY:app" student="$R/student1/$LAST:raw" new="$R/q70:raw" new100="$R/q100:raw" 2>&1 | q
echo "== $(date) gate"; for p in 70:new 100:new100; do
  "$PY" release_pack.py "$R/final/today.json,$R/final/app.json" "$R/final/${p#*:}.json" "$R/q${p%:*}" "$R/release-q${p%:*}" streets1 2>&1 | q
done
echo "== $(date) GPU work over"
"$PY" ab.py "$TODAY" "$R/q70" "$(cygpath -m "$TROOT/.cache/voice-ab")" 2>&1 | tail -1
echo "== $(date) done"
