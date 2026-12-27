import test from 'node:test';
import assert from 'node:assert/strict';
import { activeTheme, appearanceDefaults, appearancePresentation, fontStacks, restoreChatGptFonts, visualTheme } from '../src/lib/appearance.js';

test('Scodex appearance uses the readable system and monospace stacks', () => {
  const appearance = appearancePresentation(appearanceDefaults, 'light');

  assert.equal(appearance.attributes['data-appearance-preset'], 'scodex');
  assert.equal(appearance.style['--ui-font-family'], fontStacks.ui);
  assert.equal(appearance.style['--content-font-family'], fontStacks.ui);
  assert.equal(appearance.style['--code-font-family'], fontStacks.code);
  assert.equal(appearance.style['--mono-font'], fontStacks.code);
  assert.match(fontStacks.ui, /Microsoft YaHei UI/);
  assert.equal(appearance.style['--ui-font-size'], '16px');
  assert.equal(appearance.style['--chat-input-font-size'], '16px');
  assert.equal(appearance.style['--chat-output-font-size'], '16px');
  assert.equal(appearance.style['--code-font-size'], '14px');
});

test('Scodex light and dark palettes separate canvas, surfaces, text, and accessible actions', () => {
  const luminance = color => color.slice(1).match(/../g).map(value => parseInt(value, 16) / 255)
    .map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4)
    .reduce((sum, channel, index) => sum + channel * [.2126, .7152, .0722][index], 0);
  const ratio = (a, b) => {
    const x = luminance(a), y = luminance(b);
    return (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
  };
  const light = appearancePresentation(appearanceDefaults, 'light');
  const dark = appearancePresentation(appearanceDefaults, 'dark');
  assert.equal(light.style['--paper'], '#F8FAFD');
  assert.equal(light.style['--accent'], '#147A70');
  assert.equal(dark.style['--paper'], '#111923');
  assert.equal(dark.style['--accent'], '#62CDB9');
  for (const appearance of [light, dark]) {
    assert.notEqual(appearance.style['--surface'], appearance.style['--paper']);
    assert.notEqual(appearance.style['--surface-strong'], appearance.style['--surface']);
    assert.ok(ratio(appearance.style['--ink'], appearance.style['--paper']) >= 4.5);
    assert.ok(ratio(appearance.style['--muted'], appearance.style['--paper']) >= 4.5);
    assert.ok(ratio(appearance.style['--accent'], appearance.style['--paper']) >= 3);
    assert.ok(ratio(appearance.style['--line-strong'], appearance.style['--paper']) >= 3);
  }
});

test('legacy appearance migrates defaults while preserving explicit custom colours', () => {
  for (const mode of ['light', 'dark']) {
    const original = { ...appearanceDefaults, appearancePreset: 'scodex' };
    const migrated = visualTheme(original, mode);
    assert.equal(migrated.resolvedPreset, 'scodex');
    assert.equal(migrated.accentColor, mode === 'dark' ? '#62CDB9' : '#147A70');
    const custom = { ...original, accentColor: '#765432', backgroundColor: '#263544', foregroundColor: '#EEDDBB', contrast: 68 };
    const rendered = visualTheme(custom, mode);
    for (const key of ['accentColor', 'backgroundColor', 'foregroundColor', 'contrast']) assert.equal(rendered[key], custom[key]);
    const override = visualTheme({ ...custom, appearancePresetColors: { accentColor: '#123456' } }, mode);
    assert.equal(override.accentColor, '#123456');
  }
});

