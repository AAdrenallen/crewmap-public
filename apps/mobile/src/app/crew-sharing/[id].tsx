import { useMemo, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  DEFAULT_SHARING,
  floorOverrideFromCrews,
  isAllFriendsCrew,
  resolveShare,
  type SharingPolicy,
  type UserOverride,
} from '@crewmap/p2p';
import { t } from '@crewmap/shared/i18n';
import { engine } from '../../core/engine';
import { useApp } from '../../core/store';
import { Segmented } from '../../ui/kit';
import { pageX, useLayoutMode } from '../../ui/layout';
import { palette, type, useTheme } from '../../ui/theme';
import { Group, ListRow, ScreenHeader } from '../../ui/screens-common/Layout';
import { ShareFields, type ShareFlag } from '../../ui/share/ShareFields';
import { ShareUserRow } from '../../ui/share/ShareUserRow';

const CREW_FLAGS: ShareFlag[] = ['speed', 'battery', 'stats', 'trips', 'places', 'emotes', 'chat', 'checkIn', 'rideCard'];
const ALL_FRIENDS_FLAGS: ShareFlag[] = ['speed', 'battery', 'driveAlong', 'stats', 'trips', 'checkIn', 'rideCard'];

/**
 * What THIS phone reveals to one crew (or to All Friends, overriding every crew policy), plus per-friend overrides
 * (highest precedence: individual override > All Friends > crew policy).
 */
export default function CrewSharing() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const isAll = isAllFriendsCrew(id);
  const insets = useSafeAreaInsets();
  const th = useTheme();
  const lay = useLayoutMode();
  const crews = useApp((s) => s.crews);
  const sharing = useApp((s) => s.sharing);
  const allFriendsOv = useApp((s) => s.shareAllFriends);
  const friends = useApp((s) => s.allFriends);
  const overrides = useApp((s) => s.shareOverrides);
  const crew = crews.find((c) => c.id === id);
  const pol = sharing[id] ?? DEFAULT_SHARING;
  const myId = engine.me.deviceId;
  const [open, setOpen] = useState<string | null>(null);

  const crewPolicies = useMemo(() => crews.map((c) => sharing[c.id] ?? DEFAULT_SHARING), [crews, sharing]);
  const [editingAll, setEditingAll] = useState(!!allFriendsOv);
  const allMode: 'crew' | 'override' = allFriendsOv || editingAll ? 'override' : 'crew';
  const allFloor = useMemo(() => floorOverrideFromCrews(crewPolicies), [crewPolicies]);
  const allShown: SharingPolicy = useMemo(() => resolveShare(resolveShare(DEFAULT_SHARING, allFloor), allFriendsOv), [allFloor, allFriendsOv]);

  const setCrew = (p: Partial<SharingPolicy>) => void engine.crews.setPolicy(id, p);
  const setAllMode = (m: 'crew' | 'override') => {
    if (m === 'override') {
      // Do not pin any fields yet: each crew's settings stay active until the user changes a specific field.
      setEditingAll(true);
      return;
    }
    setEditingAll(false);
    if (allFriendsOv) void engine.crews.setAllFriendsOverride(null);
  };
  const editAll = (p: Partial<SharingPolicy>) => {
    const next: UserOverride = { ...(allFriendsOv ?? {}) };
    for (const [k, v] of Object.entries(p)) (next as Record<string, unknown>)[k] = v;
    if (p.location === 'hidden') {
      next.driveAlong = false;
      next.checkIn = false;
    } else if (p.location !== undefined && p.location !== 'exact' && p.driveAlong === undefined && allShown.driveAlong) {
      // Leaving exact clears driveAlong only if it would otherwise stay on and leak exact live GPS.
      next.driveAlong = false;
    } else if (p.location === 'exact' && allShown.location === 'hidden') {
      next.driveAlong = allFloor.driveAlong;
      next.checkIn = allFloor.checkIn;
    }
    if (p.location !== undefined && p.location !== 'hidden' && allShown.location === 'hidden') {
      next.checkIn = allFloor.checkIn;
    }
    void engine.crews.setAllFriendsOverride(next);
  };

  const members = isAll
    ? Object.keys(friends).filter((m) => m !== myId)
    : (crew?.memberIds ?? []).filter((m) => m !== myId);

  return (
    <ScrollView style={{ backgroundColor: th.bg }} contentContainerStyle={{ ...pageX(lay), paddingTop: insets.top + 8, gap: 16, paddingBottom: insets.bottom + 30 }}>
      <ScreenHeader title={isAll ? t('crew.allFriends') : (crew?.name ?? t('crew.sees'))} />
      {isAll ? (
        <>
          <Text style={[type.small, { color: th.textSoft, paddingHorizontal: 4 }]}>{t('share.allFriendsHint')}</Text>
          <Group title={t('crew.allFriendsSees')}>
            <View style={{ padding: 12 }}>
              <Segmented
                testIDPrefix="all-friends-mode-"
                value={allMode}
                onChange={setAllMode}
                options={[
                  { key: 'crew', label: t('share.followCrews') },
                  { key: 'override', label: t('share.overrideAll') },
                ]}
              />
            </View>
          </Group>
          {allMode === 'override' && (
            <ShareFields
              value={allShown}
              flags={ALL_FRIENDS_FLAGS}
              onChange={editAll}
              title={t('crew.allFriendsSees')}
              idPrefix="all-friends-"
              locPrefix="all-friends-loc-"
              visPrefix="all-friends-vis-"
            />
          )}
        </>
      ) : (
        <ShareFields value={pol} flags={CREW_FLAGS} onChange={setCrew} />
      )}
      {members.length > 0 && (
        <Group title={t('crew.members')} index={3}>
          {members.map((m, i) => {
            const name = friends[m]?.profile.name ?? '';
            const hasIndividual = !!overrides[m];
            return (
              <View key={m}>
                <ListRow
                  testID={`share-user-open-${i}`}
                  icon={hasIndividual ? 'sliders' : 'user'}
                  tint={hasIndividual ? palette.brand : palette.grey}
                  label={name}
                  value={hasIndividual ? t('share.custom') : allFriendsOv ? t('crew.allFriends') : undefined}
                  onPress={() => setOpen(open === m ? null : m)}
                  last={i === members.length - 1}
                />
              </View>
            );
          })}
        </Group>
      )}
      {open && members.includes(open) && <ShareUserRow friendId={open} name={friends[open]?.profile.name ?? ''} />}
    </ScrollView>
  );
}
