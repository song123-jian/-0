import config from './appearance-defaults.json' with { type: 'json' };
import presets from './appearance-presets.json' with { type: 'json' };
import { normalizeFontChoice } from './font-choice.mjs';

const { defaults, fontVariants } = config;
export const fontStacks = config.fontStacks;
const presetColorKeys = ['accentColor', 'backgroundColor', 'foregroundColor', 'contrast'];
const presetFontKeys = { fontFamily: 'ui', contentFontFamily: 'content', codeFontFamily: 'code' };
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
  if (!preferences.separateThemePalettes) return themeSubset(preferences, themeKeys);
  const palette = preferences.themePalettes?.[mode];
  return themeSubset({ ...palette, appearancePreset: palette?.appearancePreset ?? preferences.appearancePreset }, themeKeys);
}

export function resolveAppearancePreset(value, mode) {
  if (!knownPreset(value)) return value === 'scodex' || value == null ? { id: 'chatgpt', variant: presets.chatgpt[mode] } : null;
  return presetVariant(value, mode)
    ? { id: value, variant: presets[value][mode] }
    : { id: 'chatgpt', variant: presets.chatgpt[mode] };
}

export function visualTheme(theme, mode) {
  const preset = resolveAppearancePreset(theme.appearancePreset, mode);
  if (!preset) return theme;
  const { id, variant } = preset;
  const colors = Object.fromEntries(presetColorKeys.map(key => {
    const legacyCustom = theme.appearancePreset === 'scodex' && theme[key] != null && theme[key] !== defaults[key] ? theme[key] : undefined;
    return [key, theme.appearancePresetColors?.[key] ?? legacyCustom ?? variant[key]];
  }));
  const presetFonts = Object.fromEntries(Object.entries(presetFontKeys).flatMap(([key, role]) => variant.fonts?.[role] ? [[key, variant.fonts[role]]] : []));
  const selectedFonts = Object.fromEntries(Object.keys(presetFonts).map(key => [key, theme.appearancePresetFonts?.[key] ?? theme[key]]));
  return { ...theme, ...colors, ...selectedFonts, presetFonts, resolvedPreset: id, diffAdded: variant.diffAdded, diffRemoved: variant.diffRemoved };
}

export function activePresetFont(theme, key) {
  return theme.appearancePresetFonts?.[key] == null ? theme.presetFonts?.[key] : undefined;
}

function uiFontStack(value) {
  if (value === 'system') return fontStacks.ui;
  const fallback = ['Consolas', 'Courier New'].includes(value) ? fontStacks.code : fontStacks.ui;
  return `"${value}", ${fallback}`;
}

function presetFontStack(font, code = false) {
  const fallback = code ? fontStacks.code : fontStacks.ui;
  if (/(?:^|,)\s*(?:serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-serif|ui-sans-serif|ui-monospace)\s*(?:,|$)/.test(font)) return font;
  return font + ', ' + fallback;
}

export function appearanceTypography(theme) {
  const uiVariant = fontVariants[theme.fontVariant] || fontVariants.default;
  const contentVariant = fontVariants[theme.contentFontVariant] || fontVariants.default;
  const codeVariant = fontVariants[theme.codeFontVariant] || fontVariants.default;
  const presetUi = activePresetFont(theme, 'fontFamily');
  const presetContent = activePresetFont(theme, 'contentFontFamily');
  const presetCode = activePresetFont(theme, 'codeFontFamily');
  const uiFont = normalizeFontChoice('fontFamily', theme.fontFamily) ?? defaults.fontFamily;
  const contentFont = normalizeFontChoice('contentFontFamily', theme.contentFontFamily);
  const codeFont = normalizeFontChoice('codeFontFamily', theme.codeFontFamily);
  const independentContent = Boolean(presetContent || (contentFont && contentFont !== 'inherit'));
  const uiFamily = presetUi ? presetFontStack(presetUi) : uiFontStack(uiFont);
  const contentFamily = presetContent ? presetFontStack(presetContent) : independentContent ? uiFontStack(contentFont) : uiFamily;
  const codeFamily = presetCode ? presetFontStack(presetCode, true)
    : codeFont && codeFont !== 'default' ? `"${codeFont}", ${fontStacks.code}` : fontStacks.code;
  return {
    uiFamily, contentFamily, codeFamily,
    uiWeight: uiVariant.weight,
    uiStyle: uiVariant.style,
    contentWeight: contentVariant.weight ?? (independentContent ? 400 : uiVariant.weight),
    contentStyle: contentVariant.style ?? (independentContent ? 'normal' : uiVariant.style),
    codeWeight: codeVariant.weight,
    codeStyle: codeVariant.style,
  };
}

export function restoreChatGptFonts(theme) {
  const roles = Object.keys(presetFontKeys);
  const presetOverrides = Object.fromEntries(roles.filter(key => theme.presetFonts?.[key]).map(key => [key, defaults[key]]));
  return {
    ...Object.fromEntries(roles.map(key => [key, defaults[key]])),
    fontVariant: defaults.fontVariant,
    contentFontVariant: defaults.contentFontVariant,
    codeFontVariant: defaults.codeFontVariant,
    appearancePresetFonts: Object.keys(presetOverrides).length ? presetOverrides : null,
  };
}

export function resolveWindowBackdrop(theme, mode, supported) {
  if (!supported) return 'solid';
  if (theme.windowBackdrop === 'mica' || theme.windowBackdrop === 'solid') return theme.windowBackdrop;
  const preset = resolveAppearancePreset(theme.appearancePreset, mode);
  return preset && preset.variant.opaqueWindows !== true ? 'mica' : 'solid';
}
