const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const TOML = require('@iarna/toml');
const { cleanText } = require('./dev-services.cjs');

const execute = promisify(execFile);
const MAX_CONFIG_BYTES = 256_000;
const AGENT_PLUGIN_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';
const LEGACY_MANIFESTS = ['.codex-plugin/plugin.json', '.claude-plugin/plugin.json', '.cursor-plugin/plugin.json'];
const WINDOWS_REQUIREMENTS_PATH_QUERY = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$registry = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', 'Registry64')
try {
  $key = $registry.OpenSubKey('SOFTWARE\Policies\OpenAI\Codex')
  if ($null -eq $key) { return }
  try {
    $value = $key.GetValue('RequirementsPath', $null, 'DoNotExpandEnvironmentNames')
    if ($value -is [string]) { [Console]::Write($value) }
  } finally { $key.Dispose() }
} finally { $registry.Dispose() }
`;

function localWindowsPath(value) {
  return typeof value === 'string' && /^[a-z]:[\\/]/i.test(value) && !/[:"<>|?*\x00-\x1f\x7f]/.test(value.slice(2)) ? path.normalize(value) : '';
}

async function windowsSystemHookSources() {
  if (process.platform !== 'win32') return null;
  const directory = path.join(localWindowsPath(process.env.ProgramData) || 'C:\\ProgramData', 'OpenAI', 'Codex');
  const systemRoot = localWindowsPath(process.env.SystemRoot) || 'C:\\Windows';
  const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const { stdout } = await execute(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', WINDOWS_REQUIREMENTS_PATH_QUERY],
      { encoding: 'utf8', timeout: 3500, maxBuffer: 16_384, windowsHide: true });
    const override = stdout.trim();
    const requirementsPath = override ? localWindowsPath(override) : path.join(directory, 'requirements.toml');
    return { directory, requirementsPath, warning: requirementsPath ? '' : 'Windows 的钩子策略路径必须是本机绝对路径。' };
  } catch {
    return { directory, requirementsPath: '', warning: '无法读取 Windows 的钩子策略路径。' };
  }
}

function sessionStartSources(matcher) {
  const supported = ['startup', 'resume'];
  if (!matcher || matcher === '*') return supported;
  if (/^[A-Za-z0-9_|]+$/.test(matcher)) return supported.filter(source => matcher.split('|').includes(source));
  try {
    const regex = new RegExp(matcher);
    return supported.filter(source => regex.test(source));
  } catch { return []; }
}

function addEntries(entries, document, { key, scope, source, pluginName = '', revision = '', handlers }) {
  const events = document?.hooks;
  if (!events || typeof events !== 'object' || Array.isArray(events)) return;
  for (const [event, groups] of Object.entries(events)) {
    if (!Array.isArray(groups)) continue;
    for (const [groupIndex, group] of groups.entries()) {
      if (!group || !Array.isArray(group.hooks)) continue;
      const matcher = typeof group.matcher === 'string' ? group.matcher : '';
      const startSources = handlers && event === 'SessionStart' ? sessionStartSources(matcher) : [];
      for (const [hookIndex, hook] of group.hooks.entries()) {
        if (!hook || typeof hook !== 'object' || Array.isArray(hook)) continue;
        const windowsCommand = hook.commandWindows ?? hook.command_windows;
        const command = process.platform === 'win32' && typeof windowsCommand === 'string' ? windowsCommand : hook.command;
        const id = `${key}:${event}:${groupIndex}:${hookIndex}`;
        entries.push({ id, scope, source, event,
          ...(pluginName ? { pluginName } : {}), matcher,
          type: typeof hook.type === 'string' && hook.type ? hook.type : 'unknown',
          command: typeof command === 'string' ? cleanText(command).slice(0, 1200) : '',
          timeout: Number.isFinite(hook.timeout) ? hook.timeout : null });
        const stateEvent = event === 'SessionStart' ? 'session_start' : 'user_prompt_submit';
        const stateKey = `file:${source}:${stateEvent}:${groupIndex}:${hookIndex}`;
        if (handlers && revision && (event === 'UserPromptSubmit' || startSources.length) && hook.type === 'command' && hook.async !== true && hook.enabled !== false && events.state?.[stateKey]?.enabled !== false
          && typeof command === 'string' && command.trim() && command.length <= 8000 && !command.includes('\0') && cleanText(command) === command) {
          handlers.set(id, { id, scope, source, event, command, revision, startSources, timeout: Number.isFinite(hook.timeout) ? hook.timeout : null });
        }
      }
    }
  }
}

function packageConfigPath(value) {
  if (typeof value !== 'string' || value.length > 500) throw new Error('钩子配置路径无效。');
  const clean = value.replaceAll('\\', '/').replace(/^\.\//, '');
  if (!/\.json$/i.test(clean) || clean.split('/').some(part => !part || part === '.' || part === '..' ||
    /[<>:"|?*\x00-\x1f\x7f]/.test(part) || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw new Error('钩子配置必须是插件包内的 JSON 文件。');
  }
  return clean;
}

async function readBoundedLocalConfig(file, format, { inspectLocal = false } = {}) {
  let handle;
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_CONFIG_BYTES) {
      throw new Error('钩子配置不是可读取的普通文件，或路径已重定向。');
    }
    const redirected = path.relative(file, await fs.realpath(file)) !== '';
    if (redirected && !inspectLocal) throw new Error('钩子配置路径已重定向。');
    handle = await fs.open(file, 'r');
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size > MAX_CONFIG_BYTES) throw new Error('钩子配置已变化，请重新加载。');
    // Limit the read even if another process appends to the configuration after opening it.
    const buffer = Buffer.allocUnsafe(MAX_CONFIG_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > MAX_CONFIG_BYTES) throw new Error('钩子配置超过大小限制。');
    const bytes = buffer.subarray(0, length);
    const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: inspectLocal }).decode(bytes);
    const document = format === 'toml' ? TOML.parse(source) : JSON.parse(source);
    if (!inspectLocal) return document;
    return { document, revision: redirected ? '' : createHash('sha256').update(bytes).digest('hex') };
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  } finally { await handle?.close(); }
}

const readPackageConfig = (root, relative) => readBoundedLocalConfig(path.join(root, relative), 'json');

async function pluginDeclarations(root) {
  const agent = await readPackageConfig(root, 'plugin.json');
  if (agent?.$schema === AGENT_PLUGIN_SCHEMA) return { path: 'plugin.json', hooks: agent.extensions?.['com.openai']?.hooks };
  for (const manifestPath of LEGACY_MANIFESTS) {
    const manifest = await readPackageConfig(root, manifestPath);
    if (manifest) return { path: manifestPath, hooks: manifest.hooks };
  }
  return {};
}

async function addPluginHooks(entries, warnings, plugin) {
  const root = path.resolve(plugin.path);
  const pluginName = cleanText(plugin.name).slice(0, 160);
  const base = { scope: '插件', pluginName };
  const append = (doc, file, variant = '') => addEntries(entries, doc, { ...base, source: path.join(root, file), key: `plugin:${plugin.id}:${file}${variant}` });
  const warn = () => warnings.push(`插件 ${pluginName} 的钩子配置无法读取或格式无效。`);
  try {
    const manifest = await pluginDeclarations(root);
    if (manifest.hooks == null) {
      const file = 'hooks/hooks.json';
      append(await readPackageConfig(root, file), file);
      return;
    }
    const declarations = Array.isArray(manifest.hooks) ? manifest.hooks : [manifest.hooks];
    if (declarations.length > 32) return warn();
    const files = new Set();
    for (const [index, declaration] of declarations.entries()) {
      if (typeof declaration === 'string') {
        try {
          const file = packageConfigPath(declaration);
          const key = process.platform === 'win32' ? file.toLowerCase() : file;
          if (files.has(key)) continue;
          files.add(key);
          const document = await readPackageConfig(root, file);
          if (document === null) warn();
          else append(document, file);
        } catch { warn(); }
      } else if (declaration && typeof declaration === 'object' && !Array.isArray(declaration)) {
        append(declaration, manifest.path, `#${index}`);
      } else warn();
    }
  } catch { warn(); }
}

