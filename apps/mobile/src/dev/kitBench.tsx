import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { Dimensions, Image, PixelRatio, Platform, ScrollView, Text, View } from 'react-native';
import { runOnJS, useFrameCallback, useSharedValue } from 'react-native-reanimated';
import { Canvas, useFrame } from '@react-three/fiber/native';
import { File } from 'expo-file-system';
import * as THREE from 'three';
import { DEFAULT_AVATAR, DEFAULT_CAR, type AvatarConfig, type CarConfig } from '@crewmap/shared/avatar';
import * as baker from '../avatar3d/baker';
import { buildAvatar, buildRide, disposeModel, partStats, pose, type AvatarRig } from '../avatar3d/kit';

/**
 * Dev-only benchmark of the 3D kit (crewmapdev://dev/bench). Uses invented looks and its own sprite files, never a
 * profile, crew or position. Prints one `CMBENCH {json}` line per result, the last one `{"t":"done"}`:
 *   info   device, screen, cells
 *   bake   one sprite sheet: ms by phase, longest JS slice, draw calls, triangles, PNG and texture bytes, decode ms,
 *          worst JS and UI frame gap while it ran (what a map pan would feel)
 *   stage  the live editor with 1, 3 and 6 characters: frame times and JS cost per frame
 *   swap   tapping through parts: request to the first frame that shows it
 */
const look = (o: Partial<AvatarConfig>): AvatarConfig => ({ ...DEFAULT_AVATAR, ...o });
const LOOKS: Record<string, AvatarConfig> = {
  plain: look({}),
  long: look({ body: 'curvy', skin: '#EFC09A', hair: 'long', hairColor: '#C0392B', top: 'jacket', topColor: '#2EC4B6', bottom: 'shorts' }),
  heavy: look({ body: 'broad', skin: '#5E3A26', hair: 'cornrows', hairColor: '#1F1A17', face: 'surprised', top: 'sweater', topColor: '#8E44AD', bottom: 'kilt', hat: 'none', accessory: 'cape', extraColor: '#FFC845', shoes: 'boots' }),
  curly: look({ skin: '#8D5A3B', hair: 'curly', hairColor: '#1F1A17', face: 'grin', top: 'jacket', topColor: '#FFC845', hat: 'beanie', glasses: 'visor' }),
};
const RIDES: CarConfig[] = [{ ...DEFAULT_CAR, model: 'hotdog' }, { ...DEFAULT_CAR, model: 'hatchback' }, { ...DEFAULT_CAR, model: 'motorcycle' }];
/** One part changed at a time, like tapping chips in the editor. */
const SWAPS: Partial<AvatarConfig>[] = [{ hair: 'afro' }, { bottom: 'overalls' }, { accessory: 'wings' }, { hat: 'sombrero' }, { shoes: 'boots' }, { hair: 'curly' }, { top: 'jacket' }, { bottom: 'shorts' }, { hat: 'beanie' }, { glasses: 'visor' }, { face: 'grin' }, { topColor: '#FF6B6B' }, { hat: 'none' }, { hair: 'long' }, { body: 'curvy' }, { hair: 'ponytail' }, { topFinish: 'holo' }];

const hook = (globalThis as { nativeLoggingHook?: (msg: string, level: number) => void }).nativeLoggingHook;
/** Straight to the native log: production bundles drop console.log. */
function emit(o: Record<string, unknown>): void {
  const line = `CMBENCH ${JSON.stringify(o)}`;
  if (hook) hook(line, 1);
  else console.log(line);
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const round = (n: number): number => Math.round(n * 10) / 10;
function spread(ms: number[]): Record<string, number> {
  const s = [...ms].sort((a, b) => a - b);
  const q = (f: number) => round(s[Math.min(s.length - 1, Math.floor(s.length * f))] ?? 0);
  return { n: s.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1) };
}

