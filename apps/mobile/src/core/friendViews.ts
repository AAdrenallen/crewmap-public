import type { FriendView } from './store';

const same = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => k in y && Object.is(x[k], y[k]));
};

/** Equal field by field, one level into profile, presence and the crew list (their own nested objects are cached). */
const sameView = (a: FriendView, b: FriendView): boolean => {
  const keys = Object.keys(a) as (keyof FriendView)[];
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && same(a[k], b[k]));
};

/**
 * D160: views are rebuilt for everyone on each presence. Hands back the previous object of every friend that did not change
 * (and the previous record when nobody did), so memoised markers and rows re-render only for the friend that moved.
 */
export function keepUnchanged(prev: Record<string, FriendView>, next: Record<string, FriendView>): Record<string, FriendView> {
  const ids = Object.keys(next);
  const before = Object.keys(prev);
  let changed = ids.length !== before.length || ids.some((id, i) => id !== before[i]);
  const out: Record<string, FriendView> = {};
  for (const id of ids) {
    const [p, n] = [prev[id], next[id]!];
    out[id] = p && sameView(p, n) ? p : n;
    if (out[id] !== p) changed = true;
  }
  return changed ? out : prev;
}
