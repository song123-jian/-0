const { fileCategory, summarizeTaskFiles } = require('./task-file-summary.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { COMMAND_COVERAGE_WARNING, createCommandSnapshot, validateSnapshotParent } = require('./command-snapshot.cjs');
const { officeReviewDiff, supportedOfficeFile } = require('./office-file-review.cjs');
const context = new AsyncLocalStorage();
const hash = value => value === null ? null : crypto.createHash('sha256').update(value).digest('hex');
const MAX_FILE = 2 * 1024 * 1024, MAX_TOTAL = 16 * 1024 * 1024;
const fileKey = value => process.platform === 'win32' ? value.toLowerCase() : value;
const inside = (root, target) => { const rel = path.relative(root, target); return rel === '' || !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep); };
async function read(target) {
  let handle;
  try {
    await validateSnapshotParent(target);
    const info = await fs.lstat(target);
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_FILE) throw Error('文件过大或不是普通文件');
    handle = await fs.open(target, 'r'); const value = Buffer.alloc(info.size + 1); const result = await handle.read(value, 0, value.length, 0);
    if (result.bytesRead !== info.size || (await handle.stat()).size !== info.size) throw Error('读取期间文件发生变化');
    await validateSnapshotParent(target);
    return value.subarray(0, result.bytesRead);
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  finally { await handle?.close(); }
}
const decode = value => value === null ? null : Buffer.from(value, 'base64');
const identity = info => info ? info.dev + ':' + info.ino : null;
const undoPending = record => !record.undone && record.files.some(item => item.restored || item.undoStep);
const undoConflict = item => Error('文件已被后续修改，撤销已停止：' + item.relative);
const stagingConflict = target => Error('撤销暂存文件需要核对：' + target);

async function undoFileState(target) {
  const stat = () => fs.lstat(target, { bigint: true }).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  await validateSnapshotParent(target);
  const initial = await stat();
  if (!initial) return null;
  const content = await read(target);
  const named = await stat();
  if (content === null || !named || identity(named) !== identity(initial) ||
      named.mtimeNs !== initial.mtimeNs || named.ctimeNs !== initial.ctimeNs || named.size !== initial.size) {
    throw Error('核对撤销状态时文件发生变化：' + target);
  }
  return { identity: identity(named), hash: hash(content) };
}

function undoStagingPath(item) {
  if (!item.undoStep.stagingId) return null;
  if (!/^[0-9a-f-]{36}$/i.test(item.undoStep.stagingId)) throw Error('撤销暂存记录格式无效。');
  return path.join(path.dirname(item.target), '.scodex-undo-' + item.undoStep.stagingId + '.tmp');
}

async function inspectUndoStep(item, current) {
  const { original, replacement } = item.undoStep;
  const before = hash(decode(item.before));
  const applied = before === null
    ? current === null
    : replacement != null && current?.identity === replacement && current.hash === before;
  if (!applied && ((current?.identity ?? null) !== original || (current?.hash ?? null) !== hash(decode(item.after)))) {
    throw undoConflict(item);
  }
  const staging = undoStagingPath(item);
  const staged = staging && await undoFileState(staging);
  if (staged && (staged.identity !== replacement || staged.hash !== before) || staging && !applied && replacement && !staged) {
    throw stagingConflict(staging);
  }
  return { applied, staging: staged ? staging : null };
}

