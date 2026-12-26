import type { HttpGet } from './types';

/**
 * Conditional GET for official feeds: remembers each URL's ETag / Last-Modified and body; a 304 answer is served
 * from that body, so an unchanged feed costs the server (and the radio) a header exchange only. Bounded LRU.
 */
export function withConditionalGet(http: HttpGet, maxEntries = 64): HttpGet {
  const cache = new Map<string, { etag: string | null; lastModified: string | null; body: string; headers?: { get(name: string): string | null } }>();
  return async (url, headers) => {
    const langKey = headers?.['Accept-Language'] ?? headers?.['accept-language'] ?? '';
    const key = langKey ? `${url}\0${langKey}` : url;
    const c = cache.get(key);
    const h: Record<string, string> = { ...(headers ?? {}) };
    if (c?.etag && !h['If-None-Match']) h['If-None-Match'] = c.etag;
    if (c?.lastModified && !h['If-Modified-Since']) h['If-Modified-Since'] = c.lastModified;
    const res = await http(url, h);
    if (res.status === 304 && c) {
      cache.delete(key);
      cache.set(key, c);
      if (headers?.['If-None-Match'] || headers?.['If-Modified-Since']) return res;
      return { status: 200, headers: c.headers, json: async () => JSON.parse(c.body) as unknown, text: async () => c.body };
    }
    if (res.status !== 200) return res;
    const body = await res.text();
    const etag = res.headers?.get('etag') ?? null;
    const lastModified = res.headers?.get('last-modified') ?? null;
    if (etag || lastModified) {
      cache.delete(key);
      cache.set(key, { etag, lastModified, body, headers: res.headers });
      if (cache.size > maxEntries) cache.delete(cache.keys().next().value!);
    }
    return { status: 200, headers: res.headers, json: async () => JSON.parse(body) as unknown, text: async () => body };
  };
}
