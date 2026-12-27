const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { CATALOG, execute } = require('./workspace-tools.cjs');

const DEFINITIONS = Object.freeze([
  { id: 'node', name: 'Node.js', impact: '运行 JavaScript 项目、开发服务及 Node 工具。', pattern: /^v(\d+\.\d+\.\d+)\s*$/, minimum: [20, 0], target: CATALOG.node.version },
  { id: 'npm', name: 'npm', impact: '安装 JavaScript 项目依赖并运行项目脚本。', pattern: /^(\d+\.\d+\.\d+)\s*$/, minimum: [9, 0], target: '随 Node.js 提供' },
  { id: 'python', name: 'Python', impact: '执行 Python 脚本与文档、表格等处理工具。', pattern: /^Python (\d+\.\d+\.\d+)/, minimum: [3, 10], target: CATALOG.python.version },
  { id: 'pip', name: 'pip', impact: '为 Python 工具安装项目所需的第三方库。', pattern: /^pip (\d+\.\d+(?:\.\d+)?)(?:\s|$)/, minimum: [23, 0], target: CATALOG.pip.version },
  { id: 'git', name: 'Git', impact: '管理版本、查看差异、创建分支与工作树。', pattern: /^git version (\d+\.\d+\.\d+(?:\.windows\.\d+)?)/, minimum: [2, 30], target: CATALOG.git.version },
]);
const shortError = error => String(error?.message || error).slice(0, 500);

async function isFile(file) {
  if (!file) return false;
  try { return (await fs.stat(file)).isFile(); }
  catch (error) { if (['ENOENT', 'ENOTDIR'].includes(error.code)) return false; throw error; }
}

async function findExecutable(names, environment) {
  const value = Object.entries(environment).find(([key]) => key.toLowerCase() === 'path')?.[1] || '';
  for (const directory of value.split(path.delimiter)) {
    const absolute = directory.replace(/^"|"$/g, '');
    // Store aliases may launch an installer. Detection must remain read-only.
    if (!path.isAbsolute(absolute) || /[\\/]Microsoft[\\/]WindowsApps(?:[\\/]|$)/i.test(absolute)) continue;
    for (const name of names) {
      const file = path.join(absolute, name);
      if (await isFile(file)) return file;
    }
  }
  return null;
}

async function probe(definition, file, args, source, { runCommand = execute, environment = process.env, pinned = false } = {}) {
  if (!file || !await isFile(file)) return { status: 'missing', source, path: file || '', version: '', detail: '未找到可执行文件。' };
  try {
    const output = await runCommand(file, args, { env: environment, cwd: path.dirname(file), timeoutMs: 10_000 });
    const version = String(output).match(definition.pattern)?.[1];
    if (!version) return { status: 'error', source, path: file, version: '', detail: '命令已运行，但未返回可识别的版本。' };
    const [major, minor] = version.split('.').map(Number);
    const [minimumMajor, minimumMinor] = definition.minimum;
    const compatible = major > minimumMajor || (major === minimumMajor && minor >= minimumMinor);
    const pinnedVersion = pinned && definition.id !== 'npm' ? definition.target : null;
    if (!compatible || (definition.id === 'python' && major !== 3) || (pinnedVersion && version !== pinnedVersion)) {
      return { status: 'incompatible', source, path: file, version, detail: pinnedVersion ? `专用环境需要 ${pinnedVersion}。` : `需要 ${minimumMajor}.${minimumMinor} 或更高的兼容版本。` };
    }
    return { status: 'ready', source, path: file, version, detail: '实际版本命令执行成功。' };
  } catch (error) { return { status: 'error', source, path: file, version: '', detail: shortError(error) }; }
}

