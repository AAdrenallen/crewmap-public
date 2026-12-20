import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { customFromSummary, DEFAULT_SHARING, resolveShare, resolveShareChain, shareSummary, shareUserMode, type ShareUserMode, type SharingPolicy, type UserOverride } from '@crewmap/p2p';
import { t } from '@crewmap/shared/i18n';
import { engine } from '../../core/engine';
import { useApp } from '../../core/store';
import { Segmented } from '../kit';
import { palette } from '../theme';
import { Group, ListRow } from '../screens-common/Layout';
import { LOCATION_ICON, ShareFields, type ShareFlag } from './ShareFields';

/** Per-friend fields (UserOverride): places, emotes and chat stay crew-wide (D52). */
const FLAGS: ShareFlag[] = ['speed', 'battery', 'driveAlong', 'stats', 'trips', 'checkIn', 'rideCard'];

/**
 * "Share with {name}" (D56): follows crew/All Friends defaults (read-only summary of what they see now) or Custom
 * (a full per-friend override, highest priority over All Friends and crew policies). Back to default clears it.
 */
export function ShareUserRow({ friendId, name }: { friendId: string; name: string }) {
  const ov = useApp((s) => s.shareOverrides[friendId]);
  const allFriendsOv = useApp((s) => s.shareAllFriends);
  const crews = useApp((s) => s.crews);
  const sharing = useApp((s) => s.sharing);
  const mine = useMemo(() => crews.filter((c) => c.memberIds.includes(friendId)).map((c) => ({ id: c.id, pol: sharing[c.id] ?? DEFAULT_SHARING })), [crews, sharing, friendId]);
  const sum = shareSummary(mine, ov, allFriendsOv);
  const mode = shareUserMode(ov);
  const from = sum.fromAllFriends ? t('crew.allFriends') : crews.find((c) => c.id === sum.fromCrew)?.name;
  const baseModeLabel = allFriendsOv ? t('crew.allFriends') : t('share.sameAsCrew');
  const setMode = (m: ShareUserMode) => {
    if (m === mode) return;
    void engine.crews.setOverride(friendId, m === 'custom' ? customFromSummary(shareSummary(mine, null, allFriendsOv)) : {});
  };
  // Custom edits show the override over All Friends + the first shared crew; every field is pinned, so lower tiers stay shadowed.
  const shown: SharingPolicy = resolveShareChain(mine[0]?.pol ?? DEFAULT_SHARING, allFriendsOv, ov);
  const edit = (p: Partial<SharingPolicy>) => {
    const next: UserOverride = { ...ov };
    for (const [k, v] of Object.entries(p)) (next as Record<string, unknown>)[k] = v;
    // Hidden means hidden; leaving exact also clears driveAlong so downgrading to city/approx never leaks exact live GPS.
    if (p.location === 'hidden') {
      next.driveAlong = false;
      next.checkIn = false;
    } else if (p.location !== undefined && p.location !== 'exact' && p.driveAlong === undefined) {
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
        <View style={{ padding: 12 }}>
          <Segmented
            testIDPrefix="share-user-mode-"
            value={mode}
            onChange={setMode}
            options={[
              { key: 'crew', label: baseModeLabel },
              { key: 'custom', label: t('share.custom') },
            ]}
          />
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
