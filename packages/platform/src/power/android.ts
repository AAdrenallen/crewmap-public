import * as Battery from 'expo-battery';
import * as Network from 'expo-network';
import type { NetworkChange, PowerService } from '../contracts';
import { native } from '../native';
import { nativeCaps, netState } from '../nativeCaps';

/** D108 ConnectivityManager callback, shared by every `onNetwork` subscriber and registered only while one exists. */
const netSubs = new Set<(n: NetworkChange) => void>();
let netSub: { remove(): void } | null = null;

function nativeOnNetwork(cb: (n: NetworkChange) => void): (() => void) | null {
  if (!nativeCaps(native).netCallback) return null;
  if (!netSub) {
    try {
      const sub = native.addListener('onNetwork', (e) => {
        const s = netState(e);
        for (const f of [...netSubs]) f({ online: s.online, transport: s.transport, validated: s.validated, signal: s.signal });
      });
      if (!native.netStart!()) {
        sub.remove();
        return null;
      }
      netSub = sub;
    } catch {
      return null;
    }
  }
  netSubs.add(cb);
  return () => {
    netSubs.delete(cb);
    if (netSubs.size || !netSub) return;
    netSub.remove();
    netSub = null;
    try {
      native.netStop?.();
    } catch {
      // Module already torn down.
    }
  };
}

const toBatteryPct = (level: number): number | null =>
  level < 0 || !Number.isFinite(level) ? null : Math.max(0, Math.min(100, Math.round(level * 100)));

export const androidPower: PowerService = {
  isIgnoringBatteryOptimizations: () => native.isIgnoringBatteryOptimizations(),
  requestIgnoreBatteryOptimizations: () => native.requestIgnoreBatteryOptimizations(),
  openOemBatterySettings: () => native.openAppBatterySettings(),
  device: () => native.deviceInfo(),
  battery: async () => {
    const [level, state] = await Promise.all([Battery.getBatteryLevelAsync(), Battery.getBatteryStateAsync()]);
    return {
      level: toBatteryPct(level),
      charging: state === Battery.BatteryState.CHARGING || state === Battery.BatteryState.FULL,
    };
  },
  onBattery: (cb) => {
    let alive = true;
    let cur: { level: number | null; charging: boolean } = { level: null, charging: false };
    let levelSet = false;
    let stateSet = false;
    const emit = () => {
      if (alive && levelSet && stateSet) cb(cur);
    };
    void androidPower.battery().then(
      (b) => {
        if (!alive) return;
        cur = { level: levelSet ? cur.level : b.level, charging: stateSet ? cur.charging : b.charging };
        levelSet = true;
        stateSet = true;
      },
      () => undefined,
    );
    const a = Battery.addBatteryLevelListener(({ batteryLevel }) => {
      cur = { ...cur, level: toBatteryPct(batteryLevel) };
      levelSet = true;
      emit();
    });
    const b = Battery.addBatteryStateListener(({ batteryState }) => {
      cur = { ...cur, charging: batteryState === Battery.BatteryState.CHARGING || batteryState === Battery.BatteryState.FULL };
      stateSet = true;
      emit();
    });
    return () => {
      alive = false;
      a.remove();
      b.remove();
    };
  },
  powerSave: () => Battery.isLowPowerModeEnabledAsync().catch(() => false),
  network: async () => {
    const s = await Network.getNetworkStateAsync();
    return { online: s.isConnected === true && s.isInternetReachable !== false, wifi: s.type === Network.NetworkStateType.WIFI };
  },
  onNetwork: (cb) => {
    // D108: the OS default-network callback (validated edge, instant 1-bar recovery); old binaries keep expo-network.
    const off = nativeOnNetwork(cb);
    if (off) return off;
    const sub = Network.addNetworkStateListener((s) => cb({ online: s.isConnected === true && s.isInternetReachable !== false }));
    return () => sub.remove();
  },
};
