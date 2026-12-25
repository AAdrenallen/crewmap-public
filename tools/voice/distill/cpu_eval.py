"""Second opinion without the GPU: packs speak as the phone does (ab.py) and nvidia/parakeet-tdt-0.6b-v3 (CC-BY-4.0, never
used for teaching) listens. Same measures as evaluate.py; speaker similarity against the published voice speaking English,
French and Russian separately, because the measure also reacts to the language spoken.
Run: python cpu_eval.py --lines A.jsonl,B.jsonl --out DIR NAME=PACK_DIR:MODE [...]     MODE as in evaluate.py, or whole (two-encoder pack reads the whole line with the taught one); finished systems are skipped"""
import os
os.environ["HIP_VISIBLE_DEVICES"] = os.environ["CUDA_VISIBLE_DEVICES"] = "-1"
import argparse
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import torch

from ab import Pack
from bye import bye
from evaluate import app_text, score, summary
from judge import M, to16k
from supertonic import tag

REF = {"en": ["Turn left in 200 metres.", "Continue straight for 5 kilometres.", "Your destination is on the right.", "Keep right, then merge.", "Speed camera ahead.", "At the roundabout, take the second exit."],
       "fr": ["Tournez à gauche dans 200 mètres.", "Continuez tout droit pendant 5 kilomètres.", "Votre destination est sur la droite.", "Restez à droite, puis insérez-vous.", "Radar devant vous.", "Au rond-point, prenez la deuxième sortie."],
       "ru": ["Через 200 метров поверните налево.", "Продолжайте прямо 5 километров.", "Место назначения справа.", "Держитесь правее, затем перестройтесь.", "Впереди камера.", "На круговом движении второй съезд."]}


class Parakeet:
    def __init__(self):
        import onnx_asr
        self.m = onnx_asr.load_model("nemo-parakeet-tdt-0.6b-v3", M + "parakeet-tdt-0.6b-v3-onnx", quantization="int8", providers=["CPUExecutionProvider"]); self.seen = {}

    def hear(self, waves, lang, sr=22050):
        out = []
        for w in waves:
            k = id(w)
            if k not in self.seen:
                self.seen[k] = self.m.recognize(to16k(w, sr).numpy(), sample_rate=16000) or ""
            out.append(self.seen[k])
        return out


class Speaker:
    def __init__(self):
        import torch.distributed as D
        if not hasattr(D, "ReduceOp"):
            D.ReduceOp = type("ReduceOp", (), {"SUM": 0, "AVG": 1, "MAX": 2, "MIN": 3})
        from speechbrain.inference.speaker import EncoderClassifier
        from speechbrain.utils.fetching import LocalStrategy
        d = M + "spkrec-ecapa-voxceleb"; self.m = EncoderClassifier.from_hparams(source=d, savedir=d, run_opts={"device": "cpu"}, local_strategy=LocalStrategy.COPY)

    @torch.no_grad()
    def embed(self, waves, sr):
        return torch.stack([torch.nn.functional.normalize(self.m.encode_batch(to16k(w, sr)[None]).reshape(-1), dim=0) for w in waves])


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("systems", nargs="+"); ap.add_argument("--lines", required=True); ap.add_argument("--out", required=True); a = ap.parse_args()
    torch.set_num_threads(4); out = Path(a.out); out.mkdir(parents=True, exist_ok=True); rows = [json.loads(l) for f in a.lines.split(",") for l in open(f, encoding="utf-8")]
    ear, spk = Parakeet(), Speaker(); base = Pack("D:/Tools/CrewMap/.cache/voice-hybrid"); refs = {}
    for l, ts in REF.items():
        e = spk.embed([np.asarray(base.say(tag(t, l)), np.float32) for t in ts], 22050).mean(0); refs[l] = e / e.norm()
    for s in a.systems:
        name, spec = s.split("=", 1); d, mode = spec.rsplit(":", 1); f = out / f"{name}.json"
        if f.exists():
            print(name, "already scored", flush=True); continue
        rs = [r for r in rows if mode != "app" or r["lang"] == "en"]; tx = app_text([r["text"] for r in rs]) if mode == "app" else [tag(r["text"], r["lang"]) for r in rs]
        p = Pack(d)
        with ThreadPoolExecutor(2) as ex:
            w = [np.asarray(x, np.float32) for x in ex.map(lambda x: p.say(x[0], None if x[1].get("plain") or mode == "app" else x[1]["name"], mode == "whole"), zip(tx, rs))]
        ear.seen = {}; res = score(rs, w, 22050, ear); e = spk.embed(w, 22050)
        for i, r in enumerate(res):
            r["sims"] = {l: round(float(e[i] @ v), 4) for l, v in refs.items()}; r["sim"] = r["sims"][r["lang"]]
        sm = summary(res); f.write_text(json.dumps({"spec": spec, "summary": sm, "rows": res}, ensure_ascii=False, indent=1), encoding="utf-8")
        for k, v in sm.items():
            print(f"{name:10s} {k:9s} {v}", flush=True)


if __name__ == "__main__":
    main(); bye(0)
