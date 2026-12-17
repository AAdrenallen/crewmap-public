import { Asset } from 'expo-asset';
import { platform } from '@crewmap/platform';
import { RING } from '@crewmap/shared/companions';
import { t } from '@crewmap/shared/i18n';
import { create } from 'zustand';
import { STINGS } from './emoteVoiceAssets';
import { isBackgroundQuietDriving } from './freeDrive';
import { notify } from './notify';

/** "Ring my phone": a crewmate found a phone with a loud repeating tone for RING.durationMs, or until Stop. */
export const useRing = create<{ from: string | null; name: string }>(() => ({ from: null, name: '' }));

let loop: ReturnType<typeof setInterval> | null = null;
let ends: ReturnType<typeof setTimeout> | null = null;
let uri: Promise<string> | null = null;
/** Bumped by every stop/start so a start still loading the clip cannot resurrect a stopped or replaced ring. */
let gen = 0;

function hornUri(): Promise<string> {
  uri ??= (async () => {
    const a = Asset.fromModule(STINGS.horn);
    if (!a.localUri) await a.downloadAsync();
    return a.localUri ?? a.uri;
  })().catch((e) => {
    uri = null;
    throw e;
  });
  return uri;
}

export function stopRing(): void {
  gen++;
  if (loop) clearInterval(loop);
  if (ends) clearTimeout(ends);
  loop = null;
  ends = null;
  useRing.setState({ from: null, name: '' });
}

export async function startRing(from: string, name: string): Promise<void> {
  // The ring has a Stop only inside the app: never sound it while driving with CrewMap in the background.
  if (isBackgroundQuietDriving()) return;
  stopRing();
  const my = gen;
  useRing.setState({ from, name });
  const clip = await hornUri().catch(() => null);
  if (my !== gen) return;
  const beep = () => {
    platform.haptics.play('success');
    if (clip) void platform.audio.playClip(clip, { duckUnderVoice: false, volume: 1, rate: 1 });
  };
  beep();
  loop = setInterval(beep, 1_100);
  ends = setTimeout(stopRing, RING.durationMs);
  void notify(t('ring.ringing', { name }), '', { channel: 'alerts', data: { type: 'friendAlert', friendId: from } });
}
