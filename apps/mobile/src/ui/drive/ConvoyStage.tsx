import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import {
  Animated,
  Easing,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { useFocusEffect } from 'expo-router';
import { platform } from '@crewmap/platform';
import { DEFAULT_AVATAR, DEFAULT_CAR, type AvatarConfig, type CarConfig } from '@crewmap/shared/avatar';
import { t } from '@crewmap/shared/i18n';
import { AvatarStage } from '../avatar/AvatarStage';
import { Icon } from '../kitIcons';
import { AvatarStill, RotatingRideSprite } from '../map/Sprites';
import { elevation, font, radius, type, useTheme } from '../theme';
import { useReduceMotion } from '../useReduceMotion';

export interface CrewParticipant {
  id: string;
  name: string;
  avatar: AvatarConfig;
  car: CarConfig;
}

export interface ConvoyStageProps {
  mode: 'regular' | 'convoy';
  participants: CrewParticipant[];
  /** Selected driver IDs (length 1 in regular mode; 1..N in convoy mode). */
  drivers: string[];
  /** Explicit passenger -> driver assignments. */
  paxCar: Record<string, string>;
  /** Called when the user selects/changes the single driver in regular mode. */
  onSetSingleDriver: (driverId: string) => void;
  /** Called when a crewmate is dropped into a driver slot or "+ Add driver" popup in convoy mode. */
  onAddDriver: (driverId: string) => void;
  /** Called when a driver is removed back to passenger/dock in convoy mode. */
  onRemoveDriver: (driverId: string) => void;
  /** Called when a crewmate is dropped into a driver's car as a passenger. */
  onAssignPassenger: (paxId: string, driverId: string) => void;
  /** Called when a seated passenger is dragged back to the dock or tapped out. */
  onUnassignPassenger: (paxId: string) => void;
  /** Locks parent ScrollView while a Mii is being dragged. */
  onDraggingChange?: (dragging: boolean) => void;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type DropKind = { type: 'car'; driverId: string } | { type: 'driver-slot' } | { type: 'add-driver' };

const hitTest = (r: Rect | undefined, px: number, py: number, pad = 10): boolean =>
  !!r && px >= r.x - pad && px <= r.x + r.w + pad && py >= r.y - pad && py <= r.y + r.h + pad;

/**
 * Sleek 3D vehicle & Wii Mii drag-and-drop stage for Drive Together:
 * - 1 Driver mode: live rotating 3D car of the selected driver; pick up & drag crewmates into the car.
 * - Convoy mode: rotating 3D cars per driver; drag crewmates into a driver slot to promote them, or into any
 *   driver's car to seat them. When 2+ drivers exist, a small "+ Add driver" popup appears ONLY while dragging.
 */
export function ConvoyStage({
  mode,
  participants,
  drivers,
  paxCar,
  onSetSingleDriver,
  onAddDriver,
  onRemoveDriver,
  onAssignPassenger,
  onUnassignPassenger,
  onDraggingChange,
}: ConvoyStageProps) {
  const th = useTheme();
  const still = useReduceMotion();
  const [focused, setFocused] = useState(true);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  const byId = useMemo(() => Object.fromEntries(participants.map((p) => [p.id, p])), [participants]);

  const [stageW, setStageW] = useState(320);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [hoverKey, setHoverKey] = useState<string | null>(null);

  const stageRef = useRef<ComponentRef<typeof View>>(null);
  const stageOrigin = useRef({ x: 0, y: 0 });
  const lastPage = useRef({ x: 0, y: 0 });
  const zoneRefs = useRef<Record<string, ComponentRef<typeof View> | null>>({});
  const zoneRects = useRef<Record<string, Rect>>({});
  const addPopRef = useRef<ComponentRef<typeof View>>(null);

  // Floating Wii Mii animated values (memoized derived nodes so useNativeDriver graph is never rebuilt on hover).
  const dragX = useRef(new Animated.Value(0)).current;
  const dragY = useRef(new Animated.Value(0)).current;
  const floatingX = useMemo(() => Animated.subtract(dragX, 36), [dragX]);
  const floatingY = useMemo(() => Animated.subtract(dragY, 56), [dragY]);
  const dragScale = useRef(new Animated.Value(1)).current;
  const wiggle = useRef(new Animated.Value(0)).current;
  const tilt = useRef(new Animated.Value(0)).current;
  const popAnim = useRef(new Animated.Value(0)).current;
  const popScale = useMemo(
    () => popAnim.interpolate({ inputRange: [0, 1], outputRange: [0.65, 1] }),
    [popAnim],
  );

  const showAddDriverPopup = mode === 'convoy' && drivers.length >= 2 && draggingId !== null;

  const measureZones = useCallback((repositionDrag = false) => {
    stageRef.current?.measureInWindow((x, y) => {
      stageOrigin.current = { x, y };
      if (repositionDrag) {
        dragX.setValue(lastPage.current.x - x);
        dragY.setValue(lastPage.current.y - y);
      }
    });
    for (const [k, node] of Object.entries(zoneRefs.current)) {
      if (!node) {
        delete zoneRects.current[k];
        continue;
      }
      node.measureInWindow((x, y, w, h) => {
        if (w > 0 && h > 0) zoneRects.current[k] = { x, y, w, h };
      });
    }
    if (addPopRef.current) {
      addPopRef.current.measureInWindow((x, y, w, h) => {
        if (w > 0 && h > 0) zoneRects.current['add-driver'] = { x, y, w, h };
      });
    } else {
      delete zoneRects.current['add-driver'];
    }
  }, [dragX, dragY]);

  // Wii Mii dangle-wiggle loop while holding a crewmate up (with clean loop stop on unmount/release).
  useEffect(() => {
    if (!draggingId) return;
    let loop: Animated.CompositeAnimation | null = null;
    if (!still) {
      wiggle.setValue(0);
      loop = Animated.loop(
        Animated.sequence([
          Animated.timing(wiggle, { toValue: 1, duration: 130, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
          Animated.timing(wiggle, { toValue: -1, duration: 260, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
          Animated.timing(wiggle, { toValue: 0, duration: 130, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        ]),
      );
      loop.start();
    }
    if (mode === 'convoy' && drivers.length >= 2) {
      if (still) {
        popAnim.setValue(1);
      } else {
        popAnim.setValue(0);
        Animated.spring(popAnim, { toValue: 1, useNativeDriver: true, friction: 6, tension: 110 }).start();
      }
    }
    return () => {
      loop?.stop();
    };
  }, [draggingId, still, wiggle, popAnim, mode, drivers.length]);

  // Guard: if the dragged participant disappears or ConvoyStage unmounts mid-drag, always unlock ScrollView.
  useEffect(() => {
    if (draggingId && !byId[draggingId]) {
      setDraggingId(null);
      setHoverKey(null);
      actionsRef.current.onDraggingChange?.(false);
    }
  }, [draggingId, byId]);

  useEffect(() => () => actionsRef.current.onDraggingChange?.(false), []);

  const resolveDrop = useCallback(
    (px: number, py: number): { key: string; drop: DropKind } | null => {
      if (mode === 'convoy' && drivers.length >= 2 && hitTest(zoneRects.current['add-driver'], px, py, 16)) {
        return { key: 'add-driver', drop: { type: 'add-driver' } };
      }
      if (mode === 'convoy' && drivers.length < 2 && hitTest(zoneRects.current['driver-slot'], px, py, 12)) {
        return { key: 'driver-slot', drop: { type: 'driver-slot' } };
      }
      for (const drvId of drivers) {
        const k = `car:${drvId}`;
        if (hitTest(zoneRects.current[k], px, py, 10)) {
          return { key: k, drop: { type: 'car', driverId: drvId } };
        }
      }
      return null;
    },
    [mode, drivers],
  );

  // Latest callbacks stored in refs so PanResponders created per Mii stay fresh without re-creating mid-gesture.
  const actionsRef = useRef({
    resolveDrop,
    measureZones,
    onAddDriver,
    onAssignPassenger,
    onUnassignPassenger,
    onDraggingChange,
  });
  actionsRef.current = {
    resolveDrop,
    measureZones,
    onAddDriver,
    onAssignPassenger,
    onUnassignPassenger,
    onDraggingChange,
  };

  const makeMiiHandlers = useCallback(
    (id: string) =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 5 || Math.abs(g.dy) > 5,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (evt) => {
          const { pageX, pageY } = evt.nativeEvent;
          lastPage.current = { x: pageX, y: pageY };
          actionsRef.current.measureZones(true);
          platform.haptics.play('select');
          setDraggingId(id);
          setHoverKey(null);
          actionsRef.current.onDraggingChange?.(true);
          dragX.setValue(pageX - stageOrigin.current.x);
          dragY.setValue(pageY - stageOrigin.current.y);
          dragScale.setValue(0.92);
          Animated.spring(dragScale, { toValue: 1.24, useNativeDriver: true, friction: 6, tension: 140 }).start();
        },
        onPanResponderMove: (_, g) => {
          lastPage.current = { x: g.moveX, y: g.moveY };
          dragX.setValue(g.moveX - stageOrigin.current.x);
          dragY.setValue(g.moveY - stageOrigin.current.y);
          // Pendulum tilt follows horizontal swing like holding a Wii Mii.
          tilt.setValue(Math.max(-16, Math.min(16, -g.vx * 18)));
          const hit = actionsRef.current.resolveDrop(g.moveX, g.moveY);
          setHoverKey((cur) => (cur === (hit?.key ?? null) ? cur : (hit?.key ?? null)));
        },
        onPanResponderRelease: (_, g) => {
          const hit = actionsRef.current.resolveDrop(g.moveX, g.moveY);
          if (hit) {
            platform.haptics.play('select');
            if (hit.drop.type === 'add-driver' || hit.drop.type === 'driver-slot') {
              actionsRef.current.onAddDriver(id);
            } else if (hit.drop.type === 'car' && hit.drop.driverId !== id) {
              actionsRef.current.onAssignPassenger(id, hit.drop.driverId);
            }
          } else {
            actionsRef.current.onUnassignPassenger(id);
          }
          tilt.setValue(0);
          setDraggingId(null);
          setHoverKey(null);
          actionsRef.current.onDraggingChange?.(false);
        },
        onPanResponderTerminate: () => {
          tilt.setValue(0);
          setDraggingId(null);
          setHoverKey(null);
          actionsRef.current.onDraggingChange?.(false);
        },
      }),
    [dragScale, dragX, dragY, tilt],
  );

  const primaryDriverId = drivers[0] ?? participants[0]?.id ?? '';
  const primaryDriver = byId[primaryDriverId] ?? participants[0];
  const driverSet = useMemo(() => new Set(drivers), [drivers]);

  // Passengers seated in each driver's car.
  const seatedByDriver = useMemo(() => {
    const map: Record<string, CrewParticipant[]> = {};
    for (const d of drivers) map[d] = [];
    for (const p of participants) {
      if (driverSet.has(p.id)) continue;
      const d = paxCar[p.id];
      if (d && map[d]) map[d]!.push(p);
    }
    return map;
  }, [drivers, participants, driverSet, paxCar]);

  // Dock: crewmates not driving and not seated in an active driver's car (never vanish on mode switch or driver removal).
  const dockCrew = useMemo(
    () => participants.filter((p) => !driverSet.has(p.id) && !(paxCar[p.id] && driverSet.has(paxCar[p.id]!))),
    [participants, driverSet, paxCar],
  );

  const draggingMii = draggingId ? byId[draggingId] : null;
  const combinedRotate = useMemo(
    () =>
      Animated.add(
        tilt,
        wiggle.interpolate({ inputRange: [-1, 1], outputRange: [-8, 8] }),
      ).interpolate({ inputRange: [-28, 28], outputRange: ['-28deg', '28deg'] }),
    [tilt, wiggle],
  );

  const onStageLayout = (e: LayoutChangeEvent) => {
    const w = Math.floor(e.nativeEvent.layout.width);
    if (w > 0 && Math.abs(w - stageW) > 2) setStageW(w);
    measureZones(false);
  };

  return (
    <View ref={stageRef} onLayout={onStageLayout} style={styles.root} collapsable={false}>
      {mode === 'regular' && primaryDriver ? (
        <View style={styles.regularWrap}>
          {/* Driver selector pills: tapping rotates the 3D car to that driver's ride */}
          <View style={styles.driverPills}>
            {participants.map((p) => {
              const active = p.id === primaryDriver.id;
              return (
                <Pressable
                  key={p.id}
                  testID={`gd-driver-${p.name}`}
                  onPress={() => {
                    platform.haptics.play('select');
                    onSetSingleDriver(p.id);
                  }}
                  style={[
                    styles.driverPill,
                    {
                      backgroundColor: active ? th.accent : th.cardAlt,
                      borderColor: active ? th.accent : th.border,
                    },
                  ]}
                >
                  <Icon name="car" size={14} color={active ? th.onAccent : th.textSoft} />
                  <Text
                    numberOfLines={1}
                    style={[type.caption, font('bold'), { color: active ? th.onAccent : th.text, maxWidth: 96 }]}
                  >
                    {p.name}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* Rotating 3D car drop zone */}
          <View
            ref={(el) => {
              zoneRefs.current[`car:${primaryDriver.id}`] = el;
            }}
            collapsable={false}
            testID="gd-regular-car-drop"
            style={[
              styles.carStageBox,
              {
                borderColor: hoverKey === `car:${primaryDriver.id}` ? th.accent : th.border,
                backgroundColor: th.card,
              },
              hoverKey === `car:${primaryDriver.id}` && styles.dropActive,
            ]}
          >
            <AvatarStage
              avatar={primaryDriver.avatar ?? DEFAULT_AVATAR}
              car={primaryDriver.car ?? DEFAULT_CAR}
              ride
              paused={!focused}
              width={Math.max(220, stageW - 4)}
              height={186}
              rounded
              testID="gd-driver-3d-car"
            >
              {/* Driver badge top-left */}
              <View style={[styles.carBadge, { backgroundColor: th.glass, borderColor: th.separator }]}>
                <Icon name="car" size={13} color={th.accent} />
                <Text style={[type.caption, font('bold'), { color: th.text }]}>{primaryDriver.name}</Text>
              </View>

              {/* Seated 3D passenger Miis inside the car */}
              {(seatedByDriver[primaryDriver.id]?.length ?? 0) > 0 && (
                <View style={styles.seatedTray}>
                  {seatedByDriver[primaryDriver.id]!.map((pax) => (
                    <DraggableMii
                      key={pax.id}
                      person={pax}
                      size={44}
                      compact
                      isDragging={draggingId === pax.id}
                      makeHandlers={makeMiiHandlers}
                      onTap={() => onUnassignPassenger(pax.id)}
                    />
                  ))}
                </View>
              )}
            </AvatarStage>
          </View>
        </View>
      ) : (
        <View style={styles.convoyWrap}>
          {/* Header row: fixed height so floating "+ Add driver" popup never shifts driver car hitboxes below */}
          <View style={styles.convoyHeader}>
            <Text numberOfLines={1} style={[type.caption, { color: th.textSoft, flex: 1 }]}>{t('gd.dragConvoy')}</Text>
            {showAddDriverPopup && (
              <Animated.View
                ref={addPopRef}
                collapsable={false}
                testID="convoy-add-driver-pop"
                onLayout={() => {
                  addPopRef.current?.measureInWindow((x, y, w, h) => {
                    if (w > 0 && h > 0) zoneRects.current['add-driver'] = { x, y, w, h };
                  });
                }}
                style={[
                  styles.addDriverPopup,
                  {
                    backgroundColor: hoverKey === 'add-driver' ? th.accent : th.card,
                    borderColor: th.accent,
                    transform: [{ scale: popScale }],
                    opacity: popAnim,
                  },
                  elevation.mid,
                ]}
              >
                <Icon name="plus" size={14} color={hoverKey === 'add-driver' ? th.onAccent : th.accent} />
                <Text
                  style={[
                    type.caption,
                    font('bold'),
                    { color: hoverKey === 'add-driver' ? th.onAccent : th.accent },
                  ]}
                >
                  {t('gd.addDriverPop')}
                </Text>
              </Animated.View>
            )}
          </View>

          {/* Driver car grid */}
          <View style={styles.convoyGrid}>
            {drivers.map((drvId) => {
              const drv = byId[drvId];
              if (!drv) return null;
              const isHover = hoverKey === `car:${drvId}`;
              const paxList = seatedByDriver[drvId] ?? [];
              return (
                <View
                  key={drvId}
                  ref={(el) => {
                    zoneRefs.current[`car:${drvId}`] = el;
                  }}
                  collapsable={false}
                  testID={`convoy-car-${drv.name}`}
                  style={[
                    styles.convoyCard,
                    {
                      backgroundColor: isHover ? th.cardAlt : th.card,
                      borderColor: isHover ? th.accent : th.border,
                    },
                    isHover && styles.dropActive,
                  ]}
                >
                  <View style={styles.convoyCardTop}>
                    <View style={styles.convoyDriverLabel}>
                      <Icon name="car" size={13} color={th.accent} />
                      <Text numberOfLines={1} style={[type.caption, font('bold'), { color: th.text, flexShrink: 1 }]}>
                        {drv.name}
                      </Text>
                    </View>
                    {drivers.length > 1 && (
                      <Pressable
                        testID={`convoy-remove-driver-${drv.name}`}
                        accessibilityRole="button"
                        accessibilityLabel={`${t('circle.remove')} ${drv.name}`}
                        hitSlop={14}
                        onPress={() => {
                          platform.haptics.play('select');
                          onRemoveDriver(drvId);
                        }}
                        style={[styles.removeBtn, { backgroundColor: th.cardAlt }]}
                      >
                        <Icon name="close" size={11} color={th.textSoft} />
                      </Pressable>
                    )}
                  </View>

                  <View style={styles.miniTurntable}>
                    <RotatingRideSprite
                      avatar={drv.avatar ?? DEFAULT_AVATAR}
                      car={drv.car ?? DEFAULT_CAR}
                      size={92}
                      spin={!still && focused}
                    />
                  </View>

                  {/* Seated passengers in this driver's car */}
                  <View style={styles.cardPaxRow}>
                    {paxList.length > 0 ? (
                      paxList.map((pax) => (
                        <DraggableMii
                          key={pax.id}
                          person={pax}
                          size={38}
                          compact
                          isDragging={draggingId === pax.id}
                          makeHandlers={makeMiiHandlers}
                          onTap={() => onUnassignPassenger(pax.id)}
                        />
                      ))
                    ) : (
                      <Text style={[type.caption, { color: th.textFaint }]}>{t('gd.driverOnly')}</Text>
                    )}
                  </View>
                </View>
              );
            })}

            {/* Second driver slot shown when fewer than 2 drivers are selected */}
            {drivers.length < 2 && (
              <View
                ref={(el) => {
                  zoneRefs.current['driver-slot'] = el;
                }}
                collapsable={false}
                testID="convoy-driver-slot"
                style={[
                  styles.convoyCard,
                  styles.emptyDriverSlot,
                  {
                    backgroundColor: hoverKey === 'driver-slot' ? th.cardAlt : 'transparent',
                    borderColor: hoverKey === 'driver-slot' ? th.accent : th.border,
                  },
                ]}
              >
                <View style={[styles.slotCircle, { backgroundColor: th.cardAlt }]}>
                  <Icon name="plus" size={20} color={hoverKey === 'driver-slot' ? th.accent : th.textSoft} />
                </View>
                <Text style={[type.caption, font('bold'), { color: hoverKey === 'driver-slot' ? th.accent : th.textSoft, textAlign: 'center' }]}>
                  {t('gd.dropDriverSlot')}
                </Text>
              </View>
            )}
          </View>
        </View>
      )}

      {/* Wii Mii Crewmate Dock */}
      {dockCrew.length > 0 && (
        <View style={[styles.dock, { backgroundColor: th.cardAlt, borderColor: th.border }]}>
          <Text style={[type.caption, { color: th.textSoft, marginBottom: 6 }]}>
            {mode === 'regular' ? t('gd.dragToCar') : t('gd.assignPassengers')}
          </Text>
          <View style={styles.dockRow}>
            {dockCrew.map((p) => (
              <DraggableMii
                key={p.id}
                person={p}
                size={58}
                isDragging={draggingId === p.id}
                makeHandlers={makeMiiHandlers}
                onTap={() => {
                  // 1-tap accessibility fallback: seat into primary car (or promote to 2nd driver if convoy needs one).
                  platform.haptics.play('select');
                  if (mode === 'convoy' && drivers.length < 2) onAddDriver(p.id);
                  else if (primaryDriverId) onAssignPassenger(p.id, primaryDriverId);
                }}
              />
            ))}
          </View>
        </View>
      )}

      {/* Floating Wii Mii pickup overlay */}
      {draggingMii && (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.floatingMii,
            {
              transform: [
                { translateX: floatingX },
                { translateY: floatingY },
                { scale: dragScale },
                { rotate: combinedRotate },
              ],
            },
          ]}
        >
          <View style={styles.miiShadow} />
          <AvatarStill avatar={draggingMii.avatar ?? DEFAULT_AVATAR} size={72} />
          <View style={[styles.floatingTag, { backgroundColor: th.accent }]}>
            <Text numberOfLines={1} style={[type.caption, font('bold'), { color: th.onAccent }]}>
              {draggingMii.name}
            </Text>
          </View>
        </Animated.View>
      )}
    </View>
  );
}

function DraggableMii({
  person,
  size,
  compact,
  isDragging,
  makeHandlers,
  onTap,
}: {
  person: CrewParticipant;
  size: number;
  compact?: boolean;
  isDragging: boolean;
  makeHandlers: (id: string) => ReturnType<typeof PanResponder.create>;
  onTap: () => void;
}) {
  const th = useTheme();
  const pan = useMemo(() => makeHandlers(person.id), [makeHandlers, person.id]);
  return (
    <View
      {...pan.panHandlers}
      testID={`mii-${person.name}`}
      style={[styles.miiTile, compact && styles.miiTileCompact, isDragging && { opacity: 0.22 }]}
    >
      <Pressable onPress={onTap} style={styles.miiPress}>
        <AvatarStill avatar={person.avatar ?? DEFAULT_AVATAR} size={size} />
        <Text
          numberOfLines={1}
          style={[
            type.caption,
            font('semibold'),
            { color: th.text, maxWidth: compact ? 54 : 68, marginTop: compact ? -2 : 0 },
          ]}
        >
          {person.name}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: 10, position: 'relative' },
  regularWrap: { gap: 10 },
  driverPills: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  driverPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  carStageBox: {
    borderRadius: radius.xl,
    borderWidth: 2,
    overflow: 'hidden',
  },
  dropActive: {
    borderWidth: 2.5,
  },
  carBadge: {
    position: 'absolute',
    top: 10,
    left: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  seatedTray: {
    position: 'absolute',
    bottom: 8,
    left: 8,
    right: 8,
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 6,
  },
  convoyWrap: { gap: 8 },
  convoyHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    height: 34,
    position: 'relative',
  },
  addDriverPopup: {
    position: 'absolute',
    right: 0,
    top: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    zIndex: 20,
  },
  convoyGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  convoyCard: {
    flexGrow: 1,
    flexBasis: '46%',
    minWidth: 148,
    borderRadius: radius.l,
    borderWidth: 1.5,
    padding: 10,
    gap: 6,
    alignItems: 'center',
  },
  emptyDriverSlot: {
    borderStyle: 'dashed',
    justifyContent: 'center',
    minHeight: 162,
    gap: 8,
  },
  slotCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  convoyCardTop: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
  },
  convoyDriverLabel: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flex: 1,
  },
  removeBtn: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  miniTurntable: {
    width: 96,
    height: 92,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardPaxRow: {
    width: '100%',
    minHeight: 36,
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 4,
  },
  dock: {
    borderRadius: radius.l,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 10,
  },
  dockRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    justifyContent: 'flex-start',
  },
  miiTile: { alignItems: 'center', minWidth: 64 },
  miiTileCompact: { minWidth: 46 },
  miiPress: { alignItems: 'center' },
  floatingMii: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: 72,
    alignItems: 'center',
    zIndex: 999,
    elevation: 16,
  },
  miiShadow: {
    position: 'absolute',
    bottom: 18,
    width: 34,
    height: 8,
    borderRadius: 99,
    backgroundColor: 'rgba(0,0,0,0.22)',
  },
  floatingTag: {
    marginTop: -6,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radius.pill,
  },
});
