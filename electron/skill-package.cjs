'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const yaml = require('js-yaml');
const { sensitive } = require('./agent-tools.cjs');
const { parseSkillChecks } = require('./skill-checks.cjs');

const MAX_MANIFEST_BYTES = 128 * 1024;
const MAX_METADATA_BYTES = 64 * 1024;
const MAX_RESOURCE_BYTES = 4 * 1024 * 1024;
const MAX_PACKAGE_FILES = 512;
const MAX_PACKAGE_BYTES = 32 * 1024 * 1024;
const MAX_PACKAGE_DEPTH = 12;
const SKIP = /^(?:\.git|node_modules|\.cache|__pycache__)$/iu;
const KEY = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const signature = stat => [stat.dev, stat.ino, stat.birthtimeNs, stat.size, stat.ctimeNs, stat.mtimeNs, stat.nlink].join(':');
const identity = stat => [stat.dev, stat.ino, stat.birthtimeNs].join(':');
const clean = (value, max = 1024) => String(value ?? '').replace(/[\x00-\x1f\x7f]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, max);
const asString = (value, max = 1024) => typeof value === 'string' ? clean(value, max) : '';
const asList = value => Array.isArray(value) ? value.filter(item => typeof item === 'string').map(item => clean(item, 240)).filter(Boolean).slice(0, 32) : [];
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const HISTORY_ID = /^([0-9a-z]{8,11})-([a-f0-9]{64})-[a-f0-9]{8}$/u;
const changingPackages = new Set();

async function safePath(input) {
  const absolute = path.resolve(input);
  let current = path.parse(absolute).root;
  for (const part of absolute.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if ((await fs.lstat(current)).isSymbolicLink()) throw Error('技能包不跨越符号链接或目录联接。');
  }
  if (KEY(await fs.realpath(absolute)) !== KEY(absolute)) throw Error('技能包路径已变化。');
  return absolute;
}

async function readStableFile(file, limit) {
  await safePath(file);
  const before = await fs.lstat(file, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n) throw Error('技能包只能读取无硬链接的普通文件。');
  if (before.size > BigInt(limit)) throw Error('技能包文件超过允许大小。');
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    if (signature(await handle.stat({ bigint: true })) !== signature(before)) throw Error('技能包文件在读取期间已变化。');
    const buffer = Buffer.alloc(Number(before.size) + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    await safePath(file);
    if (length !== Number(before.size) || signature(await handle.stat({ bigint: true })) !== signature(before)
      || signature(await fs.lstat(file, { bigint: true })) !== signature(before)) throw Error('技能包文件在读取期间已变化。');
    const data = buffer.subarray(0, length);
    return { data, signature: signature(before), sha256: digest(data) };
  } finally { await handle.close(); }
}

function decode(data) {
  const content = new TextDecoder('utf-8', { fatal: true }).decode(data);
  if (content.includes('\0')) throw Error('技能元数据必须为 UTF-8 文本。');
  return content;
}

function parseSkillManifest(text) {
  const match = String(text || '').match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u);
  let values = {}, issue = match ? '' : 'SKILL.md 缺少有效 YAML 头部。';
  if (match) {
    try { const parsed = yaml.load(match[1], { schema: yaml.JSON_SCHEMA }); if (!object(parsed)) throw Error(); values = parsed; }
    catch { issue = 'SKILL.md YAML 头部无法解析。'; }
  }
  return { name: asString(values.name, 160), displayName: asString(values.name_zh ?? values.display_name, 240),
    description: asString(values.description, 1000), requiredMcp: typeof values.mcp === 'string' ? asString(values.mcp) : asList(values.mcp).join(','),
    declaredVersion: asString(values.metadata?.version, 96), issue };
}

