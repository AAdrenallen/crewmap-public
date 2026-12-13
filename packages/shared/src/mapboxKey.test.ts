import { describe, expect, it } from 'vitest';
import { classifyMapboxHttpError, maskMapboxToken, validateMapboxToken } from './mapboxKey';

const SAMPLE_PK = 'pk.test_abcdefghijklmnopqrstuvwxyz0123456789';

describe('validateMapboxToken', () => {
  it('accepts a trimmed pk.* token meeting length requirements', () => {
    expect(validateMapboxToken(`  ${SAMPLE_PK}  `)).toEqual({ ok: true, token: SAMPLE_PK });
  });

  it('rejects empty tokens', () => {
    expect(validateMapboxToken('   ')).toEqual({ ok: false, reason: 'empty' });
  });

  it('rejects secret sk.* or non-pk tokens', () => {
    expect(validateMapboxToken('sk.test_abcdefghijklmnopqrstuvwxyz0123456789')).toEqual({ ok: false, reason: 'prefix' });
    expect(validateMapboxToken('invalid-token-value-1234567890123456')).toEqual({ ok: false, reason: 'prefix' });
  });

  it('rejects tokens containing internal whitespace', () => {
    expect(validateMapboxToken('pk.test_abcd efghijklmnopqrstuvwxyz0123')).toEqual({ ok: false, reason: 'whitespace' });
  });

  it('rejects overly short pk.* tokens', () => {
    expect(validateMapboxToken('pk.short123')).toEqual({ ok: false, reason: 'short' });
  });
});

describe('classifyMapboxHttpError', () => {
  it('classifies auth and quota statuses', () => {
    expect(classifyMapboxHttpError(401)).toBe('invalid');
    expect(classifyMapboxHttpError(403)).toBe('invalid');
    expect(classifyMapboxHttpError(429)).toBe('quota');
    expect(classifyMapboxHttpError(200)).toBeNull();
    expect(classifyMapboxHttpError(503)).toBeNull();
  });
});

describe('maskMapboxToken', () => {
  it('masks middle characters while preserving prefix and suffix', () => {
    expect(maskMapboxToken(SAMPLE_PK)).toBe('pk.tes…6789');
    expect(maskMapboxToken('pk.123')).toBe('••••');
    expect(maskMapboxToken('')).toBe('');
  });
});
