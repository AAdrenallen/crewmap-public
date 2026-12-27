#!/usr/bin/env bash
# Links tools/voice/ort/engine_test.cc against an iOS onnxruntime.xcframework and runs it in the booted simulator on the
# cases listed in $RUNNER_TEMP/packs/args.txt.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
FW="$(find "${1:?xcframework}" -type d -name onnxruntime.framework -path '*simulator*' | head -1)"
[ -n "$FW" ] || { echo "no simulator slice in $1" >&2; exit 1; }
# The Android stubs at the top of the test (static link) must not replace dlopen and friends here.
grep -v '^extern "C"' "$ROOT/tools/voice/ort/engine_test.cc" > "$RUNNER_TEMP/engine_test.cc"
xcrun --sdk iphonesimulator clang++ -std=c++20 -target arm64-apple-ios15.1-simulator -I "$FW/Headers" \
  "$RUNNER_TEMP/engine_test.cc" "$FW/onnxruntime" -framework CoreML -framework Foundation -o "$RUNNER_TEMP/engine_test"
ARGS=(); while IFS= read -r l; do ARGS+=("$l"); done < "$RUNNER_TEMP/packs/args.txt"
xcrun simctl spawn booted "$RUNNER_TEMP/engine_test" "${ARGS[@]}"
