import { memo, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { StyleSheet, View } from 'react-native';
import { Canvas, useFrame, useThree } from '@react-three/fiber/native';
import * as THREE from 'three';
import { DEFAULT_AVATAR, DEFAULT_CAR, type AvatarConfig, type CarConfig } from '@crewmap/shared/avatar';
import { samplePostcardAt, type PostcardScene } from '@crewmap/shared/trips';
import { buildRide, disposeModel } from '../../avatar3d/kit';
import { useTheme } from '../theme';
import { useAppActive } from '../useActiveInterval';

const TABLE_SPAN = 5.4;
const CAR_SCALE = 0.28;
const CAM_DIST = 6.8;
const CAM_HEIGHT = 4.6;

/** Projects [lng, lat] into centered tabletop XZ coordinates (meters-proportional). */
function makeProjector(bounds: PostcardScene['bounds']) {
  const midLat = (bounds.north + bounds.south) / 2;
  const midLng = (bounds.east + bounds.west) / 2;
  const cosLat = Math.max(0.2, Math.cos((midLat * Math.PI) / 180));
  const spanLat = Math.max(1e-4, bounds.north - bounds.south);
  const spanLng = Math.max(1e-4, (bounds.east - bounds.west) * cosLat);
  const scale = TABLE_SPAN / Math.max(spanLat, spanLng);
  return (lng: number, lat: number): [number, number] => [
    (lng - midLng) * cosLat * scale,
    -(lat - midLat) * scale,
  ];
}

/** Where the replay is. Owned outside the canvas: the canvas is torn down in the background and rebuilt on return. */
interface Playhead {
  at: number;
  /** The replay this belongs to; a new scene or a tap on replay starts over. */
  scene: PostcardScene;
  seq: number;
}

interface CarEntry {
  id: string;
  avatar: AvatarConfig;
  car: CarConfig;
}

const RideModel = memo(function RideModel({ avatar, car }: { avatar: AvatarConfig; car: CarConfig }) {
  const [obj, setObj] = useState<THREE.Object3D | null>(null);
  useEffect(() => {
    let live = true;
    void buildRide(avatar, car, { display: true }).then(
      (built) => {
        if (live) setObj(built);
        else disposeModel(built);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [avatar, car]);
  // Freed once it is off stage (replaced or unmounted), never while it is still drawn.
  useEffect(
    () => () => {
      if (obj) disposeModel(obj);
    },
    [obj],
  );
  if (!obj) return null;
  return <primitive object={obj} scale={CAR_SCALE} />;
});

function DioramaScene({
  scene,
  cars,
  playing,
  playhead,
  accent,
  dark,
  onFinish,
}: {
  scene: PostcardScene;
  cars: CarEntry[];
  playing: boolean;
  playhead: RefObject<Playhead>;
  accent: string;
  dark: boolean;
  onFinish: () => void;
}) {
  const { camera } = useThree();
  const project = useMemo(() => makeProjector(scene.bounds), [scene.bounds]);
  const carRefs = useRef<Record<string, THREE.Group | null>>({});

  const routeGeo = useMemo(() => {
    const pts = scene.route.map(([lng, lat]) => {
      const [x, z] = project(lng, lat);
      return new THREE.Vector3(x, 0.04, z);
    });
    if (pts.length < 2) return null;
    const curve = new THREE.CatmullRomCurve3(pts);
    return new THREE.TubeGeometry(curve, Math.min(180, pts.length * 3), 0.055, 8, false);
  }, [scene.route, project]);

  useEffect(() => () => routeGeo?.dispose(), [routeGeo]);

  const finishPos = useMemo(() => {
    const end = scene.route[scene.route.length - 1];
    if (!end) return null;
    const [x, z] = project(end[0], end[1]);
    return [x, 0.08, z] as [number, number, number];
  }, [scene.route, project]);

  // Zero-React-rerender 60 fps playback + camera orbit.
  useFrame((_, delta) => {
    const head = playhead.current;
    if (playing && head.at < 1) {
      head.at = Math.min(1, head.at + Math.min(0.1, delta) / (scene.durationMs / 1000));
      if (head.at >= 1) onFinish();
    }
    const frame = samplePostcardAt(scene, head.at);
    for (const c of frame.cars) {
      const g = carRefs.current[c.id];
      if (!g) continue;
      g.visible = c.visible;
      if (!c.visible) continue;
      const [x, z] = project(c.lng, c.lat);
      g.position.set(x, 0.06, z);
      g.rotation.y = (-c.bearing * Math.PI) / 180;
    }
    const ang = (frame.cameraBearing * Math.PI) / 180;
    camera.position.set(Math.sin(ang) * CAM_DIST, CAM_HEIGHT, Math.cos(ang) * CAM_DIST);
    camera.lookAt(0, 0, 0);
  });

  const baseColor = dark ? '#151925' : '#E7ECF4';
  const gridColor = dark ? '#252C3F' : '#CBD4E3';

  return (
    <>
      <color attach="background" args={[dark ? '#0D1018' : '#D9E2EE']} />
      <ambientLight intensity={dark ? 0.75 : 0.95} />
      <directionalLight position={[5, 10, 6]} intensity={1.35} />
      <directionalLight position={[-6, 6, -4]} intensity={0.45} />

      {/* Tabletop diorama slab */}
      <mesh position={[0, -0.14, 0]}>
        <cylinderGeometry args={[4.1, 4.25, 0.26, 48]} />
        <meshStandardMaterial color={baseColor} roughness={0.85} metalness={0.08} />
      </mesh>
      <gridHelper args={[6.4, 16, gridColor, gridColor]} position={[0, 0.002, 0]} />

      {/* Glowing 3D route ribbon */}
      {routeGeo && (
        <mesh geometry={routeGeo}>
          <meshStandardMaterial color={accent} emissive={accent} emissiveIntensity={0.65} roughness={0.35} />
        </mesh>
      )}

      {/* Finish beacon */}
      {finishPos && (
        <mesh position={finishPos} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.14, 0.24, 24]} />
          <meshBasicMaterial color={accent} side={THREE.DoubleSide} />
        </mesh>
      )}

      {/* Real 3D crewmate rides */}
      <Suspense fallback={null}>
        {cars.map((entry) => (
          <group
            key={entry.id}
            ref={(el) => {
              carRefs.current[entry.id] = el;
            }}
          >
            <RideModel avatar={entry.avatar} car={entry.car} />
          </group>
        ))}
      </Suspense>
    </>
  );
}

export const PostcardDiorama3D = memo(function PostcardDiorama3D({
  scene,
  cars,
  playing,
  focused,
  initialProgress = 0,
  restartSeq,
  onFinish,
}: {
  scene: PostcardScene;
  cars: CarEntry[];
  playing: boolean;
  focused: boolean;
  initialProgress?: number;
  restartSeq: number;
  onFinish: () => void;
}) {
  const th = useTheme();
  const appActive = useAppActive();
  const safeCars = useMemo(
    () => (cars.length ? cars : scene.tracks.map((tr) => ({ id: tr.id, avatar: DEFAULT_AVATAR, car: DEFAULT_CAR }))),
    [cars, scene.tracks],
  );
  const playhead = useRef<Playhead>({ at: initialProgress, scene, seq: restartSeq });
  // Start over on replay or a new scene, not when the canvas comes back.
  useLayoutEffect(() => {
    if (playhead.current.scene !== scene || playhead.current.seq !== restartSeq) playhead.current = { at: initialProgress, scene, seq: restartSeq };
  }, [scene, restartSeq, initialProgress]);
  if (!focused) return <View style={[styles.fill, { backgroundColor: th.card }]} />;
  return (
    <View style={styles.fill} testID="postcard-map" collapsable={false}>
      <Canvas
        frameloop={!appActive ? 'never' : playing ? 'always' : 'demand'}
        camera={{ fov: 42, near: 0.1, far: 60, position: [0, CAM_HEIGHT, CAM_DIST] }}
      >
        <DioramaScene
          scene={scene}
          cars={safeCars}
          playing={playing}
          playhead={playhead}
          accent={th.accent}
          dark={th.dark}
          onFinish={onFinish}
        />
      </Canvas>
    </View>
  );
});

const styles = StyleSheet.create({ fill: { flex: 1 } });
