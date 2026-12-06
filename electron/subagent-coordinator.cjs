const path = require('node:path');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { stopReason, createModelWatchdog, modelTimeout } = require('./model-execution-policy.cjs');

const MAX_TASK_BYTES = 16_000;
const MAX_PATHS = 20;
const MAX_WAIT_MS = 30_000;

function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function cleanTask(value) {
  if (typeof value !== 'string') throw new Error('子任务必须是文本。');
  const task = value.trim();
  if (!task || task.length > MAX_TASK_BYTES) throw new Error('子任务必须为 1–16000 个字符。');
  return task;
}

function normalizePaths(workspaceRoot, values) {
  if (values === undefined) return [];
  if (!Array.isArray(values) || values.length > MAX_PATHS) throw new Error('子任务路径最多 20 项。');
  const root = path.resolve(workspaceRoot);
  const result = [];
  for (const value of values) {
    if (typeof value !== 'string' || !value.trim() || value.includes('\0') || path.isAbsolute(value)) throw new Error('子任务路径必须是工作区内的相对路径。');
    const target = path.resolve(root, value);
    if (!inside(root, target)) throw new Error('子任务路径不能超出当前工作区。');
    const key = process.platform === 'win32' ? target.toLowerCase() : target;
    if (!result.some((item) => item.key === key)) result.push({ path: value.replaceAll(path.sep, '/'), target, key });
  }
  return result;
}

function overlapping(left, right) {
  return left.some((a) => right.some((b) => inside(a.target, b.target) || inside(b.target, a.target)));
}

