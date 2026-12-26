import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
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
import { CHAT_MAX_CHARS, crewOfThread, peerSupports, shownStatus, type ChatStatus, type StoredChat } from '@crewmap/p2p';
import {
  DRIVING_SAFE,
  EMOTE_EMOJI,
  EMOTE_PRESETS,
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

const statusGlyph = (s: ChatStatus) => (s === 'delivered' ? '✓✓' : s === 'sent' ? '✓' : s === 'pending' ? '…' : '!');
const statusKey = (s: ChatStatus) => (s === 'delivered' ? 'chat.delivered' : s === 'sent' ? 'chat.sent' : s === 'pending' ? 'chat.sending' : 'chat.failed');
/** Within this distance of the bottom the list follows new messages; further up it stays put and shows a pill. */
const PIN_PX = 120;

/** One list row (memoised: presence ticks and unrelated rows never re-render it; D139). */
const ChatRow = memo(function ChatRow({
  item,
  index,
  prevTs,
  crewId,
  onEmote,
  onCopy,
}: {
  item: StackedChatItem<StoredChat>;
  index: number;
  prevTs: number | null;
  crewId: string | null;
  onEmote: (p: EmotePreset) => void;
  onCopy: (text: string) => void;
}) {
  const th = useTheme();
  const now = Date.now();
  const ts = item.kind === 'emote' ? item.first.t : item.msg.t;
  const showDay = prevTs === null || dayKey(ts) !== dayKey(prevTs);
  const nameOf = (from: string) => useApp.getState().allFriends[from]?.profile.name ?? '';
  let body: ReactNode;
  if (item.kind === 'emote') {
    const failedItems = item.items.filter((m) => m.mine && shownStatus(m, now) === 'failed');
    const last = shownStatus(item.last, now);
    body = (
      <View testID={`chat-msg-${index}`}>
        <EmoteChatBubble
          preset={item.preset}
          count={item.count}
          mine={item.last.mine}
          senderName={crewId && !item.last.mine ? nameOf(item.last.from) : undefined}
          timeText={clock(item.last.t)}
          statusText={item.last.mine ? ` ${statusGlyph(last)}` : ''}
          statusA11y={item.last.mine ? t(statusKey(last)) : undefined}
          failed={failedItems.length > 0}
          onPress={() => {
            if (failedItems.length > 0) for (const f of failedItems) void engine.chat.retry(f).catch(() => undefined);
            else onEmote(item.preset);
          }}
        />
      </View>
    );
  } else {
    const m = item.msg;
    const st = shownStatus(m, now);
    const failed = m.mine && st === 'failed';
    body = (
      <Pressable
        testID={`chat-msg-${index}`}
        onPress={failed ? () => void engine.chat.retry(m).catch(() => undefined) : undefined}
        onLongPress={!m.att && !decodeRideCard(m.text) ? () => onCopy(m.text) : undefined}
        style={[
          styles.bubble,
          m.mine ? { alignSelf: 'flex-end', backgroundColor: failed ? th.danger : th.accent, opacity: st === 'pending' ? 0.8 : 1 } : { alignSelf: 'flex-start', backgroundColor: th.card },
        ]}
      >
        {crewId && !m.mine && <Text style={[type.caption, font('bold'), { color: th.accent }]}>{nameOf(m.from)}</Text>}
        {m.att ? (
          <ChatAttachmentCard att={m.att} from={m.from} mine={m.mine} color={m.mine ? th.onAccent : th.text} soft={m.mine ? th.onAccent : th.textSoft} />
        ) : decodeRideCard(m.text) ? (
          <RideCardBubble text={m.text} color={m.mine ? th.onAccent : th.text} soft={m.mine ? th.onAccent : th.textSoft} />
        ) : (
          <Text style={[type.body, { color: m.mine ? th.onAccent : th.text }]}>{m.text}</Text>
        )}
        <Text
          accessibilityLabel={m.mine ? t(statusKey(st)) : undefined}
          style={[type.caption, { color: m.mine ? th.onAccent : th.textSoft, alignSelf: 'flex-end', opacity: 0.85 }]}
        >
          {failed ? `${t('chat.retry')} !` : `${clock(m.t)}${m.mine ? ` ${statusGlyph(st)}` : ''}`}
        </Text>
      </Pressable>
    );
  }
  return (
    <View style={{ gap: 8 }}>
      {showDay && (
        <View style={styles.dayWrap}>
          <Text style={[type.caption, font('semibold'), styles.dayPill, { backgroundColor: th.cardAlt, color: th.textSoft }]}>{dayLabel(ts)}</Text>
        </View>
      )}
      {body}
    </View>
  );
});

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
  const [loaded, setLoaded] = useState<'no' | 'yes' | 'failed'>('no');
  const [text, setText] = useState('');
  const [copiedBanner, setCopiedBanner] = useState(false);
  const [newCount, setNewCount] = useState(0);
  const list = useRef<FlatList<StackedChatItem<StoredChat>>>(null);
  const [kb, setKb] = useState(false);
  const first = useRef(true);
  /** Following the latest message (near the bottom, or I just sent). */
  const pinned = useRef(true);
  /** The user is dragging or flinging the list. */
  const dragging = useRef(false);
  const lastId = useRef<string | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rapidTapRef = useRef<{ preset: EmotePreset; count: number; at: number } | null>(null);

  const stacked = useMemo(() => stackChatMessages(msgs), [msgs]);
  const stackedRef = useRef(stacked);
  stackedRef.current = stacked;

  // Put driving-safe emotes first when the friend is actively driving so calm pings are right under the thumb.
  const orderedPresets = useMemo<readonly EmotePreset[]>(() => {
    if (!friendDriving) return EMOTE_PRESETS;
    const safeSet = new Set<EmotePreset>(DRIVING_SAFE);
    return [...DRIVING_SAFE, ...EMOTE_PRESETS.filter((p) => !safeSet.has(p))];
  }, [friendDriving]);

  const toBottom = useCallback((animated: boolean) => {
    pinned.current = true;
    setNewCount(0);
    list.current?.scrollToEnd({ animated });
  }, []);

  // Keyboard up: drop the nav-bar inset under the input (the keyboard covers it); keep the latest in view if following.
  useEffect(() => {
    const showEv = platform.os === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEv = platform.os === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const show = Keyboard.addListener(showEv, () => {
      setKb(true);
      if (pinned.current) requestAnimationFrame(() => list.current?.scrollToEnd({ animated: true }));
    });
    const hide = Keyboard.addListener(hideEv, () => setKb(false));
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
        // New messages from others while reading older ones: count them for the pill instead of jumping.
        const prevLast = lastId.current;
        const at = prevLast ? m.findIndex((x) => x.id === prevLast) : -1;
        if (!first.current && !pinned.current && at >= 0) {
          const fresh = m.slice(at + 1).filter((x) => !x.mine).length;
          if (fresh) setNewCount((c) => c + fresh);
        }
        lastId.current = m[m.length - 1]?.id ?? null;
        setMsgs(m);
        setLoaded('yes');
        if (m.some((x) => !x.mine && !x.read)) void engine.chat.markRead(id).catch(() => undefined);
      },
      () => live && setLoaded((x) => (x === 'yes' ? x : 'failed')),
    );
    return () => {
      live = false;
    };
  }, [id, rev]);

  const send = useCallback(
    (s: string) => {
      if (!s.trim() || blocked) return;
      setText('');
      // My own send always comes into view (a stacked emote does not change the content size).
      requestAnimationFrame(() => toBottom(true));
      platform.haptics.play('select');
      // The message shows at once (pending); a failed send stays in the thread with one-tap retry. Only a storage
      // failure (nothing saved) gives the text back.
      void engine.chat.send(id, s).catch(() => setText((cur) => cur || s));
    },
    [id, blocked, toBottom],
  );

  /**
   * An emote tapped in the chat: one message bubble + the live emote (sound/pop/notification) for each recipient,
   * sharing one id so nobody gets it twice (D139). Consecutive taps stack in place (`×1`, `×2`, ...).
   */
  const sendEmote = useCallback(
    (p: EmotePreset) => {
      if (blocked) return;
      const now = Date.now();
      const cur = stackedRef.current;
      const tail = cur[cur.length - 1];
      const baseCount = tail && tail.kind === 'emote' && tail.last.mine && tail.preset === p ? tail.count : 0;
      const prevTap = rapidTapRef.current;
      const nextCount = prevTap && prevTap.preset === p && now - prevTap.at < 15_000 ? Math.max(prevTap.count, baseCount) + 1 : baseCount + 1;
      rapidTapRef.current = { preset: p, count: nextCount, at: now };
      requestAnimationFrame(() => toBottom(true));
      engine.emotes.playSendPreview(p, nextCount);
      platform.haptics.play('bounce');
      void engine.chat.sendEmote(id, p).catch(() => undefined);
    },
    [blocked, id, toBottom],
  );

  const copyMessage = useCallback((body: string) => {
    void (async () => {
      const clip = await loadClipboard();
      if (!clip) return;
      await clip.setStringAsync(body).catch(() => undefined);
      platform.haptics.play('select');
      setCopiedBanner(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopiedBanner(false), 1600);
    })();
  }, []);

  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const near = contentSize.height - (contentOffset.y + layoutMeasurement.height) < PIN_PX;
    // Only the user's own scrolling unpins (a programmatic scrollToEnd passes through "far" while animating).
    if (near) pinned.current = true;
    else if (dragging.current) pinned.current = false;
    if (near) setNewCount((c) => (c ? 0 : c));
  }, []);

  const renderItem = useCallback(
    ({ item, index }: { item: StackedChatItem<StoredChat>; index: number }) => {
      const prev = index > 0 ? stackedRef.current[index - 1] : null;
      const prevTs = prev ? (prev.kind === 'emote' ? prev.first.t : prev.msg.t) : null;
      return <ChatRow item={item} index={index} prevTs={prevTs} crewId={crewId} onEmote={sendEmote} onCopy={copyMessage} />;
    },
    [crewId, sendEmote, copyMessage],
  );

  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: th.bg }}>
      <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 16 }}>
        <ScreenHeader title={title} />
      </View>
      <View style={{ flex: 1 }}>
      <FlatList
        ref={list}
        data={stacked}
        keyExtractor={(item) => item.key}
        contentContainerStyle={{ padding: 16, gap: 8, flexGrow: 1 }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        onScroll={onScroll}
        onScrollBeginDrag={() => {
          dragging.current = true;
        }}
        onMomentumScrollEnd={() => {
          dragging.current = false;
        }}
        onScrollEndDrag={(e) => {
          // No fling: the drag is over now; with a fling, onMomentumScrollEnd ends it.
          if (!e.nativeEvent.velocity || Math.abs(e.nativeEvent.velocity.y) < 0.05) dragging.current = false;
        }}
        scrollEventThrottle={100}
        initialNumToRender={20}
        windowSize={11}
        ListEmptyComponent={
          loaded === 'no' ? (
            <ActivityIndicator testID="chat-loading" color={th.accent} style={styles.emptyWrap} />
          ) : (
          <View style={styles.emptyWrap}>
            <Icon name="chat" size={32} color={th.textFaint} />
            <Text style={[type.small, { color: th.textSoft, textAlign: 'center' }]}>{t(loaded === 'failed' ? 'err.title' : 'chat.empty')}</Text>
          </View>
          )
        }
        onContentSizeChange={() => {
          // First load jumps straight to the latest message; later ones follow only while pinned to the bottom.
          if (first.current) list.current?.scrollToEnd({ animated: false });
          else if (pinned.current) list.current?.scrollToEnd({ animated: true });
          if (stacked.length) first.current = false;
        }}
        renderItem={renderItem}
      />
      {newCount > 0 && (
        <Pressable
          testID="chat-new-pill"
          accessibilityRole="button"
          onPress={() => toBottom(true)}
          hitSlop={8}
          style={[styles.newPill, { backgroundColor: th.accent }]}
        >
          <Text style={[type.caption, font('bold'), { color: th.onAccent }]}>{`${t('chat.newMsgs')} · ${newCount}`}</Text>
        </Pressable>
      )}
      </View>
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
          onPress={() => void engine.companions.shareRouteInChat(id, engine.chat).then((ok) => ok || Alert.alert(t('card.notAllowed')), () => Alert.alert(t('err.title')))}
          style={[styles.send, { backgroundColor: th.cardAlt }]}
        >
          <Icon name={navigating ? 'route' : 'pin'} size={22} color={th.text} />
        </Bouncy>
        <TextInput
          testID="chat-input"
          accessibilityLabel={t('chat.placeholder')}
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
  newPill: { position: 'absolute', alignSelf: 'center', bottom: 8, paddingHorizontal: 14, paddingVertical: 6, minHeight: 36, justifyContent: 'center', borderRadius: radius.pill },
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
