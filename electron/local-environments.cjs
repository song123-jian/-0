const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { runAgentCommand } = require('./agent-command.cjs');
const { cleanText } = require('./dev-services.cjs');
const { createJsonStore } = require('./storage.cjs');

const PLATFORMS = ['default', 'win32', 'darwin', 'linux'];
const SCRIPT_LIMIT = 16_000;
const emptyScripts = () => ({ default: '', win32: '', darwin: '', linux: '' });
const emptyEnvironment = () => ({ name: '', setup: emptyScripts(), cleanup: emptyScripts(), actions: [] });
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function scripts(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('脚本配置无效。');
  const result = emptyScripts();
  for (const key of PLATFORMS) {
    const command = value[key] ?? '';
    if (typeof command !== 'string' || command.length > SCRIPT_LIMIT || command.includes('\0') || cleanText(command) !== command) throw new Error('脚本包含无效内容或秘密值。');
    result[key] = command;
  }
  if (Object.keys(value).some(key => !PLATFORMS.includes(key))) throw new Error('脚本平台无效。');
  return result;
}

function normalize(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('环境配置无效。');
  const name = value.name ?? '';
  if (typeof name !== 'string' || name.length > 80 || /[\x00-\x1f]/.test(name)) throw new Error('环境名称无效。');
  if (!Array.isArray(value.actions) || value.actions.length > 12) throw new Error('自定义操作最多 12 项。');
  const actions = value.actions.map(action => {
    if (!action || typeof action !== 'object' || !/^[a-z0-9-]{1,40}$/i.test(action.id || '') || typeof action.name !== 'string' || !action.name.trim() || action.name.length > 80 || /[\x00-\x1f]/.test(action.name)) throw new Error('自定义操作无效。');
    return { id: action.id, name: action.name.trim(), scripts: scripts(action.scripts) };
  });
  if (new Set(actions.map(action => action.id)).size !== actions.length) throw new Error('自定义操作 ID 重复。');
  return { name: name.trim(), setup: scripts(value.setup), cleanup: scripts(value.cleanup), actions };
}

function selected(scriptsByPlatform, platform = process.platform) {
  return (scriptsByPlatform[platform] || scriptsByPlatform.default || '').trim();
}

async function configPath(root) {
  const resolved = await fs.realpath(root);
  if (!(await fs.stat(resolved)).isDirectory()) throw new Error('项目目录无效。');
  const directory = path.join(resolved, '.codex');
  try { if ((await fs.lstat(directory)).isSymbolicLink()) throw new Error('环境配置目录不能是链接。'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return path.join(directory, 'scodex-environment.json');
}

function createLocalEnvironments(trustRoot) {
  const trustStore = trustRoot ? createJsonStore(path.join(trustRoot, 'trusted-environments.json'), {}) : null;
  const queues = new Map();
  async function read(root) {
    const file = await configPath(root);
    let bytes;
    try {
      if ((await fs.lstat(file)).isSymbolicLink()) throw new Error('环境配置不能是链接。');
      bytes = await fs.readFile(file);
    } catch (error) { if (error.code === 'ENOENT') return { path: file, revision: '', config: emptyEnvironment() }; throw error; }
    if (bytes.length > 256_000) throw new Error('环境配置过大。');
    try {
      const revision = hash(bytes);
      const trusted = !trustStore || (await trustStore.read())[path.dirname(path.dirname(file))] === revision;
      return { path: file, revision, trusted, config: normalize(JSON.parse(bytes.toString('utf8'))) };
    }
    catch (error) { throw new Error('环境配置无法读取，原文件已保留：' + error.message); }
  }
  async function save(root, expectedRevision, value) {
    const file = await configPath(root);
    const previous = queues.get(file) || Promise.resolve();
    const operation = previous.then(async () => {
      const current = await read(root);
      if (current.revision !== expectedRevision) throw new Error('环境配置已被其他操作修改，请刷新后合并。');
      const config = normalize(value);
      await fs.mkdir(path.dirname(file), { recursive: true });
      const temporary = `${file}.${crypto.randomUUID()}.tmp`;
      try { await fs.writeFile(temporary, JSON.stringify(config, null, 2) + '\n', { flag: 'wx' }); await fs.rename(temporary, file); }
      catch (error) { await fs.rm(temporary, { force: true }).catch(() => {}); throw error; }
      const saved = await read(root);
      if (trustStore) await trustStore.update(data => ({ ...data, [path.dirname(path.dirname(file))]: saved.revision }));
      return read(root);
    });
    queues.set(file, operation.catch(() => {}));
    return operation;
  }
  async function run(root, directory, kind, actionId, environment) {
    const { config, trusted } = await read(root);
    if (!trusted) throw new Error('项目环境脚本尚未在本机确认，请在设置页检查并保存。');
    const scriptsByPlatform = kind === 'action' ? config.actions.find(action => action.id === actionId)?.scripts : config[kind];
    if (!scriptsByPlatform || !['setup', 'cleanup', 'action'].includes(kind)) throw new Error('环境操作不存在。');
    const command = selected(scriptsByPlatform);
    if (!command) return { skipped: true, ok: true, output: '' };
    const realDirectory = await fs.realpath(directory);
    const result = await runAgentCommand({ command, cwd: realDirectory, timeoutMs: 120_000,
      environment: { ...environment, CODEX_SOURCE_TREE_PATH: await fs.realpath(root), CODEX_WORKTREE_PATH: realDirectory } });
    return { ...result, output: cleanText(result.output) };
  }
  return { read, save, run };
}

module.exports = { createLocalEnvironments, emptyEnvironment, normalize, selected };
