import { useEffect } from 'react';
import { BackHandler } from 'react-native';
import { useIsFocused } from 'expo-router';

/** Android hardware/gesture back runs `close` only while this screen is the top focused screen. */
export function useBackClose(close: () => void): void {
  // useIsFocused, not navigation.isFocused() during render (stale value; React Navigation warns about it).
  const focused = useIsFocused();
  useEffect(() => {
    if (!focused) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      close();
      return true;
    });
    return () => sub.remove();
  }, [focused, close]);
}
