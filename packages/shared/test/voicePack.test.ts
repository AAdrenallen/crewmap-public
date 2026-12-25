import { describe, expect, it } from 'vitest';
import { LATEST_VOICE_PACK, packText, saysName, VOICE_PACKS } from '../src/voicePack';

describe('packText', () => {
  it('keeps the first pack exactly as it was: respelled, no accents', () => {
    expect(packText('Turn left onto Rue Cartier', 'en', 'respelled')).toBe('<en>Turn left onto Roo Cart-yay.</en>');
    expect(packText('In 200 m, Café Zoé/Main', 'en', 'respelled')).toBe('<en>In 200 m, Cafe Zoe Main.</en>');
  });
  it('gives a taught pack the displayed text with accents as separate marks (tools/voice/distill/supertonic.py tag())', () => {
    expect(packText('Turn left onto Ch. de la Côte-des-Neiges', 'en', 'shown')).toBe('<en>Turn left onto Ch. de la Co\u0302te-des-Neiges.</en>');
    expect(packText('Поверните на улицу Королёва', 'ru', 'shown')).toBe('<ru>Поверните на улицу Королe\u0308ва.</ru>'.replace('e\u0308', 'е\u0308'));
    expect(packText('Prenez la sortie 12 — QC‑15/A‑15', 'fr', 'shown')).toBe('<fr>Prenez la sortie 12 - QC-15 A-15.</fr>');
  });
  it('has nothing to say for empty or symbol-only text', () => {
    for (const t of ['', '  ', '—', '···']) expect(packText(t, 'en', 'shown')).toBe('');
  });
});

describe('saysName', () => {
  it('finds a street name as whole words, whatever its case', () => {
    expect(saysName('Turn left onto Rue Saint-Denis.', ['rue Saint-Denis'])).toBe(true);
    expect(saysName('Поверните на улицу Ленина.', ['улицу Ленина'])).toBe(true);
    expect(saysName('Maintenant, tournez.', ['Main'])).toBe(false);
    expect(saysName('Keep left at Mainway, then Main.', ['Main'])).toBe(true);
  });
  it('treats route numbers and lines without names as ordinary guidance', () => {
    expect(saysName('Take exit 12 onto QC-15.', ['QC-15', '148'])).toBe(false);
    expect(saysName('Turn left in 200 metres.', [])).toBe(false);
    expect(saysName('Turn left.', ['', ' '])).toBe(false);
  });
});

describe('voice packs', () => {
  it('have unique ids and folders, and every pack speaks English', () => {
    expect(new Set(VOICE_PACKS.map((p) => p.id)).size).toBe(VOICE_PACKS.length);
    expect(new Set(VOICE_PACKS.map((p) => p.dir)).size).toBe(VOICE_PACKS.length);
    for (const p of VOICE_PACKS) expect(p.langs).toContain('en');
  });
  it('keep the first pack usable for phones that already have it', () => {
    expect(VOICE_PACKS[0]).toMatchObject({ dir: 'supertonic', text: 'respelled', langs: ['en'] });
    expect(VOICE_PACKS).toContain(LATEST_VOICE_PACK);
  });
});
