import { describe, expect, it } from 'vitest';
import { deliverHeld, dropHeld, formatMinuteOfDay, heldKey, holdNotif, inQuietHours, NOTIF_QUEUE, type HeldNotif } from './notifQueue';

const n = (title: string, heldAt: number, extra: Partial<HeldNotif<null>> = {}): HeldNotif<null> => ({
  key: heldKey(extra.identifier, title, ''),
  title,
  body: '',
  data: null,
  heldAt,
  ...extra,
});

describe('holdNotif', () => {
  it('replaces the same identifier (a leave replaces the arrival)', () => {
    let q = holdNotif([], n('A arrived at Gym', 0, { identifier: 'arr:a:gym' }), 0);
    q = holdNotif(q, n('B arrived', 1), 1);
    q = holdNotif(q, n('A left Gym', 2, { identifier: 'arr:a:gym' }), 2);
    expect(q.map((x) => x.title)).toEqual(['B arrived', 'A left Gym']);
  });
  it('de-duplicates by title + body without an identifier', () => {
    const q = holdNotif(holdNotif([], n('X', 0), 0), n('X', 5), 5);
    expect(q).toHaveLength(1);
    expect(q[0]!.heldAt).toBe(5);
  });
  it('is bounded and drops expired items', () => {
    let q: HeldNotif<null>[] = [];
    for (let i = 0; i < NOTIF_QUEUE.max + 5; i++) q = holdNotif(q, n(`t${i}`, i), i);
    expect(q).toHaveLength(NOTIF_QUEUE.max);
    expect(q[0]!.title).toBe('t5');
    q = holdNotif(q, n('late', NOTIF_QUEUE.ttlMs + 100), NOTIF_QUEUE.ttlMs + 100);
    expect(q.map((x) => x.title)).toEqual(['late']);
  });
  it('drops a cancelled identifier', () => {
    const q = holdNotif([], n('a', 0, { identifier: 'leave:1' }), 0);
    expect(dropHeld(q, 'leave:1')).toEqual([]);
  });
});

describe('deliverHeld', () => {
  it('nothing, one as it was, or a summary of the newest first', () => {
    expect(deliverHeld([], 0).kind).toBe('none');
    const one = deliverHeld([n('a', 0, { identifier: 'x' })], 1);
    expect(one.kind === 'one' && one.item.identifier).toBe('x');
    let q: HeldNotif<null>[] = [];
    for (let i = 0; i < 6; i++) q = holdNotif(q, n(`t${i}`, i), i);
    const s = deliverHeld(q, 10);
    expect(s).toMatchObject({ kind: 'summary', count: 6, lines: ['t5', 't4', 't3', 't2'], more: 2 });
  });
  it('reschedules a held scheduled notification still ahead and drops expired ones', () => {
    const q = [n('later', 0, { at: 1000 }), n('old', 0)];
    const d = deliverHeld(q, 500);
    expect(d.kind).toBe('one');
    expect(d.reschedule.map((x) => x.title)).toEqual(['later']);
    expect(deliverHeld(q, NOTIF_QUEUE.ttlMs + 1)).toEqual({ kind: 'none', reschedule: [] });
  });
});

describe('quiet hours', () => {
  it('handles same-day and past-midnight windows; start = end is off', () => {
    expect(inQuietHours(23 * 60, 22 * 60, 7 * 60)).toBe(true);
    expect(inQuietHours(6 * 60 + 59, 22 * 60, 7 * 60)).toBe(true);
    expect(inQuietHours(7 * 60, 22 * 60, 7 * 60)).toBe(false);
    expect(inQuietHours(12 * 60, 9 * 60, 17 * 60)).toBe(true);
    expect(inQuietHours(18 * 60, 9 * 60, 17 * 60)).toBe(false);
    expect(inQuietHours(600, 600, 600)).toBe(false);
  });
  it('formats 24 h', () => {
    expect(formatMinuteOfDay(22 * 60 + 30)).toBe('22:30');
    expect(formatMinuteOfDay(-30)).toBe('23:30');
    expect(formatMinuteOfDay(1440)).toBe('00:00');
  });
});
