import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { activeTheme } from '../electron/appearance-theme.mjs';
const require = createRequire(import.meta.url);
const { normalizePreferences } = require('../electron/preferences.cjs');
const { normalizeAddress } = require('../electron/panel-browser.cjs');

test('legacy and malformed preferences get readable safe defaults', () => {
  for (const value of [undefined, null, [], 1]) {
    const defaults = normalizePreferences(value);
    assert.deepEqual(defaults, normalizePreferences());
    assert.equal(defaults.defaultMode, 'answer');
    assert.equal(defaults.railCollapsed, false);
    assert.equal(defaults.browserPanelOpen, false);
    assert.equal(defaults.browserPanelExpanded, false);
    assert.equal(defaults.fontSize, 16);
    assert.equal(defaults.contextAccess, 'manual');
  }
  assert.equal(normalizePreferences({ typographyVersion: 2, fontSize: 9 }).fontSize, 16);
  assert.equal(normalizePreferences({ typographyVersion: 2, fontSize: '20' }).fontSize, 16);
  const saved = normalizePreferences({ typographyVersion: 2, defaultMode: 'code', fontSize: 20, browserPanelOpen: false });
  assert.equal(saved.defaultMode, 'code');
  assert.equal(saved.fontSize, 20);
  assert.equal(saved.browserPanelOpen, false);
  assert.equal(normalizePreferences({ browserPanelOpen: true }).browserPanelOpen, true);
});
test('browser accepts web addresses, ports and search while rejecting privileged protocols', () => {
  assert.equal(normalizeAddress('example.com/docs'), 'https://example.com/docs');
  assert.equal(normalizeAddress('localhost:4178/path'), 'https://localhost:4178/path');
  assert.equal(normalizeAddress('http://127.0.0.1:1000/'), 'http://127.0.0.1:1000/');
  assert.equal(new URL(normalizeAddress('微软雅黑 字号')).searchParams.get('q'), '微软雅黑 字号');
  for (const value of ['', 'file:///C:/Windows/win.ini', 'javascript:alert(1)', 'data:text/html,hi',
    'https://user:password@example.com', 'https://', 'x'.repeat(4097)]) {
    assert.throws(() => normalizeAddress(value), Error);
  }
});

test('Scodex defaults preserve explicit and legacy palettes and the spelling preference', () => {
  const defaults = normalizePreferences();
  assert.equal(defaults.appearancePreset, 'scodex');
  assert.equal(defaults.themeMode, 'system');
  assert.equal(defaults.chatSpellCheck, true);
  const legacy = normalizePreferences({
    accentColor: '#123456', backgroundColor: '#F0F0F0', chatSpellCheck: false,
    separateThemePalettes: true, themePalettes: { dark: { foregroundColor: '#ABCDEF' } },
  });
  assert.equal(legacy.appearancePreset, 'scodex');
  assert.equal(legacy.accentColor, '#123456');
  assert.equal(legacy.backgroundColor, '#F0F0F0');
  assert.equal(legacy.themePalettes.dark.appearancePreset, 'scodex');
  assert.equal(legacy.themePalettes.dark.foregroundColor, '#ABCDEF');
  assert.equal(legacy.chatSpellCheck, false);
  assert.equal(activeTheme(legacy, 'light').appearancePreset, 'scodex');
  assert.equal(activeTheme({ ...defaults, separateThemePalettes: true }, 'dark').appearancePreset, 'scodex');
  assert.deepEqual(normalizePreferences(legacy), legacy);
  assert.equal(normalizePreferences({ appearancePreset: 'chatgpt', backgroundColor: '#F0F0F0' }).appearancePreset, 'chatgpt');
});
