"""Reference inputs and outputs for engine_test.cc: every model of a pack run by the full desktop ONNX Runtime.
Run: python engine_cases.py OUT_DIR PACK_DIR [PACK_DIR ...]   (prints "model case model case ...")"""
import json
import os
import struct
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort

ONLY = os.environ.get('ONLY', '')
rng = np.random.default_rng(1)
r = lambda *s: rng.standard_normal(s).astype(np.float32)


def feeds_for(d):
    """A real sentence in a real voice: integer models answer random input differently on every processor."""
    st = json.loads(next(p for p in (d / "friend_voice.json", d.parent / "voice_styles/M1.json") if p.exists()).read_text())
    style = {k: np.array(st[k]["data"], np.float32).reshape(st[k]["dims"]) for k in ("style_ttl", "style_dp")}
    ix = json.loads((d / "unicode_indexer.json").read_text()); ids = np.array([[max(0, ix[ord(c)]) for c in "<en>In 300 metres, turn left onto Yonge Street.</en>"]], np.int64)
    B, T, L = 1, ids.shape[1], 36
    one = lambda n: np.ones((B, 1, n), np.float32)
    return {
        "duration_predictor": dict(text_ids=ids, style_dp=style["style_dp"], text_mask=one(T)),
        "text_encoder": dict(text_ids=ids, style_ttl=style["style_ttl"], text_mask=one(T)),
        "vector_estimator": dict(noisy_latent=r(B, 144, L), text_emb=r(B, 256, T) * .5, style_ttl=style["style_ttl"], latent_mask=one(L), text_mask=one(T),
                                 current_step=np.array([2], np.float32), total_step=np.array([5], np.float32)),
        "vocoder": dict(latent=r(B, 144, L)),
    }


def put(f, name, a):
    n = name.encode()
    f.write(struct.pack("<I", len(n)) + n + struct.pack("<II", 7 if a.dtype == np.int64 else 1, a.ndim) + struct.pack(f"<{a.ndim}q", *a.shape) + a.tobytes())


out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True); args = []
for d in map(Path, sys.argv[2:]):
    for m, feeds in feeds_for(d).items():
        if ONLY and m not in ONLY.split(','):
            continue
        s = ort.InferenceSession(str(d / f"{m}.onnx"), providers=["CPUExecutionProvider"])
        name = s.get_outputs()[0].name; y = s.run([name], feeds)[0]; c = out / f"{d.name}-{m}.bin"
        with c.open("wb") as f:
            f.write(struct.pack("<I", len(feeds)))
            for k, v in feeds.items():
                put(f, k, v)
            put(f, name, y.astype(np.float32))
        args += [str(d / f"{m}.onnx"), str(c)]
print("\n".join(args))
