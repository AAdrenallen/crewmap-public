"""Whisper's half of the final test for a two-encoder pack: its name lines are the ones evaluate.py already scored with the
taught encoder (same weights, same sound); its ordinary lines were heard by whisper-large-v3 (int8) on the CPU, today's too.
Run: python join_whisper.py EVAL_DIR TAUGHT_NAME PLAIN_HYP_DIR OUT_DIR NEW_NAME"""
import json
import sys
from pathlib import Path

from bye import bye
from judge import ed, norm

ev, taught, hyp, out, new = Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3]), Path(sys.argv[4]), sys.argv[5]; out.mkdir(parents=True, exist_ok=True)
rows = lambda n: [r for r in json.loads((ev / f"{n}.json").read_text(encoding="utf-8"))["rows"] if not r["plain"]]
text = {r["id"]: r for f in ("D:/Tools/CrewMap/.tools/voice/data/lines/guide.jsonl", Path(__file__).parent / "plain.jsonl") for r in map(json.loads, open(f, encoding="utf-8"))}
plain = {"today": [], new: []}
for f in hyp.glob("hyp*.jsonl"):
    for s, i, h in map(json.loads, open(f, encoding="utf-8")):
        if s not in plain:
            continue
        t = text[i]; a = norm(t["spoken"], t["lang"]).split()
        plain[s].append({"id": i, "plain": True, "lang": t["lang"], "nlang": t["lang"], "we": ed(a, norm(h, t["lang"]).split()), "wn": len(a), "hyp": h})
for name, r in (("today", rows("today") + plain["today"]), ("app", rows("app")), (new, rows(taught) + plain[new])):
    (out / f"{name}.json").write_text(json.dumps({"rows": r}, ensure_ascii=False, indent=1), encoding="utf-8"); print(name, len(r))
bye()
