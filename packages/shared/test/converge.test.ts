import { describe, expect, it } from 'vitest';
import {
  CONVERGE,
  arrivalBounds,
  defaultArrival,
  fallbackDriveS,
  inviteeReceive,
  leavePlan,
  parseMeetOp,
  parseStatus,
  phaseText,
  placedOver,
  refreshDue,
  refreshEveryMs,
  reminders,
  remindersChanged,
  shiftArrival,
  sortStatuses,
  statusChanged,
  statusOf,
  useDepartAt,
  validArrival,
  type MeetInvite,
  type PlanInput,
} from '../src/meetup';

const MIN = 60_000;
// 2026-12-05 18:03:20 UTC: off the 5-minute grid on purpose.
const NOW = Date.UTC(2026, 11, 5, 18, 3, 20);

const plan = (p: Partial<PlanInput>) => leavePlan({ at: NOW + 60 * MIN, now: NOW, driveS: 20 * 60, driveAt: NOW, moving: false, arrived: false, ...p });

describe('arrival time', () => {
  it('default = now + slowest drive + park + prep, rounded up to 5 min', () => {
    const at = defaultArrival([600, 1500, null], NOW);
    // 1500 + 120 + 600 = 2220 s after 18:03:20 = 18:40:20 → 18:45.
    expect(at).toBe(Date.UTC(2026, 11, 5, 18, 45));
    expect(at % CONVERGE.roundMs).toBe(0);
  });
  it('default with no known drive time still leaves prep + park', () => {
    // 600 + 120 s after 18:03:20 = 18:15:20 → 18:20.
    expect(defaultArrival([null, null], NOW)).toBe(Date.UTC(2026, 11, 5, 18, 20));
  });
  it('ignores negative / NaN drive times', () => {
    expect(defaultArrival([-5, Number.NaN, 300], NOW)).toBe(defaultArrival([300], NOW));
  });
  it('bounds: never earlier than everyone can make it, never past 12 h', () => {
    const b = arrivalBounds([1500], NOW);
    expect(b.min).toBeGreaterThanOrEqual(NOW + (1500 + CONVERGE.parkS + CONVERGE.minLeadS) * 1000);
    expect(b.max).toBeLessThanOrEqual(NOW + CONVERGE.maxAheadMs);
    expect(b.min % CONVERGE.roundMs).toBe(0);
    expect(b.max % CONVERGE.roundMs).toBe(0);
  });
  it('shift clamps to the bounds and stays on the grid', () => {
    const b = arrivalBounds([600], NOW);
    const at = defaultArrival([600], NOW);
    expect(shiftArrival(at, -60, b)).toBe(b.min);
    expect(shiftArrival(at, 24 * 60, b)).toBe(b.max);
    expect(shiftArrival(at, 15, b)).toBe(at + 15 * MIN);
    expect(shiftArrival(at + 7_000, 5, b) % CONVERGE.roundMs).toBe(0);
  });
  it('wire arrival: finite, after the op, within 12 h', () => {
    expect(validArrival(NOW + MIN, NOW)).toBe(true);
    expect(validArrival(NOW, NOW)).toBe(false);
    expect(validArrival(NOW - MIN, NOW)).toBe(false);
    expect(validArrival(NOW + CONVERGE.maxAheadMs + 1, NOW)).toBe(false);
    expect(validArrival(Number.POSITIVE_INFINITY, NOW)).toBe(false);
    expect(validArrival('1', NOW)).toBe(false);
  });
});

