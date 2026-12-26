import {
  RTCIceCandidate,
  RTCPeerConnection,
  RTCSessionDescription,
} from 'react-native-webrtc';
import type { DirectLinks } from '@crewmap/p2p';
import { b64, unb64 } from '@crewmap/p2p';

/** Public STUN only; no TURN (costs money). If NAT traversal fails, the router uses Nostr instead. */
const ICE_SERVERS = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
const CONNECT_TIMEOUT_MS = 20_000;
const IDLE_CLOSE_MS = 120_000;
const DISCONNECT_GRACE_MS = 10_000;

type Signal =
  | { type: 'offer'; sdp: string }
  | { type: 'answer'; sdp: string }
  | { type: 'ice'; candidate: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null } };

interface Peer {
  pc: RTCPeerConnection;
  dc: ReturnType<RTCPeerConnection['createDataChannel']> | null;
  open: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  discTimer: ReturnType<typeof setTimeout> | null;
  pendingIce: Signal[];
}

/**
 * WebRTC data-channel links (Section 2A option 1). Signalling (offer/answer/ICE) travels through the router as
 * encrypted circle messages. Links are opportunistic: closed after `IDLE_CLOSE_MS` without traffic to save battery.
 */
export class WebRtcLinks implements DirectLinks {
  private readonly peers = new Map<string, Peer>();
  private readonly earlyIce = new Map<string, Signal[]>();
  private readonly sigChain = new Map<string, Promise<void>>();
  private msg: (peer: string, bytes: Uint8Array) => void = () => undefined;
  private sig: (peer: string, signal: unknown) => void = () => undefined;

  constructor(private readonly selfId: string) {}

  private isChannelOpen(p: Peer): boolean {
    if (!p.open || !p.dc) return false;
    const rs = (p.dc as { readyState?: string }).readyState;
    return rs === undefined || rs === 'open';
  }

  connected(): string[] {
    return [...this.peers.entries()].filter(([, p]) => this.isChannelOpen(p)).map(([id]) => id);
  }

  send(peer: string, bytes: Uint8Array): boolean {
    const p = this.peers.get(peer);
    if (!p || !this.isChannelOpen(p)) return false;
    try {
      p.dc!.send(b64(bytes));
      this.touchIdle(peer, p);
      return true;
    } catch {
      return false;
    }
  }

  onMessage(h: (peer: string, bytes: Uint8Array) => void): void {
    this.msg = h;
  }

  onSignal(h: (peer: string, signal: unknown) => void): void {
    this.sig = h;
  }

  connect(peer: string): void {
    const existing = this.peers.get(peer);
    if (existing) {
      if (existing.open && !this.isChannelOpen(existing)) this.drop(peer, existing);
      else return;
    }
    const p = this.create(peer);
    const dc = p.pc.createDataChannel('crewmap', { ordered: true });
    this.wireChannel(peer, p, dc);
    void (async () => {
      const offer = await p.pc.createOffer({});
      if (this.peers.get(peer) !== p) return;
      await p.pc.setLocalDescription(offer);
      if (this.peers.get(peer) !== p) return;
      this.sig(peer, { type: 'offer', sdp: offer.sdp } satisfies Signal);
    })().catch(() => this.drop(peer, p));
  }

  handleSignal(peer: string, signal: unknown): void {
    if (!signal || typeof signal !== 'object') return;
    const s = signal as Signal;
    if (typeof s.type !== 'string') return;
    // Serialise signalling per peer so out-of-order offer/answer/ICE never race.
    const prev = this.sigChain.get(peer) ?? Promise.resolve();
    const next = prev
      .then(() => this.applySignal(peer, s))
      .catch(() => {
        if (s.type !== 'ice') this.disconnect(peer);
      })
      .finally(() => {
        if (this.sigChain.get(peer) === next) this.sigChain.delete(peer);
      });
    this.sigChain.set(peer, next);
  }

