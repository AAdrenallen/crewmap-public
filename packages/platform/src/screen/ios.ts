import { AppState } from 'react-native';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import type { ScreenService } from '../contracts';
import { nativeIos } from '../nativeIos';

const TAG = 'crewmap-nav';

export const iosScreen: ScreenService = {
  current: () => {
    if (nativeIos?.getScreenState) {
      try {
        return nativeIos.getScreenState();
      } catch {
        // fall through to AppState
      }
    }
    const interactive = AppState.currentState === 'active';
    return { interactive, locked: !interactive };
  },
  onChange: (cb) => {
    if (nativeIos?.addListener) {
      const sub = nativeIos.addListener('onScreen', (e) => cb(e));
      return () => sub.remove();
    }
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
