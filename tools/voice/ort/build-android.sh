#!/usr/bin/env bash
# Builds the slim ONNX Runtime for Android arm64 (only the operators in required_ops.config) and packs it like the
# official AAR (headers + .so), which is all onnxruntime-react-native takes from it.
#   bash tools/voice/ort/build-android.sh            writes apps/mobile/vendor/ort/onnxruntime-android-<ver>-slim.aar
# Needs the portable toolchain (.tools: Android SDK/NDK/CMake, .tools/voice from tools/voice/distill/setup.sh).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
source "$ROOT/tools/env.sh"
VER="$(node -p "require('$(cygpath -m "$ROOT")/tools/voice/ort/required_ops.json').ort")"
V="${CREWMAP_VOICE_HOME:-$TROOT/.tools/voice}"; source "$V/env.sh"
SRC="$V/ort/onnxruntime-$VER"
if [ ! -d "$SRC" ]; then
  mkdir -p "$V/ort"; curl -sfL -o "$V/ort/$VER.tar.gz" "https://github.com/microsoft/onnxruntime/archive/refs/tags/v$VER.tar.gz"
  tar xzf "$V/ort/$VER.tar.gz" -C "$V/ort"
fi
CFG="${ORT_CONFIG:-MinSizeRel}"
OUT="${ORT_OUT:-$V/ort/b2}"   # short path: Windows limits paths to 260 characters
SDK="$ANDROID_HOME"; NDK="$(ls -d "$SDK"/ndk/* | tail -1)"; CM="$SDK/cmake/3.31.6/bin"
export PATH="$(cygpath -u "$CM"):$PATH"
cp "$ROOT/tools/voice/ort/required_ops.config" "$V/ort/required_ops.config"   # ORT resolves it from the build folder
# Not minimal_build: packs already on phones are .onnx, which a minimal build cannot open. Exceptions stay, so
# a broken pack is a JS error, not a crash. No XNNPACK/NNAPI/WebGPU: see D156. The official AAR has Microsoft telemetry on
# by default since 1.3x (docs/Privacy.md there); ours is compiled without it. No KleidiAI: with it, INT8 packs answered
# 40-48 % off on an emulated ARM CPU with SME (test-engine.sh); without it every ARM CPU takes the same tested kernels.
"$PY" "$(cygpath -m "$SRC")/tools/ci_build/build.py" --build_dir "$(cygpath -m "$OUT")" --config "$CFG" --parallel "${ORT_JOBS:-4}" \
  --android --android_abi arm64-v8a --android_api 24 --android_sdk_path "$SDK" --android_ndk_path "$NDK" \
  --cmake_generator Ninja --cmake_path "$CM/cmake.exe" --ctest_path "" --build_shared_lib --skip_tests --skip_submodule_sync \
  --include_ops_by_config "$(cygpath -m "$V/ort/required_ops.config")" --disable_ml_ops --disable_generation_ops --no_telemetry --no_kleidiai \
  --disable_rtti --disable_types sparsetensor optional float4 float8 --enable_lto \
  --cmake_extra_defines onnxruntime_BUILD_UNIT_TESTS=OFF onnxruntime_USE_KLEIDIAI=OFF "CMAKE_SHARED_LINKER_FLAGS=-Wl,--gc-sections -Wl,--icf=all -Wl,--pack-dyn-relocs=android -Wl,-z,max-page-size=16384" ${ORT_EXTRA:-}
SO="$OUT/$CFG/libonnxruntime.so"
STRIP="$(ls "$NDK"/toolchains/llvm/prebuilt/*/bin/llvm-strip.exe)"
cp "$SO" "$V/ort/libonnxruntime.so"; "$STRIP" --strip-unneeded "$V/ort/libonnxruntime.so"
ls -l "$V/ort/libonnxruntime.so"
"$PY" "$(cygpath -m "$ROOT/tools/voice/ort/pack-aar.py")" "$(cygpath -m "$V/ort")" "$(cygpath -m "$SRC")" "$(cygpath -m "$ROOT")"
