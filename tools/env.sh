# Source from the repo root (Git Bash / CI):  source tools/env.sh
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# A linked git worktree (worktree agents, tools/agent/land.sh) has no .tools/: use the main checkout's portable toolchain.
TROOT="$ROOT"
if [ ! -d "$ROOT/.tools/node" ]; then
  _common="$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"
  [ -n "$_common" ] && [ -d "$_common/../.tools/node" ] && TROOT="$(cd "$_common/.." && pwd)"
  unset _common
fi
if [ -d "$TROOT/.tools/node" ]; then
  # Windows tools (Gradle, Node) need Windows paths; keep PATH in POSIX form.
  WROOT="$ROOT"; WTROOT="$TROOT"
  command -v cygpath >/dev/null 2>&1 && WROOT="$(cygpath -m "$ROOT")" && WTROOT="$(cygpath -m "$TROOT")"
  export JAVA_HOME="$WTROOT/.tools/jdk17"
  export ANDROID_HOME="$WTROOT/.tools/android-sdk"
  export ANDROID_SDK_ROOT="$ANDROID_HOME"
  export GRADLE_USER_HOME="$WROOT/.cache/gradle"
  export npm_config_cache="$ROOT/.cache/npm"
  export pnpm_config_store_dir="$WTROOT/.cache/pnpm-store"
  export PNPM_HOME="$TROOT/.tools/pnpm"
  export COREPACK_HOME="$ROOT/.cache/corepack"
  # scrcpy (screen/audio capture) uses our adb via $ADB; its bundled adb is removed to avoid a second adb server.
  export ADB="$TROOT/.tools/android-sdk/platform-tools/adb.exe"
  export PATH="$TROOT/.tools/maestro/bin:$TROOT/.tools/scrcpy:$TROOT/.tools/node:$PNPM_HOME:$TROOT/.tools/jdk17/bin:$TROOT/.tools/android-sdk/platform-tools:$TROOT/.tools/android-sdk/cmdline-tools/latest/bin:$TROOT/.tools/android-sdk/emulator:$TROOT/.tools/blender:$PATH"
fi
