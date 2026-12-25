import { describe, expect, it, vi } from 'vitest';
import { deliverBackup } from './backupFile';

const cached = () => ({ uri: 'file:///c/b.cmb', name: 'b.cmb', text: async () => 'sealed', delete: vi.fn() });
const never = () => Promise.reject(new Error('not on this system'));

describe('deliverBackup', () => {
  it('Android: writes the file into the picked folder, then drops the cache copy', async () => {
    const f = cached();
    const got: Record<string, string> = {};
    const pickFolder = async () => ({ createFile: (n: string) => ({ write: async (t: string) => void (got[n] = t), delete: () => undefined }) });
    expect(await deliverBackup(f, { ios: false, share: never, pickFolder })).toBe(true);
    expect(got).toEqual({ 'b.cmb': 'sealed' });
    expect(f.delete).toHaveBeenCalledOnce();
  });

  it('Android: backing out of the picker saves nothing, and no key may be shown', async () => {
    const f = cached();
    const pickFolder = () => Promise.reject(new Error('The file picker was cancelled by the user'));
    expect(await deliverBackup(f, { ios: false, share: never, pickFolder })).toBe(false);
  });

  it('Android: a failed write is an error and keeps the cache copy', async () => {
    const f = cached();
    const gone = vi.fn();
    const pickFolder = async () => ({ createFile: () => ({ write: () => Promise.reject(new Error('full')), delete: gone }) });
    await expect(deliverBackup(f, { ios: false, share: never, pickFolder })).rejects.toThrow('full');
    expect(gone).toHaveBeenCalledOnce();
    expect(f.delete).not.toHaveBeenCalled();
  });

  it('iOS: goes through the share sheet; dismissing it means nothing was saved', async () => {
    const share = vi.fn(async () => false);
    expect(await deliverBackup(cached(), { ios: true, share, pickFolder: never })).toBe(false);
    expect(share).toHaveBeenCalledWith('file:///c/b.cmb');
  });
});