async function detectRuntimeEnvironment({ tools, enabled = true, terminalShell = 'powershell', cliPath, environment = process.env, runCommand = execute } = {}) {
  let active = null, managedError = '';
  try { active = await tools.diagnosticPaths(); } catch (error) { managedError = shortError(error); }
  const systemNode = await findExecutable(['node.exe'], environment);
  const systemPython = await findExecutable(['python.exe', 'python3.exe'], environment);
  const systemGit = await findExecutable(['git.exe'], environment);
  const commandFor = (id, node, python, git) => {
    if (id === 'node') return [node, ['--version']];
    if (id === 'npm') return [node, [node && path.join(path.dirname(node), 'node_modules/npm/bin/npm-cli.js'), '--version']];
    if (id === 'python') return [python, ['--version']];
    if (id === 'pip') return [python, ['-m', 'pip', '--version']];
    return [git, ['--version']];
  };
  const managedNode = active && path.join(active.nodeDirectory, 'node.exe');
  const managedPython = active && path.join(active.pythonDirectory, 'python.exe');
  const managedGit = active?.gitDirectory && path.join(active.gitDirectory, 'git.exe');
  const inspect = async (definition, command, source, pinned) => {
    const [file, args] = command;
    if (definition.id === 'npm' && file && !await isFile(args[0])) {
      return { status: 'missing', source, path: args[0], version: '', detail: '未找到与 Node.js 配套的 npm。' };
    }
    return probe(definition, file, args, source, { runCommand, environment, pinned });
  };
  const items = await Promise.all(DEFINITIONS.map(async definition => {
    const [managed, system] = await Promise.all([
      inspect(definition, commandFor(definition.id, managedNode, managedPython, managedGit), 'scodex', true),
      inspect(definition, commandFor(definition.id, systemNode, systemPython, systemGit), 'system', false),
    ]);
    if (managedError) managed.detail = managedError;
    const effective = enabled ? managed : system;
    return { ...definition, pattern: undefined, minimum: undefined, ...effective, managed, system, repairable: managed.status !== 'ready', required: true };
  }));
  const windows = environment.SystemRoot || environment.SYSTEMROOT || 'C:\\Windows';
  const cmd = terminalShell === 'cmd';
  const shellPath = cmd ? path.join(windows, 'System32/cmd.exe') : path.join(windows, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const shell = await probe({ id: 'shell', pattern: cmd ? /(\d+\.\d+\.\d+)/ : /^(\d+\.\d+(?:\.\d+)?)/, minimum: cmd ? [6, 1] : [5, 1] }, shellPath,
    cmd ? ['/d', '/c', 'ver'] : ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.ToString()'], 'windows', { runCommand, environment });
  items.push({ id: 'shell', name: cmd ? '命令提示符' : 'Windows PowerShell', ...shell, impact: '提供集成终端与本机命令执行。', required: true, repairable: false,
    advice: shell.status === 'ready' ? '' : '这是 Windows 系统组件，请先通过 Windows 设置或系统修复恢复。不会下载替代程序。' });
  if (cliPath) {
    const cli = await probe({ id: 'cli', pattern: /^codex(?:-cli)?\s+([^\s]+)/, minimum: [0, 1] }, cliPath, ['--version'], 'scodex-cli', { runCommand, environment });
    items.push({ id: 'cli', name: 'Codex CLI', ...cli, impact: '为使用 Codex CLI 的任务引擎提供支持。', required: false, repairable: false,
      advice: cli.status === 'ready' ? '' : '独立 CLI 由完整 Scodex 安装和“配置”页中的 CLI 更新管理。专用工具安装不会替换此文件。' });
  }
  const missing = items.filter(item => item.required && item.status !== 'ready').length;
  return { detectedAt: new Date().toISOString(), ok: missing === 0, missing, enabled, terminalShell,
    repairableCount: items.filter(item => item.repairable).length, managedDirectory: active?.runtime || '', managedError, items };
}

function createRuntimeEnvironment({ tools, getContext = () => ({}), beforeDownload, onProgress = () => {} }) {
  let repairing;
  const check = async () => detectRuntimeEnvironment({ tools, ...await getContext() });
  const repair = () => {
    if (repairing) return repairing;
    const operationId = crypto.randomUUID();
    repairing = (async () => {
      onProgress({ operationId, stage: 'check', message: '正在检测执行环境。' });
      const before = await check();
      if (!before.repairableCount) return { ok: true, unchanged: true, report: before, tools: await tools.status(), output: '专用工具均已通过实际命令检测，无需下载安装。' };
      const result = await tools.repair({ operationId, beforeDownload });
      onProgress({ operationId, stage: 'recheck', message: '正在复检安装结果。' });
      const report = await check();
      return { ...result, ok: result.ok && report.repairableCount === 0, report, operationId };
    })().then(result => {
      onProgress({ operationId, stage: result.ok ? 'complete' : 'error', message: result.ok ? '检测与安装已完成。' : '安装未完成，原有工具已保留。' });
      return result;
    }, error => {
      onProgress({ operationId, stage: 'error', message: shortError(error) });
      throw error;
    }).finally(() => { repairing = null; });
    return repairing;
  };
  return { check, repair, get busy() { return Boolean(repairing); } };
}

module.exports = { DEFINITIONS, createRuntimeEnvironment, detectRuntimeEnvironment, findExecutable, probe };
