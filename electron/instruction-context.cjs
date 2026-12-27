const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const yaml = require('js-yaml');
const { createInstructionRegistry } = require('./instruction-registry.cjs');
const key = p => process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
const signature = s => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs, s.isSymbolicLink()].join(':');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const projectPath = (root, target) => {
  const relative = path.relative(root, target);
  return relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative) ? null : relative.replaceAll(path.sep, '/') || '.';
};
async function safePath(file, label) {
  const target = path.resolve(file); let current = path.parse(target).root;
  for (const part of target.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if ((await fs.lstat(current)).isSymbolicLink()) throw new Error(label + ' 不跨越符号链接或目录联接。');
  }
  if (key(await fs.realpath(target)) !== key(target)) throw new Error(label + ' 路径已变化。');
}
async function readInstructionFile(file, { label = 'AGENTS.md', maxBytes = Infinity, singleLink = false } = {}) {
  await safePath(file, label);
  const handle = await fs.open(file, 'r');
  try {
    const before = await handle.stat();
    if (!before.isFile() || singleLink && before.nlink !== 1) throw new Error(label + ' 必须是普通文件，且不能是硬链接。');
    if (before.size > maxBytes) throw new Error(label + ' 超过文本工具大小限制。');
    if (singleLink) {
      await safePath(file, label);
      if (signature(before) !== signature(await fs.stat(file))) throw new Error(label + ' 打开期间路径已变化。');
    }
    const data = await handle.readFile();
    const after = await handle.stat(); await safePath(file, label); const current = await fs.stat(file);
    if (data.length > maxBytes || signature(before) !== signature(after) || signature(after) !== signature(current)) throw new Error(label + ' 读取期间已变化，请重新提交任务。');
    const bytes = data; let content;
    try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Error(label + ' 不是有效 UTF-8，未开始本轮操作。'); }
    if (content.includes('\0')) throw new Error(label + ' 不能包含二进制内容。');
    return { path: path.resolve(file), content, hash: crypto.createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, signature: signature(current) };
  } finally { await handle.close(); }
}
function normalizePersonalRulesFile(file) {
  if (typeof file !== 'string' || file.length > 4096 || !path.isAbsolute(file)
    || /[\x00-\x1f]/u.test(file) || !/^AGENTS(?:\.override)?\.md$/iu.test(path.basename(file))
    || process.platform === 'win32' && !/^[a-z]:[\\/]/iu.test(file)) return '';
  return path.resolve(file);
}
async function readPersonalRules(file) {
  const selected = normalizePersonalRulesFile(file);
  if (!selected) throw new Error('请选择本机的 AGENTS.md 或 AGENTS.override.md 个人规则文件。');
  try { return await readInstructionFile(selected, { label: '个人规则文件', maxBytes: 1024 * 1024, singleLink: true }); }
  catch (error) {
    if (error.code) throw new Error('个人规则文件无法读取或已移动，请在设置中重新选择或停用。', { cause: error });
    throw error;
  }
}
// One non-empty file per directory; an override shadows the ordinary guide.
async function readDirectoryInstruction(directory, onProbe = () => {}) {
  for (const name of ['AGENTS.override.md', 'AGENTS.md']) {
    const file = path.join(directory, name);
    try {
      const record = await readInstructionFile(file);
      const active = Boolean(record.content.trim());
      onProbe(file, record.signature, active ? 'applied' : 'empty');
      if (active) {
        if (name === 'AGENTS.override.md') onProbe(path.join(directory, 'AGENTS.md'), null, 'shadowed');
        return record;
      }
    } catch (error) { if (error.code === 'ENOENT') onProbe(file, null, 'missing'); else throw error; }
  }
  return null;
}

function instructionDirectories(boundary, directory) {
  const directories = [];
  for (let current = directory; projectPath(boundary, current) !== null; current = path.dirname(current)) {
    directories.unshift(current);
    if (key(current) === key(boundary)) break;
  }
  return directories;
}

