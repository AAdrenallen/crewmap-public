import type { MediaBrowseItem } from '@crewmap/platform';
import { describe, expect, it } from 'vitest';
import { browsePlaylists } from './browsePlaylists';

const item = (id: string, over: Partial<MediaBrowseItem> = {}): MediaBrowseItem => ({ id, title: id, subtitle: null, art: null, kind: 'media', browsable: false, ...over });
const folder = (id: string) => item(id, { kind: 'folder', browsable: true });
const from = (tree: Record<string, MediaBrowseItem[] | Error>) => async (parent: string | null) => {
  const v = tree[parent ?? ''] ?? [];
  if (v instanceof Error) throw v;
  return v;
};

describe('browsePlaylists', () => {
  it('lists the root and one level of folders, each once', async () => {
    const got = await browsePlaylists(from({ '': [item('a'), folder('F')], F: [item('a'), item('b')] }));
    expect(got.map((i) => i.id)).toEqual(['a', 'b']);
  });

  it('a failed read is an error, never an empty list', async () => {
    await expect(browsePlaylists(from({ '': new Error('refused') }))).rejects.toThrow('refused');
    await expect(browsePlaylists(from({ '': [folder('F')], F: new Error('timeout') }))).rejects.toThrow('timeout');
  });

  it('no playlists is an empty list; one bad folder does not hide the others', async () => {
    expect(await browsePlaylists(from({}))).toEqual([]);
    const got = await browsePlaylists(from({ '': [folder('F'), folder('G')], F: new Error('x'), G: [item('g')] }));
    expect(got.map((i) => i.id)).toEqual(['g']);
  });
});
