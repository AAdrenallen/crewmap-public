import { describe, expect, it } from 'vitest';
import { generateIdentity, publicIdentity } from '../src/crypto/identity';
import { fromUtf8, unb64, utf8 } from '../src/crypto/sodium';
import { decodeChat, encodeChat, parseAttachment, type ChatMessage } from '../src/chat';
import { CAPS, LOCAL_CAPS } from '../src/protocol';

const route = { k: 'route' as const, dest: 'Louvre', lat: 48.8606, lng: 2.3376, poly: '_p~iF~ps|U_ulLnnqC', eta: 1_800_000_000_000, sid: 'eta-x' };

describe('chat route / location cards (D93)', () => {
  it('advertises a distinct capability bit', () => {
    expect(LOCAL_CAPS).toContain('routeCards');
    const bits = Object.values(CAPS);
    expect(new Set(bits).size).toBe(bits.length);
  });

  it('round-trips a route card in crew chat and a pin 1:1', () => {
    const [a, b] = [generateIdentity(), generateIdentity()];
    const crewMsg: ChatMessage = { id: 'r1', from: a.deviceId, to: null, text: 'Route to Louvre', t: 1, att: route };
    expect(decodeChat(encodeChat(crewMsg), a.deviceId, b)?.att).toEqual(route);
    const pin: ChatMessage = { id: 'p1', from: a.deviceId, to: b.deviceId, text: 'Pin', t: 2, att: { k: 'loc', name: 'Eiffel Tower', lat: 48.8584, lng: 2.2945 } };
    const out = decodeChat(encodeChat(pin, unb64(publicIdentity(b).boxPk)), a.deviceId, b);
    expect(out?.att).toEqual(pin.att);
  });

  it('rejects malformed attachments on send and drops them on receive', () => {
    const a = generateIdentity();
    expect(parseAttachment({ k: 'loc', lat: 200, lng: 0 })).toBeUndefined();
    expect(parseAttachment({ k: 'route', lat: 1, lng: 1, poly: 'x'.repeat(3000) })).toBeUndefined();
    expect(() => encodeChat({ id: 'x', from: a.deviceId, to: null, text: 'hi', t: 1, att: { k: 'loc', name: '', lat: 99, lng: 0 } })).toThrow();
    const raw = utf8(JSON.stringify({ v: 1, m: { id: 'y', from: a.deviceId, to: null, text: 'hi', t: 1, att: { k: 'zz', lat: 1, lng: 1 } } }));
    const got = decodeChat(raw, a.deviceId, a);
    expect(got?.text).toBe('hi');
    expect(got?.att).toBeUndefined();
  });

  it('older readers (field-by-field rebuild) still get the plain text fallback', () => {
    const a = generateIdentity();
    const bytes = encodeChat({ id: 'o', from: a.deviceId, to: null, text: 'Route to Louvre · 14:32', t: 1, att: route });
    const w = JSON.parse(fromUtf8(bytes)) as { v: number; m: ChatMessage };
    expect(w.v).toBe(1);
    const old = { id: w.m.id, from: w.m.from, to: w.m.to, text: w.m.text, t: w.m.t };
    expect(old.text).toBe('Route to Louvre · 14:32');
  });
});
