const { domScript, WORLD_ID } = require('./browser-dom.cjs');

const keyFor = id => 'browser:' + id;
const originOf = value => {
  try { const url = new URL(value); return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.origin : ''; }
  catch { return ''; }
};
const protectedAddress = value => {
  const url = new URL(value);
  return url.origin + url.pathname;
};
const privatePage = () => Object.assign(new Error('此页面需要你接手完成登录或敏感输入。完成后在原标签继续。'), { code: 'INTERACTION_PRIVATE_PAGE' });
const SAFE_KEYS = new Set(['Escape', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);

function createBrowserHandoff({ control, lookup, getActive, currentWorkspace, urlAllowed, onUpdate = () => {}, resetTab }) {
  const grant = new WeakMap();
  const origin = tab => originOf(tab?.view?.webContents.getURL());
  const identity = tab => tab && `${tab.view?.webContents.id}:${origin(tab)}`;
  const entry = (tab, owner) => ({ key: keyFor(tab.id), surface: 'browser', owner, identity: identity(tab),
    label: origin(tab), invalidate: () => resetTab(tab) });
  const owner = (conversationId) => {
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(conversationId || '') || !currentWorkspace()) throw new Error('请先打开要续办的聊天。');
    return currentWorkspace() + '\0' + conversationId;
  };
  const requireLive = (tab) => {
    if (!tab?.view || tab.view.webContents.isDestroyed() || tab.loading || tab.error || !origin(tab)) throw new Error('请等原标签加载完成。');
    return tab;
  };
  function current(tab) { return tab && control.get(keyFor(tab.id)); }
  function ownedBy(tab, tabOwner) {
    const row = current(tab);
    return row?.shared && row.phase === 'ai' && row.owner === tabOwner && grant.get(tab) === origin(tab);
  }
  function restrictNavigation(tab, value) {
    const row = current(tab);
    if (row?.shared && row.phase === 'checking') return true;
    return row?.shared && row.phase === 'ai' && originOf(value) !== grant.get(tab);
  }
  function offer(tab, conversationId) {
    requireLive(tab);
    if (getActive() !== tab || tab.supabaseSyncSetup || tab.owner) throw new Error('请选择当前手工网页标签。');
    return control.offer(entry(tab, owner(conversationId)));
  }
  function claim(id, task) {
    const tab = requireLive(lookup(id));
    if (!urlAllowed(tab.view.webContents.getURL(), task.owner)) throw new Error('当前网络或网站规则禁止访问此标签。');
    const result = control.claim(keyFor(id), task, identity(tab));
    grant.set(tab, origin(tab));
    return result;
  }
  function track(id, task) {
    const tab = lookup(id);
    if (!tab || tab.owner !== task.owner || !tab.view || tab.view.webContents.isDestroyed()) throw new Error('此标签未交给当前任务。');
    const row = current(tab);
    if (row?.phase === 'ready') throw new Error('请先在聊天中使用已选择的标签。');
    const status = control.track(entry(tab, task.owner), task);
    if (!grant.has(tab)) grant.set(tab, origin(tab));
    return status;
  }
  async function privacy(tab, expected) {
    requireLive(tab);
    const contents = tab.view.webContents;
    const generation = tab.generation;
    const url = contents.getURL();
    if (originOf(url) !== expected) throw new Error('当前标签已离开授权站点，请返回原站点或重新分享。');
    const result = await contents.executeJavaScriptInIsolatedWorld(WORLD_ID, [{ code: domScript('privacy', {}) }]);
    if (tab.generation !== generation || contents.isDestroyed() || contents.getURL() !== url || result?.restricted !== false) throw privatePage();
    return url;
  }
  async function take(tab, reason = 'manual') {
    const task = control.task(keyFor(tab?.id));
    if (!tab || !task) throw new Error('此标签没有正在执行的任务。');
    if (tab.unrestrictedAutomation) throw new Error('此页已使用完整调试或网站工具。请将敏感操作放在新的受控标签中。');
    const row = current(tab);
    if (row?.phase === 'ai' && !row.shared) grant.set(tab, origin(tab));
    return control.take(keyFor(tab.id), task, reason);
  }
  async function resume(tab, conversationId) {
    const task = control.task(keyFor(tab?.id));
    if (!tab || getActive() !== tab || task?.owner !== owner(conversationId)) throw new Error('请回到原聊天和网页标签。');
    return control.resume(keyFor(tab.id), task, async original => {
      requireLive(tab);
      if (!original.startsWith(tab.view.webContents.id + ':') || !urlAllowed(tab.view.webContents.getURL(), task.owner)) throw new Error('原网页目标或权限已变化。');
      await privacy(tab, grant.get(tab));
      if (getActive() !== tab) throw new Error('当前标签已变化，请重新选择。');
    });
  }
  function adapter(task, selected) {
    async function execute(name, args, signal, work) {
      const id = args.tab_id;
      if (selected && ((id && id !== selected) || (!id && name !== 'browser_tabs'))) throw new Error('本任务仅能操作你选中的网页标签。');
      if (!id) {
        const result = await work(signal);
        if (result?.tab?.id && ['browser_open','browser_search'].includes(name)) track(result.tab.id, task);
        if (selected && name === 'browser_tabs') result.tabs = result.tabs.filter(tab => tab.id === selected);
        return result;
      }
      const tab = lookup(id);
      const key = keyFor(id);
      let row = current(tab);
      if (!row) row = track(id, task);
      if (row.owner !== task.owner || row.requestId !== task.requestId) throw new Error('此标签未交给当前任务。');
      if (name === 'browser_request_takeover') {
        await take(tab, args.reason);
        await control.wait(key, task, signal);
        return { ok: true, tab_id: id, needs_snapshot: true, activity: { title: '用户已归还网页', output: '请读取原标签当前状态。' } };
      }
      if (row.phase !== 'ai') {
        await control.wait(key, task, signal);
        if (name !== 'browser_snapshot') throw new Error('旧操作已失效，请重新观察网页。');
      }
      try {
        const result = await control.run(key, task, signal, async lease => {
          if (current(tab).shared) await privacy(tab, grant.get(tab));
          lease.assert();
          return work(lease.signal);
        });
        if (name === 'browser_close') control.release(key, task);
        return result;
      } catch (error) {
        if (error.code === 'INTERACTION_PRIVATE_PAGE') {
          await take(tab, 'sign-in');
          await control.wait(key, task, signal);
          return { ok: false, tab_id: id, needs_snapshot: true, error: '登录或敏感操作已由用户处理。请重新观察原标签。' };
        }
        if (control.task(key) === task && ['pausing','human','checking'].includes(current(tab)?.phase)) {
          await control.wait(key, task, signal);
          throw new Error('用户已接手并归还。此前操作未重发，若已提交请先核对结果，再重新观察。');
        }
        throw error;
      }
    }
    return { execute,
      shared: id => Boolean(current(lookup(id))?.shared),
      protectedUrl: (id, value) => current(lookup(id))?.shared ? protectedAddress(value) : value,
      pick: value => value.filter(tab => {
        if (selected && tab.id !== selected) return false;
        const status = current(lookup(tab.id));
        return !status || status.phase === 'ai' && control.task(keyFor(tab.id)) === task;
      }),
    };
  }
  function command(type, tab, conversationId) {
    if (type === 'handoff-offer') return offer(tab, conversationId);
    if (type === 'handoff-clear') {
      if (current(tab)?.phase === 'ready' && current(tab).owner === owner(conversationId)) control.release(keyFor(tab.id));
      return;
    }
    if (type === 'handoff-take') {
      if (getActive() !== tab || current(tab)?.owner !== owner(conversationId)) throw new Error('请先切回原任务聊天。');
      return take(tab);
    }
    if (type === 'handoff-resume') return resume(tab, conversationId);
    throw new Error('未知交接操作。');
  }
  return { adapter, claim, command, current, ownedBy, restrictNavigation,
    close(tab) { control.release(keyFor(tab.id)); },
    invalidate(tab) { if (current(tab)?.phase === 'ready') control.release(keyFor(tab.id)); },
    movementAllowed(tab) { return !['ai','pausing','checking'].includes(current(tab)?.phase); },
  };
}

module.exports = { createBrowserHandoff, SAFE_KEYS };
