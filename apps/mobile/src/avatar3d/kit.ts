import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import * as THREE from 'three';
import { DEFAULT_CAR, hairOf, type AvatarConfig, type CarConfig, type FinishId } from '@crewmap/shared/avatar';
import manifest from '../../assets/models/kit/manifest.json';
import { stillClock, type FinishClock } from './finishes';
import { avatarFinishes, avatarLook, carFinish, carLook, type LookOf } from './looks';
import { readPart, type PartData } from './partFile';
import { PARTS } from './parts.gen';
import { BARE_HEAD, JOINTS, MAX_MATERIALS, restPose, studioMaterial, type PartUniforms, type PoseUniforms } from './shader';

/**
 * Composes a character or ride from small part files (one per hair style, garment and body, vehicle, ...): only what
 * the look needs is read, every part is one draw call, and all parts share one shader. Built by tools/blender/kit2.
 */
type Limb = 'legL' | 'legR' | 'armL' | 'armR';
/** Pivot rotations [x, z] (radians), forward lean and yaw of the rider. */
export type RiderPose = Record<Limb, [number, number]> & {
  lean: number;
  yaw: number;
  /** Bend [left, right] (radians): knee > 0 folds the shin back, elbow < 0 lifts the hand to the front. */
  knee?: [number, number];
  elbow?: [number, number];
  /** Head pitch (against the lean, > 0 looks down) and yaw. */
  head?: [number, number];
};
export interface Ride {
  /** Vehicle scale in sprite world units. */
  scale: number;
  /** Rider hip position in vehicle-local Blender units (Z up, front = -Y). */
  seat: [number, number, number];
  /** Rider scale (the walking avatar is 1). */
  rider: number;
  pose: RiderPose;
  /** Free half sizes round the skull (side, front, back, up); absent where nothing is near the head. */
  room?: [number, number, number, number];
}
interface Manifest {
  rides: Record<string, Ride>;
  /** Party hat offset per hair style: it sits on the hair. */
  crest: Record<string, [number, number, number]>;
  /** `eye`: iris centre (side, height) and radius. */
  rig: { hip: number; eye: [number, number, number]; skull: [number, number, number]; pivots: Record<string, [number, number, number]>; knee: [number, number, number]; elbow: [number, number, number] };
  /** Part → body → file, for parts cut per body or jaw; parts without an entry have one file. */
  fits: Record<string, Record<string, string>>;
  covers: Partial<Record<'top' | 'bottom', Record<string, string[]>>>;
}
const M = manifest as unknown as Manifest;
const RIG = M.rig;

// ---------------------------------------------------------------- parts

interface Part extends PartData {
  geometry: THREE.BufferGeometry;
  bytes: number;
}

/** Parsed parts by file, least recently used first. Geometry is shared by every character, stage and bake. */
const cache = new Map<string, Promise<Part>>();
const KEEP = 90;
const IDLE_MS = 60_000;
let idle: ReturnType<typeof setTimeout> | null = null;

/** Running totals for the dev benchmark (dev/bench). */
export const partStats = { files: 0, bytes: 0, readMs: 0, parseMs: 0 };

const drop = (key: string): void => {
  void cache.get(key)?.then(
    ({ geometry }) => {
      // A character on screen re-uploads it at its next frame; disposeModel then frees it, the cache no longer can.
      geometry.userData.dropped = true;
      geometry.dispose();
    },
    () => undefined,
  );
  cache.delete(key);
};

/** Free the kit's geometry (also after a minute without use). A character on screen re-uploads what it still draws. */
export function clearParts(): void {
  for (const k of [...cache.keys()]) drop(k);
}

async function readFile(key: string): Promise<Part> {
  const mod = PARTS[key];
  if (!mod) throw new Error(`no kit part ${key}`);
  const t0 = Date.now();
  const asset = Asset.fromModule(mod());
  if (!asset.localUri) await asset.downloadAsync();
  const bytes = await new File(asset.localUri ?? asset.uri).bytes();
  const t1 = Date.now();
  const d = readPart(bytes);
  const g = new THREE.BufferGeometry();
  g.setAttribute('aPos', new THREE.BufferAttribute(d.pos, 4, true));
  g.setAttribute('aNormal', new THREE.BufferAttribute(d.normal, 4, true));
  g.setAttribute('aColor', new THREE.BufferAttribute(d.color, 4, true));
  g.setIndex(new THREE.BufferAttribute(d.index, 1));
  const [x0, y0, z0, x1, y1, z1] = d.box;
  g.boundingBox = new THREE.Box3(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1));
  g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
  if (d.opaque > 0) g.addGroup(0, d.opaque, 0);
  if (d.index.length > d.opaque) g.addGroup(d.opaque, d.index.length - d.opaque, 1);
  partStats.files++;
  partStats.bytes += bytes.byteLength;
  partStats.readMs += t1 - t0;
  partStats.parseMs += Date.now() - t1;
  return { ...d, geometry: g, bytes: bytes.byteLength };
}

