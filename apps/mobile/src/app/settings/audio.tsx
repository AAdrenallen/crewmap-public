import { useEffect, useState } from 'react';
import { AppState, View } from 'react-native';
import { platform } from '@crewmap/platform';
import { t, type Lang } from '@crewmap/shared/i18n';
import { engine } from '../../core/engine';
import { refreshVoices, speakTest } from '../../core/nav';
import { useApp } from '../../core/store';
import { deleteSupertonicVoice, downloadSupertonicVoice, supertonicOffers, supertonicUpToDate } from '../../core/supertonic';
import { afterTransition } from '../../ui/afterTransition';
import { LANGS } from '../../ui/langs';
import { ConfirmSheet } from '../../ui/ConfirmSheet';
import { useNotice } from '../../ui/useNotice';
import { ChoiceRow, Fold, Group, ListRow, Page, SwitchRow } from '../../ui/screens-common/Layout';

/** Everything the phone says (D152): how much, in which language and voice. */
export default function VoiceSettings() {
  const s = useApp((x) => x.settings);
  const set = (p: Parameters<typeof engine.saveSettings>[0]) => void engine.saveSettings(p);

  const voiceLang = s.voiceLang ?? s.lang;
  const hasCustom = voiceLang === 'en' || supertonicOffers(voiceLang);
  const custom = hasCustom && s.enCustomVoice !== false;
  const [voiceMissing, setVoiceMissing] = useState(false);
  const [voiceNames, setVoiceNames] = useState<Partial<Record<Lang, string | null>>>({});
  const [packReady, setPackReady] = useState(() => supertonicUpToDate());
  const [packPct, setPackPct] = useState<number | null>(null);

  const [packAsk, setPackAsk] = useState(false);
  const { notice, show, attempt } = useNotice();

  const togglePack = async () => {
    if (packPct !== null) return;
    if (packReady) return setPackAsk(true);
    setPackPct(0);
    const ok = await downloadSupertonicVoice((p) => setPackPct(Math.round(p * 100)));
    setPackPct(null);
    setPackReady(ok);
    if (!ok) show(t('set.enVoicePackFailed'), 'danger');
  };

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

  return (
    <View style={{ flex: 1 }}>
    <Page title={t('set.sub.audio')}>
      <Group>
        <ChoiceRow
          label={t('set.driving')}
          testIDPrefix="voice-mode-"
          value={s.voice}
          onChange={(v) => set({ voice: v })}
          options={[
            { key: 'on', label: t('nav.voiceOn') },
            { key: 'alerts', label: t('nav.voiceAlerts') },
            { key: 'off', label: t('nav.voiceOff') },
          ]}
        />
        <SwitchRow testID="set-read-chat" label={t('set.readChatAloud')} hint={s.voice !== 'on' ? t('set.needsVoiceAll') : undefined} value={s.readChatAloud} onChange={(v) => set({ readChatAloud: v })} />
      </Group>

      <Group>
        <ChoiceRow label={t('set.voiceLang')} testIDPrefix="custom-voice-lang-" value={voiceLang} onChange={(v: Lang) => set({ voiceLang: v })} options={LANGS} />
        {hasCustom && (
          <ChoiceRow
            label={t('set.enVoiceStyle')}
            testIDPrefix="custom-en-voice-"
            value={custom ? 'custom' : 'system'}
            onChange={(v) => set({ enCustomVoice: v === 'custom' })}
            options={[
              { key: 'custom', label: t('set.enVoiceCustom') },
              { key: 'system', label: t('set.enVoiceSystem') },
            ]}
          />
        )}
        {custom && (
          <ListRow
            testID="custom-voice-pack"
            label={t('set.enVoicePack')}
            value={packPct !== null ? t('set.enVoicePackBusy', { pct: packPct }) : t(packReady ? 'set.enVoicePackReady' : 'set.enVoicePackDownload')}
            onPress={() => void togglePack()}
          />
        )}
        <SwitchRow testID="set-names-voice" label={t('set.namesOwnVoice')} value={s.namesOwnVoice} onChange={(v) => set({ namesOwnVoice: v })} />
        <ListRow testID="voice-test" accent label={t('set.testVoice')} onPress={() => void speakTest()} />
      </Group>

      <Group>
        {voiceMissing && <ListRow testID="voice-install" accent label={t('set.voiceInstall')} onPress={() => void platform.audio.installVoice()} />}
        <Fold testID="voice-installed" label={t('set.voicesOnPhone')}>
          {LANGS.map((l) => (
            <ListRow key={l.key} label={l.label} value={voiceNames[l.key] ?? '—'} />
          ))}
        </Fold>
      </Group>
    </Page>
    <ConfirmSheet
      visible={packAsk}
      title={t('set.enVoicePackDelete')}
      confirmLabel={t('places.delete')}
      onCancel={() => setPackAsk(false)}
      onConfirm={() => {
        setPackAsk(false);
        void attempt(deleteSupertonicVoice).then((ok) => ok && setPackReady(false));
      }}
    />
    {notice}
    </View>
  );
}
