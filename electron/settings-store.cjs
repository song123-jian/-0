const { readFile } = require('node:fs/promises');
const { atomicWrite } = require('./atomic-file.cjs');

const accessErrors = new Set(['EACCES', 'EPERM', 'EROFS']);
const busyErrors = new Set(['EBUSY', 'EAGAIN', 'ETXTBSY']);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function storageError(code, message, cause) {
  return Object.assign(new Error(message, { cause }), { code });
}

function ioError(error, writing) {
  if (busyErrors.has(error.code)) {
    return storageError('SETTINGS_BUSY', '设置文件正在被占用，未更改设置。请关闭占用它的程序后重试。', error);
  }
  if (accessErrors.has(error.code)) {
    return storageError('SETTINGS_ACCESS', writing
      ? '无法写入设置，原设置保持不变。请检查本机资料目录是否可写或被占用。'
      : '无法读取现有设置，已暂停保存。请检查本机资料目录的读取权限。', error);
  }
  if (error.code === 'ENOSPC') return storageError('SETTINGS_DISK_FULL', '存储空间不足，未保存设置。请释放空间后重试。', error);
  return storageError(writing ? 'SETTINGS_WRITE' : 'SETTINGS_READ', writing
    ? '设置写入失败，原设置保持不变。请检查本机资料目录后重试。'
    : '无法读取现有设置，已暂停保存。请确认本机资料目录可用。', error);
}

async function readSettings(target, read = readFile) {
  let bytes;
  try { bytes = await read(target); }
  catch (error) {
    if (error.code === 'ENOENT') return {};
    throw ioError(error, false);
  }
  try {
    const settings = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!isRecord(settings) || (settings.preferences != null && !isRecord(settings.preferences))) throw Error('Invalid settings structure');
    return settings;
  } catch (error) {
    throw storageError('SETTINGS_INVALID', '现有设置文件无法解析，已保留原文件并暂停保存。请从有效备份恢复后重试。', error);
  }
}

function createSettingsStore(target, { read = readFile, write = atomicWrite } = {}) {
  let queue = Promise.resolve();
  return {
    read: () => readSettings(target, read),
    write(update) {
      const operation = queue.then(async () => {
        const current = await readSettings(target, read);
        const patch = typeof update === 'function' ? update(current) : update;
        const next = { ...current, ...patch };
        if (isRecord(patch?.preferences)) next.preferences = { ...current.preferences, ...patch.preferences };
        try { await write(target, JSON.stringify(next, null, 2)); }
        catch (error) { throw ioError(error, true); }
        return next;
      });
      queue = operation.catch(() => {});
      return operation;
    },
    flush: () => queue,
  };
}

module.exports = { createSettingsStore };
