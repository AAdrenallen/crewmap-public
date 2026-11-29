import { headingFrame, SPRITE_HEADINGS } from '@crewmap/shared/avatar';
import type { PoseSlot } from '@crewmap/shared/groupPoses';
import { feetFrac, POSE_VIEW } from '../../avatar3d/spriteFrame';

/** Base group-scene canvas dimensions at zoom 15.5 (scales smoothly with map zoom). */
const BASE_SCENE_W = 176;
const BASE_SCENE_H = 128;

/**
 * Smooth zoom multiplier for same-spot group freeze-frame scenes:
 * - Zoomed out (≤ 13.5): 0.80× so clusters stay tidy over the city.
 * - Neighborhood (15.5): 1.00× (crewmates match solo marker size ~68 dp).
 * - Fully zoomed in (19.5+): 1.30× (~88 dp each) so outfits, faces & poses stay crisp without drifting off the lot.
 * While driving, capped at 1.0× to keep navigation uncluttered.
 */
export function groupZoomScale(zoom: number, driving: boolean): number {
  const clamped = Math.max(13.5, Math.min(19.5, Number.isFinite(zoom) ? zoom : 15.5));
  const scale = clamped <= 15.5 ? 0.8 + ((clamped - 13.5) / 2) * 0.2 : 1.0 + ((clamped - 15.5) / 4) * 0.3;
  return driving ? Math.min(1.0, scale) : scale;
}

export interface OrbitMemberLayout {
  id: string;
  slot: PoseSlot;
  /** Sprite logical size (passed to `PosedSprite`). */
  size: number;
  /** Left offset inside the scene box (centered for `drawSize = size * poseScale`). */
  left: number;
  /** Top offset inside the scene box so feet land at `groundY + ry * spreadY - jumpPx`. */
  top: number;
  /** 16-heading column relative to the current map camera bearing (allows 360° orbit inspection). */
  viewHeading: number;
  /** Depth order (higher = closer to camera / drawn on top). */
  depth: number;
}

export interface GroupSceneMetrics {
  width: number;
  height: number;
  /** Ground-plane Y (dp from top of scene box) used to anchor the MarkerView at the crew's feet. */
  groundY: number;
  members: OrbitMemberLayout[];
}

/**
 * Computes zoom-adaptive, 360°-camera-orbitable layout for a same-spot group freeze-frame.
 * Rotating the map camera orbits every crewmate's ground position `(x, y)`, re-sorts front-to-back depth,
 * and picks the matching 16-heading 3D sprite column so you can inspect the freeze-frame from all sides.
 */
export function layoutGroupScene(
  slots: readonly PoseSlot[],
  ids: readonly string[],
  zoom: number,
  bearingDeg: number,
  driving: boolean,
  poseScale = 1,
): GroupSceneMetrics {
  const n = Math.min(slots.length, ids.length);
  const zScale = groupZoomScale(zoom, driving);
  const width = Math.round(BASE_SCENE_W * zScale);
  const baseH = Math.round(BASE_SCENE_H * zScale);
  const baseSize = (n <= 2 ? 68 : n <= 4 ? 58 : 48) * zScale;

  const rad = (bearingDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const spreadX = width * 0.3;
  const spreadY = baseH * 0.2;
  const feet = feetFrac(POSE_VIEW);

  let minRelTop = 0;
  let maxRelBottom = 0;
  const staged: Array<{
    id: string;
    slot: PoseSlot;
    size: number;
    left: number;
    relTop: number;
    viewHeading: number;
    depth: number;
  }> = [];

  for (let i = 0; i < n; i++) {
    const slot = slots[i]!;
    const id = ids[i]!;
    // Ground plane (+x = East, +y = South) rotated into current camera screen space.
    const rx = slot.x * cos + slot.y * sin;
    const ry = -slot.x * sin + slot.y * cos;
    // Subtle perspective scale so whoever orbits to the front feels slightly closer.
    const depthScale = 0.96 + Math.max(-1, Math.min(1, ry)) * 0.06;
    const size = Math.round(baseSize * slot.scale * depthScale);
    const drawSz = Math.round(size * poseScale);
    const jumpPx = Math.round(slot.jump * 22 * zScale);
    const footOffset = ry * spreadY - jumpPx;
    const relTop = footOffset - feet * drawSz;
    const relBottom = footOffset + (1 - feet) * drawSz;
    if (relTop < minRelTop) minRelTop = relTop;
    if (relBottom > maxRelBottom) maxRelBottom = relBottom;
    const worldDeg = (((slot.heading % SPRITE_HEADINGS) + SPRITE_HEADINGS) % SPRITE_HEADINGS) * (360 / SPRITE_HEADINGS);
    const viewHeading = headingFrame(worldDeg, bearingDeg);

    staged.push({
      id,
      slot,
      size,
      left: Math.round(width / 2 + rx * spreadX - drawSz / 2),
      relTop,
      viewHeading,
      depth: ry * 10 + slot.z * 0.01,
    });
  }

  const groundY = Math.round(Math.max(baseH * 0.78, Math.ceil(-minRelTop)));
  const height = Math.round(Math.max(baseH, groundY + Math.ceil(maxRelBottom + 0.5)));
  const members: OrbitMemberLayout[] = staged.map(({ relTop, ...m }) => ({
    ...m,
    top: Math.round(groundY + relTop),
  }));
  members.sort((a, b) => a.depth - b.depth);
  return { width, height, groundY, members };
}
