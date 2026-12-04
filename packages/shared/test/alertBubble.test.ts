import { describe, expect, it } from 'vitest';
import { ALERT_BUBBLE, AlertBubbleQueue, type BubbleAction, type BubbleInput, type BubbleKind } from '../src/alertBubble';

const input = (kind: BubbleKind, id: string, title = id): BubbleInput => ({ kind, key: `${kind}:${id}`, title, color: '#4F5BFF' });
const shownKey = (a: BubbleAction) => (a.do === 'show' ? a.item.key : a.do);

describe('ALERT_BUBBLE tunables', () => {
  it('orders SOS > hazard > approach > message = emote and keeps durations within the native 2–15 s clamp', () => {
    const p = ALERT_BUBBLE.priority;
    expect(p.sos).toBeGreaterThan(p.hazard);
    expect(p.hazard).toBeGreaterThan(p.approach);
    expect(p.approach).toBeGreaterThan(p.message);
    expect(p.message).toBe(p.emote);
    for (const ms of Object.values(ALERT_BUBBLE.showMs)) {
      expect(ms).toBeGreaterThanOrEqual(2_000);
      expect(ms).toBeLessThanOrEqual(15_000);
    }
    for (const k of Object.keys(ALERT_BUBBLE.showMs) as BubbleKind[]) expect(ALERT_BUBBLE.staleMs[k]).toBeGreaterThan(ALERT_BUBBLE.showMs[k]);
  });
});

