"""Batched Supertonic-3 on the GPU through onnx_torch, with the text rules of the official helper and of the app.
The app path (respelling, accent stripping, 5 steps, pace 0.96, 0.22 s tail) is apps/mobile/src/core/supertonic.ts."""
import json
import re
from pathlib import Path
from unicodedata import normalize

import numpy as np
import torch

from onnx_torch import OnnxModule

STEPS, SPEED, TAIL = 5, 0.96, 0.22  # the app's settings
SR = 44100
CHUNK = 512 * 6
LDIM = 144
BASE = Path("D:/Tools/CrewMap/.tools/voice/models/supertonic-3/onnx")


def clean(text):
    t = text
    for a, b in (("‐", "-"), ("–", "-"), ("‑", "-"), ("—", "-"), ("_", " "), ("[", " "), ("]", " "), ("|", " "), ("/", " "), ("#", " "), ("“", '"'), ("”", '"'), ("‘", "'"), ("’", "'"), ("´", "'"), ("`", "'")):
        t = t.replace(a, b)
    t = re.sub(r"\s+", " ", t).strip()
    return t if re.search(r"""[.!?;:,'")\]}…]$""", t) else t + "."


def tag(text, lang):
    """Text as the official helper feeds it: NFKD (accents become separate marks), wrapped in the language tag."""
    return f"<{lang}>{clean(normalize('NFKD', text))}</{lang}>"


class Supertonic(torch.nn.Module):
    def __init__(self, onnx_dir, style, device="cuda", parts=("duration_predictor", "text_encoder", "vector_estimator", "vocoder")):
        super().__init__()
        d = Path(onnx_dir)
        for p in parts:
            f = d / f"{p}.onnx"  # a training snapshot holds only what changed
            setattr(self, p, OnnxModule(f if f.exists() else BASE / f"{p}.onnx"))
        self.indexer = json.loads((d / "unicode_indexer.json").read_text())
        s = json.loads(Path(style).read_text())
        arr = lambda k: torch.tensor(np.array(s[k]["data"], np.float32).reshape(s[k]["dims"]))
        self.register_buffer("ttl", arr("style_ttl")); self.register_buffer("dp", arr("style_dp"))
        cfg = json.loads((d / "tts.json").read_text())
        assert cfg["ae"]["sample_rate"] == SR and cfg["ae"]["base_chunk_size"] * cfg["ttl"]["chunk_compress_factor"] == CHUNK
        self.to(device)

    @property
    def dev(self):
        return self.ttl.device

    def ids(self, tagged):
        n = -(-max(map(len, tagged)) // 16) * 16  # few distinct shapes: ROCm compiles kernels for each new one
        ids, mask = np.zeros((len(tagged), n), np.int64), np.zeros((len(tagged), 1, n), np.float32)
        for i, t in enumerate(tagged):
            v = [self.indexer[ord(c)] if ord(c) < len(self.indexer) else 0 for c in t]
            ids[i, : len(v)] = [max(0, x) for x in v]; mask[i, 0, : len(v)] = 1
        return torch.from_numpy(ids).to(self.dev), torch.from_numpy(mask).to(self.dev)

    def durations(self, ids, mask):
        return self.duration_predictor(text_ids=ids, style_dp=self.dp.expand(len(ids), -1, -1), text_mask=mask).reshape(-1)

    def embed(self, ids, mask):
        return self.text_encoder(text_ids=ids, style_ttl=self.ttl.expand(len(ids), -1, -1), text_mask=mask)

    def latent_len(self, seconds):
        return torch.clamp(((seconds * SR + CHUNK - 1) / CHUNK).floor().long(), min=1)

    def noise(self, lens, seeds):
        n = -(-int(lens.max()) // 8) * 8
        x = torch.zeros(len(lens), LDIM, n)
        for i, (l, s) in enumerate(zip(lens.tolist(), seeds)):
            x[i, :, :l] = torch.randn(LDIM, l, generator=torch.Generator().manual_seed(int(s)))
        m = (torch.arange(n)[None] < lens.cpu()[:, None]).float()[:, None]
        return x.to(self.dev), m.to(self.dev)

    def step(self, x, emb, tmask, lmask, i, steps=STEPS):
        b = len(x); f = lambda v: torch.full((b,), float(v), device=self.dev) if not torch.is_tensor(v) else v
        return self.vector_estimator(noisy_latent=x, text_emb=emb, style_ttl=self.ttl.expand(b, -1, -1), latent_mask=lmask, text_mask=tmask,
                                     current_step=f(i), total_step=f(steps))

    @torch.no_grad()
    def latents(self, tagged, seeds, steps=STEPS, speed=SPEED, dur=None):
        ids, mask = self.ids(tagged)
        dur = self.durations(ids, mask) / speed if dur is None else dur
        lens = self.latent_len(dur + TAIL)
        x, lm = self.noise(lens, seeds)
        emb = self.embed(ids, mask)
        for i in range(steps):
            x = self.step(x, emb, mask, lm, i, steps)
        return x, lens, dur

    @torch.no_grad()
    def say(self, tagged, seeds=None, batch=32, **k):
        """List of tagged texts -> list of float32 waves; batched by length."""
        seeds = seeds if seeds is not None else [49] * len(tagged)
        order = sorted(range(len(tagged)), key=lambda i: len(tagged[i]))
        out = [None] * len(tagged)
        for s in range(0, len(order), batch):
            ix = order[s: s + batch]
            x, lens, _ = self.latents([tagged[i] for i in ix], [seeds[i] for i in ix], **k)
            w = self.vocoder(latent=x).reshape(len(ix), -1).float().cpu().numpy()
            for j, i in enumerate(ix):
                out[i] = w[j, : int(lens[j]) * CHUNK]
        return out
