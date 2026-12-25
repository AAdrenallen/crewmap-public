// Runs in headless Chrome: draws contact sheets with the app's own avatar3d code (kit, looks, finishes, baker).
import * as THREE from 'three';
import { AVATAR_PARTS, DEFAULT_AVATAR, DEFAULT_CAR, type AvatarConfig, type CarConfig } from '@crewmap/shared/avatar';
import * as baker from '@avatar3d/baker';
import * as frame from '@avatar3d/spriteFrame';
import * as kit from '@avatar3d/kit';
import { store } from './stubs/fs';

interface Item {
  kind: 'idle' | 'walk' | 'ride' | 'parked' | 'pose' | 'stage' | 'stageRide';
  avatar?: Partial<AvatarConfig>;
  car?: Partial<CarConfig>;
  heading?: number;
  band?: number;
  /** dp size on the map (default: 72, the user's own marker). */
  size?: number;
  /** Stage: tab the editor camera closes in on, turn (rad), stride. */
  focus?: string;
  yaw?: number;
  phase?: number;
  action?: number;
  pitch?: number;
  dist?: number;
  /** Height the camera looks at. */
  y?: number;
  label?: string;
}
interface Spec {
  name: string;
  cols: number;
  tile: [number, number];
  bg?: 'map' | 'stage' | 'white';
  /** Log the median colour of each item's material `probe` against its swatch instead of writing an image. */
  probe?: { key: keyof AvatarConfig };
  /** Log triangles and draw calls per item instead of writing an image. */
  count?: boolean;
  /** Log sprites whose drawing touches the border of a cell (cropped), all headings, instead of writing an image. */
  edges?: boolean;
  /** Nearest-neighbour enlargement of the finished tiles, to inspect device pixels. */
  zoom?: number;
  items: Item[];
}

/** The new kit takes build options; older trees (--root) took a clock there, where undefined is fine. */
const { actionPose, pose } = kit;
const live = 'disposeModel' in kit ? ({ display: true } as never) : (undefined as never);

const D = Number(new URLSearchParams(location.search).get('density') ?? 3);

const img = async (uri: string) => {
  const i = new Image();
  i.src = store.get(uri) ?? '';
  await i.decode();
  return i;
};

/** Same maths as Sprites.tsx Cell: the sheet scaled to `size` dp per cell at density D, bilinear like Android. */
async function drawCell(ctx: CanvasRenderingContext2D, uri: string, heading: number, band: number, sizeDp: number, cx: number, cy: number) {
  const sheet = await img(uri);
  // older trees (--root) have no RIDE_COLS: every sheet is 8 columns there
  const cols = uri.startsWith('r-') ? ((frame as { RIDE_COLS?: number }).RIDE_COLS ?? frame.SHEET_COLS) : frame.SHEET_COLS;
  const { col, row } = (frame.cellPos as (h: number, b: number, c?: number) => { col: number; row: number })(heading, band, cols);
  const cell = sheet.width / cols;
  const px = Math.round(sizeDp * D);
  // GPU bilinear without mipmaps
  const c = document.createElement('canvas');
  c.width = c.height = px;
  const g = c.getContext('2d')!;
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'low';
  g.drawImage(sheet, col * cell, row * cell, cell, cell, 0, 0, px, px);
  ctx.drawImage(c, Math.round(cx - px / 2), Math.round(cy - px / 2));
}

const FOCUS: Record<string, { y: number; dist: number; pitch: number }> = {
  full: { y: 0, dist: 2.38, pitch: 0.39 },
  ride: { y: 0, dist: 3.58, pitch: 0.46 },
  hair: { y: 0.5, dist: 1.25, pitch: 0.3 },
  hat: { y: 0.56, dist: 1.8, pitch: 0.3 },
  face: { y: 0.42, dist: 1.0, pitch: 0.15 },
  glasses: { y: 0.42, dist: 1.0, pitch: 0.15 },
  top: { y: 0.1, dist: 1.55, pitch: 0.25 },
  bottom: { y: -0.2, dist: 1.5, pitch: 0.25 },
  shoes: { y: -0.38, dist: 1.2, pitch: 0.45 },
};

