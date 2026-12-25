import { AppState, PixelRatio, Platform } from 'react-native';
import { GLView, type ExpoWebGLRenderingContext } from 'expo-gl';
import { Directory, File, Paths } from 'expo-file-system';
import * as THREE from 'three';
import { avatarKey, normalizeCar, rideKey, SPRITE_HEADINGS, type AvatarConfig, type CarConfig } from '@crewmap/shared/avatar';
import { BakeBreaker, sheetFits, withLimit } from './bakeGuard';
import { actionPose, buildAvatar, buildParked, buildRide, clearParts, disposeModel, pose, type AvatarRig } from './kit';
import {
  AVATAR_HALF,
  AVATAR_VIEW,
  CAM_POS,
  cellFor,
  cellPos,
  fitTop,
  POSE_HALF,
  POSE_VIEW,
  RIDE_COLS,
  RIDE_HALF,
  RIDE_VIEW,
  SHEET_COLS,
} from './spriteFrame';
import { EXPOSURE, TONE_GLSL } from './shader';

export { AVATAR_HALF, POSE_HALF, RIDE_HALF };

/**
 * On-device sprite baking (spike b decision): compose the avatar (or the avatar riding their vehicle) from the GLB
 * kit, render 16 headings (× 3 walk frames for avatars) into one sheet in an offscreen GL context, snapshot to PNG,
 * cache per config. The map then shows plain images; the live 3D model is only used in the editor. Composed configs
 * are too many to pre-bake on the PC (parts × colours × rides), so baking stays on device, kept cheap: one draw call
 * per part, one shared shader, one GL context for all friends, and slices of a few milliseconds so the map never waits.
 *
 * Quality pipeline per cell: HDR (half-float when available) render at SUPERSAMPLE×, smooth studio lighting
 * (key / fill / rim + hemispheric ambient), baked soft contact shadow;
 * then a composite pass filters down to `cell` (overlapping 3×3 bilinear taps, so edges have many coverage levels),
 * applies the studio display curve + sRGB encoding, un-premultiplies and lays a soft dark edge around the silhouette.
 * Cells are as large as the sprite on this screen (spriteFrame.ts cellFor): no upscaling on the map.
 *
 * Walk, idle and pose sheets use 8 columns × 2 rows per band, ride sheets 4 × 4, so no output PNG exceeds MAX_DECODE_DIM (2048 px) on either side
 * (RN Fresco DownsampleMode.AUTO halves bitmaps > 2048 px).
 */
export const AVATAR_FRAMES = 3; // idle, stride A, stride B
export const POSE_SHEET_FRAMES = 8; // 8 expressive 3D group freeze-frame poses
const SUPERSAMPLE = 2.25;
const density = PixelRatio.get();
const AVATAR_CELL = cellFor('avatar', density);
const POSE_CELL = cellFor('pose', density);
const RIDE_CELL = cellFor('ride', density);
const PARKED_CELL = cellFor('parked', density);
// expo-gl has no renderbufferStorageMultisample; antialiasing comes from the SUPERSAMPLE downsample.
const MSAA = 0;

const dir = new Directory(Paths.document, 'sprites');

function hash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function clampAction(action: number): number {
  return Math.min(POSE_SHEET_FRAMES - 1, Math.max(0, Math.floor(action)));
}

export const SPRITE_VERSION = 'v18';

export function avatarSheetFile(cfg: AvatarConfig): File {
  return new File(dir, `a-${SPRITE_VERSION}-${hash(avatarKey(cfg))}.png`);
}

export function idleSheetFile(cfg: AvatarConfig): File {
  return new File(dir, `i-${SPRITE_VERSION}-${hash(avatarKey(cfg))}.png`);
}

export function portraitFile(cfg: AvatarConfig): File {
  return new File(dir, `p-${SPRITE_VERSION}-${hash(avatarKey(cfg))}.png`);
}

export function poseSheetFile(cfg: AvatarConfig, action = 0): File {
  return new File(dir, `g-${SPRITE_VERSION}-${hash(avatarKey(cfg))}-${clampAction(action)}.png`);
}

export function rideSheetFile(avatar: AvatarConfig, car: CarConfig): File {
  return new File(dir, `r-${SPRITE_VERSION}-${hash(rideKey(avatar, car))}.png`);
}

/** Sheets from older sprite versions are never shown again; delete them once per launch. */
function pruneOldSheets(): void {
  try {
    if (!dir.exists) return;
    for (const f of dir.list()) if (f instanceof File && !f.name.includes(`-${SPRITE_VERSION}-`)) f.delete();
  } catch (e) {
    if (__DEV__) console.warn('sprite prune failed', e);
  }
}

