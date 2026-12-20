import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import storeModule from '../electron/settings-store.cjs';
import preferencesModule from '../electron/preferences.cjs';

const { createSettingsStore } = storeModule;
const { applyPreferencePatch } = preferencesModule;
const error = code => Object.assign(new Error(code), { code });

async function fixture(t) {
  const parent = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(parent, 'scodex-settings-store-'));
  t.after(async () => {
    const target = await fs.realpath(directory);
    assert.equal(path.dirname(target), parent);
    assert.ok(path.basename(target).startsWith('scodex-settings-store-'));
    await fs.rm(target, { recursive: true, force: true });
  });
  return path.join(directory, 'settings.json');
}
const save = (store, update) => store.write(current => ({ preferences: applyPreferencePatch(current.preferences, update) }));

test('first save accepts new, missing and null preferences and preserves unrelated fields', async t => {
  const file = await fixture(t);
  const store = createSettingsStore(file);
  assert.deepEqual(await store.read(), {});
  for (const initial of [undefined, { marker: ['keep'] }, { marker: ['keep'], preferences: null }, { marker: ['keep'], preferences: { futureVersion: { enabled: true } } }]) {
    if (initial) await fs.writeFile(file, JSON.stringify(initial));
    const result = await save(store, { separateThemePalettes: true, appearanceAdvancedOpen: false, themePalettes: { dark: { backgroundColor: '#101111' } } });
    assert.equal(result.preferences.separateThemePalettes, true);
    assert.equal(result.preferences.appearanceAdvancedOpen, false);
    assert.equal(result.preferences.themePalettes.dark.backgroundColor, '#101111');
    assert.equal(result.preferences.themePalettes.light.backgroundColor, null);
    assert.deepEqual(result.marker, initial?.marker);
    assert.deepEqual(result.preferences.futureVersion, initial?.preferences?.futureVersion);
    assert.deepEqual(await store.read(), result);
  }
});

test('ordered patches preserve sibling palette settings and merge nested overrides', async t => {
  const file = await fixture(t);
  const store = createSettingsStore(file);
  await Promise.all([
    save(store, { themePalettes: { light: { accentColor: '#224466' }, dark: { appearancePresetColors: { accentColor: '#445566' }, appearancePresetFonts: { fontFamily: 'system' } } } }),
    save(store, { themePalettes: { dark: { appearancePresetColors: { backgroundColor: '#000000' }, appearancePresetFonts: { codeFontFamily: 'default' } } } }),
    save(store, { fontSize: 18 }),
  ]);
  const { preferences } = await store.read();
  assert.equal(preferences.themePalettes.light.accentColor, '#224466');
  assert.equal(preferences.themePalettes.dark.appearancePresetColors.accentColor, '#445566');
  assert.equal(preferences.themePalettes.dark.appearancePresetColors.backgroundColor, '#000000');
  assert.equal(preferences.themePalettes.dark.appearancePresetFonts.fontFamily, 'system');
  assert.equal(preferences.themePalettes.dark.appearancePresetFonts.codeFontFamily, 'default');
  assert.equal(preferences.fontSize, 18);
});

test('invalid JSON, shape and UTF-8 keep the exact file and a later valid save recovers', async t => {
  const file = await fixture(t);
  const store = createSettingsStore(file);
  for (const bytes of [Buffer.from('{"unfinished":'), Buffer.from('[]'), Buffer.from('{"preferences":false}'), Buffer.from([0x7b, 0xff, 0x7d])]) {
    await fs.writeFile(file, bytes);
    await assert.rejects(save(store, { themeMode: 'dark' }), { code: 'SETTINGS_INVALID' });
    assert.deepEqual(await fs.readFile(file), bytes);
  }
  await fs.writeFile(file, '{"restored":true}');
  assert.equal((await save(store, { themeMode: 'dark' })).restored, true);
  assert.equal((await store.read()).preferences.themeMode, 'dark');
});

test('read denial never reaches the writer and filesystem write failures leave bytes intact', async t => {
  const file = await fixture(t);
  const original = Buffer.from('{"marker":"untouched"}');
  await fs.writeFile(file, original);
  let writes = 0;
  const denied = createSettingsStore(file, { read: async () => { throw error('EACCES'); }, write: async () => { writes++; } });
  await assert.rejects(save(denied, { themeMode: 'dark' }), { code: 'SETTINGS_ACCESS' });
  assert.equal(writes, 0);
  for (const [osCode, code] of [['EPERM', 'SETTINGS_ACCESS'], ['EBUSY', 'SETTINGS_BUSY'], ['ENOSPC', 'SETTINGS_DISK_FULL'], ['EIO', 'SETTINGS_WRITE']]) {
    let fail = true;
    const store = createSettingsStore(file, { write: async (target, bytes) => { if (fail) throw error(osCode); return fs.writeFile(target, bytes); } });
    await assert.rejects(save(store, { themeMode: 'dark' }), { code });
    assert.deepEqual(await fs.readFile(file), original);
    fail = false;
    assert.equal((await save(store, { themeMode: 'light' })).preferences.themeMode, 'light');
    await store.flush();
    await fs.writeFile(file, original);
  }
});

test('unsupported setting keys and malformed palette patches fail before writing', async t => {
  const file = await fixture(t);
  const store = createSettingsStore(file);
  await fs.writeFile(file, '{ "marker": "untouched" }');
  await assert.rejects(save(store, { typo: true }), /无法识别/);
  for (const themePalettes of [null, { night: {} }, { dark: false }, { dark: { fontSize: 16 } }]) {
    await assert.rejects(save(store, { themePalettes }), /配色格式/);
  }
  assert.equal(await fs.readFile(file, 'utf8'), '{ "marker": "untouched" }');
});
