import { t } from '@crewmap/shared/i18n';
import type { NavSummary } from '@crewmap/shared/navigation';
import type { RiskyEventKind } from '@crewmap/shared/driving';
import { formatMinutes } from '@crewmap/shared/units';

/** Below this |deltaS| the drive was "on time". */
export const ON_TIME_S = 60;

/** "3 min faster" / "3 min slower" / "On time" and the tone to colour it with (deltaS > 0 = slower). */
export function deltaLine(deltaS: number): { text: string; tone: 'ok' | 'danger' | 'neutral' } {
  if (!Number.isFinite(deltaS) || Math.abs(deltaS) < ON_TIME_S) return { text: t('ns.onTime'), tone: 'neutral' };
  const d = formatMinutes(Math.abs(deltaS));
  return deltaS < 0 ? { text: t('ns.faster', { d }), tone: 'ok' } : { text: t('ns.slower', { d }), tone: 'danger' };
}

/** Non-zero event counts, most frequent first. */
export function eventRows(counts: NavSummary['eventCounts']): { kind: RiskyEventKind; n: number }[] {
  return Object.entries(counts)
    .filter((e): e is [RiskyEventKind, number] => typeof e[1] === 'number' && e[1] > 0)
    .map(([kind, n]) => ({ kind, n }))
    .sort((a, b) => b.n - a.n || a.kind.localeCompare(b.kind));
}

/** SVG paths for the speed-over-time chart; null when there is nothing to draw. */
export function chartPaths(
  chart: NavSummary['chart'],
  width: number,
  height: number,
  pad = 4,
): { speed: string; limit: string | null; maxKph: number } | null {
  const n = chart.t.length;
  if (n < 2 || width <= pad * 2 || height <= pad * 2) return null;
  const t0 = chart.t[0]!;
  const span = chart.t[n - 1]! - t0;
  if (span <= 0) return null;
  const peak = Math.max(20, ...chart.speedKph, ...(chart.limitKph ?? []).map((l) => l ?? 0));
  const maxKph = Math.ceil(peak / 20) * 20;
  const x = (tt: number) => (pad + ((tt - t0) / span) * (width - pad * 2)).toFixed(1);
  const y = (k: number) => (pad + (1 - Math.max(0, k) / maxKph) * (height - pad * 2)).toFixed(1);
  const speed = chart.t.map((tt, i) => `${i ? 'L' : 'M'}${x(tt)} ${y(chart.speedKph[i] ?? 0)}`).join(' ');
  let limit: string | null = null;
  if (chart.limitKph) {
    let pen = false;
    const parts: string[] = [];
    chart.t.forEach((tt, i) => {
      const l = chart.limitKph![i];
      if (l === null || l === undefined) {
        pen = false;
        return;
      }
      parts.push(`${pen ? 'L' : 'M'}${x(tt)} ${y(l)}`);
      pen = true;
    });
    limit = parts.length > 1 ? parts.join(' ') : null;
  }
  return { speed, limit, maxKph };
}
