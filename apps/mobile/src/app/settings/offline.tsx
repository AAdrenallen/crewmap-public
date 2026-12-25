import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Camera, MapView, StyleImport } from '@rnmapbox/maps';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { t } from '@crewmap/shared/i18n';
import type { BBox } from '@crewmap/shared/geo';
import { boundsToBox, OFFLINE_MAPS, usedBytes, type OfflineRegion } from '@crewmap/shared/offline';
import { engine } from '../../core/engine';
import { onMapboxLoadingError } from '../../core/errorLog';
import { getLastCenter } from '../../core/lastCenter';
import { addRegion, checkRegion, deleteRegion, downloadNow, loadOffline, offlineRefusal, renameRegion, setOfflinePolicy, useOffline } from '../../core/offlineMaps';
import { useApp } from '../../core/store';
import { ConfirmSheet } from '../../ui/ConfirmSheet';
import { Button, Field, KeyboardScroll, ScreenHeader, Toast } from '../../ui/kit';
import { pageX, useLayoutMode } from '../../ui/layout';
import { MapMoodLayers, useMapAppearance } from '../../ui/map/CrewMapView';
import { ChoiceRow, Group, ListRow, SwitchRow } from '../../ui/screens-common/Layout';
import { type, useTheme } from '../../ui/theme';

