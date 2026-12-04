import { Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { ChatAttachment } from '@crewmap/p2p';
import { t } from '@crewmap/shared/i18n';
import { formatClock } from '@crewmap/shared/units';
import { engine } from '../../core/engine';
import { useDriveAlong } from '../../core/companions';
import { Bouncy, Button, Icon } from '../kit';
import { font, type } from '../theme';

/** Route / location card in a chat bubble (D93): tap opens the route preview to it; a live route can be followed. */
export function ChatAttachmentCard({ att, from, mine, color, soft }: { att: ChatAttachment; from: string; mine: boolean; color: string; soft: string }) {
  const router = useRouter();
  const live = useDriveAlong((s) => !mine && att.k === 'route' && !!att.sid && s.etaIn[from]?.sid === att.sid);
  const name = att.k === 'route' ? att.dest : att.name || t('card.pin');
  const open = () => router.push({ pathname: '/route', params: { name, lat: String(att.lat), lng: String(att.lng) } });
  return (
    <View style={{ gap: 6 }}>
      <Bouncy testID={`chat-card-${att.k}`} accessibilityRole="button" accessibilityLabel={name} onPress={open} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Icon name={att.k === 'route' ? 'route' : 'pin'} size={22} color={color} />
        <View style={{ flexShrink: 1 }}>
          <Text style={[type.body, font('bold'), { color }]} numberOfLines={1}>
            {name}
          </Text>
          {att.k === 'route' && att.eta !== null && <Text style={[type.caption, { color: soft }]}>{t('card.eta', { time: formatClock(att.eta) })}</Text>}
        </View>
      </Bouncy>
      {live && (
        <Button
          testID="chat-card-follow"
          compact
          kind="secondary"
          label={t('card.follow')}
          onPress={() => {
            engine.companions.follow(from);
            router.replace('/');
          }}
        />
      )}
    </View>
  );
}
