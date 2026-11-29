import { describe, expect, it } from 'vitest';
import { MAP_CUSTOM_LEVELS, resolveMapAppearance } from './mapAppearance';

describe('resolveMapAppearance', () => {
  it('follows the sun preset in adaptive mode and keeps defaults clean', () => {
    const day = resolveMapAppearance('adaptive', 'twilight', 'faded', 'day');
    expect(day.lightPreset).toBe('day');
    expect(day.basemapTheme).toBe('default');
    expect(day.atmosphere).toBeNull();
    expect(day.groundTint).toBeNull();
    expect(day.isDark).toBe(false);

    const dusk = resolveMapAppearance('adaptive', 'dawn', 'monochrome', 'dusk');
    expect(dusk.lightPreset).toBe('dusk');
    expect(dusk.isDark).toBe(true);
    expect(dusk.basemapTheme).toBe('default');
  });

  it('pins light and dark modes with default basemap theme and no custom tint', () => {
    const light = resolveMapAppearance('light', 'midnight', 'monochrome', 'night');
    expect(light).toMatchObject({ lightPreset: 'day', basemapTheme: 'default', atmosphere: null, groundTint: null, isDark: false });

    const dark = resolveMapAppearance('dark', 'dawn', 'faded', 'day');
    expect(dark).toMatchObject({ lightPreset: 'night', basemapTheme: 'default', atmosphere: null, groundTint: null, isDark: true });
  });

  it('applies each custom evening level and tone cleanly', () => {
    for (const lvl of MAP_CUSTOM_LEVELS) {
      const res = resolveMapAppearance('custom', lvl.key, 'faded', 'day');
      expect(res.lightPreset).toBe(lvl.lightPreset);
      expect(res.basemapTheme).toBe('faded');
      expect(res.atmosphere).not.toBeNull();
      expect(res.isDark).toBe(lvl.isDark);
    }
    const golden = resolveMapAppearance('custom', 'golden', 'default', 'day');
    const twilight = resolveMapAppearance('custom', 'twilight', 'default', 'day');
    expect(golden.groundTint?.color).not.toBe(twilight.groundTint?.color);
    expect(golden.lightPreset).toBe('dusk');
    expect(twilight.lightPreset).toBe('dusk');
  });

  it('falls back safely when older persisted settings omit custom fields', () => {
    const res = resolveMapAppearance('custom', undefined, undefined, 'day');
    expect(res.lightPreset).toBe('dusk');
    expect(res.basemapTheme).toBe('default');
    expect(res.isDark).toBe(true);
  });
});
