import { describe, expect, it, vi } from 'vitest';
import { ViewerDemand } from './demand';
import type { Router } from './router';

describe('wake ping priority', () => {
  it('manual refresh wakes peers urgently, the open-app watch does not', () => {
    const wakePeers = vi.fn();
    const router = { on: vi.fn(), wakePeers, broadcast: vi.fn(async () => 'x') } as unknown as Router;
    const d = new ViewerDemand(router, () => ['a', 'b'], () => null);
    d.pingNow();
    expect(wakePeers).toHaveBeenLastCalledWith(['a', 'b'], 15_000, true);
    d.setForeground(true);
    const last = wakePeers.mock.calls.at(-1)!;
    expect(last[2]).toBeUndefined();
    d.setForeground(false);
  });
});
