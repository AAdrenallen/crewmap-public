import { Platform, useColorScheme, type TextStyle, type ViewStyle } from 'react-native';
import { useApp, type AppThemeId } from '../core/store';

/** Core palette. Brand indigo, warm accents for social moments; calm, high-contrast palette while driving (F2). */
export const palette = {
  brand: '#4F5BFF',
  brandDeep: '#3540D6',
  brandSoft: '#E8EAFF',
  pop: '#FF5A6A',
  sun: '#FFC233',
  mint: '#14B8A6',
  ink: '#0B0F1A',
  inkSoft: '#151B2B',
  paper: '#FFFFFF',
  paperSoft: '#F4F6FA',
  grey: '#8A93A8',
  danger: '#E5484D',
  warn: '#F5A524',
  ok: '#22A06B',
  speed: '#E5484D',
  // Traffic congestion ramp (route cards, legends).
  trafficFree: '#22A06B',
  trafficModerate: '#F5A524',
  trafficHeavy: '#E5484D',
  trafficSevere: '#9B1C31',
} as const;

export interface Theme {
  bg: string;
  card: string;
  cardAlt: string;
  text: string;
  textSoft: string;
  textFaint: string;
  border: string;
  separator: string;
  accent: string;
  accentSoft: string;
  onAccent: string;
  glass: string;
  scrim: string;
  danger: string;
  ok: string;
  warn: string;
  driving: boolean;
  dark: boolean;
}

export type AppThemeLabelKey =
  | 'set.themeElectric'
  | 'set.themeFrost'
  | 'set.themeEmber'
  | 'set.themePine'
  | 'set.themeMidnight'
  | 'set.themeFestive';

export interface AppThemeMeta {
  id: AppThemeId;
  labelKey: AppThemeLabelKey;
  swatch: readonly [string, string, string];
}

export const APP_THEMES: readonly AppThemeMeta[] = [
  { id: 'electric', labelKey: 'set.themeElectric', swatch: ['#3B5BFF', '#7480FF', '#0B0F1A'] },
  { id: 'frost', labelKey: 'set.themeFrost', swatch: ['#0284C7', '#38BDF8', '#07131E'] },
  { id: 'ember', labelKey: 'set.themeEmber', swatch: ['#D9480F', '#FB923C', '#140B07'] },
  { id: 'pine', labelKey: 'set.themePine', swatch: ['#047857', '#34D399', '#07140F'] },
  { id: 'midnight', labelKey: 'set.themeMidnight', swatch: ['#6D28D9', '#A78BFA', '#05050A'] },
  { id: 'festive', labelKey: 'set.themeFestive', swatch: ['#C81E1E', '#16A34A', '#13090B'] },
] as const;

type ThemeSpec = {
  lightAccent: string;
  lightSoft: string;
  lightBg: string;
  lightCardAlt: string;
  lightBorder: string;
  darkAccent: string;
  darkOnAccent: string;
  darkSoft: string;
  darkBg: string;
  darkCard: string;
  darkCardAlt: string;
  darkBorder: string;
  driveAccent: string;
  driveOnAccent: string;
  driveSoft: string;
};

