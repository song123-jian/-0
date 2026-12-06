import config from './appearance-defaults.json' with { type: 'json' };
import presets from './appearance-presets.json' with { type: 'json' };

const { defaults } = config;
export const themeKeys = Object.keys(defaults.themePalettes.light);
export const NEUTRAL_ACCENT = 'neutral';
export const resolveAccentColor = (value, mode) => value === NEUTRAL_ACCENT
  ? (mode === 'dark' ? '#FFFFFF' : '#34383B') : value;
export const windowBackdropChoices = ['theme', 'mica', 'solid'];
export const knownPreset = value => typeof value === 'string' && Object.hasOwn(presets, value);
export const presetVariant = (value, mode) => knownPreset(value) ? presets[value][mode] : undefined;

export function themeSubset(preferences, keys) {
  return Object.fromEntries(keys.map(key => [key, preferences[key] ?? defaults[key]]));
}

export function activeTheme(preferences, mode) {
  return themeSubset(preferences.separateThemePalettes ? (preferences.themePalettes?.[mode] || {}) : preferences, themeKeys);
}

export function resolveAppearancePreset(value, mode) {
  if (!knownPreset(value)) return null;
  return presetVariant(value, mode)
    ? { id: value, variant: presets[value][mode] }
    : { id: 'chatgpt', variant: presets.chatgpt[mode] };
}

export function resolveWindowBackdrop(theme, mode, supported) {
  if (!supported) return 'solid';
  if (theme.windowBackdrop === 'mica' || theme.windowBackdrop === 'solid') return theme.windowBackdrop;
  const preset = resolveAppearancePreset(theme.appearancePreset, mode);
  return preset && preset.variant.opaqueWindows !== true ? 'mica' : 'solid';
}
