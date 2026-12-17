'use strict';

// A visible document or a finished navigation is not a usable workbench.
function watchWorkbenchStartup({ load, report, quit, timeoutMs = 20000, schedule = setTimeout, cancel = clearTimeout }) {
  let state = 'idle', generation = 0, timer, recovery;
  const clear = () => {
    if (timer !== undefined) cancel(timer);
    timer = undefined;
    if (recovery) recovery.abort();
    recovery = undefined;
  };
  function start() {
    if (state === 'disposed') return;
    clear();
    const attempt = ++generation;
    state = 'loading';
    timer = schedule(() => fail('timeout', attempt), timeoutMs);
    Promise.resolve().then(() => { if (state === 'loading' && generation === attempt) return load(); })
      .catch(() => fail('navigation', attempt));
  }
  function fail(reason, attempt = generation) {
    if (attempt !== generation || state !== 'loading' && !(state === 'ready' && reason === 'renderer')) return;
    clear();
    state = 'failed';
    const controller = new AbortController();
    recovery = controller;
    Promise.resolve().then(() => {
      if (!controller.signal.aborted) return report({ reason, signal: controller.signal });
    }).then(action => {
      if (controller.signal.aborted || state !== 'failed' || attempt !== generation) return;
      if (action === 'retry') start();
      else if (action === 'quit') quit();
    }).catch(() => {});
  }
  return {
    start, fail,
    ready() {
      if (state === 'disposed' || state === 'idle') return false;
      clear();
      state = 'ready';
      return true;
    },
    get readyForInput() { return state === 'ready'; },
    dispose() { state = 'disposed'; ++generation; clear(); },
  };
}

const startupFailureMessages = Object.freeze({
  navigation: '工作台页面未能加载。请检查程序文件是否完整，或恢复上一可用版本。',
  preload: '工作台组件未能加载。请检查程序文件是否完整，或恢复上一可用版本。',
  renderer: '工作台页面意外停止。已保存的资料保留；重新加载可能丢失未保存编辑。',
  timeout: '启动超时，工作台还不能操作。请尝试重新加载；反复失败时请恢复上一可用版本。',
});

module.exports = { watchWorkbenchStartup, startupFailureMessages };