let stage: THREE.WebGLRenderer | null = null;
/** The editor's live stage: AvatarStage.tsx lights and camera, react-three-fiber's default ACES + sRGB output. */
async function drawStage(ctx: CanvasRenderingContext2D, it: Item, x: number, y: number, w: number, h: number) {
  if (!stage) {
    stage = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    stage.toneMapping = THREE.ACESFilmicToneMapping;
  }
  stage.setSize(w, h, false);
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight('#ffffff', '#8899bb', 2.2));
  const l = new THREE.DirectionalLight('#ffffff', 2.4);
  l.position.set(2, 4, 3);
  scene.add(l);
  const a = { ...DEFAULT_AVATAR, ...it.avatar } as AvatarConfig;
  const car = { ...DEFAULT_CAR, ...it.car } as CarConfig;
  let root: THREE.Object3D;
  const ride = it.kind === 'stageRide';
  if (ride) root = it.avatar ? await kit.buildRide(a, car, live) : await (kit.buildParked as (c: CarConfig, o?: unknown) => Promise<THREE.Object3D>)(car, live);
  else {
    const rig = await kit.buildAvatar(a, live);
    if (it.action !== undefined) actionPose(rig, it.action);
    else pose(rig, it.phase ?? 0);
    root = rig.root;
  }
  const g = new THREE.Group();
  g.add(root);
  g.rotation.y = it.yaw ?? -0.5;
  g.position.y = ride ? 0 : -0.45;
  scene.add(g);
  const f = { ...FOCUS[it.focus ?? (ride ? 'ride' : 'full')]! };
  if (it.y !== undefined) f.y = it.y;
  const pitch = it.pitch ?? f.pitch;
  const dist = it.dist ?? f.dist;
  const cam = new THREE.PerspectiveCamera(35, w / h, 0.05, 50);
  cam.position.set(0, f.y + Math.sin(pitch) * dist, Math.cos(pitch) * dist);
  cam.lookAt(0, f.y, 0);
  stage.render(scene, cam);
  ctx.drawImage(stage.domElement, x, y, w, h);
}

function mapBg(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.fillStyle = '#E9ECE4';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#CFE3BE';
  for (let i = 0; i < 6; i++) ctx.fillRect(((i * 397) % w) - 60, ((i * 283) % h) - 40, 260, 170);
  ctx.strokeStyle = '#FFFFFF';
  for (const [a, b, c, d, t] of [
    [0, h * 0.3, w, h * 0.42, 34],
    [w * 0.22, 0, w * 0.3, h, 26],
    [w * 0.7, 0, w * 0.62, h, 40],
    [0, h * 0.8, w, h * 0.72, 22],
  ] as const) {
    ctx.lineWidth = t;
    ctx.beginPath();
    ctx.moveTo(a, b);
    ctx.lineTo(c, d);
    ctx.stroke();
  }
}

/** Triangles and draw calls of what is on screen (the bake budget is counted from these). */
async function count(a: AvatarConfig, car?: CarConfig): Promise<string> {
  const root = car ? await kit.buildRide(a, car) : (await kit.buildAvatar(a)).root;
  let tris = 0;
  let draws = 0;
  root.traverseVisible((o) => {
    const g = (o as THREE.Mesh).isMesh ? (o as THREE.Mesh).geometry : null;
    if (!g) return;
    tris += (g.index?.count ?? g.attributes.position!.count) / 3;
    draws++;
  });
  return `${tris} tris, ${draws} draws`;
}

/**
 * Median displayed colour of one material (all its visible pixels), in the editor stage and in the map sprite: draw
 * the tile twice, the second time with that swatch swapped for a far-off colour, and keep the pixels that changed.
 */