/** Delete baked PNGs that no longer belong to any active profile (e.g. after editing avatars/cars or leaving a crew). */
export function pruneUnusedSprites(active: { avatar: AvatarConfig; car: CarConfig }[]): void {
  try {
    if (!dir.exists || active.length === 0) return;
    const keep = new Set<string>();
    for (const p of active) {
      keep.add(avatarSheetFile(p.avatar).name);
      keep.add(idleSheetFile(p.avatar).name);
      keep.add(portraitFile(p.avatar).name);
      for (let a = 0; a < POSE_SHEET_FRAMES; a++) keep.add(poseSheetFile(p.avatar, a).name);
      keep.add(rideSheetFile(p.avatar, p.car).name);
      keep.add(parkedSheetFile(p.car).name);
    }
    for (const f of dir.list()) {
      if (f instanceof File && !keep.has(f.name)) f.delete();
    }
  } catch {
    // non-fatal cache cleanup
  }
}

/** Remove the entire on-device sprite cache (used on account deletion). */
export function wipeSprites(): void {
  try {
    if (dir.exists) dir.delete();
  } catch {
    // ignore
  }
}

let queue: Promise<unknown> = Promise.resolve();
let pruned = false;

/** iOS kills apps that execute OpenGL/Metal commands in the background (gpus_ReturnNotPermittedKillClient). */
function waitForActiveIos(): Promise<void> {
  if (Platform.OS !== 'ios' || AppState.currentState === 'active') return Promise.resolve();
  return new Promise((resolve) => {
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') {
        sub.remove();
        resolve();
      }
    });
  });
}

/** Serialise bakes: one GL context at a time. */
function enqueue<T>(job: () => Promise<T>): Promise<T> {
  if (!pruned) {
    pruned = true;
    pruneOldSheets();
  }
  const run = async (): Promise<T> => {
    await waitForActiveIos();
    return job();
  };
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}

/** Radial falloff texture for the contact shadow (alpha only, soft edge). */
function shadowTexture(): THREE.DataTexture {
  const n = 64;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dx = (x + 0.5) / n - 0.5;
      const dy = (y + 0.5) / n - 0.5;
      const d = Math.min(1, Math.sqrt(dx * dx + dy * dy) * 2);
      const a = Math.pow(1 - d, 1.6) * (1 - d * 0.25);
      const i = (y * n + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = 0;
      data[i + 3] = Math.round(a * 255);
    }
  }
  const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/** Soft elliptical shadow on the ground plane, parented to the model so it turns with it. */
function contactShadow(model: THREE.Object3D, map: THREE.Texture, opacity: number): THREE.Mesh {
  const box = model.userData.bounds as THREE.Box3;
  const size = box.getSize(new THREE.Vector3());
  const centre = box.getCenter(new THREE.Vector3());
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map, transparent: true, opacity, depthWrite: false, toneMapped: false }));
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(centre.x, 0.002, centre.z);
  mesh.scale.set(size.x * 1.25, size.z * 1.35, 1);
  mesh.renderOrder = -1;
  return mesh;
}

const COMPOSITE_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const COMPOSITE_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D src;
uniform vec2 texel;      // one source texel
uniform float tap;       // tap spacing in source texels
uniform float exposure;
uniform float outlineWidth; // in source texels
uniform vec4 outlineColor;  // straight alpha
varying vec2 vUv;

