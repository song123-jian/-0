const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { readInstructionFile } = require('./instruction-context.cjs');
const { withFileCommit } = require('./file-commit.cjs');

const MAX_BYTES = 1024 * 1024;
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

async function localPath(target, missing = false) {
  const absolute = path.resolve(target);
  let current = path.parse(absolute).root;
  const parts = absolute.slice(current.length).split(path.sep).filter(Boolean);
  for (let index = 0; index < parts.length; index++) {
    current = path.join(current, parts[index]);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) throw new Error('规则文件及保存目录不能使用符号链接或目录联接。');
      if (index < parts.length - 1 && !stat.isDirectory()) throw new Error('规则保存目录不可用。');
      if (index === parts.length - 1 && !stat.isFile()) throw new Error('规则保存目标必须是普通文件。');
    } catch (error) {
      if (missing && index === parts.length - 1 && error.code === 'ENOENT') return;
      throw error;
    }
  }
}

async function record(file) {
  await localPath(file, true);
  try {
    if ((await fs.stat(file)).size > MAX_BYTES) throw new Error('规则文件超过 1 MiB，请在文本编辑器中整理后再打开。');
    return { ...(await readInstructionFile(file)), exists: true };
  } catch (error) {
    if (error.code === 'ENOENT') return { path: file, exists: false, content: '', hash: null, signature: null };
    throw error;
  }
}

function createAgentsDocumentStore(root, { guard = async () => {} } = {}) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new Error('找不到 Scodex 规则保存目录。');
  const target = path.join(path.resolve(root), 'AGENTS.md');
  const override = path.join(path.resolve(root), 'AGENTS.override.md');
  const backup = target + '.scodex-previous';

  async function read() {
    const current = await record(target), replacement = await record(override);
    const revision = hash(JSON.stringify([current.hash, current.signature, replacement.hash, replacement.signature]));
    return { path: target, exists: current.exists, content: current.content, hash: current.hash, revision,
      hasOverride: Boolean(replacement.content.trim()), overridePath: override, backupPath: backup };
  }

  async function save(input) {
    if (!input || typeof input.content !== 'string' || !/^[a-f0-9]{64}$/.test(input.revision || '')) throw new Error('规则内容或文件版本无效，请重新打开编辑器。');
    if (input.content.includes('\0') || Buffer.from(input.content, 'utf8').toString('utf8') !== input.content) throw new Error('规则必须是有效的 UTF-8 文本。');
    if (Buffer.byteLength(input.content, 'utf8') > MAX_BYTES) throw new Error('规则内容不能超过 1 MiB。');
    return withFileCommit(target, async () => {
      await guard();
      const original = await read();
      const assertRevision = async () => {
        const latest = await read();
        if (latest.revision !== input.revision) throw new Error('AGENTS.md 或覆盖规则已被外部修改，未覆盖任何内容。请保留草稿并重新加载。');
      };
      await assertRevision();
      const newline = original.content.includes('\r\n') ? '\r\n' : '\n';
      const content = input.content.replace(/^\uFEFF/, '').replace(/\r\n|\r|\n/g, newline);
      const bytes = Buffer.from(content, 'utf8'), expected = hash(bytes);
      if (bytes.length > MAX_BYTES) throw new Error('规则内容不能超过 1 MiB。');
      if (original.hash === expected) return original;
      const temporary = target + '.scodex-' + crypto.randomUUID() + '.tmp';
      const backupTemporary = backup + '.' + crypto.randomUUID() + '.tmp';
      try {
        await fs.writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
        await assertRevision();
        if (original.exists) {
          const previous = await fs.readFile(target);
          if (hash(previous) !== original.hash) throw new Error('AGENTS.md 已被外部修改，请保留草稿并重新加载。');
          await localPath(backup, true);
          await fs.writeFile(backupTemporary, previous, { flag: 'wx', mode: 0o600 });
          if (hash(await fs.readFile(backupTemporary)) !== original.hash) throw new Error('规则备份未完成，原文件已保留。');
          await localPath(backup, true);
          await fs.rename(backupTemporary, backup);
        }
        await guard();
        await assertRevision();
        await localPath(target, true);
        if (original.exists) await fs.rename(temporary, target);
        else {
          // An exclusive link makes creation atomic without replacing a newly created file.
          try { await fs.link(temporary, target); }
          catch (error) { if (error.code === 'EEXIST') throw new Error('AGENTS.md 已由其他操作创建，请保留草稿并重新加载。'); throw error; }
        }
        const saved = await read();
        if (saved.hash !== expected) throw new Error('规则保存后已被外部修改，请保留草稿并重新加载。');
        return saved;
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => {});
        await fs.rm(backupTemporary, { force: true }).catch(() => {});
      }
    });
  }
  return { read, save };
}

module.exports = { createAgentsDocumentStore };
