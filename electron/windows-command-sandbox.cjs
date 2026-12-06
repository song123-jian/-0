'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isWithin } = require('./permission-policy.cjs');
const { quoteWindowsArgument } = require('./scheduled-background.cjs');

// Microsoft MXC 1.1.0, Windows x64 runner from the verified SDK distribution.
const RUNNER_SHA256 = '6d466c6b0109bab4bcace6738e11f886d801ea977346db49707488fcbd3afc8a';

async function verifiedRunner(executable) {
  const stat = await fs.lstat(executable).catch(error => {
    if (error.code === 'ENOENT') throw new Error('缺少 Scodex 随附的 Windows 命令隔离组件。');
    throw error;
  });
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== 12_700_520
    || createHash('sha256').update(await fs.readFile(executable)).digest('hex') !== RUNNER_SHA256) {
    throw new Error('Windows 命令隔离组件校验失败。');
  }
  return fs.realpath(executable);
}

async function protectedLocations(paths) {
  const targets = [];
  const existingPath = location => fs.realpath(location).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  for (const location of paths) {
    let target = path.resolve(location);
    const real = await existingPath(target);
    if (real) {
      targets.push(target, real);
      continue;
    }
    // MXC can deny creation of a direct child, but requires its parent to exist.
    // Deny the first missing ancestor when the entire subtree is absent.
    let parent = path.dirname(target);
    while (parent !== target) {
      const realParent = await existingPath(parent);
      if (realParent) {
        targets.push(target, path.join(realParent, path.basename(target)));
        break;
      }
      target = parent;
      parent = path.dirname(target);
    }
  }
  return [...new Map(targets.map(target => [target.toLowerCase(), target])).values()];
}

async function trustedTools(toolsDirectory) {
  if (!toolsDirectory) return [];
  const stat = await fs.lstat(toolsDirectory).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!stat) return [];
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('工作空间工具目录必须为本机目录。');
  const parent = await fs.realpath(path.dirname(toolsDirectory));
  const resolved = await fs.realpath(toolsDirectory);
  if (!isWithin(parent, resolved) || path.dirname(resolved).toLowerCase() !== parent.toLowerCase()) {
    throw new Error('工作空间工具目录超出了 Scodex 管理范围。');
  }
  return [resolved];
}

async function runWindowsSandbox({ executable, homeBase, workspaceRoot, settings, protectedPaths = [], toolsDirectory,
  cwd, powershell, powershellArgs, script, environment, signal, duration, execute }) {
  if (process.platform !== 'win32' || process.arch !== 'x64' || !['read-only', 'workspace-write'].includes(settings?.sandboxMode)) {
    throw new Error('当前平台无法启动 Scodex 的 Windows 命令隔离组件。');
  }
  signal?.throwIfAborted();

  const [root, directory, runtime, tools] = await Promise.all([
    fs.realpath(workspaceRoot), fs.realpath(cwd), verifiedRunner(executable), trustedTools(toolsDirectory),
  ]);
  if (!isWithin(root, directory)) throw new Error('受限命令的工作目录必须在项目内。');
  const deniedPaths = await protectedLocations([...protectedPaths, path.dirname(runtime)]);
  if (deniedPaths.some(target => isWithin(target, root) || isWithin(target, directory))) {
    throw new Error('项目或命令目录位于 Scodex 的受保护目录中。');
  }

  await fs.mkdir(homeBase, { recursive: true });
  const base = await fs.realpath(homeBase);
  if (isWithin(root, base)) throw new Error('命令隔离的运行目录必须位于项目范围外。');
  const home = await fs.mkdtemp(path.join(base, 'command-'));
  try {
    const scratch = path.join(home, 'temp');
    const entry = path.join(home, 'command.ps1');
    const config = path.join(home, 'policy.json');
    await fs.mkdir(scratch);
    // Windows PowerShell 5.1 requires an encoding marker for Unicode script files.
    await fs.writeFile(entry, Buffer.from('\ufeff' + script, 'utf16le'), { flag: 'wx' });

    const metadata = [...new Set([root, directory])].flatMap(dir =>
      ['.git', '.codex', '.agents', '.scodex'].map(name => path.join(dir, name)));
    const writeProject = settings.sandboxMode === 'workspace-write';
    // The prior backend permitted unrestricted shell networking only with all three settings enabled.
    const unrestrictedNetwork = settings.networkAccess === true && settings.allowLocalBinding === true
      && settings.networkDomains?.includes('*') === true;
    const network = unrestrictedNetwork ? 'allow' : 'deny';
    const windows = process.env.SystemRoot || 'C:\\Windows';
    const system32 = path.join(windows, 'System32');
    const env = Object.fromEntries(Object.entries(environment)
      .filter(([key, value]) => /^[^=\0]+$/.test(key) && typeof value === 'string' && !value.includes('\0') && !/^(?:CODEX_|MXC_)/i.test(key))
      .map(([key, value]) => [key.toUpperCase(), value]));
    Object.assign(env, { SYSTEMROOT: windows, WINDIR: windows, LOCALAPPDATA: scratch, APPDATA: scratch, TEMP: scratch, TMP: scratch });
    // Keep Node's module loader in the project when the drive root is inaccessible.
    if (tools.length) env.NODE_OPTIONS = '--preserve-symlinks --preserve-symlinks-main';
    const cmd = [powershell, ...powershellArgs, '-File', entry].map(quoteWindowsArgument).join(' ');
    const policy = {
      version: '1.0.0',
      containment: 'processcontainer',
      lifecycle: { destroyOnExit: true, preservePolicy: false },
      process: { commandLine: cmd, cwd: directory, timeout: duration + 1000, inheritDefaultEnv: false,
        env: Object.entries(env).map(([key, value]) => key + '=' + value) },
      filesystem: {
        readwritePaths: writeProject ? [root, scratch] : [scratch],
        readonlyPaths: [...(writeProject ? [] : [root]), entry, ...tools, ...metadata],
        deniedPaths,
      },
      network: { egress: { default: network }, ingress: { default: network, hostLoopback: network } },
      // PowerShell needs Win32k startup. Keep its desktop and UI objects inside the container.
      ui: { disable: false, clipboard: 'none', injection: false },
      processContainer: { ui: { isolation: 'container', desktopSystemControl: false, systemSettings: 'none', ime: false } },
    };
    await fs.writeFile(config, JSON.stringify(policy), { flag: 'wx' });
    signal?.throwIfAborted();
    return await execute(runtime, ['--config', config], { cwd: home, environment: {
      SystemRoot: windows, WINDIR: windows, Path: [system32, windows].join(path.delimiter),
      TEMP: home, TMP: home, LOCALAPPDATA: home,
    } });
  } finally {
    if (await fs.realpath(home).catch(() => null) === home && path.dirname(home) === base) {
      await fs.rm(home, { recursive: true, force: true }).catch(() => {});
    }
  }
}

module.exports = { runWindowsSandbox };