function loadPart(key: string): Promise<Part> {
  if (idle) clearTimeout(idle);
  idle = setTimeout(clearParts, IDLE_MS);
  let p = cache.get(key);
  if (p) cache.delete(key);
  else {
    p = readFile(key);
    // A failed load is not cached: the next build may retry (the baker's breaker caps retries).
    p.catch(() => cache.delete(key));
  }
  cache.set(key, p);
  if (cache.size > KEEP) drop(cache.keys().next().value as string);
  return p;
}

/** Hair that hangs over the ears: earrings then drop in front of it. */
const EARS_COVERED: ReadonlySet<string> = new Set(['long', 'wavy', 'bob', 'lob', 'curtainBangs', 'shag', 'dreads']);

/** Hats that leave the hair free (bands and rings); under every other hat the pressed-down version is worn. */
const HAIR_FREE_HATS: ReadonlySet<string> = new Set(['none', 'catEars', 'headband', 'crown', 'party']);

/** File keys of a look, in draw order. */
export function partsOf(cfg: AvatarConfig): string[] {
  const fit = (id: string): string => {
    const f = M.fits[id];
    return f ? (f[cfg.body] ?? Object.values(f)[0]!) : id;
  };
  const covered = new Set([...(M.covers.top?.[cfg.top] ?? []), ...(M.covers.bottom?.[cfg.bottom] ?? [])]);
  const out = [`body_${cfg.body}`, ...['torso', 'arm', 'leg'].filter((a) => !covered.has(a)).map((a) => `body_${cfg.body}.${a}`)];
  out.push(fit(`face_${cfg.face}`));
  const hair = `hair_${hairOf(cfg)}`;
  if (cfg.hat === 'party' && PARTS[`${hair}.party`]) out.push(`${hair}.party`); // a crest with room for the hat
  else if (hairOf(cfg) !== 'none') out.push(!HAIR_FREE_HATS.has(cfg.hat) && PARTS[`${hair}.hat`] ? `${hair}.hat` : hair);
  out.push(fit(`top_${cfg.top}`), fit(`bottom_${cfg.bottom}`), `shoes_${cfg.shoes}`);
  if (cfg.hat !== 'none') out.push(`hat_${cfg.hat}`);
  if (cfg.glasses !== 'none') out.push(`glasses_${cfg.glasses}`);
  if (cfg.accessory === 'earrings' && EARS_COVERED.has(hairOf(cfg))) out.push('acc_earrings.hair');
  else if (cfg.accessory !== 'none') out.push(fit(`acc_${cfg.accessory}`));
  return out.filter((k) => PARTS[k]);
}

/** Thick tops that must be drawn in further to fit under overalls. */
const THICK_TOPS: ReadonlySet<string> = new Set(['hoodie', 'jacket', 'sweater']);

const srgb = new THREE.Color();

