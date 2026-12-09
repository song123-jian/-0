const { link, open, unlink } = require('node:fs/promises');
const { createHash, randomUUID } = require('node:crypto');
const path = require('node:path');
const { MAX_FILE_BYTES } = require('./store.cjs');

async function readSelectedArtifact(file) {
  const handle = await open(file, 'r');
  try {
    const before = await handle.stat();
    if (!before.isFile() || !before.size || before.size > MAX_FILE_BYTES) throw Error('请选择非空且不超过 8 MiB 的普通文件。');
    const chunks = [];
    for await (const chunk of handle.createReadStream({ end: MAX_FILE_BYTES, autoClose: false })) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    const after = await handle.stat();
    if (bytes.length !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
      throw Error('文件读取期间发生变化，请确认保存后重试。');
    }
    return { name: path.basename(file), contentBase64: bytes.toString('base64') };
  } finally {
    await handle.close();
  }
}

async function saveNewArtifact(target, contents, { bytes, sha256 }) {
  const hash = createHash('sha256').update(contents).digest('hex');
  if (!bytes || bytes > MAX_FILE_BYTES || contents.length !== bytes || sha256 !== hash) throw Error('产物内容校验失败。');
  const stage = path.join(path.dirname(target), `.scodex-${randomUUID()}.part`);
  const handle = await open(stage, 'wx', 0o600);
  let operationError;
  let cleanupPending;
  try {
    try {
      await handle.writeFile(contents);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await link(stage, target);
  } catch (error) {
    operationError = error;
  } finally {
    try { await unlink(stage); }
    catch (error) { if (error.code !== 'ENOENT') cleanupPending = stage; }
  }
  if (operationError) {
    const reason = operationError.code === 'EEXIST' ? '目标文件已存在。' : operationError.message;
    throw Error(cleanupPending ? `${reason} 暂存文件需处理：${cleanupPending}` : reason);
  }
  return { path: target, bytes, sha256: hash, ...(cleanupPending && { cleanupPending }) };
}

module.exports = { readSelectedArtifact, saveNewArtifact };
