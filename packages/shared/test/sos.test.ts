import { describe, expect, it } from 'vitest';
import { parseSos, SOS, SosInbox, SosSession, sosSenderEffects, type SosMsg } from '../src/safety';

const T0 = 1_780_000_000_000;
const fix = (t: number) => ({ t, lat: 46.8139, lng: -71.208, acc: 8.4 });
let n = 0;
const session = () => new SosSession(() => `sos${++n}`);

describe('SOS tunables', () => {
  it('are sane: hold to confirm, repeats inside the max, gap below repeat', () => {
    expect(SOS.holdMs).toBe(3000);
    expect(SOS.minGapS).toBeLessThan(SOS.repeatS);
    expect(SOS.repeatS).toBeLessThan(SOS.maxDurationS);
    expect(SOS.maxStartsPerHour).toBeGreaterThanOrEqual(1);
  });
});

describe('SosSession', () => {
  it('starts with the precise position, repeats every repeatS, auto-stops at the max', () => {
    const s = session();
    s.fix(fix(T0 - 1000), T0 - 1000);
    const start = s.start(T0, 0.42);
    expect(start).toMatchObject({ s: 'start', lat: 46.8139, lng: -71.208, acc: 8, bat: 0.42, until: T0 + SOS.maxDurationS * 1000 });
    expect(s.tick(T0 + SOS.repeatS * 1000 - 1)).toBeNull();
    expect(s.tick(T0 + SOS.repeatS * 1000)).toMatchObject({ s: 'update' });
    const sent: SosMsg[] = [];
    for (let t = T0 + SOS.repeatS * 1000; t <= T0 + SOS.maxDurationS * 1000; t += 1000) {
      const m = s.tick(t);
      if (m) sent.push(m);
    }
    expect(sent.at(-1)).toMatchObject({ s: 'stop' });
    expect(s.active).toBe(false);
    expect(sent.filter((m) => m.s === 'update').length).toBe(SOS.maxDurationS / SOS.repeatS - 2); // minus the start and the first update above
    expect(s.tick(T0 + 2 * SOS.maxDurationS * 1000)).toBeNull();
  });

  it('cancel stops at once; a second start while active is ignored', () => {
    const s = session();
    const a = s.start(T0);
    expect(s.start(T0 + 1000)).toBeNull();
    expect(s.cancel(T0 + 2000)).toEqual({ v: 1, s: 'stop', id: a!.id, t: T0 + 2000 });
    expect(s.cancel(T0 + 3000)).toBeNull();
    expect(s.dueAt()).toBeNull();
  });

  it('without a fix, starts position-less and sends the first fix right away', () => {
    const s = session();
    expect(s.start(T0)).toMatchObject({ lat: null, lng: null });
    expect(s.fix(fix(T0 + 20_000), T0 + 20_000)).toMatchObject({ s: 'update', lat: 46.8139 });
    expect(s.fix(fix(T0 + 40_000), T0 + 40_000)).toBeNull();
  });

  it('rate limits: never two updates within minGapS, at most maxStartsPerHour starts', () => {
    const s = session();
    s.start(T0);
    expect(s.fix(fix(T0 + 1000), T0 + 1000)).toBeNull(); // within the gap after the start
    let t = T0;
    let starts = 1;
    s.cancel(t);
    while (s.start((t += 1000))) {
      starts++;
      s.cancel(t);
    }
    expect(starts).toBe(SOS.maxStartsPerHour);
    expect(s.start(T0 + 3600_000 + 1)).not.toBeNull();
  });
});

describe('parseSos', () => {
  it('rejects junk and caps the alert lifetime', () => {
    expect(parseSos(null)).toBeNull();
    expect(parseSos({ v: 1, s: 'start', id: 'x', t: T0 })).toBeNull();
    expect(parseSos({ v: 2, s: 'stop', id: 'x', t: T0 })).toBeNull();
    const m = parseSos({ v: 1, s: 'start', id: 'x', t: T0, until: T0 + 86_400_000, lat: 200, lng: 0, acc: 5, bat: 3 });
    expect(m).toMatchObject({ until: T0 + SOS.maxDurationS * 1000, lat: null, lng: null, acc: null, bat: null });
  });
});

describe('SosInbox', () => {
  it('new → update → stop, ignoring stale and replayed messages', () => {
    const s = session();
    s.fix(fix(T0), T0);
    const box = new SosInbox();
    const start = s.start(T0)!;
    expect(box.apply('alex', start, T0)).toBe('new');
    expect(box.apply('alex', start, T0)).toBeNull();
    const up = s.tick(T0 + SOS.repeatS * 1000)!;
    expect(box.apply('alex', up, T0 + SOS.repeatS * 1000)).toBe('update');
    expect(box.apply('alex', { v: 1, s: 'stop', id: 'other', t: T0 + 70_000 }, T0 + 70_000)).toBeNull();
    expect(box.apply('alex', s.cancel(T0 + 80_000)!, T0 + 80_000)).toBe('stop');
    expect(box.snapshot()).toEqual({});
  });

  it('expires an alert whose sender went silent', () => {
    const box = new SosInbox();
    const start = session().start(T0)!;
    box.apply('sam', start, T0);
    const end = T0 + (SOS.maxDurationS + SOS.receiverGraceS) * 1000;
    expect(box.expire(end)).toEqual([]);
    expect(box.expire(end + 1)).toEqual(['sam']);
    expect(box.apply('sam', start, end + 1)).toBeNull();
  });

  it('sosSenderEffects suppresses banner, haptic and sound when silent (D109)', () => {
    expect(sosSenderEffects(true)).toEqual({ banner: false, haptic: false, sound: false });
    expect(sosSenderEffects(false)).toEqual({ banner: true, haptic: true, sound: true });
  });
});
