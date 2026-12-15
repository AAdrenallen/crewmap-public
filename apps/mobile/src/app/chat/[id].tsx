import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Animated,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { platform } from '@crewmap/platform';
import { CHAT_MAX_CHARS, crewOfThread, peerSupports, type StoredChat } from '@crewmap/p2p';
import {
  DRIVING_SAFE,
  EMOTE_EMOJI,
  EMOTE_PRESETS,
  encodeEmoteChat,
  stackChatMessages,
  type EmotePreset,
  type StackedChatItem,
} from '@crewmap/shared/emotes';
import { t } from '@crewmap/shared/i18n';
import { decodeRideCard } from '@crewmap/shared/driving';
import { RideCardBubble } from '../../ui/chat/RideCardBubble';
import { ChatAttachmentCard } from '../../ui/chat/ChatAttachmentCard';
import { loadClipboard } from '../../core/clipboardInvite';
import { engine } from '../../core/engine';
import { useApp } from '../../core/store';
import { Bouncy, Chip, Icon, ScreenHeader } from '../../ui/kit';
import { useBackClose } from '../../ui/useBackClose';
import { font, radius, type, useTheme } from '../../ui/theme';

const clock = (ts: number) => new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });

const dayKey = (ts: number) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

function dayLabel(ts: number): string {
  const now = new Date();
  const d = new Date(ts);
  const k = dayKey(ts);
  if (k === dayKey(now.getTime())) return t('chat.today');
  const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (k === dayKey(y.getTime())) return t('chat.yesterday');
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function EmoteChatBubble({
  preset,
  count,
  mine,
  senderName,
  timeText,
  statusText,
  statusA11y,
  failed,
  onPress,
}: {
  preset: EmotePreset;
  count: number;
  mine: boolean;
  senderName?: string;
  timeText: string;
  statusText: string;
  statusA11y?: string;
  failed: boolean;
  onPress: () => void;
}) {
  const th = useTheme();
  const pop = useRef(new Animated.Value(1)).current;
  const prevCount = useRef(count);

  useEffect(() => {
    if (count > prevCount.current) {
      pop.setValue(0.84);
      Animated.spring(pop, { toValue: 1, useNativeDriver: true, friction: 5, tension: 180 }).start();
    }
    prevCount.current = count;
  }, [count, pop]);

  // Subtle visual growth as the stack climbs (×1 → ×100) without blowing up the bubble layout.
  const emojiSize = Math.min(44, 30 + Math.floor(Math.log2(Math.max(1, count)) * 2.5));

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${t(`emote.${preset}`)} ×${count}, ${t('chat.tapToStack')}`}
      style={({ pressed }) => [
        styles.emoteBubble,
        mine
          ? { alignSelf: 'flex-end', backgroundColor: th.accentSoft, borderColor: failed ? th.danger : th.accent }
          : { alignSelf: 'flex-start', backgroundColor: th.card, borderColor: th.border },
        pressed && { opacity: 0.85 },
      ]}
    >
      {senderName ? (
        <Text style={[type.caption, font('bold'), { color: th.accent, marginBottom: 2 }]}>{senderName}</Text>
      ) : null}
      <View style={styles.emoteRow}>
        <Animated.Text style={{ fontSize: emojiSize, transform: [{ scale: pop }] }}>
          {EMOTE_EMOJI[preset]}
        </Animated.Text>
        <View style={styles.emoteMeta}>
          <Text style={[type.body, font('bold'), { color: th.text }]}>{t(`emote.${preset}`)}</Text>
          <View style={styles.emoteFooter}>
            <Animated.View
              style={[
                styles.stackBadge,
                { backgroundColor: mine ? th.accent : th.cardAlt, transform: [{ scale: pop }] },
              ]}
            >
              <Text testID={`emote-stack-count-${preset}`} style={[type.caption, font('bold'), { color: mine ? th.onAccent : th.accent }]}>
                ×{count}
              </Text>
            </Animated.View>
            <Text accessibilityLabel={statusA11y} style={[type.caption, { color: failed ? th.danger : th.textSoft }]}>
              {failed ? t('chat.retry') : `${timeText}${statusText}`}
            </Text>
          </View>
        </View>
      </View>
    </Pressable>
  );
}

/** Chat with one friend (`id` = deviceId) or a whole crew (`id` = `crew:<circleId>`). */
export default function ChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const th = useTheme();
  const router = useRouter();
  useBackClose(() => (router.canGoBack() ? router.back() : router.replace('/')));
  const rev = useApp((s) => s.chatRev);
  const crewId = crewOfThread(id);
  const title = useApp((s) => (crewId ? (s.crews.find((c) => c.id === crewId)?.name ?? t('chat.crew')) : (s.allFriends[id]?.profile.name ?? t('chat.title'))));
  const friendName = useApp((s) => s.allFriends[id]?.profile.name ?? '');
  const friendDriving = useApp((s) => {
    if (crewId) return false;
    const p = s.allFriends[id]?.presence;
    return !!p && p.act === 'automotive' && Date.now() - p.t < 5 * 60_000;
  });
  const navigating = useApp((s) => s.nav?.active === true);
  // 1:1: false = peer build has no chat; null = unknown (allow). Crew: members known not to support it.
  const blocked = useApp((s) => (!crewId && peerSupports(s.allFriends[id]?.presence, 'chat') === false));
  const cantReceive = useApp((s) => (crewId ? Object.values(s.allFriends).filter((f) => f.crews.includes(crewId) && peerSupports(f.presence, 'chat') === false).length : 0));
  const [msgs, setMsgs] = useState<StoredChat[]>([]);
  const [text, setText] = useState('');
  const [copiedBanner, setCopiedBanner] = useState(false);
  const list = useRef<FlatList<StackedChatItem<StoredChat>>>(null);
  const [kb, setKb] = useState(false);
  const first = useRef(true);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rapidTapRef = useRef<{ preset: EmotePreset; count: number; at: number } | null>(null);

  const stacked = useMemo(() => stackChatMessages(msgs), [msgs]);

  // Put driving-safe emotes first when the friend is actively driving so calm pings are right under the thumb.
  const orderedPresets = useMemo<readonly EmotePreset[]>(() => {
    if (!friendDriving) return EMOTE_PRESETS;
    const safeSet = new Set<EmotePreset>(DRIVING_SAFE);
    return [...DRIVING_SAFE, ...EMOTE_PRESETS.filter((p) => !safeSet.has(p))];
  }, [friendDriving]);

  // Keyboard up: drop the nav-bar inset under the input (the keyboard covers it) and keep the latest message in view.
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => {
      setKb(true);
      requestAnimationFrame(() => list.current?.scrollToEnd({ animated: true }));
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => setKb(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );

  useEffect(() => {
    useApp.getState().set({ chatOpen: id });
    return () => useApp.getState().set({ chatOpen: null });
  }, [id]);

  useEffect(() => {
    let live = true;
    void engine.chat.thread(id).then(
      (m) => {
        if (!live) return;
        setMsgs(m);
        if (m.some((x) => !x.mine && !x.read)) void engine.chat.markRead(id).catch(() => undefined);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [id, rev]);

  const send = useCallback(
    (s: string) => {
      if (!s.trim() || blocked) return;
      setText('');
      // Not sent at all (storage / network layer threw): give the text back rather than losing it.
      void engine.chat.send(id, s).catch(() => setText((cur) => cur || s));
    },
    [id, blocked],
  );

  /**
   * Unified emote-message send: fires the real live emote (sound/pop/map) AND posts an emote message in chat
   * so consecutive taps stack in place (`×1`, `×2`, `×3`, ..., `×100`) instead of disappearing or spamming.
   */
  const sendEmote = useCallback(
    (p: EmotePreset) => {
      if (blocked) return;
      const now = Date.now();
      const tail = stacked[stacked.length - 1];
      const baseCount = tail && tail.kind === 'emote' && tail.last.mine && tail.preset === p ? tail.count : 0;
      const prevTap = rapidTapRef.current;
      const nextCount =
        prevTap && prevTap.preset === p && now - prevTap.at < 15_000
          ? Math.max(prevTap.count, baseCount) + 1
          : baseCount + 1;
      rapidTapRef.current = { preset: p, count: nextCount, at: now };
      engine.emotes.playSendPreview(p, nextCount);
      platform.haptics.play('bounce');
      if (crewId) {
        const members = useApp.getState().crews.find((c) => c.id === crewId)?.memberIds ?? [];
        for (const mId of members) {
          if (mId !== engine.me.deviceId) void engine.emotes.send(mId, { preset: p }, { haptic: false }).catch(() => undefined);
        }
      } else {
        void engine.emotes.send(id, { preset: p }, { haptic: false }).catch(() => undefined);
      }
      void engine.chat.send(id, encodeEmoteChat(p, t(`emote.${p}`))).catch(() => undefined);
    },
    [blocked, crewId, id, stacked],
  );

  const copyMessage = useCallback(async (body: string) => {
    const clip = await loadClipboard();
    if (!clip) return;
    await clip.setStringAsync(body).catch(() => undefined);
    platform.haptics.play('select');
    setCopiedBanner(true);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopiedBanner(false), 1600);
  }, []);

  const status = (m: StoredChat) => (m.status === 'delivered' ? '✓✓' : m.status === 'sent' ? '✓' : '!');
  const statusLabel = (m: StoredChat) => t(m.status === 'delivered' ? 'chat.delivered' : m.status === 'sent' ? 'chat.sent' : 'chat.failed');

  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: th.bg }}>
      <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 16 }}>
        <ScreenHeader title={title} />
      </View>
      <FlatList
        ref={list}
        data={stacked}
        keyExtractor={(item) => item.key}
        contentContainerStyle={{ padding: 16, gap: 8, flexGrow: 1 }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        ListEmptyComponent={
          <View style={styles.emptyWrap}>
            <Icon name="chat" size={32} color={th.textFaint} />
            <Text style={[type.small, { color: th.textSoft, textAlign: 'center' }]}>{t('chat.empty')}</Text>
          </View>
        }
        onContentSizeChange={() => {
          // First load jumps straight to the latest message; new messages animate in.
          list.current?.scrollToEnd({ animated: !first.current });
          if (stacked.length) first.current = false;
        }}
        renderItem={({ item, index }) => {
          const ts = item.kind === 'emote' ? item.first.t : item.msg.t;
          const prev = index > 0 ? stacked[index - 1] : null;
          const prevTs = prev ? (prev.kind === 'emote' ? prev.first.t : prev.msg.t) : null;
          const showDay = prevTs === null || dayKey(ts) !== dayKey(prevTs);

          return (
            <View style={{ gap: 8 }}>
              {showDay && (
                <View style={styles.dayWrap}>
                  <Text style={[type.caption, font('semibold'), styles.dayPill, { backgroundColor: th.cardAlt, color: th.textSoft }]}>
                    {dayLabel(ts)}
                  </Text>
                </View>
              )}
              {item.kind === 'emote' ? (() => {
                const failedItems = item.items.filter((m) => m.mine && m.status === 'failed');
                return (
                <View testID={`chat-msg-${index}`}>
                  <EmoteChatBubble
                    preset={item.preset}
                    count={item.count}
                    mine={item.last.mine}
                    senderName={crewId && !item.last.mine ? (useApp.getState().allFriends[item.last.from]?.profile.name ?? '') : undefined}
                    timeText={clock(item.last.t)}
                    statusText={item.last.mine ? ` ${status(item.last)}` : ''}
                    statusA11y={item.last.mine ? statusLabel(item.last) : undefined}
                    failed={failedItems.length > 0}
                    onPress={() => {
                      if (failedItems.length > 0) {
                        for (const f of failedItems) void engine.chat.retry(f).catch(() => undefined);
                      } else {
                        sendEmote(item.preset);
                      }
                    }}
                  />
                </View>
                );
              })() : (
                <Pressable
                  testID={`chat-msg-${index}`}
                  onPress={
                    item.msg.mine && item.msg.status === 'failed'
                      ? () => void engine.chat.retry(item.msg).catch(() => undefined)
                      : undefined
                  }
                  onLongPress={
                    !item.msg.att && !decodeRideCard(item.msg.text)
                      ? () => void copyMessage(item.msg.text)
                      : undefined
                  }
                  style={[
                    styles.bubble,
                    item.msg.mine
                      ? { alignSelf: 'flex-end', backgroundColor: item.msg.status === 'failed' ? th.danger : th.accent }
                      : { alignSelf: 'flex-start', backgroundColor: th.card },
                  ]}
                >
                  {crewId && !item.msg.mine && (
                    <Text style={[type.caption, font('bold'), { color: th.accent }]}>
                      {useApp.getState().allFriends[item.msg.from]?.profile.name ?? ''}
                    </Text>
                  )}
                  {item.msg.att ? (
                    <ChatAttachmentCard
                      att={item.msg.att}
                      from={item.msg.from}
                      mine={item.msg.mine}
                      color={item.msg.mine ? th.onAccent : th.text}
                      soft={item.msg.mine ? th.onAccent : th.textSoft}
                    />
                  ) : decodeRideCard(item.msg.text) ? (
                    <RideCardBubble
                      text={item.msg.text}
                      color={item.msg.mine ? th.onAccent : th.text}
                      soft={item.msg.mine ? th.onAccent : th.textSoft}
                    />
                  ) : (
                    <Text style={[type.body, { color: item.msg.mine ? th.onAccent : th.text }]}>{item.msg.text}</Text>
                  )}
                  <Text
                    accessibilityLabel={item.msg.mine ? statusLabel(item.msg) : undefined}
                    style={[type.caption, { color: item.msg.mine ? th.onAccent : th.textSoft, alignSelf: 'flex-end', opacity: 0.85 }]}
                  >
                    {item.msg.mine && item.msg.status === 'failed'
                      ? `${t('chat.retry')} !`
                      : `${clock(item.msg.t)}${item.msg.mine ? ` ${status(item.msg)}` : ''}`}
                  </Text>
                </Pressable>
              )}
            </View>
          );
        }}
      />
      {copiedBanner && (
        <View style={[styles.copiedPill, { backgroundColor: th.card, borderColor: th.border }]}>
          <Text style={[type.caption, font('bold'), { color: th.text }]}>{t('chat.copied')}</Text>
        </View>
      )}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8, paddingHorizontal: 16, paddingVertical: 6 }} style={{ flexGrow: 0 }}>
        {orderedPresets.map((p) => (
          <Chip
            key={p}
            testID={`chat-quick-${p}`}
            label={`${EMOTE_EMOJI[p]} ${t(`emote.${p}`)}`}
            onPress={() => sendEmote(p)}
          />
        ))}
      </ScrollView>
      {blocked ? (
        <Text testID="chat-unsupported" style={[type.small, { color: th.textSoft, textAlign: 'center', padding: 16, paddingBottom: insets.bottom + 16 }]}>{t('chat.unsupported', { name: friendName })}</Text>
      ) : (
      <>
      {cantReceive > 0 && <Text testID="chat-partial" style={[type.caption, { color: th.textSoft, paddingHorizontal: 16 }]}>{t('chat.someCantReceive', { n: cantReceive })}</Text>}
      <View style={[styles.inputRow, { paddingBottom: (kb ? 0 : insets.bottom) + 8, borderTopColor: th.separator }]}>
        <Bouncy
          testID="chat-share-route"
          accessibilityRole="button"
          accessibilityLabel={t(navigating ? 'card.shareRoute' : 'card.sharePin')}
          onPress={() => void engine.companions.shareRouteInChat(id, engine.chat).then((ok) => ok || Alert.alert(t('card.notAllowed'))).catch(() => undefined)}
          style={[styles.send, { backgroundColor: th.cardAlt }]}
        >
          <Icon name={navigating ? 'route' : 'pin'} size={22} color={th.text} />
        </Bouncy>
        <TextInput
          testID="chat-input"
          value={text}
          onChangeText={setText}
          placeholder={t('chat.placeholder')}
          placeholderTextColor={th.textFaint}
          maxLength={CHAT_MAX_CHARS}
          multiline
          style={[type.body, styles.input, { color: th.text, backgroundColor: th.cardAlt }]}
        />
        <Bouncy testID="chat-send" accessibilityRole="button" accessibilityLabel={t('chat.send')} disabled={!text.trim()} onPress={() => send(text)} style={[styles.send, { backgroundColor: th.accent, opacity: text.trim() ? 1 : 0.4 }]}>
          <Icon name="send" size={22} color={th.onAccent} />
        </Bouncy>
      </View>
      </>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  emptyWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 48 },
  dayWrap: { alignItems: 'center', marginVertical: 4 },
  dayPill: { paddingHorizontal: 10, paddingVertical: 3, borderRadius: radius.pill, overflow: 'hidden' },
  bubble: { maxWidth: '80%', borderRadius: radius.l, paddingHorizontal: 14, paddingVertical: 8, gap: 2 },
  emoteBubble: {
    maxWidth: '84%',
    borderRadius: radius.xl,
    borderWidth: 1.5,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  emoteRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  emoteMeta: { gap: 4, flexShrink: 1 },
  emoteFooter: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stackBadge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.pill },
  copiedPill: {
    alignSelf: 'center',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 4,
  },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 10, paddingHorizontal: 12, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  input: { flex: 1, minHeight: 48, maxHeight: 120, borderRadius: 24, paddingHorizontal: 16, paddingVertical: 12 },
  send: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
});
