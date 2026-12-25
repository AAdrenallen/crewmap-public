import { Component, memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useActiveInterval } from '../useActiveInterval';
import { Image, PixelRatio, View } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withSpring, withTiming } from 'react-native-reanimated';
import { DEFAULT_CAR, headingFrame, SPRITE_HEADINGS, type AvatarConfig, type CarConfig } from '@crewmap/shared/avatar';
import { AVATAR_FRAMES, avatarPortrait, avatarSheet, idleSheet, parkedSheet, POSE_SHEET_FRAMES, poseSheet, rideSheet } from '../../avatar3d/baker';
import { rideFallback } from '../../avatar3d/bakeGuard';
import { AVATAR_HALF, cellPos, POSE_HALF, RIDE_COLS, RIDE_HALF, SHEET_COLS } from '../../avatar3d/spriteFrame';
import { recordError } from '../../core/errorLog';
import { Icon } from '../kitIcons';
import { useTheme } from '../theme';

/** Sheet URIs by config, LRU-capped; the decoded bitmaps live in the native image cache, which evicts on its own. */
const SHEET_CACHE_MAX = 48;
const sheetCache = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();
function cacheGet(key: string): string | undefined {
  const v = sheetCache.get(key);
  if (v !== undefined) {
    sheetCache.delete(key);
    sheetCache.set(key, v);
  }
  return v;
}
function cachePut(key: string, uri: string): void {
  sheetCache.delete(key);
  sheetCache.set(key, uri);
  while (sheetCache.size > SHEET_CACHE_MAX) sheetCache.delete(sheetCache.keys().next().value as string);
}

/** Keys whose bake failed this session: not retried on every mount (the flat badge shows instead). */
const failedKeys = new Set<string>();
/** Keys whose bake timed out once: a slow start is not a broken GPU, so the next mount tries again. */
const timedOutKeys = new Set<string>();
/** Ride models whose bake failed this session: they ride the default model instead. */
const failedRides = new Set<string>();

function logBakeFailure(what: string, e: unknown): void {
  const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  recordError('js', new Error(`sprite bake failed (${what}): ${msg}`));
  if (__DEV__) console.warn('sprite bake failed', what, e);
}

type SheetState = { uri: string | null; failed: boolean };

/** `key` null = not needed now: nothing is baked or decoded for it. */
function useSheet(key: string | null, make: () => Promise<string>, onFail?: (e: unknown) => void): SheetState {
  const [state, setState] = useState<SheetState>(() => ({ uri: key === null ? null : (cacheGet(key) ?? null), failed: key !== null && failedKeys.has(key) }));
  useEffect(() => {
    if (key === null) return;
    let live = true;
    const hit = cacheGet(key);
    if (hit !== undefined) {
      setState({ uri: hit, failed: false });
      return;
    }
    if (failedKeys.has(key)) {
      setState({ uri: null, failed: true });
      return;
    }
    // One bake per config even when many markers mount with it at once.
    let p = inflight.get(key);
    if (!p) {
      let started: Promise<string>;
      try {
        started = make();
      } catch (e) {
        started = Promise.reject(e instanceof Error ? e : new Error(String(e)));
      }
      p = started
        .catch((e: unknown) => {
          if (timedOutKeys.has(key) || !String(e).includes('timed out')) failedKeys.add(key);
          timedOutKeys.add(key);
          logBakeFailure(key.slice(0, 1), e);
          onFail?.(e);
          throw e;
        })
        .finally(() => inflight.delete(key));
      inflight.set(key, p);
    }
    p.then(
      (u) => {
        cachePut(key, u);
        if (live) setState({ uri: u, failed: false });
      },
      () => {
        if (live) setState({ uri: null, failed: true });
      },
    );
    return () => {
      live = false;
    };
  }, [key]);
  if (key === null) return { uri: null, failed: false };
  const cached = cacheGet(key);
  if (cached !== undefined && state.uri !== cached) return { uri: cached, failed: false };
  return state;
}

export function useIdleSheet(cfg: AvatarConfig, enabled = true): string | null {
  const key = useMemo(() => (enabled ? `i:${JSON.stringify(cfg)}` : null), [cfg, enabled]);
  return useSheet(key, () => idleSheet(cfg)).uri;
}