${TONE_GLSL}
void main() {
  // 3×3 bilinear taps with a tent weight reach a little past the pixel, like a good resampler (premultiplied colour).
  vec4 c = vec4(0.0);
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 o = vec2(float(i), float(j));
    c += texture2D(src, vUv + o * texel * tap) * (2.0 - abs(o.x)) * (2.0 - abs(o.y));
  }
  c /= 16.0;
  float a = c.a;
  vec3 col = a > 0.0 ? studioSRGB(studioTone(c.rgb / a * exposure)) : vec3(0.0);
  float ring = 0.0;
  for (int i = 0; i < 12; i++) {
    float t = float(i) * 0.5235988;
    ring += smoothstep(0.35, 0.95, texture2D(src, vUv + vec2(cos(t), sin(t)) * texel * outlineWidth).a);
  }
  float oa = clamp(ring / 5.0, 0.0, 1.0) * (1.0 - smoothstep(0.35, 0.95, a)) * outlineColor.a;
  float outA = a + oa * (1.0 - a);
  vec3 outC = outA > 0.0 ? (col * a + outlineColor.rgb * oa * (1.0 - a)) / outA : vec3(0.0);
  gl_FragColor = vec4(outC, outA);
}`;

interface BakeOpts {
  cols: number;
  rows: number;
  /** Output pixel size per cell. */
  cell: number;
  /** Half-height of the orthographic view (world units). */
  half: number;
  target: number;
  shadow: number;
  /** Heading index (of SPRITE_HEADINGS) per column; default 8×2 band layout. */
  headings?: readonly number[];
}

interface SnapTarget {
  file: File;
  rect: { x: number; y: number; width: number; height: number };
}

/** Session breaker: after repeated GL/bake failures, stop creating GL contexts (callers show a flat badge). */
const breaker = new BakeBreaker();

async function bake(
  opts: BakeOpts,
  drawBand: (band: number) => void,
  build: () => Promise<THREE.Object3D>,
  out: File | null,
  extras?: SnapTarget[],
  returnFile?: File,
): Promise<string> {
  if (breaker.open) throw new Error('sprite baking disabled after repeated failures');
  try {
    const uri = await bakeOnce(opts, drawBand, build, out, extras, returnFile);
    breaker.ok();
    return uri;
  } catch (e) {
    breaker.fail();
    throw e;
  }
}

/**
 * One GL context for all bakes: opening one, compiling the shaders and uploading parts costs far more than drawing a
 * friend's cells, so the studio stays open between bakes and closes after a quiet spell (its memory goes with it).
 */
class Studio {
  readonly scene = new THREE.Scene();
  readonly quadScene = new THREE.Scene();
  readonly quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  readonly shadowMap = shadowTexture();
  readonly quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  readonly hdr: boolean;
  readonly limits: [number, number];
  /** Frees the last baked model. Held until the next one is drawn, so the compiled shaders stay in use between bakes. */
  private freeLast: (() => void) | null = null;
  private cellRT: THREE.WebGLRenderTarget | null = null;
  private sheet: THREE.WebGLRenderTarget | null = null;

  constructor(
    readonly gl: ExpoWebGLRenderingContext,
    readonly renderer: THREE.WebGLRenderer,
  ) {
    renderer.setClearColor(0x000000, 0);
    // Render targets bypass three's output tone mapping / colour space; the composite pass does both explicitly.
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.autoClear = false;
    renderer.info.autoReset = false;
    this.hdr = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
    this.limits = [Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)), Number(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE))];
    // --- composite pass (downsample + tone map + outline) into the sheet
    this.quad = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        vertexShader: COMPOSITE_VERT,
        fragmentShader: COMPOSITE_FRAG,
        uniforms: {
          src: { value: null },
          texel: { value: new THREE.Vector2() },
          tap: { value: SUPERSAMPLE * 0.34 },
          exposure: { value: EXPOSURE },
          outlineWidth: { value: 1.3 * SUPERSAMPLE },
          outlineColor: { value: new THREE.Vector4(0.07, 0.08, 0.14, 0.42) },
        },
        depthTest: false,
        depthWrite: false,
        transparent: false,
        blending: THREE.NoBlending,
        toneMapped: false,
      }),
    );
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
  }

  /** Render targets for a sheet size, reused while the size stays the same. */
  targets(big: number, w: number, h: number): { cellRT: THREE.WebGLRenderTarget; sheet: THREE.WebGLRenderTarget } {
    if (this.cellRT?.width !== big) {
      this.cellRT?.dispose();
      this.cellRT = new THREE.WebGLRenderTarget(big, big, {
        type: this.hdr ? THREE.HalfFloatType : THREE.UnsignedByteType,
        samples: MSAA,
        depthBuffer: true,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
      });
    }
    if (this.sheet?.width !== w || this.sheet.height !== h) {
      this.sheet?.dispose();
      this.sheet = new THREE.WebGLRenderTarget(w, h, { format: THREE.RGBAFormat, type: THREE.UnsignedByteType, depthBuffer: false });
    }
    const u = this.quad.material.uniforms;
    u.src!.value = this.cellRT.texture;
    (u.texel!.value as THREE.Vector2).set(1 / big, 1 / big);
    return { cellRT: this.cellRT, sheet: this.sheet };
  }

  /** The last sheet, for the encode probe. */
  get last(): THREE.WebGLRenderTarget | null {
    return this.sheet;
  }

  keep(free: (() => void) | null): void {
    this.freeLast?.();
    this.freeLast = free;
  }

  dispose(): void {
    this.keep(null);
    for (const d of [this.cellRT, this.sheet, this.shadowMap, this.quad.geometry, this.quad.material, this.renderer]) {
      try {
        d?.dispose();
      } catch {
        // Context already gone.
      }
    }
  }
}

let studio: Studio | null = null;
let closing: ReturnType<typeof setTimeout> | null = null;
const STUDIO_IDLE_MS = 15_000;

async function openStudio(): Promise<Studio> {
  if (closing) clearTimeout(closing);
  closing = null;
  if (studio) return studio;
  const gl = (await withLimit(GLView.createContextAsync(), 'GL context', (late) => void GLView.destroyContextAsync(late).catch(() => undefined))) as ExpoWebGLRenderingContext;
  try {
    const renderer = new THREE.WebGLRenderer({
      context: gl as unknown as WebGLRenderingContext,
      canvas: { width: 1, height: 1, style: {}, addEventListener: () => undefined, removeEventListener: () => undefined, clientHeight: 1 } as unknown as HTMLCanvasElement,
      alpha: true,
      antialias: false,
      premultipliedAlpha: true,
    });
    studio = new Studio(gl, renderer);
  } catch (e) {
    await withLimit(GLView.destroyContextAsync(gl), 'GL context close').catch(() => undefined);
    throw e;
  }
  return studio;
}

/** Close the bake context: after a failure, when idle (queued behind running bakes) and for tests. */
async function closeStudio(): Promise<void> {
  const s = studio;
  studio = null;
  if (!s) return;
  s.dispose();
  try {
    await waitForActiveIos();
    await withLimit(GLView.destroyContextAsync(s.gl), 'GL context close');
  } catch {
    // Context already gone.
  }
}

function closeStudioLater(): void {
  if (closing) clearTimeout(closing);
  closing = setTimeout(() => {
    closing = null;
    queue = queue.then(closeStudio, closeStudio).catch(() => undefined);
  }, STUDIO_IDLE_MS);
}

/** Drop the bake context and the parsed kit now (dev benchmark: measure a cold start). */
export async function coldStart(): Promise<void> {
  await queue;
  await closeStudio();
  clearParts();
}

/** Encode the last sheet again in a given format (dev benchmark). */
export async function encodeProbe(format: 'png' | 'webp'): Promise<{ ms: number; kb: number }> {
  await queue;
  const sheet = studio?.last;
  if (!studio || !sheet) return { ms: -1, kb: 0 };
  const framebuffer = (studio.renderer.properties.get(sheet) as { __webglFramebuffer: WebGLFramebuffer }).__webglFramebuffer;
  const t0 = Date.now();
  const snap = await GLView.takeSnapshotAsync(studio.gl, { framebuffer, rect: { x: 0, y: 0, width: sheet.width, height: sheet.height }, format, compress: format === 'png' ? 1 : 0.92, flip: false });
  const ms = Date.now() - t0;
  const f = new File(String(snap.uri));
  const kb = Math.round((f.size ?? 0) / 1024);
  f.delete();
  return { ms, kb };
}

/** JS time one slice of cells may take before the thread is handed back (a 90 Hz frame is 11 ms). */
const SLICE_MS = 4;
const nextTurn = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** Timings of the last bake (dev benchmark and the dev log). */
export interface BakeStats {
  openMs: number;
  buildMs: number;
  /** JS time spent issuing cells, the longest single slice, and wall time including the yields. */
  drawMs: number;
  sliceMs: number;
  wallMs: number;
  /** Waiting for the GPU, then snapshot + PNG encode. */
  gpuMs: number;
  encodeMs: number;
  cells: number;
  draws: number;
  tris: number;
}
export let lastBake: BakeStats | null = null;

async function bakeOnce(
  opts: BakeOpts,
  drawBand: (band: number) => void,
  build: () => Promise<THREE.Object3D>,
  out: File | null,
  extras?: SnapTarget[],
  returnFile?: File,
): Promise<string> {
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  const { cols, rows, cell } = opts;
  const w = cols * cell;
  const h = rows * cell;
  const big = Math.round(cell * SUPERSAMPLE);
  const t0 = Date.now();
  const s = await openStudio();
  const { gl, renderer, scene } = s;
  let model: THREE.Object3D | null = null;
  let shadow: THREE.Mesh | null = null;
  try {
    if (!sheetFits(cols, rows, cell, SUPERSAMPLE, ...s.limits)) throw new Error(`sprite sheet ${w}x${h} exceeds GPU limits ${s.limits.join('/')}`);
    const t1 = Date.now();
    model = await withLimit(build(), 'model', disposeModel);
    await waitForActiveIos();
    const turn = new THREE.Group();
    shadow = contactShadow(model, s.shadowMap, opts.shadow);
    turn.add(model, shadow);
    scene.add(turn);
    const { cellRT, sheet } = s.targets(big, w, h);
    // Map-like 3/4 camera: pitched ~30°, orthographic so every heading is the same size.
    const half = opts.half;
    const cam = new THREE.OrthographicCamera(-half, half, half, -half, 0.1, 20);
    cam.position.set(...CAM_POS);
    cam.lookAt(0, opts.target, 0);
    const t2 = Date.now();
    const perBand = SPRITE_HEADINGS / cols;
    renderer.info.reset();
    renderer.setRenderTarget(sheet);
    renderer.setScissorTest(false);
    renderer.clear();
    let drawMs = 0;
    let sliceMs = 0;
    let slice = Date.now();
    let band = -1;
    for (let i = 0; i < rows * cols; i++) {
      const row = Math.floor(i / cols);
      const c = i % cols;
      const b = Math.floor(row / perBand);
      if (b !== band) drawBand((band = b));
      const heading = opts.headings?.[c] ?? (row % perBand) * cols + c;
      turn.rotation.y = (-heading / SPRITE_HEADINGS) * Math.PI * 2 + Math.PI; // heading 0 = moving north = seen from behind
      renderer.setRenderTarget(cellRT);
      renderer.setScissorTest(false);
      renderer.clear();
      renderer.render(scene, cam);
      // With a render target bound, three.js uses the target's own viewport/scissor.
      const x = c * cell;
      const y = h - (row + 1) * cell;
      sheet.viewport.set(x, y, cell, cell);
      sheet.scissor.set(x, y, cell, cell);
      sheet.scissorTest = true;
      renderer.setRenderTarget(sheet);
      renderer.render(s.quadScene, s.quadCam);
      const spent = Date.now() - slice;
      if (spent >= SLICE_MS || i === rows * cols - 1) {
        gl.flush();
        drawMs += spent;
        sliceMs = Math.max(sliceMs, spent);
        await nextTurn();
        await waitForActiveIos();
        slice = Date.now();
      }
    }
    sheet.scissorTest = false;
    const draws = renderer.info.render.calls;
    const tris = renderer.info.render.triangles;
    const t3 = Date.now();
    // expo-gl queues GL calls; getError() is a synchronous round-trip that forces every queued draw to execute
    // before we snapshot (gl.flush() alone is not enough). The slices above left it little to wait for.
    gl.getError();
    const t4 = Date.now();
    const framebuffer = (renderer.properties.get(sheet) as { __webglFramebuffer: WebGLFramebuffer }).__webglFramebuffer;
    const snapTo = async (rect: { x: number; y: number; width: number; height: number }, dest: File) => {
      await waitForActiveIos();
      const snap = await withLimit(GLView.takeSnapshotAsync(gl, { framebuffer, rect, format: 'png', compress: 1, flip: false }), 'snapshot');
      const src = new File(typeof snap.uri === 'string' ? snap.uri : String(snap.uri));
      if (dest.exists) dest.delete();
      await src.move(dest);
    };
    if (out) await snapTo({ x: 0, y: 0, width: w, height: h }, out);
    for (const x of extras ?? []) await snapTo(x.rect, x.file);
    const result = out ?? returnFile ?? extras?.[0]?.file;
    if (!result) throw new Error('sprite bake produced no output file');
    lastBake = { openMs: t1 - t0, buildMs: t2 - t1, drawMs, sliceMs, wallMs: t3 - t2, gpuMs: t4 - t3, encodeMs: Date.now() - t4, cells: rows * cols, draws, tris };
    if (__DEV__) console.log(`sprite bake ${result.name}: ${JSON.stringify(lastBake)}`);
    closeStudioLater();
    return result.uri;
  } catch (e) {
    await closeStudio(); // a broken context must not poison the next friend
    throw e;
  } finally {
    scene.clear();
    const free = (): void => {
      if (model) disposeModel(model);
      shadow?.geometry.dispose();
      (shadow?.material as THREE.Material | undefined)?.dispose();
    };
    if (studio === s) s.keep(free);
    else free();
  }
}

/** Walk sheet: idle, stride A, stride B (only friends on foot need it). */
export async function avatarSheet(cfg: AvatarConfig): Promise<string> {
  const out = avatarSheetFile(cfg);
  if (out.exists) return out.uri;
  return enqueue(async () => {
    if (out.exists) return out.uri;
    let rig: AvatarRig | null = null;
    return bake(
      { cols: SHEET_COLS, rows: AVATAR_FRAMES * 2, cell: AVATAR_CELL, ...AVATAR_VIEW },
      (band) => rig && pose(rig, band === 0 ? 0 : band === 1 ? 1 : -1),
      async () => (rig = await onFoot(cfg)).root,
      out,
    );
  });
}

/** Idle 16-heading sheet for a standing friend: the first sprite a friend gets, so it bakes alone (16 cells). */
export async function idleSheet(cfg: AvatarConfig): Promise<string> {
  const out = idleSheetFile(cfg);
  if (out.exists) return out.uri;
  return enqueue(async () => {
    if (out.exists) return out.uri;
    const at = cellPos(PORTRAIT_HEADING, 0);
    return bake(
      { cols: SHEET_COLS, rows: 2, cell: AVATAR_CELL, ...AVATAR_VIEW },
      () => undefined,
      () => standing(cfg),
      out,
      // List portrait is the front-facing cell: one more snapshot, no second bake.
      [{ file: portraitFile(cfg), rect: { x: at.col * AVATAR_CELL, y: (1 - at.row) * AVATAR_CELL, width: AVATAR_CELL, height: AVATAR_CELL } }],
    );
  });
}

/** The avatar on its own feet, made to fit the cell. */
async function onFoot(cfg: AvatarConfig): Promise<AvatarRig> {
  const rig = await buildAvatar(cfg);
  rig.root.scale.setScalar(fitTop(rig.root.userData.top as number));
  return rig;
}

async function standing(cfg: AvatarConfig): Promise<THREE.Object3D> {
  const rig = await onFoot(cfg);
  pose(rig, 0);
  return rig.root;
}

/** One freeze-frame pose (16 headings), baked when a crew scene first needs it. */
export async function poseSheet(cfg: AvatarConfig, action = 0): Promise<string> {
  const act = clampAction(action);
  const out = poseSheetFile(cfg, act);
  if (out.exists) return out.uri;
  return enqueue(async () => {
    if (out.exists) return out.uri;
    return bake(
      { cols: SHEET_COLS, rows: 2, cell: POSE_CELL, ...POSE_VIEW },
      () => undefined,
      async () => {
        const rig = await onFoot(cfg);
        actionPose(rig, act);
        return rig.root;
      },
      out,
    );
  });
}

/** Heading 180° (facing the camera), idle. */
export const PORTRAIT_HEADING = SPRITE_HEADINGS / 2;

/**
 * One front-facing cell for lists and sheets: ~150 KB decoded instead of a sheet. Normally written by the idle bake;
 * lists that come first bake just this cell.
 */
export async function avatarPortrait(cfg: AvatarConfig): Promise<string> {
  const out = portraitFile(cfg);
  if (out.exists) return out.uri;
  return enqueue(async () =>
    out.exists ? out.uri : bake({ cols: 1, rows: 1, cell: AVATAR_CELL, headings: [PORTRAIT_HEADING], ...AVATAR_VIEW }, () => undefined, () => standing(cfg), out),
  );
}

export function parkedSheetFile(car: CarConfig): File {
  return new File(dir, `k-${SPRITE_VERSION}-${hash(JSON.stringify(normalizeCar(car)))}.png`);
}

/** The empty vehicle, 16 headings (8×2), framed like the ride sheet (the parked car marker, D67). */
export async function parkedSheet(car: CarConfig): Promise<string> {
  const out = parkedSheetFile(car);
  if (out.exists) return out.uri;
  return enqueue(async () =>
    out.exists ? out.uri : bake({ cols: SHEET_COLS, rows: 2, cell: PARKED_CELL, ...RIDE_VIEW }, () => undefined, () => buildParked(car), out),
  );
}

/** The avatar riding their vehicle, 16 headings (4×4, shown while driving). */
export async function rideSheet(avatar: AvatarConfig, car: CarConfig): Promise<string> {
  const out = rideSheetFile(avatar, car);
  if (out.exists) return out.uri;
  return enqueue(async () =>
    out.exists ? out.uri : bake({ cols: RIDE_COLS, rows: SPRITE_HEADINGS / RIDE_COLS, cell: RIDE_CELL, ...RIDE_VIEW }, () => undefined, () => buildRide(avatar, car), out),
  );
}
