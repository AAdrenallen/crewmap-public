import { describe, expect, it } from 'vitest';
import { hazardAheadFreeDrive, type FreeDriveHazard } from './freeDriveLogic';

const mkHazard = (id: string, lat: number, lng: number, type = 'police'): FreeDriveHazard => ({
  id,
  type,
  lat,
  lng,
});

describe('hazardAheadFreeDrive', () => {
  it('picks the closest hazard within 1.5 km inside the forward heading cone', () => {
    // Heading due north (0 deg) at 20 m/s from (45.500, -73.570)
    const fix = { lat: 45.5, lng: -73.57, heading: 0, speed: 20 };
    const aheadNear = mkHazard('h-near', 45.504, -73.57, 'police'); // ~445 m north
    const aheadFar = mkHazard('h-far', 45.509, -73.57, 'accident'); // ~1000 m north
    const behind = mkHazard('h-back', 45.497, -73.57, 'closure'); // ~333 m south (behind)
    const offAxis = mkHazard('h-side', 45.5, -73.565, 'jam'); // ~390 m east (90 deg off)

    const res = hazardAheadFreeDrive(fix, [behind, offAxis, aheadFar, aheadNear]);
    expect(res?.hazard.id).toBe('h-near');
    expect(res!.distanceM).toBeGreaterThan(400);
    expect(res!.distanceM).toBeLessThan(500);

    // Skipping already-announced hazard advances to the next one ahead.
    const next = hazardAheadFreeDrive(fix, [behind, offAxis, aheadFar, aheadNear], new Set(['h-near']));
    expect(next?.hazard.id).toBe('h-far');
  });

  it('returns null when stopped, heading unknown, or hazards are out of range', () => {
    const h = mkHazard('h1', 45.504, -73.57);
    expect(hazardAheadFreeDrive({ lat: 45.5, lng: -73.57, heading: 0, speed: 1 }, [h])).toBeNull();
    expect(hazardAheadFreeDrive({ lat: 45.5, lng: -73.57, heading: null, speed: 20 }, [h])).toBeNull();
    const tooFar = mkHazard('h-far', 45.53, -73.57); // > 3 km north
    expect(hazardAheadFreeDrive({ lat: 45.5, lng: -73.57, heading: 0, speed: 20 }, [tooFar])).toBeNull();
  });
});
