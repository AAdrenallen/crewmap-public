import { useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { MergedHazard } from '@crewmap/hazards';
import { lang, t, tIn } from '@crewmap/shared/i18n';
import { formatDistance } from '@crewmap/shared/units';
import { useCopilot } from '../../core/copilotGate';
import { engine } from '../../core/engine';
import { hazardAheadFreeDrive } from '../../core/freeDrive';
import { say, voiceLang } from '../../core/nav';
import { useApp } from '../../core/store';
import { Bouncy, Button, Icon } from '../kit';
import { elevation, font, radius, space, type, useTheme } from '../theme';
import type { Motion } from './driveUx';

/**
 * Free-Drive (no-destination) navigation mode:
 * - When the user is driving with CrewMap open and no route active, offers a 1-tap Free-Drive mode.
 * - While active, keeps the screen awake, projects & announces upcoming hazards ahead in the driver's
 *   heading cone, shows a compact destination bubble that grows into a full pill when stopped, and
 *   keeps Co-Pilot passenger tracking active so passengers can suggest destinations, music, or hazards.
 */
export function FreeDriveBar({ motion }: { motion: Motion }) {
  const th = useTheme();
  const router = useRouter();
  const driving = useApp((s) => s.driving);
  const navActive = useApp((s) => s.nav?.active === true);
  const freeDrive = useApp((s) => s.freeDrive);
  const hazardAlerts = useApp((s) => s.settings.hazardAlerts);
  const copilotRole = useCopilot((s) => s.role);
  const copilotPeerName = useCopilot((s) => s.peerName);
  // Primitive selector: avoids 1 Hz re-renders while cruising with no hazard ahead or unchanged display distance.
  const aheadKey = useApp((s) => {
    if (!s.freeDrive) return null;
    const a = hazardAheadFreeDrive(s.fix, s.hazards);
    if (!a) return null;
    return `${a.hazard.id}|${a.hazard.type}|${formatDistance(a.distanceM, lang())}|${formatDistance(a.distanceM, voiceLang())}`;
  });
  const [dismissed, setDismissed] = useState(false);
  const announcedRef = useRef<Set<string>>(new Set());
  const stopped = motion === 'stopped';
  const bubbleScale = useRef(new Animated.Value(stopped ? 1 : 0.92)).current;

  useEffect(() => {
    if (!freeDrive) return;
    Animated.spring(bubbleScale, {
      toValue: stopped ? 1.04 : 0.92,
      friction: 6,
      tension: 110,
      useNativeDriver: true,
    }).start();
  }, [freeDrive, stopped, bubbleScale]);

  const ahead = aheadKey
    ? (() => {
        const [id, hzType, uiDist, voiceDist] = aheadKey.split('|');
        return { id: id!, type: hzType as MergedHazard['type'], uiDist: uiDist!, voiceDist: voiceDist! };
      })()
    : null;

  useEffect(() => {
    if (!driving) {
      setDismissed(false);
      announcedRef.current.clear();
    }
  }, [driving]);

  // Speak each newly spotted hazard ahead once while in Free-Drive mode.
  useEffect(() => {
    if (!freeDrive || !hazardAlerts || !ahead) return;
    if (announcedRef.current.has(ahead.id)) return;
    announcedRef.current.add(ahead.id);
    if (announcedRef.current.size > 100) {
      const oldest = announcedRef.current.values().next().value;
      if (oldest) announcedRef.current.delete(oldest);
    }
    const vl = voiceLang();
    say(tIn(vl, 'hz.ahead', { type: tIn(vl, `hz.${ahead.type}`), dist: ahead.voiceDist }), 'alert');
  }, [freeDrive, hazardAlerts, ahead?.id, ahead?.type, ahead?.voiceDist]);

  if (navActive || !driving || copilotRole === 'passenger') return null;

  if (freeDrive) {
    const statusLine = ahead
      ? t('hz.ahead', { type: t(`hz.${ahead.type}`), dist: ahead.uiDist })
      : copilotRole === 'driver' && copilotPeerName
        ? `${t('freeDrive.active')} · ${copilotPeerName}`
        : t('freeDrive.active');

    return (
      <View
        testID="free-drive-banner"
        style={[styles.card, { backgroundColor: th.card, borderColor: ahead ? th.warn : th.accent }, elevation.mid]}
      >
        <View style={styles.row}>
          <Icon name={ahead ? 'warning' : 'route'} size={20} color={ahead ? th.warn : th.accent} />
          <View style={{ flex: 1 }}>
            <Text numberOfLines={1} style={[type.body, font('bold'), { color: th.text }]}>
              {statusLine}
            </Text>
          </View>
          <Animated.View style={{ transform: [{ scale: bubbleScale }] }}>
            <Bouncy
              testID="free-drive-dest"
              accessibilityRole="button"
              accessibilityLabel={t('freeDrive.addDest')}
              onPress={() => router.push('/search')}
              style={[
                stopped ? styles.destExpanded : styles.destCompact,
                { backgroundColor: stopped ? th.accent : th.cardAlt, borderColor: stopped ? th.accent : th.separator },
              ]}
            >
              <Icon name="pin" size={stopped ? 16 : 15} color={stopped ? th.onAccent : th.accent} />
              {stopped && (
                <Text numberOfLines={1} style={[type.caption, font('bold'), { color: th.onAccent }]}>
                  {t('freeDrive.addDest')}
                </Text>
              )}
            </Bouncy>
          </Animated.View>
          <Button
            testID="free-drive-end"
            compact
            kind="ghost"
            label={t('freeDrive.end')}
            onPress={() => {
              useApp.getState().set({ freeDrive: false });
              engine.tracking.setNavigating(false);
            }}
          />
        </View>
      </View>
    );
  }

  if (dismissed) return null;

  return (
    <View
      testID="free-drive-offer"
      style={[styles.card, { backgroundColor: th.glass, borderColor: th.separator }, elevation.mid]}
    >
      <View style={styles.row}>
        <Icon name="route" size={20} color={th.accent} />
        <View style={{ flex: 1 }}>
          <Text numberOfLines={1} style={[type.body, font('bold'), { color: th.text }]}>
            {t('freeDrive.offer')}
          </Text>
          <Text numberOfLines={2} style={[type.caption, { color: th.textSoft }]}>
            {t('freeDrive.offerSub')}
          </Text>
        </View>
        <Button
          testID="free-drive-start"
          compact
          label={t('freeDrive.start')}
          onPress={() => {
            useApp.getState().set({ freeDrive: true });
            engine.tracking.setNavigating(true);
          }}
        />
        <Bouncy
          testID="free-drive-dismiss"
          accessibilityRole="button"
          accessibilityLabel={t('common.cancel')}
          onPress={() => setDismissed(true)}
          style={[styles.close, { backgroundColor: th.cardAlt }]}
        >
          <Icon name="close" size={16} color={th.textSoft} />
        </Bouncy>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.l,
    borderWidth: 1,
    paddingHorizontal: space(3),
    paddingVertical: space(2.5),
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: space(2) },
  destCompact: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  destExpanded: {
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: space(3),
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space(1.5),
  },
  close: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