  private async applySignal(peer: string, s: Signal): Promise<void> {
    if (s.type === 'offer') {
      const existing = this.peers.get(peer);
      if (existing?.open) return;
      // Glare: both sides offered; the lower device id keeps its offer.
      if (existing && this.selfId < peer) return;
      const carried = this.peers.get(peer)?.pendingIce ?? [];
      this.disconnect(peer);
      const p = this.create(peer);
      p.pendingIce.push(...carried);
      const buffered = this.earlyIce.get(peer);
      if (buffered) {
        p.pendingIce.push(...buffered);
        this.earlyIce.delete(peer);
      }
      await p.pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: s.sdp }));
      if (this.peers.get(peer) !== p) return;
      const answer = await p.pc.createAnswer();
      if (this.peers.get(peer) !== p) return;
      await p.pc.setLocalDescription(answer);
      if (this.peers.get(peer) !== p) return;
      this.sig(peer, { type: 'answer', sdp: answer.sdp } satisfies Signal);
      await this.flushIce(peer);
    } else if (s.type === 'answer') {
      const p = this.peers.get(peer);
      if (!p || p.pc.signalingState !== 'have-local-offer') return;
      await p.pc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: s.sdp }));
      if (this.peers.get(peer) !== p) return;
      await this.flushIce(peer);
    } else if (s.type === 'ice') {
      const p = this.peers.get(peer);
      if (!p) {
        const list = this.earlyIce.get(peer) ?? [];
        if (list.length < 32) list.push(s);
        if (!this.earlyIce.has(peer) && this.earlyIce.size >= 32) {
          const oldest = this.earlyIce.keys().next().value;
          if (oldest !== undefined) this.earlyIce.delete(oldest);
        }
        this.earlyIce.set(peer, list);
        return;
      }
      if (!p.pc.remoteDescription) {
        if (p.pendingIce.length < 32) p.pendingIce.push(s);
      } else {
        await p.pc.addIceCandidate(new RTCIceCandidate(s.candidate)).catch(() => undefined);
      }
    }
  }

  disconnect(peer: string): void {
    const p = this.peers.get(peer);
    if (!p) return;
    this.peers.delete(peer);
    if (p.timer) clearTimeout(p.timer);
    if (p.idleTimer) clearTimeout(p.idleTimer);
    if (p.discTimer) clearTimeout(p.discTimer);
    try {
      p.dc?.close();
      p.pc.close();
    } catch {
      // already closed
    }
  }

  /** Disconnect only if `p` is still the live entry: a replaced connection's late events must not kill its successor. */
  private drop(peer: string, p: Peer): void {
    if (this.peers.get(peer) === p) this.disconnect(peer);
  }

  close(): void {
    this.earlyIce.clear();
    this.sigChain.clear();
    for (const id of [...this.peers.keys()]) this.disconnect(id);
  }

  private touchIdle(peer: string, p: Peer): void {
    if (p.idleTimer) clearTimeout(p.idleTimer);
    p.idleTimer = setTimeout(() => this.drop(peer, p), IDLE_CLOSE_MS);
  }

  private create(peer: string): Peer {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const p: Peer = { pc, dc: null, open: false, timer: null, idleTimer: null, discTimer: null, pendingIce: [] };
    this.peers.set(peer, p);
    pc.addEventListener('icecandidate', (e) => {
      if (this.peers.get(peer) !== p) return;
      const c = (e as { candidate: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null } | null }).candidate;
      if (c) this.sig(peer, { type: 'ice', candidate: { candidate: c.candidate, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex } } satisfies Signal);
    });
    pc.addEventListener('datachannel', (e) => {
      if (this.peers.get(peer) !== p) return;
      this.wireChannel(peer, p, (e as unknown as { channel: NonNullable<Peer['dc']> }).channel);
    });
    const armDiscTimer = () => {
      if (p.discTimer) return;
      p.discTimer = setTimeout(() => {
        p.discTimer = null;
        if (this.peers.get(peer) !== p) return;
        if (pc.connectionState !== 'connected' && pc.iceConnectionState !== 'connected' && pc.iceConnectionState !== 'completed') {
          this.drop(peer, p);
        }
      }, DISCONNECT_GRACE_MS);
    };
    pc.addEventListener('connectionstatechange', () => {
      if (this.peers.get(peer) !== p) return;
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.drop(peer, p);
      } else if (pc.connectionState === 'disconnected') {
        armDiscTimer();
      } else if (pc.connectionState === 'connected' && p.discTimer) {
        clearTimeout(p.discTimer);
        p.discTimer = null;
      }
    });
    pc.addEventListener('iceconnectionstatechange', () => {
      if (this.peers.get(peer) !== p) return;
      const st = pc.iceConnectionState;
      if (st === 'failed' || st === 'closed') {
        this.drop(peer, p);
      } else if (st === 'disconnected') {
        armDiscTimer();
      } else if ((st === 'connected' || st === 'completed') && pc.connectionState === 'connected' && p.discTimer) {
        clearTimeout(p.discTimer);
        p.discTimer = null;
      }
    });
    p.timer = setTimeout(() => {
      if (!p.open) this.drop(peer, p);
    }, CONNECT_TIMEOUT_MS);
    return p;
  }

  private wireChannel(peer: string, p: Peer, dc: NonNullable<Peer['dc']>): void {
    if (p.dc && p.dc !== dc) {
      try {
        p.dc.close();
      } catch {
        // ignore
      }
    }
    p.dc = dc;
    dc.addEventListener('open', () => {
      if (this.peers.get(peer) !== p) return;
      p.open = true;
      if (p.timer) clearTimeout(p.timer);
      this.touchIdle(peer, p);
    });
    dc.addEventListener('close', () => {
      if (p.dc === dc) this.drop(peer, p);
    });
    dc.addEventListener('message', (e) => {
      if (this.peers.get(peer) !== p) return;
      const data = (e as unknown as { data: string }).data;
      if (typeof data === 'string') {
        try {
          this.touchIdle(peer, p);
          this.msg(peer, unb64(data));
        } catch {
          // ignore malformed
        }
      }
    });
  }

  private async flushIce(peer: string): Promise<void> {
    const p = this.peers.get(peer);
    if (!p) return;
    const q = p.pendingIce;
    p.pendingIce = [];
    for (const s of q) if (s.type === 'ice') await p.pc.addIceCandidate(new RTCIceCandidate(s.candidate)).catch(() => undefined);
  }
}