/** One part as a mesh: shared geometry, its own small uniform arrays (colours of this look). */
function dress(part: Part, look: LookOf, finishOf: (material: string) => FinishId | undefined, pose: PoseUniforms, clock: FinishClock, display: boolean, fit: { at?: readonly [number, number, number]; tuck?: number; layer?: number } = {}): THREE.Mesh {
  const color = new Float32Array(MAX_MATERIALS * 4);
  const studio = new Float32Array(MAX_MATERIALS * 4);
  const extra = new Float32Array(MAX_MATERIALS * 3);
  let finish: FinishId | undefined;
  part.materials.forEach((m, i) => {
    const l = look(m.name);
    let [r, g, b] = m.color;
    if (l?.color) {
      srgb.set(l.color);
      const t = l.tint ?? 1;
      r += (srgb.r - r) * t;
      g += (srgb.g - g) * t;
      b += (srgb.b - b) * t;
    }
    const gain = l?.gain ?? 1;
    color.set([r * gain, g * gain, b * gain, l?.opacity ?? m.color[3]], i * 4);
    studio.set(m.studio, i * 4);
    const f = finishOf(m.name);
    if (f && f !== 'none') finish = f;
    extra.set([m.sss, l?.glow === false ? 0 : (l?.emit ?? m.emit), f && f !== 'none' ? 1 : -(l?.eye ?? 0)], i * 3);
  });
  const [qx, qy, qz, qs] = part.quant;
  const at = fit.at ?? [0, 0, 0];
  const u: PartUniforms = { uQuant: { value: new THREE.Vector4(qx + at[0], qy + at[1], qz + at[2], qs) }, uTuck: { value: fit.tuck ?? 0 }, uColor: { value: color }, uStudio: { value: studio }, uExtra: { value: extra } };
  const [x0, y0, z0, x1, y1, z1] = part.box;
  const half = Math.max(x1 - x0, y1 - y0, z1 - z0) / 2 || 1;
  const finBox = new THREE.Vector4((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, 1 / half);
  const make = (glass: boolean) => studioMaterial(u, pose, { display, glass, finish, finBox, clock });
  const hasGlass = part.index.length > part.opaque;
  // Group 0 is always opaque, group 1 see-through; most parts have only the first.
  const mesh = new THREE.Mesh(part.geometry, hasGlass ? [make(false), make(true)] : make(false));
  mesh.frustumCulled = false; // posed in the shader: the rest bounds do not follow
  mesh.matrixAutoUpdate = false;
  // See-through parts write no depth, so they are drawn from the skin outwards: make-up 1, lenses 2, vehicle glass 3.
  if (hasGlass) mesh.renderOrder = fit.layer ?? 1;
  return mesh;
}

/**
 * Frees the per-look materials of a built character or ride; geometry belongs to the part cache unless that dropped it.
 * three deletes a shader with its last material: draw the next model before disposing the previous one.
 */
export function disposeModel(root: THREE.Object3D): void {
  root.traverse((o) => {
    const { material: m, geometry: g } = o as THREE.Mesh;
    if (!m) return;
    if (g?.userData.dropped) g.dispose();
    for (const x of Array.isArray(m) ? m : [m]) x.dispose();
  });
}

const boundsOf = (parts: Part[]): THREE.Box3 => parts.reduce((b, p) => b.union(p.geometry.boundingBox!), new THREE.Box3());

// ---------------------------------------------------------------- characters

export interface AvatarRig {
  root: THREE.Object3D;
  pose: PoseUniforms;
}

export interface BuildOpts {
  /** Drives animated finishes (the live stage advances it; bakes keep the still frame). */
  clock?: FinishClock;
  /** Screen colours (live stages) instead of linear light (sprite bakes). */
  display?: boolean;
}

export async function buildAvatar(cfg: AvatarConfig, o: BuildOpts = {}): Promise<AvatarRig> {
  const files = partsOf(cfg);
  const parts = await Promise.all(files.map(loadPart));
  const pose = restPose();
  JOINTS.forEach((n, j) => {
    const at = RIG.pivots[n];
    if (at) pose.uPivot.value.set(at, j * 3);
    if (j > 1 && j < 6) pose.uBendAt.value.set(n.startsWith('leg') ? RIG.knee : RIG.elbow, j * 3);
  });
  const look = avatarLook(cfg);
  const finishes = avatarFinishes(cfg);
  const clock = o.clock ?? stillClock();
  const root = new THREE.Group();
  let top = 0;
  parts.forEach((p, i) => {
    const fit = { at: files[i] === 'hat_party' ? M.crest[hairOf(cfg)] : undefined, tuck: cfg.bottom === 'overalls' && files[i]!.startsWith('top_') ? (THICK_TOPS.has(cfg.top) ? 0.15 : 0.1) : 0, layer: files[i]!.startsWith('glasses_') ? 2 : 1 };
    top = Math.max(top, p.box[4] + (fit.at?.[1] ?? 0));
    root.add(dress(p, look, (n) => finishes[n], pose, clock, !!o.display, fit));
  });
  root.userData.bounds = boundsOf(parts);
  root.userData.top = top;
  root.userData.head = boundsOf(parts.filter((_, i) => /^(hair|hat)_|^acc_(headphones|halo|antennae|horns|earrings)/.test(files[i]!)));
  pose.uSkull.value.set(RIG.skull);
  pose.uEye.value.set(RIG.eye);
  const rig = { root, pose };
  setJoints(rig, {});
  return rig;
}

/** Heads look up a touch: the map camera sits 32° above, and a level head would show mostly hair. */
const CHIN_UP = -0.16;

interface JointAngles extends Partial<Record<Limb, readonly [number, number]>> {
  knee?: readonly [number, number];
  elbow?: readonly [number, number];
  head?: readonly [number, number];
}

const mat = new THREE.Matrix4();
const euler = new THREE.Euler();

/** Writes a pose into the rig's uniforms (radians; signs as in RiderPose). Allocation-free: runs every editor frame. */
function setJoints(rig: AvatarRig, a: JointAngles): void {
  const P = rig.pose.uPivot.value;
  const J = rig.pose.uJoint.value;
  const B = rig.pose.uBend.value;
  for (let j = 1; j < JOINTS.length; j++) {
    const name = JOINTS[j]!;
    if (name === 'headP') euler.set(a.head?.[0] ?? CHIN_UP, a.head?.[1] ?? 0, 0, 'YXZ');
    else if (name === 'skirt') euler.set(((a.legL?.[0] ?? 0) + (a.legR?.[0] ?? 0)) / 2, 0, 0, 'XYZ');
    else {
      const r = a[name as Limb];
      euler.set(r?.[0] ?? 0, 0, r?.[1] ?? 0, 'XYZ');
    }
    mat.makeRotationFromEuler(euler);
    mat.setPosition(P[j * 3]!, P[j * 3 + 1]!, P[j * 3 + 2]!);
    mat.toArray(J, j * 16);
  }
  B[2] = a.knee?.[0] ?? 0;
  B[3] = a.knee?.[1] ?? 0;
  B[4] = a.elbow?.[0] ?? 0;
  B[5] = a.elbow?.[1] ?? 0;
}

const place = (rig: AvatarRig, y: number, tilt: number): void => {
  rig.root.position.set(0, y, 0);
  rig.root.rotation.set(0, 0, tilt);
};

/** Walk-cycle pose: phase 0 = idle, ±1 = stride. */
export function pose(rig: AvatarRig, phase: number): void {
  const leg = 0.38 * phase;
  const arm = 0.36 * phase;
  // a slightly wide step, so one leg never hides the other completely
  const wide = 0.07 * Math.abs(phase);
  const l = Math.max(0, phase);
  const r = Math.max(0, -phase);
  setJoints(rig, {
    legL: [leg, -wide],
    legR: [-leg, wide],
    armL: [-arm, 0],
    armR: [arm, 0],
    knee: [0.06 + 0.2 * l, 0.06 + 0.2 * r],
    elbow: [-0.22 - 0.7 * l, -0.22 - 0.7 * r],
  });
  place(rig, -0.022 * Math.abs(phase), 0); // a wide stance is lower: the front heel stays on the ground
}

interface Action extends JointAngles {
  lift: number;
  tilt: number;
}

/** Freeze-frame poses (0..7) for crew clusters. */
const ACTIONS: readonly Action[] = [
  // victory cheer: both arms up in a V
  { armL: [-2.78, -0.38], armR: [-2.78, 0.38], legL: [-0.12, -0.22], legR: [0.12, 0.22], lift: 0.03, tilt: 0 },
  // high five jump
  { armL: [0.52, -0.32], armR: [-2.68, 0.28], legL: [0.48, -0.12], legR: [-0.62, 0.14], lift: 0.05, tilt: -0.06, knee: [0.5, 0.35] },
  // big wave, hand on hip
  { armL: [-2.62, -0.48], armR: [-0.28, 0.52], legL: [0.08, -0.18], legR: [-0.08, 0.18], lift: 0, tilt: 0.05, elbow: [-0.3, -1.1] },
  // star jump
  { armL: [-2.38, -0.76], armR: [-2.38, 0.76], legL: [-0.18, -0.5], legR: [-0.18, 0.5], lift: 0.07, tilt: 0 },
  // power stance
  { armL: [0.12, -0.66], armR: [0.12, 0.66], legL: [0, -0.28], legR: [0, 0.28], lift: 0, tilt: 0, elbow: [-0.7, -0.7] },
  // dance
  { armL: [-2.15, -0.52], armR: [-0.85, 0.68], legL: [-0.55, -0.22], legR: [0.38, 0.22], lift: 0.02, tilt: -0.07, knee: [0.6, 0.2], elbow: [-0.5, -0.9] },
  // selfie: one arm forward, one up
  { armL: [-2.42, -0.36], armR: [-1.22, -0.14], legL: [0.18, -0.2], legR: [-0.22, 0.16], lift: 0, tilt: 0.06, elbow: [-0.35, -0.35] },
  // kick with pumped arms
  { armL: [-2.48, -0.46], armR: [-2.48, 0.46], legL: [0.22, -0.14], legR: [-1.08, 0.2], lift: 0.04, tilt: -0.05, knee: [0.15, 0.25] },
];

export function actionPose(rig: AvatarRig, action: number): void {
  const a = ACTIONS[((action % ACTIONS.length) + ACTIONS.length) % ACTIONS.length]!;
  setJoints(rig, { knee: [0.1, 0.1], elbow: [-0.25, -0.25], ...a });
  place(rig, a.lift, a.tilt);
}

// ---------------------------------------------------------------- rides

const known = (car: CarConfig): CarConfig => (M.rides[car.model] && PARTS[`car_${car.model}`] ? car : { ...car, model: DEFAULT_CAR.model });

/** The manifest entry for a ride; unknown ids (a newer peer) ride the default. */
export function rideOf(cfg: CarConfig): Ride {
  const r = M.rides[cfg.model] ?? M.rides[DEFAULT_CAR.model];
  if (!r) throw new Error(`no manifest ride for ${cfg.model}`);
  return r;
}

async function buildVehicle(cfg: CarConfig, scale: number, o: BuildOpts): Promise<THREE.Object3D> {
  const part = await loadPart(`car_${cfg.model}`);
  const car = new THREE.Group();
  car.add(dress(part, carLook(cfg), (n) => carFinish(cfg, n), restPose(), o.clock ?? stillClock(), !!o.display, { layer: 3 }));
  car.scale.setScalar(scale);
  const b = boundsOf([part]);
  car.userData.bounds = new THREE.Box3(b.min.multiplyScalar(scale), b.max.multiplyScalar(scale));
  return car;
}

/** The vehicle alone, same scale as in `buildRide` (the parked car marker, D67). */
export async function buildParked(car: CarConfig, o: BuildOpts = {}): Promise<THREE.Object3D> {
  const k = known(car);
  return buildVehicle(k, rideOf(k).scale, o);
}

/** Squeezes hats and big hair into the room the vehicle leaves round the head (measured by the asset build). */
function fitHead(rig: AvatarRig, room: Ride['room']): void {
  if (!room) return;
  const b = rig.root.userData.head as THREE.Box3;
  if (b.isEmpty()) return;
  const [x, y, z] = [0, 1, 2].map((i) => RIG.pivots.headP![i]! + RIG.skull[i]!) as [number, number, number];
  const reach = [Math.max(b.max.x - x, x - b.min.x), b.max.z - z, z - b.min.z, b.max.y - y];
  reach.forEach((r, i) => {
    const bare = BARE_HEAD[i]!;
    rig.pose.uFit.value[i] = r > room[i]! ? Math.max(0.12, (room[i]! - bare) / (r - bare)) : 1;
  });
}

/** The avatar on their vehicle: hip on the seat, hands and feet on the controls (poses come from the asset build). */
export async function buildRide(avatar: AvatarConfig, car: CarConfig, o: BuildOpts = {}): Promise<THREE.Object3D> {
  const k = known(car);
  const ride = rideOf(k);
  const [vehicle, rig] = await Promise.all([buildVehicle(k, ride.scale, o), buildAvatar(avatar, o)]);
  setJoints(rig, ride.pose);
  fitHead(rig, ride.room);
  const [x, y, z] = ride.seat;
  const seat = new THREE.Group();
  // Blender Z-up (x, y, z) -> three Y-up (x, z, -y)
  seat.position.set(x * ride.scale, z * ride.scale, -y * ride.scale);
  seat.rotation.set(ride.pose.lean, ride.pose.yaw, 0, 'YXZ');
  seat.scale.setScalar(ride.rider);
  rig.root.position.set(0, -RIG.hip, 0);
  seat.add(rig.root);
  const group = new THREE.Group();
  group.add(vehicle, seat);
  group.userData.bounds = vehicle.userData.bounds;
  return group;
}
