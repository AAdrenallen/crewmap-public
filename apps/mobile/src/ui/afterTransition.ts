/**
 * Defers non-urgent mount work (native IPC, SQLite queries, WebGL init) until after the first painted frame so
 * screen push transitions start immediately without stalling. Returns a cancel function for unmount cleanup.
 */
export function afterTransition(fn: () => void): () => void {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const raf = requestAnimationFrame(() => {
    if (cancelled) return;
    timer = setTimeout(() => {
      timer = null;
      if (!cancelled) fn();
    }, 0);
  });
  return () => {
    cancelled = true;
    cancelAnimationFrame(raf);
    if (timer !== null) clearTimeout(timer);
  };
}
