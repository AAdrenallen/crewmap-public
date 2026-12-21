import { arrivalRows, chipDue, type ChipRow } from '@crewmap/shared/companions';
import { t } from '@crewmap/shared/i18n';
import { formatClock } from '@crewmap/shared/units';
import { useDriveAlong } from './companions';
import { clearOngoing, onQuietDrivingChange, postOngoing } from './notify';
import { isBackgroundQuietDriving } from './freeDrive';
import { useApp } from './store';
import { recordError } from './errorLog';

/**
 * Lock-screen arrival chip (D122): an ongoing silent notification while friends share a live ETA with me. Reads only
 * ETA shares already received; a 30 s tick runs only while someone is on the way (minutes count down).
 */
const ID = 'arrival-chip';
let offs: (() => void)[] = [];
let timer: ReturnType<typeof setInterval> | null = null;
let shownKey: string | null = null;
let shownAt = 0;
let pending: ReturnType<typeof setTimeout> | null = null;
/** Posts and clears run in order on one chain; a stop bumps the generation so a queued post is skipped. */
let chain: Promise<void> = Promise.resolve();
let gen = 0;

function apply(key: string | null, title: string, body: string): void {
  const g = gen;
  chain = chain
    .then(() => (key ? (g === gen ? postOngoing(ID, title, body) : undefined) : clearOngoing(ID)))
    .catch((e: unknown) => recordError('js', e));
}

const line = (r: ChipRow) => (r.min > 0 ? t('chip.row', { name: r.name, time: formatClock(r.eta), min: String(r.min) }) : t('chip.rowNow', { name: r.name }));

function sync(): void {
  if (isBackgroundQuietDriving()) {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (pending) {
      clearTimeout(pending);
      pending = null;
    }
    if (shownKey) {
      shownKey = null;
      apply(null, '', '');
    }
    return;
  }
  const now = Date.now();
  const s = useApp.getState();
  const names: Record<string, string> = {};
  for (const [id, f] of Object.entries(s.allFriends)) names[id] = f.profile.name;
  const rows = s.settings.arrivalChip ? arrivalRows(useDriveAlong.getState().etaIn, names, now) : [];
  // Countdown tick only while someone is on the way.
  if (rows.length && !timer) timer = setInterval(sync, 30_000);
  if (!rows.length && timer) {
    clearInterval(timer);
    timer = null;
  }
  const title = rows.length === 1 ? line(rows[0]!) : rows.length ? t('chip.many', { n: String(rows.length) }) : '';
  const body = rows.length > 1 ? rows.map(line).join('\n') : '';
  const key = rows.length ? `${title}|${body}` : null;
  if (key === shownKey && pending) {
    clearTimeout(pending);
    pending = null;
  }
  if (!chipDue(shownKey, key, shownAt, now)) {
    // A change inside the throttle window: post it when the window ends.
    if (key !== shownKey && !pending) pending = setTimeout(() => ((pending = null), sync()), Math.max(1_000, shownAt + 30_000 - now));
    return;
  }
  shownKey = key;
  shownAt = now;
  apply(key, title, body);
}

export function startArrivalChip(): void {
  if (offs.length) return;
  offs = [
    useDriveAlong.subscribe((s, p) => {
      if (s.etaIn !== p.etaIn) sync();
    }),
    useApp.subscribe((s, p) => {
      if (s.settings.arrivalChip !== p.settings.arrivalChip || (s.settings.arrivalChip && s.allFriends !== p.allFriends && Object.keys(useDriveAlong.getState().etaIn).length > 0)) sync();
    }),
    // D142: hide the chip when a background drive starts and bring it back when it ends or the app opens.
    onQuietDrivingChange(sync),
  ];
  // A chip left from before the app was killed: cleared unless someone is still on the way.
  apply(null, '', '');
  sync();
}

export function stopArrivalChip(): void {
  for (const o of offs) o();
  offs = [];
  if (timer) clearInterval(timer);
  timer = null;
  if (pending) clearTimeout(pending);
  pending = null;
  gen++;
  apply(null, '', '');
  shownKey = null;
}