async function probe(it: Item, key: keyof AvatarConfig, sprite: boolean): Promise<string> {
  const shot = async (over: Partial<AvatarConfig>): Promise<Uint8ClampedArray> => {
    const c = document.createElement('canvas');
    c.width = c.height = 320;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    const a = { ...DEFAULT_AVATAR, ...it.avatar, ...over } as AvatarConfig;
    if (sprite) {
      const sheetImg = await img(await baker.idleSheet(a));
      const cell = sheetImg.width / frame.SHEET_COLS;
      const { col, row } = frame.cellPos(it.heading ?? 7, 0);
      g.drawImage(sheetImg, col * cell, row * cell, cell, cell, 0, 0, cell, cell);
    } else await drawStage(g, { ...it, avatar: a }, 0, 0, 320, 320);
    return g.getImageData(0, 0, 320, 320).data;
  };
  const want = String({ ...DEFAULT_AVATAR, ...it.avatar }[key]);
  const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const far = (h: string) => rgb(h).reduce((s, v, i) => s + Math.abs(v - rgb(want)[i]!), 0);
  const other = [...(AVATAR_PARTS as unknown as Record<string, readonly string[]>)[key]!].sort((x, y) => far(y) - far(x))[0]!;
  const A = await shot({});
  const B = await shot({ [key]: other } as Partial<AvatarConfig>);
  const ch: number[][] = [[], [], []];
  for (let i = 0; i < A.length; i += 4) if (A[i + 3]! > 250 && Math.abs(A[i]! - B[i]!) + Math.abs(A[i + 1]! - B[i + 1]!) + Math.abs(A[i + 2]! - B[i + 2]!) > 40) for (let k = 0; k < 3; k++) ch[k]!.push(A[i + k]!);
  const q = (f: number) => '#' + ch.map((v) => [...v].sort((x, y) => x - y)[Math.floor(v.length * f)]!.toString(16).padStart(2, '0')).join('').toUpperCase();
  return `${sprite ? 'sprite' : 'stage '} ${key} swatch ${want} median ${q(0.5)} lit ${q(0.75)}`;
}

/** Headings of a sheet that run into a side of their cell, as `side:depth` (share of the cell the touching run spans). */
async function cropped(uri: string): Promise<string[]> {
  const sheetImg = await img(uri);
  const cols = uri.startsWith('r-') ? frame.RIDE_COLS : frame.SHEET_COLS;
  const n = sheetImg.width / cols;
  const c = document.createElement('canvas');
  c.width = sheetImg.width;
  c.height = sheetImg.height;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(sheetImg, 0, 0);
  const out: string[] = [];
  for (let i = 0; i < cols * (sheetImg.height / n); i++) {
    const x = (i % cols) * n;
    const y = Math.floor(i / cols) * n;
    for (const [side, ...r] of [['top', x, y, n, 1], ['bottom', x, y + n - 1, n, 1], ['left', x, y, 1, n], ['right', x + n - 1, y, 1, n]] as const) {
      const d = g.getImageData(...r).data;
      let hit = 0;
      for (let k = 3; k < d.length; k += 4) if (d[k]! > 100) hit++; // the contact shadow stays under this
      if (hit) out.push(`${i}${side}:${hit}px`);
    }
  }
  return out;
}

async function uriOf(it: Item, a: AvatarConfig, car: CarConfig): Promise<string> {
  if (it.kind === 'idle') return baker.idleSheet(a);
  if (it.kind === 'walk') return baker.avatarSheet(a);
  if (it.kind === 'pose') return baker.poseSheet(a, it.action ?? 0);
  return it.kind === 'ride' ? baker.rideSheet(a, car) : baker.parkedSheet(car);
}

