const path = require('node:path');

const keyFor = handle => 'desktop:' + handle;
const identityOf = w => [w.handle, w.process_id, w.process_started, path.win32.normalize(w.executable).toLowerCase()].join(':');
const valid = w => Number.isSafeInteger(w?.handle) && w.handle > 0 && Number.isInteger(w.process_id) &&
  w.process_id > 0 && /^\d{10,20}$/.test(w.process_started || '') && path.win32.isAbsolute(w.executable || '');

function createDesktopHandoff({ control, native, allowed }) {
  const offered = new Map();
  const outside = new Map();
  const leased = handle => Boolean(control.get(keyFor(handle)));
  const unavailable = () => Object.assign(Error('原应用窗口已关闭或变化，请重新选择。'), { code: 'DESKTOP_HANDOFF_GONE' });
  async function outsideHandoff(target, work) {
    const handle = target.handle;
    if (leased(handle)) throw Error('此窗口已经共享，请在原任务中归还或取消。');
    outside.set(handle, (outside.get(handle) || 0) + 1);
    try { return await work(); }
    finally {
      const count = outside.get(handle);
      if (count === 1) outside.delete(handle);
      else outside.set(handle, count - 1);
    }
  }
  async function list(signal) {
    const result = await native({ action: 'list' }, signal);
    const windows = [];
    for (const window of result.windows || []) {
      if (!valid(window) || leased(window.handle) || outside.has(window.handle) || !await allowed(window)) continue;
      windows.push({ handle: window.handle, name: window.name || path.win32.basename(window.executable), minimized: window.minimized });
    }
    return windows;
  }
  async function resolve(handle, signal) {
    const { window } = await native({ action: 'resolve', window_handle: handle }, signal).catch(error => {
      if (/window is unavailable|window has no process/i.test(error.message)) throw unavailable();
      throw error;
    });
    if (!valid(window) || window.handle !== handle) throw unavailable();
    if (!await allowed(window)) throw Error('目标应用未获授权。');
    return window;
  }
  async function offer(owner, handle) {
    if (!Number.isSafeInteger(handle) || handle <= 0) throw Error('请在列表里选择原窗口。');
    const window = await resolve(handle);
    if (outside.has(handle)) throw Error('原窗口仍有操作在执行，请等操作结束再交接。');
    const key = keyFor(handle), identity = identityOf(window);
    control.offer({ key, surface: 'desktop', owner, identity, label: window.name || path.win32.basename(window.executable),
      invalidate: () => offered.get(key)?.reset?.() });
    offered.set(key, { window, identity });
    for (const item of offered.keys()) if (!control.entries().some(entry => entry.key === item)) offered.delete(item);
  }
  async function claim(key, task) {
    const entry = offered.get(key);
    if (!entry) throw Error('所选窗口已失效，请重新选择。');
    const window = await resolve(entry.window.handle, task.signal);
    return control.claim(key, task, identityOf(window));
  }
  async function check(entry, signal) {
    const window = await resolve(entry.window.handle, signal);
    if (identityOf(window) !== entry.identity) throw unavailable();
    const result = await native({ action: 'privacy', window_handle: window.handle, process_id: window.process_id,
      handoff_identity: window.process_started, allow_any_application: false, authorized_executable_paths: [window.executable] }, signal);
    if (result.restricted !== false) throw Error('目标仍有受保护输入，请先完成操作并关闭敏感界面。');
  }
  async function command(type, key, owner) {
    const row = control.get(key), entry = offered.get(key), task = control.task(key);
    if (!row || !entry || row.surface !== 'desktop' || row.owner !== owner) throw Error('请在原聊天操作这个窗口。');
    if (type === 'clear' && row.phase === 'ready') { control.release(key); offered.delete(key); return; }
    if (!task) throw Error('窗口还未交给运行中的任务。');
    if (type === 'take') return control.take(key, task);
    if (type === 'resume') {
      try { return await control.resume(key, task, () => check(entry, task.signal)); }
      catch (error) {
        if (error.code === 'DESKTOP_HANDOFF_GONE' || /window is unavailable|原应用窗口已变化/i.test(error.message)) control.release(key, task);
        throw error;
      }
    }
    throw Error('未知电脑接力操作。');
  }
  function adapter(key, task) {
    const entry = offered.get(key);
    if (!entry || control.task(key) !== task) throw Error('原窗口未交给本任务。');
    const target = entry.window;
    return {
      target,
      setReset(reset) { entry.reset = reset; },
      async execute(name, args, context, work) {
        if (name === 'desktop_request_takeover') {
          if (args.window_handle !== target.handle || Object.keys(args).length !== 2 || !['manual','private-input'].includes(args.reason)) throw Error('请传入所选窗口及有效的接管原因。');
          await control.take(key, task, args.reason === 'private-input' ? 'private-input' : 'manual');
          await control.wait(key, task, context.signal);
          return { ok: true, needs_snapshot: true, window_handle: target.handle };
        }
        if (args.window_handle != null && args.window_handle !== target.handle || args.process_id != null && args.process_id !== target.process_id)
          throw Error('本任务只能操作所选窗口。');
        try {
          return await control.run(key, task, context.signal, async ({ signal }) => {
            if (!await allowed(target)) throw Error('电脑操控授权已撤回。');
            if (name === 'desktop_list_windows') return { ok: true, windows: [{ handle: target.handle, app: path.win32.basename(target.executable) }] };
            return work({ ...context, signal });
          });
        } catch (error) {
          if (error.code === 'DESKTOP_PRIVATE_INPUT' && control.get(key)?.phase === 'ai') await control.take(key, task, 'private-input');
          if (['pausing','human','checking'].includes(control.get(key)?.phase)) {
            await control.wait(key, task, context.signal);
            throw Error('已归还原窗口。此前操作不会重发，请重新观察并核对结果。');
          }
          if (/window is unavailable|目标窗口(.{0,5})关闭|窗口已变化/i.test(error.message)) control.release(key, task);
          throw error;
        }
      },
    };
  }
  return { list, offer, claim, command, adapter, leased, outsideHandoff,
    hasSelection: predicate => control.entries().some(row => row.surface === 'desktop' && offered.has(row.key) && predicate(offered.get(row.key).window)) };
}
module.exports = { createDesktopHandoff };
