import { describe, expect, it } from 'vitest';
import { WildfireSource } from '../src/sources/wildfires';

describe('WildfireSource', () => {
  it('preserves previous cache and reports failure when HTTP returns non-200', async () => {
    let status = 200;
    const src = new WildfireSource(async () => ({
      status,
      text: async () => '',
      json: async () => ({
        features: [
          {
            attributes: { OBJECTID: 42, poly_IncidentName: 'Pine Ridge', poly_PercentContained: 30 },
            centroid: { x: -120.5, y: 45.2 },
          },
        ],
      }),
    }));
    const bbox = { south: 45.0, north: 45.5, west: -121.0, east: -120.0 };
    const first = await src.fetch({ bbox, now: 1_000_000, reason: 'driving' });
    expect(first).toHaveLength(1);
    expect(src.health().status).toBe('ok');

    // Subsequent failure after interval must keep cached hazards and mark source degraded
    status = 503;
    const second = await src.fetch({ bbox, now: 1_000_000 + 31 * 60_000, reason: 'driving' });
    expect(second).toHaveLength(1);
    expect(second[0]?.id).toBe('wildfire:nifc:42');
    expect(src.health().status).toBe('degraded');
  });
});