async function sheet(spec: Spec) {
  if (spec.edges) {
    let bad = 0;
    for (const it of spec.items) {
      const hits = await cropped(await uriOf(it, { ...DEFAULT_AVATAR, ...it.avatar } as AvatarConfig, { ...DEFAULT_CAR, ...it.car } as CarConfig));
      store.clear();
      if (hits.length) bad++, console.warn(`cropped ${it.label ?? ''}: ${hits.join(' ')}`);
    }
    console.warn(`${spec.name}: ${spec.items.length} sheets, ${bad} cropped`);
    return;
  }
  const [tw, th] = spec.tile;
  const rows = Math.ceil(spec.items.length / spec.cols);
  const c = document.createElement('canvas');
  c.width = tw * spec.cols;
  c.height = th * rows;
  const ctx = c.getContext('2d')!;
  if (spec.bg === 'map') mapBg(ctx, c.width, c.height);
  else {
    ctx.fillStyle = spec.bg === 'white' ? '#FFFFFF' : '#DCE2FF';
    ctx.fillRect(0, 0, c.width, c.height);
  }
  for (let i = 0; i < spec.items.length; i++) {
    const it = spec.items[i]!;
    const x = (i % spec.cols) * tw;
    const y = Math.floor(i / spec.cols) * th;
    const a = { ...DEFAULT_AVATAR, ...it.avatar } as AvatarConfig;
    const car = { ...DEFAULT_CAR, ...it.car } as CarConfig;
    const size = it.size ?? 72;
    const cx = x + tw / 2;
    const cy = y + th / 2;
    const h = it.heading ?? 7;
    if (it.kind === 'stage' || it.kind === 'stageRide') await drawStage(ctx, it, x, y, tw, th);
    else if (it.kind === 'idle') await drawCell(ctx, await baker.idleSheet(a), h, 0, size, cx, cy);
    else if (it.kind === 'walk') await drawCell(ctx, await baker.avatarSheet(a), h, it.band ?? 1, size, cx, cy);
    else if (it.kind === 'pose') await drawCell(ctx, await baker.poseSheet(a, it.action ?? 0), h, 0, (size * frame.POSE_HALF) / frame.AVATAR_HALF, cx, cy);
    else {
      const uri = it.kind === 'ride' ? await baker.rideSheet(a, car) : await baker.parkedSheet(car);
      await drawCell(ctx, uri, h, 0, (size * frame.RIDE_HALF) / frame.AVATAR_HALF, cx, cy);
    }
    if (it.label) {
      ctx.font = '600 15px Segoe UI';
      ctx.fillStyle = '#2A3150';
      ctx.fillText(it.label, x + 8, y + 20);
    }
  }
  let out = c;
  if (spec.probe) {
    for (const it of spec.items) for (const s of [false, true]) console.warn(await probe(it, spec.probe.key, s));
    return;
  }
  if (spec.count) {
    for (const it of spec.items) {
      const car = it.car && ({ ...DEFAULT_CAR, ...it.car } as CarConfig);
      console.warn(`${it.label ?? it.car?.model ?? JSON.stringify(it.avatar)}: ${await count({ ...DEFAULT_AVATAR, ...it.avatar } as AvatarConfig, car)}`);
    }
    return;
  }
  if (spec.zoom && spec.zoom > 1) {
    out = document.createElement('canvas');
    out.width = c.width * spec.zoom;
    out.height = c.height * spec.zoom;
    const g = out.getContext('2d')!;
    g.imageSmoothingEnabled = false;
    g.drawImage(c, 0, 0, out.width, out.height);
  }
  await fetch(`/out?name=${encodeURIComponent(spec.name)}`, { method: 'POST', body: await (await fetch(out.toDataURL('image/png'))).blob() });
}

for (const k of ['error', 'warn'] as const) console[k] = (...a: unknown[]) => void fetch('/log', { method: 'POST', body: a.map(String).join(' ').slice(0, 3000) });

void (async () => {
  try {
    const specs = (await (await fetch('/spec.json')).json()) as Spec[];
    for (const s of specs) await sheet(s);
    await fetch('/done', { method: 'POST', body: 'ok' });
  } catch (e) {
    await fetch('/done', { method: 'POST', body: `ERROR ${e instanceof Error ? `${e.message}\n${e.stack}` : String(e)}` });
  }
})();
