import { crewPingOp, crewPingWaitMs, type CrewPingPeerState } from '@crewmap/shared/companions';
import { sealJson } from './companions';
import { peerSupports, type PeerProtocol } from './protocol';
import type { DeliveryReport } from './router';

/**
 * Ping crew, sender side (D139): one sealed `where-ask` op 'ping' per crewmate through the chosen crew, so it rides
 * the acked, wake-worthy path Ring uses (urgent early wake for a dozing peer, retries, sentinel widening). Tracks what
 * really happened per crewmate: `delivered` only on the recipient's ack, never because a router took it.
 */
export interface CrewPingDeps {
  /** Send through this crew only. Returns the envelope id, or '' when nothing can carry it. */
  sendTo(crewId: string, peer: string, payload: Uint8Array): Promise<string>;
  boxPkOf(peer: string): Uint8Array | null;
  protocolOf(peer: string): PeerProtocol | null | undefined;
  now(): number;
  newId(): string;
}

export interface CrewPingRun {
  crewId: string;
  id: string;
  at: number;
  peers: Record<string, CrewPingPeerState>;
}

/** Acks that beat `sendTo`'s promise (fast direct link) are remembered this long, by envelope id. */
const EARLY_ACKS_MAX = 64;

export class CrewPingSender {
  private readonly runs = new Map<string, CrewPingRun>();
  private readonly lastSent = new Map<string, number>();
  /** Envelope id → (crew, peer) of the run it belongs to. */
  private readonly pending = new Map<string, { crewId: string; runId: string; peer: string }>();
  private readonly early = new Map<string, boolean>();
  private readonly listeners = new Set<(run: CrewPingRun) => void>();

  constructor(private readonly d: CrewPingDeps) {}

  run(crewId: string): CrewPingRun | null {
    return this.runs.get(crewId) ?? null;
  }

  /** ms until this crew may be pinged again (0 = now). */
  waitMs(crewId: string): number {
    return crewPingWaitMs(this.lastSent.get(crewId) ?? null, this.d.now());
  }

  onChange(cb: (run: CrewPingRun) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** Ping every member but me. 'wait' while the per-crew gap runs. Peers known to be older builds are not sent to. */
  async ping(crewId: string, members: readonly string[], me: string): Promise<CrewPingRun | 'wait'> {
    const now = this.d.now();
    if (this.waitMs(crewId) > 0) return 'wait';
    this.lastSent.set(crewId, now);
    const id = this.d.newId();
    const peers: Record<string, CrewPingPeerState> = {};
    const targets: string[] = [];
    for (const m of new Set(members)) {
      if (m === me) continue;
      if (peerSupports(this.d.protocolOf(m), 'crewPing') === false) peers[m] = 'old';
      else if (!this.d.boxPkOf(m)) peers[m] = 'unreachable';
      else {
        peers[m] = 'sending';
        targets.push(m);
      }
    }
    const run: CrewPingRun = { crewId, id, at: now, peers };
    this.runs.set(crewId, run);
    this.emit(run);
    const op = crewPingOp(id, crewId, now);
    await Promise.all(
      targets.map(async (peer) => {
        const pk = this.d.boxPkOf(peer);
        // A bad key (sealing throws) or a failed send both read as unreachable.
        const env = pk ? await Promise.resolve().then(() => this.d.sendTo(crewId, peer, sealJson(pk, op))).catch(() => '') : '';
        if (this.runs.get(crewId)?.id !== id) return;
        if (!env) return this.set(crewId, id, peer, 'unreachable');
        const acked = this.early.get(env);
        if (acked !== undefined) {
          this.early.delete(env);
          return this.set(crewId, id, peer, acked ? 'delivered' : 'unreachable');
        }
        this.pending.set(env, { crewId, runId: id, peer });
        this.set(crewId, id, peer, 'waiting');
      }),
    );
    return this.runs.get(crewId) ?? run;
  }

  /** Router delivery report (any kind; only `where-ask` pings of this session matter). */
  onDelivery(r: DeliveryReport): void {
    if (r.kind !== 'where-ask') return;
    const p = this.pending.get(r.id);
    if (!p) {
      // Possibly a ping whose sendTo has not resolved yet; otherwise an ask/ring report, harmless and bounded.
      this.early.set(r.id, r.ok);
      if (this.early.size > EARLY_ACKS_MAX) this.early.delete(this.early.keys().next().value as string);
      return;
    }
    this.pending.delete(r.id);
    this.set(p.crewId, p.runId, p.peer, r.ok ? 'delivered' : 'unreachable');
  }

  private set(crewId: string, runId: string, peer: string, st: CrewPingPeerState): void {
    const cur = this.runs.get(crewId);
    if (!cur || cur.id !== runId || cur.peers[peer] === st || cur.peers[peer] === 'delivered') return;
    const next: CrewPingRun = { ...cur, peers: { ...cur.peers, [peer]: st } };
    this.runs.set(crewId, next);
    this.emit(next);
  }

  private emit(run: CrewPingRun): void {
    for (const l of this.listeners) l(run);
  }
}
