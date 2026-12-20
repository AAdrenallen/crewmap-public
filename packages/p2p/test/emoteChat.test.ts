import { describe, expect, it } from 'vitest';
import { fromWire, toWire, type EmoteMessage } from '@crewmap/shared/emotes';
import { CircleAdmin, replay, type CircleOp } from '../src/crypto/circle';
import { generateIdentity, publicIdentity, type DeviceIdentity } from '../src/crypto/identity';
import { fromUtf8, utf8 } from '../src/crypto/sodium';
import { Router } from '../src/router';
import { ChatStore, MemoryChatPersistence, crewThread, decodeChat, encodeChat, threadOf, type ChatMessage } from '../src/chat';
import { bubbleFromEmote, effectFromChat, emoteEffectKey, pairedEmote } from '../src/emoteChat';
import { TestNet, tick } from './net';

function crew(n: number) {
  const ids = Array.from({ length: n }, () => generateIdentity());
  const admin = new CircleAdmin(ids[0]!);
  let log: CircleOp[] = admin.create('Crew', 'P0', Date.now());
  for (let i = 1; i < n; i++) log = [...log, ...admin.add(replay(log, ids[0]!), publicIdentity(ids[i]!), `P${i}`, Date.now())];
  return { ids, log };
}

function phone(net: TestNet, id: DeviceIdentity, log: CircleOp[]) {
  const st = replay(log, id);
  const router = new Router({ self: id, circle: () => st, pool: net.pool(id.deviceId), publicRelays: ['wss://t'], retryMs: [50, 100] });
  router.start(Math.floor(Date.now() / 1000) - 60);
  return { id, st, router };
}

type Phone = ReturnType<typeof phone>;

/**
 * Receiver wired like the app: chat copy → chat store (dedupe by id) + effect when paired; emote copy → effect
 * (dedupe by sender:k, as Emotes.receive) + bubble when paired. `legacy` = a build before D139 (ignores em / th).
 */
function receiver(p: Phone, legacy = false) {
  const store = new ChatStore(new MemoryChatPersistence());
  const seen = new Set<string>();
  const effects: string[] = [];
  const effect = (from: string, k: string, preset: string) => {
    const key = emoteEffectKey(from, k);
    if (seen.has(key)) return;
    seen.add(key);
    effects.push(preset);
  };
  const circleId = p.st.circleId;
  p.router.on('chat', (m) => {
    const c = decodeChat(m.payload, m.sender, p.id);
    if (!c) return;
    const msg: ChatMessage = legacy ? { id: c.id, from: c.from, to: c.to, text: c.text, t: c.t } : c;
    void store.add({ ...msg, thread: threadOf(msg, p.id.deviceId, circleId), mine: false, status: 'delivered', read: false }).then((fresh) => {
      const e = fresh ? effectFromChat(msg) : null;
      if (e) effect(msg.from, e.k, e.preset);
    });
  });
  p.router.on('emote', (m) => {
    const msg = fromWire(JSON.parse(fromUtf8(m.payload)));
    if (!msg) return;
    effect(m.sender, msg.k ?? m.id, msg.preset);
    if (legacy) return;
    const b = bubbleFromEmote(m.sender, msg, m.sentAt, { me: p.id.deviceId, label: 'Here', sharesCrew: (c) => c === circleId });
    if (b) void store.add(b);
  });
  return { store, effects };
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await tick();
};

async function sendChat(from: Phone, to: Phone | null, m: ChatMessage) {
  if (to) await from.router.sendTo(to.id.deviceId, 'chat', encodeChat(m, to.id.boxPk));
  else await from.router.broadcast('chat', encodeChat(m));
}
const sendEmote = (from: Phone, to: Phone, e: EmoteMessage) => from.router.sendTo(to.id.deviceId, 'emote', utf8(JSON.stringify(toWire(e))));

