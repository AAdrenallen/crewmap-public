/**
 * Regression properties: one fast-check property per past bug fix in pure logic (table in docs/LEARNINGS.md,
 * "Fix regressions as properties"). Each property failed against the pre-fix code and passes now. Fixed seeds.
 */
import fc from 'fast-check';
import * as Y from 'yjs';
import { describe, it } from 'vitest';
import { coarsen, decodePolyline, destination, encodePolyline, polylineChunks, type LatLng } from '../src/geo';
import { RoadDepartureDetector } from '../src/driving/roadDeparture';
import { RiskyEventDetector } from '../src/driving/riskyEvents';
import type { LocationSample, TripPoint } from '../src/driving/types';
import { matchRepeatRoute, type RouteSignature } from '../src/navigation/ghost';
import { eventsOnCrossing, QC_CROSSINGS } from '../src/navigation/crossings';
import { isConditionalActive } from '../src/navigation/timeWindow';
import {
  COPILOT,
  CONVOY,
  FallBehindWatch,
  SPOT_HAZARD_KINDS,
  copilotDiverged,
  copilotPeerSilent,
  parseCopilotOp,
  parseOp,
} from '../src/companions';
import { buildPostcard, type PostcardFix } from '../src/trips';
import { CheckInMonitor, type StopVerdict } from '../src/safety';
import { createList, listAdd, listRemove, readLists, sharePlace } from '../src/places/collab';

const SEED = 20261212;
const run = { seed: SEED, numRuns: 200 } as const;
const lat = fc.double({ min: -89.9, max: 89.9, noNaN: true });
const lng = fc.double({ min: -179.9, max: 179.9, noNaN: true });
const T0 = Date.UTC(2026, 6, 4, 18, 0, 0);

describe('geo fixes (b0a88f8)', () => {
  it('destination keeps lng in [-180, 180) for unwrapped inputs', () => {
    fc.assert(
      fc.property(lat, fc.double({ min: -900, max: 900, noNaN: true }), fc.double({ min: 0, max: 360, noNaN: true }), fc.double({ min: 0, max: 5e6, noNaN: true }), (la, ln, b, d) => {
        const p = destination({ lat: la, lng: ln }, b, d);
        return Number.isFinite(p.lat) && p.lng >= -180 && p.lng < 180;
      }),
      run,
    );
  });

  it('polylineChunks boxes contain every point even with a negative pad', () => {
    fc.assert(
      fc.property(fc.array(fc.record({ lat: fc.double({ min: 45, max: 46, noNaN: true }), lng: fc.double({ min: -74, max: -73, noNaN: true }) }), { minLength: 2, maxLength: 80 }), fc.double({ min: -500, max: 0, noNaN: true }), (line, padM) => {
        const { chunks } = polylineChunks(line, padM);
        return chunks.every((c) => line.slice(c.lo, c.hi + 1).every((p) => p.lat >= c.box.south && p.lat <= c.box.north && p.lng >= c.box.west && p.lng <= c.box.east));
      }),
      run,
    );
  });

  it('decodePolyline on a truncated string never yields NaN', () => {
    fc.assert(
      fc.property(fc.array(fc.record({ lat, lng }), { minLength: 1, maxLength: 10 }), fc.nat(), (pts, cut) => {
        const s = encodePolyline(pts);
        const out = decodePolyline(s.slice(0, cut % (s.length + 1)));
        // Only whole points come back, each equal to the original (no half-decoded tail point).
        return out.length <= pts.length && out.every((p, i) => Math.abs(p.lat - pts[i]!.lat) < 1e-5 && Math.abs(p.lng - pts[i]!.lng) < 1e-5);
      }),
      run,
    );
  });

  it('encode/decode round-trips deltas >= 2^30 (precision 7)', () => {
    fc.assert(
      // First point near the meridian (small absolute value), then an eastward jump of 108–179° (delta ≥ 2^30 at 1e7).
      fc.property(fc.double({ min: -90, max: 90, noNaN: true }), fc.double({ min: -1, max: 0, noNaN: true }), fc.double({ min: 108, max: 179, noNaN: true }), (la, west, jump) => {
        const pts = [{ lat: la, lng: west }, { lat: la, lng: west + jump }];
        const back = decodePolyline(encodePolyline(pts, 7), 7);
        return back.length === 2 && back.every((p, i) => Math.abs(p.lng - pts[i]!.lng) < 1e-6 && Math.abs(p.lat - la) < 1e-6);
      }),
      run,
    );
  });

  it('coarsen is finite and in range for any cell size and unwrapped lng', () => {
    fc.assert(
      fc.property(fc.double({ min: -90, max: 90, noNaN: true }), fc.double({ min: -1000, max: 1000, noNaN: true }), fc.oneof(fc.constantFrom(0, -10, NaN, Infinity), fc.double({ min: 1, max: 50_000, noNaN: true })), (la, ln, cell) => {
        const c = coarsen({ lat: la, lng: ln }, cell);
        return Number.isFinite(c.lat) && Number.isFinite(c.lng) && c.lat >= -90 && c.lat <= 90 && c.lng >= -180 && c.lng < 180;
      }),
      run,
    );
  });
});

