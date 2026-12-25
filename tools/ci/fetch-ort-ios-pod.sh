#!/usr/bin/env bash
set -euo pipefail

# download.onnxruntime.ai intermittently serves a mismatched *.azureedge.net TLS cert, breaking CocoaPods.
# Fetch the exact matching official Microsoft.ML.OnnxRuntime NuGet package over strict TLS instead
# and register it as a local :path pod matching onnxruntime-c.podspec.json.
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ORT_VER="$(node -p "require('$ROOT/node_modules/onnxruntime-react-native/package.json').version")"
IOS_DIR="$ROOT/apps/mobile/ios"
POD_DIR="$IOS_DIR/vendor/onnxruntime-c"
PODFILE="$IOS_DIR/Podfile"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# The slim engine (tools/ci/build-ort-ios.sh, D156) when CI built or cached it for this operator list; otherwise the official one.
SLIM="${ORT_IOS_SLIM_DIR:-$ROOT/.cache/ort-ios}"
rm -rf "$POD_DIR"
mkdir -p "$POD_DIR/Headers" "$TMP/pkg" "$TMP/xcf"
if [ -d "$SLIM/onnxruntime.xcframework" ] && cmp -s "$SLIM/required_ops.config" "$ROOT/tools/voice/ort/required_ops.config"; then
  ORT_VER="$(node -p "require('$ROOT/tools/voice/ort/required_ops.json').ort")"
  echo "Using the slim ONNX Runtime $ORT_VER from $SLIM"
  cp -R "$SLIM/onnxruntime.xcframework" "$TMP/xcf/"; mkdir -p "$TMP/pkg"; cp "$SLIM/LICENSE" "$TMP/pkg/LICENSE"
else
echo "Fetching official Microsoft.ML.OnnxRuntime $ORT_VER from api.nuget.org..."
curl -fsSL -o "$TMP/ort.nupkg" \
  "https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/${ORT_VER}/microsoft.ml.onnxruntime.${ORT_VER}.nupkg"

unzip -q "$TMP/ort.nupkg" "runtimes/ios/native/onnxruntime.xcframework.zip" "LICENSE" -d "$TMP/pkg"
unzip -q "$TMP/pkg/runtimes/ios/native/onnxruntime.xcframework.zip" -d "$TMP/xcf"
fi

if [ ! -d "$TMP/xcf/onnxruntime.xcframework" ]; then
  echo "onnxruntime.xcframework missing inside NuGet archive" >&2
  ls -la "$TMP/xcf" >&2
  exit 1
fi

cp -R "$TMP/xcf/onnxruntime.xcframework" "$POD_DIR/"
cp "$TMP/pkg/LICENSE" "$POD_DIR/LICENSE"
HEADERS_SRC="$(find "$POD_DIR/onnxruntime.xcframework" -path '*/ios-arm64/*.framework/Headers' -type d | head -n 1)"
if [ -z "$HEADERS_SRC" ]; then
  echo "ios-arm64 Headers directory missing inside onnxruntime.xcframework" >&2
  exit 1
fi
cp "$HEADERS_SRC"/*.h "$POD_DIR/Headers/"

# Check whether onnxruntime-c podspec exists for ORT_VER; write matching metadata with strict-TLS-free local source.
cat > "$POD_DIR/onnxruntime-c.podspec.json" <<JSON
{
  "name": "onnxruntime-c",
  "version": "${ORT_VER}",
  "authors": { "ONNX Runtime": "onnxruntime@microsoft.com" },
  "license": { "type": "MIT", "file": "LICENSE" },
  "homepage": "https://github.com/microsoft/onnxruntime",
  "source": { "http": "file:///dev/null" },
  "summary": "ONNX Runtime C/C++ Pod (vendored from official Microsoft.ML.OnnxRuntime NuGet ${ORT_VER})",
  "platforms": { "ios": "15.1", "osx": "14.0" },
  "vendored_frameworks": "onnxruntime.xcframework",
  "static_framework": true,
  "weak_frameworks": ["CoreML"],
  "source_files": "Headers/*.h",
  "preserve_paths": ["LICENSE"],
  "description": "A pod for the ONNX Runtime C/C++ library.",
  "libraries": "c++",
  "pod_target_xcconfig": {
    "OTHER_CPLUSPLUSFLAGS": "-fvisibility=hidden -fvisibility-inlines-hidden"
  }
}
JSON

node - "$PODFILE" <<'NODE'
const fs = require('node:fs');
const file = process.argv[2];
const src = fs.readFileSync(file, 'utf8');
if (src.includes("pod 'onnxruntime-c'")) process.exit(0);
const line = "  pod 'onnxruntime-c', :path => './vendor/onnxruntime-c'\n";
const next = src.includes("pod 'onnxruntime-react-native'")
  ? src.replace(/^([ \t]*pod 'onnxruntime-react-native')/m, `${line}$1`)
  : src.replace(/^(target .+ do\r?\n)/m, `$1${line}`);
if (next === src) {
  console.error('Could not inject onnxruntime-c local pod into Podfile');
  process.exit(1);
}
fs.writeFileSync(file, next);
NODE

echo "Prepared local onnxruntime-c $ORT_VER pod at $POD_DIR"
ls -la "$POD_DIR"
