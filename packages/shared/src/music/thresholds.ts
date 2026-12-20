/** Crew music queue tunables (D92). One place for every knob; tested in `shared/test/music.test.ts`. */
export const MUSIC = {
  /** Pending songs one person may have queued at once. */
  maxPerUser: 10,
  /** Pending songs in the whole queue. */
  maxItems: 60,
  /** Title / artist length kept (characters). */
  textMax: 100,
  /** Share link length kept (characters). */
  urlMax: 300,
  /** Adds one person may make per minute (host-side rate limit). */
  addsPerMin: 6,
  /** Subscribed guests per session (the host seals one snapshot per guest). */
  maxGuests: 12,
  /** The host coalesces queue changes into one snapshot per this window. */
  snapshotDebounceMs: 700,
  /** Without a snapshot for this long, a guest treats the session as gone. */
  guestStaleMs: 45 * 60_000,
  /** The host re-sends its snapshot this often while guests are subscribed (catches lost messages). */
  heartbeatMs: 10 * 60_000,
  /** An open announcement stays joinable this long without a refresh. */
  openTtlMs: 3 * 3_600_000,
  /** After firing a song, metadata changes inside this window are the old track winding down. */
  identifyGraceMs: 1_500,
  /** If the session still shows the same track as before the request, accept it as ours after this (same song twice). */
  sameTrackMs: 8_000,
  /** No track identified this long after firing: the host is asked to tap Next when the song ends. */
  unconfirmedMs: 30_000,
  /** Playback stopped within this much of the track duration counts as finished. */
  endTolMs: 2_500,
  /** Catalog hits shown per guest search (D141). */
  searchLimit: 15,
  /** Wait after the last keystroke before a catalog search (D141; iTunes Search allows about 20 calls/min). */
  searchDebounceMs: 600,
  /** Playlists listed from the player's app (D141). */
  playlistsMax: 40,
  /** Back in the foreground after this long without a snapshot: re-join / re-send (D141). */
  resyncMs: 60_000,
  /** "More" raises the iTunes `limit` by `searchLimit` up to this (documented max 200; no documented offset) (D148). */
  searchMax: 60,
  /** After HTTP 403/429 from a catalog, wait this long before the next search (D148). */
  searchBackoffMs: 60_000,
  /** A match at or above this score plays without asking (0..1) (D148). */
  matchSure: 0.8,
  /** ...and only if it beats the runner-up (a different song) by this much. */
  matchMargin: 0.1,
  /** Below this, a candidate is not offered at all. */
  matchMin: 0.45,
  /** Track lengths within this count as the same recording. */
  durTolMs: 7_000,
  /** Candidates shown to the player when unsure. */
  pickMax: 3,
  /** Apple-id resolutions (iTunes data) kept on the player's phone; Spotify-derived ones are memory only (D148). */
  resolveKeepMs: 30 * 86_400_000,
  /** Resolutions kept per player phone. */
  resolveMax: 400,
} as const;
