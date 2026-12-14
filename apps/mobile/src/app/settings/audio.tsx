import { useEffect, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { platform } from '@crewmap/platform';
import { t, type Lang } from '@crewmap/shared/i18n';
import { engine } from '../../core/engine';
import { refreshVoices, speakTest } from '../../core/nav';
import { useApp } from '../../core/store';
import { afterTransition } from '../../ui/afterTransition';
import { KeyboardScroll, ScreenHeader, Segmented } from '../../ui/kit';
import { pageX, useLayoutMode } from '../../ui/layout';
import { Group, ListRow, SwitchRow } from '../../ui/screens-common/Layout';
import { palette, useTheme } from '../../ui/theme';

const LANGS: { key: Lang; label: string }[] = [
  { key: 'en', label: 'English' },
  { key: 'fr', label: 'Français' },
  { key: 'ru', label: 'Русский' },
];

export default function AudioAndLanguageSettings() {
  const insets = useSafeAreaInsets();
  const lay = useLayoutMode();
  const th = useTheme();
  const s = useApp((x) => x.settings);
  const set = (p: Parameters<typeof engine.saveSettings>[0]) => void engine.saveSettings(p);

  const voiceLang = s.voiceLang ?? s.lang;
  const [voiceMissing, setVoiceMissing] = useState(false);
  const [voiceNames, setVoiceNames] = useState<Partial<Record<Lang, string | null>>>({});

  useEffect(() => {
    let live = true;
    const checkVoices = () => {
      void platform.audio.voiceStatus(voiceLang).then((st) => live && setVoiceMissing(st === 'missing'));
      void Promise.all(LANGS.map(async (l) => [l.key, await platform.audio.voiceName(l.key)] as const)).then(
        (r) => live && setVoiceNames(Object.fromEntries(r)),
      );
      void refreshVoices().catch(() => undefined);
    };
    const cancel = afterTransition(() => {
      if (live) checkVoices();
    });
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active' && live) checkVoices();
    });
    return () => {
      live = false;
      cancel();
      sub.remove();
    };
  }, [voiceLang]);

  const setVoiceLang = async (v: Lang) => {
    set({ voiceLang: v === s.lang ? null : v });
    if ((await platform.audio.voiceStatus(v)) === 'missing') {
      const asked = await engine.kvFlag(`voiceAsked:${v}`);
      if (!asked) void platform.audio.installVoice();
    }
  };

  return (
    <KeyboardScroll
      style={{ backgroundColor: th.bg }}
      contentContainerStyle={{ ...pageX(lay), paddingTop: insets.top + 8, gap: 18, paddingBottom: insets.bottom + 32 }}
    >
      <ScreenHeader title={t('set.sub.audio')} />

      <Group title={t('set.language')}>
        <View style={styles.inset}>
          <Text style={[styles.inLabel, { color: th.textSoft }]}>{t('set.textLang')}</Text>
          <Segmented value={s.lang} onChange={(v) => set({ lang: v as Lang, voiceLang: s.voiceLang ?? s.lang })} options={LANGS} />
          <Text style={[styles.inLabel, { color: th.textSoft }]}>{t('set.voiceLang')}</Text>
          <Segmented value={s.voiceLang ?? s.lang} onChange={(v) => void setVoiceLang(v)} options={LANGS} />
          {(s.voiceLang ?? s.lang) === 'en' && (
            <>
              <Text style={[styles.inLabel, { color: th.textSoft }]}>{t('set.enVoiceStyle')}</Text>
              <Segmented
                value={s.enCustomVoice !== false ? 'custom' : 'system'}
                onChange={(v) => set({ enCustomVoice: v === 'custom' })}
                options={[
                  { key: 'custom', label: t('set.enVoiceCustom') },
                  { key: 'system', label: t('set.enVoiceSystem') },
                ]}
              />
            </>
          )}
          {voiceMissing && (
            <ListRow icon="download" tint={th.accent} label={t('set.voiceInstall')} onPress={() => void platform.audio.installVoice()} />
          )}
        </View>
        {LANGS.map((l) => (
          <ListRow key={l.key} icon="volume" tint={th.accent} label={l.label} value={voiceNames[l.key] ?? '—'} />
        ))}
        <SwitchRow icon="globe" label={t('set.namesOwnVoice')} value={s.namesOwnVoice} onChange={(v) => set({ namesOwnVoice: v })} />
        <ListRow testID="voice-test" icon="volume" tint={th.accent} label={t('set.testVoice')} onPress={() => void speakTest()} last />
      </Group>

      <Group>
        <SwitchRow icon="volume" tint={palette.pop} label={t('set.drivingSound')} value={s.drivingEmoteSound} onChange={(v) => set({ drivingEmoteSound: v })} />
        <SwitchRow icon="popup" tint={palette.pop} label={t('set.drivingPopups')} value={s.drivingEmotePopups} onChange={(v) => set({ drivingEmotePopups: v })} />
        <SwitchRow testID="set-walkie" icon="wave" tint={palette.pop} label={t('wk.setEnabled')} value={s.walkieEnabled} onChange={(v) => set({ walkieEnabled: v })} />
        {s.walkieEnabled && (
          <SwitchRow testID="set-walkie-autoplay" icon="volume" tint={palette.pop} label={t('wk.setAutoPlay')} value={s.walkieAutoPlay} onChange={(v) => set({ walkieAutoPlay: v })} />
        )}
        <SwitchRow
          testID="set-read-chat"
          icon="volume"
          tint={palette.pop}
          label={t('set.readChatAloud')}
          hint={s.voice !== 'on' ? t('set.needsVoiceAll') : undefined}
          value={s.readChatAloud}
          onChange={(v) => set({ readChatAloud: v })}
        />
        <SwitchRow testID="set-hide-previews" icon="lock" tint={palette.pop} label={t('set.hidePreviews')} value={s.hideChatPreviews} onChange={(v) => set({ hideChatPreviews: v })} last />
      </Group>

      <Group title={t('set.notifications')}>
        <SwitchRow icon="users" tint={palette.ok} label={t('set.moments')} value={s.moments} onChange={(v) => set({ moments: v })} last={!s.moments} />
        {s.moments && (
          <View style={styles.inset}>
            <Text style={[styles.inLabel, { color: th.textSoft }]}>{t('set.nearDistance')}</Text>
            <Segmented
              value={String(s.friendsNearM)}
              onChange={(v) => set({ friendsNearM: Number(v) })}
              options={['200', '500', '1000', '2000'].map((m) => ({
                key: m,
                label: Number(m) >= 1000 ? `${Number(m) / 1000} km` : `${m} m`,
              }))}
            />
          </View>
        )}
      </Group>
    </KeyboardScroll>
  );
}

const styles = StyleSheet.create({
  inset: { paddingHorizontal: 14, paddingVertical: 12, gap: 8 },
  inLabel: { fontSize: 13, fontWeight: '600' },
});