export function useAvatarSheet(cfg: AvatarConfig, enabled = true): string | null {
  const key = useMemo(() => (enabled ? `a:${JSON.stringify(cfg)}` : null), [cfg, enabled]);
  return useSheet(key, () => avatarSheet(cfg)).uri;
}

export function usePoseSheet(cfg: AvatarConfig, action: number | null = 0): string | null {
  const act = action === null ? null : Math.min(POSE_SHEET_FRAMES - 1, Math.max(0, Math.floor(action)));
  const key = useMemo(() => (act === null ? null : `g:${act}:${JSON.stringify(cfg)}`), [cfg, act]);
  return useSheet(key, () => poseSheet(cfg, act ?? 0)).uri;
}

/** The avatar on their vehicle; only baked once `enabled` (i.e. the friend is actually driving). A ride whose bake failed rides the default model. */
export function useRideSheet(avatar: AvatarConfig, car: CarConfig, enabled: boolean): string | null {
  const [, bump] = useState(0);
  const ride = rideFallback(car, failedRides);
  const key = useMemo(() => (enabled ? `r:${JSON.stringify([avatar, ride])}` : null), [avatar, ride, enabled]);
  return useSheet(
    key,
    () => rideSheet(avatar, ride),
    () => {
      if (ride.model === DEFAULT_CAR.model) return;
      failedRides.add(ride.model);
      bump((n) => n + 1);
    },
  ).uri;
}

function usePortrait(cfg: AvatarConfig): SheetState {
  const key = useMemo(() => `p:${JSON.stringify(cfg)}`, [cfg]);
  return useSheet(key, () => avatarPortrait(cfg));
}

/** Flat stand-in when a sprite cannot be baked (GL/driver failure): never a crash, never an empty hole. */
function SpriteBadge({ size }: { size: number }) {
  const th = useTheme();
  return (
    <View testID="sprite-fallback" style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: th.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name="person" size={Math.round(size * 0.55)} color={th.accent} />
    </View>
  );
}

/**
 * Render errors in a sprite or 3D stage (bake, GL, decode, animation) show a fallback (the flat badge by default)
 * instead of unmounting the screen.
 */
export class SpriteBoundary extends Component<{ size: number; children: ReactNode; fallback?: ReactNode }, { error: boolean }> {
  state = { error: false };
  static getDerivedStateFromError(): { error: boolean } {
    return { error: true };
  }
  componentDidCatch(e: unknown): void {
    logBakeFailure('render', e);
  }
  render(): ReactNode {
    return this.state.error ? (this.props.fallback ?? <SpriteBadge size={this.props.size} />) : this.props.children;
  }
}

/** Ride cells are framed wider than avatar cells (baker RIDE_HALF), so they are drawn larger to keep world scale. */
const RIDE_SCALE = RIDE_HALF / AVATAR_HALF;
export const POSE_SCALE = POSE_HALF / AVATAR_HALF;
/** Ms per sheet column while turning: a 180° turn sweeps 8 frames in ~0.3 s instead of snapping. */
const TURN_STEP_MS = 38;

/** One cell of a sprite sheet (16 / cols rows per band), on whole screen pixels so the sheet is not resampled between cells. */
function Cell({ uri, heading, band = 0, bands = 1, cols = SHEET_COLS, size: dp }: { uri: string; heading: number; band?: number; bands?: number; cols?: number; size: number }) {
  const size = PixelRatio.roundToNearestPixel(dp);
  const { col, row } = cellPos(heading, band, cols);
  return (
    <View style={{ width: size, height: size, overflow: 'hidden' }}>
      <Image
        source={{ uri }}
        // `scale` keeps the full-resolution sheet (Android's `resize` would downsample the whole sheet first).
        resizeMethod="scale"
        style={{ position: 'absolute', width: size * cols, height: (size * bands * SPRITE_HEADINGS) / cols, left: -col * size, top: -row * size }}
        fadeDuration={0}
      />
    </View>
  );
}

