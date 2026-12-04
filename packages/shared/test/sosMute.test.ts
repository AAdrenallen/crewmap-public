import { describe, expect, it } from 'vitest';
import { pruneSosMutes, SOS_MUTE, sosDelivery, sosMuted, sosMuteFor, SosSpamWatch, type SosMutes } from '../src/safety';

const T0 = 1_780_000_000_000;
const H = 3600_000;

describe('SOS mute tunables', () => {
  it('offers 1 h and 24 h, suggests after 3 starts in an hour', () => {
    expect(SOS_MUTE.durationsH).toEqual([1, 24]);
    expect(SOS_MUTE.suggestAfter).toBe(3);
    expect(SOS_MUTE.suggestWindowS).toBe(3600);
  });
});

describe('mute expiry', () => {
  it('1 h mute ends after an hour', () => {
    const mutes: SosMutes = { a: sosMuteFor('1h', T0) };
    expect(sosMuted(mutes, 'a', T0 + H - 1)).toBe(true);
    expect(sosMuted(mutes, 'a', T0 + H)).toBe(false);
  });
  it('24 h mute ends after a day', () => {
    const mutes: SosMutes = { a: sosMuteFor('24h', T0) };
    expect(sosMuted(mutes, 'a', T0 + 23 * H)).toBe(true);
    expect(sosMuted(mutes, 'a', T0 + 24 * H)).toBe(false);
  });
  it('"until I turn it back on" never expires and survives JSON', () => {
    const mutes: SosMutes = JSON.parse(JSON.stringify({ a: sosMuteFor('manual', T0) }));
    expect(mutes.a!.until).toBeNull();
    expect(sosMuted(mutes, 'a', T0 + 1000 * 24 * H)).toBe(true);
    expect(pruneSosMutes(mutes, T0 + 1000 * 24 * H)).toEqual(mutes);
  });
  it('only the muted sender is muted; prune drops expired ones', () => {
    const mutes: SosMutes = { a: sosMuteFor('1h', T0), b: sosMuteFor('24h', T0) };
    expect(sosMuted(mutes, 'c', T0)).toBe(false);
    expect(sosMuted(undefined, 'a', T0)).toBe(false);
    expect(Object.keys(pruneSosMutes(mutes, T0 + 2 * H))).toEqual(['b']);
  });
});

describe('muted → silent path', () => {
  it('muted sender is silent, others ring, expiry rings again', () => {
    const mutes: SosMutes = { a: sosMuteFor('1h', T0) };
    expect(sosDelivery(mutes, 'a', T0)).toBe('silent');
    expect(sosDelivery(mutes, 'b', T0)).toBe('alarm');
    expect(sosDelivery(mutes, 'a', T0 + H)).toBe('alarm');
    expect(sosDelivery({}, 'a', T0)).toBe('alarm');
  });
});

describe('mute suggestion', () => {
  it('suggests on the 3rd start within an hour, once per window', () => {
    const w = new SosSpamWatch();
    expect(w.started('a', T0)).toBe(false);
    expect(w.started('a', T0 + 10 * 60_000)).toBe(false);
    expect(w.started('a', T0 + 20 * 60_000)).toBe(true);
    expect(w.started('a', T0 + 30 * 60_000)).toBe(false);
  });
  it('does not suggest when starts are spread over more than an hour', () => {
    const w = new SosSpamWatch();
    expect(w.started('a', T0)).toBe(false);
    expect(w.started('a', T0 + 40 * 60_000)).toBe(false);
    expect(w.started('a', T0 + 61 * 60_000)).toBe(false);
  });
  it('counts per sender and not when already muted', () => {
    const w = new SosSpamWatch();
    w.started('a', T0);
    w.started('b', T0 + 1);
    expect(w.started('a', T0 + 2)).toBe(false);
    const muted: SosMutes = { a: sosMuteFor('manual', T0) };
    expect(w.started('a', T0 + 3, muted)).toBe(false);
    expect(w.started('b', T0 + 4)).toBe(false);
    expect(w.started('b', T0 + 5)).toBe(true);
  });
  it('suggests again in a later window', () => {
    const w = new SosSpamWatch();
    w.started('a', T0);
    w.started('a', T0 + 1);
    expect(w.started('a', T0 + 2)).toBe(true);
    w.started('a', T0 + H + 10);
    w.started('a', T0 + H + 20);
    expect(w.started('a', T0 + H + 30)).toBe(true);
  });
});
