"""The voice itself says every training line several ways, and the teacher's phonemes pick the best take. That take, not
the teacher's sound, is what the student learns: right pronunciation, unchanged speaker.
Ways: as displayed; written out (St -> Street); and, for a name from another language than the line, written out with the
text embeddings of the name's own letters taken from the same line read in the name's language.
Run: python takes.py LINES.jsonl OUT.jsonl [--limit N] [--seeds 3] [--model ONNX_DIR]   (resumes: finished ids are skipped)"""
import argparse
import json
import os
import sys
import re
from pathlib import Path
from unicodedata import normalize

import torch
import torch.nn.functional as F

from bye import bye
from evaluate import STYLE
from judge import Phones, best_sub, ed
from prep import coarse
from supertonic import BASE, CHUNK, SPEED, STEPS, TAIL, Supertonic, clean, tag


def name_mask(tagged, names, width):
    m = torch.zeros(len(tagged), 1, width)
    for j, (t, n) in enumerate(zip(tagged, names)):
        if n is None:
            continue
        n = re.sub(r"\.$", "", clean(normalize("NFKD", n))); k = t.lower().find(n.lower())
        if k > 0:
            m[j, 0, k: k + len(n)] = 1
    return m


def target(s, way, rows):
    """Text embedding, mask and seconds of one way of saying the rows, by the unchanged model."""
    tx = [tag(r["text"] if w == "raw" else r["spoken"], r["lang"]) for r, w in zip(rows, way)]
    ids, tm = s.ids(tx); emb, sec = s.embed(ids, tm), s.durations(ids, tm)
    if "mix" in way:
        alt = [tag(r["spoken"], r["nlang"]) if w == "mix" else t for r, t, w in zip(rows, tx, way)]
        ia, _ = s.ids(alt); m = name_mask(tx, [r["said"] if w == "mix" else None for r, w in zip(rows, way)], ids.shape[1]).to(ids.device)
        emb = torch.where(m > 0, s.embed(ia, tm), emb); sec = torch.where(m.amax((1, 2)) > 0, (sec + s.durations(ia, tm)) / 2, sec)
    return emb, tm, sec / SPEED


def roll(s, emb, tm, sec, seeds):
    lens = s.latent_len(sec + TAIL); x, lm = s.noise(lens, seeds); xs = [x]
    for i in range(STEPS):
        x = s.step(x, emb, tm, lm, i); xs.append(x)
    return xs, lens, lm


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("lines"); ap.add_argument("out"); ap.add_argument("--limit", type=int, default=0); ap.add_argument("--seeds", type=int, default=3); ap.add_argument("--bs", type=int, default=32); ap.add_argument("--model", default=str(BASE))
    a = ap.parse_args(); import torchaudio.functional as AF
    rows = [json.loads(l) for l in open(a.lines, encoding="utf-8")]; rows = rows[: a.limit] if a.limit else rows
    out = Path(a.out); done = {json.loads(l)["id"] for l in open(out, encoding="utf-8")} if out.exists() else set()
    rows = [r for r in rows if r["id"] not in done]; s = Supertonic(a.model, STYLE).requires_grad_(False); ph = Phones(); sym = {i: coarse([p])[0] for i, p in ph.inv.items()}
    f = out.open("a", encoding="utf-8", newline="\n"); import time; t0 = time.time(); n = 0; tot = {}
    with torch.no_grad():
        for q in range(0, len(rows), 256):
            block = rows[q: q + 256]; jobs = []
            for j, r in enumerate(block):
                ways = ["raw"] + (["written"] if r["text"] != r["spoken"] else []) + (["mix"] if r["lang"] != r["nlang"] else [])
                jobs += [(j, w, k) for w in ways for k in range(a.seeds + (2 if w == "mix" else 1 if r["lang"] == r["nlang"] else 0))]
            jobs.sort(key=lambda z: len(block[z[0]]["spoken"])); best = {}
            for c in range(0, len(jobs), a.bs):
                part = jobs[c: c + a.bs]; rs = [block[j] for j, _, _ in part]; seeds = [int(r["id"][5:]) * 10 + k for r, (_, _, k) in zip(rs, part)]
                emb, tm, sec = target(s, [w for _, w, _ in part], rs); xs, lens, lm = roll(s, emb, tm, sec, seeds)
                w = AF.resample(s.vocoder(latent=xs[-1] * lm).reshape(len(part), -1), 44100, 16000)
                with torch.autocast("cuda", dtype=torch.bfloat16):
                    lp, fl = ph.logits(w, (lens * CHUNK * 16000 // 44100).clamp(max=w.shape[1]))
                lab = [r["pre"] + r["name"] + r["suf"] for r in rs]; tl = torch.tensor([len(x) for x in lab]); fl = fl.cpu()
                nll = (F.ctc_loss(lp.transpose(0, 1), torch.nn.utils.rnn.pad_sequence([torch.tensor(x) for x in lab], batch_first=True).to(lp.device), fl, tl, blank=ph.blank, reduction="none", zero_infinity=True).cpu() / tl).tolist()
                am, fl = lp.argmax(-1).cpu().tolist(), fl.tolist()
                for z, ((j, way, k), r) in enumerate(zip(part, rs)):
                    h, prev = [], None
                    for t in am[z][: fl[z]]:
                        if t != prev and t > 3:
                            h.append(sym[t])
                        prev = t
                    nm = [sym[i] for i in r["name"]]; ne = best_sub(nm, h) / len(nm); le = ed([sym[i] for i in lab[z]], h) / len(lab[z])
                    best.setdefault(j, []).append((2 * ne + le + 0.3 * nll[z], way, seeds[z], round(ne, 3), round(le, 3)))
            # Seen once: from one block on, this process heard only noise (GPU state broken) and went on for hours.
            if sum(x[0][3] for x in best.values()) / len(best) > 0.5:
                print("the GPU returns noise: stopping, start again to continue", flush=True); f.close(); bye(3)
            for j, r in enumerate(block):
                b = sorted(best[j]); own = min(x for x in b if x[1] == "raw"); w = b[0]; first = next(x for x in best[j] if x[1] == "raw")
                f.write(json.dumps({"id": r["id"], "lang": r["lang"], "nlang": r["nlang"], "text": r["text"], "spoken": r["spoken"], "said": r["said"], "way": w[1], "seed": w[2], "ne": w[3], "le": w[4], "ne0": first[3], "le0": first[4]}, ensure_ascii=False) + "\n")
                v = tot.setdefault(f"{r['lang']}<{r['nlang']}", [0, 0, 0, 0, 0]); v[0] += 1; v[1] += first[3]; v[2] += w[3]; v[3] += first[4]; v[4] += w[4]
            f.flush(); torch.cuda.empty_cache(); n += len(block); el = time.time() - t0
            print(f"{n}/{len(rows)} {el / n * (len(rows) - n) / 60:.0f} min left", {k: "name %.3f->%.3f line %.3f->%.3f" % tuple(x / v[0] for x in v[1:]) for k, v in sorted(tot.items())}, flush=True)


if __name__ == "__main__":
    main(); bye(0)