describe('emote in chat: one bubble and one effect per recipient (D139)', () => {
  for (const order of ['chat-first', 'emote-first'] as const) {
    it(`1:1, ${order}`, async () => {
      const net = new TestNet();
      const { ids, log } = crew(2);
      const [a, b] = ids.map((id) => phone(net, id, log)) as [Phone, Phone];
      const rx = receiver(b);
      const pe = pairedEmote({ id: 'e1', from: a.id.deviceId, thread: b.id.deviceId, preset: 'imHere', label: "I'm here", now: Date.now() });
      if (order === 'chat-first') {
        await sendChat(a, b, pe.chat);
        await settle();
        await sendEmote(a, b, pe.emote);
      } else {
        await sendEmote(a, b, pe.emote);
        await settle();
        await sendChat(a, b, pe.chat);
      }
      await settle();
      expect(rx.effects).toEqual(['imHere']);
      expect(await rx.store.thread(a.id.deviceId)).toHaveLength(1);
    });
  }

  it('crew thread: the emote copy lands in the crew thread, once, with the chat copy', async () => {
    const net = new TestNet();
    const { ids, log } = crew(3);
    const [a, b, c] = ids.map((id) => phone(net, id, log)) as [Phone, Phone, Phone];
    const rb = receiver(b);
    const rc = receiver(c);
    const thread = crewThread(a.st.circleId);
    const pe = pairedEmote({ id: 'e2', from: a.id.deviceId, thread, preset: 'onMyWay', label: 'On my way', now: Date.now() });
    await sendEmote(a, b, pe.emote);
    await sendEmote(a, c, pe.emote);
    await settle();
    await sendChat(a, null, pe.chat);
    await settle();
    for (const r of [rb, rc]) {
      expect(r.effects).toEqual(['onMyWay']);
      expect(await r.store.thread(thread)).toHaveLength(1);
      expect(await r.store.thread(a.id.deviceId)).toHaveLength(0);
    }
  });

  it('only the chat copy arrives: bubble and effect', async () => {
    const net = new TestNet();
    const { ids, log } = crew(2);
    const [a, b] = ids.map((id) => phone(net, id, log)) as [Phone, Phone];
    const rx = receiver(b);
    const pe = pairedEmote({ id: 'e3', from: a.id.deviceId, thread: b.id.deviceId, preset: 'honkHonk', label: 'Honk', now: Date.now() });
    await sendChat(a, b, pe.chat);
    await settle();
    expect(rx.effects).toEqual(['honkHonk']);
    expect(await rx.store.thread(a.id.deviceId)).toHaveLength(1);
  });

  it('only the emote copy arrives: bubble and effect', async () => {
    const net = new TestNet();
    const { ids, log } = crew(2);
    const [a, b] = ids.map((id) => phone(net, id, log)) as [Phone, Phone];
    const rx = receiver(b);
    const pe = pairedEmote({ id: 'e4', from: a.id.deviceId, thread: b.id.deviceId, preset: 'honkHonk', label: 'Honk', now: Date.now() });
    await sendEmote(a, b, pe.emote);
    await settle();
    expect(rx.effects).toEqual(['honkHonk']);
    const rows = await rx.store.thread(a.id.deviceId);
    expect(rows.map((r) => r.id)).toEqual(['e4']);
  });

  it('older sender (random key, no em / th): one bubble from chat, one effect from the emote', async () => {
    const net = new TestNet();
    const { ids, log } = crew(2);
    const [a, b] = ids.map((id) => phone(net, id, log)) as [Phone, Phone];
    const rx = receiver(b);
    const pe = pairedEmote({ id: 'e5', from: a.id.deviceId, thread: b.id.deviceId, preset: 'imHere', label: "I'm here", now: Date.now() });
    const { em: _em, ...oldChat } = pe.chat;
    await sendChat(a, b, oldChat);
    await sendEmote(a, b, { preset: 'imHere', k: 'random-key' });
    await settle();
    expect(rx.effects).toEqual(['imHere']);
    expect(await rx.store.thread(a.id.deviceId)).toHaveLength(1);
  });

  it('older receiver (pre-D139): still one bubble and one effect from a new sender', async () => {
    const net = new TestNet();
    const { ids, log } = crew(2);
    const [a, b] = ids.map((id) => phone(net, id, log)) as [Phone, Phone];
    const rx = receiver(b, true);
    const pe = pairedEmote({ id: 'e6', from: a.id.deviceId, thread: b.id.deviceId, preset: 'imHere', label: "I'm here", now: Date.now() });
    await sendEmote(a, b, pe.emote);
    await sendChat(a, b, pe.chat);
    await settle();
    expect(rx.effects).toEqual(['imHere']);
    expect(await rx.store.thread(a.id.deviceId)).toHaveLength(1);
  });

  it('a crew thread the receiver does not share with the sender makes no bubble', () => {
    const b = bubbleFromEmote('a', { preset: 'imHere', k: 'x1', th: 'crew:other' }, 1, { me: 'me', label: 'Here', sharesCrew: () => false });
    expect(b).toBeNull();
    expect(bubbleFromEmote('a', { preset: 'imHere', k: 'x1' }, 1, { me: 'me', label: 'Here', sharesCrew: () => true })).toBeNull();
    expect(bubbleFromEmote('a', { preset: 'custom', k: 'x1', th: 'dm', clip: 'AA' }, 1, { me: 'me', label: 'Here', sharesCrew: () => true })).toBeNull();
  });

  it('a paired chat message keeps em on the wire; a non-emote text with em plays nothing', () => {
    const [a, b] = [generateIdentity(), generateIdentity()];
    const pe = pairedEmote({ id: 'e7', from: a.deviceId, thread: b.deviceId, preset: 'imHere', label: 'x', now: 5 });
    expect(decodeChat(encodeChat(pe.chat, b.boxPk), a.deviceId, b)?.em).toBe(1);
    expect(effectFromChat({ ...pe.chat, text: 'hello' })).toBeNull();
  });
});