describe('road departure ignores glitches (8445219)', () => {
  it('a swerve-and-stop whose position never moves never fires', () => {
    fc.assert(
      fc.property(fc.double({ min: 16, max: 33, noNaN: true }), fc.integer({ min: 0, max: 359 }), fc.integer({ min: 25, max: 60 }), (v, h0, turn) => {
        const det = new RoadDepartureDetector();
        const start = { lat: 45.5017, lng: -73.5673 };
        let t = T0;
        let at: LatLng = start;
        const fixes: LocationSample[] = [];
        for (let i = 0; i < 12; i++) {
          at = destination(start, h0, v * i);
          fixes.push({ t, ...at, speed: v, heading: h0, accuracy: 5 });
          t += 1000;
        }
        // Swerve, then speeds fall to 0 while the reported position is frozen (tower jump / held fix).
        at = destination(at, h0, v);
        for (const k of [0.9, 0.4, 0]) {
          fixes.push({ t, ...at, speed: v * k, heading: (h0 + turn) % 360, accuracy: 5 });
          t += 1000;
        }
        return fixes.every((f) => det.fix(f) === null);
      }),
      run,
    );
  });
});

describe('crash confirm window (151bb79)', () => {
  it('a spike followed by a stop 6.5–15 s later (normal stop at a light) is not a crash', () => {
    fc.assert(
      fc.property(fc.double({ min: 8, max: 30, noNaN: true }), fc.integer({ min: 7, max: 15 }), (v, stopAfterS) => {
        const d = new RiskyEventDetector('t', undefined, () => 12);
        const pt = (t: number, speed: number): TripPoint => ({ t, lat: 45.5, lng: -73.56, speed, heading: 90, limitKph: null });
        d.onPoint(pt(T0, v));
        d.onImu({ t: T0 + 100, magnitude: 45 });
        const evs = [];
        for (let s = 1; s <= stopAfterS; s++) evs.push(...d.onPoint(pt(T0 + 100 + s * 1000, s === stopAfterS ? 0 : v)));
        return !evs.some((e) => e.kind === 'crash');
      }),
      run,
    );
  });
});

describe('ghost repeat route (abc6134)', () => {
  it('with several matching drives and none clean, the fastest one is picked', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 60, max: 5000 }), { minLength: 2, maxLength: 6 }), (durs) => {
        const a = { lat: 45.5017, lng: -73.5673 };
        const b = { lat: 45.52, lng: -73.6 };
        const sigs: RouteSignature[] = durs.map((d, i) => ({ tripId: `t${i}`, start: a, end: b, durationS: d, distanceM: 5000, n: 500, clean: false, endedAt: i, usedAt: i }));
        return matchRepeatRoute(a, b, sigs)?.durationS === Math.min(...durs);
      }),
      run,
    );
  });
});

