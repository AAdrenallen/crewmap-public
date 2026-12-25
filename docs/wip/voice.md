# WIP: slimmer voice engine, better street names, smaller pack

Lab: `.tools/voice` (git-ignored; rebuild with `bash tools/voice/distill/setup.sh`). `source .tools/voice/env.sh` gives `$PY`.

## What is on disk (`.tools/voice`)
- `venv` (student, judges), `venv-teacher` (qwen-tts 0.1.1, voxcpm 2.0.3), `ort/onnxruntime-1.32.0` (source), `ort/b2` (engine build), `ort/libonnxruntime.so` (result).
- `models/`: supertonic-3 (full precision, rev 3cadd1ee), Qwen3-TTS-12Hz-1.7B-Base, VoxCPM2, whisper-large-v3, wav2vec2-lv-60-espeak-cv-ft, spkrec-ecapa-voxceleb. All complete.
- `data/osm/*.json`: street names of 19 cities. `data/lines/{train,test}.jsonl`: guidance lines made from them. `runs/`: results and logs.
- qemu for the engine test: `~/qemu/x/usr/bin/qemu-aarch64-static` in WSL.

## Done
- GPU: AMD PyTorch 2.9.1+rocm7.2.1 on Windows, no WSL and no admin rights. bf16 matmul 118 TFLOPS on the RX 9070 XT.
- Trainable student: `tools/voice/distill/onnx_torch.py` runs the four published ONNX graphs in PyTorch node by node and
  writes weights back into the same graph. Max difference to ONNX Runtime 3e-5.
- Names: OpenStreetMap, 19 cities (`fetch_names.py`), test names split off by the core of the name (`make_lines.py`).
- Engine: ORT 1.32.0, 36.3 MB -> 10.0 MB (`tools/voice/ort/build-android.sh`, build folder `ORT_OUT=.tools/voice/ort/b2`).
  Test on emulated ARM64: `tools/voice/ort/test-engine.sh`.
- The official Android runtime 1.32.0 (what the app ships today through `latest.integration`) has Microsoft telemetry
  compiled in and on by default. Its Java uploader is not in our APK, so nothing shows that it can send. Ours is built without it.

- KleidiAI is left out: with it the published INT8 models were 40-48 % off on an emulated CPU with SME (right without SME). qemu or
  KleidiAI may be at fault; the official runtime the app ships today has the same path, so newest phones are a device check.

- Teacher: Qwen3-TTS-1.7B (better than the student in all three languages, 5x real time). Details and rejected ideas: D156.
- Baseline (Whisper judge, 100 test names each, phoneme error of the name): today's app path en 9.3 %, French names in English 13.1 %; today's pack fr 8.3 %, ru 6.1 %.

## Pipeline (`tools/voice/distill`, every step resumes)
1. `teacher.py qwen names.jsonl` -> `data/teach/take1` (11 500 names), 2. `prep.py labels`, 3. second takes where teacher and rules differ,
4. `takes.py` picks the best take per line, 5. `distill.py` trains. All chained in `run.sh`.
- **Continue after a stop:** `bash tools/voice/distill/run.sh` (log: `.tools/voice/runs/run.log`; pause: create `.tools/voice/runs/student1/STOP`).
- No Gradle, CMake or engine build until the coordinator says so; then at most 4 jobs.

- 2026-12-22: the first take selection broke at line 4,608 (GPU returned noise; now detected). Trained to step 9,423 on the 3,837 good lines, then
  paused; the spoiled takes are made again and the same run continues to 18,000. `runs/student1/at9423.pt` is the checkpoint before that.
- Dev scores (teaching recogniser, phoneme error of unseen names) published -> step 8,000: en<fr 48 -> 22, ru<fr 40 -> 23, fr<en 39 -> 28, ru<en 28 -> 18,
  fr<fr 14.8 -> 11.4, en<en 11.2 -> 10.3, ru<ru 21.3 -> 21.6 (`a<b` = line in a, name in b).

## Ready and waiting for the student
- App: packs with languages (`packages/shared/src/voicePackList.ts`), French and Russian behind the same setting, phone speed test (`tools/device/voice-bench.sh`).
- `quantize.py` (sensitivity in `runs/sens.json`; 70 MB plan), `evaluate.py`, `release_pack.py` (gate per language, licence, checksums, publish command), `ab.py` (WAV pairs).
- iOS engine: `tools/ci/build-ort-ios.sh`, never run on a Mac.

## State 2026-12-22
- Training done (18,000 steps, `runs/student1/step018000`). Packs: `runs/q70`, `runs/q100` (taught encoder for all lines: rejected), `runs/q-final` (79 MB)
  and `runs/q-final100` (109 MB) with two encoders: names better, ordinary guidance not proven unharmed. Numbers: D156.
- Results: `runs/final` (Whisper, GPU), `runs/w-test` (Whisper names + its CPU plain lines), `runs/cpu-test`, `runs/cpu-guide2` (Parakeet), `runs/gate.txt`.
- Not run: Whisper on plain guidance for the 109 MB pack (stopped, PC short of memory; Parakeet had already failed it).
- WAV pairs of the 79 MB pack: main checkout `.cache/voice-ab`.

## Next (needs the GPU, ask first)
1. Add ordinary guidance to the taught lines (fresh sentences, not `guide*.jsonl` or `plain.jsonl`), target = the published voice, about a quarter of each batch; continue from step 18,000.
2. `quantize.py`, then `cpu_eval.py`, `join_whisper.py`, `release_pack.py` with new held-out plain lines: the present ones have been looked at several times.
3. If a language passes: list the pack in `voicePackList.ts`, run `required_ops.py` with it, `ab.py`, `pnpm verify`.
