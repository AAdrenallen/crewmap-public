import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { AccessibilityInfo } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { t } from '@crewmap/shared/i18n';
import { Toast } from './kit';
import { succeeded } from './succeeded';

const SHOW_MS = 3_000;

export interface Notice {
  /** Render last, inside the screen's full-height view. */
  notice: ReactElement | null;
  show(message: string, tone?: 'neutral' | 'danger'): void;
  /** Runs an action; when it fails, says so (`failed`, else a general message). Resolves to whether it worked. */
  attempt(run: () => unknown, failed?: string): Promise<boolean>;
}

/**
 * The short message at the bottom of a screen (D159): the result of a tap that would otherwise pass in silence.
 * Form sheets with several heights use 'top': Android lays them out at full height, so their bottom starts off screen.
 */
export function useNotice(at: 'bottom' | 'top' = 'bottom'): Notice {
  const insets = useSafeAreaInsets();
  const [cur, setCur] = useState<{ message: string; tone: 'neutral' | 'danger' } | null>(null);
  useEffect(() => {
    if (!cur) return;
    const timer = setTimeout(() => setCur(null), SHOW_MS);
    return () => clearTimeout(timer);
  }, [cur]);
  const show = useCallback((message: string, tone: 'neutral' | 'danger' = 'neutral') => {
    setCur({ message, tone });
    AccessibilityInfo.announceForAccessibility(message);
  }, []);
  const attempt = useCallback(
    async (run: () => unknown, failed?: string) => {
      const ok = await succeeded(run);
      if (!ok) show(failed ?? t('err.title'), 'danger');
      return ok;
    },
    [show],
  );
  const notice = cur ? (
    <Toast testID="notice" message={cur.message} tone={cur.tone} icon={cur.tone === 'danger' ? 'alert' : 'check'} style={{ position: 'absolute', left: 16, right: 16, ...(at === 'top' ? { top: 16 } : { bottom: insets.bottom + 20 }) }} />
  ) : null;
  return { notice, show, attempt };
}
