import { HealthTracker } from '../health';
import type { FeedSourceId, HealthStatus, HttpGet, SourceHealth } from '../types';

export interface FeedSnapshot<T> {
  /** When it was fetched (epoch ms). */
  at: number;
  data: T;
}

/** A failed load, with the health status it maps to. */
export class FeedError extends Error {
  constructor(
    readonly status: HealthStatus,
    message: string,
    readonly http: number | null = null,
  ) {
    super(message);
  }
}

export interface CachedFeedOptions<T> {
  id: FeedSourceId;
  refreshMs: number;
  /** Wait after a failure (or while one is being tried) before asking again. */
  retryMs: number;
  /** Shape check of a snapshot read back from storage (an older build may have written it). */
  valid: (data: T) => boolean;
  load: (getJson: (url: string) => Promise<unknown>, now: number) => Promise<T>;
}

/** `at` lies within the last `ms`. A time in the future (the clock was moved back) does not count. */
const within = (now: number, at: number, ms: number): boolean => now >= at && now - at < ms;

/** One small open-data document (D158): throttled, one request at a time, keeps the last good answer when a refresh fails. */
export class CachedFeed<T> {
  private readonly tracker: HealthTracker;
  private snap: FeedSnapshot<T> | null = null;
  private triedAt = -Infinity;
  private inflight: Promise<boolean> | null = null;

  constructor(
    private readonly opts: CachedFeedOptions<T>,
    private readonly http: HttpGet,
    private readonly onRequest?: () => void,
  ) {
    this.tracker = new HealthTracker(opts.id);
  }

  health(): SourceHealth {
    return this.tracker.get();
  }

  snapshot(): FeedSnapshot<T> | null {
    return this.snap;
  }

  restore(s: FeedSnapshot<T> | null, now: number): void {
    if (s && typeof s.at === 'number' && s.at <= now && s.data && this.opts.valid(s.data)) this.snap = s;
  }

  /** Fetches when due; true when new data was stored. Never throws. Concurrent callers share one request. */
  refresh(now: number): Promise<boolean> {
    if (this.inflight) return this.inflight;
    if (this.snap && within(now, this.snap.at, this.opts.refreshMs)) return Promise.resolve(false);
    if (within(now, this.triedAt, this.opts.retryMs)) return Promise.resolve(false);
    this.triedAt = now;
    this.tracker.attempt(now);
    this.inflight = this.run(now).finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async run(now: number): Promise<boolean> {
    try {
      const data = await this.opts.load(async (url) => {
        this.onRequest?.();
        const res = await this.http(url);
        if (res.status !== 200) throw new FeedError(res.status === 403 || res.status === 429 ? 'blocked' : 'degraded', `HTTP ${res.status}`, res.status);
        return res.json();
      }, now);
      this.snap = { at: now, data };
      this.tracker.ok(now);
      return true;
    } catch (e) {
      if (e instanceof FeedError) this.tracker.fail(now, e.status, e.message, e.http);
      else this.tracker.fail(now, 'degraded', e instanceof Error ? e.message : String(e));
      return false;
    }
  }
}