function parseSkillMetadata(text) {
  const empty = { present: Boolean(text), issue: '', interface: {}, policy: {}, dependencies: [] };
  if (!text) return empty;
  try {
    const source = yaml.load(text, { schema: yaml.JSON_SCHEMA }) ?? {};
    if (!object(source)) throw Error();
    for (const key of ['interface', 'policy', 'dependencies']) if (source[key] !== undefined && !object(source[key])) throw Error();
    const ui = source.interface || {}, policy = source.policy || {};
    if (policy.allow_implicit_invocation !== undefined && typeof policy.allow_implicit_invocation !== 'boolean') throw Error();
    if (source.dependencies?.tools !== undefined && !Array.isArray(source.dependencies.tools)) throw Error();
    const dependencies = (source.dependencies?.tools || []).map(item => {
      if (!object(item) || typeof item.type !== 'string' || typeof item.value !== 'string') throw Error();
      return { type: asString(item.type, 64), value: asString(item.value, 1024), description: asString(item.description),
        transport: asString(item.transport, 64), command: asString(item.command), url: asString(item.url),
        oauthCallbackPort: Number.isInteger(item.oauth?.callback_port) ? item.oauth.callback_port : undefined };
    }).slice(0, 32);
    if (source.scodex !== undefined && !object(source.scodex)) throw Error('agents/openai.yaml 的 Scodex 技能事件检查配置无效。');
    const checks = parseSkillChecks(source.scodex?.checks);
    return { present: true, issue: '', ...(checks && { checks }), interface: { displayName: asString(ui.display_name, 240), shortDescription: asString(ui.short_description, 300),
      iconSmall: asString(ui.icon_small || ui.icon, 500), iconLarge: asString(ui.icon_large, 500), brandColor: asString(ui.brand_color, 32), defaultPrompt: asString(ui.default_prompt, 2000) },
      policy: { allowImplicitInvocation: policy.allow_implicit_invocation, products: asList(policy.products) }, dependencies };
  } catch (error) { return { ...empty, present: true, issue: error.message === 'agents/openai.yaml 的 Scodex 技能事件检查配置无效。' ? error.message
    : 'agents/openai.yaml 无法解析或字段类型无效。', policy: { allowImplicitInvocation: false } }; }
}

async function readPackageMetadata(manifestPath) {
  const metadataPath = path.join(path.dirname(manifestPath), 'agents', 'openai.yaml');
  try {
    const file = await readStableFile(metadataPath, MAX_METADATA_BYTES);
    return { path: metadataPath, hash: file.sha256, signature: file.signature, ...parseSkillMetadata(decode(file.data)), present: true };
  } catch (error) {
    if (error.code === 'ENOENT') return { path: metadataPath, hash: '', ...parseSkillMetadata('') };
    return { path: metadataPath, hash: '', present: true, issue: 'agents/openai.yaml 无法安全读取。', interface: {}, policy: { allowImplicitInvocation: false }, dependencies: [] };
  }
}

function mergeSkillMetadata(manifest, metadata) {
  const ui = metadata?.interface || {};
  const dependencyMcp = (metadata?.dependencies || []).filter(item => item.type.toLowerCase() === 'mcp').map(item => item.value);
  return { ...manifest, displayName: ui.displayName || manifest.displayName, shortDescription: ui.shortDescription || '', defaultPrompt: ui.defaultPrompt || '',
    ...(metadata?.checks && { skillChecks: metadata.checks }),
    interfaceIcon: ui.iconSmall || '', interfaceIconLarge: ui.iconLarge || '', brandColor: ui.brandColor || '',
    allowImplicitInvocation: !metadata?.issue && metadata?.policy?.allowImplicitInvocation !== false,
    policyProducts: metadata?.policy?.products || [], dependencies: metadata?.dependencies || [],
    requiredMcp: [...new Set([...(manifest.requiredMcp || '').split(',').map(item => item.trim()).filter(Boolean), ...dependencyMcp])].join(','),
    metadataPath: metadata?.path || '', metadataPresent: Boolean(metadata?.present), metadataIssue: metadata?.issue || '', metadataHash: metadata?.hash || '' };
}

async function readSkillManifest(manifestPath, { includeContent = true } = {}) {
  const file = await readStableFile(manifestPath, MAX_MANIFEST_BYTES);
  const content = decode(file.data);
  const metadata = await readPackageMetadata(manifestPath);
  return mergeSkillMetadata({ ...parseSkillManifest(content), manifestIdentity: file.signature, manifestHash: file.sha256, ...(includeContent ? { content } : {}) }, metadata);
}