function lines(buffer) { if (buffer === null || !buffer.length) return []; const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer); if (text.includes('\0')) throw Error('binary'); const result = text.replace(/\r\n/g, '\n').split('\n'); if (result.at(-1) === '') result.pop(); return result; }
function lineCount(buffer) { try { return lines(buffer).length; } catch { return null; } }
function difference(before, after) {
  let a, b; try { a = lines(before); b = lines(after); } catch { return { added: null, removed: null, diff: '二进制或非 UTF-8 文件：已保存真实文件快照，无法显示文本行差异。' }; }
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const left = a.slice(start, endA), right = b.slice(start, endB); let edits = [];
  if (left.length * right.length <= 2000000) {
    const width = right.length + 1, table = new Uint32Array((left.length + 1) * width);
    for (let i = left.length - 1; i >= 0; i--) for (let j = right.length - 1; j >= 0; j--) table[i * width + j] = left[i] === right[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    let i = 0, j = 0; while (i < left.length || j < right.length) { if (i < left.length && j < right.length && left[i] === right[j]) { edits.push(' ' + left[i++]); j++; } else if (j < right.length && (i === left.length || table[i * width + j + 1] > table[(i + 1) * width + j])) edits.push('+' + right[j++]); else edits.push('-' + left[i++]); }
  } else return { added: null, removed: null, diff: '文本差异超过在线计算上限；请在编辑器中比较完整文件。' };
  const added = edits.filter(line => line[0] === '+').length, removed = edits.filter(line => line[0] === '-').length;
  const first = Math.max(0, start - 3), tail = Math.min(3, a.length - endA, b.length - endB);
  const diff = [`@@ -${first + 1},${endA - first + tail} +${first + 1},${endB - first + tail} @@`, ...a.slice(first, start).map(line => ' ' + line), ...edits, ...a.slice(endA, endA + tail).map(line => ' ' + line)].join('\n');
  return { added, removed, diff: diff || '仅文件存在状态、换行符或字节编码发生变化。' };
}
async function reviewFile(relative, before, after) {
  const identity = { path: relative, beforeHash: hash(before), afterHash: hash(after) };
  if (supportedOfficeFile(relative)) return { ...identity, added: null, removed: null, beforeLines: null, afterLines: null, ...await officeReviewDiff(relative, before, after) };
  const diff = difference(before, after);
  return { ...identity, ...diff, reviewable: diff.added !== null && diff.removed !== null,
    beforeLines: lineCount(before), afterLines: lineCount(after) };
}
async function observeCommit(target, commit) {
  const tracker = context.getStore(); if (!tracker) return commit();
  let before; try { before = await read(target); } catch { tracker.warn('部分大文件未记录，不能撤销未记录的文件。'); return commit(); }
  try { return await commit(); } finally { try { tracker.record(target, before, await read(target)); } catch { tracker.warn('部分文件无法记录，不能撤销未记录的文件。'); } }
}
function recordCommittedFiles(files, warning) {
  const tracker = context.getStore();
  if (!tracker) return;
  if (warning) tracker.warn(warning);
  for (const { target, before, after } of files) tracker.record(target, before, after);
}
function createTaskFileChanges(directory, { encryption, sensitive = () => false, protectedPaths = [], scanLimits = {} } = {}) {
  const busy = new Set();
  function file(id) { if (!/^[0-9a-f-]{36}$/i.test(id || '')) throw Error('无效的任务修改记录'); return path.join(directory, id + '.bin'); }
  async function save(record) {
    if (!encryption?.isEncryptionAvailable()) throw Error('系统加密不可用，未保存撤销记录');
    await fs.mkdir(directory, { recursive: true });
    const destination = file(record.id), temporary = destination + '.tmp';
    await fs.writeFile(temporary, encryption.encryptString(JSON.stringify(record)), { flush: true });
    await fs.rename(temporary, destination);
  }
  async function load(id) { const target = file(id); if ((await fs.stat(target)).size > 48 * 1024 * 1024) throw Error('文件修改记录超过读取限制'); return JSON.parse(encryption.decryptString(await fs.readFile(target))); }
  function summary(record) { return { id: record.id, undone: !!record.undone, undoPending: undoPending(record), warning: record.warning || '', fileSummary: summarizeTaskFiles(record.files.map(item => ({ path: item.relative })), !record.warning && record.coverage?.complete !== false), ...(record.coverage ? { coverage: record.coverage } : {}), files: record.files.map(item => ({ path: item.relative, category: fileCategory(item.relative), ...(item.counts || difference(decode(item.before), decode(item.after))), kind: item.before === null ? 'added' : item.after === null ? 'deleted' : 'modified',
    ...(item.after !== null && { hash: hash(decode(item.after)) }), ...(Number.isFinite(item.lastWriteAt) && { lastWriteAt: item.lastWriteAt }) })).map(({ diff, ...item }) => item) }; }
  function begin(id, workspaceRoot, conversationId, seed = null) {
    const changes = new Map(), warnings = new Set();
    let total = 0, warning = '', reviewWarning = '';
    const warn = value => { warnings.add(value); warning = [...warnings].join(' '); };
    const warnReview = value => { reviewWarning = value; warn(value); };
    const commandSnapshots = createCommandSnapshot({ root: workspaceRoot, directory: path.join(directory, 'scan-' + id),
      encryption, read, sensitive, protectedPaths, warn, warnReview, limits: scanLimits });
    const record = (target, before, after, lastWriteAt = Date.now()) => {
      if (hash(before) === hash(after)) return;
      const key = fileKey(target), prior = changes.get(key);
      if (prior && hash(prior.after) !== hash(before)) { warnReview('文件在任务期间被其他操作修改；撤销已停用，请查看差异。'); prior.conflict = true; }
      const size = ((prior ? prior.before : before)?.length || 0) + (after?.length || 0);
      const previousSize = prior ? (prior.before?.length || 0) + (prior.after?.length || 0) : 0;
      if (total - previousSize + size > MAX_TOTAL || changes.size >= 100 && !prior) { warnReview('修改记录达到容量限制，未记录的文件不能撤销。'); return; }
      total = total - previousSize + size; changes.set(key, { target: prior?.target || target, before: prior ? prior.before : before, after, lastWriteAt, conflict: prior?.conflict || false });
    };
    if (seed) {
      for (const item of seed.files) record(item.target, item.before === null ? null : Buffer.from(item.before, 'base64'), item.after === null ? null : Buffer.from(item.after, 'base64'), item.lastWriteAt ?? null);
      if (seed.coverage) Object.assign(commandSnapshots.coverage, seed.coverage, { reasons: { ...seed.coverage.reasons } });
      if (seed.warning) warn(seed.warning);
      reviewWarning = savedReviewWarning(seed);
    }
    const tracker = { record, warn: warnReview, async run(action) { return context.run(tracker, action); },
      async versions() {
        const files = [];
        for (const { target, after, conflict } of changes.values()) {
          const actual = hash(await read(target));
          files.push({ path: path.relative(workspaceRoot, target).replaceAll('\\', '/'), hash: actual,
            valid: !conflict && actual === hash(after) });
        }
        return files.sort((a, b) => a.path.localeCompare(b.path));
      },
      async verifyCurrentFiles() {
        for (const { target, after, conflict } of changes.values()) {
          if (conflict || hash(await read(target)) !== hash(after)) {
            throw Error('文件在暂停后发生变化，请先核对：' + path.relative(workspaceRoot, target));
          }
        }
      },
      async snapshot() {
        const files = [];
        for (const item of changes.values()) {
          const { target } = item;
          if (hash(item.before) === hash(item.after)) continue;
          let actual;
          try { actual = await read(target); } catch { warnReview('部分修改无法回读，实际差异尚未完整核验。'); continue; }
          if (hash(actual) !== hash(item.after) || item.conflict) { warnReview('文件在任务期间被其他操作修改，不能按旧差异完成复审。'); continue; }
          files.push(await reviewFile(path.relative(workspaceRoot, target).replaceAll('\\', '/'), item.before, actual));
        }
        return { complete: !warning, warning, reviewComplete: !reviewWarning, reviewWarning, files,
          coverage: { ...commandSnapshots.coverage } };
      },
      async command(action, options = {}) {
        const targets = [...new Set([...changes.values()].map(item => item.target).concat((options.reviewPaths || []).map(relative => path.resolve(workspaceRoot, relative))))];
        const before = await commandSnapshots.snapshot({ ...options, targets });
        if (options.signal?.aborted) throw Error('任务已停止。');
        commandSnapshots.coverage.commands++;
        try { return await action(); } finally {
          options.onProgress?.({ detail: '正在核对命令后的文件修改…' });
          const after = await commandSnapshots.snapshot({ targets });
          const paths = [];
          await commandSnapshots.compare(before, after, (target, previous, current) => {
            record(target, previous, current);
            if (hash(previous) !== hash(current)) paths.push(path.relative(workspaceRoot, target).replaceAll('\\', '/'));
          });
          options.onTrackedChanges?.(before.complete && after.complete && !reviewWarning ? paths : []);
        }
      },
      async finish() { try { const files = [...changes.values()].filter(item => hash(item.before) !== hash(item.after)).map(({ target, ...item }) => ({ target, relative: path.relative(workspaceRoot, target).replaceAll('\\', '/'), before: item.before === null ? null : item.before.toString('base64'), after: item.after === null ? null : item.after.toString('base64'), conflict: item.conflict, ...(Number.isFinite(item.lastWriteAt) && { lastWriteAt: item.lastWriteAt }), counts: (({ added, removed }) => ({ added, removed }))(difference(item.before, item.after)) })); if (!files.length && !warning) return null; const value = { id, workspaceRoot, conversationId, warning, reviewWarning, files, coverage: commandSnapshots.coverage }; try { await save(value); } catch { return { ...summary(value), unavailable: true, warning: '无法保存加密记录；撤销与完整差异不可用。' }; } return summary(value); } finally { await commandSnapshots.close(); } } }; return tracker;
  }
  function savedReviewWarning(record) {
    if (typeof record.reviewWarning === 'string') return record.reviewWarning;
    return (record.warning || '').replace(COMMAND_COVERAGE_WARNING, '').trim();
  }
  async function resume(id, workspaceRoot, conversationId) {
    const saved = await load(id);
    await verifyReviewRecords([saved], conversationId, workspaceRoot);
    return begin(id, workspaceRoot, conversationId, saved);
  }
  async function details(id, conversationId, { summaryOnly = false, expectedRoot } = {}) {
    const record = await load(id);
    if (record.conversationId !== conversationId) throw Error('记录不属于此对话');
    if (expectedRoot && path.relative(expectedRoot, record.workspaceRoot)) throw Error('记录不属于当前工作区');
    if (summaryOnly) return summary(record);
    return { id: record.id, undone: !!record.undone, undoPending: undoPending(record), warning: record.warning || '', coverage: record.coverage,
      files: record.files.map(item => ({ path: item.relative, ...difference(item.before === null ? null : Buffer.from(item.before, 'base64'), item.after === null ? null : Buffer.from(item.after, 'base64')) })) };
  }
  async function resultHash(id, conversationId, workspaceRoot, relative) {
    const record = await load(id);
    if (record.conversationId !== conversationId || path.relative(workspaceRoot, record.workspaceRoot)
      || record.undone || undoPending(record) || busy.has(id)) throw Error('产物记录已变化，请重新打开任务结果。');
    const item = record.files.find(entry => fileKey(entry.relative) === fileKey(relative));
    if (!item || item.after === null || item.conflict) throw Error('没有可核对的产物版本。');
    return hash(decode(item.after));
  }
  async function resumeReview(id, conversationId, workspaceRoot) {
    const ids = [...new Set(Array.isArray(id) ? id : [id])];
    if (!ids.length) throw Error('缺少接续修改记录。');
    const records = await Promise.all(ids.map(load));
    const previous = await verifyReviewRecords(records, conversationId, workspaceRoot);
    const warnings = records.map(record => record.warning).filter(Boolean);
    const reviewWarnings = records.map(savedReviewWarning).filter(Boolean);
    return { files: [...previous.values()].map(item => item.path), async snapshot(current) {
      const files = new Map((current.files || []).map(item => [fileKey(item.path), item]));
      for (const [name, item] of previous) {
        const updated = files.get(name), actual = await read(item.target);
        if (updated ? updated.beforeHash !== item.afterHash || updated.afterHash !== hash(actual) : item.afterHash !== hash(actual))
          throw Error('接续期间文件发生外部变化，请先核对：' + item.path);
        if (hash(item.before) === hash(actual)) files.delete(name);
        else files.set(name, await reviewFile(item.path, item.before, actual));
      }
      const warning = [...new Set([...warnings, current.warning].filter(Boolean))].join(' ');
      const reviewWarning = [...new Set([...reviewWarnings, current.reviewWarning].filter(Boolean))].join(' ');
      return { ...current, warning, complete: current.complete && !warning, reviewWarning,
        reviewComplete: (current.reviewComplete ?? (current.complete && !current.warning)) && !reviewWarning,
        files: [...files.values()] };
    } };
  }
  async function verifyReviewRecords(records, conversationId, workspaceRoot) {
    const root = path.resolve(workspaceRoot), previous = new Map();
    for (const record of records) {
      if (record.conversationId !== conversationId || fileKey(path.resolve(record.workspaceRoot)) !== fileKey(root)) throw Error('修改记录不属于当前对话或项目。');
      if (record.undone || undoPending(record)) throw Error('上次修改记录已执行撤销，请核对当前文件后再接续。');
      const conflict = record.files.find(item => item.conflict);
      if (conflict) throw Error('上次修改记录存在并发改动，请先核对：' + conflict.relative);
      for (const item of record.files) {
        const target = path.resolve(root, item.relative);
        if (!inside(root, target) || target === root || fileKey(target) !== fileKey(path.resolve(item.target))) throw Error('上次修改路径已变化，不能自动接续归属复审。');
        const before = item.before === null ? null : Buffer.from(item.before, 'base64');
        const after = item.after === null ? null : Buffer.from(item.after, 'base64');
        const name = fileKey(item.relative);
        const prior = previous.get(name);
        if (prior && prior.afterHash !== hash(before)) throw Error('多次接续间文件发生外部变化，请先核对：' + item.relative);
        previous.set(name, { target, path: item.relative, before: prior ? prior.before : before, afterHash: hash(after) });
      }
    }
    for (const item of previous.values()) {
      if (hash(await read(item.target)) !== item.afterHash) throw Error('文件在停止后发生变化，请先核对：' + item.path);
    }
    return previous;
  }
  async function restoreUndoItem(record, item, validate) {
    const before = decode(item.before);
    await validate(item.target, record.workspaceRoot);
    const current = await undoFileState(item.target);
    if (!item.undoStep) {
      if ((current?.hash ?? null) !== hash(decode(item.after))) throw undoConflict(item);
      item.undoStep = {
        original: current?.identity ?? null,
        stagingId: before === null ? null : crypto.randomUUID(),
        replacement: null,
      };
      await save(record);
    }
    await inspectUndoStep(item, current);
    if (before !== null && !item.undoStep.replacement) {
      // The intended name is on disk before staging. Unknown or changed stages
      // stay in place for inspection. Only a recorded identity can be published.
      const staging = undoStagingPath(item);
      await fs.mkdir(path.dirname(item.target), { recursive: true });
      await validateSnapshotParent(staging);
      const handle = await fs.open(staging, 'wx', 0o600);
      let created;
      try {
        try {
          created = identity(await handle.stat({ bigint: true }));
          await handle.writeFile(before);
          await handle.sync();
        } finally { await handle.close(); }
        item.undoStep.replacement = created;
        await save(record);
      } catch (error) {
        // A normal error can release a stage we still own. A subsequent retry
        // must also tolerate a failed save whose durable state is earlier.
        if (!item.undoStep.replacement && created) {
          await validateSnapshotParent(staging);
          const named = await fs.lstat(staging, { bigint: true }).catch(() => null);
          if (identity(named) === created) await fs.unlink(staging).catch(() => {});
        }
        throw error;
      }
    }
    await validate(item.target, record.workspaceRoot);
    const pending = await inspectUndoStep(item, await undoFileState(item.target));
    if (!pending.applied) {
      if (before === null) await fs.unlink(item.target);
      else if (item.after === null) await fs.link(pending.staging, item.target);
      else await fs.rename(pending.staging, item.target);
    }
    const updated = await undoFileState(item.target);
    const confirmed = await inspectUndoStep(item, updated);
    if (!confirmed.applied) throw Error('撤销后回读未通过：' + item.relative);
    if (confirmed.staging) await fs.unlink(confirmed.staging);
    delete item.undoStep;
    item.restored = true;
    await save(record);
  }

  async function undoMany(ids, { conversationId, validate, withCommit }) {
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw Error('无效的任务修改记录');
    const unique = [...new Set(ids)];
    if (unique.some(id => busy.has(id))) throw Error('撤销正在进行');
    unique.forEach(id => busy.add(id));
    try {
      const records = [];
      for (const id of unique) {
        const record = await load(id);
        if (record.conversationId !== conversationId) throw Error('记录不属于此对话');
        if (!record.undone && (record.warning || record.files.some(item => item.conflict))) throw Error('此任务的修改记录不完整或存在并发修改，请手动检查差异。');
        records.push(record);
      }
      const pending = records.filter(record => !record.undone);
      const key = target => fileKey(path.resolve(target));
      const targets = [...new Map(pending.flatMap(record => record.files.filter(item => !item.restored)
        .map(item => [key(item.target), item.target]))).values()].sort();
      const lock = async index => {
        if (index < targets.length) return withCommit(targets[index], () => lock(index + 1));
        // Simulate the complete reverse chain before changing any file. Later
        // answers can touch the same path; older snapshots must match in turn.
        const expected = new Map();
        for (const record of pending) for (const item of record.files.filter(item => !item.restored)) {
          await validate(item.target, record.workspaceRoot);
          const target = key(item.target);
          if (item.undoStep) {
            if (expected.has(target)) throw Error('请先继续该文件上一次未完成的撤销：' + item.relative);
            await inspectUndoStep(item, await undoFileState(item.target));
          } else {
            const actual = expected.has(target) ? expected.get(target) : hash(await read(item.target));
            if (actual !== hash(decode(item.after))) throw undoConflict(item);
          }
          expected.set(target, hash(decode(item.before)));
        }
        for (const record of pending) {
          for (const item of record.files.filter(item => !item.restored)) await restoreUndoItem(record, item, validate);
          record.undone = true;
          await save(record);
        }
        return records.map(summary);
      };
      return await lock(0);
    } finally { unique.forEach(id => busy.delete(id)); }
  }
  async function undo(id, options) { return (await undoMany([id], options))[0]; }
  return { begin, resume, details, resultHash, resumeReview, undo, undoMany, isBusy: () => busy.size > 0 };
}
module.exports = { createTaskFileChanges, observeCommit, recordCommittedFiles, difference, MAX_FILE, MAX_TOTAL };
