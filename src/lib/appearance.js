import config from '../../electron/appearance-defaults.json' with { type: 'json' };
import codeThemes from '../../electron/code-themes.json';
import appearancePresets from '../../electron/appearance-presets.json' with { type: 'json' };
import { activeTheme, themeKeys, themeSubset, knownPreset, NEUTRAL_ACCENT, resolveAccentColor, resolveAppearancePreset, windowBackdropChoices, resolveWindowBackdrop } from '../../electron/appearance-theme.mjs';
import { normalizeFontChoice } from '../../electron/font-choice.mjs';

export { activeTheme, resolveWindowBackdrop };

export const appearanceDefaults = config.defaults;
export const codeFonts = config.codeFonts;
export const codeSizes = config.codeSizes;
export const uiFontSizeRange = config.uiFontSizeRange;
export const fontVariants = config.fontVariants;
const legacyOptionalThemeKeys = ['fontVariant', 'contentFontFamily', 'contentFontVariant', 'codeFontVariant', 'codeTheme', 'appearancePreset', 'appearancePresetColors', 'appearancePresetFonts', 'windowBackdrop'];
const presetColorKeys = ['accentColor', 'backgroundColor', 'foregroundColor', 'contrast'];
const presetFontKeys = { fontFamily: 'ui', contentFontFamily: 'content', codeFontFamily: 'code' };

export const appearancePresetOptions = mode => Object.entries(appearancePresets).flatMap(([id, preset]) =>
  preset[mode] ? [[id, preset.label]] : []);

export const appearancePresetLabel = value => knownPreset(value) ? appearancePresets[value].label : 'Scodex 默认';
export const codeThemeOptions = [['default', 'Scodex 默认'], ...Object.entries(codeThemes).map(([id, theme]) => [id, theme.label])];
const themeShareKeys = ['themeMode', 'themeStyle', ...themeKeys, 'separateThemePalettes', 'themePalettes'];

function uiFontStack(value) {
  if (value === 'system') return 'system-ui, "Microsoft YaHei", sans-serif';
  return `"${value}", "Microsoft YaHei", "微软雅黑", ${['Consolas', 'Courier New'].includes(value) ? 'monospace' : 'sans-serif'}`;
}

export function appearancePreferences(preferences) {
  return themeSubset(preferences, Object.keys(appearanceDefaults));
}

export function visualTheme(theme, mode) {
  const preset = resolveAppearancePreset(theme.appearancePreset, mode);
  if (!preset) return theme;
  const { id, variant } = preset;
  const colors = Object.fromEntries(presetColorKeys.map(key => [key, theme.appearancePresetColors?.[key] ?? variant[key]]));
  const presetFonts = Object.fromEntries(Object.entries(presetFontKeys).flatMap(([key, role]) => variant.fonts?.[role] ? [[key, variant.fonts[role]]] : []));
  const selectedFonts = Object.fromEntries(Object.keys(presetFonts).map(key => [key, theme.appearancePresetFonts?.[key] ?? theme[key]]));
  return { ...theme, ...colors, ...selectedFonts, presetFonts, resolvedPreset: id, diffAdded: variant.diffAdded, diffRemoved: variant.diffRemoved };
}

export function activePresetFont(theme, key) {
  return theme.appearancePresetFonts?.[key] == null ? theme.presetFonts?.[key] : undefined;
}

function presetFontStack(font, code = false) {
  if (code) return font + ', "Cascadia Mono", Consolas, "Microsoft YaHei", monospace';
  if (/(?:^|,)\s*(?:sans-serif|monospace)$/.test(font)) return font;
  return font + ', "Segoe UI", "Microsoft YaHei", system-ui, sans-serif';
}

export function themeText(preferences) {
  return JSON.stringify({ format: 'scodex-theme', version: 1, colors: themeSubset(preferences, themeShareKeys) }, null, 2);
}

export function themePaletteText(preferences, mode) {
  return JSON.stringify({ format: 'scodex-theme-palette', version: 1, colors: activeTheme(preferences, mode) }, null, 2);
}

const hex = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
const validAccent = value => value === NEUTRAL_ACCENT || hex(value);
const contrastLevel = value => Number.isInteger(value) && value >= 0 && value <= 100;
const fontVariant = value => typeof value === 'string' && Object.hasOwn(fontVariants, value);
const validPresetColors = value => value === null || (typeof value === 'object' && value && !Array.isArray(value)
  && Object.entries(value).every(([key, item]) => presetColorKeys.includes(key)
    && (item === null || (key === 'contrast' ? contrastLevel(item) : key === 'accentColor' ? validAccent(item) : hex(item)))));