describe('leave plan', () => {
  it('later: leave = arrival − drive − park', () => {
    const p = plan({});
    expect(p.phase).toBe('later');
    expect(p.leaveAt).toBe(NOW + 60 * MIN - (20 * 60 + CONVERGE.parkS) * 1000);
    expect(p.arriveAt).toBe(NOW + 60 * MIN);
    expect(p.lateMin).toBe(0);
    expect(p.approx).toBe(false);
  });
  it('soon: within 5 min of leaving', () => {
    const p = plan({ at: NOW + (20 * 60 + CONVERGE.parkS + 4 * 60) * 1000 });
    expect(p.phase).toBe('soon');
    expect(p.leaveAt).toBe(NOW + 4 * MIN);
  });
  it('exactly at the leave time is "now", never a past time', () => {
    const p = plan({ at: NOW + (20 * 60 + CONVERGE.parkS) * 1000 });
    expect(p.phase).toBe('now');
    expect(p.leaveAt).toBeNull();
    expect(p.lateMin).toBe(0);
  });
  it('inside the grace it is still "now", past it is "late" with whole minutes', () => {
    const at = NOW + (20 * 60 + CONVERGE.parkS) * 1000;
    expect(plan({ at: at - CONVERGE.graceS * 1000 }).phase).toBe('now');
    const late = plan({ at: at - CONVERGE.graceS * 1000 - 61_000 });
    expect(late.phase).toBe('late');
    expect(late.lateMin).toBe(2);
    expect(late.leaveAt).toBeNull();
  });
  it('on the way: enroute, with lateness when it will be late', () => {
    expect(plan({ moving: true }).phase).toBe('enroute');
    const p = plan({ moving: true, at: NOW + 5 * MIN });
    expect(p.phase).toBe('enroute');
    expect(p.lateMin).toBeGreaterThan(0);
  });
  it('arrived beats everything', () => {
    expect(plan({ arrived: true, moving: true, driveS: null }).phase).toBe('arrived');
  });
  it('unknown drive time: unknown (or enroute when moving), never a guessed time', () => {
    expect(plan({ driveS: null })).toMatchObject({ phase: 'unknown', leaveAt: null, approx: true });
    expect(plan({ driveS: null, moving: true }).phase).toBe('enroute');
    expect(plan({ driveS: Number.NaN }).phase).toBe('unknown');
    expect(plan({ driveS: -1 }).phase).toBe('unknown');
  });
  it('stale or straight-line drive times are flagged approximate', () => {
    expect(plan({ driveAt: NOW - CONVERGE.etaStaleMs - 1 }).approx).toBe(true);
    expect(plan({ driveApprox: true }).approx).toBe(true);
    expect(plan({ driveAt: null }).approx).toBe(true);
  });
  it('straight-line fallback is slower than a straight line', () => {
    expect(fallbackDriveS(10_000)).toBe(Math.round((10_000 * CONVERGE.fallbackDetour) / CONVERGE.fallbackMps));
    expect(fallbackDriveS(-5)).toBe(0);
  });
});

describe('refresh cadence', () => {
  it('sparse when far, every minute in the last minutes, none once arrived', () => {
    expect(refreshEveryMs(plan({ at: NOW + 3 * 60 * MIN }), NOW)).toBe(CONVERGE.refreshFarMs);
    expect(refreshEveryMs(plan({ at: NOW + 50 * MIN }), NOW)).toBe(CONVERGE.refreshMidMs);
    expect(refreshEveryMs(plan({ at: NOW + 32 * MIN }), NOW)).toBe(CONVERGE.refreshNearMs);
    expect(refreshEveryMs(plan({ at: NOW + 25 * MIN }), NOW)).toBe(CONVERGE.refreshLastMs);
    expect(refreshEveryMs(plan({ arrived: true }), NOW)).toBeNull();
    expect(refreshEveryMs(plan({ moving: true }), NOW)).toBe(CONVERGE.refreshNearMs);
  });
  it('due when never fetched or older than the cadence', () => {
    const p = plan({ at: NOW + 3 * 60 * MIN });
    expect(refreshDue(p, null, NOW)).toBe(true);
    expect(refreshDue(p, NOW - CONVERGE.refreshFarMs + 1, NOW)).toBe(false);
    expect(refreshDue(p, NOW - CONVERGE.refreshFarMs, NOW)).toBe(true);
    expect(refreshDue(plan({ arrived: true }), null, NOW)).toBe(false);
  });
  it('departure-time routing only when leaving is more than 30 min away', () => {
    expect(useDepartAt(plan({ at: NOW + 3 * 60 * MIN }), NOW)).not.toBeNull();
    expect(useDepartAt(plan({ at: NOW + 40 * MIN }), NOW)).toBeNull();
    expect(useDepartAt(plan({ moving: true }), NOW)).toBeNull();
  });
});

