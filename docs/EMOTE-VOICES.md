# Emote voices: how they are made (knowledge file)

Read this before touching emote audio. Do not re-derive it.

## Why the first 8 sounded great and later ones did not
- Original 8 presets (getMeFood, areWeThereYet, whereAreYou, hurryUp, callMe, honkHonk, onMyWay, missYou) are the owner's
  own voice clips: `tools/voice/recordings/en/<preset>-<0|1>.wav`. `tools/voice/build.mjs` uses a recording when one exists.
- Anything without a recording falls back to Edge neural TTS (`msedge-tts`, then Piper). That is the "bad" voice.
- Fix: every preset gets a cloned clip in the owner's voice, so no preset ever hits the TTS fallback.

## Tiers (the code that picks them already exists)
- Index 0 = calm (regular taps), index 1 = hype/aggressive (rapid taps, hype emotes). File names `<preset>-0.m4a`, `-1.m4a`.
- References: `%USERPROFILE%\Downloads\Calm_Voice_protected_v2.wav` (calm, 11 s) and `Hype_voice_protected_v2.wav` (hype, 9.6 s).
  Newest audio pair in Downloads; if replaced, use the newest pair.

## Voice cloning tool
- Chatterbox (Resemble AI, MIT) in the Road Redemption mod: `D:\SteamLibrary\steamapps\common\RoadRedemption\RRMod_Voices`
  (`.venv`, weights cached in `cache/huggingface`; `make_sigma_voices.py` is its original driver). AMD torch (ROCm, RX 9070 XT)
  works; `--cpu` is the fallback. English uses `ChatterboxTTS`; fr/ru use `ChatterboxMultilingualTTS` (language_id).
- Render: `cd <RR>/RRMod_Voices && ./.venv/Scripts/python.exe D:/Tools/CrewMap/tools/voice/clone_emotes.py [--cpu] [--force] [preset...]`
  (default: the 10 later presets). Settings: calm exaggeration 0.5 / cfg 0.5, hype 0.8 / 0.35, 4 attempts with a words-per-second sanity check.
  Output: `tools/voice/recordings/<lang>/<preset>-<i>.wav`.
- Master + wire up: `source tools/env.sh && node tools/voice/build.mjs` (trims, EQ, compression, loudnorm, AAC, rewrites
  `apps/mobile/src/core/emoteVoiceAssets.ts`; do not edit that file by hand). Lines are in `tools/voice/lines.json`.
- Every preset needs its own clips: no aliasing (snowball/sleigh/cocoa used to alias honkHonk/onMyWay/thinkingOfYou).

## Adding an emote
1. Add the preset to `packages/shared/src/emotes.ts`, its en/fr/ru lines to `tools/voice/lines.json` (2 lines: calm, hype).
2. Add it to `NEW` in `clone_emotes.py` (or pass its name), render, run `build.mjs`.
3. Visuals live in `apps/mobile/src/ui/drive/EmoteOverlay.tsx`. No send cooldown (recipients mute per crewmate).