const mb = (b: number) => Math.max(1, Math.round(b / 1e6));
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Offline map regions (D79): frame an area and save it; list, rename, refresh, delete; download policy and storage cap. */
export default function OfflineMaps() {
  const th = useTheme();
  const lay = useLayoutMode();
  const insets = useSafeAreaInsets();
  const look = useMapAppearance();
  const tokenRev = useApp((s) => s.mapboxTokenRev);
  const regions = useOffline((s) => s.regions);
  const policy = useOffline((s) => s.policy);
  const running = useOffline((s) => s.running);
  const keepRouteMaps = useApp((s) => s.settings.keepRouteMaps);
  const [wipeAsk, setWipeAsk] = useState(false);
  const [box, setBox] = useState<BBox | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [confirm, setConfirm] = useState<OfflineRegion | null>(null);
  const start = useMemo(() => {
    const f = useApp.getState().fix ?? getLastCenter();
    return f ? [f.lng, f.lat] : null;
  }, []);

  useEffect(() => void loadOffline(), []);

  // Re-checked when regions or the cap change, so the estimate never lies about what fits.
  const check = useMemo(() => (box ? checkRegion([box]) : null), [box, regions, policy]);
  const used = usedBytes(regions);

  const status = (r: OfflineRegion): string => {
    if (running?.id === r.id) return `${Math.floor(running.pct)} %`;
    if (r.completedAt != null) return `${mb(r.bytes)} MB · ${day(r.completedAt)}`;
    return t(policy.chargingOnly && !r.now ? 'offline.waitCharger' : 'offline.waitWifi');
  };

  const [toastMsg, setToastMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!toastMsg) return;
    const id = setTimeout(() => setToastMsg(null), 2600);
    return () => clearTimeout(id);
  }, [toastMsg]);

  const save = () => {
    if (!box) return;
    void addRegion('', 'area', [box]).then((c) => {
      setToastMsg(c.ok ? t('offline.queued') : offlineRefusal(c));
    });
  };

  return (
    <KeyboardScroll style={{ backgroundColor: th.bg }} contentContainerStyle={{ ...pageX(lay), paddingTop: insets.top + 8, gap: 12, paddingBottom: insets.bottom + 30 }}>
      <ScreenHeader title={t('offline.title')} />
      {toastMsg && <Toast message={toastMsg} icon="download" onPress={() => setToastMsg(null)} />}
      <View style={[styles.map, { borderColor: th.border }]}>
        <MapView
          key={tokenRev}
          style={{ flex: 1 }}
          styleURL={OFFLINE_MAPS.styleURL}
          scaleBarEnabled={false}
          compassEnabled={false}
          onMapLoadingError={onMapboxLoadingError}
          onMapIdle={(s) => setBox(boundsToBox(s.properties.bounds.ne, s.properties.bounds.sw))}
        >
          <StyleImport id="basemap" existing config={{ lightPreset: look.lightPreset, theme: look.basemapTheme }} />
          <MapMoodLayers appearance={look} />
          {start && <Camera defaultSettings={{ centerCoordinate: start, zoomLevel: 10 }} />}
        </MapView>
      </View>
      {check && (
        <Text testID="offline-estimate" style={[type.small, { color: check.ok ? th.textSoft : th.danger }]}>
          {check.ok ? t('offline.estimate', { mb: mb(check.estimate.bytes) }) : offlineRefusal(check)}
        </Text>
      )}
      <Button testID="offline-save-area" icon="download" label={t('offline.saveArea')} disabled={!check?.ok} onPress={save} />

      {regions.length > 0 && (
        <Group title={t('offline.used', { used: mb(used), cap: policy.storageMB })}>
          {regions.map((r, i) => (
            <View key={r.id}>
              <ListRow
                testID={`offline-region-${i}`}
                icon={r.kind === 'route' ? 'route' : 'pin'}
                label={r.name}
                value={status(r)}
                onPress={() => {
                  setOpen(open === r.id ? null : r.id);
                  setDraft(r.name);
                }}
              />
              {open === r.id && (
                <View style={styles.edit}>
                  <Field label={t('offline.name')} value={draft} onChangeText={setDraft} maxLength={40} onSubmitEditing={() => void renameRegion(r.id, draft)} onBlur={() => void renameRegion(r.id, draft)} />
                  <View style={styles.row}>
                    <View style={{ flex: 1 }}>
                      <Button testID="offline-now" kind="secondary" compact icon="download" label={t('offline.now')} disabled={running?.id === r.id} onPress={() => void downloadNow(r.id)} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Button testID="offline-delete" kind="secondary" compact icon="trash" label={t('offline.delete')} onPress={() => setConfirm(r)} />
                    </View>
                  </View>
                </View>
              )}
            </View>
          ))}
        </Group>
      )}

      <Group>
        <SwitchRow testID="set-keep-route-maps" label={t('set.keepRouteMaps')} value={keepRouteMaps} onChange={(v) => void engine.saveSettings({ keepRouteMaps: v })} />
        <SwitchRow testID="offline-charging" label={t('offline.chargingOnly')} value={policy.chargingOnly} onChange={(v) => void setOfflinePolicy({ chargingOnly: v })} />
        <ChoiceRow
          label={t('offline.limit')}
          testIDPrefix="offline-cap-"
          options={OFFLINE_MAPS.storageOptionsMB.map((v) => ({ key: String(v), label: v >= 1000 ? `${v / 1000} GB` : `${v} MB` }))}
          value={String(policy.storageMB)}
          onChange={(v) => void setOfflinePolicy({ storageMB: Number(v) })}
        />
        {regions.length > 0 && <ListRow testID="set-delete-saved-maps" danger label={t('set.deleteSavedMaps', { n: regions.length })} onPress={() => setWipeAsk(true)} />}
      </Group>

      <ConfirmSheet
        visible={wipeAsk}
        title={t('set.deleteSavedMaps', { n: regions.length })}
        confirmLabel={t('offline.delete')}
        onConfirm={() => {
          setWipeAsk(false);
          // One by one, not wipeOfflinePacks(): that one is for account deletion and does not save the emptied list.
          void (async () => {
            for (const r of regions) await deleteRegion(r.id);
          })();
        }}
        onCancel={() => setWipeAsk(false)}
      />
      <ConfirmSheet
        visible={!!confirm}
        title={t('offline.deleteQ', { name: confirm?.name ?? '' })}
        confirmLabel={t('offline.delete')}
        onConfirm={() => {
          if (confirm) void deleteRegion(confirm.id);
          setConfirm(null);
          setOpen(null);
        }}
        onCancel={() => setConfirm(null)}
      />
    </KeyboardScroll>
  );
}

const styles = StyleSheet.create({
  map: { height: 260, borderRadius: 16, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth },
  edit: { paddingHorizontal: 12, paddingBottom: 12, gap: 10 },
  row: { flexDirection: 'row', gap: 10 },
});
