import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { lang, t } from '@crewmap/shared/i18n';
import { formatDistance } from '@crewmap/shared/units';
import { findBestStop, goToStop, sayBestStop, stopName, type BestStopResult } from '../../core/bestStop';
import { useApp } from '../../core/store';
import { Bouncy, Icon } from '../kit';
import { elevation, hit, radius, space, type as typo, useTheme } from '../theme';

const CARD_MS = 12_000;

/** Driving quick action while navigating: speaks the best same-side fuel / EV stop ahead and offers a one-tap handoff. */
export function BestStopButton() {
  const th = useTheme();
  const mapPois = useApp((s) => s.settings.mapPois);
  const mapEv = useApp((s) => s.settings.mapEv);
  const [stop, setStop] = useState<BestStopResult | null>(null);
  useEffect(() => {
    if (!mapPois) {
      if (stop) setStop(null);
      return;
    }
    if (!stop) return;
    const timer = setTimeout(() => setStop(null), CARD_MS);
    return () => clearTimeout(timer);
  }, [stop, mapPois]);
  if (!mapPois) return null;

  const ask = (kind: 'fuel' | 'charging') => {
    const found = findBestStop(kind) ?? (kind === 'fuel' ? findBestStop('charging') : null);
    sayBestStop(found);
    setStop(found);
  };
  const price = stop?.c10 != null ? t('fuel.price', { price: (stop.c10 / 10).toFixed(1) }) : null;

  return (
    <View style={styles.wrap} pointerEvents="box-none">
      {stop && (
        <View style={[styles.card, { backgroundColor: th.card, borderColor: th.border }, elevation.high]}>
          <View style={styles.info}>
            <Text style={[typo.body, { color: th.text }]} numberOfLines={1}>
              {stopName(stop.poi)}
              {price ? ` · ${price}` : ''}
            </Text>
            <Text style={[typo.small, { color: th.textSoft }]} numberOfLines={1}>
              {formatDistance(stop.aheadM, lang())} · {t(stop.side === 'right' ? 'bestStop.right' : 'bestStop.left')}
            </Text>
          </View>
          <Bouncy
            testID="best-stop-go"
            accessibilityLabel={t('bestStop.go')}
            onPress={() => void goToStop(stop).then(() => setStop(null))}
            style={[styles.go, { backgroundColor: th.accent }]}
          >
            <Text style={[typo.body, { color: th.onAccent }]}>{t('bestStop.go')}</Text>
          </Bouncy>
        </View>
      )}
      <Bouncy
        testID="best-stop-btn"
        accessibilityLabel={t('bestStop.btn')}
        onPress={() => ask(mapEv ? 'charging' : 'fuel')}
        onLongPress={() => ask(mapEv ? 'fuel' : 'charging')}
        style={[styles.btn, { backgroundColor: th.card, borderColor: th.border }, elevation.high]}
      >
        <Icon name="store" size={20} color={th.text} />
        <Text style={[typo.small, { color: th.text }]} numberOfLines={1}>
          {t('bestStop.btn')}
        </Text>
      </Bouncy>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', gap: space(2) },
  btn: { minHeight: hit, borderRadius: radius.m, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: space(1.5), paddingHorizontal: space(3) },
  card: { borderRadius: radius.m, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: space(3), padding: space(2) },
  info: { flexShrink: 1 },
  go: { minHeight: hit, borderRadius: radius.m, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space(4) },
});
