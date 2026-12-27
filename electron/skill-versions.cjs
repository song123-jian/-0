'use strict';

const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { readSkillManifest, readSkillPackageSnapshot, replaceSkillPackage, readSkillHistoryDirectory, skillPackageHistoryEntry } = require('./skill-package.cjs');

const MAX_PREVIEWS = 32;
const PREVIEW_LIFETIME_MS = 15 * 60 * 1000;
const absoluteKey = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
const brief = snapshot => ({ version: snapshot.version, fingerprint: snapshot.fingerprint,
  fileCount: snapshot.files.length, bytes: snapshot.bytes, excludedCount: snapshot.excluded.length });

async function listSkillPackageHistory(skill) {
  const rows = [];
  for (const entry of await readSkillHistoryDirectory(skill.target)) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    let record;
    try { record = skillPackageHistoryEntry(skill.target, entry.name); } catch { continue; }
    rows.push({ id: entry.name, ...record });
  }
  rows.sort((a, b) => b.savedAt.localeCompare(a.savedAt) || b.id.localeCompare(a.id));
  return Promise.all(rows.slice(0, 30).map(async ({ manifestPath, ...record }) => {
    const manifest = await readSkillManifest(manifestPath, { includeContent: false }).catch(() => null);
    const unavailable = manifest?.metadataIssue || manifest?.issue || (manifest?.name !== skill.name ? '历史包无法读取或名称已变化。' : '');
    return { ...record, version: manifest?.declaredVersion || '', unavailable };
  }));
}

function describeChanges(current, candidate) {
  const before = new Map(current.files.map(item => [item.path, item]));
  const after = new Map(candidate.files.map(item => [item.path, item]));
  return [...new Set([...before.keys(), ...after.keys()])].sort().flatMap(file => {
    const oldFile = before.get(file), newFile = after.get(file);
    if (oldFile && newFile && oldFile.sha256 === newFile.sha256) return [];
    return [{ path: file, kind: !oldFile ? 'added' : !newFile ? 'removed' : 'modified',
      before: oldFile ? { sha256: oldFile.sha256, size: oldFile.size } : null,
      after: newFile ? { sha256: newFile.sha256, size: newFile.size } : null }];
  });
}

function createSkillVersionPreviews() {
  const pending = new Map();
  async function preview(skill, { sourceManifest, historyId, scope } = {}) {
    const restoring = historyId !== undefined;
    const history = restoring ? skillPackageHistoryEntry(skill.target, historyId) : null;
    const source = history?.manifestPath || sourceManifest;
    if (typeof source !== 'string' || path.basename(source).toLowerCase() !== 'skill.md') throw Error('请选择普通 SKILL.md 文件。');
    const sourceRoot = absoluteKey(path.dirname(source)), target = absoluteKey(skill.target);
    if (sourceRoot === target || sourceRoot.startsWith(target + path.sep) || target.startsWith(sourceRoot + path.sep)) throw Error('技能包更新源与目标目录不能重合。');
    const current = await readSkillPackageSnapshot(skill.manifestPath, { allowInvalidMetadata: true });
    const candidate = await readSkillPackageSnapshot(source);
    if (current.name !== skill.name || candidate.name !== current.name) throw Error('候选包和当前 Skill 的 name 必须一致。');
    if (history && candidate.fingerprint !== history.fingerprint) throw Error('历史技能包内容已变化，无法回滚。');
    const mode = restoring ? 'rollback' : 'update';
    const changes = describeChanges(current, candidate);
    const view = { mode, skillId: skill.id, current: brief(current), candidate: brief(candidate), changes,
      ...(restoring ? { historyId } : { sourcePath: path.dirname(source) }) };
    if (!changes.length) return { ...view, unchanged: true };
    const now = Date.now();
    for (const [key, value] of pending) if (value.expires <= now) pending.delete(key);
    while (pending.size >= MAX_PREVIEWS) pending.delete(pending.keys().next().value);
    const token = randomUUID();
    pending.set(token, { mode, skillId: skill.id, current: current.fingerprint, candidate: candidate.fingerprint, scope, target, source, expires: now + PREVIEW_LIFETIME_MS });
    return { ...view, token };
  }
  async function apply(skill, token, { scope, authorize = async () => {}, beforeCommit } = {}) {
    const saved = typeof token === 'string' && pending.get(token);
    if (!saved || saved.expires <= Date.now() || saved.skillId !== skill.id || saved.target !== absoluteKey(skill.target) || saved.scope !== scope) {
      throw Error('技能预览已失效，请重新预览后确认。');
    }
    pending.delete(token);
    await authorize(saved.source, saved.mode);
    return replaceSkillPackage(saved.source, skill.target, { expectedName: skill.name, targetManifest: skill.manifestPath,
      expectedSourceFingerprint: saved.candidate, expectedTargetFingerprint: saved.current, keepHistory: true, beforeCommit });
  }
  return { preview, apply };
}

module.exports = { createSkillVersionPreviews, listSkillPackageHistory };
