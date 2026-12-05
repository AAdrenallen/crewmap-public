import { describe, expect, it } from 'vitest';
import {
  defaultArrival,
  hostReceive,
  hostSetTime,
  inviteeReceive,
  leavePlan,
  parseMeetOp,
  rosterOp,
  statusOf,
  type HostState,
  type MeetInvite,
  type MeetOp,
} from '../src/meetup';

/**
 * Arrive together (D115) end to end with three phones and a lossy, reordering store-and-forward link. Every op goes
 * through JSON + parseMeetOp like the real wire. B is offline for a while and catches up out of order.
 */
const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 5, 17, 0);
const SPOT = { name: 'Café', lat: 45.5017, lng: -73.5673, eta: 900, approx: false };

interface Envelope {
  to: string;
  from: string;
  json: string;
}

class Link {
  queue: Envelope[] = [];
  offline = new Set<string>();
  sent: { from: string; op: MeetOp }[] = [];
  send(from: string, to: string, op: MeetOp): void {
    this.sent.push({ from, op });
    this.queue.push({ to, from, json: JSON.stringify(op) });
  }
  /** Deliver everything for online phones, newest first (worst-case reordering). */
  flush(deliver: (to: string, from: string, op: MeetOp) => void): void {
    const keep: Envelope[] = [];
    const now = this.queue.filter((e) => (this.offline.has(e.to) ? (keep.push(e), false) : true)).reverse();
    this.queue = keep;
    for (const e of now) {
      const op = parseMeetOp(JSON.parse(e.json));
      if (op) deliver(e.to, e.from, op);
    }
  }
}

describe('arrive together: three phones', () => {
  it('converges on the newest time, keeps newest statuses, flags late once, drops leavers, and never ships a position', () => {
    const link = new Link();
    const invites: Record<string, MeetInvite[]> = {
      A: [{ id: 'm1', from: 'O', t: T0 - MIN, until: T0, state: 'joined' }],
      B: [{ id: 'm1', from: 'O', t: T0 - MIN, until: T0, state: 'joined' }],
    };
    const at0 = defaultArrival([900, 1500], T0);
    let host: HostState = { id: 'm1', at: at0, atT: T0, members: ['A', 'B'], statuses: { A: null, B: null }, lateNoticed: [] };
    const lateNotices: string[] = [];

    const deliver = (to: string, from: string, op: MeetOp) => {
      if (to === 'O') {
        const r = hostReceive(host, from, op);
        host = r.h;
        if (r.lateNotice) lateNotices.push(r.lateNotice);
        return;
      }
      invites[to] = inviteeReceive(invites[to]!, from, op, T0 + 10 * MIN).list;
    };

    // Pick: B is offline.
    link.offline.add('B');
    for (const m of host.members) link.send('O', m, { v: 1, op: 'place', id: 'm1', t: T0, place: SPOT, at: at0 });
    link.flush(deliver);
    expect(invites.A![0]!.at).toBe(at0);
    expect(invites.B![0]!.state).toBe('joined');

    // A reports twice; the older status arrives last (reorder) and must not win.
    const aPlan1 = leavePlan({ at: at0, now: T0 + MIN, driveS: 900, driveAt: T0 + MIN, moving: false, arrived: false });
    const aPlan2 = leavePlan({ at: at0, now: T0 + 2 * MIN, driveS: 1300, driveAt: T0 + 2 * MIN, moving: false, arrived: false });
    link.send('A', 'O', { v: 1, op: 'status', id: 'm1', t: T0 + MIN, s: statusOf(aPlan1, T0 + MIN) });
    link.send('A', 'O', { v: 1, op: 'status', id: 'm1', t: T0 + 2 * MIN, s: statusOf(aPlan2, T0 + 2 * MIN) });
    // flush delivers newest first → the old one arrives after the new one.
    link.flush(deliver);
    expect(host.statuses.A!.t).toBe(T0 + 2 * MIN);
    expect(host.statuses.A!.leaveAt).toBe(aPlan2.leaveAt);

    // Organizer moves the time +15, then relays a roster.
    host = hostSetTime(host, at0 + 15 * MIN, T0 + 3 * MIN);
    for (const m of host.members) link.send('O', m, { v: 1, op: 'time', id: 'm1', t: host.atT, at: host.at });
    for (const m of host.members) link.send('O', m, rosterOp(host, 'O', null, T0 + 4 * MIN));
    link.flush(deliver);
    expect(invites.A![0]!.at).toBe(at0 + 15 * MIN);
    expect(invites.A![0]!.roster!.find((r) => r.who === 'A')!.s!.leaveAt).toBeNull();

    // B comes online: place, time and roster arrive newest first; B must end on the newest time.
    link.offline.delete('B');
    link.flush(deliver);
    expect(invites.B![0]!.state).toBe('placed');
    // Newest-first delivery means the place op (which sets at0) lands last; the newest op time must still win.
    expect(invites.B![0]!.at).toBe(at0 + 15 * MIN);

    // A is running 7 min late, twice: one notice. After a time move, it re-arms.
    const lateS = (n: number) => ({ phase: 'late' as const, leaveAt: null, lateMin: n, t: T0 + n * MIN });
    link.send('A', 'O', { v: 1, op: 'status', id: 'm1', t: T0 + 7 * MIN, s: lateS(7) });
    link.flush(deliver);
    link.send('A', 'O', { v: 1, op: 'status', id: 'm1', t: T0 + 8 * MIN, s: lateS(8) });
    link.flush(deliver);
    expect(lateNotices).toEqual(['A']);
    host = hostSetTime(host, host.at + 5 * MIN, T0 + 9 * MIN);
    link.send('A', 'O', { v: 1, op: 'status', id: 'm1', t: T0 + 9 * MIN, s: lateS(9) });
    link.flush(deliver);
    expect(lateNotices).toEqual(['A', 'A']);

    // B leaves the plan: dropped from the host and from the next roster.
    link.send('B', 'O', { v: 1, op: 'decline', id: 'm1', t: T0 + 10 * MIN });
    link.flush(deliver);
    expect(host.members).toEqual(['A']);
    expect(rosterOp(host, 'O', null, T0 + 11 * MIN).list.map((r) => r.who)).toEqual(['O', 'A']);

    // A stranger cannot inject a status.
    expect(hostReceive(host, 'mallory', { op: 'status', id: 'm1', s: lateS(30) }).mine).toBe(false);

    // Organizer cancels: A's card closes.
    link.send('O', 'A', { v: 1, op: 'cancel', id: 'm1', t: T0 + 12 * MIN });
    link.flush(deliver);
    expect(invites.A![0]!.state).toBe('cancelled');

    // Privacy: only the place op carries coordinates (the spot); nothing a member sends does, nor any relay.
    for (const { from, op } of link.sent) {
      if (op.op === 'place') continue;
      expect(JSON.stringify(op), `${from} ${op.op}`).not.toMatch(/"lat"|"lng"/);
    }
    // Members never receive another member's leave time.
    for (const { op } of link.sent) if (op.op === 'roster') for (const r of op.list) expect(r.s?.leaveAt ?? null).toBeNull();
  });
});
