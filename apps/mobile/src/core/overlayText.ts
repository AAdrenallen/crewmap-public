import type { NavOverlaySnapshot } from '@crewmap/platform';

type Tr = (key: 'nav.min', vars: { n: number }) => string;

/** One-glance text for the iOS Lock Screen overlay: next turn (or speed) on top, friends' ETAs and last emote below. */
export function overlayText(s: Omit<NavOverlaySnapshot, 'text'>, tr: Tr, maxFriends = 3): { title: string; body: string } {
  const speed = `${s.speedKmh} km/h`;
  const head = s.nav?.nextInstruction ?? null;
  const left = s.nav?.remainingMin != null ? tr('nav.min', { n: s.nav.remainingMin }) : null;
  const title = [head ?? speed, left].filter(Boolean).join(' · ');
  const friends = s.friends
    .slice(0, maxFriends)
    .map((f) => (f.etaMin == null ? f.name : `${f.name} ${tr('nav.min', { n: f.etaMin })}`));
  const lines = [friends.join(' · ')];
  if (head) lines.unshift(speed);
  if (s.lastEmote) lines.push(`${s.lastEmote.from}: ${s.lastEmote.label}`);
  return { title, body: lines.filter(Boolean).join('\n') };
}