describe('convoy spot keeps its source car (e03f8c0)', () => {
  it('parseOp round-trips sourceCarDriverId', () => {
    fc.assert(
      fc.property(fc.constantFrom(...SPOT_HAZARD_KINDS), lat, lng, fc.string({ minLength: 1, maxLength: 128 }), (kind, la, ln, driver) => {
        const op = { v: 1, op: 'convoy-spot', sid: 's1', t: T0, kind, lat: la, lng: ln, sourceCarDriverId: driver };
        const p = parseOp(op) as { sourceCarDriverId?: string } | null;
        return p?.sourceCarDriverId === driver;
      }),
      run,
    );
  });
});

describe('postcard orbit-safe bounds (f1e1ce8)', () => {
  it('every sample lies inside the inscribed circle of the bounds, for any drive shape', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.double({ min: -0.05, max: 0.05, noNaN: true }), fc.double({ min: -0.05, max: 0.05, noNaN: true })), { minLength: 2, maxLength: 40 }), (steps) => {
        let p = { lat: 48.8738, lng: 2.295 };
        const points: PostcardFix[] = steps.map(([dLat, dLng], i) => {
          p = { lat: p.lat + dLat, lng: p.lng + dLng };
          return { t: T0 + i * 10_000, ...p };
        });
        const s = buildPostcard({ trip: { startedAt: T0, endedAt: points.at(-1)!.t, distanceM: 1000, durationS: 100, points }, me: { id: 'me', name: 'You', rideId: 'hatch', avatarId: 'a1' }, crew: [], title: 'x' });
        if (!s) return true;
        const c = { lat: (s.bounds.north + s.bounds.south) / 2, lng: (s.bounds.east + s.bounds.west) / 2 };
        const half = ((s.bounds.north - s.bounds.south) / 2) * 111_320;
        const halfEW = ((s.bounds.east - s.bounds.west) / 2) * 111_320 * Math.cos((c.lat * Math.PI) / 180);
        const r = Math.min(half, halfEW);
        return s.tracks.every((tr) =>
          tr.samples.every((x) => Math.hypot((x[1] - c.lat) * 111_320, (x[2] - c.lng) * 111_320 * Math.cos((c.lat * Math.PI) / 180)) <= r + 1),
        );
      }),
      { seed: SEED, numRuns: 100 },
    );
  });
});

describe('co-pilot (2b98fb8, 68c0f69)', () => {
  it('a coarse fix never counts as divergence, however far off', () => {
    fc.assert(
      fc.property(fc.double({ min: COPILOT.divergeMaxAccM + 0.1, max: 5000, noNaN: true }), fc.double({ min: 0, max: 5000, noNaN: true }), fc.integer({ min: 0, max: 359 }), (acc, off, b) => {
        const drv = { t: T0, lat: 45.5, lng: -73.56, spd: 20, hdg: 90 };
        const mine = { ...destination(drv, b, off), t: T0 + COPILOT.divergeHoldMs + 1, spd: 0, hdg: 0, acc };
        const r = copilotDiverged(mine, [{ ...drv, t: mine.t }], T0);
        return !r.unpair && r.since === T0;
      }),
      run,
    );
  });

  it('copilot-ping parses and the driver stops only after peer silence', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 64 }), fc.integer({ min: 0, max: 200_000 }), (sid, dt) => {
        const ok = parseCopilotOp({ v: 1, op: 'copilot-ping', sid, t: T0 })?.op === 'copilot-ping';
        return ok && copilotPeerSilent(T0, T0 + dt) === dt > COPILOT.peerSilenceMs;
      }),
      run,
    );
  });
});

