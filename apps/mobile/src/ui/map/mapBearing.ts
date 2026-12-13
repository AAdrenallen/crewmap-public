import { create } from 'zustand';
import { headingFrame, SPRITE_HEADINGS } from '@crewmap/shared/avatar';

/**
 * Map camera bearing & zoom, read only by sprite markers (to pick a heading frame and scale group scenes).
 * Kept out of the app store and out of CrewMapView state so camera movement never re-renders the map tree.
 */
export const useMapBearing = create<{ bearing: number; zoom: number }>(() => ({ bearing: 0, zoom: 15.5 }));

/** Last settled visible bounds (read by marker jobs, never subscribed): off-screen markers tick slowly. */
let viewBounds: { n: number; e: number; s: number; w: number } | null = null;
export function setMapBounds(b: { north: number; east: number; south: number; west: number }): void {
  viewBounds = { n: b.north, e: b.east, s: b.south, w: b.west };
}
/** Outside the visible map plus a margin of half its size (camera moves are polled, so keep a buffer). */
export function offScreen(lat: number, lng: number): boolean {
  const b = viewBounds;
  if (!b || b.e < b.w) return false;
  const my = (b.n - b.s) / 2;
  const mx = (b.e - b.w) / 2;
  return lat > b.n + my || lat < b.s - my || lng > b.e + mx || lng < b.w - mx;
}

/** Bearing noise floor: markers subscribe to their own frame (22.5°), so a fine step only re-renders those whose frame flips. */
export const BEARING_STEP_DEG = 2;
/** Zoom change threshold for adaptive group-scene sizing (avoids jittery micro-resizes). */
export const ZOOM_STEP = 0.2;

export function setMapBearing(deg: number): void {
  const cur = useMapBearing.getState().bearing;
  if (Math.abs(((deg - cur + 540) % 360) - 180) >= BEARING_STEP_DEG) useMapBearing.setState({ bearing: deg });
}

export function setMapZoom(zoom: number): void {
  if (!Number.isFinite(zoom)) return;
  const cur = useMapBearing.getState().zoom;
  if (Math.abs(zoom - cur) >= ZOOM_STEP) useMapBearing.setState({ zoom });
}

/**
 * Sprite heading snapped to its sheet frame (22.5°) relative to the map bearing, read straight from the bearing
 * store: a marker re-renders on a frame change, not on every pose tick or camera turn.
 */
export function useFrameHeading(heading: number | null, bearingOverride?: number | null): number | null {
  const frame = useMapBearing((s) => headingFrame(heading, bearingOverride ?? s.bearing));
  return heading === null ? null : frame * (360 / SPRITE_HEADINGS);
}
