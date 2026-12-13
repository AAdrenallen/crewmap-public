import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { HazardType } from '@crewmap/hazards';
import { EN_VOICE_CLIP_SPECS } from '@crewmap/shared/voiceClip';

const HERE = dirname(fileURLToPath(import.meta.url));
const ASSETS = join(HERE, '../../../assets');

const EXPECTED_HAZARDS: readonly HazardType[] = [
  'police',
  'speedTrap',
  'camera',
  'accident',
  'hazard',
  'closure',
  'construction',
  'jam',
  'pothole',
];

describe('bundled glare-proof hazard icons (T6)', () => {
  it('ships non-empty @3x PNGs for every HazardType within byte budget', () => {
    const src = readFileSync(join(HERE, 'hazardIcons.ts'), 'utf8');
    for (const kind of EXPECTED_HAZARDS) {
      expect(src).toContain(`${kind}: require('../../../assets/hazards/${kind}.png')`);
      const pngPath = join(ASSETS, 'hazards', `${kind}@3x.png`);
      expect(existsSync(pngPath)).toBe(true);
      const size = statSync(pngPath).size;
      expect(size).toBeGreaterThan(1000);
      expect(size).toBeLessThan(25_000);
    }
  });
});

describe('bundled English friend-voice clips (T9)', () => {
  it('ships non-empty .m4a clips for every spec under 1.5 MB total', () => {
    const manifest = readFileSync(join(HERE, '../../core/voiceEnAssets.ts'), 'utf8');
    let total = 0;
    for (const spec of EN_VOICE_CLIP_SPECS) {
      expect(manifest).toContain(`${spec.id}: require('../../assets/voice/en/${spec.id}.m4a')`);
      const clipPath = join(ASSETS, 'voice', 'en', `${spec.id}.m4a`);
      expect(existsSync(clipPath)).toBe(true);
      const size = statSync(clipPath).size;
      expect(size).toBeGreaterThan(1500);
      total += size;
    }
    expect(total).toBeLessThan(1_500_000);
  });
});
