import { describe, expect, it } from 'vitest';
import { succeeded } from './succeeded';

describe('succeeded', () => {
  it('counts a value, nothing and a resolved promise as success', async () => {
    expect(await succeeded(() => undefined)).toBe(true);
    expect(await succeeded(() => 'x')).toBe(true);
    expect(await succeeded(async () => true)).toBe(true);
  });
  it('counts false, a throw and a rejection as failure', async () => {
    expect(await succeeded(() => false)).toBe(false);
    expect(await succeeded(async () => false)).toBe(false);
    expect(
      await succeeded(() => {
        throw new Error('sync');
      }),
    ).toBe(false);
    expect(await succeeded(() => Promise.reject(new Error('async')))).toBe(false);
  });
});