/** Steps the shown column one frame at a time along the shortest way round, so turns read as a smooth rotation. */
function useTurningColumn(target: number): number {
  const [col, setCol] = useState(target);
  useEffect(() => {
    if (col === target) return;
    const diff = (((target - col) % SPRITE_HEADINGS) + SPRITE_HEADINGS) % SPRITE_HEADINGS;
    const dir = diff <= SPRITE_HEADINGS / 2 ? 1 : -1;
    const id = setTimeout(() => setCol((c) => (c + dir + SPRITE_HEADINGS) % SPRITE_HEADINGS), TURN_STEP_MS);
    return () => clearTimeout(id);
  }, [col, target]);
  return col;
}

/**
 * A friend on the map: avatar sprite (walking frames when moving on foot) or riding their vehicle when driving, oriented to
 * heading relative to the map bearing. Bounces when a new position arrives (Snapchat-Map energy) and briefly bobs
 * while idle. The soft contact shadow and outline are baked into the sheet.
 */
export const MapSprite = memo(function MapSprite(props: Parameters<typeof MapSpriteInner>[0]) {
  return (
    <SpriteBoundary size={props.size ?? 64}>
      <MapSpriteInner {...props} />
    </SpriteBoundary>
  );
});

function MapSpriteInner({
  avatar,
  car,
  driving,
  walking,
  heading,
  bearing,
  size = 64,
  bumpKey,
  visible = true,
}: {
  avatar: AvatarConfig;
  car: CarConfig;
  driving: boolean;
  walking: boolean;
  heading: number | null;
  bearing: number;
  size?: number;
  bumpKey?: number;
  /** False when the map is covered: pauses the 4.5 Hz walking sprite interval. */
  visible?: boolean;
}) {
  const iUri = useIdleSheet(avatar, !walking && !driving);
  const aUri = useAvatarSheet(avatar, walking && !driving);
  const rUri = useRideSheet(avatar, car, driving);
  const [step, setStep] = useState(0);
  const scale = useSharedValue(1);
  const bob = useSharedValue(0);
  const idle = !walking && !driving;
  useActiveInterval(() => setStep((s) => (s + 1) % 4), 220, walking && visible);
  useEffect(() => {
    scale.value = withSequence(withTiming(1.15, { duration: 90 }), withSpring(1, { damping: 6, stiffness: 220 }));
  }, [bumpKey, scale]);
  useEffect(() => {
    if (!idle) {
      cancelAnimation(bob);
      bob.value = withTiming(0, { duration: 150 });
      return;
    }
    // A few bobs after each update, then still: an endless UI-thread animation per marker costs battery all day.
    bob.value = withRepeat(withTiming(1, { duration: 1100, easing: Easing.inOut(Easing.sin) }), 6, true);
    return () => cancelAnimation(bob);
  }, [idle, bob, bumpKey]);
  const style = useAnimatedStyle(() => ({
    transform: [{ translateY: -bob.value * size * 0.025 }, { scaleY: 1 + bob.value * 0.012 }, { scale: scale.value }],
  }));
  const col = useTurningColumn(headingFrame(heading, bearing));
  const band = walking ? [1, 0, 2, 0][step]! : 0;
  return (
    <Animated.View style={style} accessibilityIgnoresInvertColors>
      {driving && rUri ? (
        <Cell uri={rUri} heading={col} cols={RIDE_COLS} size={size * RIDE_SCALE} />
      ) : walking && aUri ? (
        <Cell uri={aUri} heading={col} band={band} bands={AVATAR_FRAMES} size={size} />
      ) : !walking && !driving && iUri ? (
        <Cell uri={iUri} heading={col} band={0} bands={1} size={size} />
      ) : (
        <View style={{ width: size, height: size }} />
      )}
    </Animated.View>
  );
}

/** The parked car (D67): the user's own vehicle without the rider, frozen at the heading it stopped with. */
export const ParkedSprite = memo(function ParkedSprite({ car, heading, bearing, size = 48 }: { car: CarConfig; heading: number | null; bearing: number; size?: number }) {
  return (
    <SpriteBoundary size={size} fallback={<View style={{ width: size, height: size }} />}>
      <ParkedSpriteInner car={car} heading={heading} bearing={bearing} size={size} />
    </SpriteBoundary>
  );
});

