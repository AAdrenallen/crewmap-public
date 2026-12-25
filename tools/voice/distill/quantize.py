"""A smaller pack from a full-precision one: only the stored weights shrink (4 or 8 bits, one scale per 32 weights), the
phone unpacks them when the session loads and computes exactly as before, at the same speed.
1. Sensitivity: every large matrix is rounded alone to 4 and to 8 bits, and the damage to the model's output on real
   guidance lines is measured. 4 bits go first where they save most per damage, until the size target is reached.
2. Rounding: each group's scale is the one with the least squared error, not the largest weight's; then rounding direction
   and scales are learned (--learn steps) so that the whole model's output, not each weight, stays closest to the original.
Characters outside Latin, Cyrillic and punctuation are dropped from the embedding tables.
Run: python quantize.py SRC_DIR OUT_DIR [--mb 70] [--learn 1500]     (SRC_DIR as evaluate.py takes it; missing parts = published ones)"""
import argparse
import json
import os
import random
import shutil
import sys
import time
from pathlib import Path

import numpy as np
import onnx
import torch
from onnx import TensorProto, helper, numpy_helper

from bye import bye
from evaluate import STYLE
from supertonic import BASE, SPEED, STEPS, TAIL, Supertonic, tag

G = 32
LR = {"vector_estimator": 3e-4, "vocoder": 1e-3}  # 64 M rounding choices: at 3e-3 more flip by chance than for a reason
GRAPHS = ("duration_predictor", "text_encoder", "vector_estimator", "vocoder")
KEEP = [(0x20, 0x24F), (0x300, 0x36F), (0x400, 0x4FF), (0x2010, 0x2060), (0x20AC, 0x20AC), (0x2116, 0x2116)]


def eligible(name, w):
    return w.dim() >= 2 and w.numel() >= 4096 and w[0].numel() % G == 0


def scales(g, bits):
    """g (..., G): per group the scale with the least squared rounding error."""
    top = 2 ** (bits - 1) - 1; amax = g.abs().amax(-1, keepdim=True).clamp(min=1e-8); best_e = best_s = None
    for r in ((1.0, 0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.65) if bits == 4 else (1.0, 0.98, 0.95, 0.9)):
        s = (amax * r / top).half().float().clamp(min=6e-8); e = ((torch.clamp(torch.round(g / s), -top, top) * s - g) ** 2).sum(-1, keepdim=True)
        if best_e is None:
            best_e, best_s = e, s
        else:
            m = e < best_e; best_e = torch.where(m, e, best_e); best_s = torch.where(m, s, best_s)
    return best_s


class Rounded(torch.nn.Module):
    """w -> its rounded version; `v` (soft choice between rounding down and up) and the scales are learnable."""

    def __init__(self, w, bits):
        super().__init__()
        self.shape, self.top = w.shape, 2 ** (bits - 1) - 1; self.bits = bits
        g = w.detach().reshape(w.shape[0], -1, G); s = scales(g, bits); self.register_buffer("g", g)
        self.s0 = s; self.ls = torch.nn.Parameter(torch.zeros_like(s))
        f = (g / s) - torch.floor(g / s); self.v = torch.nn.Parameter(torch.logit(f.clamp(0.01, 0.99)))

    def scale(self):
        return self.s0 * torch.exp(self.ls)

    def codes(self):
        return torch.clamp(torch.floor(self.g / self.scale().detach()) + (self.v > 0).float(), -self.top, self.top)

    def forward(self, _):
        s = self.scale(); h = torch.sigmoid(self.v); hard = (self.v > 0).float(); h = hard + h - h.detach()  # hard forward, soft gradient
        base = torch.floor(self.g / s.detach())
        return (torch.clamp(base + h, -self.top, self.top) * s).reshape(self.shape)


def calibration(s, n=48, seed=3):
    """Real training lines, never dev or test: model inputs along the app's five steps."""
    rows = [json.loads(l) for l in open("D:/Tools/CrewMap/.tools/voice/data/lines/train.jsonl", encoding="utf-8")]
    rng = random.Random(seed); return rng.sample(rows, n)