describe('reminders', () => {
  it('"in 5 min" and "go", future only, stable ids', () => {
    const r = reminders('m1', plan({}), NOW);
    expect(r.map((x) => x.kind)).toEqual(['soon', 'go']);
    expect(r.map((x) => x.id)).toEqual(['m1:soon', 'm1:go']);
    expect(r[1]!.at - r[0]!.at).toBe(CONVERGE.soonS * 1000);
    expect(r.every((x) => x.at > NOW)).toBe(true);
  });
  it('inside the soon window only "go" is left; none once leaving or late', () => {
    expect(reminders('m1', plan({ at: NOW + (20 * 60 + CONVERGE.parkS + 3 * 60) * 1000 }), NOW).map((x) => x.kind)).toEqual(['go']);
    expect(reminders('m1', plan({ at: NOW + 22 * MIN }), NOW)).toEqual([]);
    expect(reminders('m1', plan({ moving: true }), NOW)).toEqual([]);
    expect(reminders('m1', plan({ driveS: null }), NOW)).toEqual([]);
  });
  it('rescheduled only for a real move (≥ 2 min) or a different set', () => {
    const a = reminders('m1', plan({}), NOW);
    const b = reminders('m1', plan({ driveS: 20 * 60 + 60 }), NOW);
    const c = reminders('m1', plan({ driveS: 20 * 60 + 180 }), NOW);
    expect(remindersChanged(a, b)).toBe(false);
    expect(remindersChanged(a, c)).toBe(true);
    expect(remindersChanged(a, a.slice(1))).toBe(true);
  });
});

describe('status', () => {
  it('sent on phase / lateness change or a ≥ 2 min move, not on jitter', () => {
    const s0 = statusOf(plan({}), NOW);
    expect(statusChanged(null, s0)).toBe(true);
    expect(statusChanged(s0, statusOf(plan({ driveS: 20 * 60 + 30 }), NOW + MIN))).toBe(false);
    expect(statusChanged(s0, statusOf(plan({ driveS: 20 * 60 + 150 }), NOW + MIN))).toBe(true);
    expect(statusChanged(s0, statusOf(plan({ moving: true }), NOW + MIN))).toBe(true);
    const l1 = statusOf(plan({ at: NOW + 10 * MIN }), NOW);
    const l2 = statusOf(plan({ at: NOW + 8 * MIN }), NOW);
    expect(l1.phase).toBe('late');
    expect(statusChanged(l1, l2)).toBe(true);
  });
  it('status carries no position', () => {
    const s = statusOf(plan({}), NOW);
    expect(Object.keys(s).sort()).toEqual(['lateMin', 'leaveAt', 'phase', 't']);
  });
  it('wire status: unknown phase rejected, bad numbers dropped or clamped', () => {
    const at = NOW + 60 * MIN;
    expect(parseStatus({ phase: 'teleported' }, NOW, at)).toBeNull();
    expect(parseStatus({ phase: 'later', leaveAt: at + MIN, lateMin: -3 }, NOW, at)).toEqual({ phase: 'later', leaveAt: null, lateMin: 0, t: NOW });
    expect(parseStatus({ phase: 'late', lateMin: 1e9 }, NOW, at)!.lateMin).toBe(24 * 60);
  });
  it('organizer list: late and leaving-now first, arrived last', () => {
    const mk = (phase: Parameters<typeof statusOf>[0]['phase'], leaveAt: number | null) => ({ status: { phase, leaveAt, lateMin: 0, t: NOW } });
    const sorted = sortStatuses([mk('arrived', null), mk('later', NOW + 9 * MIN), mk('late', null), { status: null }, mk('later', NOW + 3 * MIN), mk('now', null)]);
    expect(sorted.map((x) => x.status?.phase ?? 'none')).toEqual(['late', 'now', 'none', 'later', 'later', 'arrived']);
    expect(sorted[3]!.status!.leaveAt).toBe(NOW + 3 * MIN);
  });
});

