/**
 * D108 optional native capabilities, detected per function so a JS bundle on a dev client built before D108 falls
 * back (expo-sensors DeviceMotion for the IMU, expo-network for connectivity, no Wi-Fi place match) instead of
 * throwing. Pure: no react-native imports, so Vitest covers the source selection and the event mapping.
 */

export const NATIVE_CAPS = ['linearAccel', 'netCallback', 'wifiName'] as const;
export type NativeCap = (typeof NATIVE_CAPS)[number];
export type NativeCaps = Record<NativeCap, boolean>;

const fn = (n: object | null | undefined, k: string): boolean => !!n && typeof (n as Record<string, unknown>)[k] === 'function';

export function nativeCaps(n: object | null | undefined): NativeCaps {
  return {
    linearAccel: fn(n, 'imuStart') && fn(n, 'imuStop'),
    netCallback: fn(n, 'netStart') && fn(n, 'netStop') && fn(n, 'netCurrent'),
    wifiName: fn(n, 'wifiSsid'),
  };
}

export type ImuSourceKind = 'native' | 'expo';

/** The native stream when the binary has it and the phone has an accelerometer, else expo-sensors DeviceMotion. */
export function imuSourceKind(n: object | null | undefined, sensor: string | null | undefined): ImuSourceKind {
  return nativeCaps(n).linearAccel && !!sensor ? 'native' : 'expo';
}

/** One `onImu` batch (parallel arrays) → (t, magnitude) samples in order; malformed entries are dropped. */
export function imuSamples(b: { t?: number[] | null; m?: number[] | null }): [number, number][] {
  const t = b.t ?? [];
  const m = b.m ?? [];
  const out: [number, number][] = [];
  for (let i = 0; i < Math.min(t.length, m.length); i++) {
    const ti = t[i]!;
    const mi = m[i]!;
    if (Number.isFinite(ti) && Number.isFinite(mi) && mi >= 0) out.push([ti, mi]);
  }
  return out;
}

export interface NativeNetEvent {
  kind?: string;
  internet?: boolean;
  validated?: boolean;
  transport?: string;
  signal?: number;
}

export interface NetState {
  online: boolean;
  wifi: boolean;
  transport: string;
  validated: boolean;
  signal: number | null;
}

/**
 * Online = the default network has INTERNET and the OS validated it. `onAvailable` fires before validation, so a 1-bar
 * link that cannot reach anything yet stays offline until VALIDATED arrives (then the outbox flushes at once).
 */
export function netState(e: NativeNetEvent): NetState {
  const lost = e.kind === 'lost';
  const validated = !lost && e.validated === true;
  return {
    online: !lost && e.internet === true && validated,
    wifi: !lost && e.transport === 'wifi',
    transport: lost ? 'none' : (e.transport ?? 'none'),
    validated,
    signal: typeof e.signal === 'number' && Number.isFinite(e.signal) ? e.signal : null,
  };
}
