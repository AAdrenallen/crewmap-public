#!/usr/bin/env bash
# Runs voice packs through the exact object files of the slim Android engine, on an emulated ARM64 processor (qemu in
# WSL, no root: `apt-get download qemu-user-static` unpacked in ~/qemu). Proves the operator list is complete and the
# numbers match the full runtime; says nothing about speed on a phone.
#   bash tools/voice/ort/test-engine.sh PACK_DIR [PACK_DIR ...]
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; source "$HERE/../../env.sh"
V="${CREWMAP_VOICE_HOME:-$TROOT/.tools/voice}"; source "$V/env.sh"
B="${ORT_OUT:-$V/ort/b2}/${ORT_CONFIG:-MinSizeRel}"; NINJA="$ANDROID_HOME/cmake/3.31.6/bin/ninja.exe"
VER="$(node -p "require('$(cygpath -m "$HERE")/required_ops.json').ort")"
cd "$B"; rm -f libonnxruntime.so; "$NINJA" -d keeprsp libonnxruntime.so >/dev/null
AR="$(ls "$ANDROID_HOME"/ndk/*/toolchains/llvm/prebuilt/*/bin/llvm-ar.exe | tail -1)"; mkdir -p stub; for l in log android dl; do "$AR" rc stub/lib$l.a; done
# The library's own link command, turned into a static test program.
"$NINJA" -t commands libonnxruntime.so | tail -1 | tr -d '\r' > link.txt
"$PY" -I - "$(cygpath -m "$HERE/engine_test.cc")" "$(cygpath -m "$V/ort/onnxruntime-$VER/include/onnxruntime/core/session")" <<'P'
import re, subprocess, sys
c = open("link.txt").read(); c = c[c.index("&& ") + 3:]
c = re.sub(r"-Xlinker --version-script=\S+|-shared|-Wl,-soname,\S+|-Wl,--pack-dyn-relocs=android| -s |-Xlinker --no-undefined|-Xlinker -rpath=\S+|-llog|-landroid", " ", c)
c = c.replace("-o libonnxruntime.so", f'-static -Lstub -fuse-ld=lld -std=c++20 -I"{sys.argv[2]}" "{sys.argv[1]}" -o engine_test').split(" && ")[0].rstrip('" ')
sys.exit(subprocess.run(c).returncode)
P
mapfile -t ARGS < <("$PY" "$(cygpath -m "$HERE/engine_cases.py")" "$(cygpath -m "$V/ort/cases")" "$@" | tr -d '\r')
W=(); for a in "${ARGS[@]}"; do W+=("$(echo "$a" | sed -E 's#\\#/#g; s#^([A-Za-z]):#/mnt/\L\1#')"); done
E_="$(cygpath -m "$B/engine_test" | sed -E 's#^([A-Za-z]):#/mnt/\L\1#')"
WSLENV=QCPU MSYS_NO_PATHCONV=1 wsl.exe -e bash -c 'q=$(command -v qemu-aarch64-static || find ~/qemu -name qemu-aarch64-static -type f | head -1); e=/tmp/engine_test; cp "$0" $e; chmod +x $e; for c in ${QCPU:-max neoverse-n2 cortex-a76 cortex-a53}; do echo "cpu $c"; "$q" -cpu $c $e "$@"; done' "$E_" "${W[@]}"
