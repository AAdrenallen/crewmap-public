import { describe, expect, it } from 'vitest';
import {
  PotholeDebouncer,
  angleDiffDeg,
  bboxContains,
  bboxOf,
  boxIoU,
  classifyMapboxHttpError,
  coarsen,
  decodePolyline,
  decodeYoloxOutput,
  dedupeNearby,
  destination,
  encodePolyline,
  haversineM,
  letterboxRgbaToBgrNchw,
  maskMapboxToken,
  mayRunDashcam,
  normalizeDeg,
  selectVoiceClipId,
  validateMapboxToken,
  DASHCAM,
  type DashcamBox,
  type LatLng,
} from './index';
import { presenceFreshAt } from './location';
import { etaTargetsFor, forgetEtaTarget, rememberEtaTarget, type EtaTargetMap } from './insight';
import { EN_VOICE_CLIP_SPECS } from './voiceClip';

function makeRng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const randBetween = (rng: () => number, lo: number, hi: number) => lo + rng() * (hi - lo);

describe('Formal invariants & regression properties (packages/shared)', () => {
  it('Geo metric space: haversineM is finite, symmetric, zero on self, and satisfies triangle inequality', () => {
    const rng = makeRng(101);
    const edges: LatLng[] = [
      { lat: 0, lng: 0 },
      { lat: 89.999, lng: 179.999 },
      { lat: -89.999, lng: -179.999 },
      { lat: 90, lng: 0 },
      { lat: -90, lng: 0 },
    ];
    for (let i = 0; i < 200; i++) {
      const a = i < edges.length ? edges[i]! : { lat: randBetween(rng, -90, 90), lng: randBetween(rng, -180, 180) };
      const b = i < edges.length ? edges[(i + 1) % edges.length]! : { lat: randBetween(rng, -90, 90), lng: randBetween(rng, -180, 180) };
      const c = { lat: randBetween(rng, -90, 90), lng: randBetween(rng, -180, 180) };

      const dAA = haversineM(a, a);
      const dAB = haversineM(a, b);
      const dBA = haversineM(b, a);
      const dBC = haversineM(b, c);
      const dAC = haversineM(a, c);

      expect(Number.isFinite(dAB)).toBe(true);
      expect(dAA).toBe(0);
      expect(dAB).toBeGreaterThanOrEqual(0);
      expect(Math.abs(dAB - dBA)).toBeLessThan(1e-6);
      expect(dAC).toBeLessThanOrEqual(dAB + dBC + 1e-3);
    }
  });

  it('Spherical closure: destination and coarsen always return finite in-range coordinates incl. poles & antimeridian', () => {
    const rng = makeRng(202);
    const anchors: LatLng[] = [
      { lat: 90, lng: 0 },
      { lat: -90, lng: 180 },
      { lat: 0, lng: 179.999 },
      { lat: 0, lng: -179.999 },
      { lat: 89.999, lng: -179.999 },
    ];
    for (let i = 0; i < 250; i++) {
      const p = i < anchors.length ? anchors[i]! : { lat: randBetween(rng, -90, 90), lng: randBetween(rng, -180, 180) };
      const brg = randBetween(rng, -720, 720);
      const dist = i % 5 === 0 ? randBetween(rng, 100_000, 15_000_000) : randBetween(rng, 0, 50_000);
      const dst = destination(p, brg, dist);
      expect(Number.isFinite(dst.lat) && dst.lat >= -90 && dst.lat <= 90).toBe(true);
      expect(Number.isFinite(dst.lng) && dst.lng >= -180 && dst.lng < 180).toBe(true);

      const cell = i % 2 === 0 ? randBetween(rng, 50, 5000) : 1000;
      const coarse = coarsen(p, cell);
      expect(Number.isFinite(coarse.lat) && coarse.lat >= -90 && coarse.lat <= 90).toBe(true);
      expect(Number.isFinite(coarse.lng) && coarse.lng >= -180 && coarse.lng < 180).toBe(true);
    }
    // Edge counterexamples: invalid cellM / unwrapped lng / negative polylineChunks pad never emit NaN or inverted boxes.
    expect(coarsen({ lat: 45, lng: 365 }, 1000)).toEqual(coarsen({ lat: 45, lng: 5 }, 1000));
    expect(coarsen({ lat: 45, lng: -73 }, 0)).toEqual({ lat: 45, lng: -73 });
    expect(coarsen({ lat: 45, lng: -73 }, Number.POSITIVE_INFINITY)).toEqual({ lat: 45, lng: -73 });
    const poleBox = bboxOf([{ lat: 90, lng: 0 }, { lat: -90, lng: 0 }], 500);
    expect(Number.isFinite(poleBox.west) && Number.isFinite(poleBox.east)).toBe(true);
    expect(bboxContains(bboxOf([{ lat: 45.5, lng: -73.5 }], 100), { lat: 45.5, lng: -73.5 })).toBe(true);
  });

  it('Angles & polyline coding: normalizeDeg [0,360), angleDiffDeg (-180,180], roundtrip & truncation safety', () => {
    const rng = makeRng(303);
    for (let i = 0; i < 200; i++) {
      const a = randBetween(rng, -1080, 1080);
      const b = randBetween(rng, -1080, 1080);
      const n = normalizeDeg(a);
      const d = angleDiffDeg(a, b);
      expect(n >= 0 && n < 360).toBe(true);
      expect(d > -180 && d <= 180).toBe(true);
      expect(Math.abs(normalizeDeg(a + d) - normalizeDeg(b))).toBeLessThan(1e-9);
    }

    for (let trial = 0; trial < 100; trial++) {
      const len = 1 + Math.floor(rng() * 12);
      const pts: LatLng[] = Array.from({ length: len }, () => ({
        lat: Number(randBetween(rng, -85, 85).toFixed(5)),
        lng: Number(randBetween(rng, -179, 179).toFixed(5)),
      }));
      const prec = trial % 2 === 0 ? 5 : 6;
      const enc = encodePolyline(pts, prec);
      const dec = decodePolyline(enc, prec);
      expect(dec).toHaveLength(pts.length);
      for (let j = 0; j < pts.length; j++) {
        expect(Math.abs(dec[j]!.lat - pts[j]!.lat)).toBeLessThan(2e-5);
        expect(Math.abs(dec[j]!.lng - pts[j]!.lng)).toBeLessThan(2e-5);
      }
      // Regression property: truncating an encoded polyline at any byte never invents NaN or partial tail points.
      if (enc.length > 2) {
        const cut = 1 + Math.floor(rng() * (enc.length - 1));
        const partial = decodePolyline(enc.slice(0, cut), prec);
        for (const p of partial) expect(Number.isFinite(p.lat) && Number.isFinite(p.lng)).toBe(true);
        expect(partial.length).toBeLessThanOrEqual(pts.length);
      }
    }
    // Large delta roundtrip (precision 7 near antimeridian: |delta| >= 2^30) stays lossless via >>> 1.
    const big = [{ lat: 0, lng: 0 }, { lat: 0, lng: 180 }];
    expect(decodePolyline(encodePolyline(big, 7), 7)[1]!.lng).toBeCloseTo(180, 6);
  });

  it('dedupeNearby invariant: matches O(N^2) oracle exactly and is idempotent under diacritics & case', () => {
    const rng = makeRng(404);
    const names = ['Café', 'Cafe', 'CAFÉ ', 'Station Nord', 'Statiôn Nord', 'Boulangerie', 'Park'];
    const naiveDedupe = <T extends LatLng & { name: string }>(items: T[], radiusM: number) => {
      const key = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
      const out: T[] = [];
      const keys: string[] = [];
      for (const it of items) {
        const k = key(it.name);
        if (!out.some((prev, i) => keys[i] === k && haversineM(prev, it) <= radiusM)) {
          out.push(it);
          keys.push(k);
        }
      }
      return out;
    };

    for (let trial = 0; trial < 80; trial++) {
      const items = Array.from({ length: 40 }, (_, id) => ({
        id,
        lat: 45.5 + randBetween(rng, -0.005, 0.005),
        lng: -73.56 + randBetween(rng, -0.005, 0.005),
        name: names[Math.floor(rng() * names.length)]!,
      }));
      const radius = randBetween(rng, 50, 400);
      const fast = dedupeNearby(items, radius);
      const ref = naiveDedupe(items, radius);
      expect(fast.map((x) => x.id)).toEqual(ref.map((x) => x.id));
      expect(dedupeNearby(fast, radius).map((x) => x.id)).toEqual(fast.map((x) => x.id));
    }
  });

  it('Dashcam invariants: gate safety monotonicity, decode NaN/ROI/NMS guarantees, and 1-frame glitch rejection', () => {
    const rng = makeRng(505);
    const thermals = ['nominal', 'fair', 'serious', 'critical', null] as const;
    for (let i = 0; i < 300; i++) {
      const ctx = {
        optIn: rng() > 0.25,
        foreground: rng() > 0.25,
        driving: rng() > 0.25,
        charging: rng() > 0.5,
        chargingOnly: rng() > 0.4,
        batteryPct: Math.floor(randBetween(rng, 0, 101)),
        powerSave: rng() > 0.7,
        thermal: thermals[Math.floor(rng() * thermals.length)]!,
        speedKmh: randBetween(rng, 0, 130),
      };
      const res = mayRunDashcam(ctx);
      if (
        !ctx.optIn ||
        !ctx.foreground ||
        !ctx.driving ||
        ctx.speedKmh < DASHCAM.minSpeedKmh ||
        ctx.powerSave ||
        ctx.thermal === 'serious' ||
        ctx.thermal === 'critical' ||
        (ctx.chargingOnly && !ctx.charging) ||
        ctx.batteryPct < DASHCAM.minBatteryPct
      ) {
        expect(res.ok).toBe(false);
      } else {
        expect(res.ok).toBe(true);
      }
    }

    // Decode property: NaNs and sky boxes are never emitted; all remaining pairs have IoU <= nmsIou.
    for (let trial = 0; trial < 100; trial++) {
      const n = 20;
      const arr = new Float32Array(n * 7);
      for (let i = 0; i < n; i++) {
        const b = i * 7;
        arr[b] = i === 0 ? Number.NaN : randBetween(rng, 20, 400);
        arr[b + 1] = i === 1 ? Number.NaN : randBetween(rng, 0, 416);
        arr[b + 2] = randBetween(rng, -10, 100);
        arr[b + 3] = randBetween(rng, -10, 100);
        arr[b + 4] = i === 2 ? Number.NaN : randBetween(rng, 0, 1);
        arr[b + 5] = randBetween(rng, 0, 1);
        arr[b + 6] = randBetween(rng, 0, 1);
      }
      const boxes: DashcamBox[] = decodeYoloxOutput(arr, n);
      for (let i = 0; i < boxes.length; i++) {
        const a = boxes[i]!;
        const cy = (a.y1 + a.y2) / 2;
        expect(Number.isFinite(a.score) && a.score >= DASHCAM.confPothole).toBe(true);
        expect(cy).toBeGreaterThanOrEqual(DASHCAM.roiMinYFrac * DASHCAM.input - 1e-4);
        for (let j = i + 1; j < boxes.length; j++) {
          expect(boxIoU(a, boxes[j]!)).toBeLessThanOrEqual(DASHCAM.nmsIou + 1e-6);
        }
      }
    }

    // Buffer reuse invariant: letterbox output matches freshly allocated output identically.
    const rgba = new Uint8Array(64 * 36 * 4);
    for (let i = 0; i < rgba.length; i++) rgba[i] = Math.floor(rng() * 256);
    const fresh = letterboxRgbaToBgrNchw(rgba, 64, 36);
    const reusedBuf = new Float32Array(3 * DASHCAM.input * DASHCAM.input);
    const reused = letterboxRgbaToBgrNchw(rgba, 64, 36, DASHCAM.input, DASHCAM.padValue, reusedBuf);
    expect(reused.tensor).toBe(reusedBuf);
    expect(Array.from(reused.tensor.slice(0, 64))).toEqual(Array.from(fresh.tensor.slice(0, 64)));

    // Single-frame pothole glitches never confirm across alternating empty frames.
    const deb = new PotholeDebouncer();
    const b: DashcamBox = { x1: 100, y1: 220, x2: 150, y2: 260, score: 0.85, classId: 0 };
    for (let t = 0; t < 20; t++) {
      expect(deb.push(t % 2 === 0 ? [b] : [], { lat: 45.5, lng: -73.57 }, t * 500)).toBeNull();
    }
  });

  it('T8/T9/ClockSkew/D132 properties: Mapbox key safety, voice routing, clock skew clamp, and ETA memory', () => {
    const rng = makeRng(606);
    const alpha = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-';
    for (let i = 0; i < 100; i++) {
      const tok =
        'pk.' +
        Array.from({ length: 40 }, () => alpha[Math.floor(rng() * alpha.length)]!).join('') +
        '.' +
        Array.from({ length: 20 }, () => alpha[Math.floor(rng() * alpha.length)]!).join('');
      const v = validateMapboxToken(`  ${tok} `);
      expect(v).toEqual({ ok: true, token: tok });
      const masked = maskMapboxToken(tok);
      expect(masked.length).toBeLessThan(tok.length);
      expect(masked.startsWith('pk.')).toBe(true);
      expect(validateMapboxToken(tok.replace('pk.', 'sk.')).ok).toBe(false);
    }
    expect(classifyMapboxHttpError(401)).toBe('invalid');
    expect(classifyMapboxHttpError(403)).toBe('invalid');
    expect(classifyMapboxHttpError(429)).toBe('quota');
    expect(classifyMapboxHttpError(500)).toBeNull();

    const ids = new Set<string>(EN_VOICE_CLIP_SPECS.map((s) => s.id));
    for (const lang of ['fr', 'ru'] as const) {
      for (const spec of EN_VOICE_CLIP_SPECS) {
        expect(selectVoiceClipId({ lang, text: spec.text, hasDynamicNames: false, availableIds: ids })).toBeNull();
      }
    }
    for (const spec of EN_VOICE_CLIP_SPECS) {
      expect(selectVoiceClipId({ lang: 'en', text: spec.text, hasDynamicNames: true, availableIds: ids })).toBeNull();
    }

    // Clock skew clamp invariant: future `seen` never exceeds `receivedAt`.
    for (let i = 0; i < 100; i++) {
      const t = 1_700_000_000_000 + Math.floor(rng() * 1e7);
      const recv = t + Math.floor(rng() * 120_000);
      const seen = t + Math.floor(randBetween(rng, -60_000, 300_000));
      const fresh = presenceFreshAt({ t, seen, receivedAt: recv });
      expect(fresh).toBeGreaterThanOrEqual(t);
      expect(fresh).toBeLessThanOrEqual(recv);
    }

    // D132 remember/forget ETA target roundtrip invariant.
    let map: EtaTargetMap = {};
    const dest = { lat: 45.5, lng: -73.57 };
    const f1 = 'friend-alpha';
    const f2 = 'friend-beta';
    map = rememberEtaTarget(map, dest, f1, 1000);
    map = rememberEtaTarget(map, dest, f2, 2000);
    expect(etaTargetsFor(map, dest, () => true)).toContain(f1);
    map = forgetEtaTarget(map, dest, f1);
    expect(etaTargetsFor(map, dest, () => true)).toEqual([f2]);
  });
});
