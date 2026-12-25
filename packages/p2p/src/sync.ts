import * as Y from 'yjs';
import { concat } from './crypto/sodium';
import type { Router } from './router';

export interface DocPersistence {
  /** Compacted state saved earlier, or null. */
  load(): Promise<Uint8Array | null>;
  /** Append an incremental update (cheap); compact occasionally. */
  append(update: Uint8Array): Promise<void>;
  compact(state: Uint8Array): Promise<void>;
}

export const REMOTE = 'remote';
const COMPACT_EVERY = 200;
/** Relays commonly cap events at 64 KB, and a payload is base64 twice on the wire (envelope, then event): x 1.78 + ~700 B. */
export const MAX_UPDATE_BYTES = 34_000;

const varUint = (n: number): number[] => {
  const out: number[] = [];
  for (; n > 127; n = Math.floor(n / 128)) out.push((n % 128) | 128);
  out.push(n);
  return out;
};

/**
 * Splits a Yjs (v1) update into valid updates of at most `max` bytes, which together equal it in any order (Yjs holds a
 * part until the structs it depends on arrive, so older builds apply them too). A single value larger than `max` cannot
 * be split and goes alone.
 */
export function splitUpdate(update: Uint8Array, max = MAX_UPDATE_BYTES): Uint8Array[] {
  if (update.length <= max) return [update];
  const { structs, ds } = Y.decodeUpdate(update);
  const out: Uint8Array[] = [];
  // One part = runs of consecutive structs, one run per client. 24 B covers the counts and ids of a run header.
  let runs: { client: number; clock: number; parts: Uint8Array[] }[] = [];
  let size = 0;
  const flush = () => {
    if (!runs.length) return;
    out.push(concat(new Uint8Array(varUint(runs.length)), ...runs.flatMap((r) => [new Uint8Array([...varUint(r.parts.length), ...varUint(r.client), ...varUint(r.clock)]), ...r.parts]), new Uint8Array([0])));
    runs = [];
    size = 0;
  };
  for (const s of structs) {
    const enc = new Y.UpdateEncoderV1();
    s.write(enc, 0);
    const bytes = enc.toUint8Array();
    if (size && size + bytes.length + 24 > max) flush();
    let run = runs[runs.length - 1];
    if (run?.client !== s.id.client) {
      run = { client: s.id.client, clock: s.id.clock, parts: [] };
      runs.push(run);
      size += 24;
    }
    run.parts.push(bytes);
    size += bytes.length;
  }
  flush();
  // Deletions: updates with no structs, a bounded number of ranges each (a range is at most 16 B, a client header 12 B).
  const perPart = Math.max(1, Math.floor((max - 24) / 16));
  for (const [client, items] of ds.clients)
    for (let i = 0; i < items.length; i += perPart) {
      const part = items.slice(i, i + perPart);
      out.push(new Uint8Array([0, 1, ...varUint(client), ...varUint(part.length), ...part.flatMap((d) => [...varUint(d.clock), ...varUint(d.len)])]));
    }
  return out;
}

/**
 * Keeps one Y.Doc per circle in sync over the router: local edits broadcast as durable 'sync-update' events (offline
 * peers catch up from relays within 7 days); on (re)connect peers exchange state vectors and send each other diffs.
 */
export class CircleSync {
  private appended = 0;
  private offUpdate: (() => void) | null = null;
  private readonly offs: (() => void)[] = [];
  readonly stats = { sent: 0, applied: 0, diffsSent: 0, oversized: 0 };

  constructor(
    readonly doc: Y.Doc,
    private readonly router: Router,
    private readonly persist: DocPersistence,
  ) {}

  async start(opts?: { skipInitialLoad?: boolean }): Promise<void> {
    if (!opts?.skipInitialLoad) {
      const saved = await this.persist.load();
      if (saved) Y.applyUpdate(this.doc, saved, REMOTE);
    }
    const onUpdate = (update: Uint8Array, origin: unknown) => {
      void this.persist.append(update).then(() => this.maybeCompact());
      if (origin === REMOTE) return;
      if (update.length > MAX_UPDATE_BYTES) this.stats.oversized++;
      for (const part of splitUpdate(update)) {
        this.stats.sent++;
        void this.router.broadcast('sync-update', part);
      }
    };
    this.doc.on('update', onUpdate);
    this.offUpdate = () => this.doc.off('update', onUpdate);
    this.offs.push(
      this.router.on('sync-update', (m) => this.apply(m.payload)),
      this.router.on('sync-diff', (m) => this.apply(m.payload)),
      this.router.on('sync-sv', (m) => {
        const diff = Y.encodeStateAsUpdate(this.doc, m.payload);
        // An empty diff encodes to 2 bytes.
        if (diff.length > 2) {
          this.stats.diffsSent++;
          void this.sendDiff(m.sender, diff);
        }
      }),
    );
    await this.announce();
  }

  /** One relay event per part, one after the other: a large document never becomes one burst relays would refuse. */
  private async sendDiff(to: string, diff: Uint8Array): Promise<void> {
    if (diff.length > MAX_UPDATE_BYTES) {
      // Asked again while the first answer is still going out: it covers this one (they ask again if parts got lost).
      if (this.sending.has(to)) return;
      this.sending.add(to);
    }
    for (const part of splitUpdate(diff)) await this.router.sendTo(to, 'sync-diff', part).catch(() => '');
    this.sending.delete(to);
  }
  private readonly sending = new Set<string>();

  /** Broadcast our state vector so peers send what we're missing (on start, reconnect, wake). */
  async announce(): Promise<void> {
    await this.router.broadcast('sync-sv', Y.encodeStateVector(this.doc));
  }

  stop(): void {
    this.offUpdate?.();
    for (const o of this.offs) o();
    this.offs.length = 0;
  }

  private apply(update: Uint8Array): void {
    try {
      Y.applyUpdate(this.doc, update, REMOTE);
      this.stats.applied++;
    } catch {
      // Malformed update from a (verified) member: ignore.
    }
  }

  private async maybeCompact(): Promise<void> {
    if (++this.appended < COMPACT_EVERY) return;
    this.appended = 0;
    await this.persist.compact(Y.encodeStateAsUpdate(this.doc));
  }
}

export class MemoryPersistence implements DocPersistence {
  private state: Uint8Array | null = null;
  private log: Uint8Array[] = [];
  async load(): Promise<Uint8Array | null> {
    if (!this.state && this.log.length === 0) return null;
    return Y.mergeUpdates([...(this.state ? [this.state] : []), ...this.log]);
  }
  async append(u: Uint8Array): Promise<void> {
    this.log.push(u);
  }
  async compact(s: Uint8Array): Promise<void> {
    this.state = s;
    this.log = [];
  }
}