async function listPackageFiles(root, { includeContent = false } = {}) {
  await safePath(root);
  const files = [], excluded = []; let bytes = 0;
  async function walk(directory, relative = '', depth = 0) {
    if (depth > MAX_PACKAGE_DEPTH) throw Error('技能包目录层级超过限制。');
    await safePath(directory);
    for await (const entry of await fs.opendir(directory)) {
      const rel = path.join(relative, entry.name), full = path.join(root, rel);
      if (SKIP.test(entry.name)) { excluded.push(rel.replaceAll(path.sep, '/')); continue; }
      if (sensitive(rel)) throw Error('技能包包含凭据或受保护文件，未导入。');
      if (entry.isSymbolicLink()) throw Error('技能包不能包含符号链接或目录联接。');
      if (entry.isDirectory()) { await walk(full, rel, depth + 1); continue; }
      if (!entry.isFile()) throw Error('技能包包含不支持的文件。');
      if (files.length >= MAX_PACKAGE_FILES) throw Error('技能包文件数量超过限制。');
      const read = await readStableFile(full, MAX_RESOURCE_BYTES);
      bytes += read.data.length;
      if (bytes > MAX_PACKAGE_BYTES) throw Error('技能包超过允许大小。');
      files.push({ path: rel.replaceAll(path.sep, '/'), size: read.data.length, sha256: read.sha256, signature: read.signature,
        ...(includeContent ? { data: read.data } : {}) });
    }
  }
  await walk(root);
  return { files: files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0), excluded, bytes };
}

const fileFingerprint = files => digest(JSON.stringify(files.map(item => [item.path, item.size, item.sha256])));
const sameInventory = (first, second) => JSON.stringify(first.map(({ data, ...item }) => item)) === JSON.stringify(second);
async function readSkillPackageSnapshot(manifestPath, { allowInvalidMetadata = false } = {}) {
  const root = path.dirname(manifestPath);
  const manifest = await readSkillManifest(manifestPath, { includeContent: false });
  if (manifest.issue || !manifest.name || manifest.metadataIssue && !allowInvalidMetadata) {
    throw Error(manifest.issue || manifest.metadataIssue || '技能包需要有效 name。');
  }
  const first = await listPackageFiles(root);
  const second = await listPackageFiles(root);
  const hashes = new Map(second.files.map(item => [KEY(path.join(root, item.path)), item]));
  if (!sameInventory(first.files, second.files) || hashes.get(KEY(manifestPath))?.signature !== manifest.manifestIdentity
    || (!manifest.metadataIssue && (hashes.get(KEY(manifest.metadataPath))?.sha256 || '') !== manifest.metadataHash)) {
    throw Error('技能包在核对期间已变化。');
  }
  return { ...second, name: manifest.name, version: manifest.declaredVersion, fingerprint: fileFingerprint(second.files) };
}

