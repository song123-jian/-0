const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const EXCLUDED = new Set(['.git', 'node_modules', 'dist', 'release', 'target', '.next', '.cache', '__pycache__']);
const COMMAND_COVERAGE_WARNING = '命令文件记录不完整；仅展示已确认的修改，整批撤销已停用。';
const fileKey = target => process.platform === 'win32' ? target.toLowerCase() : target;
const inside = (root, target) => { const rel = path.relative(root, target); return rel === '' || !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep); };
const fingerprint = info => [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
const check = signal => { if (signal?.aborted) throw Error('任务已停止。'); };

async function validateSnapshotParent(target) {
  let parent = path.dirname(target);
  for (;;) {
    try {
      const actual = await fs.realpath(parent);
      if (fileKey(actual) !== fileKey(parent)) throw Error('文件路径包含目录联接或符号链接');
      return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      // A dangling link can have no real path while the link itself exists.
      const entry = await fs.lstat(parent).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (entry || path.dirname(parent) === parent) throw Error('文件的父目录路径无法核验');
      parent = path.dirname(parent);
    }
  }
}

// Only metadata is reused. Every restorable byte is retained in memory or in a
// bounded encrypted spill file before the command is allowed to start.
function createCommandSnapshot({ root, directory, encryption, read, sensitive, protectedPaths, warn, warnReview, limits = {} }) {
  const maxEntries = Math.max(1, Math.min(6000, limits.maxEntries || 6000));
  const maxBytes = Math.max(1, Math.min(128 * 1024 * 1024, limits.maxBytes || 128 * 1024 * 1024));
  const maxMs = Math.max(1, Math.min(2000, limits.maxMs || 2000));
  const memoryLimit = 16 * 1024 * 1024, maxFile = 2 * 1024 * 1024;
  const spillFiles = new Set(), skipped = new Set(); let cache = new Map();
  const coverage = { complete: true, commands: 0, scannedFiles: 0, reusedFiles: 0, readBytes: 0, skippedFiles: 0, durationMs: 0, reasons: {} };
  function incomplete(reason, target = '') {
    coverage.complete = false;
    const key = reason + ':' + target;
    if (!skipped.has(key)) { skipped.add(key); coverage.reasons[reason] = (coverage.reasons[reason] || 0) + 1; if (target) coverage.skippedFiles++; }
    warn(COMMAND_COVERAGE_WARNING);
  }
  async function snapshot({ signal, onProgress = () => {}, targets = [] } = {}) {
    check(signal);
    const started = performance.now(), queue = [root], files = new Map(), missing = new Set(), prioritized = new Set();
    let entriesSeen = 0, bytes = 0, memoryBytes = 0, complete = true;
    const skip = (reason, target) => { complete = false; incomplete(reason, target); };
    const expired = () => { if (performance.now() - started < maxMs) return false; skip('time'); return true; };
    async function capture(target, precise = false) {
      const name = fileKey(target);
      try {
        if (precise) await validateSnapshotParent(target);
        const info = await fs.lstat(target, { bigint: true });
        if (info.isSymbolicLink() || !info.isFile()) { skip('changed', target); return; }
        const size = Number(info.size), stamp = fingerprint(info);
        coverage.scannedFiles++;
        if (size > maxFile) {
          files.set(name, { target, stamp, large: true });
          return;
        }
        if (bytes + size > maxBytes) { skip('bytes', target); return; }
        bytes += size;
        const previous = cache.get(name);
        const reusable = previous?.stamp === stamp && !previous.large;
        if (reusable && (!previous.value || memoryBytes + size <= memoryLimit)) {
          files.set(name, previous);
          memoryBytes += previous.value?.length || 0;
          coverage.reusedFiles++;
          return;
        }
        const value = reusable ? previous.value : await read(target);
        if (!reusable) {
          if (value === null || fingerprint(await fs.lstat(target, { bigint: true })) !== stamp) { skip('changed', target); return; }
          coverage.readBytes += value.length;
        }
        if (memoryBytes + value.length <= memoryLimit) { files.set(name, { target, stamp, value }); memoryBytes += value.length; }
        else {
          if (!encryption?.isEncryptionAvailable()) { skip('storage', target); return; }
          await fs.mkdir(directory, { recursive: true, mode: 0o700 });
          const disk = path.join(directory, crypto.randomUUID() + '.bin');
          spillFiles.add(disk);
          await fs.writeFile(disk, encryption.encryptString(value.toString('base64')), { flag: 'wx', mode: 0o600 });
          files.set(name, { target, stamp, disk });
        }
        if (reusable) coverage.reusedFiles++;
      } catch (error) {
        if (precise && error.code === 'ENOENT' && await read(target).catch(() => undefined) === null) missing.add(name);
        else skip('unreadable', target);
      }
    }
    onProgress({ detail: '正在核对命令文件基线…' });
    for (const target of targets) {
      check(signal);
      if (prioritized.size >= maxEntries) { skip('entries'); break; }
      if (expired()) break;
      const relative = path.relative(root, target);
      if (!relative || !inside(root, target) || relative.split(path.sep).some(part => EXCLUDED.has(part.toLowerCase()))
        || sensitive(relative) || protectedPaths.some(value => inside(value, target))) continue;
      const name = fileKey(target);
      if (prioritized.has(name)) continue;
      prioritized.add(name);
      await capture(target, true);
    }
    outer: while (queue.length) {
      check(signal); if (expired()) break;
      const dir = queue.pop(); let entries;
      try {
        if ((await fs.lstat(dir)).isSymbolicLink()) { skip('link', dir); continue; }
        entries = (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name, 'en'));
      } catch { skip('unreadable', dir); continue; }
      for (const entry of entries) {
        check(signal); if (expired()) break outer;
        const target = path.join(dir, entry.name);
        if (entry.isSymbolicLink() || EXCLUDED.has(entry.name.toLowerCase()) || sensitive(path.relative(root, target)) || protectedPaths.some(value => inside(value, target))) continue;
        if (++entriesSeen > maxEntries) { skip('entries'); break outer; }
        if (entry.isDirectory()) { queue.push(target); continue; }
        if (entry.isFile() && !prioritized.has(fileKey(target))) await capture(target);
      }
    }
    coverage.durationMs += Math.round(performance.now() - started); cache = files;
    return { files, complete, missing };
  }
  async function bytes(entry) {
    return entry.disk ? Buffer.from(encryption.decryptString(await fs.readFile(entry.disk)), 'base64') : entry.value;
  }
  async function compare(before, after, record) {
    for (const name of new Set([...before.files.keys(), ...after.files.keys()])) {
      const a = before.files.get(name), b = after.files.get(name);
      if (a?.stamp && a.stamp === b?.stamp) continue;
      if (!a && !before.complete && !before.missing.has(name)) continue;
      const target = (a || b).target;
      if (a?.large || b?.large) {
        incomplete('large', target);
        if (b || after.complete || after.missing.has(name)) warnReview('已发现大文件发生变化，缺少可核验的完整差异：' + path.relative(root, target));
        continue;
      }
      try { record(target, a ? await bytes(a) : null, b ? await bytes(b) : await read(target)); }
      catch {
        incomplete('changed', target);
        warnReview('无法核验命令修改的文件：' + path.relative(root, target));
      }
    }
    const keep = new Set([...cache.values()].map(item => item.disk).filter(Boolean));
    for (const file of spillFiles) if (!keep.has(file)) { await fs.rm(file, { force: true }); spillFiles.delete(file); }
  }
  return { coverage, snapshot, compare, async close() { cache.clear(); if (spillFiles.size) await fs.rm(directory, { recursive: true, force: true }); spillFiles.clear(); } };
}

module.exports = { COMMAND_COVERAGE_WARNING, createCommandSnapshot, validateSnapshotParent };
