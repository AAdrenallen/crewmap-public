import { describe, expect, it } from 'vitest';
import { staleDuplicates } from './crewRoles';
import { keepStoredIdentity } from './identityBinding';

describe('D137 reinstall handling', () => {
  it('flags the older of two same-name members as a likely old device', () => {
    const s = staleDuplicates([
      { deviceId: 'old', name: 'Sam ', joinedAt: 1 },
      { deviceId: 'new', name: 'sam', joinedAt: 5 },
      { deviceId: 'x', name: 'Alex', joinedAt: 2 },
    ]);
    expect([...s]).toEqual(['old']);
  });

  it('keeps a Keychain identity only for a bound install or one with app data', () => {
    expect(keepStoredIdentity(true, false)).toBe(true);
    expect(keepStoredIdentity(false, true)).toBe(true);
    // Reinstall: Keychain survived, app storage did not.
    expect(keepStoredIdentity(false, false)).toBe(false);
  });
});