function skillPackageHistoryDirectory(target) {
  return path.join(path.dirname(target), '.scodex-versions', digest(KEY(target)).slice(0, 24));
}
function skillPackageHistoryEntry(target, id) {
  const match = typeof id === 'string' && id.match(HISTORY_ID);
  const savedAt = match && new Date(Number.parseInt(match[1], 36));
  if (!match || !Number.isFinite(savedAt.getTime())) throw Error('技能历史版本标识无效。');
  return { manifestPath: path.join(skillPackageHistoryDirectory(target), id, 'SKILL.md'), fingerprint: match[2], savedAt: savedAt.toISOString() };
}
async function readSkillHistoryDirectory(target) {
  try { return await fs.readdir(await safePath(skillPackageHistoryDirectory(target)), { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}
async function reserveSkillHistory(target, fingerprint) {
  const root = skillPackageHistoryDirectory(target);
  for (const dir of [path.dirname(root), root]) {
    await fs.mkdir(dir).catch(error => { if (error.code !== 'EEXIST') throw error; });
    if (!(await fs.lstat(await safePath(dir))).isDirectory()) throw Error('技能历史目录无效。');
  }
  const id = Date.now().toString(36) + '-' + fingerprint + '-' + crypto.randomBytes(4).toString('hex');
  const backup = path.dirname(skillPackageHistoryEntry(target, id).manifestPath);
  try { await fs.lstat(backup); } catch (error) { if (error.code === 'ENOENT') return { id, backup }; throw error; }
  throw Error('技能历史记录目标已存在。');
}

async function withSkillPackageMutation(destination, action) {
  const key = KEY(destination);
  if ([...changingPackages].some(other => key === other || key.startsWith(other + path.sep) || other.startsWith(key + path.sep))) {
    throw Error('另一个操作正在更新此技能包或其父子包，请重新预览。');
  }
  changingPackages.add(key);
  try { return await action(); } finally { changingPackages.delete(key); }
}

async function copySkillPackage(sourceManifest, destination) {
  await safePath(sourceManifest);
  const sourceRoot = path.dirname(sourceManifest), source = KEY(sourceRoot), target = KEY(destination);
  if (target === source || target.startsWith(source + path.sep) || source.startsWith(target + path.sep)) throw Error('技能包目标目录无效。');
  const manifest = await readSkillManifest(sourceManifest, { includeContent: false });
  if (manifest.issue || !manifest.name || manifest.metadataIssue) throw Error(manifest.issue || manifest.metadataIssue || '技能包需要有效 name。');
  const inventory = await listPackageFiles(sourceRoot, { includeContent: true });
  const checked = await listPackageFiles(sourceRoot);
  if (!sameInventory(inventory.files, checked.files)) throw Error('技能包在导入期间已变化。');
  const parent = await safePath(path.dirname(destination));
  if (!(await fs.lstat(parent)).isDirectory()) throw Error('技能目标父目录无效。');
  try { await fs.mkdir(destination); } catch (error) { if (error.code === 'EEXIST') throw Error('同名技能已存在，请先重命名其中一个技能。'); throw error; }
  const created = identity(await fs.lstat(destination, { bigint: true }));
  try {
    // Write the manifest last, so discovery cannot observe a partially copied package.
    const ordered = inventory.files.slice().sort((a, b) => Number(a.path.toLowerCase() === 'skill.md') - Number(b.path.toLowerCase() === 'skill.md'));
    for (const item of ordered) {
      const targetFile = path.join(destination, ...item.path.split('/'));
      await safePath(destination);
      if (identity(await fs.lstat(destination, { bigint: true })) !== created) throw Error('技能目标目录已变化。');
      await fs.mkdir(path.dirname(targetFile), { recursive: true });
      await safePath(path.dirname(targetFile));
      const handle = await fs.open(targetFile, 'wx');
      try { await handle.writeFile(item.data); } finally { await handle.close(); }
      if ((await readStableFile(targetFile, MAX_RESOURCE_BYTES)).sha256 !== item.sha256) throw Error('技能包复制核对失败。');
    }
  } catch (error) {
    await safePath(destination);
    if (identity(await fs.lstat(destination, { bigint: true })) === created) await fs.rm(destination, { recursive: true, force: true });
    throw error;
  }
  return { files: inventory.files.map(({ data, signature, ...item }) => item), excluded: inventory.excluded, bytes: inventory.bytes };
}


async function replaceSkillPackage(sourceManifest, destination, options = {}) {
  return withSkillPackageMutation(destination, () => commitSkillPackageReplacement(sourceManifest, destination, options));
}
async function commitSkillPackageReplacement(sourceManifest, destination, { expectedName = '', expectedSourceFingerprint, expectedTargetFingerprint,
  targetManifest = path.join(destination, 'SKILL.md'), keepHistory = false, beforeCommit = () => {} } = {}) {
  await safePath(sourceManifest);
  const sourceRoot = path.dirname(sourceManifest);
  const target = path.resolve(destination);
  const parent = path.dirname(target);
  if (KEY(sourceRoot) === KEY(target) || KEY(sourceRoot).startsWith(KEY(target) + path.sep) || KEY(target).startsWith(KEY(sourceRoot) + path.sep)) {
    throw Error('技能包更新源与目标目录不能重合。');
  }
  await safePath(parent);
  const targetStat = await fs.lstat(target);
  if (!targetStat.isDirectory() || targetStat.isSymbolicLink()) throw Error('技能包更新目标无效。');
  await safePath(target);
  const manifest = await readSkillManifest(sourceManifest, { includeContent: false });
  if (manifest.issue || !manifest.name || manifest.metadataIssue) throw Error(manifest.issue || manifest.metadataIssue || '技能包需要有效 name。');
  if (expectedName && manifest.name !== expectedName) throw Error('更新技能的 name 必须与现有技能一致。');
  const stage = path.join(parent, '.scodex-stage-' + crypto.randomUUID());
  let backup = path.join(parent, '.scodex-backup-' + crypto.randomUUID()), historyId;
  let staged = false;
  let backedUp = false;
  let preserveBackup = false;
  try {
    const imported = await copySkillPackage(sourceManifest, stage);
    staged = true;
    const fingerprint = fileFingerprint(imported.files);
    if (expectedSourceFingerprint && (fingerprint !== expectedSourceFingerprint
      || (await readSkillPackageSnapshot(sourceManifest)).fingerprint !== expectedSourceFingerprint)) {
      throw Error('技能来源包已变化，请重新预览。');
    }
    const stagedIdentity = identity(await fs.lstat(stage, { bigint: true }));
    const originalIdentity = identity(await fs.lstat(await safePath(target), { bigint: true }));
    if (keepHistory) {
      const previous = await readSkillPackageSnapshot(targetManifest, { allowInvalidMetadata: true });
      if (previous.fingerprint !== expectedTargetFingerprint) throw Error('当前技能包已变化，请重新预览。');
      ({ id: historyId, backup } = await reserveSkillHistory(target, previous.fingerprint));
    }
    await beforeCommit();
    if (identity(await fs.lstat(await safePath(target), { bigint: true })) !== originalIdentity) throw Error('当前技能包目录已变化，请重新预览。');
    await fs.rename(target, backup);
    backedUp = true;
    try {
      if (keepHistory && (await readSkillPackageSnapshot(path.join(backup, path.basename(targetManifest)), { allowInvalidMetadata: true })).fingerprint !== expectedTargetFingerprint) {
        throw Error('当前技能包在替换前已变化，已中止更新。');
      }
      await beforeCommit();
      await fs.rename(stage, target);
      staged = false;
      const verified = await readSkillPackageSnapshot(path.join(target, path.basename(sourceManifest)));
      if (verified.fingerprint !== fingerprint || (expectedName && verified.name !== expectedName)) throw Error('更新后的技能包核对失败。');
    } catch (error) {
      try {
        let installed;
        try { installed = await fs.lstat(target, { bigint: true }); }
        catch (statError) { if (statError.code !== 'ENOENT') throw statError; }
        if (installed) {
          if (identity(installed) !== stagedIdentity) throw Error('更新目标在恢复期间已被其他进程替换，保留原技能备份。');
          // If the new directory was altered after the rename, retain it for inspection.
          await fs.rename(target, path.join(parent, '.scodex-failed-' + crypto.randomUUID()));
        }
        await fs.rename(backup, target);
        backedUp = false;
        if (identity(await fs.lstat(target, { bigint: true })) !== originalIdentity) throw Error('原技能恢复后的目录身份核对失败。');
      } catch (restoreError) {
        preserveBackup = true;
        const recoveryError = new AggregateError([error, restoreError], '技能更新失败且自动恢复未完成。原包备份已保留。');
        recoveryError.code = 'SKILL_UPDATE_RECOVERY_REQUIRED';
        recoveryError.backup = backup;
        throw recoveryError;
      }
      throw error;
    }
    if (keepHistory) { preserveBackup = true; return { ...imported, updated: true, fingerprint, backupRetained: true, historyId }; }
    let backupRetained = false;
    try { await fs.rm(backup, { recursive: true, force: true }); }
    catch { backupRetained = true; preserveBackup = true; }
    return { ...imported, updated: true, fingerprint, backupRetained, ...(backupRetained ? { backupPath: backup } : {}) };
  } finally {
    if (staged) await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
    if (backedUp && !preserveBackup) await fs.rm(backup, { recursive: true, force: true }).catch(() => {});
  }
}

async function quarantineSkillPackage(destination, quarantineDirectory) {
  return withSkillPackageMutation(destination, () => moveSkillPackageToQuarantine(destination, quarantineDirectory));
}
async function moveSkillPackageToQuarantine(destination, quarantineDirectory) {
  const target = path.resolve(destination);
  const quarantine = path.resolve(quarantineDirectory);
  if (KEY(quarantine) === KEY(target) || KEY(quarantine).startsWith(KEY(target) + path.sep)) throw Error('技能隔离目录不能位于技能包内。');
  await safePath(target);
  const stat = await fs.lstat(target);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('技能卸载目标无效。');
  const parent = path.dirname(target);
  await safePath(parent);
  await fs.mkdir(quarantine, { recursive: true });
  await safePath(quarantine);
  const moved = path.join(quarantine, path.basename(target) + '-' + crypto.randomUUID());
  await fs.rename(target, moved);
  return moved;
}

module.exports = { MAX_MANIFEST_BYTES, MAX_METADATA_BYTES, MAX_RESOURCE_BYTES, MAX_PACKAGE_FILES, MAX_PACKAGE_BYTES, MAX_PACKAGE_DEPTH,
  parseSkillManifest, parseSkillMetadata, readPackageMetadata, readSkillManifest, mergeSkillMetadata, listPackageFiles, copySkillPackage,
  replaceSkillPackage, quarantineSkillPackage, readSkillPackageSnapshot, readSkillHistoryDirectory, skillPackageHistoryEntry,
  withSkillPackageMutation };