function ParkedSpriteInner({ car, heading, bearing, size }: { car: CarConfig; heading: number | null; bearing: number; size: number }) {
  const ride = rideFallback(car, failedRides);
  const { uri, failed } = useSheet(`k:${JSON.stringify(ride)}`, () => parkedSheet(ride));
  if (failed)
    return (
      <View style={{ width: size * 0.7, height: size * 0.7, borderRadius: size, backgroundColor: 'rgba(14,18,32,0.82)', alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="car" size={Math.round(size * 0.4)} color="#FFFFFF" />
      </View>
    );
  return uri ? <Cell uri={uri} heading={headingFrame(heading, bearing)} band={0} bands={1} size={size * RIDE_SCALE} /> : <View style={{ width: size, height: size }} />;
}

/** Expressive 3D action pose cell for crew freeze-frame scenes (falls back to walk sheet while pose sheet bakes). */
export const PosedSprite = memo(function PosedSprite({
  avatar,
  frame,
  action,
  heading,
  size,
}: {
  avatar: AvatarConfig;
  frame: number;
  action?: number;
  heading: number;
  size: number;
}) {
  return (
    <SpriteBoundary size={size}>
      <PosedSpriteInner avatar={avatar} frame={frame} action={action} heading={heading} size={size} />
    </SpriteBoundary>
  );
});

function PosedSpriteInner({
  avatar,
  action,
  heading,
  size,
}: {
  avatar: AvatarConfig;
  frame: number;
  action?: number;
  heading: number;
  size: number;
}) {
  const poseUri = usePoseSheet(avatar, action ?? null);
  const idleUri = useIdleSheet(avatar, !poseUri);
  if (poseUri && action !== undefined) {
    return <Cell uri={poseUri} heading={heading} band={0} bands={1} size={Math.round(size * POSE_SCALE)} />;
  }
  return idleUri ? (
    <Cell uri={idleUri} heading={heading} band={0} bands={1} size={size} />
  ) : (
    <View style={{ width: size, height: size }} />
  );
}

/** Front-facing still for lists and sheets. */
export const AvatarStill = memo(function AvatarStill({ avatar, size = 48 }: { avatar: AvatarConfig; size?: number }) {
  return (
    <SpriteBoundary size={size}>
      <AvatarStillInner avatar={avatar} size={size} />
    </SpriteBoundary>
  );
});

function AvatarStillInner({ avatar, size }: { avatar: AvatarConfig; size: number }) {
  // A dedicated 1-cell portrait (heading 180°, facing the camera): lists never decode the full walk sheet.
  const { uri, failed } = usePortrait(avatar);
  if (failed) return <SpriteBadge size={size} />;
  return uri ? <Image source={{ uri }} style={{ width: size, height: size }} fadeDuration={0} /> : <View style={{ width: size, height: size }} />;
}

/** Lightweight rotating 3D ride turntable using the baked 16-heading ride sheet (zero extra WebGL contexts). */
export const RotatingRideSprite = memo(function RotatingRideSprite({
  avatar,
  car,
  size = 96,
  spin = true,
}: {
  avatar: AvatarConfig;
  car: CarConfig;
  size?: number;
  spin?: boolean;
}) {
  return (
    <SpriteBoundary size={size}>
      <RotatingRideSpriteInner avatar={avatar} car={car} size={size} spin={spin} />
    </SpriteBoundary>
  );
});

function RotatingRideSpriteInner({ avatar, car, size, spin }: { avatar: AvatarConfig; car: CarConfig; size: number; spin: boolean }) {
  const uri = useRideSheet(avatar, car, true);
  const [frame, setFrame] = useState(2);
  useActiveInterval(() => setFrame((f) => (f + 1) % SPRITE_HEADINGS), 150, spin && !!uri);
  if (!uri) {
    return (
      <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="car" size={Math.round(size * 0.42)} color="#9AA5C4" />
      </View>
    );
  }
  return <Cell uri={uri} heading={frame} cols={RIDE_COLS} size={size} />;
}
