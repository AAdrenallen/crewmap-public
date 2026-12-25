"""Scores a voice on held-out street names: is each name heard as written, is the whole line heard, is it the same voice.
Name errors are counted in phonemes: the judge's transcript and the reference are both spelled phonetically (espeak), so
"Delphos" for "Delfosse" is no error and "Deford" is.
Run: python evaluate.py --lines test.jsonl --out DIR SYSTEM [SYSTEM ...]
SYSTEM = name=ONNX_DIR:MODE, MODE app (today's app text, en only) | raw (text as displayed, accents kept) | written (written out)
         name=WAV_DIR:wav (one <id>.wav per line, e.g. a teacher)"""
import argparse
import json
import os
import sys
import subprocess
from collections import defaultdict
from pathlib import Path

import numpy as np
import soundfile as sf

from bye import bye
from judge import Voice, Whisper, best_sub, ed, norm
from phon import ipa
from supertonic import SR, Supertonic, tag

HERE = Path(__file__).resolve().parent
ROOT = Path("D:/Tools/CrewMap")
STYLE = ROOT / "a100 work/crewmap-voice/styles/friend_voice.json"


def app_text(texts):
    r = subprocess.run([str(ROOT / ".tools/node/node.exe"), "--no-warnings", str(HERE / "app_text.mjs")], input=json.dumps(texts), capture_output=True, text=True, encoding="utf-8", check=True)
    return json.loads(r.stdout)


def synth(spec, rows, style=STYLE):
    d, mode = spec.rsplit(":", 1)
    if mode == "wav":
        ws = [sf.read(Path(d) / f"{r['id']}.wav", dtype="float32") for r in rows]
        return [w for w, _ in ws], ws[0][1]
    texts = app_text([r["text"] for r in rows]) if mode == "app" else [tag(r["text" if mode == "raw" else "spoken"], r["lang"]) for r in rows]
    s = Supertonic(d, style)
    return s.say(texts), SR


def score(rows, waves, sr, wh, voice=None, ref=None):
    res = [None] * len(rows)
    by = defaultdict(list)
    for i, r in enumerate(rows):
        by[(r["lang"], r["nlang"])].append(i)
    assert len({r["id"] for r in rows}) == len(rows)
    for (lang, nl), ix in by.items():
        ws = [waves[i] for i in ix]
        hyp = {lang: wh.hear(ws, lang, sr)}
        if nl != lang:
            hyp[nl] = wh.hear(ws, nl, sr)
        rn = ipa([norm(rows[i]["name_spoken"], nl) for i in ix], nl)
        hp = {l: ipa([norm(h, l if l == lang else nl) for h in hs], nl) for l, hs in hyp.items()}
        for j, i in enumerate(ix):
            # a French name in an English line is judged by whichever hearing (English or French) understood it better
            pe = min(best_sub(rn[j], hp[l][j]) for l in hyp)
            s, h = norm(rows[i]["spoken"], lang).split(), norm(hyp[lang][j], lang).split()
            n = norm(rows[i]["name_spoken"], nl)
            carrier = [w for w in s if w not in n.split()]
            res[i] = {"id": rows[i]["id"], "plain": bool(rows[i].get("plain")), "lang": lang, "nlang": nl, "pe": pe, "pn": len(rn[j]), "we": ed(s, h), "wn": len(s), "ce": best_sub(carrier, h) if carrier else 0, "cn": len(carrier), "hyp": hyp[lang][j], "sec": len(waves[i]) / sr}
    if voice is not None:
        e = voice.embed(waves, sr)
        for i, r in enumerate(res):
            r["sim"] = float(e[i] @ ref)
    return res


def summary(res, seed=0):
    g = defaultdict(list)
    for r in res:
        g[f"{r['lang']}<{r['nlang']}" if not r.get("plain") else f"{r['lang']} plain"].append(r)
    rng = np.random.default_rng(seed); out = {}
    for k, rs in sorted(g.items()):
        pe, pn = np.array([r["pe"] for r in rs]), np.array([r["pn"] for r in rs])
        b = [float(pe[ix].sum() / pn[ix].sum()) for ix in (rng.integers(0, len(rs), len(rs)) for _ in range(1000))]
        out[k] = {"n": len(rs), "name_per": round(100 * float(pe.sum() / pn.sum()), 2), "ci": [round(100 * float(x), 2) for x in np.percentile(b, [2.5, 97.5])], "names_wrong": round(100 * float((pe > 0).mean()), 1),
                  "wer": round(100 * sum(r["we"] for r in rs) / sum(r["wn"] for r in rs), 2), "sec": round(float(np.mean([r["sec"] for r in rs])), 2)}
        if "sim" in rs[0]:
            out[k]["sim"] = round(float(np.mean([r["sim"] for r in rs])), 4)
    return out


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("systems", nargs="+"); ap.add_argument("--lines", required=True); ap.add_argument("--out", required=True); ap.add_argument("--limit", type=int, default=0)
    a = ap.parse_args(); out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    rows = [json.loads(l) for f in a.lines.split(",") for l in open(f, encoding="utf-8")]
    if a.limit:
        c = defaultdict(int); keep = []
        for r in rows:
            c[(r["lang"], r["nlang"])] += 1
            if c[(r["lang"], r["nlang"])] <= a.limit:
                keep.append(r)
        rows = keep
    wh, voice = Whisper(), Voice(); ref = None
    # voice reference: the original full-precision model speaking plain guidance in this voice
    ref_text = ["Turn left in 200 metres.", "Continue straight for 5 kilometres.", "Your destination is on the right.", "Keep right, then merge.", "Speed camera ahead.", "At the roundabout, take the second exit."]
    ref = voice.embed(Supertonic(ROOT / ".tools/voice/models/supertonic-3/onnx", STYLE).say([tag(t, "en") for t in ref_text])).mean(0); ref /= ref.norm()
    for s in a.systems:
        name, spec = s.split("=", 1); rs = [r for r in rows if r["lang"] == "en"] if spec.endswith(":app") else rows
        if (out / f"{name}.json").exists():
            print(name, "already scored", flush=True); continue
        w, sr = synth(spec, rs); res = score(rs, w, sr, wh, voice, ref); sm = summary(res)
        (out / f"{name}.json").write_text(json.dumps({"spec": spec, "summary": sm, "rows": res}, ensure_ascii=False, indent=1), encoding="utf-8")
        for k, v in sm.items():
            print(f"{name:14s} {k}  {v}", flush=True)


if __name__ == "__main__":
    main(); bye(0)
