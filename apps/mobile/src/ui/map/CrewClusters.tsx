import { memo, useEffect, useMemo } from 'react';
import { AppState, FlatList, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { MarkerView } from '@rnmapbox/maps';
import { create } from 'zustand';
import { CLUSTER, centroid } from '@crewmap/shared/crewCluster';
import { pickGroupPose } from '@crewmap/shared/groupPoses';
import { t } from '@crewmap/shared/i18n';
import { useApp } from '../../core/store';
import { LiveRow } from '../home/FriendCard';
import { Icon } from '../kitIcons';
import { font, radius, type, useTheme } from '../theme';
import { AVATAR_VIEW, feetFrac } from '../../avatar3d/spriteFrame';
import { AvatarStill, POSE_SCALE, PosedSprite } from './Sprites';
import { layoutGroupScene, type GroupSceneMetrics } from './groupSceneLayout';
import { useMapBearing } from './mapBearing';

export interface CrewCluster {
  ids: string[];
  /** Everyone within CLUSTER.sameSpotM: drawn as an expressive multi-character freeze-frame scene. */
  same: boolean;
}

/**
 * Advances every time CrewMap opens or returns to the foreground so crewmates at the same spot strike a fresh
 * freeze-frame fun pose from the 600+ pose library each time you open to it!
 */
export const usePoseSeed = create<{ seed: number; next: () => void }>((set) => ({
  seed: Math.floor(Math.random() * 1_000_000) + 1,
  next: () => set((s) => ({ seed: (s.seed + 1) % 10_000_000 || 1 })),
}));

AppState.addEventListener('change', (st) => {
  if (st === 'active') usePoseSeed.getState().next();
});

const CHIP_H = 22;

/**
 * Expressive 3D freeze-frame group pose (supports both friends and `me` when together at the same spot!).
 * Adapts size smoothly to map zoom and orbits 360° in lockstep with the camera bearing so you can inspect
 * the freeze-frame from all sides!
 */
const GroupScene = memo(function GroupScene({ layout }: { layout: GroupSceneMetrics }) {
  const friends = useApp((s) => s.friends);
  const me = useApp((s) => s.me);
  return (
    <View style={{ width: layout.width, height: layout.height }}>
      {layout.members.map((m) => {
        const profile = friends[m.id]?.profile ?? (me?.deviceId === m.id ? me : null);
        if (!profile) return null;
        return (
          <View
            key={m.id}
            style={{
              position: 'absolute',
              left: m.left,
              top: m.top,
              transform: [{ rotate: `${m.slot.rot}deg` }],
            }}
          >
            <PosedSprite
              avatar={profile.avatar}
              frame={m.slot.frame}
              action={m.slot.action}
              heading={m.viewHeading}
              size={m.size}
            />
          </View>
        );
      })}
    </View>
  );
});

const SameSpotClusterMarker = memo(function SameSpotClusterMarker({
  c,
  coord,
  names,
  chipLabel,
  driving,
  onPress,
}: {
  c: CrewCluster;
  coord: number[];
  names: string;
  chipLabel: string;
  driving: boolean;
  onPress: (c: CrewCluster) => void;
}) {
  const seed = usePoseSeed((s) => s.seed);
  const bearing = useMapBearing((s) => s.bearing);
  const zoom = useMapBearing((s) => s.zoom);
  useEffect(() => {
    // Also pick a fresh freeze-frame when a new cluster mounts on the map.
    usePoseSeed.getState().next();
  }, []);
  const max = driving ? CLUSTER.sceneMaxDriving : CLUSTER.sceneMax;
  const scene = useMemo(() => pickGroupPose(c.ids.slice().sort().slice(0, max), seed), [c.ids, max, seed]);
  const layout = useMemo(
    () => layoutGroupScene(scene.pose.slots, scene.members, zoom, bearing, driving, POSE_SCALE),
    [scene, zoom, bearing, driving],
  );
  const anchor = useMemo(() => ({ x: 0.5, y: layout.groundY / (layout.height + CHIP_H) }), [layout.groundY, layout.height]);
  return (
    <MarkerView coordinate={coord} allowOverlap allowOverlapWithPuck anchor={anchor}>
      <View
        testID={`crew-cluster-${c.ids.length}`}
        accessible
        accessibilityRole="button"
        accessibilityLabel={names}
        onTouchEnd={() => onPress(c)}
        style={styles.wrap}
      >
        <GroupScene layout={layout} />
        <View style={styles.chipRow}>
          <Text style={styles.chipText} numberOfLines={1}>
            {chipLabel}
          </Text>
          <View style={[styles.countInline, driving && styles.countSmall]}>
            <Text style={styles.countText}>{c.ids.length}</Text>
          </View>
        </View>
      </View>
    </MarkerView>
  );
});

export const ClusterMarker = memo(function ClusterMarker({
  c,
  driving,
  onPress,
}: {
  c: CrewCluster;
  driving: boolean;
  onPress: (c: CrewCluster) => void;
}) {
  const friends = useApp((s) => s.friends);
  const me = useApp((s) => s.me);
  const includesMe = !!me && c.ids.includes(me.deviceId);
  const fix = useApp((s) => (includesMe ? s.fix : null));
  const coord = useMemo(() => {
    const pts = c.ids.flatMap((id) => {
      if (friends[id]?.presence) return [friends[id]!.presence!];
      if (me?.deviceId === id && fix) return [{ lat: fix.lat, lng: fix.lng }];
      return [];
    });
    const m = centroid(pts.length ? pts : [{ lat: 0, lng: 0 }]);
    return [m.lng, m.lat];
  }, [c.ids, friends, me?.deviceId, fix?.lat, fix?.lng]);
  const leadProfile = friends[c.ids[0]!]?.profile ?? (me?.deviceId === c.ids[0] ? me : null);
  const nameList = c.ids
    .map((id) => (me?.deviceId === id ? t('circle.you') : (friends[id]?.profile.name ?? '')))
    .filter(Boolean);
  const names = nameList.join(', ');
  const chipLabel = nameList.length <= 2 ? nameList.join(' & ') : `${nameList[0]} +${nameList.length - 1}`;

  if (c.same) {
    return <SameSpotClusterMarker c={c} coord={coord} names={names} chipLabel={chipLabel} driving={driving} onPress={onPress} />;
  }

  const stillSize = driving ? 44 : 56;
  const anchor = leadProfile
    ? { x: 0.5, y: (stillSize * feetFrac(AVATAR_VIEW)) / (stillSize + CHIP_H) }
    : { x: 0.5, y: 0.5 };

  return (
    <MarkerView coordinate={coord} allowOverlap allowOverlapWithPuck anchor={anchor}>
      <View
        testID={`crew-cluster-${c.ids.length}`}
        accessible
        accessibilityRole="button"
        accessibilityLabel={names}
        onTouchEnd={() => onPress(c)}
        style={styles.wrap}
      >
        {leadProfile ? <AvatarStill avatar={leadProfile.avatar} size={stillSize} /> : null}
        <View style={styles.chipRow}>
          <Text style={styles.chipText} numberOfLines={1}>
            {chipLabel}
          </Text>
          <View style={[styles.countInline, driving && styles.countSmall]}>
            <Text style={styles.countText}>{c.ids.length}</Text>
          </View>
        </View>
      </View>
    </MarkerView>
  );
});

/** Everyone in a cluster; tapping a friend opens their sheet, tapping yourself opens your avatar editor. */
export function ClusterSheet({
  ids,
  onClose,
  onOpen,
  onOpenSelf,
}: {
  ids: string[] | null;
  onClose: () => void;
  onOpen: (id: string) => void;
  onOpenSelf?: () => void;
}) {
  const th = useTheme();
  const me = useApp((s) => s.me);
  return (
    <Modal visible={ids !== null} transparent animationType="slide" statusBarTranslucent supportedOrientations={['portrait', 'landscape']} onRequestClose={onClose}>
      <Pressable accessibilityRole="button" accessibilityLabel={t('common.cancel')} style={styles.scrim} onPress={onClose} />
      <View style={styles.sheetWrap} pointerEvents="box-none">
        <View accessibilityViewIsModal style={[styles.sheet, { backgroundColor: th.card }]}>
          <FlatList
            testID="cluster-list"
            data={ids ?? []}
            keyExtractor={(id) => id}
            renderItem={({ item }) =>
              me && item === me.deviceId ? (
                <Pressable
                  testID={`cluster-row-${item}`}
                  onPress={() => {
                    onClose();
                    onOpenSelf?.();
                  }}
                  style={[styles.selfRow, { borderBottomColor: th.separator }]}
                >
                  <AvatarStill avatar={me.avatar} size={44} />
                  <Text style={[type.headline, font('bold'), { color: th.text, flex: 1 }]}>{`${me.name} (${t('circle.you')})`}</Text>
                  <Icon name="chevronRight" size={18} color={th.textSoft} />
                </Pressable>
              ) : (
                <View testID={`cluster-row-${item}`}>
                  <LiveRow id={item} onOpen={(f) => onOpen(f.profile.deviceId)} onActions={(f) => onOpen(f.profile.deviceId)} />
                </View>
              )
            }
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center' },
  chipRow: {
    height: CHIP_H,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(14,18,32,0.86)',
    borderRadius: 999,
    paddingLeft: 9,
    paddingRight: 5,
    paddingVertical: 2,
    maxWidth: 164,
  },
  chipText: { color: '#fff', fontSize: 12, fontWeight: '800', flexShrink: 1 },
  countInline: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    backgroundColor: '#5B6CFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  countSmall: { minWidth: 16, height: 16, borderRadius: 8 },
  countText: { color: '#fff', fontSize: 11, fontWeight: '800' },
  scrim: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheetWrap: { flex: 1, justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, maxHeight: '60%', paddingVertical: 12 },
  selfRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
});