@torch.no_grad()
def batch(s, rows, seed):
    ids, tm = s.ids([tag(r["text"], r["lang"]) for r in rows]); sec = s.durations(ids, tm) / SPEED; emb = s.embed(ids, tm)
    lens = s.latent_len(sec + TAIL); x, lm = s.noise(lens, [seed + i for i in range(len(rows))]); xs = [x]
    for i in range(STEPS):
        x = s.step(x, emb, tm, lm, i); xs.append(x)
    return {"ids": ids, "tm": tm, "emb": emb, "sec": sec, "lm": lm, "xs": xs}


def damage(s, part, b, ref=None):
    """Relative squared error of one graph's output against the full-precision one on batch b."""
    B = len(b["ids"])
    if part == "text_encoder":
        y, z, m = s.embed(b["ids"], b["tm"]), b["emb"], b["tm"]
    elif part == "duration_predictor":
        return (s.durations(b["ids"], b["tm"]) / SPEED / b["sec"]).log().abs().mean()
    elif part == "vocoder":
        y = s.vocoder(latent=b["xs"][-1] * b["lm"]).reshape(B, -1); z = ref if ref is not None else b["wav"]
        spec = lambda w, n: torch.stft(w, n, n // 4, window=torch.hann_window(n, device=w.device), return_complex=True).abs()
        return sum(((spec(y, n) - spec(z, n)) ** 2).sum() / (spec(z, n) ** 2).sum() + 0.1 * (torch.log(spec(y, n) + 1e-3) - torch.log(spec(z, n) + 1e-3)).abs().mean() for n in (512, 1024, 2048)) / 3
    else:
        k = len(b["xs"]) - 1; rep = lambda x: x.repeat(k, 1, 1); i = torch.arange(k, device=s.dev).repeat_interleave(B).float()
        y = s.step(torch.cat(b["xs"][:-1]), rep(b["emb"]), rep(b["tm"]), rep(b["lm"]), i); z = torch.cat(b["xs"][1:]); m = rep(b["lm"])
        move = torch.cat([q - p for p, q in zip(b["xs"][:-1], b["xs"][1:])])
        return (((y - z) ** 2) * m).sum() / ((move ** 2) * m).sum()
    return (((y - z) ** 2) * m).sum() / ((z ** 2) * m).sum()


def sensitivity(s, rows):
    out = []; bs = [batch(s, rows[i: i + 12], 100 + i) for i in range(0, 24, 12)]
    with torch.no_grad():
        for b in bs:
            b["wav"] = s.vocoder(latent=b["xs"][-1] * b["lm"]).reshape(len(b["ids"]), -1)
        for part in GRAPHS:
            m = getattr(s, part)
            for name, k in m.key.items():
                w = getattr(m, k)
                if not eligible(name, w):
                    continue
                d = {}
                for bits in (8, 4):
                    q = Rounded(w, bits); r = q(None); m.override[name] = lambda p, r=r: r; d[bits] = float(sum(damage(s, part, b) for b in bs) / len(bs)); del m.override[name]
                out.append({"part": part, "name": name, "n": w.numel(), "d8": d[8], "d4": d[4]})
            print(part, len([o for o in out if o["part"] == part]), "matrices measured", flush=True)
    return out


def plan(sens, target_mb, fixed_mb):
    """Bits per matrix: start at 8, then 4 bits where the added damage per byte saved is smallest. Damage of the estimator counts five times over (it runs five times)."""
    bits = {(o["part"], o["name"]): 8 for o in sens}; size = fixed_mb + sum(o["n"] * (1 + 2 / G) for o in sens) / 1e6
    weight = {"vector_estimator": 1.0, "text_encoder": 3.0, "duration_predictor": 1e9, "vocoder": 1.0}
    for o in sorted(sens, key=lambda o: weight[o["part"]] * max(0.0, o["d4"] - o["d8"]) / o["n"]):
        if size <= target_mb:
            break
        bits[o["part"], o["name"]] = 4; size -= o["n"] * 0.5 / 1e6
    return bits, size


def learn(s, part, qs, rows, steps, bs, lr=3e-3):
    m = getattr(s, part); ps = [q.v for q in qs.values()]; sc = [q.ls for q in qs.values()]
    opt = torch.optim.Adam([{"params": ps, "lr": lr * 10}, {"params": sc, "lr": lr / 10}], betas=(0.9, 0.95)); t0 = time.time(); rng = random.Random(9)
    held = [batch(s, calibration(s, 8, seed), 7000 + seed) for seed in (501, 502, 503)]
    if part == "vocoder":
        with torch.no_grad():
            for b in held:
                b["wav"] = s.vocoder(latent=b["xs"][-1] * b["lm"]).reshape(len(b["ids"]), -1)

    def check():
        with torch.no_grad():
            on(True); r = float(sum(damage(s, part, b) for b in held) / len(held)); on(False); return r

    def on(yes):
        m.override.clear(); m.override.update(qs if yes else {})
    first = best = check(); keep = {n: (q.v.detach().clone(), q.ls.detach().clone()) for n, q in qs.items()}
    for st in range(steps):
        rs = sorted(rng.sample(rows, bs * 4), key=lambda r: len(r["spoken"]))[(st % 4) * bs:][:bs]
        b = batch(s, rs, rng.randrange(1 << 28))
        if part == "vocoder":
            with torch.no_grad():
                b["wav"] = s.vocoder(latent=b["xs"][-1] * b["lm"]).reshape(bs, -1)
        on(True); l = damage(s, part, b); l.backward(); on(False)
        for g in opt.param_groups:
            g["lr"] = g.setdefault("base", g["lr"]) * (0.02 + 0.98 * (1 - st / steps))
        opt.step(); opt.zero_grad(set_to_none=True)
        if torch.cuda.memory_reserved() > 10e9:
            torch.cuda.empty_cache()
        if (st + 1) % 50 == 0 or st + 1 == steps:
            d = check()
            if d < best:
                best = d; keep = {n: (q.v.detach().clone(), q.ls.detach().clone()) for n, q in qs.items()}
            print(f"{part} {st + 1}/{steps} held-out damage {d:.5f} (plain rounding {first:.5f}) {(time.time() - t0) / (st + 1):.2f} s/step", flush=True)
    for n, q in qs.items():
        q.v.data, q.ls.data = keep[n]
    return first, best


def write(module, qs, dst, drop=None):
    """The graph with packed weights: codes and fp16 scales, unpacked by constant nodes that the runtime folds when it loads."""
    m = onnx.ModelProto(); m.CopyFrom(module.model); g = m.graph; inits, nodes = [], []
    c = lambda n, v, t: inits.append(numpy_helper.from_array(np.array(v, t), n))
    if any(q.bits == 4 for q in qs.values()):
        c("__q_mask", 15, np.uint8); c("__q_shift", 4, np.uint8); c("__q_eight", 8.0, np.float32); c("__q_axis", [-1], np.int64)
    for t in g.initializer:
        n = t.name
        if n in qs:
            q = qs[n]; code = q.codes().cpu().numpy().astype(np.int8); s = q.scale().detach().cpu().numpy().astype(np.float16)
            c(n + "__s", s, np.float16); c(n + "__shape", list(q.shape), np.int64); C, ng, _ = code.shape; f = n + "__f"
            if q.bits == 4:
                u = (code + 8).astype(np.uint8); c(n + "__p", u[..., 0::2] | (u[..., 1::2] << 4), np.uint8); c(n + "__g", [C, ng, G], np.int64)
                nodes += [helper.make_node("BitwiseAnd", [n + "__p", "__q_mask"], [n + "__lo"]), helper.make_node("BitShift", [n + "__p", "__q_shift"], [n + "__hi"], direction="RIGHT"),
                          helper.make_node("Unsqueeze", [n + "__lo", "__q_axis"], [n + "__l1"]), helper.make_node("Unsqueeze", [n + "__hi", "__q_axis"], [n + "__h1"]),
                          helper.make_node("Concat", [n + "__l1", n + "__h1"], [n + "__c"], axis=-1), helper.make_node("Reshape", [n + "__c", n + "__g"], [n + "__cg"]),
                          helper.make_node("Cast", [n + "__cg"], [n + "__cf"], to=TensorProto.FLOAT), helper.make_node("Sub", [n + "__cf", "__q_eight"], [f])]
            else:
                c(n + "__p", code, np.int8); nodes.append(helper.make_node("Cast", [n + "__p"], [f], to=TensorProto.FLOAT))
            nodes += [helper.make_node("Cast", [n + "__s"], [n + "__sf"], to=TensorProto.FLOAT), helper.make_node("Mul", [f, n + "__sf"], [n + "__m"]), helper.make_node("Reshape", [n + "__m", n + "__shape"], [n])]
        elif n in module.key:
            w = getattr(module, module.key[n]).detach().cpu().numpy()
            if w.size >= 256 and np.abs(w).max() < 60000:
                c(n + "__h", w, np.float16); nodes.append(helper.make_node("Cast", [n + "__h"], [n], to=TensorProto.FLOAT))
            else:
                inits.append(numpy_helper.from_array(w, n))
        else:
            inits.append(t)
    del g.initializer[:]; g.initializer.extend(inits); old = list(g.node); del g.node[:]; g.node.extend(nodes + old); onnx.save(m, str(dst))


def prune_characters(s):
    """Only the characters this pack can be asked to say; the index file and both embedding tables shrink together."""
    ix = s.indexer; used = sorted({ix[c] for a, b in KEEP for c in range(a, b + 1) if c < len(ix) and ix[c] >= 0} | {0}); new = {o: i for i, o in enumerate(used)}
    space = new[ix[0x20]]
    for part in ("text_encoder", "duration_predictor"):
        m = getattr(s, part); n = next(n for n in m.key if n.endswith("char_embedder.weight")); k = m.key[n]
        setattr(m, k, torch.nn.Parameter(getattr(m, k).detach()[used], requires_grad=False))
    s.indexer = [new.get(i, space) if i >= 0 else -1 for i in ix]; return len(used)


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("src"); ap.add_argument("out"); ap.add_argument("--mb", type=float, default=70); ap.add_argument("--learn", type=int, default=1500); ap.add_argument("--sens"); ap.add_argument("--lr", type=float, default=0, help="0: per graph"); ap.add_argument("--parts", default=",".join(GRAPHS), help="only these graphs; the others must already be in OUT_DIR")
    a = ap.parse_args(); out = Path(a.out); out.mkdir(parents=True, exist_ok=True); torch.manual_seed(0)
    s = Supertonic(a.src, STYLE).requires_grad_(False); print("characters kept:", prune_characters(s), flush=True); rows = calibration(s, 4000)
    if a.sens and Path(a.sens).exists():
        sens = json.loads(Path(a.sens).read_text())
    else:
        sens = sensitivity(s, rows)
        if a.sens:
            Path(a.sens).write_text(json.dumps(sens, indent=0))
    big = {(o["part"], o["name"]) for o in sens}
    fixed = sum(getattr(m, k).numel() * 2 for p in GRAPHS for m in [getattr(s, p)] for n, k in m.key.items() if (p, n) not in big) / 1e6 + 1.6
    bits, size = plan(sens, a.mb, fixed); old = out / "quantize.json"; report = {"target_mb": a.mb, "parts": json.loads(old.read_text())["parts"] if old.exists() else {}}
    print(f"planned size {size:.1f} MB; 4-bit matrices:", {p: f"{sum(b == 4 for (q, _), b in bits.items() if q == p)}/{sum(q == p for q, _ in bits)}" for p in GRAPHS}, flush=True)
    for part in a.parts.split(","):
        m = getattr(s, part); qs = torch.nn.ModuleDict(); names = [n for p, n in bits if p == part]
        d = {n: Rounded(getattr(m, m.key[n]), bits[part, n]).to(s.dev) for n in names}
        first, best = learn(s, part, d, rows, a.learn if part in ("vector_estimator", "vocoder") else a.learn // 2, {"vector_estimator": 4, "vocoder": 3}.get(part, 8), a.lr or LR.get(part, 3e-3)) if a.learn else (None, None)
        write(m, d, out / f"{part}.onnx"); torch.cuda.empty_cache()
        report["parts"][part] = {"mb": round((out / f"{part}.onnx").stat().st_size / 1e6, 2), "matrices_4bit": sum(q.bits == 4 for q in d.values()), "matrices_8bit": sum(q.bits == 8 for q in d.values()), "damage_plain": first, "damage_learned": best}
        print(part, report["parts"][part], flush=True)
    if a.parts != ",".join(GRAPHS):
        (out / "quantize.json").write_text(json.dumps(report, indent=1))
    (out / "unicode_indexer.json").write_text(json.dumps(s.indexer, separators=(",", ":"))); shutil.copy(BASE / "tts.json", out / "tts.json"); shutil.copy(STYLE, out / "friend_voice.json")
    report["total_mb"] = round(sum(f.stat().st_size for f in out.iterdir() if f.name != "quantize.json") / 1e6, 1); (out / "quantize.json").write_text(json.dumps(report, indent=1)); print("total", report["total_mb"], "MB", flush=True)


if __name__ == "__main__":
    main(); bye(0)
