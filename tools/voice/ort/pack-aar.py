"""Packs the built engine like the official AAR (headers/ + jni/arm64-v8a/libonnxruntime.so) with the operator list it was built
from, byte-for-byte reproducible. Called by build-android.sh: python pack-aar.py ORT_DIR ORT_SOURCE REPO_ROOT"""
import hashlib
import json
import sys
import zipfile
from pathlib import Path

ort, src, root = map(Path, sys.argv[1:])
info = json.loads((root / "tools/voice/ort/required_ops.json").read_text())
cfg = (ort / "required_ops.config").read_bytes()
assert hashlib.sha256(cfg).hexdigest() == info["configSha256"], "engine built from another operator list: run build-android.sh again"
inc = src / "include/onnxruntime/core"
files = {f"headers/{p.name}": p.read_bytes() for p in sorted((inc / "session").glob("*")) if p.suffix in (".h", ".inc")}
files["headers/cpu_provider_factory.h"] = (inc / "providers/cpu/cpu_provider_factory.h").read_bytes()
files["jni/arm64-v8a/libonnxruntime.so"] = (ort / "libonnxruntime.so").read_bytes()
files["required_ops.config"] = cfg
files["LICENSE"] = (src / "LICENSE").read_bytes()
files["AndroidManifest.xml"] = b'<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="ai.onnxruntime.slim"/>\n'
out = root / f"apps/mobile/vendor/ort/onnxruntime-android-{info['ort']}-slim.aar"
out.parent.mkdir(parents=True, exist_ok=True)
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for n, b in files.items():
        z.writestr(zipfile.ZipInfo(n, (2020, 1, 1, 0, 0, 0)), b, zipfile.ZIP_DEFLATED, 9)
engine = files["jni/arm64-v8a/libonnxruntime.so"]
(out.parent / "slim.json").write_text(json.dumps({"file": out.name, "sha256": hashlib.sha256(out.read_bytes()).hexdigest(), "engineBytes": len(engine), "configSha256": info["configSha256"]}, indent=1) + "\n", newline="\n")
print(out, out.stat().st_size, "bytes, engine", len(files["jni/arm64-v8a/libonnxruntime.so"]))
