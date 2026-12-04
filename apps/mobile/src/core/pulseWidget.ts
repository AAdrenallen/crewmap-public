import { platform } from '@crewmap/platform';
import { buildPulseSnapshot, pulseChanged, pulsePayload, PULSE, type PulseFriend, type PulseSnapshot } from '@crewmap/shared/crew';
import { t } from '@crewmap/shared/i18n';
import { useCopilot } from './copilotGate';
import { recordError } from './errorLog';
import { useMusic } from './musicQueue';
import { useApp } from './store';

/**
 * Crew pulse widget feed (D113). Runs only on a presence arrival that `Crews` already handles, with the setting on:
 * builds the snapshot, and writes it when it changed (ignoring sub-minute ETA jitter and moves under 200 m) and the
 * last write is at least a minute old. A dropped change is picked up by the next presence update: no timer, no extra
 * location or network work. The widget is lock-screen visible, so only names and status words leave this file.
 */

let lastWritten: PulseSnapshot | null = null;
let lastWriteAt = 0;

const usable = (): boolean => platform.os === 'android' && platform.pulseWidget.available();

export function pulseWidgetAvailable(): boolean {
  return usable();
}

export function syncPulseWidget(now = Date.now()): void {
  try {
    const s = useApp.getState();
    if (!s.settings.crewPulseWidget || !usable()) return;
    if (now - lastWriteAt < PULSE.minWriteMs) return;
    const homes = s.places.filter((p) => p.type === 'home' && p.visibility === 'shared');
    const friends: PulseFriend[] = Object.entries(s.allFriends).map(([id, f]) => ({
      id,
      name: f.profile.name,
      presence: f.presence,
      paused: f.paused,
      offTrip: f.offTrip,
      etaS: f.etaS,
      routeM: f.routeM,
      homes: homes.filter((p) => p.owner === id),
    }));
    const hosts = useMusic.getState().guests.map((g) => g.host);
    const { role, peer } = useCopilot.getState();
    const snap = buildPulseSnapshot(friends, hosts, { role, peer }, now);
    if (!pulseChanged(lastWritten, snap)) return;
    if (platform.pulseWidget.set(pulsePayload(snap, t('pulse.title')))) {
      lastWritten = snap;
      lastWriteAt = now;
    }
  } catch (e) {
    recordError('js', e);
  }
}

/** Setting turned off: drop the data so the widget shows a neutral "Open CrewMap". */
export function clearPulseWidget(): void {
  lastWritten = null;
  lastWriteAt = 0;
  if (usable()) platform.pulseWidget.clear(t('pulse.open'));
}
