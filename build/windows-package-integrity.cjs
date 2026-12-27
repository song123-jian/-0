'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const application = require('../package.json');

const REQUIRED_ELECTRON_FILES = ['icudtl.dat', 'resources.pak'];
const DESKTOP_CAPTURE_FILE = 'resources/desktop/scodex-desktop-capture.exe';
const CANVAS_NATIVE_MODULE = /(?:^|\/)node_modules\/@napi-rs\/canvas-win32-x64-msvc\/[^/]+\.node$/i;

function normalizeArchivePath(entry) {
  if (typeof entry !== 'string' || !entry.length) throw new Error('ASAR 文件清单中包含无效路径。');
  const normalized = entry.replace(/^[\\/]+/, '').replaceAll('\\', '/');
  const segments = normalized.split('/');
  if (!normalized || segments.some(segment => !segment || segment === '.' || segment === '..')) {
    throw new Error(`ASAR 文件清单包含不安全路径：${entry}`);
  }
  return normalized;
}

function resolveInside(directory, relativePath) {
  const root = path.resolve(directory);
  const file = path.resolve(root, ...relativePath.split('/'));
  const relation = path.relative(root, file);
  if (!relation || relation === '..' || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation)) {
    throw new Error(`待校验路径超出应用目录：${relativePath}`);
  }
  return file;
}

async function assertDirectory(directory, label) {
  let stat;
  try {
    stat = await fs.lstat(directory);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`Windows 发行目录缺少 ${label}：${directory}`);
    throw error;
  }
  if (!stat.isDirectory()) throw new Error(`Windows 发行目录中的 ${label} 不是文件夹：${directory}`);
}

async function assertNonemptyFile(file, label, expectedSize) {
  let stat;
  try {
    stat = await fs.lstat(file);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`Windows 发行目录缺少 ${label}：${file}`);
    throw error;
  }
  const wrongSize = expectedSize === undefined ? stat.size <= 0 : stat.size !== expectedSize;
  if (!stat.isFile() || wrongSize) {
    const expected = expectedSize === undefined ? '非空普通文件' : `${expectedSize} 字节`;
    throw new Error(`Windows 发行目录中的 ${label} 不完整（要求 ${expected}）：${file}`);
  }
  return stat;
}

async function verifyWindowsAppOutput(appOutDir, options = {}) {
  const root = path.resolve(appOutDir);
  const expectedVersion = options.expectedVersion || application.version;
  const asarApi = options.asarApi || require('@electron/asar');

  await assertDirectory(root, '应用输出目录');
  const executables = (await fs.readdir(root, { withFileTypes: true }))
    .filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith('.exe'));
  if (!executables.length) throw new Error(`Windows 发行目录缺少应用 EXE：${root}`);
  for (const executable of executables) {
    await assertNonemptyFile(resolveInside(root, executable.name), `应用 EXE ${executable.name}`);
  }

  for (const relative of REQUIRED_ELECTRON_FILES) {
    await assertNonemptyFile(resolveInside(root, relative), `Electron 运行资源 ${relative}`);
  }

  await assertNonemptyFile(resolveInside(root, DESKTOP_CAPTURE_FILE), '桌面捕获组件 ' + DESKTOP_CAPTURE_FILE);

  const localesDirectory = resolveInside(root, 'locales');
  await assertDirectory(localesDirectory, 'Electron locales');
  const localeEntries = await fs.readdir(localesDirectory, { withFileTypes: true });
  const englishLocale = localeEntries.find(entry => entry.isFile() && entry.name.toLowerCase() === 'en-us.pak');
  if (!englishLocale) throw new Error(`Windows 发行目录缺少 Electron 语言包 locales/en-US.pak：${localesDirectory}`);
  await assertNonemptyFile(path.join(localesDirectory, englishLocale.name), 'Electron 语言包 locales/en-US.pak');

  const archiveRelative = 'resources/app.asar';
  const archivePath = resolveInside(root, archiveRelative);
  await assertNonemptyFile(archivePath, '应用 resources/app.asar');

  let packageManifest;
  let archiveEntries;
  try {
    packageManifest = JSON.parse(asarApi.extractFile(archivePath, 'package.json').toString('utf8'));
    archiveEntries = asarApi.listPackage(archivePath);
  } catch (error) {
    throw new Error(`Windows 发行目录中的 ${archiveRelative} 无法读取：${error.message}`, { cause: error });
  }
  if (packageManifest.version !== expectedVersion) {
    throw new Error(`应用 ASAR 版本不符：要求 ${expectedVersion}，实际 ${packageManifest.version || '缺失'}。`);
  }
  if (typeof packageManifest.main !== 'string' || !packageManifest.main.trim()) {
    throw new Error('应用 ASAR 的 package.json 缺少 main 入口。');
  }

  const entriesByPath = new Map();
  const unpackedFiles = [];
  for (const rawEntry of archiveEntries) {
    const relative = normalizeArchivePath(rawEntry);
    const archiveEntry = rawEntry.replace(/^[\\/]+/, '');
    const metadata = asarApi.statFile(archivePath, archiveEntry);
    entriesByPath.set(relative, metadata);
    if (metadata.unpacked && metadata.files === undefined) {
      if (!Number.isSafeInteger(metadata.size) || metadata.size < 0) {
        throw new Error(`ASAR 解包文件缺少有效长度：${relative}`);
      }
      unpackedFiles.push({ relative, metadata });
    }
  }

  const mainPath = normalizeArchivePath(packageManifest.main);
  if (!entriesByPath.has(mainPath)) throw new Error(`应用 ASAR 缺少主入口文件：${mainPath}`);

  if (!unpackedFiles.length) throw new Error('应用 ASAR 没有登记任何解包文件；Windows x64 原生模块无法随包校验。');
  const unpackedRoot = resolveInside(root, 'resources/app.asar.unpacked');
  await assertDirectory(unpackedRoot, 'resources/app.asar.unpacked');
  for (const { relative, metadata } of unpackedFiles) {
    await assertNonemptyFile(
      resolveInside(unpackedRoot, relative),
      `ASAR 解包文件 ${relative}`,
      metadata.size,
    );
  }

  const canvasNative = unpackedFiles.find(({ relative }) => CANVAS_NATIVE_MODULE.test(relative));
  if (!canvasNative || canvasNative.metadata.size === 0) {
    throw new Error('应用 ASAR 缺少或包含空的 Windows x64 @napi-rs/canvas 原生 .node 解包模块。');
  }

  return {
    appOutDir: root,
    version: packageManifest.version,
    executableCount: executables.length,
    unpackedFileCount: unpackedFiles.length,
    canvasNativeModule: canvasNative.relative,
  };
}

async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const { Arch } = require('electron-builder');
  if (context.arch !== Arch.x64) return;

  const { afterPack: verifySandboxPackage } = require('./windows-command-sandbox-assets.cjs');
  await verifySandboxPackage(context);
  const result = await verifyWindowsAppOutput(context.appOutDir);
  console.log(`Windows x64 发行资源校验通过：${result.version}，${result.unpackedFileCount} 个 ASAR 解包文件，桌面捕获组件齐全。`);
}

module.exports = { afterPack, verifyWindowsAppOutput };
module.exports.default = afterPack;