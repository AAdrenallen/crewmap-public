"""Teaches the small voice how street names sound. Student: the published Supertonic-3, whose text encoder (9 M weights)
and duration predictor (0.9 M) learn; the estimator, the vocoder and the voice style stay as published, so the speaker stays.
For every line takes.py found the best take of the unchanged model (chosen by the teacher's phonemes). The student sees only
the text as displayed and learns, at each of the app's five steps, to move the sound exactly as in that take.
(Back-propagating a phoneme score through all five steps was tried first: the gradient is ill-conditioned, D156.)
Run: python distill.py TAKES.jsonl OUT_DIR [--steps N]     resumes from OUT_DIR/last.pt; stops cleanly when OUT_DIR/STOP exists;
waits while a game or the owner's miner runs."""
import argparse
import json
import os
import sys
import math
import random
import shutil
import subprocess
import time
from pathlib import Path

import torch

from bye import bye
from evaluate import STYLE
from prep import SHARE
from supertonic import BASE, SPEED, STEPS, Supertonic, tag
from takes import roll, target

MINERS = ("srbminer",)


def busy():
    try:
        o = subprocess.run(["powershell", "-NoProfile", "-Command", "Get-Process | Where-Object Path | ForEach-Object Path"], capture_output=True, text=True, timeout=60).stdout.lower().splitlines()
    except Exception:
        return False
    return any(any(m in l for m in MINERS) or "steamapps\\common" in l or "xboxgames" in l for l in o if "wallpaper" not in l)


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("takes"); ap.add_argument("out"); ap.add_argument("--steps", type=int, default=20000); ap.add_argument("--bs", type=int, default=12)
    ap.add_argument("--lr", type=float, default=2e-4); ap.add_argument("--max-ne", type=float, default=0.2); ap.add_argument("--save", type=int, default=250); ap.add_argument("--keep", type=int, default=2000); ap.add_argument("--init", default=str(BASE))
    a = ap.parse_args(); out = Path(a.out); out.mkdir(parents=True, exist_ok=True); torch.manual_seed(0)
    by, n = {}, 0
    for l in open(a.takes, encoding="utf-8"):
        r = json.loads(l); n += 1
        if r["ne"] <= a.max_ne and r["le"] <= max(0.25, r["le0"]):
            by.setdefault((r["lang"], r["nlang"]), []).append(r)
    print("takes used:", {"<".join(k): len(v) for k, v in by.items()}, "of", n, flush=True)
    share = SHARE
    s = Supertonic(BASE, STYLE).requires_grad_(False)
    st = Supertonic(a.init, STYLE, parts=("text_encoder", "duration_predictor"))
    P = {k: v for k, v in st.named_parameters()}
    opt = torch.optim.AdamW(P.values(), lr=a.lr, betas=(0.9, 0.98), weight_decay=0.0); ema = {k: v.detach().clone() for k, v in P.items()}; step0 = 0
    if (out / "last.pt").exists():
        c = torch.load(out / "last.pt", map_location="cuda"); st.load_state_dict(c["st"]); opt.load_state_dict(c["opt"]); ema = c["ema"]; step0 = c["step"]; print("resumed at", step0, flush=True)

    def save(step):
        torch.save({"st": st.state_dict(), "opt": opt.state_dict(), "ema": ema, "step": step}, out / "last.tmp"); (out / "last.tmp").replace(out / "last.pt")

    def export(d):
        d.mkdir(exist_ok=True); cur = {k: v.detach().clone() for k, v in P.items()}
        with torch.no_grad():
            for k, p in P.items():
                p.copy_(ema[k])
            st.text_encoder.save(d / "text_encoder.onnx"); st.duration_predictor.save(d / "duration_predictor.onnx")
            for k, p in P.items():
                p.copy_(cur[k])
        for f in ("tts.json", "unicode_indexer.json"):
            shutil.copy(BASE / f, d / f)

    (out / "STOP").unlink(missing_ok=True)
    log = (out / "log.jsonl").open("a", encoding="utf-8"); acc = {}; t0 = time.time()
    for step in range(step0, a.steps):
        if step % 200 == 0:
            while busy():
                print("the GPU belongs to a game or the miner now: waiting", flush=True); save(step); torch.cuda.empty_cache(); time.sleep(120)
        rng = random.Random(step); ks = [k for k in share if k in by]; k = rng.choices(ks, [share[x] for x in ks])[0]
        pool = rng.sample(by[k], min(a.bs * 6, len(by[k]))); pool.sort(key=lambda r: len(r["spoken"])); o = rng.randrange(max(1, len(pool) - a.bs + 1)); b = pool[o: o + a.bs]  # similar lengths
        for g in opt.param_groups:
            g["lr"] = a.lr * min(1, (step + 1) / 300) * (0.03 + 0.97 * 0.5 * (1 + math.cos(math.pi * step / a.steps)))
        with torch.no_grad():
            emb, tm, sec = target(s, [r["way"] for r in b], b); xs, lens, lm = roll(s, emb, tm, sec, [r["seed"] for r in b])
        ids, m2 = st.ids([tag(r["text"], r["lang"]) for r in b]); e2 = st.embed(ids, m2); B, S = len(b), rng.sample(range(STEPS), 3)
        rep = lambda x: x.repeat(len(S), 1, 1)
        i = torch.tensor(S, device=st.dev).repeat_interleave(B).float()
        y = s.step(torch.cat([xs[j] for j in S]), rep(e2), rep(m2), rep(lm), i); z = torch.cat([xs[j + 1] for j in S])
        d = (((y - z) ** 2) * rep(lm)).sum((1, 2)) / (rep(lm).sum((1, 2)) * 144) * STEPS ** 2
        dur = (st.durations(ids, m2) / SPEED / sec).log().abs()
        loss = d.mean() + dur.mean(); loss.backward(); gn = torch.nn.utils.clip_grad_norm_(P.values(), 1.0)
        if torch.isfinite(gn):
            opt.step(); w = min(0.999, (1 + step) / (10 + step))
            with torch.no_grad():
                torch._foreach_lerp_(list(ema.values()), [p.data for p in P.values()], 1 - w)
        opt.zero_grad(set_to_none=True)
        if torch.cuda.memory_reserved() > 9e9:  # every new shape grows the cache; past the card's memory everything crawls
            torch.cuda.empty_cache()
        v = acc.setdefault("<".join(k), [0, 0.0, 0.0]); v[0] += 1; v[1] += float(d.detach().mean()); v[2] += float(dur.detach().mean())
        if (step + 1) % 100 == 0:
            r = {"step": step + 1, "s_per_step": round((time.time() - t0) / (step + 1 - step0), 3), "gn": round(float(gn), 2), **{q: [round(x / v[0], 4) for x in v[1:]] for q, v in sorted(acc.items())}}
            print(json.dumps(r), flush=True); log.write(json.dumps(r) + "\n"); log.flush(); acc = {}
        stop = (out / "STOP").exists()
        if (step + 1) % a.save == 0 or step + 1 == a.steps or stop:
            save(step + 1)
        if (step + 1) % a.keep == 0 or step + 1 == a.steps:
            export(out / f"step{step + 1:06d}")
        if stop:
            print("stopped at", step + 1, flush=True); return
    (out / "DONE").touch()


if __name__ == "__main__":
    main(); bye(0)
