#!/usr/bin/env node
// Maestro watchdog (run by run-maestro.sh next to each Maestro invocation): streams a filtered logcat, polls the
// foreground activity and app pid every ~3 s, and tails maestro.log. On a fatal condition it writes
// "<kind>\t<reason>" + the matching lines to --out and exits; run-maestro.sh then kills Maestro, self-heals by kind
// and retries the flow once. No screenshots or UI dumps: activity names identify the dev launcher / dev menu.
// Network and Mapbox tile errors are environmental (the network precheck warns) and never fatal.
//   node maestro-watchdog.mjs --out <file> --maestro-log <file> [--app app.crewmap] [--interval 3000]
import { spawn, execFile } from 'node:child_process';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Kinds: maestro (driver died), bundle (Metro/JS load), crash (process/native/JS fatal), launcher (app left foreground),
// locked (lock screen / screen off: every later step would fail on the keyguard instead of the app).
const LOG_RULES = [
  [/DeviceServerDied|io\.grpc\.StatusRuntimeException: UNAVAILABLE/, 'maestro', 'Maestro device server died'],
  [/Unable to load script/, 'bundle', 'Unable to load script (Metro bundle)'],
  [/Could not connect to development server/, 'bundle', 'Could not connect to development server'],
  [/FATAL EXCEPTION/, 'crash', 'FATAL EXCEPTION'],
  [/Invariant Violation/, 'crash', 'JS Invariant Violation'],
  [/RedBox|redbox/, 'crash', 'React Native red box'],
  [/ReactNativeJS.*(Render Error|Unhandled JS Exception|TypeError:|ReferenceError:)/, 'crash', 'JS render error'],
];
// Never fatal even when a rule above matches the same line.
const BENIGN = /mapbox|tile|HttpRequest|SocketTimeout|UnknownHost|ENOTFOUND|Network request failed|ECONNRESET|timed out/i;

/** Returns true if an AndroidRuntime `Process: <pkg>, PID: ...` line belongs to `app` (ignores 3rd-party background apps). */
export function isAppProcessLine(line, app = 'app.crewmap') {
  const m = /\bProcess:\s*([^\s,]+)/.exec(line);
  return m ? m[1] === app || m[1].startsWith(`${app}:`) : false;
}

/** Classifies one log line: { kind, reason } or null. */
export function classifyLine(line) {
  if (BENIGN.test(line)) return null;
  for (const [re, kind, reason] of LOG_RULES) if (re.test(line)) return { kind, reason };
  return null;
}

/** Classifies `dumpsys activity activities` topResumedActivity line for app `app`. */
export function classifyTop(top, app) {
  if (!top) return null;
  if (/DevLauncherActivity|devlauncher/i.test(top)) return { kind: 'bundle', reason: 'dev launcher screen in front' };
  if (/DevMenu|devmenu/i.test(top)) return { kind: 'bundle', reason: 'dev menu in front' };
  if (top.includes(app + '/')) return null;
  if (/launcher/i.test(top)) return { kind: 'launcher', reason: 'foreground is the home launcher' };
  return null; // other apps (share sheet, settings) can be legitimate flow steps
}

/** Lock screen up (from `dumpsys window`): { kind: 'locked', reason } or null. */
export function classifyKeyguard(dump) {
  if (!dump) return null;
  if (/isKeyguardShowing=true|mDreamingLockscreen=true/.test(dump)) return { kind: 'locked', reason: 'phone lock screen is showing' };
  return null;
}

function main() {
  const arg = (k, d) => {
    const i = process.argv.indexOf(k);
    return i > 0 ? process.argv[i + 1] : d;
  };
  const out = arg('--out');
  const mlog = arg('--maestro-log');
  const app = arg('--app', 'app.crewmap');
  const interval = Number(arg('--interval', '3000'));
  const adb = process.env.ADB || 'adb';
  let done = false;
  const lc = spawn(adb, ['logcat', '-T', '1', '-v', 'brief', '*:W', 'ReactNativeJS:V', 'AndroidRuntime:E'], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const fire = (kind, reason, lines) => {
    if (done) return;
    done = true;
    writeFileSync(out, `${kind}\t${reason}\n${lines.join('\n')}\n`);
    lc.kill();
    process.exit(0);
  };
  let buf = '';
  let pendingFatal = null;
  lc.stdout.on('data', (d) => {
    buf += d;
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const l of lines) {
      if (pendingFatal) {
        if (/\bProcess:\s*/.test(l)) {
          if (isAppProcessLine(l, app)) fire('crash', 'FATAL EXCEPTION', [pendingFatal, l.trim()]);
          pendingFatal = null;
          continue;
        }
        // Any non-Process line clears a stale pending header so unrelated apps never trigger an abort.
        if (!/AndroidRuntime/.test(l)) pendingFatal = null;
      }
      const c = classifyLine(l);
      if (!c) continue;
      if (c.reason === 'FATAL EXCEPTION') {
        pendingFatal = l.trim();
        continue;
      }
      fire(c.kind, c.reason, [l.trim()]);
    }
  });
  let mlogPos = existsSync(mlog) ? readFileSync(mlog).length : 0;
  let sawPid = false;
  let gone = 0;
  let away = 0;
  let locked = 0;
  const sh = (cmd) =>
    new Promise((r) => execFile(adb, ['shell', cmd], { timeout: 5000 }, (e, so) => r(e ? null : String(so))));
  setInterval(async () => {
    if (existsSync(mlog)) {
      const all = readFileSync(mlog);
      const s = all.subarray(mlogPos).toString();
      mlogPos = all.length;
      for (const l of s.split('\n')) if (/DeviceServerDied/.test(l)) fire('maestro', 'Maestro device server died', [l]);
    }
    const top = await sh('dumpsys activity activities | grep topResumedActivity');
    const pid = await sh(`pidof ${app}`);
    if (top === null || pid === null) return; // adb hiccup: not evidence
    const kg = await sh('dumpsys window | grep -E "isKeyguardShowing=|mDreamingLockscreen="');
    const k = classifyKeyguard(kg);
    locked = k ? locked + 1 : kg === null ? locked : 0;
    if (k && locked >= 2) return fire(k.kind, k.reason, [kg.trim().replace(/\s+/g, ' ')]);
    const t = classifyTop(top.trim(), app);
    if (t && t.kind !== 'launcher') return fire(t.kind, t.reason, [top.trim()]);
    // launchApp stopApp/restarts briefly kill or background the app: require ~3 polls in a row.
    away = t ? away + 1 : 0;
    if (pid.trim()) {
      sawPid = true;
      gone = 0;
    } else if (sawPid) gone++;
    if (gone >= 3) return fire('crash', 'app process died', [top.trim()]);
    if (away >= 3) return fire('launcher', t.reason, [top.trim()]);
  }, interval);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
