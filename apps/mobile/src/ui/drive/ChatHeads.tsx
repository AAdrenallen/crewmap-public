import { useMemo, useRef } from 'react';
import { Animated, PanResponder, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useRouter } from 'expo-router';
import { CHAT_HEAD, chatHeadDockX, chatHeadDrop } from '@crewmap/shared/chatHead';
import { muteForRide } from '../../core/rideMutes';
import { useApp } from '../../core/store';
import { Icon } from '../kitIcons';
import { AvatarStill } from '../map/Sprites';

const MAX_HEADS = 3;
const TAP_SLOP = 8;

/**
 * Driving: incoming emotes collect into messenger-style chat heads (the sender's face, ×N badge) instead of small
 * popups. Tap opens the chat, drag to the bottom edge hides it this once, drag to the top edge hides that crewmate for
 * the rest of the ride. Heads stay until handled; a new emote only grows the badge.
 */
export function ChatHeads() {
  const emotes = useApp((s) => s.emotes);
  const senders = useMemo(() => {
    const n = new Map<string, number>();
    for (const e of emotes) n.set(e.from, (n.get(e.from) ?? 0) + (e.count ?? 1));
    return [...n.entries()].slice(0, MAX_HEADS);
  }, [emotes]);
  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {senders.map(([from, n], i) => (
        <Head key={from} from={from} count={n} slot={i} />
      ))}
    </View>
  );
}

function Head({ from, count, slot }: { from: string; count: number; slot: number }) {
  const router = useRouter();
  const screen = useWindowDimensions();
  const friend = useApp((s) => s.friends[from]);
  const name = friend?.profile.name ?? '';
  const pos = useRef(new Animated.ValueXY({ x: screen.width - CHAT_HEAD.sizeDp - CHAT_HEAD.marginDp, y: screen.height * 0.44 + slot * (CHAT_HEAD.sizeDp + 12) })).current;
  const cur = useRef({ x: 0, y: 0 });
  const start = useRef({ x: 0, y: 0 });
  const screenRef = useRef(screen);
  screenRef.current = screen;
  const fromRef = useRef(from);
  fromRef.current = from;

  const hide = (ride: boolean) => {
    if (ride) muteForRide(fromRef.current);
    useApp.getState().set({ emotes: useApp.getState().emotes.filter((e) => e.from !== fromRef.current) });
  };

  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          pos.stopAnimation((v) => {
            cur.current = v;
            start.current = v;
          });
        },
        onPanResponderMove: (_, g) => {
          const v = { x: start.current.x + g.dx, y: start.current.y + g.dy };
          cur.current = v;
          pos.setValue(v);
        },
        onPanResponderRelease: (_, g) => {
          if (Math.hypot(g.dx, g.dy) < TAP_SLOP) {
            router.push({ pathname: '/chat/[id]', params: { id: fromRef.current } });
            return;
          }
          const { width, height } = screenRef.current;
          const centre = { x: cur.current.x + CHAT_HEAD.sizeDp / 2, y: cur.current.y + CHAT_HEAD.sizeDp / 2 };
          const drop = chatHeadDrop(centre.y, height);
          if (drop !== 'dock') {
            hide(drop === 'hideRide');
            return;
          }
          Animated.spring(pos, { toValue: { x: chatHeadDockX(centre.x, width), y: cur.current.y }, useNativeDriver: false, friction: 7 }).start();
        },
      }),
    [pos, router],
  );

  return (
    <Animated.View
      {...pan.panHandlers}
      testID="emote-popup"
      accessibilityRole="button"
      accessibilityLabel={name}
      collapsable={false}
      style={[styles.head, { transform: pos.getTranslateTransform() }]}
    >
      {friend?.profile.avatar ? <AvatarStill avatar={friend.profile.avatar} size={CHAT_HEAD.sizeDp - 8} /> : name ? <Text style={styles.initial}>{name.slice(0, 1).toUpperCase()}</Text> : <Icon name="users" size={28} color="#C9D3E6" />}
      {count > 1 && (
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{count > 99 ? '99+' : count}</Text>
        </View>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  head: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: CHAT_HEAD.sizeDp,
    height: CHAT_HEAD.sizeDp,
    borderRadius: CHAT_HEAD.sizeDp / 2,
    backgroundColor: 'rgba(17,22,36,0.96)',
    borderWidth: 2,
    borderColor: '#FFC845',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'visible',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 10,
  },
  initial: { color: '#fff', fontSize: 26, fontWeight: '800' },
  badge: { position: 'absolute', top: -4, right: -4, minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 5, backgroundColor: '#E5484D', alignItems: 'center', justifyContent: 'center' },
  badgeText: { color: '#fff', fontSize: 12, fontWeight: '800' },
});
