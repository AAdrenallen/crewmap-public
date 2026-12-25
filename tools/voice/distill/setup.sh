#!/usr/bin/env bash
# One-time setup of the voice lab in .tools/voice (git-ignored, ~25 GB): portable Python, AMD's PyTorch for the RX 9070 XT
# on Windows (no WSL, no admin rights), the teachers and the judges. Safe to run again: finished parts are kept.
set -euo pipefail
source "$(cd "$(dirname "$0")" && pwd)/../../env.sh"
V="${CREWMAP_VOICE_HOME:-$TROOT/.tools/voice}"; W="$(cygpath -m "$V")"; mkdir -p "$V"/{uv,dl/uv,models,data,runs}
R=https://repo.radeon.com/rocm/windows/rocm-rel-7.2.1
if [ ! -x "$V/uv/uv.exe" ]; then
  curl -sfL -o "$V/dl/uv/uv.zip" https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-pc-windows-msvc.zip; unzip -oq "$V/dl/uv/uv.zip" -d "$V/uv"
fi
cat > "$V/env.sh" <<ENV
V=$V; W=$W
export PATH="\$V/uv:\$PATH" UV_CACHE_DIR=\$W/uv-cache UV_PYTHON_INSTALL_DIR=\$W/python UV_PYTHON_PREFERENCE=only-managed UV_NO_CONFIG=1
export HF_HOME=\$W/hf HF_HUB_DISABLE_TELEMETRY=1 HF_HUB_DISABLE_SYMLINKS_WARNING=1 PYTHONUTF8=1 PYTHONIOENCODING=utf-8 TORCH_HOME=\$W/torch ORT_DISABLE_TELEMETRY=1
export MIOPEN_FIND_MODE=FAST MIOPEN_LOG_LEVEL=2   # the default times every kernel for every new shape: 10-20 s each
PY=\$W/venv/Scripts/python.exe
ENV
source "$V/env.sh"; uv python install 3.12 --no-bin
rocm() {  # AMD's wheels go through pip: uv refuses one of them over an entry point named "amdclang++"
  "$1" -m pip install -q --cache-dir "$W/pip-cache" --no-deps "$R/rocm_sdk_core-7.2.1-py3-none-win_amd64.whl" "$R/rocm_sdk_devel-7.2.1-py3-none-win_amd64.whl" \
    "$R/rocm_sdk_libraries_custom-7.2.1-py3-none-win_amd64.whl" "$R/rocm-7.2.1.tar.gz"
  "$1" -m pip install -q --cache-dir "$W/pip-cache" --no-deps --force-reinstall "$R/torch-2.9.1%2Brocm7.2.1-cp312-cp312-win_amd64.whl" "$R/torchaudio-2.9.1%2Brocm7.2.1-cp312-cp312-win_amd64.whl"
}
if [ ! -x "$V/venv/Scripts/python.exe" ]; then
  uv venv --python 3.12 "$W/venv"; uv pip install --python "$PY" pip setuptools wheel "numpy<2.4" onnx==1.19.1 onnxruntime==1.32.0 flatbuffers soundfile scipy librosa num2words \
    transformers==5.27.1 accelerate safetensors huggingface_hub speechbrain espeakng-loader phonemizer-fork torch==2.9.1 torchaudio==2.9.1
  rocm "$PY"
fi
T="$W/venv-teacher/Scripts/python.exe"
if [ ! -x "$V/venv-teacher/Scripts/python.exe" ]; then
  uv venv --python 3.12 "$W/venv-teacher"; uv pip install --python "$T" pip setuptools wheel "numpy<2.4" transformers==4.57.3 accelerate==1.12.0 librosa soundfile sox einops onnxruntime inflect addict \
    pydantic simplejson sortedcontainers tqdm huggingface-hub argbind safetensors wetext regex num2words torch==2.9.1 torchaudio==2.9.1
  rocm "$T"; "$T" -m pip install -q --no-deps qwen-tts==0.1.1 voxcpm==2.0.3
fi
"$PY" - <<'P'
from huggingface_hub import snapshot_download as d
import os
M = os.environ["UV_CACHE_DIR"].replace("uv-cache", "models/")
for r, p, rev in [("Supertone/supertonic-3", ["onnx/*", "LICENSE", "README.md", "voice_styles/*"], "3cadd1ee6394adea1bd021217a0e650ede09a323"), ("openai/whisper-large-v3", ["*.json", "*.txt", "model.safetensors"], None),
                  ("facebook/wav2vec2-lv-60-espeak-cv-ft", None, None), ("speechbrain/spkrec-ecapa-voxceleb", None, None), ("Qwen/Qwen3-TTS-12Hz-1.7B-Base", None, None), ("openbmb/VoxCPM2", None, None)]:
    d(r, local_dir=M + r.split("/")[1], allow_patterns=p, revision=rev)
P
"$PY" -c 'import torch; print("GPU:", torch.cuda.get_device_name(0) if torch.cuda.is_available() else "none")'
