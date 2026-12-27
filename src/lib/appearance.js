import config from '../../electron/appearance-defaults.json' with { type: 'json' };
import codeThemes from '../../electron/code-themes.json' with { type: 'json' };
import appearancePresets from '../../electron/appearance-presets.json' with { type: 'json' };
import { activeTheme, activePresetFont, appearanceTypography, fontStacks, themeKeys, themeSubset, knownPreset, NEUTRAL_ACCENT, resolveAccentColor, restoreChatGptFonts, visualTheme, windowBackdropChoices, resolveWindowBackdrop } from '../../electron/appearance-theme.mjs';
import { normalizeFontChoice } from '../../electron/font-choice.mjs';

export { activeTheme, activePresetFont, fontStacks, restoreChatGptFonts, visualTheme, resolveWindowBackdrop };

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

export const appearancePresetLabel = value => knownPreset(value) ? appearancePresets[value].label : '默认';
export const codeThemeOptions = [['default', '默认'], ...Object.entries(codeThemes).map(([id, theme]) => [id, theme.label])];
const themeShareKeys = ['themeMode', 'themeStyle', ...themeKeys, 'separateThemePalettes', 'themePalettes'];

export function appearancePreferences(preferences) {
  return themeSubset(preferences, Object.keys(appearanceDefaults));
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
    if (!Object.hasOwn(colors, 'appearancePreset')) palette.appearancePreset = 'scodex';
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
  if (!Object.hasOwn(colors, 'appearancePreset')) update.appearancePreset = 'scodex';
  for (const palette of Object.values(update.themePalettes)) {
    if (!Object.hasOwn(palette, 'appearancePreset') && presetColorKeys.some(key => palette[key] != null)) palette.appearancePreset = 'scodex';
  }
  for (const palette of [update, update.themePalettes.light, update.themePalettes.dark]) completePresetOverrides(palette);
  return update;
}

function colorLuminance(color) {
  return color.slice(1).match(/../g).map(value => parseInt(value, 16) / 255)
    .reduce((sum, channel, index) => sum
      + (channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4) * [.2126, .7152, .0722][index], 0);
}

const mixColor = (color, target, weight) => '#' + color.slice(1).match(/../g).map((value, index) =>
  Math.round(parseInt(value, 16) * (1 - weight) + parseInt(target.slice(1 + index * 2, 3 + index * 2), 16) * weight)
    .toString(16).padStart(2, '0')).join('');
const colorContrast = (a, b) => (Math.max(colorLuminance(a), colorLuminance(b)) + .05)
  / (Math.min(colorLuminance(a), colorLuminance(b)) + .05);

function readableSurface(paper, ink, weight) {
  let result = mixColor(paper, ink, weight);
  while (weight > .001 && colorContrast(ink, result) < 4.5) {
    weight /= 2;
    result = mixColor(paper, ink, weight);
  }
  return result;
}

// Resolve the display palette without changing the user's stored colour choices.
function readableColor(color, backgrounds, minimum) {
  const contrast = candidate => Math.min(...backgrounds.map(background => {
    const a = colorLuminance(candidate), b = colorLuminance(background);
    return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
  }));
  if (contrast(color) >= minimum) return color;
  const target = contrast('#000000') > contrast('#FFFFFF') ? '#000000' : '#FFFFFF';
  let low = 0, high = 1;
  for (let step = 0; step < 14; step++) {
    const middle = (low + high) / 2;
    if (contrast(mixColor(color, target, middle)) >= minimum) high = middle;
    else low = middle;
  }
  return mixColor(color, target, high);
}

