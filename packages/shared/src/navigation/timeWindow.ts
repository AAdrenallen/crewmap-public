/**
 * Time windows for conditional road rules (D103): the OSM `opening_hours` / `maxspeed:conditional` subset that school
 * zones and "when flashing"-free limits use. Pure: the caller passes the clock. Unparseable input is treated as always
 * active (a missed school-zone warning is worse than a spurious one).
 */

/** School zones without a tagged window: school days, school months (northern hemisphere). */
export const SCHOOL_ZONE_DEFAULT = 'Sep-Jun Mo-Fr 07:00-17:00';

const DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

interface Rule {
  months: number[] | null;
  days: number[] | null;
  times: [number, number][] | null;
  off: boolean;
}

/** `Sep-Jun` / `Mo-Fr` / `Sa,Su` → indices into `names` (ranges wrap). Null when a part is not a name. */
function expand(tok: string, names: string[]): number[] | null {
  const out: number[] = [];
  for (const part of tok.split(',')) {
    const [a, b = a] = part.split('-');
    const i = names.indexOf(a!);
    const j = names.indexOf(b!);
    if (i < 0 || j < 0) return null;
    for (let k = i; ; k = (k + 1) % names.length) {
      out.push(k);
      if (k === j) break;
    }
  }
  return out;
}

function parseTimes(tok: string): [number, number][] | null {
  const out: [number, number][] = [];
  for (const part of tok.split(',')) {
    const m = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(part);
    if (!m) return null;
    const a = +m[1]! * 60 + +m[2]!;
    const b = +m[3]! * 60 + +m[4]!;
    if (a > 24 * 60 || b > 24 * 60 || +m[2]! > 59 || +m[4]! > 59) return null;
    out.push([a, b]);
  }
  return out;
}

function parseRule(src: string): Rule | null {
  const rule: Rule = { months: null, days: null, times: null, off: false };
  // Collapse comma-space (e.g. `Mo-Fr 07:00-09:00, 15:00-17:00`) before splitting whitespace tokens.
  const toks = src.trim().replace(/,\s+/g, ',').split(/\s+/).filter(Boolean);
  if (!toks.length) return null;
  for (const t of toks) {
    if (t === '24/7') continue;
    if (t === 'off' || t === 'closed' || t === 'no') rule.off = true;
    else if (t === 'open' || t === 'on') continue;
    else if (t.includes(':')) {
      const x = parseTimes(t);
      if (!x) return null;
      rule.times = [...(rule.times ?? []), ...x];
    } else {
      const m = expand(t, MONTHS);
      if (m) rule.months = [...(rule.months ?? []), ...m];
      else {
        const d = expand(t, DAYS);
        if (!d) return null;
        rule.days = [...(rule.days ?? []), ...d];
      }
    }
  }
  return rule;
}

/** Condition text of one maxspeed:conditional clause: `@ (Mo-Fr 07:00-17:00)` → `Mo-Fr 07:00-17:00`. */
function unwrap(cond: string): string {
  const at = cond.lastIndexOf('@');
  let s = at >= 0 ? cond.slice(at + 1) : cond;
  s = s.trim();
  if (s.startsWith('(') && s.endsWith(')')) s = s.slice(1, -1);
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Is the rule in force at `nowMs`? `cond` is an opening_hours subset (`Mo-Fr 07:00-17:00; Sep-Jun`, `Sa,Su off`) or a
 * conditional tag's `value @ (window)` part. `tzOffsetMin` is minutes east of UTC (default: the device's). Undefined,
 * empty or unparseable → true.
 */
export function isConditionalActive(cond: string | undefined, nowMs: number, tzOffsetMin?: number): boolean {
  if (!cond || !cond.trim()) return true;
  const src = unwrap(cond);
  if (!src) return true;
  const rules: Rule[] = [];
  for (const part of src.split(/[;]/)) {
    if (!part.trim()) continue;
    const r = parseRule(part);
    if (!r) return true;
    rules.push(r);
  }
  if (!rules.length) return true;
  const off = tzOffsetMin ?? -new Date(nowMs).getTimezoneOffset();
  const d = new Date(nowMs + off * 60_000);
  const month = d.getUTCMonth();
  const day = d.getUTCDay();
  const min = d.getUTCHours() * 60 + d.getUTCMinutes();
  // Rules combine like opening_hours: a later matching rule overrides; with no positive rule the default is "on".
  let state = !rules.some((r) => !r.off);
  for (const r of rules) {
    if (r.months && !r.months.includes(month)) continue;
    if (r.days && !r.days.includes(day)) continue;
    if (r.times && !r.times.some(([a, b]) => (a <= b ? min >= a && min < b : min >= a || min < b))) {
      continue;
    }
    state = !r.off;
  }
  return state;
}

/** `30 @ (Mo-Fr 07:00-17:00); 50 @ (Sa,Su off)` → the clauses. Plain values and junk give an empty list. */
export function parseConditionalMaxspeed(value: string | undefined): { kph: number; cond: string }[] {
  if (!value) return [];
  const out: { kph: number; cond: string }[] = [];
  for (const clause of value.split(/;(?![^(]*\))/)) {
    const m = /^\s*(\d+)(?:\s*(mph))?\s*@\s*(.+)$/.exec(clause);
    if (!m) continue;
    const kph = m[2] ? Math.round(+m[1]! * 1.609344) : +m[1]!;
    out.push({ kph, cond: unwrap(`@ ${m[3]}`) });
  }
  return out;
}

/** The conditional limit that holds at `nowMs`, or undefined. */
export function activeConditionalMaxspeed(value: string | undefined, nowMs: number, tzOffsetMin?: number): number | undefined {
  return parseConditionalMaxspeed(value).find((c) => isConditionalActive(c.cond, nowMs, tzOffsetMin))?.kph;
}

/** Minutes east of UTC at `nowMs` for the device's zone (what the app passes on every fix). */
export function deviceTzOffsetMin(nowMs: number): number {
  return -new Date(nowMs).getTimezoneOffset();
}
