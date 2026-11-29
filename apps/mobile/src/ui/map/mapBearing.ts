import { create } from 'zustand';

/**
 * Map camera bearing & zoom, read only by sprite markers (to pick a heading frame and scale group scenes).
 * Kept out of the app store and out of CrewMapView state so camera movement never re-renders the map tree.
 */
export const useMapBearing = create<{ bearing: number; zoom: number }>(() => ({ bearing: 0, zoom: 15.5 }));

/** Bearing change below which the shown sprite frame cannot change (16 frames = 22.5° each). */
export const BEARING_STEP_DEG = 6;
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
