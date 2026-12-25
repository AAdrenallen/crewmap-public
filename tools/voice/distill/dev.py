"""Quick look at snapshots on the dev names with the teaching recogniser (the test judge stays unused): phoneme error of
the name / of the whole line, text as displayed. Run: python dev.py ONNX_DIR [ONNX_DIR ...]"""
import json
import os
import sys
from collections import defaultdict

from bye import bye
from evaluate import STYLE
from judge import Phones, best_sub, ed
from prep import coarse, tokens
from supertonic import BASE, Supertonic, tag

rows = [json.loads(l) for l in open("D:/Tools/CrewMap/.tools/voice/data/lines/dev.jsonl", encoding="utf-8")]
ph = Phones(); sym = {i: coarse([p])[0] for i, p in ph.inv.items()}
for d in sys.argv[1:]:
    g = defaultdict(lambda: [0, 0, 0, 0])
    h = ph.read(Supertonic(d if d != "base" else BASE, STYLE).say([tag(r["text"], r["lang"]) for r in rows], batch=24))
    for l in ("en", "fr", "ru"):
        ix = [i for i, r in enumerate(rows) if r["nlang"] == l]; c = [rows[i]["spoken"].lower().find(rows[i]["name_spoken"].lower()) for i in ix]
        nm = tokens([rows[i]["name_spoken"] for i in ix], l, ph.vocab)
        for i, k, n in zip(ix, c, nm):  # carrier words in the line's language, the name in its own
            pre, suf = tokens([rows[i]["spoken"][:k], rows[i]["spoken"][k + len(rows[i]["name_spoken"]):]], rows[i]["lang"], ph.vocab)
            a, full, b = ([sym[x] for x in t] for t in (n, pre + n + suf, h[i])); v = g[f"{rows[i]['lang']}<{l}"]
            v[0] += best_sub(a, b); v[1] += len(a); v[2] += ed(full, b); v[3] += len(full)
    print(d.split("runs/")[-1], {k: (round(100 * v[0] / v[1], 1), round(100 * v[2] / v[3], 1)) for k, v in sorted(g.items())}, flush=True)
bye(0)
