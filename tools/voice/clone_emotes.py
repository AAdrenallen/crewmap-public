"""Renders emote voice lines in the user's own calm/hype voice with Chatterbox (voice cloning).
Run with the Road Redemption voice venv (see docs/EMOTE-VOICES.md):
  <RR>/RRMod_Voices/.venv/Scripts/python.exe tools/voice/clone_emotes.py [--cpu] [--force] [preset ...]
Writes tools/voice/recordings/<lang>/<preset>-<0|1>.wav (0 = calm ref, 1 = hype ref); tools/voice/build.mjs masters them."""
import json, os, re, sys, warnings
warnings.filterwarnings("ignore")
HERE = os.path.dirname(os.path.abspath(__file__))
RR = os.environ.get("RR_VOICES", r"D:\SteamLibrary\steamapps\common\RoadRedemption\RRMod_Voices")
sys.path.insert(0, RR)
os.environ.setdefault("HF_HOME", os.path.join(RR, "cache", "huggingface"))
DL = os.path.expanduser("~/Downloads")
REFS = [os.path.join(DL, "Calm_Voice_protected_v2.wav"), os.path.join(DL, "Hype_voice_protected_v2.wav")]
# (exaggeration, cfg_weight): hype is more dramatic, per Chatterbox tips.
TIER = [(0.5, 0.5), (0.8, 0.35)]
NEW = ["thinkingOfYou", "imHere", "needRide", "welcomeHome", "chargeUp", "driveSafe", "thanks", "snowball", "sleigh", "cocoa"]
args = sys.argv[1:]
force = "--force" in args
LANGS = next((a[8:].split(",") for a in args if a.startswith("--langs=")), ["en", "fr", "ru"])
only = [a for a in args if not a.startswith("--")]
lines = json.load(open(os.path.join(HERE, "lines.json"), encoding="utf-8"))
presets = only or NEW

# load_safetensors workaround from make_sigma_voices.py (AMD torch crashes in the native reader).
import importlib.util
src = open(os.path.join(RR, "make_sigma_voices.py"), encoding="utf-8").read().split("from chatterbox.tts import")[0]
exec(compile(src, "sigma_prelude", "exec"))
import numpy as np, soundfile as sf, torch
device = "cpu" if "--cpu" in args else ("cuda" if torch.cuda.is_available() else "cpu")
print("device", device)
from chatterbox.tts import ChatterboxTTS
from chatterbox.mtl_tts import ChatterboxMultilingualTTS
models = {"en": ChatterboxTTS.from_pretrained(device=device) if "en" in LANGS else None, "mtl": None}

def mtl():
    if models["mtl"] is None:
        models["mtl"] = ChatterboxMultilingualTTS.from_pretrained(device=device)
    return models["mtl"]

def trimmed_s(a, sr):
    v = np.where(np.abs(a) > 0.02 * (np.abs(a).max() + 1e-9))[0]
    return (v[-1] - v[0]) / sr if len(v) else 0

def ok(text, a, sr):
    s = trimmed_s(a, sr)
    return 0.4 < s <= 1.9 and 0.8 <= len(text.split()) / s <= 4.5

for lang in LANGS:
    out = os.path.join(HERE, "recordings", lang); os.makedirs(out, exist_ok=True)
    for p in presets:
        for i, text in enumerate(lines[lang][p]):
            dest = os.path.join(out, f"{p}-{i}.wav")
            if os.path.exists(dest) and not force: continue
            exg, cfg = TIER[i]
            best = None
            for _ in range(6):
                if lang == "en":
                    m = models["en"]; m.prepare_conditionals(REFS[i], exaggeration=exg)
                    wav = m.generate(text, exaggeration=exg, cfg_weight=cfg, temperature=0.7)
                else:
                    m = mtl()
                    wav = m.generate(text, language_id=lang, audio_prompt_path=REFS[i], exaggeration=exg, cfg_weight=cfg, temperature=0.7)
                a = wav.squeeze(0).detach().cpu().numpy().astype(np.float32)
                if best is None or trimmed_s(a, m.sr) < trimmed_s(best, m.sr): best = a
                if ok(text, a, m.sr): break
            sf.write(dest, best, m.sr)
            print("wrote", lang, p, i, f"{len(best)/m.sr:.2f}s", flush=True)