function validRelative(value, pattern = false) {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024 && value.trim() === value
    && !/[\x00-\x1f\x7f:<>|"[\]{}!]/u.test(value) && (pattern || !/[*?]/u.test(value))
    && value.split('/').every(part => part && part !== '.' && part !== '..' && !/[. ]$/u.test(part));
}

async function pathRuleFiles(root) {
  if (!root) return [];
  const directory = path.join(root, '.scodex', 'rules');
  const files = [];
  try {
    await safePath(directory, '项目路径规则');
    let inspected = 0;
    for await (const entry of await fs.opendir(directory)) {
      if (++inspected > 1024) throw new Error('项目路径规则目录超过 1024 个条目。');
      if (!/^[^.].*\.md$/iu.test(entry.name)) continue;
      if (!entry.isFile() || entry.isSymbolicLink()) throw new Error('项目路径规则须为普通 Markdown 文件，不跨越链接。');
      files.push(path.join(directory, entry.name));
      if (files.length > 64) throw new Error('项目路径规则最多加载 64 个 Markdown 文件。');
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return files.sort();
}

async function readPathRule(file) {
  const record = await readInstructionFile(file, { label: '项目路径规则', maxBytes: 128 * 1024, singleLink: true });
  const header = record.content.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u);
  let metadata;
  try { if (header) metadata = yaml.load(header[1], { schema: yaml.JSON_SCHEMA }); }
  catch { throw new Error(`项目路径规则 YAML 无法解析（${file}）。`); }
  const patterns = (value, required) => Array.isArray(value) && value.length <= 32 && (!required || value.length > 0)
    && value.every(item => typeof item === 'string' && !item.includes('\\') && validRelative(item, true));
  if (!metadata || Object.keys(metadata).some(field => field !== 'paths' && field !== 'exclude') || !patterns(metadata.paths, true)
      || metadata.exclude !== undefined && !patterns(metadata.exclude, false) || !record.content.slice(header[0].length).trim()) {
    throw new Error(`项目路径规则需要带正文和有效的 paths 列表，可选 exclude，均使用项目相对路径（${file}）。`);
  }
  return { ...record, scope: 'path', content: record.content.slice(header[0].length), paths: metadata.paths, exclude: metadata.exclude || [] };
}

function evaluatePathRule(rule, relative) {
  const fixCase = value => process.platform === 'win32' ? value.toLowerCase() : value;
  const matches = pattern => path.posix.matchesGlob(fixCase(relative), fixCase(pattern));
  const matched = rule.paths.find(matches), excluded = rule.exclude.find(matches);
  return { ...rule, matched: matched || '', ...(excluded && { excluded }), reason: !matched ? 'unmatched' : excluded ? 'excluded' : 'applied' };
}
async function repositoryMarker(directory) {
  try {
    const marker = await fs.lstat(path.join(directory, '.git'));
    return marker.isDirectory() || marker.isFile(); // Worktrees use a .git file.
  } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function createInstructionContext({ workspaceRoot, scodexRoot, personalRulesFile = '', getPersonalRulesFile, guard = async () => {}, signal }) {
  await guard(); if (signal?.aborted) throw new Error('任务已停止。');
  const candidates = [], seen = new Set(), markers = new Map();
  const add = (dir, scope) => { if (!dir) return; const directory = path.resolve(dir); if (!seen.has(key(directory))) { seen.add(key(directory)); candidates.push({ directory, scope }); } };
  // Scodex home is a personal rule source, even when it is also the active
  // workspace. The shared path is added once under its personal scope.
  if (scodexRoot) add(scodexRoot, 'personal');
  if (workspaceRoot) {
    const parents = [];
    let directory = path.resolve(workspaceRoot), repository = false;
    while (true) {
      parents.unshift(directory);
      repository = await repositoryMarker(directory);
      markers.set(directory, repository);
      const parent = path.dirname(directory);
      if (repository || parent === directory) break;
      directory = parent;
    }
    for (const scope of repository ? parents : [path.resolve(workspaceRoot)]) add(scope, key(scope) === key(workspaceRoot) ? 'project' : 'ancestor');
  }
  const entries = [], snapshots = new Map(), skipped = [];
  for (const item of candidates) {
    const record = await readDirectoryInstruction(item.directory, (file, value, reason) => {
      if (reason !== 'shadowed') snapshots.set(file, value);
      if (reason === 'shadowed' || reason === 'empty') skipped.push({ path: file, scope: item.scope, reason });
    });
    if (record) entries.push({ ...record, scope: item.scope });
  }
  if (personalRulesFile) {
    const record = await readPersonalRules(personalRulesFile);
    snapshots.set(record.path, record.signature);
    const existing = entries.findIndex(entry => key(entry.path) === key(record.path));
    if (existing >= 0) entries.splice(existing, 1);
    if (record.content.trim()) entries.unshift({ ...record, scope: 'codex-personal' });
  }
  const root = workspaceRoot && path.resolve(workspaceRoot);
  const ruleFiles = await pathRuleFiles(root);
  const pathRules = await Promise.all(ruleFiles.map(readPathRule));
  const assertPathRulesCurrent = async () => {
    const changed = () => new Error('AGENTS.md 项目路径规则已变化，已暂停本轮操作。请继续任务以加载最新规则。');
    try {
      const current = await pathRuleFiles(root);
      if (current.length !== ruleFiles.length || current.some((file, index) => file !== ruleFiles[index])) throw changed();
      for (const rule of pathRules) if (signature(await fs.lstat(rule.path)) !== rule.signature) throw changed();
    } catch (error) { throw new Error(changed().message, { cause: error }); }
  };
  await guard(); if (signal?.aborted) throw new Error('任务已停止。');
  const registry = createInstructionRegistry(entries);
  const ruleStatus = registry.entries.length ? 'loaded' : 'empty';
  const fingerprint = pathRules.length ? hash(JSON.stringify([registry.fingerprint, pathRules.map(rule => [rule.path, rule.hash, rule.signature])])) : registry.fingerprint;
  return { entries: registry.entries, content: registry.content, fingerprint, ruleStatus, registry,
    async pathRulesFor(absolute) {
      const relative = root ? projectPath(root, absolute) : null;
      if (relative === null) return [];
      await assertPathRulesCurrent();
      return pathRules.map(rule => evaluatePathRule(rule, relative)).filter(rule => rule.reason === 'applied');
    },
    async inspectPath(requested = '.', { directory = false } = {}) {
      if (requested !== '.' && (typeof requested !== 'string' || !validRelative(requested.replaceAll('\\', '/')))) {
        throw new Error('请输入项目相对路径。');
      }
      if (!root && requested !== '.') throw new Error('请先打开项目再检查目标路径。');
      if (!root) return { target: '.', applied: registry.describe(), skipped };
      await assertPathRulesCurrent();
      const target = path.resolve(root, requested.replaceAll('\\', '/'));
      try { await safePath(target, '目标路径'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      const relative = projectPath(root, target);
      const files = pathRules.map(rule => evaluatePathRule(rule, relative));
      const used = [...entries, ...files.filter(rule => rule.reason === 'applied')];
      const omitted = [...skipped, ...files.filter(rule => rule.reason !== 'applied')];
      const base = target === root || directory ? target : path.dirname(target);
      for (const dir of instructionDirectories(root, base).slice(1)) {
        const record = await readDirectoryInstruction(dir, (file, _value, reason) => {
          if (reason === 'shadowed' || reason === 'empty') omitted.push({ path: file, scope: 'directory', reason });
        });
        if (record) used.push({ ...record, scope: 'directory' });
      }
      return { target: relative, applied: createInstructionRegistry(used).describe(),
        skipped: omitted.map(({ path, scope, reason, paths, excluded }) => ({ path, scope, reason, ...(paths && { paths }), ...(excluded && { excluded }) })) };
    },
    async assertCurrent() {
      if (getPersonalRulesFile && getPersonalRulesFile() !== personalRulesFile) throw new Error('个人规则来源设置已变化，请重新提交以加载当前规则。');
      for (const [directory, present] of markers) if (await repositoryMarker(directory) !== present) throw new Error('项目 AGENTS.md 规则范围已变化，已暂停本轮操作；请继续任务以加载最新规则。');
      for (const [file, expected] of snapshots) { let actual = null; try { actual = signature(await fs.lstat(file)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (actual !== expected) throw new Error('生效 AGENTS.md 已变化，已暂停本轮操作；请继续任务以加载最新规则。'); }
      await assertPathRulesCurrent();
    },
  };
}
module.exports = { createInstructionContext, readInstructionFile, readDirectoryInstruction, instructionDirectories, normalizePersonalRulesFile, readPersonalRules };
