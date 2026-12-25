import type { MediaBrowseItem } from '@crewmap/platform';
import { MUSIC } from '@crewmap/shared/music';

/** Playlists at the root and one level into its folders. Rejects when nothing could be read, so a failure never reads as "none". */
export async function browsePlaylists(browse: (parent: string | null) => Promise<MediaBrowseItem[]>): Promise<MediaBrowseItem[]> {
  const root = await browse(null);
  const out = root.filter((i) => i.kind === 'media' || i.kind === 'search');
  let failed: { e: unknown } | null = null;
  for (const f of root.filter((i) => i.browsable).slice(0, 4)) {
    if (out.length >= MUSIC.playlistsMax) break;
    try {
      const kids = await browse(f.id);
      out.push(...kids.filter((i) => !out.some((o) => o.id === i.id)));
    } catch (e) {
      failed = { e };
    }
  }
  if (failed && out.length === 0) throw failed.e;
  return out.slice(0, MUSIC.playlistsMax);
}