const SPECS: Record<AppThemeId, ThemeSpec> = {
  electric: {
    lightAccent: '#3351F5',
    lightSoft: '#ECEFFF',
    lightBg: '#F3F5FA',
    lightCardAlt: '#EBF0F8',
    lightBorder: '#DCE2EE',
    darkAccent: '#8B96FF',
    darkOnAccent: '#080B14',
    darkSoft: 'rgba(139,150,255,0.18)',
    darkBg: '#0B0F1A',
    darkCard: '#141B2D',
    darkCardAlt: '#1D263C',
    darkBorder: '#2A344D',
    driveAccent: '#7DD3FC',
    driveOnAccent: '#05070D',
    driveSoft: 'rgba(125,211,252,0.16)',
  },
  frost: {
    lightAccent: '#0369A1',
    lightSoft: '#E3F2FD',
    lightBg: '#F1F7FB',
    lightCardAlt: '#E5EFF7',
    lightBorder: '#D4E4F0',
    darkAccent: '#38BDF8',
    darkOnAccent: '#05131E',
    darkSoft: 'rgba(56,189,248,0.18)',
    darkBg: '#07131E',
    darkCard: '#0E1F2E',
    darkCardAlt: '#162C3F',
    darkBorder: '#213B52',
    driveAccent: '#7DD3FC',
    driveOnAccent: '#05070D',
    driveSoft: 'rgba(125,211,252,0.18)',
  },
  ember: {
    lightAccent: '#C2410C',
    lightSoft: '#FFF0E8',
    lightBg: '#FAF5F2',
    lightCardAlt: '#F3EAE4',
    lightBorder: '#E9DCD4',
    darkAccent: '#FB923C',
    darkOnAccent: '#180B04',
    darkSoft: 'rgba(251,146,60,0.18)',
    darkBg: '#140B07',
    darkCard: '#20130E',
    darkCardAlt: '#2D1B14',
    darkBorder: '#3F271E',
    driveAccent: '#FDBA74',
    driveOnAccent: '#140804',
    driveSoft: 'rgba(253,186,116,0.18)',
  },
  pine: {
    lightAccent: '#047857',
    lightSoft: '#E3F8F0',
    lightBg: '#F2F8F5',
    lightCardAlt: '#E6F1EC',
    lightBorder: '#D4E6DD',
    darkAccent: '#34D399',
    darkOnAccent: '#05150F',
    darkSoft: 'rgba(52,211,153,0.18)',
    darkBg: '#07140F',
    darkCard: '#0E2019',
    darkCardAlt: '#162D24',
    darkBorder: '#213E32',
    driveAccent: '#6EE7B7',
    driveOnAccent: '#04120C',
    driveSoft: 'rgba(110,231,183,0.18)',
  },
  midnight: {
    lightAccent: '#6D28D9',
    lightSoft: '#EFEAFF',
    lightBg: '#F4F3FA',
    lightCardAlt: '#EAE7F5',
    lightBorder: '#DBD6EC',
    darkAccent: '#A78BFA',
    darkOnAccent: '#0D061A',
    darkSoft: 'rgba(167,139,250,0.2)',
    darkBg: '#05050A',
    darkCard: '#10101B',
    darkCardAlt: '#1A1A2B',
    darkBorder: '#2B2B42',
    driveAccent: '#C4B5FD',
    driveOnAccent: '#090614',
    driveSoft: 'rgba(196,181,253,0.18)',
  },
  festive: {
    lightAccent: '#C81E1E',
    lightSoft: '#FEECEC',
    lightBg: '#FAF4F4',
    lightCardAlt: '#F2E7E8',
    lightBorder: '#E8D5D6',
    darkAccent: '#F87171',
    darkOnAccent: '#1A0507',
    darkSoft: 'rgba(248,113,113,0.2)',
    darkBg: '#13090B',
    darkCard: '#1F1013',
    darkCardAlt: '#2C181C',
    darkBorder: '#40242A',
    driveAccent: '#FCA5A5',
    driveOnAccent: '#140608',
    driveSoft: 'rgba(252,165,165,0.18)',
  },
};

function makeThemeSet(spec: ThemeSpec): { light: Theme; dark: Theme; drive: Theme } {
  return {
    light: {
      bg: spec.lightBg,
      card: '#FFFFFF',
      cardAlt: spec.lightCardAlt,
      text: '#0B0F1A',
      textSoft: '#4B5468',
      textFaint: '#7E889D',
      border: spec.lightBorder,
      separator: 'rgba(11,15,26,0.08)',
      accent: spec.lightAccent,
      accentSoft: spec.lightSoft,
      onAccent: '#FFFFFF',
      glass: `${spec.lightSoft}F2`,
      scrim: 'rgba(11,15,26,0.45)',
      danger: palette.danger,
      ok: palette.ok,
      warn: palette.warn,
      driving: false,
      dark: false,
    },
    dark: {
      bg: spec.darkBg,
      card: spec.darkCard,
      cardAlt: spec.darkCardAlt,
      text: '#F5F7FD',
      textSoft: '#ACB5CA',
      textFaint: '#727C94',
      border: spec.darkBorder,
      separator: 'rgba(255,255,255,0.09)',
      accent: spec.darkAccent,
      accentSoft: spec.darkSoft,
      onAccent: spec.darkOnAccent,
      glass: `${spec.darkCard}F2`,
      scrim: 'rgba(0,0,0,0.62)',
      danger: '#FF6369',
      ok: '#3DD68C',
      warn: '#FFB224',
      driving: false,
      dark: true,
    },
    drive: {
      bg: spec.darkBg,
      card: spec.darkCard,
      cardAlt: spec.darkCardAlt,
      text: '#FFFFFF',
      textSoft: '#BCC5DC',
      textFaint: '#79839D',
      border: spec.darkBorder,
      separator: 'rgba(255,255,255,0.1)',
      accent: spec.driveAccent,
      accentSoft: spec.driveSoft,
      onAccent: spec.driveOnAccent,
      glass: `${spec.darkCard}F5`,
      scrim: 'rgba(0,0,0,0.68)',
      danger: '#FF6369',
      ok: '#3DD68C',
      warn: '#FFB224',
      driving: true,
      dark: true,
    },
  };
}

