"""Before/after recordings for listening: 10 held-out lines per voice language, drawn by a fixed seed (not picked by
ear or score), made exactly as the phone makes them (ONNX Runtime on the real pack files, the app's noise, 22 kHz).
Run: python ab.py TODAY_PACK NEW_PACK OUT_DIR"""
import json
import math
import random
import re
import sys
from pathlib import Path
from unicodedata import normalize

import numpy as np
import onnxruntime as ort
import soundfile as sf

from evaluate import app_text
from supertonic import CHUNK, LDIM, SPEED, STEPS, TAIL, clean, tag

MIX = {"en": {"fr": 6, "en": 4}, "fr": {"fr": 7, "en": 3}, "ru": {"ru": 5, "fr": 3, "en": 2}}


class Pack:
    def __init__(self, d):
        d = Path(d); so = ort.SessionOptions(); so.intra_op_num_threads = 4
        self.s = {k: ort.InferenceSession(str(d / f"{k}.onnx"), so, providers=["CPUExecutionProvider"]) for k in ("duration_predictor", "text_encoder", "vector_estimator", "vocoder", "duration_predictor_names", "text_encoder_names") if (d / f"{k}.onnx").exists()}
        self.ix = json.loads((d / "unicode_indexer.json").read_text()); st = json.loads((d / "friend_voice.json").read_text())
        self.ttl, self.dp = (np.array(st[k]["data"], np.float32).reshape(st[k]["dims"]) for k in ("style_ttl", "style_dp"))

    def say(self, tagged, name=None, whole=False):
        """name: the street name as shown. A pack with a second encoder reads those letters (whole: the entire line) with it."""
        run = lambda k, **f: self.s[k].run(None, f)[0]
        ids = np.array([[max(0, self.ix[ord(c)]) if ord(c) < len(self.ix) else 0 for c in tagged]], np.int64); m = np.ones((1, 1, ids.shape[1]), np.float32); one = lambda v: np.array([v], np.float32)
        sec = float(run("duration_predictor", text_ids=ids, style_dp=self.dp, text_mask=m).reshape(-1)[0]) / SPEED; emb = run("text_encoder", text_ids=ids, style_ttl=self.ttl, text_mask=m)
        if name and "text_encoder_names" in self.s:
            n = re.sub(r"\.$", "", clean(normalize("NFKD", name))); k = tagged.lower().find(n.lower())
            if k > 0:
                taught = run("text_encoder_names", text_ids=ids, style_ttl=self.ttl, text_mask=m); sec = float(run("duration_predictor_names", text_ids=ids, style_dp=self.dp, text_mask=m).reshape(-1)[0]) / SPEED
                if whole:
                    emb = taught
                else:
                    emb[:, :, k: k + len(n)] = taught[:, :, k: k + len(n)]
        n = max(1, int(((sec + TAIL) * 44100 + CHUNK - 1) / CHUNK)); seed, x = 49, np.zeros(LDIM * n + 1, np.float32)

        def rng():
            nonlocal seed
            seed = (seed * 1664525 + 1013904223) & 0xFFFFFFFF; return max(1e-7, seed / 0x100000000)
        for i in range(0, LDIM * n, 2):
            mag = math.sqrt(-2 * math.log(rng())); ang = 2 * math.pi * rng(); x[i], x[i + 1] = mag * math.cos(ang), mag * math.sin(ang)
        x = x[: LDIM * n].reshape(1, LDIM, n); lm = np.ones((1, 1, n), np.float32)
        for i in range(STEPS):
            x = run("vector_estimator", noisy_latent=x, text_emb=emb, style_ttl=self.ttl, text_mask=m, latent_mask=lm, current_step=one(i), total_step=one(STEPS))
        w = run("vocoder", latent=x).reshape(-1); on = np.nonzero(np.abs(w) >= 0.002)[0]
        w = w[max(0, on[0] - 1764): on[-1] + 5292] if len(on) else w
        return w[: len(w) // 2 * 2].reshape(-1, 2).mean(1)


def main():
    old, new, out = Pack(sys.argv[1]), Pack(sys.argv[2]), Path(sys.argv[3]); out.mkdir(parents=True, exist_ok=True)
    rows = [json.loads(l) for l in open("D:/Tools/CrewMap/.tools/voice/data/lines/test.jsonl", encoding="utf-8")]; rng = random.Random(2026); idx = []
    for lang, mix in MIX.items():
        pick = [r for nl, k in mix.items() for r in rng.sample([r for r in rows if r["lang"] == lang and r["nlang"] == nl and len(r["text"]) > len(r["name"]) + 5], k)]
        for i, r in enumerate(pick, 1):
            before = app_text([r["text"]])[0] if lang == "en" else tag(r["text"], lang)
            for name, w in (("before", old.say(before)), ("after", new.say(tag(r["text"], lang), r["name"], True))):
                sf.write(out / f"{lang}-{i:02d}-{name}.wav", w, 22050)
            idx.append(f"{lang}-{i:02d}  {r['text']}")
    (out / "index.txt").write_text("\n".join(idx) + "\n", encoding="utf-8"); print(len(idx), "pairs in", out)


if __name__ == "__main__":
    main()