describe('AlertBubbleQueue', () => {
  it('shows the first alert at once with its kind duration', () => {
    const q = new AlertBubbleQueue();
    const a = q.push(input('emote', 'alex'), 0);
    expect(a).toMatchObject({ do: 'show', item: { key: 'emote:alex', count: 1 }, durationMs: ALERT_BUBBLE.showMs.emote });
    expect(q.current?.key).toBe('emote:alex');
  });

  it('queues while one is on screen and shows the next on done, then hides', () => {
    const q = new AlertBubbleQueue();
    q.push(input('emote', 'alex'), 0);
    expect(q.push(input('message', 'sam'), 100)).toEqual({ do: 'none' });
    expect(shownKey(q.done('emote:alex', 4_000))).toBe('message:sam');
    expect(q.done('message:sam', 9_000)).toEqual({ do: 'hide' });
    expect(q.current).toBeNull();
  });

  it('coalesces repeats of the bubble on screen in place, counting emotes up', () => {
    const q = new AlertBubbleQueue();
    q.push(input('emote', 'alex', 'Honk'), 0);
    const a = q.push(input('emote', 'alex', 'Wave'), 500);
    expect(a).toMatchObject({ do: 'show', item: { key: 'emote:alex', title: 'Wave', count: 2, at: 0, updatedAt: 500 } });
    expect(q.waiting).toHaveLength(0);
  });

  it('coalesces queued repeats without moving them, and hazards do not count up', () => {
    const q = new AlertBubbleQueue();
    q.push(input('message', 'first'), 0);
    q.push(input('emote', 'alex', 'Honk'), 10);
    q.push(input('hazard', 'h1', 'Police 800 m'), 20);
    q.push(input('emote', 'alex', 'Wave'), 30);
    q.push(input('hazard', 'h1', 'Police 400 m'), 40);
    expect(q.waiting.map((w) => [w.key, w.count, w.title])).toEqual([
      ['emote:alex', 2, 'Wave'],
      ['hazard:h1', 1, 'Police 400 m'],
    ]);
  });

  it('shows by priority, then oldest first', () => {
    const q = new AlertBubbleQueue();
    q.push(input('emote', 'on-screen'), 0);
    q.push(input('emote', 'old'), 10);
    q.push(input('message', 'later'), 20);
    q.push(input('approach', 'jo'), 30);
    q.push(input('hazard', 'h1'), 40);
    const order: string[] = [];
    let a = q.done('emote:on-screen', 1_000);
    while (a.do === 'show') {
      order.push(a.item.key);
      a = q.done(a.item.key, 1_000);
    }
    expect(order).toEqual(['hazard:h1', 'approach:jo', 'emote:old', 'message:later']);
    expect(a).toEqual({ do: 'hide' });
  });

  it('SOS preempts a non-SOS bubble; the preempted one is dropped', () => {
    const q = new AlertBubbleQueue();
    q.push(input('hazard', 'h1'), 0);
    expect(shownKey(q.push(input('sos', 'alex'), 100))).toBe('sos:alex');
    expect(q.waiting).toHaveLength(0);
    expect(q.done('sos:alex', 10_000)).toEqual({ do: 'hide' });
  });

  it('a second SOS waits for the first instead of preempting it', () => {
    const q = new AlertBubbleQueue();
    q.push(input('sos', 'alex'), 0);
    expect(q.push(input('sos', 'sam'), 100)).toEqual({ do: 'none' });
    expect(shownKey(q.done('sos:alex', 10_000))).toBe('sos:sam');
  });

  it('drops alerts that waited past their freshness window', () => {
    const q = new AlertBubbleQueue();
    q.push(input('sos', 'alex'), 0);
    q.push(input('hazard', 'h1'), 0);
    q.push(input('message', 'sam'), 0);
    const late = ALERT_BUBBLE.staleMs.hazard + 1;
    expect(shownKey(q.done('sos:alex', late))).toBe('message:sam');
    expect(q.done('message:sam', ALERT_BUBBLE.staleMs.message + 1)).toEqual({ do: 'hide' });
  });

  it('a coalesced update refreshes freshness', () => {
    const q = new AlertBubbleQueue();
    q.push(input('sos', 'alex'), 0);
    q.push(input('emote', 'jo'), 0);
    q.push(input('emote', 'jo'), ALERT_BUBBLE.staleMs.emote);
    expect(shownKey(q.done('sos:alex', ALERT_BUBBLE.staleMs.emote + 10))).toBe('emote:jo');
  });

  it('caps the waiting list, dropping the lowest priority oldest first and never an SOS', () => {
    const q = new AlertBubbleQueue();
    q.push(input('sos', 'screen'), 0);
    q.push(input('emote', 'e1'), 1);
    q.push(input('hazard', 'h1'), 2);
    q.push(input('emote', 'e2'), 3);
    q.push(input('message', 'm1'), 4);
    q.push(input('approach', 'a1'), 5);
    expect(q.waiting.map((w) => w.key)).toEqual(['hazard:h1', 'emote:e2', 'message:m1', 'approach:a1']);
    for (let i = 0; i < ALERT_BUBBLE.maxQueued + 2; i++) q.push(input('sos', `s${i}`), 10 + i);
    expect(q.waiting.every((w) => w.kind === 'sos')).toBe(true);
    expect(q.waiting).toHaveLength(ALERT_BUBBLE.maxQueued + 2);
  });

  it('ignores a done event for a bubble that is no longer on screen', () => {
    const q = new AlertBubbleQueue();
    q.push(input('emote', 'alex'), 0);
    q.push(input('sos', 'sam'), 10);
    expect(q.done('emote:alex', 20)).toEqual({ do: 'none' });
    expect(q.current?.key).toBe('sos:sam');
  });

  it('remove withdraws a queued alert, or replaces the one on screen', () => {
    const q = new AlertBubbleQueue();
    q.push(input('sos', 'alex'), 0);
    q.push(input('sos', 'sam'), 10);
    q.push(input('emote', 'jo'), 20);
    expect(q.remove('sos:sam', 30)).toEqual({ do: 'none' });
    expect(shownKey(q.remove('sos:alex', 40))).toBe('emote:jo');
    expect(q.remove('emote:jo', 50)).toEqual({ do: 'hide' });
    expect(q.remove('emote:jo', 60)).toEqual({ do: 'none' });
  });

  it('clear hides only when something was on screen', () => {
    const q = new AlertBubbleQueue();
    expect(q.clear()).toEqual({ do: 'none' });
    q.push(input('emote', 'alex'), 0);
    q.push(input('emote', 'jo'), 0);
    expect(q.clear()).toEqual({ do: 'hide' });
    expect(q.current).toBeNull();
    expect(q.waiting).toHaveLength(0);
  });
});