async function discoverLocalHooks(userRoot, projectRoot) {
  const entries = [], warnings = [], handlers = new Map();
  for (const [scope, root] of [['用户', userRoot], ['项目', projectRoot && path.join(projectRoot, '.codex')]]) {
    if (!root) continue;
    for (const [filename, format] of [['hooks.json', 'json'], ['config.toml', 'toml']]) {
      const file = path.resolve(root, filename);
      try {
        const record = await readBoundedLocalConfig(file, format, { inspectLocal: true });
        if (record) addEntries(entries, record.document, { key: `${scope}:${filename}`, scope, source: file, revision: record.revision, handlers });
      } catch { warnings.push(`${scope} ${filename} 无法读取或格式无效。`); }
    }
  }
  return { entries, warnings, handlers };
}

async function listHooks(userRoot, projectRoot, plugins = [], system = null, local = null) {
  const entries = [], warnings = [];
  if (system?.warning) warnings.push(system.warning);
  const systemFiles = [
    ...(system?.directory ? [['系统默认', path.join(system.directory, 'hooks.json'), 'json'], ['系统默认', path.join(system.directory, 'config.toml'), 'toml']] : []),
    ...(system?.requirementsPath ? [['系统托管', system.requirementsPath, 'toml']] : []),
  ];
  for (const [scope, file, format] of systemFiles) {
    try {
      const document = await readBoundedLocalConfig(file, format);
      addEntries(entries, document, { key: `${scope}:${file}`, scope, source: file });
    } catch { warnings.push(`${scope} ${path.basename(file)} 无法读取或格式无效。`); }
  }
  local ||= await discoverLocalHooks(userRoot, projectRoot);
  entries.push(...local.entries);
  warnings.push(...local.warnings);
  const seen = new Set();
  for (const plugin of plugins) {
    if (plugin?.status !== 'installed' || !plugin.path || plugin.codexEnabled === false || plugin.enabled === false) continue;
    const root = path.resolve(plugin.path);
    const key = process.platform === 'win32' ? root.toLowerCase() : root;
    if (seen.has(key)) continue;
    seen.add(key);
    await addPluginHooks(entries, warnings, plugin);
  }
  return { entries, warnings };
}

module.exports = { discoverLocalHooks, listHooks, windowsSystemHookSources };
