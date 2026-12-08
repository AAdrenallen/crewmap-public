import { describe, expect, it } from 'vitest';
import { overlayText } from './overlayText';

const tr = (_k: 'nav.min', v: { n: number }) => `${v.n} min`;
const base = { speedKmh: 72, score: 90, me: { initials: 'AB', color: '#000' } };

describe('overlayText', () => {
  it('shows speed on top and the nearest friends with ETAs', () => {
    const t = overlayText(
      { ...base, friends: [{ name: 'Ana', color: '#f00', etaMin: 4 }, { name: 'Bo', color: '#0f0', etaMin: null }, { name: 'C', color: '', etaMin: 9 }, { name: 'D', color: '', etaMin: 12 }] },
      tr,
    );
    expect(t.title).toBe('72 km/h');
    expect(t.body).toBe('Ana 4 min · Bo · C 9 min');
  });

  it('puts the external app instruction and remaining time first, then speed and last emote', () => {
    const t = overlayText(
      { ...base, friends: [], lastEmote: { from: 'Ana', label: 'Honk' }, nav: { remainingMin: 12, arrival: '18:40', nextInstruction: 'Turn left' } },
      tr,
    );
    expect(t.title).toBe('Turn left · 12 min');
    expect(t.body).toBe('72 km/h\nAna: Honk');
  });
});
