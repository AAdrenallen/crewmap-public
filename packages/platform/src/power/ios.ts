import { Linking, Platform } from 'react-native';
import * as Battery from 'expo-battery';
import * as Network from 'expo-network';
import type { PowerService } from '../contracts';

export const iosPower: PowerService = {
  isIgnoringBatteryOptimizations: () => true,
  requestIgnoreBatteryOptimizations: () => true,
  openOemBatterySettings: () => {
    void Linking.openSettings();
    return true;
  },
  device: () => ({
    manufacturer: 'Apple',
    brand: 'Apple',
    model: 'iPhone',
    sdk: Number.parseInt(String(Platform.Version), 10) || 17,
    release: String(Platform.Version),
  }),
  battery: async () => {
    const [level, state] = await Promise.all([Battery.getBatteryLevelAsync(), Battery.getBatteryStateAsync()]);
    return {
      level: Math.max(0, Math.round(level * 100)),
      charging: state === Battery.BatteryState.CHARGING || state === Battery.BatteryState.FULL,
    };
  },
  onBattery: (cb) => {
    let alive = true;
    let cur = { level: 100, charging: false };
    let levelSet = false;
    let stateSet = false;
    const emit = () => {
      if (alive && levelSet && stateSet) cb(cur);
    };
    void iosPower.battery().then(
      (b) => {
        if (!alive) return;
        cur = { level: levelSet ? cur.level : b.level, charging: stateSet ? cur.charging : b.charging };
        levelSet = true;
        stateSet = true;
      },
      () => undefined,
    );
    const a = Battery.addBatteryLevelListener(({ batteryLevel }) => {
      cur = { ...cur, level: Math.max(0, Math.round(batteryLevel * 100)) };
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
    const sub = Network.addNetworkStateListener((s) => cb({ online: s.isConnected === true && s.isInternetReachable !== false }));
    return () => sub.remove();
  },
};