export function appearancePresentation(preferences, mode, backdropSupported = false) {
  const theme = visualTheme(activeTheme(preferences, mode), mode);
  const { backgroundColor, foregroundColor } = theme;
  const accentColor = resolveAccentColor(theme.accentColor, mode);
  const dark = mode === 'dark';
  const codePalette = Object.hasOwn(codeThemes, theme.codeTheme) ? codeThemes[theme.codeTheme][dark ? 'dark' : 'light'] : null;
  const highContrast = preferences.themeStyle === 'high-contrast';
  const fontSize = preferences.fontSize ?? appearanceDefaults.fontSize;
  const typography = appearanceTypography(theme);
  const paper = (theme.resolvedPreset && backgroundColor) || (dark ? '#181818' : '#FFFFFF');
  const ink = readableColor(foregroundColor || (dark ? '#F2F2F2' : '#1A1C1F'), [paper], 4.8);
  const paperLuminance = colorLuminance(paper);
  const darkSurface = paperLuminance < .179;
  const secondary = highContrast ? (darkSurface ? '#E1E1E1' : '#444444') : (darkSurface ? '#A6A6A6' : '#686868');
  const secondaryLuminance = colorLuminance(secondary);
  const secondaryContrast = (Math.max(paperLuminance, secondaryLuminance) + .05) / (Math.min(paperLuminance, secondaryLuminance) + .05);
  const muted = secondaryContrast >= 4.5 ? secondary : darkSurface ? '#FFFFFF' : '#000000';
  const chatStyle = theme.resolvedPreset === 'chatgpt';
  const scodexStyle = theme.resolvedPreset === 'scodex';
  const luminance = colorLuminance(accentColor);
  const contrast = theme.contrast - appearanceDefaults.contrast;
  const tone = (base, darker, lighter) => {
    if (!contrast) return base;
    const target = contrast > 0 ? ink : paper;
    const percentage = Math.abs(contrast) * (contrast > 0 ? darker : lighter);
    return `color-mix(in srgb, ${base}, ${target} ${percentage}%)`;
  };
  const surface = scodexStyle
    ? readableSurface(paper, ink, dark ? .045 : .035)
    : backgroundColor || (dark ? '#181818' : '#F7F8FA');
  const softSurface = readableSurface(paper, ink, dark ? (scodexStyle ? .10 : .08) : (scodexStyle ? .075 : .04));
  const raisedSurface = readableSurface(paper, ink, dark ? (scodexStyle ? .145 : .12) : (scodexStyle ? .12 : .09));
  const textSurfaces = [paper, softSurface];
  const disabledSurface = readableSurface(paper, ink, .07);
  const accentHover = mixColor(accentColor, '#000000', .12);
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
      '--chat-input-font-size': (preferences.chatInputFontSize ?? appearanceDefaults.chatInputFontSize) + 'px',
      '--chat-output-font-size': (preferences.chatOutputFontSize ?? appearanceDefaults.chatOutputFontSize) + 'px',
      '--ui-font-family': typography.uiFamily,
      '--ui-font-weight': typography.uiWeight,
      '--ui-font-style': typography.uiStyle,
      '--content-font-family': typography.contentFamily,
      '--content-font-weight': typography.contentWeight,
      '--content-font-style': typography.contentStyle,
      '--code-font-family': typography.codeFamily,
      '--mono-font': typography.codeFamily,
      '--code-font-weight': typography.codeWeight,
      '--code-font-style': typography.codeStyle,
      '--code-font-size': codeSizes.includes(preferences.codeFontSize) ? preferences.codeFontSize + 'px' : chatStyle || scodexStyle ? '14px' : undefined,
      '--action-cursor': preferences.pointerCursor === false ? 'default' : 'pointer',
      '--accent': accentColor,
      '--accent-fill-ink': luminance > .179 ? '#000000' : '#FFFFFF',
      '--accent-hover': accentHover,
      '--accent-hover-ink': colorLuminance(accentHover) > .179 ? '#000000' : '#FFFFFF',
      '--accent-subtle': `color-mix(in srgb, ${accentColor} ${dark ? 22 : 10}%, ${paper})`,
      '--focus-ring': readableColor(accentColor, textSurfaces, 3.2),
      '--disabled-surface': disabledSurface,
      '--disabled-ink': readableColor(muted, [...textSurfaces, disabledSurface], 4.5),
      '--error-ink': readableColor('#AA4038', textSurfaces, 4.8),
      '--success': readableColor(dark ? '#63D39A' : '#237A53', textSurfaces, 3.2),
      '--warning': readableColor(dark ? '#F1C878' : '#8C5700', textSurfaces, 3.2),
      '--danger': readableColor(dark ? '#FF7D86' : '#B63B4A', textSurfaces, 3.2),
      '--info': readableColor(dark ? '#83BFFF' : '#2B68A2', textSurfaces, 3.2),
      '--green': accentColor,
      '--green-hover': `color-mix(in srgb, ${accentColor} 82%, #000)`,
      '--green-wash': `color-mix(in srgb, ${accentColor} 12%, ${paper})`,
      '--ink': ink,
      '--paper': paper,
      '--surface': surface,
      '--sidebar-paper': chatStyle ? (dark ? '#141414' : '#F7F8FA')
        : scodexStyle ? readableSurface(paper, ink, dark ? .022 : .018) : `color-mix(in srgb, ${paper}, ${ink} 3%)`,
      '--surface-strong': softSurface,
      '--surface-raised': raisedSurface,
      '--preset-diff-added': theme.diffAdded,
      '--preset-diff-removed': theme.diffRemoved,
      '--muted': readableColor(muted, textSurfaces, 4.8),
      '--line': scodexStyle
        ? mixColor(paper, ink, dark ? (highContrast ? .30 : .17) : (highContrast ? .28 : .14))
        : tone(highContrast ? (dark ? '#858585' : '#929292') : (dark ? '#343434' : '#E5E5E5'), 0.9, 0.7),
      '--line-strong': scodexStyle
        ? readableColor(mixColor(paper, ink, dark ? .28 : .23), textSurfaces, 3.2)
        : readableColor(highContrast ? (dark ? '#AAAAAA' : '#707070') : (dark ? '#505050' : '#D2D2D2'), textSurfaces, 3.2),
      '--shadow-sm': `0 1px 2px color-mix(in srgb, ${ink} ${dark ? 18 : 8}%, transparent)`,
      '--shadow-md': `0 10px 28px color-mix(in srgb, ${ink} ${dark ? 28 : 14}%, transparent)`,
    },
  };
}
