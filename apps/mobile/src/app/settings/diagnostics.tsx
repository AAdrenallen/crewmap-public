import { useState } from 'react';
import { ScrollView, Share, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { NATIVE_CAPS, platform, type NativeCap } from '@crewmap/platform';
import { t, type I18nKey } from '@crewmap/shared/i18n';
import { dayKey } from '@crewmap/shared/apiBudget';
import { formatAge } from '@crewmap/shared/units';
import { useApiBudget } from '../../core/apiBudget';
import type { Crews } from '../../core/crews';
import { engine } from '../../core/engine';
import { useApp } from '../../core/store';
import { clearErrors, errorsText, useErrorLog } from '../../core/errorLog';
import { Button, Card } from '../../ui/kit';
import { pageX, useLayoutMode } from '../../ui/layout';
import { ScreenHeader } from '../../ui/screens-common/Layout';
import { type, useTheme } from '../../ui/theme';
import { useActiveInterval } from '../../ui/useActiveInterval';

const CAP_LABEL: Record<NativeCap, I18nKey> = {
  linearAccel: 'diag.cap.linearAccel',
  netCallback: 'diag.cap.netCallback',
  wifiName: 'diag.cap.wifiName',
};

const readNet = () => (engine.crews as Crews | undefined)?.connectivity();

/** Scrubbed on-device error log: view, share, clear. Plus which D108 native capabilities this binary has. */
export default function Diagnostics() {
  const insets = useSafeAreaInsets();
  const lay = useLayoutMode();
  const th = useTheme();
  const [net, setNet] = useState(readNet);
  useActiveInterval(() => setNet(readNet()), 3_000);
  const entries = useErrorLog((s) => s.entries);
  const today = useApiBudget((s) => s.days.find((d) => d.day === dayKey(Date.now())));
  const caps = platform.os === 'android' ? (platform.caps?.() ?? null) : null;
  const health = useApp((s) => s.hazardHealth);
  const regie = __DEV__ ? engine.hazards?.pois.regie : undefined;
  const regieCount = regie?.count() ?? 0;
  const regieAt = regie?.asOf() ?? 0;
  const kinds = [
    ...new Set([...Object.keys(today?.used ?? {}), ...Object.keys(today?.saved ?? {})]),
  ] as string[];
  return (
    <ScrollView
      style={{ backgroundColor: th.bg }}
      contentContainerStyle={{
        ...pageX(lay),
        paddingTop: insets.top + 8,
        gap: 12,
        paddingBottom: insets.bottom + 30,
      }}
    >
      <ScreenHeader title={t('diag.title')} />
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button
          testID="diag-share"
          kind="secondary"
          label={t('diag.share')}
          onPress={() => void Share.share({ message: errorsText() || t('diag.empty') })}
        />
        <Button testID="diag-clear" kind="ghost" label={t('diag.clear')} onPress={clearErrors} />
      </View>
      {net?.started ? (
        <Card style={{ gap: 4 }}>
          <Text testID="diag-relays" style={[type.caption, { color: th.textFaint }]}>{`${t('diag.relays')} ${net.relaysUp}/${net.relaysTotal} · ${t('diag.queued')} ${net.queued}`}</Text>
          {net.relays.map((r) => (
            <Text key={r.url} style={[type.small, { color: r.up ? th.text : th.textSoft }]}>{`${r.up ? '●' : '○'} ${r.url.replace(/^wss?:\/\//, '')}`}</Text>
          ))}
        </Card>
      ) : null}
      {caps ? (
        <Card style={{ gap: 4 }}>
          <Text testID="diag-native" style={[type.caption, { color: th.textFaint }]}>
            {t('diag.native')}
          </Text>
          {NATIVE_CAPS.map((k) => (
            <Text
              key={k}
              testID={`diag-cap-${k}`}
              style={[type.small, { color: th.text }]}
            >{`${t(CAP_LABEL[k])}: ${t(caps[k] ? 'diag.capOn' : 'diag.capOff')}`}</Text>
          ))}
        </Card>
      ) : null}
      {kinds.length > 0 ? (
        <Card style={{ gap: 4 }}>
          <Text style={[type.caption, { color: th.textFaint }]}>{t('diag.api')}</Text>
          {kinds.map((k) => (
            <Text
              key={k}
              style={[type.small, { color: th.text }]}
            >{`${k}: ${(today?.used as Record<string, number> | undefined)?.[k] ?? 0} / ${(today?.saved as Record<string, number> | undefined)?.[k] ?? 0}`}</Text>
          ))}
        </Card>
      ) : null}
      {/* Feed health is a testing aid: dev builds only, never in preview/release APKs. */}
      {__DEV__ ? (
        <Card style={{ gap: 4 }}>
          <Text style={[type.caption, { color: th.textFaint }]}>{t('diag.feeds')}</Text>
          <Text
            testID="diag-regie"
            style={[type.small, { color: th.text }]}
          >{`regie: ${regieCount} · ${regieAt ? formatAge(regieAt, Date.now()) : '-'}`}</Text>
          {health.map((h) => (
            <Text
              key={h.source}
              testID={`diag-feed-${h.source}`}
              style={[type.small, { color: h.status === 'ok' ? th.text : th.textSoft }]}
            >
              {`${h.source}: ${h.status}${h.lastHttpStatus ? ` · HTTP ${h.lastHttpStatus}` : ''}${h.lastOkAt ? ` · ok ${formatAge(h.lastOkAt, Date.now())}` : ''}${h.lastError ? ` · ${h.lastError.slice(0, 120)}` : ''}`}
            </Text>
          ))}
        </Card>
      ) : null}
      {entries.length === 0 ? (
        <Text testID="diag-empty" style={[type.small, { color: th.textSoft }]}>
          {t('diag.empty')}
        </Text>
      ) : (
        [...entries].reverse().map((e, i) => (
          <Card key={`${e.t}-${i}`} style={{ gap: 4 }}>
            <Text
              style={[type.caption, { color: th.textFaint }]}
            >{`${new Date(e.t).toISOString().slice(0, 19)} · ${e.kind} · ${e.route ?? '-'}`}</Text>
            <Text style={[type.small, { color: th.text }]}>{e.msg}</Text>
            {e.stack ? <Text style={[type.caption, { color: th.textSoft }]}>{e.stack}</Text> : null}
          </Card>
        ))
      )}
    </ScrollView>
  );
}
