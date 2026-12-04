/** Regroup gate tunables (D90). */
export const REGROUP = {
  /** A regroup ends by itself this long after it started. */
  expireMs: 2 * 3_600_000,
  /** Within this distance of the spot a member counts as "here" automatically. */
  hereRadiusM: 75,
  /** Tolerated clock skew between phones. */
  skewMs: 60_000,
  /** Ended regroups stay listed this long, then are forgotten. */
  keepEndedMs: 10 * 60_000,
  /** A shared ETA older than this is shown as "on the way" without a time. */
  etaStaleMs: 10 * 60_000,
  maxPeople: 24,
} as const;
