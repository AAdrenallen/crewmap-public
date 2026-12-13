# Fills in emote voice lines from tools/voice/lines.json whose .m4a is missing, with the Piper voices credited in
# docs/ASSET-CREDITS.md (Hugging Face rhasspy/piper-voices) and the same mastering chain as build.mjs. Each line is
# synthesised a few ways and the take Whisper transcribes closest to the text is kept (short TTS lines often blur).
# Setup: pip install piper-tts faster-whisper; put <voice>.onnx + .onnx.json in VOICE_DIR; ffmpeg on PATH.
# Usage: python3 tools/voice/fill_missing.py <voice_dir> <work_dir>   (then add the files to emoteVoiceAssets.ts)
import difflib, json, os, re, subprocess, sys, wave

import numpy as np
from faster_whisper import WhisperModel
from piper import PiperVoice
from piper.config import SynthesisConfig

root = os.path.normpath(os.path.join(os.path.dirname(__file__), '..', '..'))
vdir, work = sys.argv[1], sys.argv[2]
os.makedirs(work, exist_ok=True)
lines = json.load(open(os.path.join(root, 'tools/voice/lines.json'), encoding='utf8'))
VOICES = {'en': 'en_US-norman-medium', 'fr': 'fr_FR-gilles-low', 'ru': 'ru_RU-denis-medium'}
MAX_S = 2.2
AAC = ['-ac', '1', '-c:a', 'aac', '-b:a', '32k', '-ar', '24000', '-movflags', '+faststart', '-map_metadata', '-1']
asr = WhisperModel('small', device='cpu', compute_type='int8')


def ff(args):
    subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', *args], check=True)


def heard(path, lang):
    pcm = subprocess.check_output(['ffmpeg', '-loglevel', 'error', '-i', path, '-f', 's16le', '-ac', '1', '-ar', '16000', '-'])
    segs, _ = asr.transcribe(np.frombuffer(pcm, np.int16).astype(np.float32) / 32768, language=lang, beam_size=5)
    return ''.join(s.text for s in segs).strip()


def norm(t):
    return re.sub(r'[^\w ]', '', t.lower().replace('ё', 'е')).strip()


def master(raw, tier, out):
    """build.mjs chain: trim silence, fit MAX_S, tier EQ + compression + loudness, fade out, mono AAC."""
    trim = raw + '.trim.wav'
    ff(['-i', raw, '-af', 'silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse', trim])
    dur = float(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', trim]))
    tempo = min(1.4, dur / (MAX_S - 0.12)) if dur > MAX_S - 0.12 else 1
    eq = ('highpass=f=120,equalizer=f=240:t=q:w=1.2:g=3,equalizer=f=3200:t=q:w=1.0:g=5.5,equalizer=f=6500:t=q:w=1.4:g=2.5' if tier == 1
          else 'highpass=f=100,equalizer=f=200:t=q:w=1.2:g=2,equalizer=f=2800:t=q:w=1.2:g=3')
    comp = 'acompressor=threshold=-22dB:ratio=4:attack=3:release=60:makeup=3' if tier == 1 else 'acompressor=threshold=-18dB:ratio=2.5:attack=6:release=80:makeup=1.5'
    loud = 'loudnorm=I=-13:TP=-1.0:LRA=5' if tier == 1 else 'loudnorm=I=-16:TP=-1.5:LRA=7'
    end = max(0.1, min(dur / tempo, MAX_S) - 0.06)
    chain = ','.join(([f'atempo={tempo:.3f}'] if tempo > 1.01 else []) + [eq, comp, loud, f'atrim=0:{MAX_S},afade=t=out:st={end:.3f}:d=0.06'])
    ff(['-i', trim, '-af', chain, *AAC, out])


for lang, name in VOICES.items():
    voice = None
    for preset, texts in lines[lang].items():
        for i, text in enumerate(texts):
            dest = os.path.join(root, f'apps/mobile/assets/emotes/voice/{lang}/{preset}-{i}.m4a')
            if os.path.exists(dest):
                continue
            voice = voice or PiperVoice.load(os.path.join(vdir, f'{name}.onnx'))
            base = 0.82 if i == 0 else 0.72  # tier 0 calm, tier 1 hype (faster)
            best = (-1.0, None, '')
            for k, (ls, ns) in enumerate((base + d, n) for d in (0, 0.08, 0.16, 0.24) for n in (0.5, 0.3, 0.667)):
                raw = os.path.join(work, f'{lang}-{preset}-{i}-{k}.wav')
                with wave.open(raw, 'wb') as w:
                    voice.synthesize_wav(text, w, syn_config=SynthesisConfig(length_scale=ls, noise_scale=ns))
                cand = raw[:-4] + '.m4a'
                master(raw, i, cand)
                got = heard(cand, lang)
                score = difflib.SequenceMatcher(None, norm(got), norm(text)).ratio()
                if score > best[0]:
                    best = (score, cand, got)
                if score >= 0.95:
                    break
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            subprocess.run(['cp', best[1], dest], check=True)
            print(f'{lang} {preset}-{i}: {best[0]:.2f} heard {best[2]!r}', flush=True)
