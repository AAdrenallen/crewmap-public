import { describe, expect, it, vi } from 'vitest';
import { easternToUtc } from '../src/time';
import { fetchMontrealParkGuard, guardFromSigns, isMontrealIsland, parseNoParkingSign, type GuardCache, type ParkGuard } from '../src/sources/montreal';

// Public landmark: Place des Arts area, Montréal.
const LAT = 45.5084;
const LNG = -73.5672;
const MON_10H = easternToUtc(2026, 12, 7, 10, 0);

const rows = (recs: Record<string, string>[]) => ({ success: true, result: { records: recs } });
const sign = (desc: string, dLat = 0) => ({ DESCRIPTION_RPA: desc, Latitude: String(LAT + dLat), Longitude: String(LNG) });
const ok = (body: unknown) => async (_url: string, _h?: Record<string, string>, _init?: { signal?: AbortSignal }) => ({ status: 200, json: async () => body, text: async () => '' });

describe('Montréal park guard', () => {
  it('bbox gate: no call outside the island', async () => {
    const http = vi.fn(ok(rows([])));
    expect(isMontrealIsland(45.5, -73.6)).toBe(true);
    expect(await fetchMontrealParkGuard(46.81, -71.2, http)).toBeNull();
    expect(await fetchMontrealParkGuard(45.2, -73.6, http)).toBeNull();
    expect(http).not.toHaveBeenCalled();
  });

  it('parses a schedule and evaluates it', () => {
    const r = parseNoParkingSign('\\P 08h-12h LUN AU VEN')!;
    expect(r.hours).toEqual([480, 720]);
    expect(r.days).toEqual([1, 2, 3, 4, 5]);
    expect(guardFromSigns(['\\P 08h-12h LUN AU VEN'], MON_10H).status).toBe('restricted');
    expect(guardFromSigns(['\\P 08h-12h LUN AU VEN'], easternToUtc(2026, 12, 7, 7, 0)).status).toBe('scheduled');
    expect(guardFromSigns(['\\P 08h-12h LUN AU VEN'], easternToUtc(2026, 12, 7, 14, 0)).status).toBe('clear');
    expect(guardFromSigns(['\\P 08h-12h LUN AU VEN'], easternToUtc(2026, 12, 12, 10, 0)).status).toBe('clear');
    expect(guardFromSigns(['\\P 1 DEC AU 1 AVRIL'], MON_10H).status).toBe('restricted');
    expect(guardFromSigns(['\\P 1 DEC AU 1 AVRIL'], easternToUtc(2026, 7, 7, 10, 0)).status).toBe('clear');
    expect(guardFromSigns(['\\P EN TOUT TEMPS'], MON_10H)).toEqual({ status: 'restricted', window: null, sign: '\\P EN TOUT TEMPS' });
    expect(guardFromSigns(['P 120 min', '\\P 08h-12h EXCEPTE VIGNETTE'], MON_10H).status).toBe('clear');
  });

  it('fetches nearby signs from a mocked CKAN answer and ignores far ones', async () => {
    const http = vi.fn(ok(rows([sign('\\P 08h-12h LUN AU VEN'), sign('\\P EN TOUT TEMPS', 0.01)])));
    const g = await fetchMontrealParkGuard(LAT, LNG, http, { now: MON_10H });
    expect(g).toEqual({ status: 'restricted', window: '08h-12h LUN AU VEN', sign: '\\P 08h-12h LUN AU VEN' });
    expect(http).toHaveBeenCalledTimes(3);
    expect(decodeURIComponent(http.mock.calls[0]![0] as string)).toContain('"Latitude":"45.5083:*"');
  });

  it('clear when no restricting sign is near', async () => {
    const g = await fetchMontrealParkGuard(LAT, LNG, ok(rows([sign('P 120 min')])), { now: MON_10H });
    expect(g?.status).toBe('clear');
  });

  it('caches per cell for 30 minutes', async () => {
    const store = new Map<string, { at: number; value: ParkGuard }>();
    const cache: GuardCache = { get: async (k) => store.get(k), set: async (k, v) => void store.set(k, v) };
    const http = vi.fn(ok(rows([sign('\\P EN TOUT TEMPS')])));
    await fetchMontrealParkGuard(LAT, LNG, http, { cache, now: MON_10H });
    await fetchMontrealParkGuard(LAT + 0.0001, LNG, http, { cache, now: MON_10H + 10 * 60_000 });
    expect(http).toHaveBeenCalledTimes(3);
    await fetchMontrealParkGuard(LAT, LNG, http, { cache, now: MON_10H + 31 * 60_000 });
    expect(http).toHaveBeenCalledTimes(6);
  });

  it('timeout or bad answer gives null', async () => {
    const hang = (_u: string, _h?: Record<string, string>, init?: { signal?: AbortSignal }) =>
      new Promise<never>((_, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('aborted'))));
    expect(await fetchMontrealParkGuard(LAT, LNG, hang, { timeoutMs: 20 })).toBeNull();
    expect(await fetchMontrealParkGuard(LAT, LNG, async () => ({ status: 503, json: async () => ({}), text: async () => '' }))).toBeNull();
    expect(await fetchMontrealParkGuard(LAT, LNG, ok({ nope: 1 }))).toBeNull();
  });
});
