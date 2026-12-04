import { describe, expect, it } from 'vitest';
import { apiKindOf, apiUnitsOf } from '../src/apiBudget';
import { destination, haversineM, type LatLng } from '../src/geo';
import {
  MEETUP,
  allAnswered,
  answerInvite,
  canCompute,
  cancelOrganizing,
  choose,
  convexHull,
  enclosingCircle,
  estimateDriveS,
  expireInvites,
  fairCentre,
  hullDistance,
  inviteOp,
  inviteeReceive,
  joinedMembers,
  markFailed,
  matrixCandidates,
  meetCandidates,
  meetCategoryUrl,
  meetMatrixUrl,
  organizerReceive,
  parseMeetCategory,
  parseMeetMatrix,
  parseMeetOp,
  pendingInvites,
  pickSuggestions,
  placeCards,
  rankMeetPoints,
  startOrganizing,
  type MeetCandidate,
  type MeetPerson,
  type MeetPoi,
  type MeetSuggestion,
} from '../src/meetup';

// Public landmarks only.
const MTL = { lat: 45.5017, lng: -73.5673 }; // Place Ville Marie area, Montréal
const QC = { lat: 46.8139, lng: -71.208 }; // Québec City, Parliament Hill
const TR = { lat: 46.343, lng: -72.5425 }; // Trois-Rivières, downtown
const NOW = 1_790_000_000_000;

const person = (id: string, p: LatLng, approx = false): MeetPerson => ({ id, ...p, approx });

/** Synthetic "road network": straight-line estimate × a per-person factor; `blocked` candidates have no route. */
function fakeMatrix(people: readonly LatLng[], cands: readonly LatLng[], opts: { factor?: number[]; blocked?: Set<number>; deadRows?: Set<number> } = {}) {
  return people.map((p, i) =>
    opts.deadRows?.has(i) ? cands.map(() => null) : cands.map((c, j) => (opts.blocked?.has(j) ? null : Math.round(estimateDriveS(p, c) * (opts.factor?.[i] ?? 1)))),
  );
}

describe('geometry', () => {
  it('enclosing circle of a pair is its midpoint; of a triangle covers all three', () => {
    const c2 = enclosingCircle([{ x: 0, y: 0 }, { x: 10, y: 0 }]);
    expect(c2).toMatchObject({ x: 5, y: 0, r: 5 });
    const pts = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 8 }, { x: 5, y: 2 }];
    const c = enclosingCircle(pts);
    for (const p of pts) expect(Math.hypot(p.x - c.x, p.y - c.y)).toBeLessThanOrEqual(c.r + 1e-6);
  });

  it('colinear points: the circle spans the two ends, the hull is a segment', () => {
    const pts = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 30, y: 0 }];
    expect(enclosingCircle(pts)).toMatchObject({ x: 15, y: 0, r: 15 });
    const hull = convexHull(pts);
    expect(hull).toHaveLength(2);
    expect(hullDistance(hull, { x: 20, y: 3 })).toBeCloseTo(3);
  });

  it('hull distance is 0 inside, positive outside', () => {
    const hull = convexHull([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]);
    expect(hullDistance(hull, { x: 5, y: 5 })).toBe(0);
    expect(hullDistance(hull, { x: 15, y: 5 })).toBeCloseTo(5);
  });
});

describe('candidates', () => {
  it('fair centre first, then centroid/median, rings, and only POIs inside the hull lens', () => {
    const people = [MTL, QC];
    const mid = fairCentre(people).centre;
    const pois: MeetPoi[] = [
      { id: 'near-mid', name: 'Café Mid', ...destination(mid, 90, 800) },
      { id: 'far-off', name: 'Far Diner', ...destination(mid, 0, 60_000) },
      { id: 'beyond-qc', name: 'Past Québec', ...destination(QC, 45, 30_000) },
    ];
    const c = meetCandidates(people, pois, 20);
    expect(c[0]!.id).toBe('centre');
    expect(haversineM(c[0]!, mid)).toBeLessThan(1);
    const ids = c.map((x) => x.id);
    expect(ids).toContain('poi:near-mid');
    expect(ids).not.toContain('poi:far-off');
    expect(ids).not.toContain('poi:beyond-qc');
    expect(ids.some((x) => x.startsWith('ring'))).toBe(true);
    expect(c.length).toBeLessThanOrEqual(20);
  });

  it('respects the slot limit and dedupes (centroid = centre for a pair)', () => {
    const c = meetCandidates([MTL, QC], [], 5);
    expect(c).toHaveLength(5);
    expect(c.filter((x) => x.kind === 'centre')).toHaveLength(1);
    for (let i = 0; i < c.length; i++) for (let j = i + 1; j < c.length; j++) expect(haversineM(c[i]!, c[j]!)).toBeGreaterThanOrEqual(MEETUP.dedupeM);
  });

  it('no candidates for fewer than two people', () => {
    expect(meetCandidates([MTL], [], 10)).toEqual([]);
    expect(rankMeetPoints([person('a', MTL)], [{ id: 'x', kind: 'centre', name: '', ...MTL }], null)).toEqual([]);
  });
});

