import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MAP_ENERGIES } from '@crewmap/hazards';
import { t, type Lang } from '@crewmap/shared/i18n';
import { PARKING } from '@crewmap/shared/parking';
import { FUEL_COST } from '@crewmap/shared/trips';
import { engine } from '../../core/engine';
import { ghostStop } from '../../core/ghost';
import { speakTest } from '../../core/nav';
import { deleteSupertonicVoice, downloadSupertonicVoice, supertonicAvailable } from '../../core/supertonic';
import { loadParking, setParkingPrefs, useParking } from '../../core/parking';
import { useApp, type MapCustomTone } from '../../core/store';
import { afterTransition } from '../../ui/afterTransition';
import { KeyboardScroll, ScreenHeader, Segmented } from '../../ui/kit';
import { pageX, useLayoutMode } from '../../ui/layout';
import { MAP_CUSTOM_LEVELS } from '../../ui/map/mapAppearance';
import { Group, ListRow, SwitchRow } from '../../ui/screens-common/Layout';
import { APP_THEMES, palette, useTheme } from '../../ui/theme';

const LANGS: { key: Lang; label: string }[] = [
  { key: 'en', label: 'English' },
  { key: 'fr', label: 'Français' },
  { key: 'ru', label: 'Русский' },
];

export default function MapSettings() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const lay = useLayoutMode();
  const th = useTheme();
  const s = useApp((x) => x.settings);
  const parking = useParking((x) => x.prefs);
  const set = (p: Parameters<typeof engine.saveSettings>[0]) => void engine.saveSettings(p);
  const [ready] = useState(true);
  const [voicePackReady, setVoicePackReady] = useState(() => supertonicAvailable());
  const [voicePackPct, setVoicePackPct] = useState<number | null>(null);

  const toggleVoicePack = async () => {
    if (voicePackPct !== null) return;
    if (voicePackReady) {
      await deleteSupertonicVoice();
      setVoicePackReady(false);
      return;
    }
    setVoicePackPct(0);
    const ok = await downloadSupertonicVoice((p) => setVoicePackPct(Math.round(p * 100)));
    setVoicePackPct(null);
    setVoicePackReady(ok);
  };

  useEffect(() => {
    const cancel = afterTransition(() => void loadParking().catch(() => undefined));
    return cancel;
  }, [ready]);

  return (
    <KeyboardScroll
      style={{ backgroundColor: th.bg }}
      contentContainerStyle={{ ...pageX(lay), paddingTop: insets.top + 8, gap: 18, paddingBottom: insets.bottom + 32 }}
    >
      <ScreenHeader title={t('set.sub.map')} />

      <Group>
        <ListRow testID="set-avatar" icon="user" tint={th.accent} label={t('onb.avatar')} onPress={() => router.push('/avatar')} />
        <ListRow
          testID="set-ride"
          icon="car"
          tint={th.accent}
          label={t('avatar.car')}
          onPress={() => router.push({ pathname: '/avatar', params: { tab: 'car' } })}
          last
        />
      </Group>

      <Group>
        <View style={styles.inset}>
          <Text style={[styles.inLabel, { color: th.textSoft }]}>{t('set.appTheme')}</Text>
          <View style={styles.themeGrid}>
            {APP_THEMES.map((item) => {
              const active = (s.appTheme ?? 'electric') === item.id;
              return (
                <Pressable
                  key={item.id}
                  testID={`app-theme-${item.id}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={t(item.labelKey)}
                  onPress={() => set({ appTheme: item.id })}
                  style={[
                    styles.themeCard,
                    {
                      backgroundColor: active ? th.accentSoft : th.cardAlt,
                      borderColor: active ? th.accent : th.border,
                    },
                  ]}
                >
                  <View style={[styles.themeSwatch, { borderColor: active ? th.accent : th.border }]}>
                    <View style={[styles.swatchBar, { backgroundColor: item.swatch[0] }]} />
                    <View style={[styles.swatchBar, { backgroundColor: item.swatch[1] }]} />
                    <View style={[styles.swatchBar, { backgroundColor: item.swatch[2] }]} />
                  </View>
                  <Text numberOfLines={1} style={[styles.themeLabel, { color: active ? th.accent : th.text }]}>
                    {t(item.labelKey)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      </Group>

      <Group title={t('set.language')}>
        <View style={styles.inset}>
          <Text style={[styles.inLabel, { color: th.textSoft }]}>{t('set.textLang')}</Text>
          <Segmented
            testIDPrefix="custom-text-lang-"
            value={s.lang}
            onChange={(v) => set({ lang: v as Lang, voiceLang: s.voiceLang ?? s.lang })}
            options={LANGS}
          />
          <Text style={[styles.inLabel, { color: th.textSoft, marginTop: 4 }]}>{t('set.voiceLang')}</Text>
          <Segmented
            testIDPrefix="custom-voice-lang-"
            value={s.voiceLang ?? s.lang}
            onChange={(v) => set({ voiceLang: v as Lang })}
            options={LANGS}
          />
          {(s.voiceLang ?? s.lang) === 'en' && (
            <>
              <Text style={[styles.inLabel, { color: th.textSoft, marginTop: 4 }]}>{t('set.enVoiceStyle')}</Text>
              <Segmented
                testIDPrefix="custom-en-voice-"
                value={s.enCustomVoice !== false ? 'custom' : 'system'}
                onChange={(v) => set({ enCustomVoice: v === 'custom' })}
                options={[
                  { key: 'custom', label: t('set.enVoiceCustom') },
                  { key: 'system', label: t('set.enVoiceSystem') },
                ]}
              />
            </>
          )}
        </View>
        {(s.voiceLang ?? s.lang) === 'en' && s.enCustomVoice !== false && (
          <ListRow
            testID="custom-voice-pack"
            icon={voicePackReady ? 'check' : 'download'}
            tint={voicePackReady ? palette.ok : th.accent}
            label={t('set.enVoicePack')}
            value={
              voicePackPct !== null
                ? t('set.enVoicePackBusy', { pct: voicePackPct })
                : t(voicePackReady ? 'set.enVoicePackReady' : 'set.enVoicePackDownload')
            }
            onPress={() => void toggleVoicePack()}
          />
        )}
        <ListRow testID="custom-voice-test" icon="volume" tint={th.accent} label={t('set.testVoice')} onPress={() => void speakTest()} last />
      </Group>

      <Group>
        <View style={styles.inset}>
          <Text style={[styles.inLabel, { color: th.textSoft }]}>{t('set.mapTheme')}</Text>
          <Segmented
            testIDPrefix="map-theme-"
            value={s.mapTheme ?? 'adaptive'}
            onChange={(v) => set({ mapTheme: v as typeof s.mapTheme })}
            options={[
              { key: 'adaptive', label: t('set.mapAdaptive') },
              { key: 'light', label: t('set.mapLight') },
              { key: 'dark', label: t('set.mapDark') },
              { key: 'custom', label: t('set.mapCustom') },
            ]}
          />
          {(s.mapTheme ?? 'adaptive') === 'custom' && (
            <View style={styles.customBox}>
              <Text style={[styles.inLabel, { color: th.textSoft }]}>{t('set.mapCustomLevel')}</Text>
              <View style={styles.levelRow}>
                {MAP_CUSTOM_LEVELS.map((lvl) => {
                  const active = (s.mapCustomLevel ?? 'dusk') === lvl.key;
                  return (
                    <Pressable
                      key={lvl.key}
                      testID={`map-level-${lvl.key}`}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => set({ mapCustomLevel: lvl.key })}
                      style={[
                        styles.levelChip,
                        {
                          backgroundColor: active ? th.accentSoft : th.card,
                          borderColor: active ? th.accent : th.border,
                        },
                      ]}
                    >
                      <View style={styles.swatch}>
                        <View style={[styles.swatchHalf, { backgroundColor: lvl.swatch[0] }]} />
                        <View style={[styles.swatchHalf, { backgroundColor: lvl.swatch[1] }]} />
                      </View>
                      <Text numberOfLines={1} style={[styles.levelLabel, { color: active ? th.accent : th.text }]}>
                        {t(lvl.labelKey)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <Text style={[styles.inLabel, { color: th.textSoft, marginTop: 4 }]}>{t('set.mapCustomTone')}</Text>
              <Segmented
                testIDPrefix="map-tone-"
                value={s.mapCustomTone ?? 'default'}
                onChange={(v) => set({ mapCustomTone: v as MapCustomTone })}
                options={[
                  { key: 'default', label: t('set.mapToneDefault') },
                  { key: 'faded', label: t('set.mapToneFaded') },
                  { key: 'monochrome', label: t('set.mapToneMono') },
                ]}
              />
            </View>
          )}
        </View>
        <ListRow testID="set-offline" icon="download" tint={th.accent} label={t('offline.title')} onPress={() => router.push('/settings/offline' as never)} />
        <SwitchRow testID="set-rain-radar" icon="globe" tint={th.accent} label={t('set.rainRadar')} value={s.rainRadar} onChange={(v) => set({ rainRadar: v })} />
        <SwitchRow testID="set-explore-map" icon="pin" tint={palette.pop} label={t('set.exploreMap')} value={s.exploreMap} onChange={(v) => set({ exploreMap: v })} />
        <SwitchRow
          icon="ghost"
          tint={th.accent}
          label={t('set.ghostRider')}
          value={s.ghostRider}
          onChange={(v) => {
            set({ ghostRider: v });
            if (!v) ghostStop();
          }}
          testID="setting-ghost-rider"
        />
        <SwitchRow testID="set-parking" icon="car" tint={th.accent} label={t('set.parking')} value={parking.enabled} onChange={(v) => void setParkingPrefs({ enabled: v })} last={!parking.enabled} />
        {parking.enabled && (
          <View style={styles.inset}>
            <Text style={[styles.inLabel, { color: th.textSoft }]}>{t('set.parkingForget')}</Text>
            <Segmented
              value={String(parking.forgetAfterH)}
              onChange={(v) => void setParkingPrefs({ forgetAfterH: Number(v) })}
              options={PARKING.forgetAfterOptionsH.map((h) => ({ key: String(h), label: h === 0 ? t('park.untilDrive') : t('park.hours', { n: h }) }))}
            />
          </View>
        )}
      </Group>

      <Group>
        <SwitchRow testID="set-map-pois" icon="flame" tint={palette.pop} label={t('set.mapPois')} value={s.mapPois} onChange={(v) => set({ mapPois: v })} last={!s.mapPois} />
        {s.mapPois && (
          <View style={styles.inset}>
            <Text style={[styles.inLabel, { color: th.textSoft }]}>{t('poi.fuel')}</Text>
            <Segmented
              testIDPrefix="fuel-grade-"
              value={s.mapEv ? 'electric' : s.fuelGrade}
              onChange={(v) => set(v === 'electric' ? { mapEv: true } : { mapEv: false, fuelGrade: v as typeof s.fuelGrade })}
              options={MAP_ENERGIES.map((g) => ({ key: g, label: t(`fuel.${g}`) }))}
            />
            {!s.mapEv && (
              <>
                <Text style={[styles.inLabel, { color: th.textSoft }]}>{t('set.fuelUse')}</Text>
                <Segmented
                  testIDPrefix="fuel-l100-"
                  value={String(s.fuelL100)}
                  onChange={(v) => set({ fuelL100: Number(v) })}
                  options={FUEL_COST.presets.map((n) => ({ key: String(n), label: n === 0 ? t('common.off') : String(n) }))}
                />
              </>
            )}
          </View>
        )}
      </Group>
    </KeyboardScroll>
  );
}

const styles = StyleSheet.create({
  inset: { paddingHorizontal: 14, paddingVertical: 12, gap: 8 },
  inLabel: { fontSize: 13, fontWeight: '600' },
  customBox: { gap: 8, paddingTop: 4 },
  levelRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  levelChip: { flexGrow: 1, minWidth: 60, alignItems: 'center', justifyContent: 'center', paddingVertical: 8, paddingHorizontal: 6, borderRadius: 12, borderWidth: 1.5, gap: 5 },
  swatch: { width: 22, height: 22, borderRadius: 11, overflow: 'hidden', flexDirection: 'column' },
  swatchHalf: { flex: 1 },
  levelLabel: { fontSize: 11, fontWeight: '700' },
  themeGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  themeCard: {
    flexBasis: '31%',
    flexGrow: 1,
    minWidth: 92,
    borderRadius: 14,
    borderWidth: 1.5,
    paddingVertical: 10,
    paddingHorizontal: 8,
    alignItems: 'center',
    gap: 6,
  },
  themeSwatch: {
    width: 38,
    height: 20,
    borderRadius: 10,
    overflow: 'hidden',
    flexDirection: 'row',
    borderWidth: 1,
  },
  swatchBar: { flex: 1 },
  themeLabel: { fontSize: 12, fontWeight: '700' },
});