describe('crossings and time windows (d5e5cf3)', () => {
  const champlain = QC_CROSSINGS.find((c) => c.id === 'champlain')!;
  it('a short alias ("a10") matches as a whole word near the span, never inside another word', () => {
    fc.assert(
      fc.property(fc.double({ min: 0.001, max: 0.049, noNaN: true }), fc.constantFrom('a10', 'A10', 'a-10'), fc.constantFrom('', 'ra10x '), (pad, alias, noise) => {
        const e = { id: 'quebec:1', type: 'closure', lat: champlain.bbox.north + pad, lng: champlain.bbox.west + 0.01, street: `Autoroute ${alias}`, description: noise };
        const decoy = { ...e, id: 'quebec:2', street: 'rue Pa10ma' };
        const hits = eventsOnCrossing(champlain, [e, decoy]).map((x) => x.id);
        return hits.includes('quebec:1') && !hits.includes('quebec:2');
      }),
      run,
    );
  });

  it('a comma-space list of time ranges is honoured like the comma-only form', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 24 * 60 * 7 - 1 }), (m) => {
        const now = Date.UTC(2026, 9, 5) + m * 60_000; // Monday 5 Oct 2026, UTC
        return isConditionalActive('Mo-Fr 07:00-09:00, 15:00-17:00', now, 0) === isConditionalActive('Mo-Fr 07:00-09:00,15:00-17:00', now, 0);
      }),
      { seed: SEED, numRuns: 400 },
    );
  });
});

describe('convoy fall-behind and shared lists (fa94844)', () => {
  it('a member flagged off-route is "caught up" once back on route even with no time gap known', () => {
    fc.assert(
      fc.property(fc.integer({ min: CONVOY.fallOffHoldMs, max: 200_000 }), fc.integer({ min: CONVOY.fallCaughtHoldMs, max: 60_000 }), (offMs, backMs) => {
        const w = new FallBehindWatch();
        const evs = [];
        let now = T0;
        for (; now <= T0 + offMs; now += 1000) evs.push(w.update({ arrived: false, onRoute: false, gapS: null, stopped: false, othersMoving: true }, now));
        const end = now + backMs;
        for (; now <= end; now += 1000) evs.push(w.update({ arrived: false, onRoute: true, gapS: null, stopped: false, othersMoving: true }, now));
        const kinds = evs.filter((e) => e).map((e) => e!.kind);
        return kinds[0] === 'behind' && kinds.includes('caught');
      }),
      { seed: SEED, numRuns: 50 },
    );
  });

  it('only audience members can remove a shared place from a list', () => {
    fc.assert(
      fc.property(fc.constantFrom('o', 'f', 'x', 'y'), (who) => {
        const m = new Y.Doc().getMap('c');
        const s = { get: (k: string) => m.get(k), set: (k: string, v: unknown) => m.set(k, v), delete: (k: string) => m.delete(k), keys: () => m.keys() };
        sharePlace(s, 'o', 'p1', { name: 'Cabin', lat: 45.5, lng: -73.5, radiusM: 150, notes: '', icon: 'home' }, { members: ['f'] }, 1);
        createList(s, 'o', 'L', 'Trips', 1);
        listAdd(s, 'L', 'p1', 'o', 2);
        const allowed = who === 'o' || who === 'f';
        const removed = listRemove(s, 'L', 'p1', who);
        const still = readLists(s, 'o').find((l) => l.id === 'L')!.placeIds.includes('p1');
        return removed === allowed && still === !allowed;
      }),
      { seed: SEED, numRuns: 40 },
    );
  });
});

describe('check-in "I\'m OK" from the crash notice (1a88ce4)', () => {
  it('answering before the ask comes up means nobody is ever asked or alerted', () => {
    fc.assert(
      fc.property(fc.double({ min: 12, max: 30, noNaN: true }), fc.integer({ min: 1, max: 40 }), (v, answerS) => {
        const m = new CheckInMonitor(5);
        const at = { lat: 45.5017, lng: -73.5673 };
        let t = T0;
        const acts = [];
        for (let i = 60; i > 0; i--) {
          acts.push(...m.fix({ t, ...destination(at, 270, v * i), speed: v, heading: 90, accuracy: 6 }));
          t += 1000;
        }
        const still = t;
        m.crash(still + 1000);
        const ask = () => ({ ask: true }) as unknown as StopVerdict;
        for (let i = 0; i < 400; i++) {
          acts.push(...m.fix({ t, ...at, speed: 0, heading: null, accuracy: 6 }));
          if (t === still + answerS * 1000) acts.push(...m.answer(t));
          acts.push(...m.tick(t, ask));
          t += 1000;
        }
        return acts.length === 1 && acts[0]!.kind === 'dismiss';
      }),
      { seed: SEED, numRuns: 30 },
    );
  });
});