const validThemeValue = {
  appearancePreset: value => value === 'scodex' || knownPreset(value),
  appearancePresetColors: validPresetColors,
  windowBackdrop: value => windowBackdropChoices.includes(value),
  accentColor: validAccent,
  backgroundColor: hex,
  foregroundColor: hex,
  contrast: contrastLevel,
  translucentSidebar: value => typeof value === 'boolean',
  fontFamily: value => normalizeFontChoice('fontFamily', value) === value && typeof value === 'string',
  fontVariant,
  contentFontFamily: value => normalizeFontChoice('contentFontFamily', value) === value && typeof value === 'string',
  contentFontVariant: fontVariant,
  codeTheme: value => value === 'default' || (typeof value === 'string' && Object.hasOwn(codeThemes, value)),
  codeFontFamily: value => normalizeFontChoice('codeFontFamily', value) === value && typeof value === 'string',
  codeFontVariant: fontVariant,
};

validThemeValue.appearancePresetFonts = value => value === null || (typeof value === 'object' && value && !Array.isArray(value)
  && Object.entries(value).every(([key, item]) => Object.hasOwn(presetFontKeys, key) && (item === null || validThemeValue[key](item))));

function completePresetOverrides(palette) {
  for (const [key, fields] of [['appearancePresetColors', presetColorKeys], ['appearancePresetFonts', Object.keys(presetFontKeys)]]) {
    if (palette[key]) palette[key] = Object.fromEntries(fields.map(field => [field, palette[key][field] ?? null]));
  }
}

export function parseThemeText(text, preferences, mode) {
  const data = JSON.parse(text);
  if (data?.version !== 1) throw Error('需要 Scodex 主题配置。');
  const colors = data.colors;
  const validPalette = (palette, optional) => themeKeys.every(key => {
    const value = palette?.[key];
    if (legacyOptionalThemeKeys.includes(key) && value === undefined) return true;
    const allowNull = optional || key === 'backgroundColor' || key === 'foregroundColor';
    return (allowNull && value === null) || validThemeValue[key](value);
  });
  if (data.format === 'scodex-theme-palette') {
    if (!preferences || !['light', 'dark'].includes(mode) || !colors || !validPalette(colors, false)) {
      throw Error('当前配色无效。');
    }
    const keys = themeKeys.filter(key => Object.hasOwn(colors, key));
    const palette = themeSubset(colors, keys);
    completePresetOverrides(palette);
    return preferences.separateThemePalettes ? { themePalettes: { [mode]: palette } } : palette;
  }
  if (data.format !== 'scodex-theme' || !colors || !['system', 'light', 'dark'].includes(colors.themeMode)
    || !['standard', 'high-contrast'].includes(colors.themeStyle)
    || typeof colors.separateThemePalettes !== 'boolean' || !validPalette(colors, false)
    || !['light', 'dark'].every(mode => validPalette(colors.themePalettes?.[mode], true))) {
    throw Error('主题颜色或显示模式无效。');
  }
  const importedKeys = themeShareKeys.filter(key => !legacyOptionalThemeKeys.includes(key) || Object.hasOwn(colors, key));
  const update = themeSubset(colors, importedKeys);
  for (const palette of [update, update.themePalettes.light, update.themePalettes.dark]) completePresetOverrides(palette);
  return update;
}

