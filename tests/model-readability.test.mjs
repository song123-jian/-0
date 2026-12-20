import test from 'node:test';
import assert from 'node:assert/strict';
import { appearanceDefaults, appearancePresentation } from '../src/lib/appearance.js';

const luminance = color => color.slice(1).match(/../g).map(value => parseInt(value, 16) / 255)
  .reduce((total, v, i) => total + (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4) * [.2126, .7152, .0722][i], 0);
const ratio = (a, b) => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05);

test('text, disabled actions and focus remain readable under custom palettes and contrast extremes', () => {
  for (const mode of ['light', 'dark']) for (const backgroundColor of ['#FFFFFF', '#111111', '#765432', '#777777']) {
    for (const contrast of [0, 50, 100]) {
      const preferences = { ...appearanceDefaults, appearancePreset: 'scodex', backgroundColor,
        foregroundColor: backgroundColor, contrast, appearancePresetColors: { backgroundColor, foregroundColor: backgroundColor, contrast } };
      const original = structuredClone(preferences);
      const { style } = appearancePresentation(preferences, mode);
      assert.ok(ratio(style['--ink'], style['--paper']) >= 4.5);
      assert.ok(ratio(style['--muted'], style['--paper']) >= 4.5);
      assert.ok(ratio(style['--disabled-ink'], style['--disabled-surface']) >= 4.5);
      assert.ok(ratio(style['--error-ink'], style['--paper']) >= 4.5);
      assert.ok(ratio(style['--error-ink'], style['--surface-strong']) >= 4.5);
      assert.ok(ratio(style['--focus-ring'], style['--paper']) >= 3);
      assert.ok(ratio(style['--line-strong'], style['--paper']) >= 3);
      assert.deepEqual(preferences, original);
    }
  }
});

test('primary action foreground follows dark and light accents for normal and hover states', () => {
  for (const accentColor of ['#303436', '#FFFFFF', '#777777', '#FFFF00', '#000000', '#176C5B']) {
    const { style } = appearancePresentation({ ...appearanceDefaults, appearancePreset: 'scodex',
      appearancePresetColors: { accentColor } }, 'light');
    assert.ok(ratio(style['--accent'], style['--accent-fill-ink']) >= 4.5);
    assert.ok(ratio(style['--accent-hover'], style['--accent-hover-ink']) >= 4.5);
  }
});