test('secondary text remains readable when custom backgrounds differ from the selected mode', () => {
  const luminance = color => color.slice(1).match(/../g).map(value => parseInt(value, 16) / 255)
    .map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4)
    .reduce((sum, channel, index) => sum + channel * [.2126, .7152, .0722][index], 0);
  for (const mode of ['light', 'dark']) {
    for (const [backgroundColor, foregroundColor] of [['#111111', '#f6c67d'], ['#ffffff', '#222222']]) {
      const { style } = appearancePresentation({ ...appearanceDefaults, appearancePreset: 'scodex',
        appearancePresetColors: { contrast: appearanceDefaults.contrast }, backgroundColor, foregroundColor }, mode);
      const a = luminance(style['--muted']), b = luminance(style['--paper']);
      assert.ok((Math.max(a, b) + .05) / (Math.min(a, b) + .05) >= 4.5, `${mode} ${backgroundColor}`);
    }
  }
});

test('custom font choices retain their selected families and use system fallbacks', () => {
  const appearance = appearancePresentation({
    ...appearanceDefaults,
    fontFamily: 'Segoe UI',
    contentFontFamily: 'Georgia',
    codeFontFamily: 'Cascadia Mono',
  }, 'dark');

  assert.equal(appearance.style['--ui-font-family'], `"Segoe UI", ${fontStacks.ui}`);
  assert.equal(appearance.style['--content-font-family'], `"Georgia", ${fontStacks.ui}`);
  assert.equal(appearance.style['--code-font-family'], `"Cascadia Mono", ${fontStacks.code}`);
});

test('old explicit font values survive and missing font names fall back by role', () => {
  const { style } = appearancePresentation({
    ...appearanceDefaults,
    appearancePreset: 'chatgpt',
    fontFamily: 'Microsoft YaHei',
    codeFontFamily: 'Scodex Fixture Missing Font',
    fontSize: 19,
    chatInputFontSize: 18,
    chatOutputFontSize: 20,
  }, 'dark');
  assert.equal(style['--ui-font-family'], `"Microsoft YaHei", ${fontStacks.ui}`);
  assert.equal(style['--content-font-family'], style['--ui-font-family']);
  assert.equal(style['--code-font-family'], `"Scodex Fixture Missing Font", ${fontStacks.code}`);
  assert.equal(style['--ui-font-size'], '19px');
  assert.equal(style['--chat-input-font-size'], '18px');
  assert.equal(style['--chat-output-font-size'], '20px');
});

test('font reset overrides a preset font without disturbing the preset or the other mode', () => {
  const preferences = {
    ...appearanceDefaults, separateThemePalettes: true, codeFontSize: 19, chatOutputFontSize: 18,
    themePalettes: {
      light: { appearancePreset: 'chatgpt', fontFamily: 'Georgia' },
      dark: { appearancePreset: 'raycast', fontFamily: 'Segoe UI', fontVariant: 'italic', appearancePresetColors: { accentColor: '#123456' } },
    },
  };
  // Exercise a font-bearing preset using the repository's actual preset data.
  const before = visualTheme(activeTheme(preferences, 'dark'), 'dark');
  assert.equal(before.resolvedPreset, 'raycast');
  assert.equal(before.presetFonts.codeFontFamily, '"Jetbrains Mono"');
  assert.notEqual(appearancePresentation(preferences, 'dark').style['--code-font-family'], fontStacks.code);
  const patch = restoreChatGptFonts(before);
  const after = {
    ...preferences,
    themePalettes: { ...preferences.themePalettes, dark: { ...preferences.themePalettes.dark, ...patch } },
  };
  assert.equal(appearancePresentation(after, 'light').style['--ui-font-family'], `"Georgia", ${fontStacks.ui}`);
  assert.equal(appearancePresentation(after, 'dark').style['--ui-font-family'], fontStacks.ui);
  assert.equal(appearancePresentation(after, 'dark').style['--content-font-family'], fontStacks.ui);
  assert.equal(appearancePresentation(after, 'dark').style['--code-font-family'], fontStacks.code);
  assert.equal(appearancePresentation(after, 'dark').style['--code-font-size'], '19px');
  assert.equal(appearancePresentation(after, 'dark').style['--chat-output-font-size'], '18px');
  assert.equal(appearancePresentation(after, 'dark').style['--accent'], '#123456');
});