export function appearancePresentation(preferences, mode, backdropSupported = false) {
  const theme = visualTheme(activeTheme(preferences, mode), mode);
  const { backgroundColor, foregroundColor } = theme;
  const accentColor = resolveAccentColor(theme.accentColor, mode);
  const dark = mode === 'dark';
  const codePalette = Object.hasOwn(codeThemes, theme.codeTheme) ? codeThemes[theme.codeTheme][dark ? 'dark' : 'light'] : null;
  const highContrast = preferences.themeStyle === 'high-contrast';
  const fontSize = preferences.fontSize ?? appearanceDefaults.fontSize;
  const codeFont = normalizeFontChoice('codeFontFamily', theme.codeFontFamily);
  const uiVariant = fontVariants[theme.fontVariant] || fontVariants.default;
  const contentVariant = fontVariants[theme.contentFontVariant] || fontVariants.default;
  const codeVariant = fontVariants[theme.codeFontVariant] || fontVariants.default;
  const presetUi = activePresetFont(theme, 'fontFamily');
  const presetContent = activePresetFont(theme, 'contentFontFamily');
  const presetCode = activePresetFont(theme, 'codeFontFamily');
  const uiFont = normalizeFontChoice('fontFamily', theme.fontFamily) ?? appearanceDefaults.fontFamily;
  const contentFont = normalizeFontChoice('contentFontFamily', theme.contentFontFamily);
  const hasContentFont = Boolean(presetContent || (contentFont && contentFont !== 'inherit'));
  const paper = (theme.resolvedPreset && backgroundColor) || (dark ? '#202526' : '#FFFFFF');
  const ink = foregroundColor || (dark ? '#E5EBE8' : '#1B2825');
  const contrast = theme.contrast - appearanceDefaults.contrast;
  const tone = (base, darker, lighter) => {
    if (!contrast) return base;
    const target = contrast > 0 ? ink : paper;
    const percentage = Math.abs(contrast) * (contrast > 0 ? darker : lighter);
    return `color-mix(in srgb, ${base}, ${target} ${percentage}%)`;
  };
  return {
    attributes: {
      'data-theme': mode,
      'data-window-backdrop': resolveWindowBackdrop(theme, mode, backdropSupported),
      'data-appearance-preset': theme.resolvedPreset || 'scodex',
      'data-code-theme': codePalette ? theme.codeTheme : 'default',
      'data-theme-style': highContrast ? 'high-contrast' : 'standard',
      'data-reduced-motion': preferences.reduceMotion === 'on' ? 'true' : preferences.reduceMotion === 'off' ? 'false' : 'system',
      'data-custom-background': String(Boolean(backgroundColor)),
      'data-custom-foreground': String(Boolean(foregroundColor)),
      'data-translucent-sidebar': String(theme.translucentSidebar),
      'data-custom-contrast': String(contrast !== 0),
      'data-diff-indicators': String(preferences.diffIndicators === true),
      'data-diff-colors': String(preferences.diffColors !== false),
      'data-diff-signs': String(preferences.diffSigns !== false),
    },
    style: {
      ...Object.fromEntries(Object.entries(codePalette || {}).map(([role, color]) => [`--code-theme-${role}`, color])),
      '--ui-font-size': fontSize + 'px',
      '--font-step': (fontSize - 16) + 'px',
      '--chat-input-font-size': (preferences.chatInputFontSize ?? 13) + 'px',
      '--chat-output-font-size': (preferences.chatOutputFontSize ?? 14) + 'px',
      '--ui-font-family': presetUi ? presetFontStack(presetUi) : uiFontStack(uiFont),
      '--ui-font-weight': uiVariant.weight,
      '--ui-font-style': uiVariant.style,
      '--content-font-family': presetContent ? presetFontStack(presetContent) : hasContentFont ? uiFontStack(contentFont) : undefined,
      '--content-font-weight': contentVariant.weight ?? (hasContentFont ? 400 : uiVariant.weight),
      '--content-font-style': contentVariant.style ?? (hasContentFont ? 'normal' : uiVariant.style),
      '--code-font-family': presetCode ? presetFontStack(presetCode, true) : codeFont && codeFont !== 'default' ? `"${codeFont}", Consolas, "Microsoft YaHei", monospace` : undefined,
      '--code-font-weight': codeVariant.weight,
      '--code-font-style': codeVariant.style,
      '--code-font-size': codeSizes.includes(preferences.codeFontSize) ? preferences.codeFontSize + 'px' : undefined,
      '--action-cursor': preferences.pointerCursor === false ? 'default' : 'pointer',
      '--accent': accentColor,
      '--accent-fill-ink': accentColor === '#FFFFFF' ? '#1B2825' : '#FFFFFF',
      '--green': accentColor,
      '--green-hover': `color-mix(in srgb, ${accentColor} 82%, #000)`,
      '--green-wash': `color-mix(in srgb, ${accentColor} 12%, ${paper})`,
      '--ink': ink,
      '--paper': paper,
      '--surface': backgroundColor || (dark ? '#15191A' : '#F5F7F6'),
      '--surface-strong': theme.resolvedPreset ? `color-mix(in srgb, ${paper}, ${ink} ${dark ? 8 : 4}%)` : (dark ? '#292F30' : '#EDF2EF'),
      '--preset-diff-added': theme.diffAdded,
      '--preset-diff-removed': theme.diffRemoved,
      '--muted': tone(highContrast ? (dark ? '#D3DAD6' : '#48564F') : (dark ? '#B2BDB8' : '#607267'), 0.8, 0.2),
      '--line': tone(highContrast ? (dark ? '#7C8883' : '#8B9690') : (dark ? '#3B4444' : '#DFE6E3'), 0.9, 0.7),
      '--line-strong': tone(highContrast ? (dark ? '#A4AEA9' : '#65716A') : (dark ? '#515B5A' : '#CDD8D3'), 0.7, 0.5),
    },
  };
}
