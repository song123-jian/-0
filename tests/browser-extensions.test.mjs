import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createBrowserExtensions } = require('../electron/browser-extensions.cjs');

test('extensions load into the shared manual session, persist, disable and remove without deleting source', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-browser-extensions-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'extension'), profile = path.join(root, 'profile');
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Test extension', version: '1.0', permissions: ['storage'] }));
  const loaded = new Map();
  const session = { loadExtension: async directory => { loaded.set(directory, true); return { id: 'test-id' }; },
    removeExtension: id => { assert.equal(id, 'test-id'); loaded.clear(); } };
  const manager = createBrowserExtensions({ session, root: profile });
  assert.equal((await manager.inspect(source)).permissions[0], 'storage');
  assert.equal((await manager.add(source))[0].loaded, true);
  assert.equal((await manager.list())[0].enabled, true);
  assert.equal((await manager.setEnabled(source, false))[0].loaded, false);
  const restarted = createBrowserExtensions({ session, root: profile });
  assert.equal((await restarted.restore())[0].enabled, false);
  assert.equal(loaded.size, 0);
  assert.equal((await restarted.setEnabled(source, true))[0].loaded, true);
  assert.equal((await restarted.remove(source)).length, 0);
  assert.equal((await fs.readFile(path.join(source, 'manifest.json'), 'utf8')).includes('Test extension'), true);
});

test('invalid extension manifest and corrupt registry do not overwrite their sources', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-browser-extensions-invalid-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'extension');
  await fs.mkdir(source);
  const manifest = path.join(source, 'manifest.json');
  await fs.writeFile(manifest, '{broken');
  const manager = createBrowserExtensions({ session: { loadExtension: async () => { throw Error('should not load'); } }, root });
  await assert.rejects(manager.add(source), /manifest.json/);
  assert.equal(await fs.readFile(manifest, 'utf8'), '{broken');
  const registry = path.join(root, 'browser-extensions.json');
  await fs.writeFile(registry, '{broken');
  await assert.rejects(manager.restore(), /原文件已保留/);
  assert.equal(await fs.readFile(registry, 'utf8'), '{broken');
});
