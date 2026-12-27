'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { readSkillManifest } = require('./skill-package.cjs');
const key = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
const LIMIT = 128;
const SKIP = /^(?:node_modules|cache|dist|release|secrets|backups?)$/i;
const identity = stat => [stat.dev, stat.ino, stat.birthtimeNs].join(':');
const signature = stat => [identity(stat), stat.size, stat.ctimeNs, stat.mtimeNs, stat.nlink].join(':');
const bounded = value => String(value || '').replace(/[\x00-\x1f\x7f]/gu, '').trim().slice(0, 240);
const field = (header, name) => bounded(header.match(new RegExp('^' + name + ':[ \\t]*([^\\r\\n]+)', 'im'))?.[1]?.replace(/^['"]|['"]$/g, ''));

async function assertSkillSourceRoot(input) {
  if (typeof input !== 'string' || !path.isAbsolute(input) || input.length > 4096 || /[\x00-\x1f]/u.test(input)
    || process.platform === 'win32' && !/^[a-z]:[\\/]/iu.test(input)) throw Error('请选择本机技能文件夹。');
  const root = path.resolve(input);
  if (root === path.parse(root).root) throw Error('不能将盘符根目录登记为技能来源，请选择更具体的文件夹。');
  try {
    const stat = await fs.lstat(root);
    if (!stat.isDirectory() || key(await fs.realpath(root)) !== key(root)) throw Error('不跨越目录链接。');
  } catch (error) { throw Error('技能文件夹无法读取、已移动或通过目录链接访问。', { cause: error }); }
  return root;
}

async function readHeader(file) {
  const before = await fs.lstat(file, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || key(await fs.realpath(file)) !== key(file)) return null;
  const handle = await fs.open(file, 'r');
  try {
    if (signature(await handle.stat({ bigint: true })) !== signature(before)) return null;
    const buffer = Buffer.alloc(Math.min(Number(before.size), 16 * 1024));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (key(await fs.realpath(file)) !== key(file) || signature(await fs.lstat(file, { bigint: true })) !== signature(before)) return null;
    const header = buffer.subarray(0, bytesRead).toString('utf8').match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/)?.[1] || '';
    return { header, manifestIdentity: signature(before) };
  } finally { await handle.close(); }
}

async function assertDiscoveredSkill(skill) {
  if (!skill?.sourceIdentity) return;
  try {
    const root = await assertSkillSourceRoot(skill.sourceRoot);
    const file = await fs.lstat(skill.absolutePath, { bigint: true });
    if (identity(await fs.lstat(root, { bigint: true })) !== skill.sourceIdentity || !file.isFile()
      || key(await fs.realpath(skill.absolutePath)) !== key(skill.absolutePath) || signature(file) !== skill.manifestIdentity) throw Error('changed');
  } catch (error) { throw Error('技能来源已变化，请重新提交任务。', { cause: error }); }
}

async function listScopedSkillSources(sources, { guard = async () => {}, authorize = async () => {} } = {}) {
  const rows = [];
  for (const source of sources) {
    await guard();
    const root = await assertSkillSourceRoot(source.path);
    await authorize(root, source);
    const sourceIdentity = identity(await fs.lstat(root, { bigint: true }));
    const prefix = (source.scope === 'temporary' ? 'folder:' : 'project-folder:')
      + createHash('sha256').update(String(source.projectId || '') + '\0' + key(root)).digest('hex').slice(0, 20);
    let remaining = LIMIT;
    async function scan(directory, depth) {
      if (remaining <= 0 || depth > 4) return;
      await guard();
      if (key(await fs.realpath(directory)) !== key(directory)) return;
      const entries = await fs.opendir(directory);
      for await (const entry of entries) {
        if (--remaining < 0) break;
        if (entry.isSymbolicLink()) continue;
        const file = path.join(directory, entry.name);
        if (depth === 0 && entry.isDirectory() && ['.agents', '.codex'].includes(entry.name.toLowerCase())) {
          const skillDirectory = path.join(file, 'skills');
          try { if ((await fs.lstat(skillDirectory)).isDirectory()) await scan(skillDirectory, 0 + depth + 2); }
          catch (error) { if (error.code !== 'ENOENT') throw error; }
        } else if (entry.name.startsWith('.') || SKIP.test(entry.name)) continue;
        else if (entry.isDirectory()) await scan(file, depth + 1);
        else if (entry.isFile() && entry.name.toLowerCase() === 'skill.md') {
          const entry = await readHeader(file);
          if (entry === null) continue;
          const { header, manifestIdentity } = entry;
          const manifest = await readSkillManifest(file, { includeContent: false }).catch(() => null);
          if (!manifest || manifest.manifestIdentity !== manifestIdentity) continue;
          const relative = path.relative(root, file).replaceAll(path.sep, '/');
          const name = manifest?.name || field(header, 'name') || bounded(path.basename(directory));
          rows.push({ id: prefix + ':' + createHash('sha256').update(relative).digest('hex').slice(0, 20),
            name, displayName: manifest?.displayName || field(header, 'name_zh'), description: manifest?.description || field(header, 'description'),
            shortDescription: manifest.shortDescription || '',
            requiredMcp: (manifest?.requiredMcp || field(header, 'mcp').replace(/^\[|\]$/g, '')).replace(/["']/g, ''),
            defaultPrompt: manifest?.defaultPrompt || '', allowImplicitInvocation: manifest?.allowImplicitInvocation !== false,
            policyProducts: manifest?.policyProducts || [], dependencies: manifest?.dependencies || [],
            metadataPath: manifest?.metadataPath || '', metadataPresent: Boolean(manifest?.metadataPresent), metadataIssue: manifest?.metadataIssue || '',
            metadataHash: manifest.metadataHash || '',
            declaredVersion: manifest.declaredVersion || '',
            ...(manifest.skillChecks && { skillChecks: manifest.skillChecks }),
            interfaceIcon: manifest?.interfaceIcon || '', brandColor: manifest?.brandColor || '',
            source: relative, absolutePath: file, sourceRoot: root, sourceIdentity, manifestIdentity, originScope: source.scope,
            sourceLabel: source.scope === 'temporary' ? '本轮添加的文件夹'
              : source.scope === 'generated-learning' ? '本机学习技能'
                : '当前项目登记目录' });
        }
      }
    }
    await scan(root, 0);
    await guard();
  }
  return rows;
}

function availabilityForSkill(skill, servers, { readOnly = false, allowed = true } = {}) {
  if (skill.metadataIssue) return skill.metadataIssue;
  const required = [...new Set(String(skill.requiredMcp || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean))];
  if (!required.length) return '';
  if (!allowed) return '当前权限不允许调用所需的外部工具。';
  for (const dependency of required) {
    const matching = servers.filter(server => [server.id, server.name].some(value => String(value || '').toLowerCase() === dependency));
    if (matching.length !== 1 || matching[0].status !== 'connected') return '所需的外部工具未连接或来源不明确，未执行该技能。';
    if (!(matching[0].tools || []).some(tool => !readOnly || tool.allowedInPlan === true)) return '本轮没有可用且获准的外部工具，未执行该技能。';
  }
  return '';
}

module.exports = { assertSkillSourceRoot, assertDiscoveredSkill, listScopedSkillSources, availabilityForSkill };
