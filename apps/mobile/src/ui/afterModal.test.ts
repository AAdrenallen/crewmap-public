import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const os = vi.hoisted(() => ({ os: 'ios' }));
vi.mock('@crewmap/platform', () => ({ platform: os }));
import { afterModal, MODAL_GONE_MS } from './afterModal';

afterEach(() => vi.useRealTimers());

describe('afterModal', () => {
  it('waits on iOS until the modal is gone, runs at once on Android', () => {
    vi.useFakeTimers();
    const run = vi.fn();
    os.os = 'ios';
    afterModal(run);
    vi.advanceTimersByTime(MODAL_GONE_MS - 1);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledOnce();
    os.os = 'android';
    afterModal(run);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('every Modal turns with the phone (iPhones force portrait without it)', () => {
    const src = fileURLToPath(new URL('..', import.meta.url));
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx'));
    const bad = files.flatMap((f) =>
      [...readFileSync(join(src, f), 'utf8').matchAll(/<Modal\b[\s\S]*?(?=\n\s*<)/g)].filter((m) => !m[0].includes('supportedOrientations={MODAL_ORIENTATIONS}')).map(() => f),
    );
    expect(bad).toEqual([]);
  });
});
