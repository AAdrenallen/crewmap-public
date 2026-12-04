import { describe, expect, it } from 'vitest';
import { cumulativeDistances } from '../src/geo';
import { crossingBriefing, QC_CROSSINGS, type CrossingEvent } from '../src/navigation/crossings';

const line = (lat: number, w: number, e: number) => {
  const geometry = [];
  for (let lng = w; lng <= e + 1e-9; lng += 0.005) geometry.push({ lat, lng });
  return { geometry, cum: cumulativeDistances(geometry) };
};
const champlainRoute = line(45.465, -73.76, -73.45);
const ev = (id: string, lat: number, lng: number, type = 'accident'): CrossingEvent => ({ id, type, lat, lng });
const jacques = ev('quebec:e1', 45.515, -73.52);

describe('crossingBriefing', () => {
  it('speaks once for a crossing with incidents, within 4 km of the approach', () => {
    const events = [ev('quebec:e0', 45.465, -73.51)];
    const seen = new Set<string>();
    expect(crossingBriefing(0, champlainRoute, events, seen)).toBeNull();
    const b = crossingBriefing(9000, champlainRoute, events, seen);
    expect(b?.id).toBe('champlain');
    expect(b?.params.n).toBe(1);
    seen.add(b!.id);
    expect(crossingBriefing(9500, champlainRoute, events, seen)).toBeNull();
  });
  it('is silent when the crossing has no incident', () => {
    expect(crossingBriefing(9000, champlainRoute, [jacques], new Set())).toBeNull();
    expect(crossingBriefing(9000, champlainRoute, [ev('quebec:cond:1', 45.465, -73.51, 'hazard')], new Set())).toBeNull();
  });
  it('names the nearest clear parallel crossing, skipping ones with incidents', () => {
    const on = ev('quebec:e0', 45.465, -73.51);
    const b = crossingBriefing(9000, champlainRoute, [on], new Set());
    expect(b?.speechKey).toBe('wx.crossing.incidentsAlt');
    expect(b?.params.alt).toBe('Victoria');
    const b2 = crossingBriefing(9000, champlainRoute, [on, ev('quebec:v', 45.494, -73.52)], new Set());
    expect(b2?.params.alt).toBe('Jacques-Cartier');
  });
  it('returns null for a route that crosses no span', () => {
    const r = line(45.7, -73.9, -73.8);
    expect(crossingBriefing(0, r, [jacques, ev('quebec:e0', 45.465, -73.51)], new Set())).toBeNull();
    expect(QC_CROSSINGS.length).toBe(9);
  });
});
