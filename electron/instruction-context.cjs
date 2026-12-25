const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { createInstructionRegistry } = require('./instruction-registry.cjs');
const key = p => process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
const signature = s => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs, s.isSymbolicLink()].join(':');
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
      onProbe(file, record.signature);
      if (record.content.trim()) return record;
    } catch (error) { if (error.code === 'ENOENT') onProbe(file, null); else throw error; }
  }
  return null;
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
  // Development launches can use the selected workspace as the Scodex home.
  // Classify that directory from the workspace side so its AGENTS.md remains
  // a project rule instead of silently becoming a personal rule.
  if (scodexRoot && (!workspaceRoot || key(scodexRoot) !== key(workspaceRoot))) add(scodexRoot, 'personal');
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
  const entries = [], snapshots = new Map();
  for (const item of candidates) {
    const record = await readDirectoryInstruction(item.directory, (file, value) => snapshots.set(file, value));
    if (record) entries.push({ ...record, scope: item.scope });
  }
  if (personalRulesFile) {
    const record = await readPersonalRules(personalRulesFile);
    snapshots.set(record.path, record.signature);
    if (record.content.trim() && !entries.some(entry => key(entry.path) === key(record.path))) entries.unshift({ ...record, scope: 'codex-personal' });
  }
  await guard(); if (signal?.aborted) throw new Error('任务已停止。');
  const registry = createInstructionRegistry(entries);
  const ruleStatus = registry.entries.length ? 'loaded' : 'empty';
  return { entries: registry.entries, content: registry.content, fingerprint: registry.fingerprint, ruleStatus, registry,
    async assertCurrent() {
      if (getPersonalRulesFile && getPersonalRulesFile() !== personalRulesFile) throw new Error('个人规则来源设置已变化，请重新提交以加载当前规则。');
      for (const [directory, present] of markers) if (await repositoryMarker(directory) !== present) throw new Error('项目 AGENTS.md 规则范围已变化，已暂停本轮操作；请继续任务以加载最新规则。');
      for (const [file, expected] of snapshots) { let actual = null; try { actual = signature(await fs.lstat(file)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (actual !== expected) throw new Error('生效 AGENTS.md 已变化，已暂停本轮操作；请继续任务以加载最新规则。'); }
    },
  };
}
module.exports = { createInstructionContext, readInstructionFile, readDirectoryInstruction, normalizePersonalRulesFile, readPersonalRules };
