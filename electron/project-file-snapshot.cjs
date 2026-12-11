const fs = require('node:fs/promises');
const { lstatSync } = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { validateSnapshotParent } = require('./command-snapshot.cjs');
const { MAX_FILE } = require('./task-file-changes.cjs');

const pathKey = target => process.platform === 'win32' ? target.toLowerCase() : target;
const identity = entry => `${entry.dev}:${entry.ino}`;
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const fingerprint = entry => [entry.dev, entry.ino, entry.mode, entry.size, entry.nlink, entry.mtimeNs, entry.ctimeNs].join(':');

function snapshotMatchesPath(file, captured) {
  const entry = lstatSync(file.target, { bigint: true, throwIfNoEntry: false });
  return entry?.isFile() === true && fingerprint(entry) === captured.fingerprint;
}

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
    return { content, hash: digest(content), identity: identity(initial), links: initial.nlink, fingerprint: fingerprint(initial) };
  } finally {
    await handle.close();
  }
}

module.exports = { pathKey, identity, digest, entryAt, parentOf, snapshot, snapshotMatchesPath };
