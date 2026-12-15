/**
 * Tunables for offline map regions (D79). Covered by test/offlineMaps.test.ts.
 *
 * Mapbox Maps SDK v10+/v11 downloads offline data as tile packs: fixed groups of tiles per tileset, keyed by an index
 * zoom (docs.mapbox.com/android/maps/guides/offline/concepts). A tile region pulls every pack its box touches, so the
 * size and the pack count depend on the packs, not on the exact box.
 */
export const OFFLINE_MAPS = {
  styleURL: 'mapbox://styles/mapbox/standard',
  /** Extra tilesets the map uses outside the style (CrewMapView's `streets` source, D72). DEM stays online-only. */
  extraTilesets: ['mapbox://mapbox.mapbox-streets-v8'] as readonly string[],
  /** Zooms saved. z ≥ 15 overzooms the z14 data offline; z < 6 (the world pack) is not needed for driving. */
  minZoom: 6,
  maxZoom: 14,
  /** Mapbox pack scheme: [index zoom, first zoom, last zoom]. */
  packScheme: [
    [0, 0, 5],
    [6, 6, 10],
    [11, 11, 14],
    [12, 15, 16],
  ] as readonly (readonly [number, number, number])[],
  /** Tilesets per pack cell (Standard = streets + its own data, plus our streets source deduped). Conservative. */
  tilesetsPerCell: 3,
  /**
   * Estimated bytes per pack cell, all tilesets, by index zoom. Uncalibrated guesses (UNVERIFIED): the app scales them
   * by the measured/estimated ratio of regions already downloaded (`calibratedBytes`).
   */
  cellBytes: { 0: 40e6, 6: 12e6, 11: 4e6, 12: 25e6 } as Readonly<Record<number, number>>,
  /** Style, sprites and glyphs, stored once. */
  styleBytes: 6e6,
  /** Mapbox hard limit is 750 unique packs per tile store; keep headroom (ambient use, other tilesets). */
  maxPacks: 600,
  /** Saved regions (a route corridor counts once, whatever its box count). */
  maxRegions: 8,
  /** Storage cap choices (MB) and the default. */
  storageOptionsMB: [500, 1000, 2000] as readonly number[],
  defaultStorageMB: 1000,
  /** Route corridor: half-width around the line, and the most boxes (tile regions) one corridor may use. */
  corridorBufferM: 3000,
  /** A temporary route-corridor pack is deleted after this age even if no drive used it. */
  tempMaxAgeMs: 7 * 24 * 3600_000,
  maxCorridorBoxes: 12,
  /** Corridor boxes are aligned to this zoom's tiles (= the 11–14 pack cells, so boxes never pull extra packs). */
  corridorZoom: 11,
  /** A downloaded region is refreshed after this long (only under the download policy). */
  refreshAfterMs: 30 * 86_400_000,
  /** Calibration ratio is clamped to this range. */
  calibrationRange: [0.25, 4] as readonly [number, number],
};