/** End to end with the fake matrix. */
function solve(people: MeetPerson[], pois: MeetPoi[] = [], opts: Parameters<typeof fakeMatrix>[2] = {}, k = 20) {
  const cands = meetCandidates(people, pois, k);
  return { cands, top: rankMeetPoints(people, cands, fakeMatrix(people, cands, opts)) };
}

describe('ranking: minimax fairness', () => {
  it('2 people: the best spot is about halfway in time', () => {
    const { top } = solve([person('me', MTL), person('sam', QC)]);
    expect(top).toHaveLength(3);
    const [a, b] = top[0]!.etas;
    expect(Math.abs(a!.s - b!.s)).toBeLessThan(0.1 * top[0]!.maxS);
    expect(top[0]!.etas.every((e) => !e.approx)).toBe(true);
  });

  it('2 people, one on slow roads: the spot moves toward the slow side (equal times, not equal distances)', () => {
    const people = [person('me', MTL), person('sam', QC)];
    const { top } = solve(people, [], { factor: [1, 1.6] });
    // Closer to Québec City than the geometric midpoint is.
    expect(haversineM(top[0]!, QC)).toBeLessThan(haversineM(top[0]!, MTL));
  });

  it('5 people: suggestions are distinct and ranked by slowest ETA within the tolerance band', () => {
    const people = [person('a', MTL), person('b', QC), person('c', TR), person('d', destination(TR, 200, 25_000)), person('e', destination(MTL, 60, 40_000))];
    const { top, cands } = solve(people);
    expect(cands.length).toBeLessThanOrEqual(20);
    expect(top).toHaveLength(3);
    for (let i = 0; i < top.length; i++) for (let j = i + 1; j < top.length; j++) expect(haversineM(top[i]!, top[j]!)).toBeGreaterThanOrEqual(MEETUP.minSepM);
    expect(top[0]!.maxS).toBeLessThanOrEqual(top[1]!.maxS + MEETUP.tieTolS);
    expect(top[0]!.etas.map((e) => e.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    // No suggestion is worse for its slowest person than meeting at someone's door would be for the group.
    const atDoor = Math.min(...people.map((p) => Math.max(...people.map((q) => estimateDriveS(q, p)))));
    expect(top[0]!.maxS).toBeLessThan(atDoor);
  });

  it('colinear people: the fair spot is halfway between the two ends, not at the middle person', () => {
    const a = MTL;
    const b = destination(MTL, 45, 10_000);
    const c = destination(MTL, 45, 60_000);
    const { top } = solve([person('a', a), person('b', b), person('c', c)]);
    const half = destination(MTL, 45, 30_000);
    expect(haversineM(top[0]!, half)).toBeLessThan(6_000);
    expect(haversineM(top[0]!, b)).toBeGreaterThan(10_000);
  });

  it('one far outlier: the slowest drive is far shorter than meeting at the cluster centroid', () => {
    const cluster = [0, 90, 180, 270].map((b, i) => person(`c${i}`, destination(MTL, b, 3_000)));
    const people = [...cluster, person('far', QC)];
    const { top } = solve(people);
    const centroid = { lat: people.reduce((s, p) => s + p.lat, 0) / 5, lng: people.reduce((s, p) => s + p.lng, 0) / 5 };
    const atCentroid = Math.max(...people.map((p) => estimateDriveS(p, centroid)));
    expect(top[0]!.maxS).toBeLessThan(atCentroid * 0.8);
  });

  it('water / unreachable: a candidate with a null cell is never suggested', () => {
    const people = [person('me', MTL), person('sam', QC)];
    const cands = meetCandidates(people, [], 12);
    const m = fakeMatrix(people, cands, { blocked: new Set([0]) });
    const top = rankMeetPoints(people, cands, m);
    expect(top.map((s) => s.id)).not.toContain('centre');
    expect(top.length).toBeGreaterThan(0);
  });

  it('a person whose origin does not snap (whole row null) gets estimates instead of sinking every spot', () => {
    const people = [person('me', MTL), person('lake', QC, true)];
    const cands = meetCandidates(people, [], 10);
    const top = rankMeetPoints(people, cands, fakeMatrix(people, cands, { deadRows: new Set([1]) }));
    expect(top.length).toBe(3);
    expect(top[0]!.etas[0]!.approx).toBe(false);
    expect(top[0]!.etas[1]!.approx).toBe(true);
  });

  it('every candidate unreachable: falls back to estimates rather than nothing', () => {
    const people = [person('me', MTL), person('sam', QC)];
    const cands = meetCandidates(people, [], 8);
    const all = new Set(cands.map((_, j) => j));
    const top = rankMeetPoints(people, cands, fakeMatrix(people, cands, { blocked: all }));
    expect(top).toHaveLength(3);
    expect(top.every((s) => s.etas.every((e) => e.approx))).toBe(true);
  });

  it('offline (no matrix): straight-line estimates, all approximate', () => {
    const people = [person('me', MTL), person('sam', QC)];
    const top = rankMeetPoints(people, meetCandidates(people, [], 10), null);
    expect(top[0]!.id).toBe('centre');
    expect(top[0]!.etas.every((e) => e.approx)).toBe(true);
  });

  it('approximate positions mark their ETAs approximate even with routed times', () => {
    const people = [person('me', MTL), person('coarse', QC, true)];
    const { top } = solve(people);
    expect(top[0]!.etas.map((e) => e.approx)).toEqual([false, true]);
  });

  it('snaps: far-off-road spots are dropped; geometric spots take the snapped point and road name', () => {
    const people = [person('me', MTL), person('sam', QC)];
    const cands = meetCandidates(people, [], 6);
    const m = fakeMatrix(people, cands);
    const snaps = cands.map((c, j) => (j === 0 ? { location: c, name: 'Lake', distanceM: MEETUP.maxSnapM + 1 } : { location: destination(c, 0, 50), name: `Road ${j}`, distanceM: 50 }));
    const top = rankMeetPoints(people, cands, m, snaps);
    expect(top.map((s) => s.id)).not.toContain('centre');
    const j = cands.findIndex((c) => c.id === top[0]!.id);
    expect(top[0]!.name).toBe(`Road ${j}`);
    expect(haversineM(top[0]!, snaps[j]!.location)).toBeLessThan(1);
  });
});

describe('tie-break: minimax with tolerance, then total, named places preferred', () => {
  const s = (id: string, maxS: number, totalS: number, kind: MeetSuggestion['kind'] = 'ring', at: LatLng = destination(MTL, Number(id.length) * 37, 5_000 * Number(id.replace(/\D/g, '') || 1))): MeetSuggestion => ({
    id,
    kind,
    name: '',
    ...at,
    etas: [],
    maxS,
    totalS,
  });

  it('a strictly better slowest time beyond the tolerance wins over a lower total', () => {
    const top = pickSuggestions([s('a1', 1000, 1990), s('b2', 1000 + MEETUP.tieTolS + 1, 1100)], 2);
    expect(top[0]!.id).toBe('a1');
  });

  it('within the tolerance the lower total wins', () => {
    const top = pickSuggestions([s('a1', 1000, 1990), s('b2', 1000 + MEETUP.tieTolS - 1, 1500)], 2);
    expect(top[0]!.id).toBe('b2');
  });

  it('equal slowest time: lower total first; a named place wins a near-tie', () => {
    expect(pickSuggestions([s('a1', 900, 1800), s('b2', 900, 1700)], 1)[0]!.id).toBe('b2');
    expect(pickSuggestions([s('a1', 900, 1700), s('p2', 900, 1700 + MEETUP.poiBonusS - 1, 'poi')], 1)[0]!.id).toBe('p2');
  });

  it('spots closer than minSepM to a pick are skipped', () => {
    const top = pickSuggestions([s('a1', 900, 1800, 'ring', MTL), s('b2', 901, 1801, 'ring', destination(MTL, 0, MEETUP.minSepM - 50)), s('c3', 1200, 2400, 'ring', QC)], 3);
    expect(top.map((x) => x.id)).toEqual(['a1', 'c3']);
  });
});

describe('Matrix request (D60 budget)', () => {
  it('bills people × candidates, never the full square', () => {
    const people = [MTL, QC, TR];
    const cands = meetCandidates(people, [], matrixCandidates(3, 'ok'));
    const url = meetMatrixUrl(people, cands, 'pk.test');
    expect(apiKindOf(url)).toBe('matrix');
    expect(apiUnitsOf(url)).toBe(people.length * cands.length);
    expect(people.length + cands.length).toBeLessThanOrEqual(MEETUP.matrixMaxCoords);
    expect(url).toContain('/mapbox/driving/');
  });

  it('candidate count follows the budget level and remaining elements', () => {
    expect(matrixCandidates(2, 'ok')).toBe(23);
    expect(matrixCandidates(5, 'ok')).toBe(20);
    expect(matrixCandidates(12, 'ok')).toBe(10);
    expect(matrixCandidates(5, 'lean')).toBe(8);
    expect(matrixCandidates(5, 'off')).toBe(0);
    expect(matrixCandidates(5, 'ok', 12)).toBe(0);
    expect(matrixCandidates(1, 'ok')).toBe(0);
    for (let n = 2; n <= MEETUP.maxPeople; n++) expect(n * matrixCandidates(n, 'ok')).toBeLessThanOrEqual(MEETUP.maxElements);
  });

  it('parses a fixture response: nulls kept, snaps read, bad responses refused', () => {
    const res = {
      code: 'Ok',
      durations: [
        [600, null, 900],
        [700, 800, null],
      ],
      destinations: [
        { location: [-72.5, 46.3] as [number, number], name: 'Rue des Forges', distance: 12 },
        null,
        { location: [-72.4, 46.2] as [number, number], name: '', distance: 3 },
      ],
    };
    const p = parseMeetMatrix(res, 2, 3)!;
    expect(p.durations).toEqual([
      [600, null, 900],
      [700, 800, null],
    ]);
    expect(p.snaps[0]).toEqual({ location: { lat: 46.3, lng: -72.5 }, name: 'Rue des Forges', distanceM: 12 });
    expect(p.snaps[1]).toBeNull();
    expect(parseMeetMatrix({ code: 'NoRoute' }, 2, 3)).toBeNull();
    expect(parseMeetMatrix(null, 2, 3)).toBeNull();
  });
});

describe('named places (Search Box category)', () => {
  it('builds one category request and parses features', () => {
    const url = meetCategoryUrl(TR, 2000, 'pk.x', 'fr');
    expect(apiKindOf(url)).toBe('search');
    expect(url).toContain(`/category/${MEETUP.searchCategory}?`);
    const pois = parseMeetCategory({
      features: [
        { properties: { mapbox_id: 'm1', name: 'Café Morgane', poi_category: ['coffee shop'] }, geometry: { coordinates: [-72.54, 46.34] } },
        { properties: { name: '' }, geometry: { coordinates: [-72.54, 46.34] } },
        { properties: { name: 'Bad' }, geometry: { coordinates: [500, 46] } },
        null,
      ],
    });
    expect(pois).toEqual([{ id: 'm1', name: 'Café Morgane', lat: 46.34, lng: -72.54, category: 'coffee shop' }]);
    expect(parseMeetCategory({})).toEqual([]);
  });

  it('a named place inside the band is suggested by name', () => {
    const people = [person('me', MTL), person('sam', QC)];
    const mid = fairCentre(people).centre;
    const { top } = solve(people, [{ id: 'c', name: 'Halte', ...destination(mid, 120, 300) }]);
    expect(top.some((t) => t.kind === 'poi' && t.name === 'Halte')).toBe(true);
  });
});

describe('wire ops', () => {
  it('round-trips valid ops and refuses malformed ones', () => {
    const ops = [
      { v: 1, op: 'invite', id: 'm1', t: NOW, until: NOW + 120_000 },
      { v: 1, op: 'join', id: 'm1', t: NOW, lat: 46.3, lng: -72.5, acc: 10, prec: 'a' },
      { v: 1, op: 'decline', id: 'm1', t: NOW },
      { v: 1, op: 'cancel', id: 'm1', t: NOW },
      { v: 1, op: 'place', id: 'm1', t: NOW, place: { name: 'Halte', lat: 46, lng: -72, eta: 1200, approx: false } },
    ];
    for (const o of ops) expect(parseMeetOp(JSON.parse(JSON.stringify(o)))).toEqual(o);
    for (const bad of [
      null,
      'x',
      { v: 2, op: 'decline', id: 'm1', t: NOW },
      { v: 1, op: 'invite', id: 'm1', t: NOW, until: NOW - 1 },
      { v: 1, op: 'join', id: 'm1', t: NOW, lat: 95, lng: 0, acc: 1, prec: 'p' },
      { v: 1, op: 'join', id: 'm1', t: NOW, lat: 45, lng: 0, acc: 1, prec: 'x' },
      { v: 1, op: 'place', id: 'm1', t: NOW, place: { name: 3, lat: 1, lng: 1 } },
      { v: 1, op: 'future', id: 'm1', t: NOW },
      { v: 1, op: 'decline', id: '', t: NOW },
    ])
      expect(parseMeetOp(bad)).toBeNull();
  });

  it('ignores unknown extra fields (newer builds) and caps place names', () => {
    const o = parseMeetOp({ v: 1, op: 'place', id: 'm', t: NOW, extra: 1, place: { name: 'x'.repeat(200), lat: 1, lng: 2, eta: -5 } });
    expect(o).toEqual({ v: 1, op: 'place', id: 'm', t: NOW, place: { name: 'x'.repeat(60), lat: 1, lng: 2, eta: null, approx: false } });
  });
});

describe('organizer session', () => {
  const join = (id = 'm1', t = NOW + 1000) => ({ v: 1 as const, op: 'join' as const, id, t, lat: 46, lng: -72, acc: 20, prec: 'p' as const });

  it('live list: joins, declines, old builds, failures; can compute with one joiner', () => {
    let s = startOrganizing('m1', ['a', 'b', 'c', 'a'], ['old'], NOW);
    expect(s.members.map((m) => [m.id, m.status])).toEqual([
      ['a', 'waiting'],
      ['b', 'waiting'],
      ['c', 'waiting'],
      ['old', 'old'],
    ]);
    expect(inviteOp(s)).toEqual({ v: 1, op: 'invite', id: 'm1', t: NOW, until: NOW + MEETUP.gatherMs });
    expect(canCompute(s)).toBe(false);
    s = organizerReceive(s, 'a', join(), NOW + 2000).s;
    expect(canCompute(s)).toBe(true);
    s = organizerReceive(s, 'b', { v: 1, op: 'decline', id: 'm1', t: NOW }, NOW + 3000).s;
    expect(allAnswered(s)).toBe(false);
    s = markFailed(s, 'c');
    expect(allAnswered(s)).toBe(true);
    expect(joinedMembers(s).map((m) => m.id)).toEqual(['a']);
  });

  it('ignores strangers, other meetups, late joins and anything after the pick', () => {
    const s = startOrganizing('m1', ['a'], [], NOW);
    expect(organizerReceive(s, 'x', join(), NOW).changed).toBe(false);
    expect(organizerReceive(s, 'a', join('m2'), NOW).changed).toBe(false);
    expect(organizerReceive(s, 'a', join(), NOW + MEETUP.gatherMs + MEETUP.skewMs + 1).changed).toBe(false);
    const done = choose(organizerReceive(s, 'a', join(), NOW + 1).s, { name: 'X', lat: 1, lng: 1, eta: null, approx: false });
    expect(organizerReceive(done, 'a', join(), NOW + 2).changed).toBe(false);
  });

  it('a position stamped in the future is clamped to my clock', () => {
    const s = organizerReceive(startOrganizing('m1', ['a'], [], NOW), 'a', join('m1', NOW + 3_600_000), NOW + 5000).s;
    expect(s.members[0]!.pos!.t).toBe(NOW + 5000);
  });

  it('positions are wiped on pick and on cancel', () => {
    const s = organizerReceive(startOrganizing('m1', ['a'], [], NOW), 'a', join(), NOW + 1).s;
    expect(s.members[0]!.pos).toBeDefined();
    expect(choose(s, { name: 'X', lat: 1, lng: 1, eta: 1, approx: false }).members[0]!.pos).toBeUndefined();
    expect(cancelOrganizing(s).members[0]!.pos).toBeUndefined();
    expect(JSON.stringify(cancelOrganizing(s))).not.toContain('"lat":46');
  });
});

describe('invitee session', () => {
  const invite = (until = NOW + MEETUP.gatherMs) => ({ v: 1 as const, op: 'invite' as const, id: 'm1', t: NOW, until });
  const place = { v: 1 as const, op: 'place' as const, id: 'm1', t: NOW, place: { name: 'Halte', lat: 46, lng: -72, eta: 900, approx: false } };

  it('prompt → join → place card → expiry', () => {
    let r = inviteeReceive([], 'org', invite(), NOW + 1000);
    expect(r.effect).toBe('prompt');
    expect(pendingInvites(r.list)).toHaveLength(1);
    const joined = answerInvite(r.list, 'm1', 'joined', NOW + 2000)!;
    r = inviteeReceive(joined, 'org', place, NOW + 60_000);
    expect(r.effect).toBe('place');
    expect(placeCards(r.list)[0]!.place!.name).toBe('Halte');
    expect(placeCards(expireInvites(r.list, NOW + 60_000 + MEETUP.cardMs))).toHaveLength(0);
  });

  it('a place before joining, from someone else, or a duplicate invite is ignored', () => {
    const r = inviteeReceive([], 'org', invite(), NOW);
    expect(inviteeReceive(r.list, 'org', place, NOW).effect).toBe('ignored');
    expect(inviteeReceive(answerInvite(r.list, 'm1', 'joined', NOW)!, 'other', place, NOW).effect).toBe('ignored');
    expect(inviteeReceive(r.list, 'org', invite(), NOW).effect).toBe('ignored');
  });

  it('stale invites (relay catch-up) and muted senders are dropped; windows are capped on my clock', () => {
    expect(inviteeReceive([], 'org', invite(NOW + 1000), NOW + 1000 + MEETUP.skewMs).effect).toBe('ignored');
    expect(inviteeReceive([], 'org', invite(), NOW, true).effect).toBe('ignored');
    const r = inviteeReceive([], 'org', invite(NOW + 86_400_000), NOW);
    expect(r.list[0]!.until).toBe(NOW + MEETUP.gatherMs + MEETUP.skewMs);
  });

  it('cancel closes a pending or joined invite; answering a lapsed one is refused', () => {
    const r = inviteeReceive([], 'org', invite(), NOW);
    expect(inviteeReceive(r.list, 'org', { v: 1, op: 'cancel', id: 'm1', t: NOW }, NOW).list[0]!.state).toBe('cancelled');
    expect(answerInvite(r.list, 'm1', 'joined', NOW + MEETUP.gatherMs + 2 * MEETUP.skewMs + 1)).toBeNull();
    expect(expireInvites(r.list, NOW + MEETUP.gatherMs + MEETUP.skewMs + 1)[0]!.state).toBe('expired');
  });
});

describe('tunables', () => {
  it('stay coherent', () => {
    expect(MEETUP.gatherMs).toBe(120_000);
    expect(MEETUP.leanElements).toBeLessThan(MEETUP.maxElements);
    expect(MEETUP.maxPeople + MEETUP.minCandidates).toBeLessThanOrEqual(MEETUP.matrixMaxCoords);
    expect(MEETUP.minSepM).toBeGreaterThan(MEETUP.dedupeM);
    const c: MeetCandidate[] = meetCandidates([MTL, QC], [], MEETUP.offlineCandidates);
    expect(c.length).toBeLessThanOrEqual(MEETUP.offlineCandidates);
  });
});