const THEMES: Record<AppThemeId, { light: Theme; dark: Theme; drive: Theme }> = {
  electric: makeThemeSet(SPECS.electric),
  frost: makeThemeSet(SPECS.frost),
  ember: makeThemeSet(SPECS.ember),
  pine: makeThemeSet(SPECS.pine),
  midnight: makeThemeSet(SPECS.midnight),
  festive: makeThemeSet(SPECS.festive),
};

export function useTheme(): Theme {
  const scheme = useColorScheme();
  const driving = useApp((s) => s.driving || s.nav?.active === true);
  const appTheme = useApp((s) => s.settings.appTheme ?? 'electric');
  const set = THEMES[appTheme] ?? THEMES.electric;
  return driving ? set.drive : scheme === 'dark' ? set.dark : set.light;
}

export const radius = { xs: 6, s: 10, m: 16, l: 24, xl: 32, pill: 999 } as const;
export const space = (n: number) => n * 4;
/** Minimum touch target (Material 48 dp). */
export const hit = 48;

/** Inter font families, loaded in the root layout. Android needs one family per weight. */
export const fonts = {
  regular: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semibold: 'Inter_600SemiBold',
  bold: 'Inter_700Bold',
  heavy: 'Inter_800ExtraBold',
} as const;

export function font(w: keyof typeof fonts): TextStyle {
  return { fontFamily: fonts[w] };
}

export const type = {
  hero: { ...font('heavy'), fontSize: 36, lineHeight: 42, letterSpacing: -0.8 },
  title: { ...font('bold'), fontSize: 22, lineHeight: 28, letterSpacing: -0.3 },
  headline: { ...font('semibold'), fontSize: 17, lineHeight: 22, letterSpacing: -0.1 },
  body: { ...font('medium'), fontSize: 16, lineHeight: 22 },
  small: { ...font('semibold'), fontSize: 13, lineHeight: 18 },
  caption: { ...font('medium'), fontSize: 12, lineHeight: 16, letterSpacing: 0.1 },
  overline: { ...font('bold'), fontSize: 12, lineHeight: 16, letterSpacing: 0.8, textTransform: 'uppercase' as const },
  num: { ...font('bold'), fontSize: 28, lineHeight: 34, letterSpacing: -0.5, fontVariant: ['tabular-nums' as const] },
};

/** Elevation tokens: Android elevation + iOS shadow in one style. */
function shadow(level: number, opacity: number, blur: number, y: number): ViewStyle {
  return Platform.select<ViewStyle>({
    android: { elevation: level, shadowColor: '#0B0F1A' },
    default: { shadowColor: '#0B0F1A', shadowOpacity: opacity, shadowRadius: blur, shadowOffset: { width: 0, height: y } },
  });
}

export const elevation = {
  none: {} as ViewStyle,
  low: shadow(2, 0.08, 4, 1),
  mid: shadow(6, 0.12, 12, 4),
  high: shadow(12, 0.18, 24, 8),
  sheet: shadow(24, 0.22, 32, -4),
} as const;

export const motion = {
  press: { damping: 18, stiffness: 420, mass: 0.6 },
  release: { damping: 14, stiffness: 260, mass: 0.6 },
} as const;
