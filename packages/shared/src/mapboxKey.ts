export type MapboxTokenValidation =
  | { ok: true; token: string }
  | { ok: false; reason: 'empty' | 'prefix' | 'whitespace' | 'short' };

export type MapboxKeyTrouble = 'invalid' | 'quota';

const MIN_TOKEN_LENGTH = 32;

/** Validate a user-supplied Mapbox public access token (`pk.*`). */
export function validateMapboxToken(raw: string): MapboxTokenValidation {
  const token = raw.trim();
  if (!token) return { ok: false, reason: 'empty' };
  if (/\s/.test(token)) return { ok: false, reason: 'whitespace' };
  if (!token.startsWith('pk.')) return { ok: false, reason: 'prefix' };
  if (token.length < MIN_TOKEN_LENGTH) return { ok: false, reason: 'short' };
  return { ok: true, token };
}

/** Classify HTTP errors from Mapbox APIs that indicate a bad token or exhausted quota. */
export function classifyMapboxHttpError(status: number): MapboxKeyTrouble | null {
  if (status === 401 || status === 403) return 'invalid';
  if (status === 429) return 'quota';
  return null;
}

/** Redact a Mapbox public token for UI display while keeping prefix and suffix identifiable. */
export function maskMapboxToken(token: string): string {
  const trimmed = token.trim();
  if (!trimmed) return '';
  if (trimmed.length < 12) return '••••';
  return `${trimmed.slice(0, 6)}…${trimmed.slice(-4)}`;
}
