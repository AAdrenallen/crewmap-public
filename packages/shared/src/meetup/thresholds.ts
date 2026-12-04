/** Fair meeting point tunables (D86). One place for every knob; tested in `shared/test/meetup.test.ts`. */
export const MEETUP = {
  /** The organizer waits this long for answers, then may go ahead with whoever joined. */
  gatherMs: 2 * 60_000,
  /** Tolerated clock skew between phones (invite deadline, late answers). */
  skewMs: 60_000,
  /** A chosen place stays as a card this long unless dismissed. */
  cardMs: 3 * 3_600_000,
  /** Most people in one meetup (organizer included); the Matrix call needs room for candidates too. */
  maxPeople: 12,
  /** Mapbox Matrix `driving` profile: at most this many coordinates per request (sources + destinations). */
  matrixMaxCoords: 25,
  /** Fewest candidates worth a Matrix call. */
  minCandidates: 3,
  /** Matrix elements (people × candidates) per request: normal budget / lean budget (D60 counts elements). */
  maxElements: 120,
  leanElements: 40,
  /** Candidates scored offline (straight-line estimates cost nothing). */
  offlineCandidates: 40,
  /** Share of candidate slots kept for named places (POIs) when there are enough. */
  poiShare: 0.5,
  /** Ring points around the fair centre: fractions of the enclosing-circle radius, and points per ring. */
  rings: [
    { frac: 0.15, n: 6 },
    { frac: 0.35, n: 8 },
  ] as readonly { frac: number; n: number }[],
  /** Ring radius bounds (m): never closer than this, never farther. */
  ringMinM: 400,
  ringMaxM: 15_000,
  /** POIs must lie within this distance of the people's convex hull (m): max(hullBufferM, radius × hullBufferFrac). */
  hullBufferM: 1_000,
  hullBufferFrac: 0.2,
  /** POIs whose straight-line max distance exceeds the enclosing radius × this are not fair candidates. */
  poiLensFactor: 1.3,
  /** Candidates closer than this are one place (the first kept). */
  dedupeM: 150,
  /** A candidate that snaps farther than this from a road is not a place to meet (field, lake). */
  maxSnapM: 400,
  /** Minimax with a tolerance: candidates whose slowest ETA is within this of the best are ordered by total time. */
  tieTolS: 60,
  /** Inside the tolerance band a named place is preferred by this much total time. */
  poiBonusS: 120,
  /** Suggestions shown, and the least distance between two of them (m). */
  suggestions: 3,
  minSepM: 500,
  /** Search Box category queried for named candidates (one request; cafés and restaurants). */
  searchCategory: 'food_and_drink',
  /** Radius around the fair centre for named places (m): clamp(radius × frac, min, max). */
  poiRadiusFrac: 0.5,
  poiRadiusMinM: 1_500,
  poiRadiusMaxM: 10_000,
} as const;
