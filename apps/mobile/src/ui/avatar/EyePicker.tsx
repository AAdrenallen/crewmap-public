import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Path, RadialGradient, Stop } from 'react-native-svg';
import { EYE_FUN, EYE_NATURAL, EYE_SPECIALS, eyesDiffer, eyesOf, matchEyes, sameEye, withEye, type AvatarConfig, type EyePaint } from '@crewmap/shared/avatar';
import { t, type I18nKey } from '@crewmap/shared/i18n';
import { Bouncy, Chip } from '../kit';
import { space, type, useTheme } from '../theme';
import { ColorField } from './ColorPicker';
import { eyeSlices, eyeStops } from './avatarParts';

const S = 40;

/** Flat iris for a multicolour or glowing eye (no GL context per swatch). */
function IrisIcon({ paint, id }: { paint: EyePaint; id: string }) {
  const stops = eyeStops(paint);
  const slices = eyeSlices(paint);
  return (
    <Svg width={S} height={S} viewBox="-20 -20 40 40">
      <Defs>
        <RadialGradient id={`eye-${id}`} cx="50%" cy="50%" r="50%">
          {stops.map((c, i) => (
            <Stop key={i} offset={0.45 + (0.5 * i) / Math.max(1, stops.length - 1)} stopColor={c} />
          ))}
        </RadialGradient>
        <LinearGradient id={`eye-rim-${id}`} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#000000" stopOpacity={0.3} />
          <Stop offset="0.6" stopColor="#000000" stopOpacity={0} />
        </LinearGradient>
      </Defs>
      <Circle r={20} fill={`url(#eye-${id})`} />
      {slices.map((c, i) => {
        const at = (k: number) => `${(20 * Math.cos((k / slices.length) * 2 * Math.PI)).toFixed(2)} ${(20 * Math.sin((k / slices.length) * 2 * Math.PI)).toFixed(2)}`;
        return <Path key={i} d={`M0 0L${at(i)}A20 20 0 0 1 ${at(i + 1.04)}Z`} fill={c} />;
      })}
      <Circle r={20} fill={`url(#eye-rim-${id})`} />
      <Circle r={8.5} fill="#0B0A0C" />
      <Circle cx={-6} cy={-7} r={4} fill="#FFFFFF" />
      <Circle cx={6.5} cy={7} r={2} fill="#FFFFFF" />
    </Svg>
  );
}

function EyeColour({ value, onChange, testPrefix }: { value: EyePaint; onChange: (p: EyePaint) => void; testPrefix: string }) {
  const th = useTheme();
  return (
    <View style={{ gap: space(3) }}>
      <ColorField testPrefix={testPrefix} presets={PRESETS} value={value.fx ? '' : value.c} onChange={(c) => onChange({ c })} />
      <View style={styles.wrap}>
        {EYE_SPECIALS.map(({ id, c, fx }) => {
          const on = sameEye(value, { c, fx });
          return (
            <Bouncy key={id} testID={`${testPrefix}-fx-${id}`} haptic="select" accessibilityRole="button" accessibilityLabel={t(`eye.${id}` as I18nKey)} accessibilityState={{ selected: on }} onPress={() => onChange({ c, fx })} style={[styles.swatch, { borderColor: on ? th.accent : 'transparent' }]}>
              <IrisIcon id={`${testPrefix}-${id}`} paint={{ c, fx }} />
            </Bouncy>
          );
        })}
      </View>
    </View>
  );
}

const PRESETS = [...EYE_NATURAL, ...EYE_FUN];

/** Eye colours (D157): one colour for both, or a different one for the second eye. */
export function EyePicker({ value, onChange, testPrefix }: { value: AvatarConfig; onChange: (cfg: AvatarConfig) => void; testPrefix: string }) {
  const th = useTheme();
  const [first, other] = eyesOf(value);
  const differ = eyesDiffer(value);
  const [open, setOpen] = useState(false);
  const two = differ || open;
  const paint = (which: 'both' | 'first' | 'other', p: EyePaint) => {
    // Two matching colours in a row must not fold the second picker away mid-edit.
    if (two) setOpen(true);
    onChange(withEye(value, which, p));
  };
  return (
    <View style={{ gap: space(3) }}>
      <Text accessibilityRole="header" style={[type.caption, { color: th.textSoft }]}>{t(two ? 'avatar.eye1' : 'avatar.eyes')}</Text>
      <EyeColour testPrefix={`${testPrefix}-eye`} value={first} onChange={(p) => paint(two ? 'first' : 'both', p)} />
      <View style={styles.wrap}>
        <Chip
          testID={`${testPrefix}-eye-two`}
          label={t('avatar.eyesTwo')}
          active={two}
          onPress={() => {
            setOpen(!two);
            if (differ) onChange(matchEyes(value));
          }}
        />
      </View>
      {two && (
        <>
          <Text accessibilityRole="header" style={[type.caption, { color: th.textSoft }]}>{t('avatar.eye2')}</Text>
          <EyeColour testPrefix={`${testPrefix}-eye2`} value={other} onChange={(p) => paint('other', p)} />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space(2.5) },
  swatch: { width: 52, height: 52, borderRadius: 26, borderWidth: 3, alignItems: 'center', justifyContent: 'center' },
});
