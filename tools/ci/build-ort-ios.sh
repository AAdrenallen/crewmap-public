#!/usr/bin/env bash
# Builds the slim ONNX Runtime for iPhones on a macOS runner: only the operators in tools/voice/ort/required_ops.config,
# no Microsoft telemetry (D156). About 30-60 min, so CI caches the result; fetch-ort-ios-pod.sh uses it when it is there.
#   bash tools/ci/build-ort-ios.sh OUT_DIR      -> OUT_DIR/onnxruntime.xcframework + OUT_DIR/LICENSE
# CoreML stays (the native module links it); XNNPACK and KleidiAI are left out as on Android.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="${1:?usage: build-ort-ios.sh OUT_DIR}"; mkdir -p "$OUT"; OUT="$(cd "$OUT" && pwd)"
[ -d "$OUT/onnxruntime.xcframework" ] && { echo "slim engine already there: $OUT"; exit 0; }
VER="$(node -p "require('$ROOT/tools/voice/ort/required_ops.json').ort")"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
curl -fsSL "https://github.com/microsoft/onnxruntime/archive/refs/tags/v$VER.tar.gz" | tar xz -C "$TMP"
SRC="$TMP/onnxruntime-$VER"
python3 -m venv "$TMP/py"; "$TMP/py/bin/pip" -q install flatbuffers numpy packaging setuptools
cat > "$TMP/settings.json" <<'JSON'
{
  "build_osx_archs": { "iphoneos": ["arm64"] },
  "build_params": {
    "base": ["--parallel", "--build_apple_framework", "--use_coreml", "--skip_tests", "--skip_submodule_sync", "--no_kleidiai", "--no_telemetry",
      "--disable_ml_ops", "--disable_generation_ops", "--cmake_extra_defines=onnxruntime_BUILD_UNIT_TESTS=OFF", "--cmake_extra_defines=CMAKE_POLICY_VERSION_MINIMUM=3.5"],
    "iphoneos": ["--ios", "--use_xcode", "--apple_deploy_target=15.1"]
  }
}
JSON
PATH="$TMP/py/bin:$PATH" python3 "$SRC/tools/ci_build/github/apple/build_apple_framework.py" --config MinSizeRel --build_dir "$TMP/b" \
  --include_ops_by_config "$ROOT/tools/voice/ort/required_ops.config" "$TMP/settings.json"
X="$(find "$TMP/b" -name onnxruntime.xcframework -type d | head -1)"
[ -n "$X" ] || { echo "no xcframework produced" >&2; exit 1; }
cp -R "$X" "$OUT/"; cp "$SRC/LICENSE" "$OUT/LICENSE"; cp "$ROOT/tools/voice/ort/required_ops.config" "$OUT/"
echo "slim engine: $(find "$OUT/onnxruntime.xcframework" -name onnxruntime -type f -exec ls -l {} \; | awk '{print $5}') bytes (static library, before the app links it)"