/** JS frame gaps between start and stop. */
function watchJs(): () => number[] {
  const gaps: number[] = [];
  let last = performance.now();
  let on = true;
  const tick = () => {
    const now = performance.now();
    gaps.push(now - last);
    last = now;
    if (on) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return () => {
    on = false;
    return gaps;
  };
}

interface StageJob {
  copies: number;
  cfg: AvatarConfig;
  /** Changes with every request, so asking for the look already shown still answers. */
  id: number;
  /** Called after the first frame that shows `cfg`. */
  shown: () => void;
  frames: number[];
  js: number[];
  tris: number;
  draws: number;
}

function Scene({ job }: { job: MutableRefObject<StageJob> }) {
  const group = useRef<THREE.Group>(null);
  const rigs = useRef<AvatarRig[]>([]);
  const key = useRef('');
  const fresh = useRef(false);
  const last = useRef(0);
  // Priority 1 takes over rendering, so the JS cost of pose + draw submission can be timed.
  useFrame(({ gl, scene, camera, clock }) => {
    const t0 = performance.now();
    const j = job.current;
    const want = `${j.id}:${j.copies}:${JSON.stringify(j.cfg)}`;
    if (want !== key.current) {
      key.current = want;
      void Promise.all(Array.from({ length: j.copies }, () => buildAvatar(j.cfg, { display: true }))).then((next) => {
        const g = group.current;
        if (!g || key.current !== want) return next.forEach((r) => disposeModel(r.root));
        for (const r of rigs.current) {
          g.remove(r.root.parent!);
          setTimeout(() => disposeModel(r.root), 500); // as on the real stage: shaders stay in use
        }
        next.forEach((r, i) => {
          const holder = new THREE.Group();
          holder.position.set((i % 3) * 0.55 - (j.copies > 1 ? 0.55 : 0), i > 2 ? -1 : -0.45, 0);
          holder.add(r.root);
          g.add(holder);
        });
        rigs.current = next;
        fresh.current = true;
      }, (e: unknown) => {
        console.error('kit bench: look failed to build', e);
        j.shown();
      });
    }
    for (const r of rigs.current) pose(r, Math.sin(clock.elapsedTime * 4) * 0.6);
    gl.render(scene, camera);
    const t1 = performance.now();
    if (last.current) j.frames.push(t0 - last.current);
    last.current = t0;
    j.js.push(t1 - t0);
    j.tris = gl.info.render.triangles;
    j.draws = gl.info.render.calls;
    if (fresh.current) {
      fresh.current = false;
      j.shown();
    }
  }, 1);
  return <group ref={group} />;
}

export function KitBench({ quick, onDone }: { quick: boolean; onDone?: () => void }) {
  const [lines, setLines] = useState<string[]>([]);
  const [sheet, setSheet] = useState<{ uri: string; w: number; h: number; t: number; done: (ms: number) => void } | null>(null);
  const [stage, setStage] = useState(false);
  const job = useRef<StageJob>({ id: 0, copies: 1, cfg: LOOKS.plain!, shown: () => undefined, frames: [], js: [], tris: 0, draws: 0 });

  // UI-thread frame gaps: the thread a map pan runs on.
  const uiMax = useSharedValue(0);
  const uiLate = useSharedValue(0);
  const uiSample = useRef<(v: { max: number; late: number }) => void>(() => undefined);
  const deliver = (max: number, late: number) => uiSample.current({ max, late });
  const ask = useSharedValue(0);
  useFrameCallback(({ timeSincePreviousFrame: dt }) => {
    if (ask.value === 1) {
      ask.value = 0;
      runOnJS(deliver)(uiMax.value, uiLate.value);
      uiMax.value = 0;
      uiLate.value = 0;
    }
    if (dt === null) return;
    if (dt > uiMax.value) uiMax.value = dt;
    if (dt > 17) uiLate.value += 1;
  });
  const ui = (): Promise<{ max: number; late: number }> =>
    new Promise((r) => {
      uiSample.current = r;
      ask.value = 1;
    });

  useEffect(() => {
    let live = true;
    const say = (o: Record<string, unknown>) => {
      emit(o);
      if (live) setLines((l) => [...l.slice(-40), JSON.stringify(o)]);
    };
    const decode = (uri: string, w: number, h: number): Promise<number> => new Promise((done) => setSheet({ uri, w, h, t: performance.now(), done }));

    async function bake(name: string, file: File, cols: number, rows: number, cell: number, make: () => Promise<string>): Promise<void> {
      if (file.exists) file.delete();
      const before = { ...partStats };
      await ui();
      const stop = watchJs();
      const t0 = performance.now();
      const uri = await make();
      const totalMs = performance.now() - t0;
      const js = spread(stop());
      const u = await ui();
      const w = cols * cell;
      const h = rows * cell;
      const decodeMs = await decode(uri, w, h);
      say({
        t: 'bake',
        name,
        totalMs: round(totalMs),
        ...baker.lastBake,
        files: partStats.files - before.files,
        fileKB: Math.round((partStats.bytes - before.bytes) / 1024),
        readMs: partStats.readMs - before.readMs,
        parseMs: partStats.parseMs - before.parseMs,
        pngKB: Math.round((new File(uri).size ?? 0) / 1024),
        texMB: round((w * h * 4) / 1048576),
        decodeMs: round(decodeMs),
        jsGapP95: js.p95,
        jsGapMax: js.max,
        uiGapMax: round(u.max),
        uiLate: u.late,
      });
    }

    async function run(): Promise<void> {
      const d = PixelRatio.get();
      const { width, height } = Dimensions.get('screen');
      const F = await import('../avatar3d/spriteFrame');
      const A = F.cellFor('avatar', d);
      const R = F.cellFor('ride', d);
      const P = F.cellFor('pose', d);
      say({ t: 'info', os: Platform.OS, api: Platform.Version, density: d, screen: [Math.round(width * d), Math.round(height * d)], dev: __DEV__, hermes: 'HermesInternal' in globalThis, cells: { avatar: A, ride: R, pose: P } });
      await wait(1500);

      // --- bakes: the first is a cold start (context, shaders, files), the rest what later friends cost
      for (const round of quick ? [0] : [0, 1]) {
        await baker.coldStart();
        for (const [n, cfg] of Object.entries(LOOKS)) await bake(`idle ${n}${n === 'plain' ? ' cold' : ''} #${round}`, baker.idleSheetFile(cfg), F.SHEET_COLS, 2, A, () => baker.idleSheet(cfg));
        for (const car of RIDES) await bake(`ride ${car.model} #${round}`, baker.rideSheetFile(LOOKS.plain!, car), F.RIDE_COLS, 4, R, () => baker.rideSheet(LOOKS.plain!, car));
        await bake(`walk plain #${round}`, baker.avatarSheetFile(LOOKS.plain!), F.SHEET_COLS, 6, A, () => baker.avatarSheet(LOOKS.plain!));
      }
      // --- same sheet encoded both ways: PNG is most of a bake
      for (const f of ['png', 'webp'] as const) say({ t: 'encode', format: f, ...(await baker.encodeProbe(f)) });
      await bake('pose plain', baker.poseSheetFile(LOOKS.plain!, 0), F.SHEET_COLS, 2, P, () => baker.poseSheet(LOOKS.plain!, 0));
      // --- ride build on its own (what the editor's ride tab waits for)
      const t0 = performance.now();
      disposeModel(await buildRide(LOOKS.long!, RIDES[1]!, { display: true }));
      say({ t: 'build', name: 'ride hatchback', ms: round(performance.now() - t0) });

      // --- live stage
      const show = (copies: number, cfg: AvatarConfig): Promise<number> =>
        new Promise((r) => {
          const at = performance.now();
          job.current = { id: job.current.id + 1, copies, cfg, shown: () => r(performance.now() - at), frames: [], js: [], tris: 0, draws: 0 };
        });
      const first = show(1, LOOKS.plain!);
      setStage(true);
      say({ t: 'stageOpen', ms: round(await first) });
      for (const copies of quick ? [1] : [1, 3, 6]) {
        await show(copies, LOOKS.plain!);
        await wait(600);
        job.current.frames.length = job.current.js.length = 0;
        await ui();
        await wait(4000);
        const j = job.current;
        const u = await ui();
        say({ t: 'stage', copies, tris: j.tris, draws: j.draws, frame: spread(j.frames), js: spread(j.js), uiGapMax: round(u.max), uiLate: u.late });
      }
      let cfg = LOOKS.plain!;
      await show(1, cfg);
      const taps: number[] = [];
      for (const s of SWAPS) {
        cfg = { ...cfg, ...s };
        const ms = await show(1, cfg);
        taps.push(ms);
        say({ t: 'swap', change: Object.values(s)[0], ms: round(ms) });
        await wait(250);
      }
      say({ t: 'swaps', ...spread(taps) });
      setStage(false);
      say({ t: 'done' });
      onDone?.();
    }
    run().catch((e: unknown) => {
      say({ t: 'error', message: e instanceof Error ? `${e.message}\n${e.stack ?? ''}`.slice(0, 1500) : String(e) });
      say({ t: 'done' });
    });
    return () => {
      live = false;
    };
    // Runs once per open.
  }, []);

  return (
    <View style={{ flex: 1, backgroundColor: '#121729', paddingTop: 40 }} testID="kit-bench">
      <View style={{ height: 420 }}>
        {stage && (
          <Canvas camera={{ position: [0, 0.9, 2.2], fov: 35 }} style={{ flex: 1 }}>
            <Scene job={job} />
          </Canvas>
        )}
      </View>
      <View style={{ height: 60, overflow: 'hidden' }}>
        {sheet && (
          <Image
            key={sheet.uri + sheet.t}
            source={{ uri: sheet.uri }}
            resizeMethod="scale"
            fadeDuration={0}
            style={{ width: sheet.w / PixelRatio.get(), height: sheet.h / PixelRatio.get() }}
            onLoad={() => sheet.done(performance.now() - sheet.t)}
            onError={() => sheet.done(-1)}
          />
        )}
      </View>
      <ScrollView style={{ flex: 1, padding: 8 }}>
        {lines.map((l, i) => (
          <Text key={i} style={{ color: '#C9D3E6', fontSize: 9 }}>
            {l}
          </Text>
        ))}
      </ScrollView>
    </View>
  );
}
