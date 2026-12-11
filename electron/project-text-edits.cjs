const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { withFileCommits } = require('./file-commit.cjs');
const { MAX_FILE, recordCommittedFiles } = require('./task-file-changes.cjs');
const { pathKey, identity, digest, parentOf, snapshot, snapshotMatchesPath } = require('./project-file-snapshot.cjs');

const MAX_EDITS = 24;
const MAX_PATCH_CHARS = 16_000;
const MAX_PATCH_BYTES = 256 * 1024;
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const MAX_PREVIEWS = 32;
const previews = new Map();

function validText(value) {
  return typeof value === 'string' && value.length <= MAX_PATCH_CHARS && value.isWellFormed() && !value.includes('\0');
}

function validateEdits(edits) {
  if (!Array.isArray(edits) || !edits.length || edits.length > MAX_EDITS) throw Error('请提供 1–24 个文件的替换项。');
  let patchBytes = 0;
  for (const edit of edits) {
    if (!edit || typeof edit.path !== 'string' || !validText(edit.old_text) || !edit.old_text || !validText(edit.new_text)) {
      throw Error('每项需要相对文件路径、非空原文和替换文本，原文和替换文本各限 16000 字符。');
    }
    patchBytes += Buffer.byteLength(edit.old_text) + Buffer.byteLength(edit.new_text);
  }
  if (patchBytes > MAX_PATCH_BYTES) throw Error('批次替换文本超过 256 KiB，请分批操作。');
}

function exactReplacement(content, { old_text, new_text }, relative) {
  const from = old_text.replaceAll('\r\n', '\n');
  const normalized = content.replaceAll('\r\n', '\n');
  let start = normalized.indexOf(from);
  if (start < 0 || normalized.indexOf(from, start + 1) >= 0) {
    throw Error(`原文未匹配或出现多次：${relative}。请提供唯一的原文和上下文。`);
  }
  let end = start + from.length;
  // Map the match to the original text so that line endings outside it stay intact.
  for (let index = content.indexOf('\r\n'); index >= 0 && index < end; index = content.indexOf('\r\n', index + 2)) {
    if (index < start) start += 1;
    end += 1;
  }
  const eol = (content.slice(start, end).match(/\r?\n/) || content.match(/\r?\n/))?.[0] || '\n';
  return content.slice(0, start) + new_text.replace(/\r?\n/g, () => eol) + content.slice(end);
}

function requireClean(item, isDirty) {
  if (isDirty(item.target)) throw Error(`请先处理未保存编辑：${item.relative}`);
}

async function inspectEdits(edits, { check, isDirty, expected }) {
  const targets = new Set(), files = [];
  let bytes = 0;
  for (const [index, { item, edit }] of edits.entries()) {
    await check();
    requireClean(item, isDirty);
    const key = pathKey(item.target);
    if (targets.has(key)) throw Error(`批次包含重复路径：${item.relative}`);
    targets.add(key);
    const parent = identity(await parentOf(item));
    const before = await snapshot(item);
    if (before.links !== 1n) throw Error(`文件已有其他硬链接：${item.relative}`);
    const baseline = expected?.[index];
    if (baseline && (baseline.hash !== before.hash || baseline.identity !== before.identity || baseline.parent !== parent)) {
      throw Error(`预览后文件或目录已变化：${item.relative}。请重新预览。`);
    }
    let content;
    try { content = new TextDecoder('utf-8', { fatal: true }).decode(before.content); }
    catch { throw Error(`文件不是有效 UTF-8 文本：${item.relative}`); }
    if (content.includes('\0')) throw Error(`批量修改只支持文本文件：${item.relative}`);
    const changed = exactReplacement(content, edit, item.relative);
    const after = Buffer.from(changed, 'utf8');
    if (after.equals(before.content)) throw Error(`替换内容与原文件相同：${item.relative}`);
    if (after.length > MAX_FILE) throw Error(`修改后的文件超过 2 MiB：${item.relative}`);
    bytes += before.content.length + after.length;
    if (bytes > MAX_SNAPSHOT_BYTES) throw Error('批次修改前后合计超过 8 MiB，请分批操作。');
    files.push({ item, before, content, changed, after, afterHash: digest(after), parent });
  }
  return files;
}

function storePreview(scope, edits, files) {
  const id = crypto.randomUUID();
  previews.set(id, { scope, edits: edits.map(({ item, edit }) => ({ path: item.relative, old_text: edit.old_text, new_text: edit.new_text })),
    expected: files.map(({ before, parent }) => ({ hash: before.hash, identity: before.identity, parent })) });
  if (previews.size > MAX_PREVIEWS) previews.delete(previews.keys().next().value);
  return id;
}

function getPreview(id, scope) {
  const preview = previews.get(id);
  if (!preview || preview.scope !== scope) throw Error('当前对话没有这份有效的批量修改预览，请重新预览。');
  return preview;
}

async function commitEdits(id, preview, edits, { check, isDirty, onFileChanged }) {
  return withFileCommits(edits.map(({ item }) => item.target), async () => {
    const prepared = await inspectEdits(edits, { check, isDirty, expected: preview.expected });
    // Permissions and every baseline have been checked before creating a temporary file.
    const files = [];
    for (const { item, before, after, afterHash, parent } of prepared) {
      const temporary = path.join(path.dirname(item.target), '.scodex-' + crypto.randomUUID() + '.tmp');
      let ownsTemporary = false;
      try {
        await check();
        requireClean(item, isDirty);
        await parentOf(item, parent);
        const handle = await fs.open(temporary, 'wx');
        ownsTemporary = true;
        try { await handle.writeFile(after); } finally { await handle.close(); }
        await check();
        requireClean(item, isDirty);
        await parentOf(item, parent);
        const current = await snapshot(item);
        if (before.hash !== current.hash || before.identity !== current.identity || current.links !== 1n) {
          throw Error(`保存前文件已变化：${item.relative}`);
        }
        requireClean(item, isDirty);
        // Recheck the named file without yielding between the editor check and rename request.
        if (!snapshotMatchesPath(item, current)) throw Error(`保存前文件已变化：${item.relative}`);
        await fs.rename(temporary, item.target);
        ownsTemporary = false;
        const result = { path: item.relative, hash: afterHash, verified: false };
        files.push(result);
        previews.delete(id);
        recordCommittedFiles([{ target: item.target, before: before.content, after }]);
        onFileChanged(item.target);
        await parentOf(item, parent);
        if ((await snapshot(item)).hash !== afterHash) throw Error(`写入后文件已变化：${item.relative}`);
        result.verified = true;
      } catch (error) {
        const pending = prepared.slice(files.length).map(entry => entry.item.relative);
        let cleanupError = '';
        if (ownsTemporary) {
          try { await parentOf(item, parent); await fs.unlink(temporary); }
          catch (cleanupFailure) { if (cleanupFailure.code !== 'ENOENT') cleanupError = `。暂存文件需要核对：${temporary}`; }
        }
        return { ok: false, error: `批量修改停止于 ${item.relative}：${error.message}${cleanupError}`, count: files.length,
          files, pending, failed_path: item.relative };
      }
    }
    return { ok: true, count: files.length, files, pending: [] };
  });
}

module.exports = { MAX_EDITS, MAX_PATCH_CHARS, validateEdits, inspectEdits, storePreview, getPreview, commitEdits };
