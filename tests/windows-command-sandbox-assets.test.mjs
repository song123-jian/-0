import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ensureSandboxAssets, verifySandboxAssets } = require('../build/windows-command-sandbox-assets.cjs');
const { build } = require('../package.json');
const offline = require('../build/offline-builder.cjs');
const { Arch } = require('electron-builder');
const { archive, files } = require('../electron/windows-command-sandbox-assets.json');
const runner = 'wxc-exec.exe';
const license = 'LICENSE-mxc.md';

async function fixture(t) {
  const tmp = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(tmp, 'scodex-mxc-assets-test-'));
  t.after(async () => {
    if (await fs.realpath(directory) === directory && path.dirname(directory) === tmp) {
      await fs.rm(directory, { recursive: true });
    }
  });
  return directory;
}

test('a same-size archive with the wrong SHA-512 never creates sandbox files', async t => {
  const directory = await fixture(t);
  const localArchive = path.join(directory, 'invalid.tgz');
  const output = path.join(directory, 'resources');
  const file = await fs.open(localArchive, 'wx');
  try { await file.truncate(archive.bytes); }
  finally { await file.close(); }
  await assert.rejects(ensureSandboxAssets(output, localArchive), /MXC 归档完整性校验失败/);
  await assert.rejects(fs.access(output), { code: 'ENOENT' });
});

test('an invalid existing file is rejected before provisioning and stays untouched', async t => {
  const directory = await fixture(t);
  const contents = Buffer.alloc(files[license].bytes, 0x61);
  const licensePath = path.join(directory, license);
  await fs.writeFile(licensePath, contents, { flag: 'wx' });
  await assert.rejects(ensureSandboxAssets(directory, path.join(directory, 'unused.tgz')), /校验失败.*LICENSE-mxc.md/);
  assert.deepEqual(await fs.readFile(licensePath), contents);
  assert.deepEqual(await fs.readdir(directory), [license]);
});

test('standard and offline Windows x64 packaging reject missing resources', async t => {
  const directory = await fixture(t);
  const afterPack = require(path.resolve(import.meta.dirname, '..', build.afterPack)).afterPack;
  const context = { electronPlatformName: 'win32', arch: Arch.x64, appOutDir: directory };
  assert.equal(offline.beforePack, build.beforePack);
  assert.ok(build.win.signExts.includes(`!${runner}`));
  assert.deepEqual(build.extraResources.find(item => item.to === 'windows-command-sandbox').filter, [runner, license]);
  await assert.rejects(verifySandboxAssets(path.join(directory, 'absent')), /缺失.*wxc-exec.exe.*LICENSE-mxc.md/);
  await assert.rejects(afterPack(context), /缺失.*wxc-exec.exe.*LICENSE-mxc.md/);
  await assert.rejects(offline.afterPack(context), /缺失.*wxc-exec.exe.*LICENSE-mxc.md/);
});
