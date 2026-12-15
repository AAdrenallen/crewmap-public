import { describe, expect, it, vi } from 'vitest';

type Listener = (e: unknown) => void;
const pcs: FakePC[] = [];

class FakeTarget {
  private ls = new Map<string, Listener[]>();
  addEventListener(t: string, l: Listener) {
    this.ls.set(t, [...(this.ls.get(t) ?? []), l]);
  }
  emit(t: string, e: unknown = {}) {
    for (const l of this.ls.get(t) ?? []) l(e);
  }
}

class FakeDC extends FakeTarget {
  close() {
    queueMicrotask(() => this.emit('close'));
  }
  send() {}
}

class FakePC extends FakeTarget {
  closed = false;
  connectionState = 'new';
  remoteDescription: unknown = null;
  private offerReject: ((e: Error) => void) | null = null;
  constructor() {
    super();
    pcs.push(this);
  }
  createDataChannel() {
    return new FakeDC();
  }
  // The local offer stays pending until the connection closes, then rejects (as on a closed RTCPeerConnection).
  createOffer() {
    return new Promise((_res, rej) => (this.offerReject = rej));
  }
  async createAnswer() {
    return { type: 'answer', sdp: 'answer-sdp' };
  }
  async setLocalDescription() {}
  async setRemoteDescription(d: unknown) {
    this.remoteDescription = d;
  }
  async addIceCandidate() {}
  close() {
    this.closed = true;
    this.offerReject?.(new Error('closed'));
    this.connectionState = 'closed';
    queueMicrotask(() => this.emit('connectionstatechange'));
  }
}

vi.mock('react-native-webrtc', () => ({
  RTCPeerConnection: FakePC,
  RTCSessionDescription: class {
    constructor(readonly d: unknown) {}
  },
  RTCIceCandidate: class {
    constructor(readonly c: unknown) {}
  },
}));

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('WebRtcLinks glare (both phones dial at once)', () => {
  it('the higher id answers the lower id offer and keeps that connection when its own offer fails late', async () => {
    const { WebRtcLinks } = await import('./android');
    const links = new WebRtcLinks('bbbb'); // higher id than the peer
    const sent: { type: string }[] = [];
    links.onSignal((_p, s) => sent.push(s as { type: string }));
    links.connect('aaaa'); // own offer, still pending
    links.handleSignal('aaaa', { type: 'offer', sdp: 'offer-sdp' }); // the lower id's offer wins
    await settle();
    await settle();
    expect(sent.map((s) => s.type)).toContain('answer');
    const answering = pcs[pcs.length - 1]!;
    expect(pcs[0]!.closed).toBe(true); // our own offer was abandoned
    expect(answering.closed).toBe(false); // ...without its late failure killing the answering connection
    links.close();
  });
});
