#!/usr/bin/env bash
# The whole teaching run, from the teacher's speech to the trained student. Safe to stop and start at any time: each step
# skips what is done. Waits while a game or the miner uses the GPU. Start or continue it with:
#   bash tools/voice/distill/run.sh          (detaches; progress: tail -f .tools/voice/runs/run.log)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; source "$HERE/../../env.sh"
V="${CREWMAP_VOICE_HOME:-$TROOT/.tools/voice}"; source "$V/env.sh"
if [ "${1:-}" != fg ]; then
  P="$(cat "$V/runs/lock/pid" 2>/dev/null || true)"
  if [ -n "$P" ] && kill -0 "$P" 2>/dev/null; then echo "already running; log: $V/runs/run.log"; exit 0; fi
  mkdir -p "$V/runs/lock"   # a lock left by a crash or a reboot has no living process and is taken over
  nohup bash "$0" fg >> "$V/runs/run.log" 2>&1 < /dev/null & echo $! > "$V/runs/lock/pid"; disown; echo "started; log: $V/runs/run.log"; exit 0
fi
trap 'rm -rf "$V/runs/lock"' EXIT
cd "$HERE"; T="$W/venv-teacher/Scripts/python.exe"; L="$W/data/lines"; quiet() { grep -v --line-buffered "MIOpen\|pad_token_id\|^ *$" || true; }
echo "== $(date) teacher"; [ -f "$L/names.jsonl" ] || "$PY" prep.py names "$L" 2>&1 | quiet
"$T" teacher.py qwen "$L/names.jsonl" "$W/data/teach/take1" 2>&1 | quiet
if [ ! -f "$L/lines.done" ]; then
  echo "== $(date) labels"; "$PY" prep.py labels "$L" "$W/data/teach/take1" 2>&1 | quiet
  "$T" teacher.py qwen "$L/again.jsonl" "$W/data/teach/take2" --seed 1000 2>&1 | quiet
  "$PY" prep.py labels "$L" "$W/data/teach/take1" 2>&1 | quiet; touch "$L/lines.done"
fi
echo "== $(date) takes"; for _ in 1 2 3 4; do  # it stops itself when the GPU returns noise; a new process is clean again
  "$PY" takes.py "$L/lines.jsonl" "$W/runs/takes1.jsonl" --limit "${LINES_USED:-14000}" 2>&1 | quiet && break
done
echo "== $(date) student"; "$PY" distill.py "$W/runs/takes1.jsonl" "$W/runs/student1" --steps "${STEPS:-18000}" 2>&1 | quiet
echo "== $(date) done"
