import { benchSupertonic, deleteSupertonicVoice, downloadSupertonicVoice } from '../core/supertonic';

const LINES = [
  { lang: 'en', text: 'Turn left.' },
  { lang: 'en', text: 'In 300 metres, turn left onto Yonge Street.' },
  { lang: 'en', text: 'In 300 metres, turn left onto Boulevard Saint-Laurent, then keep right to stay on Avenue du Mont-Royal toward Rue Sherbrooke.' },
] as const;

let busy = false;

/** See app/dev/voice.tsx. Each length runs three times: the first run of a length also pays for memory it later reuses. */
export async function runVoiceBench(action: string, ep: string | null, url: string | null): Promise<void> {
  const log = (r: Record<string, unknown>) => console.log(`CMVOICE ${JSON.stringify(r)}`);
  if (busy) return log({ error: 'already running' });
  busy = true;
  try {
    if (action === 'install') {
      await deleteSupertonicVoice(); // otherwise files of the pack already there count as downloaded
      const t = Date.now();
      const ok = await downloadSupertonicVoice((p) => log({ what: 'install', pct: Math.round(p * 100) }), url ?? undefined);
      log({ what: 'installed', ok, ms: Date.now() - t });
    } else {
      await benchSupertonic(LINES.flatMap((l) => [l, l, l]), log, ep ? [ep, 'cpu'] : null);
    }
  } finally {
    busy = false;
    log({ what: 'done' });
  }
}
