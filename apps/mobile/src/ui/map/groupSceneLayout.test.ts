import { describe, expect, it } from 'vitest';
import type { PoseSlot } from '@crewmap/shared/groupPoses';
import { feetFrac, POSE_HALF, AVATAR_HALF, POSE_VIEW } from '../../avatar3d/spriteFrame';
import { groupZoomScale, layoutGroupScene } from './groupSceneLayout';

const slot = (partial: Partial<PoseSlot>): PoseSlot => ({
  x: 0,
  y: 0,
  jump: 0,
  scale: 1,
  rot: 0,
  mirror: false,
  z: 0,
  frame: 0,
  action: 0,
  heading: 8,
  ...partial,
});

describe('groupSceneLayout', () => {
  it('scales group scenes smoothly up as you zoom in and caps at 1.3 (1.0 while driving)', () => {
    const out = groupZoomScale(13, false);
    const mid = groupZoomScale(15.5, false);
    const close = groupZoomScale(19.5, false);
    expect(out).toBeCloseTo(0.8, 2);
    expect(mid).toBeCloseTo(1.0, 2);
    expect(close).toBeCloseTo(1.3, 2);
    expect(groupZoomScale(19.5, true)).toBe(1.0);
  });

  it('orbits positions, depth order, and 16-way sprite headings cleanly across 360 degrees', () => {
    const slots = [
      slot({ x: -0.6, y: 0.4, heading: 8, z: 1 }), // front-left facing South (col 8)
      slot({ x: 0.6, y: -0.4, heading: 8, z: 0 }), // back-right facing South (col 8)
    ];
    const ids = ['a', 'b'];

    // Bearing 0° (North up): 'a' is in front (drawn last) and faces the camera (col 8).
    const north = layoutGroupScene(slots, ids, 16, 0, false);
    expect(north.members.map((m) => m.id)).toEqual(['b', 'a']);
    expect(north.members[1]!.viewHeading).toBe(8);
    expect(north.members[1]!.left).toBeLessThan(north.members[0]!.left);

    // Bearing 180° (looking from behind): 'b' is now in front, left/right swapped, and both show their backs (col 0)!
    const south = layoutGroupScene(slots, ids, 16, 180, false);
    expect(south.members.map((m) => m.id)).toEqual(['a', 'b']);
    expect(south.members[0]!.viewHeading).toBe(0);
    expect(south.members[1]!.viewHeading).toBe(0);
    expect(south.members[0]!.left).toBeGreaterThan(south.members[1]!.left);
  });

  it('grows sprite sizes clearly when zoomed all the way in', () => {
    const slots = [slot({ x: -0.5 }), slot({ x: 0.5 })];
    const far = layoutGroupScene(slots, ['a', 'b'], 13.5, 0, false);
    const close = layoutGroupScene(slots, ['a', 'b'], 19.5, 0, false);
    expect(close.width).toBeGreaterThan(far.width * 1.5);
    expect(close.members[0]!.size).toBeGreaterThan(80);
  });

  it('lands feet on groundY and expands height so tall or jumping poses never clip', () => {
    const poseScale = POSE_HALF / AVATAR_HALF;
    const grounded = layoutGroupScene([slot({ x: -0.4 }), slot({ x: 0.4 })], ['a', 'b'], 15.5, 0, false, poseScale);
    const f = feetFrac(POSE_VIEW);
    for (const m of grounded.members) {
      const drawSz = Math.round(m.size * poseScale);
      expect(m.top + f * drawSz).toBeCloseTo(grounded.groundY, 0);
      expect(m.top).toBeGreaterThanOrEqual(0);
      expect(m.top + drawSz).toBeLessThanOrEqual(grounded.height);
    }

    const tall = layoutGroupScene(
      [slot({ x: 0, y: -1, jump: 0.6, scale: 1.5 }), slot({ x: 0, y: 1, scale: 1.4 })],
      ['top', 'bot'],
      15.5,
      0,
      false,
      poseScale,
    );
    expect(tall.height).toBeGreaterThan(128);
    for (const m of tall.members) {
      const drawSz = Math.round(m.size * poseScale);
      expect(m.top).toBeGreaterThanOrEqual(0);
      expect(m.top + drawSz).toBeLessThanOrEqual(tall.height);
    }
  });
});
