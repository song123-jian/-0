const fs = require('node:fs/promises');
const path = require('node:path');
const { atomicWrite } = require('./atomic-file.cjs');
const { normalizeAgentSettings } = require('./agent-settings.cjs');

const KEYS = [...new Set([...Object.keys(normalizeAgentSettings()), 'networkAccess', 'networkDomains', 'allowLocalBinding'])];
function workspaceSettingsPaths(workspace) {
  const files = [];
  for (let directory = path.resolve(workspace); ; directory = path.dirname(directory)) {
    files.push(path.join(directory, '.scodex', 'codex-settings.json'));
    if (path.dirname(directory) === directory) break;
  }
  return files;
}

function createAgentSettingsStore(root) {
  const sharedPath = root && path.join(root, 'codex-settings.json');
  let shared = normalizeAgentSettings();
  let sharedError = '';
  let sharedKeys = [];
  let workspacePath;
  let workspaceError = '';
  let overrides = {};
  let inherited = {};
  let inheritedFrom = [];
  let inheritedErrors = [];
  let inheritedSettingSources = {};
  let queue = Promise.resolve();

  function enqueue(action) {
    const operation = queue.then(action);
    queue = operation.catch(() => {});
    return operation;
  }

  function snapshot() {
    const effective = normalizeAgentSettings({ ...shared, ...inherited, ...overrides });
    const workspaceErrors = [...inheritedErrors, workspaceError].filter(Boolean).join('\n');
    const source = key => Object.hasOwn(overrides, key) ? { scope: 'project', path: workspacePath }
      : Object.hasOwn(inheritedSettingSources, key) ? { scope: 'ancestor', path: inheritedSettingSources[key] }
        : sharedKeys.includes(key) ? { scope: 'personal', path: sharedPath } : { scope: 'default' };
    const effectiveSources = Object.fromEntries(Object.entries(effective).map(([key, value]) =>
      [key, { ...source(key), value }]));
    if (!effective.availableReasoningEfforts.includes((overrides.defaultReasoningEffort ?? inherited.defaultReasoningEffort ?? shared.defaultReasoningEffort))) {
      effectiveSources.defaultReasoningEffort = { ...source('availableReasoningEfforts'), value: effective.defaultReasoningEffort };
    }
    return {
      agentSettings: effective,
      agentSettingsError: [sharedError, workspaceErrors].filter(Boolean).join('\n'),
      agentSettingsScopes: {
        shared: { settings: shared, path: sharedPath || '', error: sharedError },
        workspace: {
          settings: effective, path: workspacePath || '', error: workspaceErrors,
          inherited: !Object.keys(overrides).length, inheritedFrom: [...inheritedFrom], effectiveSources,
        },
      },
    };
  }
  async function read(file, label) {
    try {
      const value = JSON.parse(await fs.readFile(file, 'utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid object');
      return { value: Object.fromEntries(Object.entries(value).filter(([key]) => KEYS.includes(key))), error: '' };
    } catch (error) {
      return { value: {}, error: error.code === 'ENOENT' ? '' : `${label}配置无法读取；请修正文件或重新保存设置。` };
    }
  }
  function load(workspace) {
    const [file, ...ancestors] = workspaceSettingsPaths(workspace);
    return enqueue(async () => {
      const [global, project, ...parents] = await Promise.all([
        sharedPath ? read(sharedPath, 'Scodex 默认') : { value: {}, error: '' },
        read(file, '工作空间'),
        ...ancestors.map(async (parentPath) => ({ path: parentPath, ...await read(parentPath, '上级工作空间') })),
      ]);
      shared = normalizeAgentSettings(global.value);
      sharedError = global.error;
      sharedKeys = Object.keys(global.value);
      inherited = Object.assign({}, ...[...parents].reverse().map((parent) => parent.value));
      inheritedFrom = parents.filter((parent) => Object.keys(parent.value).length).map((parent) => parent.path);
      inheritedSettingSources = Object.assign({}, ...[...parents].reverse().map(parent =>
        Object.fromEntries(Object.keys(parent.value).map(key => [key, parent.path]))));
      inheritedErrors = parents.filter((parent) => parent.error).map((parent) => `${parent.error} ${parent.path}`);
      workspacePath = file;
      overrides = project.value;
      workspaceError = project.error;
      return snapshot();
    });
  }

  function update(value, scope = 'shared') {
    if (!['shared', 'workspace'].includes(scope)) throw new Error('配置范围无效。');
    if ((value === null && scope !== 'workspace') || (value !== null && (!value || typeof value !== 'object' || Array.isArray(value)))) throw new Error('Scodex 设置格式无效。');
    return enqueue(async () => {
      const file = scope === 'shared' ? sharedPath : workspacePath;
      if (!file) throw new Error('找不到 Scodex 配置目录。');
      const patch = value === null ? {} : Object.fromEntries(Object.entries(value).filter(([key]) => KEYS.includes(key)));
      const defaults = scope === 'workspace' ? { ...shared, ...inherited } : shared;
      const merged = normalizeAgentSettings({ ...defaults, ...(scope === 'workspace' ? overrides : {}), ...patch });
      let saved = merged;
      if (scope === 'workspace') {
        saved = value === null ? {} : { ...overrides, ...Object.fromEntries(Object.keys(patch).map((key) => [key, merged[key]])) };
        if (value !== null && 'availableReasoningEfforts' in patch && merged.defaultReasoningEffort !== (saved.defaultReasoningEffort || defaults.defaultReasoningEffort)) saved.defaultReasoningEffort = merged.defaultReasoningEffort;
      }
      if (scope === 'workspace') {
        await fs.mkdir(path.dirname(file), { recursive: true });
        if ((await fs.lstat(path.dirname(file))).isSymbolicLink()) throw new Error('工作空间配置目录不能使用链接，请恢复本机目录后重试。');
      }
      try {
        const stat = await fs.lstat(file);
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('配置保存目标必须是本机普通文件。');
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      await atomicWrite(file, JSON.stringify(saved, null, 2));
      if (scope === 'shared') { shared = saved; sharedKeys = Object.keys(saved); sharedError = ''; } else { overrides = saved; workspaceError = ''; }
      return snapshot();
    });
  }
  return { load, update, snapshot, flush: () => queue };
}
module.exports = { createAgentSettingsStore };
