import { AppState } from 'react-native';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import type { ScreenService } from '../contracts';

const TAG = 'crewmap-nav';

export const iosScreen: ScreenService = {
  current: () => {
    const interactive = AppState.currentState === 'active';
    return { interactive, locked: !interactive };
  },
  onChange: (cb) => {
    const sub = AppState.addEventListener('change', (state) => {
      cb({ kind: state === 'active' ? 'screenOn' : 'screenOff', t: Date.now() });
    });
    return () => sub.remove();
  },
  setKeepAwake: (on) => {
    if (on) void activateKeepAwakeAsync(TAG).catch(() => undefined);
    else void deactivateKeepAwake(TAG).catch(() => undefined);
  },
};
