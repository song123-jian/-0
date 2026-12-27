import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { verifyWindowsAppOutput } = require('../build/windows-package-integrity.cjs');
const application = require('../package.json');
const { version } = application;
const offlineBuilder = require('../build/offline-builder.cjs');
const publicPortableBuilder = require('../build/public-portable-builder.cjs');
const nativePath = 'node_modules/@napi-rs/canvas-win32-x64-msvc/skia.win32-x64-msvc.node';
const nativeBytes = Buffer.from('native');
const desktopCapturePath = 'resources/desktop/scodex-desktop-capture.exe';
const packageBytes = Buffer.from(JSON.stringify({ version, main: 'electron/main.cjs' }));

async function fixture(t) {
  const tempRoot = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(tempRoot, 'scodex-package-integrity-'));
  t.after(async () => {
    const resolved = await fs.realpath(directory).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!resolved) return;
    assert.equal(resolved, directory);
    assert.equal(path.dirname(resolved), tempRoot);
    await fs.rm(resolved, { recursive: true });
  });

  const resources = path.join(directory, 'resources');
  const unpacked = path.join(resources, 'app.asar.unpacked');
  await fs.mkdir(path.join(directory, 'locales'), { recursive: true });
  await fs.mkdir(path.join(unpacked, path.dirname(nativePath)), { recursive: true });
  await fs.mkdir(path.join(resources, 'desktop'), { recursive: true });
  await fs.writeFile(path.join(directory, desktopCapturePath), 'capture');
  await fs.writeFile(path.join(directory, 'Scodex.exe'), 'exe');
  await fs.writeFile(path.join(directory, 'icudtl.dat'), 'icu');
  await fs.writeFile(path.join(directory, 'resources.pak'), 'pak');
  await fs.writeFile(path.join(directory, 'locales', 'en-US.pak'), 'locale');
  await fs.writeFile(path.join(resources, 'app.asar'), 'fixture-asar');
  await fs.writeFile(path.join(unpacked, nativePath), nativeBytes);

  const records = new Map([
    ['package.json', { size: packageBytes.length }],
    ['electron/main.cjs', { size: 1 }],
    [nativePath, { size: nativeBytes.length, unpacked: true }],
  ]);
  const asarApi = {
    extractFile(_archive, filename) {
      assert.equal(filename, 'package.json');
      return packageBytes;
    },
    listPackage() {
      return [...records.keys()].map(filename => `\\${filename.replaceAll('/', '\\')}`);
    },
    statFile(_archive, filename) {
      const normalized = filename.replaceAll('\\', '/');
      const metadata = records.get(normalized);
      if (!metadata) throw new Error(`Unknown fixture ASAR entry: ${filename}`);
      return metadata;
    },
  };
  return { directory, asarApi, unpacked };
}

test('accepts a complete Windows x64 application directory and all ASAR unpacked files', async t => {
  const { directory, asarApi } = await fixture(t);
  const result = await verifyWindowsAppOutput(directory, { asarApi });
  assert.equal(result.version, version);
  assert.equal(result.executableCount, 1);
  assert.equal(result.unpackedFileCount, 1);
  assert.equal(result.canvasNativeModule, nativePath);
});

test('rejects an application directory missing ICU runtime data', async t => {
  const { directory, asarApi } = await fixture(t);
  await fs.rm(path.join(directory, 'icudtl.dat'));
  await assert.rejects(verifyWindowsAppOutput(directory, { asarApi }), /缺少 Electron 运行资源 icudtl\.dat/);
});

test('rejects a missing Windows desktop capture executable', async t => {
  const { directory, asarApi } = await fixture(t);
  await fs.rm(path.join(directory, desktopCapturePath));
  await assert.rejects(verifyWindowsAppOutput(directory, { asarApi }), /缺少 桌面捕获组件/);
});

test('rejects an empty Windows desktop capture executable', async t => {
  const { directory, asarApi } = await fixture(t);
  await fs.writeFile(path.join(directory, desktopCapturePath), '');
  await assert.rejects(verifyWindowsAppOutput(directory, { asarApi }), /桌面捕获组件.+不完整/);
});

test('rejects an ASAR entry whose native module was omitted from app.asar.unpacked', async t => {
  const { directory, asarApi, unpacked } = await fixture(t);
  await fs.rm(path.join(unpacked, nativePath));
  await assert.rejects(verifyWindowsAppOutput(directory, { asarApi }), /缺少 ASAR 解包文件/);
});

test('all Windows release configurations validate the package before including handoff assets', () => {
  const standardHook = require(path.resolve(import.meta.dirname, '..', application.build.afterPack)).afterPack;
  assert.equal(application.build.afterPack, './build/windows-workbench-after-pack.cjs');
  assert.equal(typeof standardHook, 'function');
  assert.equal(require(path.resolve(import.meta.dirname, '..', application.build.afterPack)).default, standardHook);
  assert.equal(typeof offlineBuilder.afterPack, 'function');
  assert.equal(publicPortableBuilder.afterPack, offlineBuilder.afterPack);
  assert.ok(standardHook.toString().indexOf('await verify(context)') >= 0);
  assert.ok(standardHook.toString().indexOf('await verify(context)') < standardHook.toString().indexOf('await prepareBrowserHandoff('));

  const offlineHookSource = offlineBuilder.afterPack.toString();
  assert.ok(offlineHookSource.indexOf('verifyWindowsPackage(context)') >= 0);
  assert.ok(offlineHookSource.indexOf('verifyWindowsPackage(context)') < offlineHookSource.indexOf('createOfflineInventory(context)'));
});
