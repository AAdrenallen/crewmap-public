import { describe, expect, it } from 'vitest';

const redactTokens = (s: string): string =>
  s
    .replace(/(access_token=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/\b(?:pk|sk)\.[A-Za-z0-9._-]{12,}/g, '[REDACTED_TOKEN]');

describe('errorLog token redaction', () => {
  it('redacts access_token query params and pk./sk. Mapbox tokens', () => {
    const sample =
      'Map load failed: https://api.mapbox.com/styles/v1/mapbox/streets-v12?access_token=pk.eyJ1IjoiZmFrZSIsImEiOiJ0ZXN0MTIzNDU2In0.sig123&sku=123';
    const out = redactTokens(sample);
    expect(out).not.toContain('eyJ1IjoiZmFrZSI');
    expect(out).toContain('access_token=[REDACTED]');

    const secret = 'Bearer sk.eyJ1IjoiYWRtaW4iLCJhIjoic2VjcmV0MTIzNDU2In0.xyz789 failed';
    expect(redactTokens(secret)).toBe('Bearer [REDACTED_TOKEN] failed');
  });
});
