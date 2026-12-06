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
    const a = Battery.addBatteryLevelListener(() => void iosPower.battery().then(cb));
    const b = Battery.addBatteryStateListener(() => void iosPower.battery().then(cb));
    return () => {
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
