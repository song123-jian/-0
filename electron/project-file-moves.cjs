const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { validateSnapshotParent } = require('./command-snapshot.cjs');
const { MAX_FILE, MAX_TOTAL, recordCommittedFiles } = require('./task-file-changes.cjs');

const MAX_MOVES = 24;
const pathKey = target => process.platform === 'win32' ? target.toLowerCase() : target;
const identity = entry => `${entry.dev}:${entry.ino}`;
const digest = data => crypto.createHash('sha256').update(data).digest('hex');

async function entryAt(target) {
  try {
    return await fs.lstat(target, { bigint: true });
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function parentOf(file, expected) {
  await validateSnapshotParent(file.target);
  const parent = await entryAt(path.dirname(file.target));
  if (!parent?.isDirectory() || parent.isSymbolicLink()) throw Error(`父目录必须已存在：${file.relative}`);
  if (expected && identity(parent) !== expected) throw Error(`父目录已变化：${file.relative}`);
  return parent;
}

async function snapshot(file) {
  const initial = await entryAt(file.target);
  const limit = BigInt(MAX_FILE);
  if (!initial?.isFile() || initial.isSymbolicLink() || initial.size > limit) {
    throw Error(`源或目标必须是 2 MiB 以内的普通文件：${file.relative}`);
  }
  if (pathKey(await fs.realpath(file.target)) !== pathKey(file.target)) throw Error(`请使用文件的原始路径：${file.relative}`);
  const handle = await fs.open(file.target, 'r');
  try {
    const size = Number(initial.size);
    const data = Buffer.alloc(size + 1);
    const { bytesRead } = await handle.read(data, 0, data.length, 0);
    const current = await handle.stat({ bigint: true });
    const named = await entryAt(file.target);
    if (!named || bytesRead !== size || [current, named].some(entry =>
      identity(entry) !== identity(initial) || entry.size !== initial.size || entry.mtimeNs !== initial.mtimeNs)) {
      throw Error(`读取期间文件发生变化：${file.relative}`);
    }
    const content = data.subarray(0, bytesRead);
    return { content, hash: digest(content), identity: identity(initial), links: initial.nlink };
  } finally {
    await handle.close();
  }
}

async function expectMissing(file) {
  if (await entryAt(file.target)) throw Error(`目标名称已占用：${file.relative}`);
}

async function expectSame(file, before) {
  const actual = await snapshot(file);
  if (actual.hash !== before.hash || actual.identity !== before.identity) throw Error(`文件已发生变化：${file.relative}`);
}

function requireClean(move, isDirty) {
  if (isDirty(move.from.target) || isDirty(move.to.target)) {
    throw Error(`请先处理未保存编辑：${move.from.relative} → ${move.to.relative}`);
  }
}

async function inspectMoves(moves, { verifyHash, isDirty, check }) {
  const seen = new Set();
  for (const { from, to } of moves) {
    for (const file of [from, to]) {
      const key = pathKey(file.target);
      if (seen.has(key)) throw Error(`批次包含重复或互相占用的路径：${file.relative}`);
      seen.add(key);
    }
  }
  const checked = [];
  let totalBytes = 0;
  for (const move of moves) {
    await check();
    requireClean(move, isDirty);
    const fromParent = await parentOf(move.from);
    const toParent = await parentOf(move.to);
    if (fromParent.dev !== toParent.dev) throw Error(`移动需要位于同一卷：${move.to.relative}`);
    await expectMissing(move.to);
    const before = await snapshot(move.from);
    if (before.links !== 1n) throw Error(`源文件已有其他硬链接：${move.from.relative}`);
    if (verifyHash && before.hash !== move.expectedHash) throw Error(`预览后源文件已变化：${move.from.relative}。请重新预览。`);
    totalBytes += before.content.length;
    if (totalBytes * 2 > MAX_TOTAL) throw Error('批次超过 8 MiB 文件快照容量，请分批操作。');
    checked.push({ ...move, before, fromParent: identity(fromParent), toParent: identity(toParent) });
  }
  return { moves: checked, totalBytes };
}

async function verifyParents(move, isDirty) {
  requireClean(move, isDirty);
  await parentOf(move.from, move.fromParent);
  await parentOf(move.to, move.toParent);
}

async function restorable(move, isDirty) {
  await verifyParents(move, isDirty);
  const from = await entryAt(move.from.target);
  const to = await entryAt(move.to.target);
  if (!from && !to) throw Error('原路径和目标都不可用：' + move.from.relative);
  if (from) await expectSame(move.from, move.before);
  if (to) await expectSame(move.to, move.before);
  return { from, to };
}

async function restoreMove(move, isDirty) {
  const { from, to } = await restorable(move, isDirty);
  if (to) {
    if (!from) await fs.link(move.to.target, move.from.target);
    await expectSame(move.from, move.before);
    await expectSame(move.to, move.before);
    await fs.unlink(move.to.target);
  }
  await expectSame(move.from, move.before);
  await expectMissing(move.to);
}

async function commitMoves(moves, { check, isDirty, onFileChanged, beginRecovery }) {
  const finishRecovery = await beginRecovery?.(moves);
  const staged = [];
  let removed = 0;
  try {
    // Reserve every destination without replacing anything before removing a source name.
    for (const move of moves) {
      await check();
      await verifyParents(move, isDirty);
      await expectSame(move.from, move.before);
      await fs.link(move.from.target, move.to.target);
      staged.push(move);
    }
    for (const move of staged) {
      await check();
      await verifyParents(move, isDirty);
      await expectSame(move.to, move.before);
      await expectSame(move.from, move.before);
      await fs.unlink(move.from.target);
      removed++;
    }
    for (const move of staged) {
      await verifyParents(move, isDirty);
      await expectSame(move.to, move.before);
      await expectMissing(move.from);
    }
    await check();
    await finishRecovery?.();
  } catch (error) {
    const unresolved = [];
    for (const move of staged.reverse()) {
      try {
        await restoreMove(move, isDirty);
      } catch {
        unresolved.push({ from: move.from.relative, to: move.to.relative });
      }
    }
    if (!unresolved.length && finishRecovery) await finishRecovery().catch(() => {});
    if (unresolved.length) {
      recordCommittedFiles([], '批量移动未能完全回退。请核对操作记录中的源和目标路径。');
      for (const move of staged) {
        onFileChanged(move.from.target);
        onFileChanged(move.to.target);
      }
    }
    return { ok: false, error: error.message, rollback: { complete: !unresolved.length, staged: staged.length, removed, unresolved } };
  }

  recordCommittedFiles(moves.flatMap(move => [
    { target: move.from.target, before: move.before.content, after: null },
    { target: move.to.target, before: null, after: move.before.content },
  ]));
  for (const move of moves) {
    onFileChanged(move.from.target);
    onFileChanged(move.to.target);
  }
  return { ok: true };
}

// Until the journal is removed, all the original names must be recoverable.
function createMoveRecovery(directory, encryption) {
  const pending = new Map();
  let unavailable = false;
  const MAX_JOURNAL = 2 * 1024 * 1024;
  const journalPath = id => path.join(directory, id + '.bin');
  function requireEncryption() {
    if (!encryption?.isEncryptionAvailable()) throw Error('系统加密不可用，无法记录待恢复的批量移动。');
  }
  async function forget(id) {
    await fs.unlink(journalPath(id));
    pending.delete(id);
  }
  async function begin(projectId, moves) {
    if (unavailable) throw Error('批量移动恢复记录无法读取，请核对本机资料目录后重开工作台。');
    requireEncryption();
    const root = moves[0].from.root;
    const pairs = moves.map(({ from, to, before, fromParent, toParent }) => ({
      from: from.relative, to: to.relative, before: { hash: before.hash, identity: before.identity }, fromParent, toParent,
    }));
    const targets = new Set(moves.flatMap(({ from, to }) => [pathKey(from.target), pathKey(to.target)]));
    for (const existing of pending.values()) {
      if (existing.moves.some(({ from, to }) => [from, to].some(relative => targets.has(pathKey(path.resolve(existing.root, relative)))))) {
        throw Error('这个批次涉及尚待恢复的文件，请先核对上一次移动。');
      }
    }
    const record = { version: 1, root, projectId, moves: pairs };
    const encoded = await encryption.encryptString(JSON.stringify(record));
    if (encoded.length > MAX_JOURNAL) throw Error('批量移动恢复记录超出容量。');
    await validateSnapshotParent(journalPath('probe'));
    await fs.mkdir(directory, { recursive: true });
    const id = crypto.randomUUID();
    const target = journalPath(id);
    const temporary = target + '.tmp';
    await validateSnapshotParent(target);
    const handle = await fs.open(temporary, 'wx');
    try {
      try {
        await handle.writeFile(encoded);
        await handle.sync();
      } finally { await handle.close(); }
      await fs.rename(temporary, target);
    } finally {
      await fs.unlink(temporary).catch(() => {});
    }
    pending.set(id, record);
    return () => forget(id);
  }
  function validRecord(record) {
    const validIdentity = value => typeof value === 'string' && /^\d+:\d+$/.test(value);
    const validPath = value => typeof value === 'string' && value.length > 0 && value.length <= 4096;
    return record?.version === 1 && validPath(record.root) && path.isAbsolute(record.root)
      && typeof record.projectId === 'string' && Array.isArray(record.moves) && record.moves.length > 0
      && record.moves.length <= MAX_MOVES && record.moves.every(item => item && validPath(item.from) && validPath(item.to)
        && /^[0-9a-f]{64}$/.test(item.before?.hash || '') && validIdentity(item.before?.identity)
        && validIdentity(item.fromParent) && validIdentity(item.toParent));
  }
  async function recover(resolveScope) {
    let restored = 0;
    let blocked = 0;
    let names;
    try {
      await validateSnapshotParent(journalPath('probe'));
      names = await fs.readdir(directory);
    } catch (error) {
      if (error.code === 'ENOENT') return { restored, blocked };
      unavailable = true;
      return { restored, blocked: 1 };
    }
    for (const name of names) {
      if (/^[a-f0-9-]{36}\.bin\.tmp$/.test(name)) {
        // A temporary journal precedes all project writes. It can be left by interruption during creation.
        const temporary = path.join(directory, name);
        if ((await entryAt(temporary).catch(() => null))?.isFile()) await fs.unlink(temporary).catch(() => {});
      }
      if (!/^[a-f0-9-]{36}\.bin$/.test(name)) continue;
      const id = name.slice(0, -4);
      try {
        requireEncryption();
        const target = journalPath(id);
        const entry = await entryAt(target);
        if (!entry?.isFile() || entry.size > BigInt(MAX_JOURNAL)) throw Error('恢复记录无法读取。');
        const encoded = await fs.readFile(target);
        if (encoded.length > MAX_JOURNAL) throw Error('恢复记录超出容量。');
        const record = JSON.parse(await encryption.decryptString(encoded));
        if (!validRecord(record)) throw Error('恢复记录格式无效。');
        pending.set(id, record);
      } catch {
        unavailable = true;
        blocked++;
      }
    }
    for (const [id, record] of pending) {
      try {
        const resolve = await resolveScope(record.projectId, record.root);
        const moves = [];
        const seen = new Set();
        for (const item of record.moves) {
          const from = await resolve(item.from);
          const to = await resolve(item.to);
          for (const file of [from, to]) {
            const key = pathKey(file.target);
            if (pathKey(file.root) !== pathKey(record.root) || seen.has(key)) throw Error('恢复路径不属于原批次。');
            seen.add(key);
          }
          const move = { ...item, from, to };
          await restorable(move, () => false);
          moves.push(move);
        }
        for (const move of moves.reverse()) await restoreMove(move, () => false);
        await forget(id);
        restored++;
      } catch { blocked++; }
    }
    return { restored, blocked };
  }
  return { begin, recover };
}

module.exports = { MAX_MOVES, inspectMoves, commitMoves, createMoveRecovery };
