import { describe, expect, it } from 'vitest';
import { en } from './en';
import { fr } from './fr';
import { ru } from './ru';

const keys = (o: object) => Object.keys(o).sort();

describe('i18n key parity', () => {
  for (const [name, d] of [['fr', fr], ['ru', ru]] as const) {
    it(`${name} has exactly the keys of en`, () => {
      const e = new Set(keys(en));
      const l = new Set(keys(d));
      expect({ missing: [...e].filter((k) => !l.has(k)), extra: [...l].filter((k) => !e.has(k)) }).toEqual({ missing: [], extra: [] });
    });
    it(`${name} keeps the same {placeholders} as en`, () => {
      const ph = (s: string) => (s.match(/\{[a-z]+\}/g) ?? []).sort().join();
      const bad = keys(en).filter((k) => k in d && ph((en as Record<string, string>)[k]!) !== ph((d as Record<string, string>)[k]!));
      expect(bad).toEqual([]);
    });
  }

  // Recursive-learning guard: dynamic `t(\`prefix.\${id}\`)` keys must never be dropped by dead-key sweeps.
  it('retains all dynamically-referenced avatar, theme, and hazard-source keys', () => {
    const required = [
      'avatar.look',
      'avatar.car',
      'avatar.accent',
      'avatar.trim',
      'avatar.lens',
      'hz.src.anon',
      'set.themeElectric',
      'set.themeFrost',
      'set.themeEmber',
      'set.themePine',
      'set.themeMidnight',
      'set.themeFestive',
      'share.exact',
      'share.approx',
      'share.city',
      'share.hidden',
    ];
    for (const k of required) expect(k in en, `missing dynamic i18n key: ${k}`).toBe(true);
  });
});