describe('protocol (D86 + D115)', () => {
  const place = { name: 'Café', lat: 45.5017, lng: -73.5673, eta: 900, approx: false };
  it('a place without `at` (older organizer) still parses', () => {
    const op = parseMeetOp({ v: 1, op: 'place', id: 'm', t: NOW, place });
    expect(op).toMatchObject({ op: 'place' });
    expect(op && 'at' in op).toBe(false);
  });
  it('a place with a bad `at` keeps the place and drops the time', () => {
    const op = parseMeetOp({ v: 1, op: 'place', id: 'm', t: NOW, place, at: NOW - 1 });
    expect(op).toMatchObject({ op: 'place', place: { name: 'Café' } });
    expect(op && 'at' in op).toBe(false);
  });
  it('time / status / roster validate their fields', () => {
    expect(parseMeetOp({ v: 1, op: 'time', id: 'm', t: NOW, at: NOW + MIN })).toMatchObject({ op: 'time', at: NOW + MIN });
    expect(parseMeetOp({ v: 1, op: 'time', id: 'm', t: NOW, at: NOW + 13 * 3_600_000 })).toBeNull();
    expect(parseMeetOp({ v: 1, op: 'status', id: 'm', t: NOW, s: { phase: 'soon', leaveAt: NOW + MIN, lateMin: 0 } })).toMatchObject({ op: 'status', s: { phase: 'soon' } });
    expect(parseMeetOp({ v: 1, op: 'status', id: 'm', t: NOW, s: { phase: 'x' } })).toBeNull();
    const r = parseMeetOp({ v: 1, op: 'roster', id: 'm', t: NOW, at: NOW + 30 * MIN, list: [{ who: 'a', s: { phase: 'later', leaveAt: NOW + 10 * MIN } }, { who: '' }, 'junk', { who: 'b', s: null }] });
    expect(r).toMatchObject({ op: 'roster', list: [{ who: 'a' }, { who: 'b', s: null }] });
  });
  it('a status op never has room for a position', () => {
    const op = parseMeetOp({ v: 1, op: 'status', id: 'm', t: NOW, s: { phase: 'later', leaveAt: NOW + MIN, lateMin: 0, lat: 45, lng: -73 } });
    expect(JSON.stringify(op)).not.toMatch(/"lat"|"lng"/);
  });

  const placed = (): MeetInvite[] => [{ id: 'm', from: 'org', t: NOW - MIN, until: NOW, state: 'placed', place, placedAt: NOW - MIN, at: NOW + 30 * MIN, atT: NOW - MIN }];
  it('the newest time wins, an older one arriving late is ignored', () => {
    let list = inviteeReceive(placed(), 'org', { v: 1, op: 'time', id: 'm', t: NOW + 2_000, at: NOW + 45 * MIN }, NOW).list;
    expect(list[0]!.at).toBe(NOW + 45 * MIN);
    list = inviteeReceive(list, 'org', { v: 1, op: 'time', id: 'm', t: NOW + 1_000, at: NOW + 20 * MIN }, NOW).list;
    expect(list[0]!.at).toBe(NOW + 45 * MIN);
  });
  it('time from someone else, or for an unanswered invite, is ignored', () => {
    expect(inviteeReceive(placed(), 'mallory', { v: 1, op: 'time', id: 'm', t: NOW + 2_000, at: NOW + 45 * MIN }, NOW).effect).toBe('ignored');
    const pending: MeetInvite[] = [{ id: 'm', from: 'org', t: NOW - MIN, until: NOW + MIN, state: 'pending' }];
    expect(inviteeReceive(pending, 'org', { v: 1, op: 'time', id: 'm', t: NOW, at: NOW + 45 * MIN }, NOW).effect).toBe('ignored');
  });
  it('a time that overtakes the place is kept; the older place does not roll it back', () => {
    const joined: MeetInvite[] = [{ id: 'm', from: 'org', t: NOW - MIN, until: NOW, state: 'joined' }];
    let list = inviteeReceive(joined, 'org', { v: 1, op: 'time', id: 'm', t: NOW + 2_000, at: NOW + 45 * MIN }, NOW).list;
    expect(list[0]!.state).toBe('joined');
    list = inviteeReceive(list, 'org', { v: 1, op: 'place', id: 'm', t: NOW, place, at: NOW + 30 * MIN }, NOW).list;
    expect(list[0]).toMatchObject({ state: 'placed', at: NOW + 45 * MIN });
  });
  it('roster updates the list (and the time when newer)', () => {
    const r = inviteeReceive(placed(), 'org', { v: 1, op: 'roster', id: 'm', t: NOW, at: NOW + 40 * MIN, list: [{ who: 'a', s: null }] }, NOW);
    expect(r.effect).toBe('roster');
    expect(r.list[0]!.roster).toEqual([{ who: 'a', s: null }]);
    expect(r.list[0]!.at).toBe(NOW + 40 * MIN);
  });
  it('a placed card lives until the arrival time + 2 h, not the old 3 h, when a time is set', () => {
    const far = { t: NOW, placedAt: NOW, at: NOW + 8 * 3_600_000 };
    expect(placedOver(far, NOW + 4 * 3_600_000)).toBe(false);
    expect(placedOver(far, far.at + CONVERGE.endAfterMs + 1)).toBe(true);
    expect(placedOver({ t: NOW, placedAt: NOW }, NOW + 3 * 3_600_000)).toBe(true);
  });
});