function createSubagentCoordinator({ workspaceRoot, run, storageFile = '', encryption, scopeKey = '', parentRequestId: restoredParentId = '', acquire, stallMs, isPaused }) {
  if (typeof run !== 'function') throw new Error('子任务执行器未配置。');
  const root = path.resolve(workspaceRoot);
  const tasks = new Map();
  const active = new Set();
  let persistenceWarning = '', storageBlocked = false;
  function persist() {
    if (!storageFile || storageBlocked) return;
    try {
      if (!encryption?.isEncryptionAvailable()) throw Error('系统加密不可用');
      const values = [...tasks.values()].slice(-50).map(task => ({ ...snapshot(task), history: task.history || [], inbox: task.inbox || [], partial: task.partial || '' }));
      const text = JSON.stringify(values);
      if (Buffer.byteLength(text) > 16 * 1024 * 1024) throw Error('检查点超过16MB');
      const data = JSON.stringify({ version: 1, workspaceRoot: root, scopeKey, encrypted: encryption.encryptString(text).toString('base64') });
      fs.mkdirSync(path.dirname(storageFile), { recursive: true });
      const temp = storageFile + '.' + crypto.randomUUID() + '.tmp';
      try { fs.writeFileSync(temp, data, { flag: 'wx', mode: 0o600 }); fs.renameSync(temp, storageFile); }
      finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
      persistenceWarning = '';
    } catch { persistenceWarning = '子任务检查点尚未保存，当前结果仅在本次会话可用。'; }
  }

  const snapshot = (task) => ({ id: task.id, parentRequestId: task.parentRequestId, title: task.title, task: task.task,
    mode: task.mode, ...(task.role ? { role: task.role, binding: task.binding } : {}), paths: task.paths.map((item) => item.path), status: task.status, result: task.result || task.partial || '', error: task.error,
    createdAt: task.createdAt, updatedAt: task.updatedAt, pendingMessages: task.inbox?.length || 0, ...(persistenceWarning ? { persistenceWarning } : {}) });
  const release = (task) => { active.delete(task.id); };
  const finish = (task, status, patch = {}) => { task.status = status; Object.assign(task, patch); task.updatedAt = new Date().toISOString(); release(task); persist(); task.resolve?.(snapshot(task)); };
  const launch = (task, signal) => {
    task.promise = (async () => {
      let releaseSlot, watch;
      try {
        if (acquire) releaseSlot = await acquire(signal);
        if (signal.aborted) throw stopReason(signal);
        task.status = 'running'; task.updatedAt = new Date().toISOString(); persist();
        watch = createModelWatchdog(signal);
        const onProgress = () => watch.arm('stall', stallMs, modelTimeout('MODEL_SUBAGENT_STALL', '子代理长时间没有有效进展；已保留部分内容，可续接。'), isPaused);
        onProgress();
        const result = await run({ id: task.id, title: task.title, task: task.task, mode: task.mode, role: task.role, binding: task.binding, paths: task.paths.map((item) => item.path), pathTargets: task.paths.map((item) => item.target), parentRequestId: task.parentRequestId, signal: watch.signal, history: task.history || [], partial: task.partial || '', onProgress,
          recordPartial: text => { task.partial = String(text || '').slice(-64_000); },
          recordContext: messages => { task.history = JSON.parse(JSON.stringify(messages)); persist(); },
          takeSteering: () => { const items = task.inbox || []; task.inbox = []; persist(); return items; } });
        if (watch.signal.aborted) throw stopReason(watch.signal);
        finish(task, 'complete', { result: String(result?.text || result || '').slice(0, 256_000), error: '', partial: '' });
      } catch (error) {
        const reason = watch?.signal.aborted ? stopReason(watch.signal) : error;
        finish(task, signal.aborted ? 'cancelled' : 'error', { error: String(reason?.message || reason).slice(0, 1000) });
      } finally { watch?.close(); releaseSlot?.(); }
    })();
    task.promise.catch(() => {});
  };

  if (storageFile && fs.existsSync(storageFile)) {
    try {
      if (fs.statSync(storageFile).size > 24 * 1024 * 1024) throw Error('checkpoint too large');
      const data = JSON.parse(fs.readFileSync(storageFile, 'utf8'));
      if (data.version !== 1 || data.scopeKey !== scopeKey || data.workspaceRoot !== root || !encryption?.isEncryptionAvailable()) throw Error('checkpoint scope');
      const values = JSON.parse(encryption.decryptString(Buffer.from(data.encrypted, 'base64')));
      if (!Array.isArray(values) || values.length > 50) throw Error('checkpoint format');
      for (const value of values) {
        if (!/^sub_[a-z0-9-]+$/i.test(value.id) || !['analysis', 'edit'].includes(value.mode)) throw Error('checkpoint task');
        const task = { ...value, task: cleanTask(value.task), paths: normalizePaths(root, value.paths), parentRequestId: restoredParentId || value.parentRequestId,
          status: ['running', 'queued'].includes(value.status) ? 'interrupted' : value.status, controller: null };
        task.done = Promise.resolve(); tasks.set(task.id, task);
      }
    } catch { tasks.clear(); storageBlocked = true; persistenceWarning = '已有子任务检查点无法读取或不属于当前聊天，原文件保留。'; }
  }
  const owned = (id, parentRequestId) => {
    const task = tasks.get(String(id || ''));
    if (!task || task.parentRequestId !== String(parentRequestId || '')) throw Error('子任务不存在或不属于当前主任务。');
    return task;
  };
  return {
    list(parentRequestId = '') { return [...tasks.values()].filter(task => task.parentRequestId === String(parentRequestId)).map(snapshot); },
    async message(id, text, parentRequestId = '') {
      const task = owned(id, parentRequestId);
      if (!active.has(id)) throw Error('子任务已停止，请使用续接工具。');
      if ((task.inbox?.length || 0) >= 20) throw Error('待处理子任务消息过多，请等待。');
      (task.inbox ||= []).push({ id: crypto.randomUUID(), text: cleanTask(text) }); persist(); return snapshot(task);
    },
    async followup(id, text, parentRequestId = '', signal) {
      const task = owned(id, parentRequestId);
      if (active.has(id)) throw Error('子任务正在运行，请使用消息工具。');
      if ([...active].some(key => { const other = tasks.get(key); return (task.mode === 'edit' || other.mode === 'edit') && overlapping(task.paths, other.paths); })) throw Error('路径正在由另一个子任务处理，请等待完成。');
      task.task = cleanTask(text); task.controller = new AbortController(); task.status = acquire ? 'queued' : 'running'; task.error = ''; task.result = ''; task.updatedAt = new Date().toISOString();
      task.done = new Promise(resolve => { task.resolve = resolve; });
      const abort = () => task.controller.abort();
      if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
      active.add(id); persist(); launch(task, task.controller.signal);
      task.promise.finally(() => signal?.removeEventListener('abort', abort)).catch(() => {});
      return snapshot(task);
    },
    async start(input = {}) {
      const task = cleanTask(input.task);
      const mode = input.mode === 'edit' ? 'edit' : input.mode === 'analysis' ? 'analysis' : '';
      if (!mode) throw new Error('子任务模式必须是 analysis 或 edit。');
      let paths = normalizePaths(root, input.paths);
      if (mode === 'analysis' && !paths.length) paths = normalizePaths(root, ['.']);
      if (mode === 'edit' && !paths.length) throw new Error('写入型子任务至少指定一个路径。');
      const duplicate = [...active].map(id => tasks.get(id)).find(other => other.parentRequestId === String(input.parentRequestId || '').slice(0, 160) && other.mode === mode && other.role === input.role && other.task === task && JSON.stringify(other.paths.map(item => item.key).sort()) === JSON.stringify(paths.map(item => item.key).sort()));
      if (duplicate) return { ...snapshot(duplicate), reused: true };
      if ([...active].some((id) => {
        const other = tasks.get(id);
        return (mode === 'edit' || other.mode === 'edit') && overlapping(other.paths, paths);
      })) throw new Error('路径正在由另一个子任务处理，请拆分任务或等待完成。');
      const id = 'sub_' + crypto.randomUUID();
      const controller = new AbortController();
      const taskState = { id, parentRequestId: String(input.parentRequestId || '').slice(0, 160), title: String(input.title || task).replace(/[\r\n]+/g, ' ').slice(0, 100), task, mode, role: input.role, binding: input.binding, paths,
        status: acquire ? 'queued' : 'running', result: '', error: '', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), controller };
      taskState.done = new Promise((resolve) => { taskState.resolve = resolve; });
      tasks.set(id, taskState); active.add(id); persist();
      const parentSignal = input.signal;
      const abortParent = () => controller.abort();
      if (parentSignal) {
        if (parentSignal.aborted) controller.abort();
        else parentSignal.addEventListener('abort', abortParent, { once: true });
      }
      launch(taskState, controller.signal);
      taskState.promise.finally(() => parentSignal?.removeEventListener('abort', abortParent)).catch(() => {});
      return snapshot(taskState);
    },
    async read(id, parentRequestId) {
      const task = tasks.get(String(id || ''));
      if (!task || task.parentRequestId !== String(parentRequestId || '')) throw new Error('子任务不存在或不属于当前主任务。');
      return snapshot(task);
    },
    async wait(id, waitMs = MAX_WAIT_MS, parentRequestId = '') {
      const task = tasks.get(String(id || ''));
      if (!task || task.parentRequestId !== String(parentRequestId || '')) throw new Error('子任务不存在或不属于当前主任务。');
      if (!['running', 'queued'].includes(task.status)) return snapshot(task);
      const timeout = Math.min(MAX_WAIT_MS, Math.max(0, Number(waitMs) || 0));
      if (!timeout) return snapshot(task);
      let timer;
      await Promise.race([task.done, new Promise((resolve) => { timer = setTimeout(resolve, timeout); })]);
      clearTimeout(timer);
      return { ...snapshot(task), timedOut: ['running', 'queued'].includes(task.status), settled: !['running', 'queued'].includes(task.status) };
    },
    async cancel(id, parentRequestId = '') {
      const task = tasks.get(String(id || ''));
      if (!task || task.parentRequestId !== String(parentRequestId || '')) throw new Error('子任务不存在或不属于当前主任务。');
      if (['running', 'queued'].includes(task.status)) task.controller.abort();
      await task.done;
      return snapshot(task);
    },
    async cancelParent(parentRequestId) {
      const ids = [...tasks.values()].filter((task) => task.parentRequestId === String(parentRequestId || '') && ['running', 'queued'].includes(task.status)).map((task) => task.id);
      await Promise.all(ids.map((id) => this.cancel(id, parentRequestId)));
    },
    assertWritable(target, ownerId = '') {
      const absolute = path.resolve(target);
      const owner = String(ownerId || '');
      for (const id of active) {
        if (id === owner) continue;
        const task = tasks.get(id);
        if (task.mode !== 'edit') continue;
        if (task.paths.some((item) => inside(item.target, absolute) || inside(absolute, item.target))) throw new Error('此路径正由子任务修改，请等待该任务完成后再写入。');
      }
      return true;
    },
    assertNoActiveTasks({ writesOnly = false, ownerId = '' } = {}) {
      const owner = String(ownerId || '');
      if ([...active].some(id => id !== owner && (!writesOnly || tasks.get(id).mode === 'edit'))) throw new Error('子任务仍在运行，请等待或停止后再执行可能修改任意路径的命令。');
      return true;
    },
    async stopAll() { await Promise.all([...active].map((id) => this.cancel(tasks.get(id).id, tasks.get(id).parentRequestId))); },
    snapshot() { return [...tasks.values()].map(snapshot); },
  };
}

module.exports = { MAX_TASK_BYTES, MAX_PATHS, MAX_WAIT_MS, createSubagentCoordinator };
