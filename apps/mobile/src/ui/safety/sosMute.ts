import { Alert } from 'react-native';
import { t } from '@crewmap/shared/i18n';
import { pruneSosMutes, sosMuteFor, type SosMuteChoice } from '@crewmap/shared/safety';
import { engine } from '../../core/engine';
import { silenceSosAlarm } from '../../core/sos';
import { useApp } from '../../core/store';

/** Per-sender SOS mute (D80): muted SOS still arrives, silently. */
export function muteSos(sender: string, choice: SosMuteChoice): void {
  const now = Date.now();
  const mutes = pruneSosMutes(useApp.getState().settings.sosMutes, now);
  void engine.saveSettings({ sosMutes: { ...mutes, [sender]: sosMuteFor(choice, now) } });
  silenceSosAlarm(sender);
}

export function unmuteSos(sender: string): void {
  const mutes = pruneSosMutes(useApp.getState().settings.sosMutes, Date.now());
  delete mutes[sender];
  void engine.saveSettings({ sosMutes: mutes });
}

/** "Mute SOS from <name>": 1 h / 24 h / until I turn it back on; tap outside cancels. */
export function promptSosMute(sender: string, name: string): void {
  Alert.alert(
    t('sos.mute', { name }),
    undefined,
    [
      { text: t('sos.mute1h'), onPress: () => muteSos(sender, '1h') },
      { text: t('sos.mute24h'), onPress: () => muteSos(sender, '24h') },
      { text: t('sos.muteManual'), onPress: () => muteSos(sender, 'manual') },
      { text: t('common.cancel'), style: 'cancel' },
    ],
    { cancelable: true },
  );
}
