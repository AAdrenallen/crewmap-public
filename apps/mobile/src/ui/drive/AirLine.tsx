import { StyleSheet, Text } from 'react-native';
import { AQHI, AQHI_CREDIT, formatAqhi } from '@crewmap/hazards';
import { t } from '@crewmap/shared/i18n';
import { engine } from '../../core/engine';
import { useCoarseFix } from '../useCoarseFix';

/** Air quality where the user is (D158), null when unknown or, on the closed card, not high. */
export function useAirText(open: boolean): { text: string; high: boolean } | null {
  const fix = useCoarseFix();
  const air = fix && engine.hazards ? engine.hazards.openData.airNear(fix, Date.now()) : null;
  if (!air || (!open && air.value < AQHI.highAt)) return null;
  const n = formatAqhi(air.value);
  const high = air.value >= AQHI.highAt;
  return { high, text: air.value > 10 ? t('wx.airVeryHigh', { n }) : high ? t('wx.airHigh', { n }) : t('wx.air', { n }) };
}

/** Line in the navigation weather card: always in the opened card, on the closed one only at high risk. */
export function AirLine({ air, open }: { air: ReturnType<typeof useAirText>; open: boolean }) {
  if (!air) return null;
  return (
    <>
      <Text testID="weather-air" style={[styles.line, air.high && styles.high]}>
        {air.text}
      </Text>
      {open ? <Text style={styles.credit}>{AQHI_CREDIT}</Text> : null}
    </>
  );
}

const styles = StyleSheet.create({
  line: { color: 'rgba(255,255,255,0.85)', fontSize: 13, fontWeight: '600' },
  high: { color: '#FBBF24' },
  credit: { color: 'rgba(255,255,255,0.6)', fontSize: 11 },
});
