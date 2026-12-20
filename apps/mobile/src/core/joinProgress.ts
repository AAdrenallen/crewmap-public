import { create } from 'zustand';
import type { JoinPhase } from '@crewmap/p2p';
import { t } from '@crewmap/shared/i18n';
import { recordError } from './errorLog';

/** D137: the running join's last phase, shown on the join screen and onboarding instead of a bare spinner. */
export const useJoinProgress = create<{ phase: JoinPhase | null }>(() => ({ phase: null }));

export function noteJoinPhase(p: JoinPhase): void {
  useJoinProgress.setState({ phase: p });
  // Diagnostics log (Settings → Help → Diagnostics): every phase, so a stuck join can be read back from the phone.
  recordError('info', `join: ${p.phase}${p.phase === 'waiting' ? ` ${p.ok}/${p.total} relays, try ${p.tries}` : p.phase === 'refused' ? ` (${p.why})` : ''}`);
}

export function resetJoinProgress(): void {
  useJoinProgress.setState({ phase: null });
}

/** One line for the current phase (null = nothing to add under the spinner). */
export function joinPhaseText(p: JoinPhase | null): string | null {
  if (!p) return null;
  switch (p.phase) {
    case 'sending':
      return t('join.sending');
    case 'waiting':
      return p.ok === 0 ? t('join.noRelay') : `${t('join.sent', { ok: p.ok, n: p.total })} · ${t('join.waiting')}`;
    case 'reply':
    case 'joined':
      return t('join.reply');
    default:
      return null;
  }
}