describe('phase text', () => {
  it('my own plan: leave at, then a countdown, then leave now', () => {
    expect(phaseText(plan({}), NOW, { self: true })).toMatchObject({ key: 'conv.leaveAt' });
    const soon = phaseText(plan({ at: NOW + (20 * 60 + CONVERGE.parkS + 4 * 60 + 10) * 1000 }), NOW, { self: true });
    expect(soon).toEqual({ key: 'conv.leaveIn', min: 5 });
    expect(phaseText(plan({ at: NOW + (20 * 60 + CONVERGE.parkS) * 1000 }), NOW, { self: true }).key).toBe('conv.leaveNow');
    expect(phaseText(plan({ at: NOW + 5 * MIN }), NOW, { self: true }).key).toBe('conv.late');
    expect(phaseText(plan({ moving: true, at: NOW + 5 * MIN }), NOW, { self: true }).key).toBe('conv.onWayLate');
    expect(phaseText(plan({ arrived: true }), NOW, { self: true }).key).toBe('conv.arrived');
    expect(phaseText(plan({ driveS: null }), NOW, { self: true }).key).toBe('conv.noTime');
  });
  it('the leave time carries the estimate flag', () => {
    expect(phaseText(plan({ driveApprox: true }), NOW, { self: true })).toMatchObject({ key: 'conv.leaveAt', approx: true });
  });
  it('members never see another member’s leave time; the organizer does', () => {
    const s = statusOf(plan({}), NOW);
    expect(phaseText(s, NOW).key).toBe('conv.notLeft');
    expect(phaseText(s, NOW, { withTimes: true })).toMatchObject({ key: 'conv.leaveAt', time: s.leaveAt });
    expect(phaseText({ phase: 'now', leaveAt: null, lateMin: 0 }, NOW).key).toBe('conv.notLeft');
  });
  it('late always shows at least 1 min', () => {
    expect(phaseText({ phase: 'late', leaveAt: null, lateMin: 0 }, NOW)).toEqual({ key: 'conv.late', min: 1 });
  });
});

describe('cancel after the pick', () => {
  it('closes a placed card', () => {
    const list: MeetInvite[] = [{ id: 'm', from: 'org', t: NOW, until: NOW, state: 'placed', place: { name: 'x', lat: 45.5, lng: -73.5, eta: null, approx: true }, at: NOW + MIN }];
    expect(inviteeReceive(list, 'org', { v: 1, op: 'cancel', id: 'm', t: NOW }, NOW).list[0]!.state).toBe('cancelled');
  });
});

describe('review fixes', () => {
  it('a roster still parses after the arrival time, until the plan ends', () => {
    const at = NOW;
    const raw = { v: 1, op: 'roster', id: 'm', t: NOW + 10 * MIN, at, list: [{ who: 'a', s: { phase: 'arrived', leaveAt: null, lateMin: 0 } }] };
    expect(parseMeetOp(raw)?.op).toBe('roster');
    expect(parseMeetOp({ ...raw, t: NOW + CONVERGE.endAfterMs + MIN })).toBeNull();
  });
  it('a stale status never shows a leave time in the past', () => {
    expect(phaseText({ phase: 'later', leaveAt: NOW - MIN, lateMin: 0 }, NOW, { withTimes: true }).key).toBe('conv.notLeft');
    expect(phaseText({ phase: 'soon', leaveAt: NOW - MIN, lateMin: 0 }, NOW, { self: true }).key).toBe('conv.leaveNow');
  });
});
