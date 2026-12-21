import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { DEFAULT_SHARING, resolveShare, resolveShareChain, shareSummary, shareUserMode, type ShareUserMode, type SharingPolicy, type UserOverride } from '@crewmap/p2p';
import { t } from '@crewmap/shared/i18n';
import { engine } from '../../core/engine';
import { useApp } from '../../core/store';
import { Segmented } from '../kit';
import { palette, type, useTheme } from '../theme';
import { Group, ListRow } from '../screens-common/Layout';
import { LOCATION_ICON, ShareFields, type ShareFlag } from './ShareFields';

/** Per-friend fields (UserOverride): places, emotes and chat stay crew-wide (D52). */
const FLAGS: ShareFlag[] = ['speed', 'battery', 'driveAlong', 'stats', 'trips', 'checkIn', 'rideCard'];

/**
 * "Share with {name}" (D56): follows crew/All Friends defaults until a field is edited manually.
 * Only edited fields are stored in the per-friend override; everything else keeps inheriting.
 */
export function ShareUserRow({ friendId, name }: { friendId: string; name: string }) {
  const th = useTheme();
  const ov = useApp((s) => s.shareOverrides[friendId]);
  const allFriendsOv = useApp((s) => s.shareAllFriends);
  const crews = useApp((s) => s.crews);
  const sharing = useApp((s) => s.sharing);
  const mine = useMemo(() => crews.filter((c) => c.memberIds.includes(friendId)).map((c) => ({ id: c.id, pol: sharing[c.id] ?? DEFAULT_SHARING })), [crews, sharing, friendId]);
  const sum = shareSummary(mine, ov, allFriendsOv);
  const hasOv = shareUserMode(ov) === 'custom';
  const [editing, setEditing] = useState(false);
  const mode: ShareUserMode = hasOv || editing ? 'custom' : 'crew';
  const from = sum.fromAllFriends ? t('crew.allFriends') : crews.find((c) => c.id === sum.fromCrew)?.name;
  const baseModeLabel = allFriendsOv ? t('crew.allFriends') : t('share.sameAsCrew');
  const setMode = (m: ShareUserMode) => {
    if (m === 'custom') {
      // Do not pin any fields yet: inherit All Friends / crew until a specific field is changed.
      setEditing(true);
      return;
    }
    setEditing(false);
    if (hasOv) void engine.crews.setOverride(friendId, {});
  };
  const shown: SharingPolicy = resolveShareChain(mine[0]?.pol ?? DEFAULT_SHARING, allFriendsOv, ov);
  const edit = (p: Partial<SharingPolicy>) => {
    const next: UserOverride = { ...ov };
    for (const [k, v] of Object.entries(p)) (next as Record<string, unknown>)[k] = v;
    // Hidden means hidden; leaving exact clears driveAlong only if it would otherwise stay on and leak exact live GPS.
    if (p.location === 'hidden') {
      next.driveAlong = false;
      next.checkIn = false;
    } else if (p.location !== undefined && p.location !== 'exact' && p.driveAlong === undefined && shown.driveAlong) {
      next.driveAlong = false;
    } else if (p.location === 'exact' && shown.location === 'hidden') {
      // Back from hidden to exact: drive-along and check-in return to All Friends / crew choice.
      const base = resolveShare(mine[0]?.pol ?? DEFAULT_SHARING, allFriendsOv);
      next.driveAlong = base.driveAlong;
      next.checkIn = base.checkIn;
    }
    if (p.location !== undefined && p.location !== 'hidden' && shown.location === 'hidden') {
      const base = resolveShare(mine[0]?.pol ?? DEFAULT_SHARING, allFriendsOv);
      next.checkIn = base.checkIn;
    }
    void engine.crews.setOverride(friendId, next);
  };
  const on = (v: boolean) => t(v ? 'common.on' : 'common.off');

  return (
    <View testID={`share-user-${friendId}`} style={styles.box}>
      <Group title={t('share.with', { name })}>
        <View style={{ padding: 12, gap: 8 }}>
          <Segmented
            testIDPrefix="share-user-mode-"
            value={mode}
            onChange={setMode}
            options={[
              { key: 'crew', label: baseModeLabel },
              { key: 'custom', label: t('share.custom') },
            ]}
          />
          {mode === 'custom' && <Text style={[type.small, { color: th.textSoft }]}>{t('share.userHint')}</Text>}
        </View>
        {mode === 'crew' && (
          <>
            <ListRow
              testID="share-user-sum-location"
              icon={LOCATION_ICON[sum.location]}
              tint={sum.location === 'hidden' ? palette.grey : palette.brand}
              label={t(`share.${sum.location}`)}
              value={from}
            />
            {sum.tripOnly && sum.location !== 'hidden' && <ListRow testID="share-user-sum-tripOnly" icon="car" tint={palette.grey} label={t('share.tripOnly')} />}
            <ListRow testID="share-user-sum-speed" icon="speed" tint={palette.grey} label={t('share.speed')} value={on(sum.speed)} />
            <ListRow testID="share-user-sum-battery" icon="battery" tint={palette.grey} label={t('share.battery')} value={on(sum.battery)} />
            <ListRow testID="share-user-sum-stats" icon="trophy" tint={palette.grey} label={t('share.stats')} value={on(sum.stats)} />
            <ListRow testID="share-user-sum-checkIn" icon="shield" tint={palette.grey} label={t('checkIn.title')} value={on(sum.checkIn)} last />
          </>
        )}
      </Group>
      {mode === 'custom' && <ShareFields value={shown} flags={FLAGS} onChange={edit} title={name} idPrefix="share-user-" locPrefix="share-user-loc-" visPrefix="share-user-vis-" />}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: 16 },
});
