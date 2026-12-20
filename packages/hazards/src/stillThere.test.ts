import { describe, expect, it } from 'vitest';
import { hazardsFromReports, reportExpiresAt, type FriendReport } from './sources/friends';
import { fuse } from './confidence';

const base: FriendReport = { id: 'r1', by: 'a', type: 'police', lat: 45.5, lng: -73.6, heading: null, street: null, at: 0, votes: { a: 1 } };
const HOUR = 3_600_000;

describe('still there? confirmation', () => {
  it('restarts confidence decay and extends expiry from the confirmation time', () => {
    const stale = hazardsFromReports([base], 0)[0]!;
    const confirmed = hazardsFromReports([{ ...base, confirmedAt: 2 * HOUR }], 2 * HOUR)[0]!;
    expect(confirmed.reportedAt).toBe(2 * HOUR);
    expect(reportExpiresAt({ ...base, confirmedAt: 2 * HOUR })).toBeGreaterThan(reportExpiresAt(base));
    const now = 2 * HOUR + 10 * 60_000;
    const a = fuse([stale], 'police', stale.reportedAt, now).confidence;
    const b = fuse([confirmed], 'police', confirmed.reportedAt, now).confidence;
    expect(b).toBeGreaterThan(a);
  });

  it('each "not there" vote shortens the lifetime, with a floor', () => {
    const one = reportExpiresAt({ ...base, votes: { a: 1, b: -1 } });
    const none = reportExpiresAt({ ...base, votes: { a: 1 } });
    expect(one).toBeLessThan(none);
    const many = reportExpiresAt({ ...base, votes: { a: -1, b: -1, c: -1, d: -1, e: -1, f: -1 } });
    expect(many).toBeGreaterThan(0);
  });
});
