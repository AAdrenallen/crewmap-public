import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { platform } from '@crewmap/platform';
import { KeyboardScroll, ScreenHeader, SectionLabel, Segmented } from '../kit';
import { pageX, useLayoutMode } from '../layout';
import { radius, space, type, useTheme } from '../theme';
import { Icon, type IconName } from './Icon';
import { rowsOf } from './rows';

export { EmptyState, ScreenHeader, SectionLabel } from '../kit';

/** A scrolling page: header, page margins and one gap between groups. */
export function Page({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  const th = useTheme();
  const lay = useLayoutMode();
  const insets = useSafeAreaInsets();
  return (
    <KeyboardScroll style={{ backgroundColor: th.bg }} contentContainerStyle={{ ...pageX(lay), paddingTop: insets.top + 8, gap: space(5), paddingBottom: insets.bottom + 32 }}>
      <ScreenHeader title={title} right={right} />
      {children}
    </KeyboardScroll>
  );
}

function Lines({ children }: { children: ReactNode }) {
  const th = useTheme();
  return rowsOf(children).map(({ key, row }, i) => (
    <View key={key}>
      {i > 0 && <View style={[styles.line, { backgroundColor: th.separator }]} />}
      {row}
    </View>
  ));
}

/** The one list style (D152): a plain card of rows, separated by hairlines. Rows never say whether they are last. */
export function Group({ title, children }: { title?: string; children: ReactNode }) {
  const th = useTheme();
  return (
    <View style={{ gap: space(2) }}>
      {title && <SectionLabel>{title}</SectionLabel>}
      <View style={[styles.group, { backgroundColor: th.card }]}>
        <Lines>{children}</Lines>
      </View>
    </View>
  );
}

/** One row. Icons are plain and quiet; colour is kept for `danger` and `accent` (a row that wants attention). */
export function ListRow({
  icon,
  label,
  value,
  onPress,
  right,
  danger,
  accent,
  disabled,
  expanded,
  checked,
  testID,
}: {
  icon?: IconName;
  label: string;
  value?: string;
  onPress?: () => void;
  right?: ReactNode;
  danger?: boolean;
  accent?: boolean;
  disabled?: boolean;
  expanded?: boolean;
  /** Set by `SwitchRow`: a screen reader says "switch, on" for the row. */
  checked?: boolean;
  testID?: string;
}) {
  const th = useTheme();
  const tone = danger ? th.danger : accent ? th.accent : null;
  // A row that only holds controls is not a control itself: as one accessible element it would hide them from VoiceOver.
  if (!onPress && right)
    return (
      <View testID={testID} style={[styles.row, { opacity: disabled ? 0.45 : 1 }]}>
        {icon && <Icon name={icon} color={tone ?? th.textSoft} size={22} />}
        <Text style={[type.body, styles.label, { color: tone ?? th.text }]}>{label}</Text>
        {!!value && (
          <Text style={[type.small, styles.value, { color: th.textSoft }]} numberOfLines={3}>
            {value}
          </Text>
        )}
        {right}
      </View>
    );
  return (
    <Pressable
      testID={testID}
      disabled={!onPress || disabled}
      accessibilityRole={checked !== undefined ? 'switch' : onPress ? 'button' : undefined}
      accessibilityLabel={value ? `${label}, ${value}` : label}
      accessibilityState={{ disabled: !!disabled, expanded, checked }}
      onPress={() => {
        platform.haptics.play('select');
        onPress?.();
      }}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? th.cardAlt : 'transparent', opacity: disabled ? 0.45 : 1 }]}
    >
      {icon && <Icon name={icon} color={tone ?? th.textSoft} size={22} />}
      <Text style={[type.body, styles.label, { color: tone ?? th.text }]}>{label}</Text>
      {!!value && (
        <Text style={[type.small, styles.value, { color: th.textSoft }]} numberOfLines={3}>
          {value}
        </Text>
      )}
      {right}
      {onPress && !right && !danger && <Icon name="chevronRight" color={th.textFaint} size={18} />}
    </Pressable>
  );
}

export function SwitchRow({ icon, label, hint, value, onChange, testID }: { icon?: IconName; label: string; hint?: string; value: boolean; onChange: (v: boolean) => void; testID?: string }) {
  const th = useTheme();
  return (
    <ListRow
      icon={icon}
      label={label}
      value={hint}
      checked={value}
      onPress={() => onChange(!value)}
      testID={testID}
      right={<Switch value={value} onValueChange={onChange} accessibilityLabel={label} trackColor={{ false: th.border, true: th.accent }} thumbColor="#FFFFFF" />}
    />
  );
}

/** A labelled block inside a `Group`: a picker, a field, a note. */
export function Block({ label, children }: { label?: string; children: ReactNode }) {
  const th = useTheme();
  return (
    <View style={styles.block}>
      {label && <Text style={[type.small, { color: th.textSoft }]}>{label}</Text>}
      {children}
    </View>
  );
}

/** A labelled choice inside a `Group`. */
export function ChoiceRow<T extends string>({ label, ...seg }: { label?: string; options: { key: T; label: string }[]; value: T; onChange: (v: T) => void; testIDPrefix?: string }) {
  return (
    <Block label={label}>
      <Segmented {...seg} />
    </Block>
  );
}

/** A row that opens the rows it holds in place: for detail most people never change. `value` sums up what is inside. */
export function Fold({ icon, label, value, testID, open: initial = false, children }: { icon?: IconName; label: string; value?: string; testID?: string; open?: boolean; children: ReactNode }) {
  const th = useTheme();
  const [open, setOpen] = useState(initial);
  return (
    <View>
      <ListRow
        expanded={open}
        testID={testID}
        icon={icon}
        label={label}
        value={value}
        onPress={() => setOpen((o) => !o)}
        right={
          <View style={open ? styles.up : undefined}>
            <Icon name="chevronDown" color={th.textFaint} size={18} />
          </View>
        }
      />
      {open && (
        <View style={{ backgroundColor: th.cardAlt }}>
          <Lines>{children}</Lines>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { borderRadius: radius.m, overflow: 'hidden' },
  line: { height: StyleSheet.hairlineWidth, marginLeft: space(4) },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 54, paddingHorizontal: space(4), paddingVertical: space(2), gap: space(3.5) },
  label: { flex: 1 },
  value: { maxWidth: '48%', textAlign: 'right' },
  block: { paddingHorizontal: space(4), paddingVertical: space(3), gap: space(2) },
  up: { transform: [{ rotate: '180deg' }] },
});
