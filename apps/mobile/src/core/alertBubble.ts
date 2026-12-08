import * as Linking from 'expo-linking';
import { AppState, type AppStateStatus } from 'react-native';
import { platform } from '@crewmap/platform';
import { AlertBubbleQueue, type BubbleAction, type BubbleKind } from '@crewmap/shared/alertBubble';
import { recordError } from './errorLog';
import { isBackgroundQuietDriving } from './freeDrive';
import { useApp } from './store';

/**
 * Transient alert bubble over other apps (D85, Android). Shown only while CrewMap is in the background, the user is
 * driving, the opt-in setting is on and "Display over other apps" is granted. Callers enqueue at the points where they
 * already decided to notify (mutes, ride mutes, quiet modes and the D80 muted-SOS path are applied there).
 * Event-driven: a new alert or the native end event advances the queue; the only timer is a safety net in case the
 * end event never arrives.
 */
const COLOR: Partial<Record<BubbleKind, string>> = { sos: '#C8102E', hazard: '#FFC233' };
/**
 * Extra wait past the bubble's own duration before the queue moves on without the native end event. Generous: a drag
 * pauses the native timer, and the event normally arrives (it is only a fallback for a lost event).
 */
const SAFETY_MS = 15_000;

const queue = new AlertBubbleQueue();
let started = false;
let safety: ReturnType<typeof setTimeout> | null = null;
let stickySpec: Parameters<typeof platform.alertBubble.show>[0] | null = null;
let showingTransient = false;

export interface BubbleAlert {
  kind: BubbleKind;
  /** Per-kind id (sender deviceId, hazard id, chat thread): repeats with the same id coalesce. */
  id: string;
  title: string;
  body?: string;
  /** Accent colour; SOS and hazards have fixed ones. */
  color?: string;
  /** App route opened on tap, e.g. `/chat/<id>`. */
  path?: string;
}

const keyOf = (kind: BubbleKind, id: string) => `${kind}:${id}`;

function eligible(kind: BubbleKind): boolean {
  if (platform.os !== 'android' || !platform.alertBubble.available()) return false;
  // Never pop non-SOS bubbles over other apps when driving with CrewMap closed and no nav/Free-Drive requested.
  if (kind !== 'sos' && isBackgroundQuietDriving()) return false;
  const s = useApp.getState();
  if (!s.settings.alertBubble || !s.driving || AppState.currentState === 'active') return false;
  // Overlays never draw over the lock screen: an alert there would time out unseen.
  const screen = platform.screen.current();
  return screen.interactive && !screen.locked && platform.alertBubble.canDraw();
}

function showStickyIfIdle(): boolean {
  if (!stickySpec || showingTransient || AppState.currentState === 'active') return false;
  return platform.alertBubble.show(stickySpec);
}

function apply(a: BubbleAction): void {
  if (a.do === 'none') return;
  if (safety) clearTimeout(safety);
  safety = null;
  if (a.do === 'hide') {
    showingTransient = false;
    if (!showStickyIfIdle()) platform.alertBubble.hide();
    return;
  }
  const { item, durationMs } = a;
  showingTransient = true;
  const shown = platform.alertBubble.show({
    key: item.key,
    kind: item.kind,
    title: item.title,
    ...(item.body ? { body: item.body } : {}),
    color: item.color,
    count: item.count,
    durationMs,
    ...(item.url ? { url: item.url } : {}),
  });
  if (!shown) {
    // Permission revoked (or no window): nothing queued can be drawn either.
    showingTransient = false;
    queue.clear();
    return;
  }
  safety = setTimeout(() => {
    safety = null;
    apply(queue.done(item.key, Date.now()));
  }, durationMs + SAFETY_MS);
}

function reset(restoreSticky = true): void {
  if (safety) clearTimeout(safety);
  safety = null;
  showingTransient = false;
  queue.clear();
  if (!restoreSticky || !showStickyIfIdle()) platform.alertBubble.hide();
}

function onAppState(st: AppStateStatus): void {
  if (st === 'active') reset();
  else showStickyIfIdle();
}

function start(): void {
  if (started) return;
  started = true;
  platform.alertBubble.onEnd((key, reason) => {
    // Tapped: CrewMap is coming to the front, so nothing more is shown. Failed without the grant: nothing can be.
    if (reason === 'tap' || (reason === 'failed' && !platform.alertBubble.canDraw())) return reset(reason !== 'tap');
    if (stickySpec && key === stickySpec.key) {
      stickySpec = null;
      return;
    }
    apply(queue.done(key, Date.now()));
  });
  AppState.addEventListener('change', onAppState);
  useApp.subscribe((s, prev) => {
    if ((prev.driving && !s.driving) || (prev.settings.alertBubble && !s.settings.alertBubble)) reset();
  });
}

/** Persistent Android passenger bubble fallback: stays underneath transient alerts and never dismisses active SOS/chat alerts. */
export function setStickyBubble(spec: Parameters<typeof platform.alertBubble.show>[0] | null): boolean {
  if (platform.os !== 'android' || !platform.alertBubble.available()) return false;
  start();
  stickySpec = spec;
  if (!spec) {
    if (!showingTransient) platform.alertBubble.hide();
    return false;
  }
  if (!platform.alertBubble.canDraw()) return false;
  return showingTransient ? true : showStickyIfIdle();
}

/** Queue an alert for the bubble; a no-op unless the bubble is eligible right now. */
export function bubbleAlert(a: BubbleAlert): void {
  try {
    if (!eligible(a.kind)) return;
    start();
    apply(
      queue.push(
        {
          kind: a.kind,
          key: keyOf(a.kind, a.id),
          title: a.title,
          ...(a.body ? { body: a.body } : {}),
          color: COLOR[a.kind] ?? a.color ?? '#4F5BFF',
          ...(a.path ? { url: Linking.createURL(a.path) } : {}),
        },
        Date.now(),
      ),
    );
  } catch (e) {
    recordError('js', e);
  }
}

/** Withdraw an alert (a crewmate's SOS ended). */
export function bubbleRemove(kind: BubbleKind, id: string): void {
  if (!started) return;
  try {
    apply(queue.remove(keyOf(kind, id), Date.now()));
  } catch (e) {
    recordError('js', e);
  }
}
