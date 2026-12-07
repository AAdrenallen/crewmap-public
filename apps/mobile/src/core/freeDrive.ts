import { AppState } from 'react-native';
import { useCopilot } from './copilotGate';
import { useApp } from './store';
export { FREE_DRIVE_CONE_DEG, FREE_DRIVE_MAX_AHEAD_M, hazardAheadFreeDrive, type FreeDriveAlert, type FreeDriveHazard } from './freeDriveLogic';

/**
 * True when the user is driving with CrewMap closed in the background and has NOT requested
 * turn-by-turn navigation, Free-Drive mode, or Co-Pilot passenger pairing. In this state CrewMap
 * stays completely silent: no speech, no emote/walkie audio, no non-SOS notifications, and no overlays.
 */
export function isBackgroundQuietDriving(): boolean {
  if (AppState.currentState === 'active') return false;
  if (useCopilot.getState().role !== null) return false;
  const s = useApp.getState();
  return s.driving && !s.nav?.active && !s.freeDrive;
}
