'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { promisify } = require('node:util');
const { Arch } = require('electron-builder');
const manifest = require('../electron/windows-command-sandbox-assets.json');

const execFileAsync = promisify(execFile);
const resources = path.join('resources', 'windows-command-sandbox');
const sdk = `${manifest.package}@${manifest.version}`;
const assets = Object.entries(manifest.files);

async function statIfPresent(file) {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function hasExpectedContents(data, asset) {
  return data.length === asset.bytes && createHash('sha256').update(data).digest('hex') === asset.sha256;
}

async function missingAssets(directory) {
  const folder = await statIfPresent(directory);
  if (folder && !folder.isDirectory()) throw new Error(`Windows 沙箱资源路径必须为目录：${directory}`);
  const missing = [];
  for (const [name, asset] of assets) {
    const file = path.join(directory, name);
    const stat = await statIfPresent(file);
    if (!stat) {
      missing.push([name, asset]);
    } else if (!stat.isFile() || stat.size !== asset.bytes || !hasExpectedContents(await fs.readFile(file), asset)) {
      throw new Error(`Windows 沙箱资源校验失败：${file}`);
    }
  }
  return missing;
}

async function verifySandboxAssets(directory) {
  const missing = await missingAssets(directory);
  if (missing.length) {
    const names = missing.map(([name]) => name).join('、');
    throw new Error(`Windows 沙箱资源缺失（${names}）：${directory}`);
  }
}

async function readArchive(localArchive) {
  const { url, bytes, integrity } = manifest.archive;
  let data;
  if (localArchive) {
    const stat = await fs.stat(localArchive);
    if (!stat.isFile() || stat.size !== bytes) throw new Error(`MXC 归档大小不符：${localArchive}`);
    data = await fs.readFile(localArchive);
  } else {
    try {
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > bytes) throw new Error('MXC 归档超过预期大小。');
        chunks.push(chunk);
      }
      data = Buffer.concat(chunks, size);
    } catch (error) {
      throw new Error(`下载 ${sdk} 失败。可使用 npm run prepare:windows-sandbox -- <本地归档路径> 离线补齐。`, { cause: error });
    }
  }
  if (data.length !== bytes || `sha512-${createHash('sha512').update(data).digest('base64')}` !== integrity) {
    throw new Error(`MXC 归档完整性校验失败（${sdk}）。`);
  }
  return data;
}

async function ensureSandboxAssets(directory, localArchive) {
  const missing = await missingAssets(directory);
  if (!missing.length) return [];

  const archiveData = await readArchive(localArchive);
  const stage = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-mxc-'));
  const archiveFile = path.join(stage, 'sdk.tgz');
  const tar = process.platform === 'win32'
    ? path.join(process.env.SystemRoot || String.raw`C:\Windows`, 'System32', 'tar.exe')
    : 'tar';
  try {
    await fs.writeFile(archiveFile, archiveData, { flag: 'wx' });
    for (const [name, asset] of missing) {
      // Stream only the named, verified member to stdout. The archive never writes paths.
      const { stdout } = await execFileAsync(tar, ['-xOf', archiveFile, asset.member], {
        encoding: 'buffer', maxBuffer: asset.bytes, timeout: 30_000, windowsHide: true,
      });
      if (!hasExpectedContents(stdout, asset)) throw new Error(`MXC 归档中的资源校验失败：${name}`);
      await fs.writeFile(path.join(stage, name), stdout, { flag: 'wx' });
    }
    await fs.mkdir(directory, { recursive: true });
    await missingAssets(directory);
    for (const [name] of missing) {
      try {
        await fs.copyFile(path.join(stage, name), path.join(directory, name), constants.COPYFILE_EXCL);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
    await verifySandboxAssets(directory);
    return missing.map(([name]) => name);
  } finally {
    for (const file of [archiveFile, ...missing.map(([name]) => path.join(stage, name))]) {
      await fs.rm(file, { force: true });
    }
    await fs.rmdir(stage);
  }
}

function isWindowsX64({ electronPlatformName, arch }) {
  return electronPlatformName === 'win32' && arch === Arch.x64;
}

async function beforePack(context) {
  if (isWindowsX64(context)) await ensureSandboxAssets(path.join(context.packager.projectDir, resources));
}

async function afterPack(context) {
  if (isWindowsX64(context)) await verifySandboxAssets(path.join(context.appOutDir, resources));
}

module.exports = { beforePack, afterPack, ensureSandboxAssets, verifySandboxAssets };

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length > 1) {
    console.error('用法：npm run prepare:windows-sandbox -- [本地归档路径]');
    process.exitCode = 1;
  } else {
    ensureSandboxAssets(path.join(__dirname, '..', resources), args[0]).then(names => {
      console.log(names.length ? `已补齐 ${sdk} x64 资源：${names.join('、')}` : `${sdk} x64 资源校验通过。`);
    }).catch(error => {
      console.error(error.message);
      if (error.cause) console.error(error.cause.message);
      process.exitCode = 1;
    });
  }
}
