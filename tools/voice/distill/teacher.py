"""The big teacher says each street name in the name's own language; stops and resumes anywhere (one wav per line id).
The prompt voice is a stock Supertonic voice speaking synthetic text: no person's recording is involved.
Run (venv-teacher): python teacher.py qwen|vox LINES.jsonl OUT_DIR [--full] [--limit N]
--full says the whole line in the line's language instead of the name alone (used to compare teachers)."""
import argparse
import json
import os
import sys
import time
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
from bye import bye
import torchaudio.functional as AF

M = "D:/Tools/CrewMap/.tools/voice/models/"
PROMPT = {"en": "In two hundred metres, turn left, then keep right.", "fr": "Dans deux cents mètres, tournez à gauche, puis restez à droite.", "ru": "Через двести метров поверните налево, затем держитесь правее."}


class Qwen:
    batch = 16

    def __init__(self, prompts):
        from qwen_tts import Qwen3TTSModel
        self.m = Qwen3TTSModel.from_pretrained(M + "Qwen3-TTS-12Hz-1.7B-Base", device_map="cuda:0", dtype=torch.bfloat16, attn_implementation="sdpa")
        self.p = {l: self.m.create_voice_clone_prompt(ref_audio=str(prompts / f"{l}.wav"), ref_text=PROMPT[l]) for l in PROMPT}

    def say(self, texts, lang):
        w, sr = self.m.generate_voice_clone(text=texts, language=[{"en": "English", "fr": "French", "ru": "Russian"}[lang]] * len(texts), voice_clone_prompt=self.p[lang], max_new_tokens=160)
        return w, sr


class Vox:
    batch = 1

    def __init__(self, prompts):
        from voxcpm import VoxCPM
        self.d = prompts
        self.m = VoxCPM.from_pretrained(M + "VoxCPM2", load_denoiser=False, optimize=False)

    def say(self, texts, lang):
        return [self.m.generate(text=t, prompt_wav_path=str(self.d / f"{lang}.wav"), prompt_text=PROMPT[lang], cfg_value=2.0, inference_timesteps=10) for t in texts], self.m.tts_model.sample_rate


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("kind"); ap.add_argument("lines"); ap.add_argument("out"); ap.add_argument("--full", action="store_true"); ap.add_argument("--seed", type=int, default=0); ap.add_argument("--limit", type=int, default=0)
    a = ap.parse_args(); out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    jobs = {}
    for l in open(a.lines, encoding="utf-8"):
        r = json.loads(l)
        key, text, lang = (r["id"], r["spoken"], r["lang"]) if a.full else (r["key"], r["say"], r["nlang"])
        jobs.setdefault(lang, []).append((key, text))
    todo = {l: [j for j in (js[: a.limit] if a.limit else js) if not (out / f"{j[0]}.wav").exists()] for l, js in jobs.items()}
    left = sum(map(len, todo.values())); print("to say:", {l: len(v) for l, v in todo.items()}, flush=True)
    if not left:
        return
    t = (Qwen if a.kind == "qwen" else Vox)(Path(M).parent / "data/prompts")
    t0, secs, n = time.time(), 0.0, 0
    # languages take turns, so an interrupted run still covers all three
    chunks = {l: [v[i: i + 16] for i in range(0, len(v), 16)] for l, v in todo.items()}
    for k in range(max(map(len, chunks.values()), default=0)):
        for l, cs in chunks.items():
            if k >= len(cs):
                continue
            for i in range(0, len(cs[k]), t.batch):
                part = cs[k][i: i + t.batch]
                torch.manual_seed(a.seed + k)
                ws, sr = t.say([x for _, x in part], l)
                for (key, _), w in zip(part, ws):
                    w = np.asarray(w, np.float32).reshape(-1); secs += len(w) / sr; n += 1
                    tmp = out / f"{key}.part"
                    sf.write(tmp, AF.resample(torch.from_numpy(w.copy()), sr, 16000).numpy(), 16000, format="WAV", subtype="PCM_16"); tmp.replace(out / f"{key}.wav")
        el = time.time() - t0
        print(f"{n}/{left} said, {secs:.0f} s of audio, RTF {el / max(secs, 1e-6):.2f}, {el / max(n, 1) * (left - n) / 60:.0f} min left", flush=True)


if __name__ == "__main__":
    main(); bye(0)
