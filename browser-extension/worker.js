'use strict';
const host = 'com.scodex.browser_handoff';
let channel, active, ready, notice = '';
const originOf = value => {
  try { const u = new URL(value); return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.origin : ''; }
  catch { return ''; }
};
const state = tabId => ({ connected: ready === true, picked: active?.origin, phase: active?.phase, originalTab: Boolean(active && tabId === active.id), notice });
function revoke(message) {
  const old = active;
  active = undefined;
  notice = message || '';
  if (old && ready) {
    try { channel.postMessage({ v: 1, type: 'revoked', token: old.token }); } catch {}
  }
}
function post(message) { channel.postMessage({ v: 1, ...message }); }
async function share(tabId) {
  if (!ready) throw Error('请先在 Scodex 生成配对码并连接。');
  if (active && !['pending', 'ready', 'closed'].includes(active.phase)) throw Error('请先在 Scodex 停止当前任务。');
  const tab = await chrome.tabs.get(tabId), origin = originOf(tab.url);
  if (!tab.active || !origin) throw Error('请从目标网页的扩展图标发起共享。');
  const [probe] = await chrome.scripting.executeScript({ target: { tabId }, func: () => location.origin });
  if (probe?.result !== origin || !probe.documentId) throw Error('目标网页已变化，请重新选择。');
  revoke('');
  active = { id: tabId, origin, token: crypto.randomUUID(), phase: 'pending', epoch: 0, revision: 0, refs: null };
  post({ type: 'share', token: active.token, origin });
}
async function execute(message) {
  const current = active;
  const { id, token, epoch, op, phase } = message;
  const result = value => post({ type: 'result', id, result: value });
  if (!current || token !== current.token || epoch !== current.epoch || phase !== current.phase ||
    (op === 'privacy' ? phase !== 'checking' : phase !== 'ai')) return result({ error: true });
  const revision = current.revision;
  const verify = () => {
    if (active !== current || current.epoch !== epoch || phase !== current.phase || current.revision !== revision) throw Error('stale');
  };
  const target = { tabId: current.id };
  try {
    const [probe] = await chrome.scripting.executeScript({ target, func: () => location.origin });
    verify();
    if (!probe?.documentId || probe.result !== current.origin) {
      revoke('标签已跨站，权限已收回。');
      return result({ error: true });
    }
    const bound = { tabId: current.id, documentIds: [probe.documentId] };
    if (current.documentId !== probe.documentId) {
      await chrome.scripting.executeScript({ target: bound, files: ['browser-runtime.js'] });
      verify();
      current.documentId = probe.documentId;
    }
    const map = { privacy: 'privacy', snapshot: 'snapshot', inspect: 'inspect', click: 'click', fill: 'fill', scroll: 'scroll' };
    if (!Object.hasOwn(map, op)) throw Error('Unsupported operation');
    const args = message.args || {};
    if (op === 'snapshot') current.snapshot = crypto.randomUUID();
    if (['inspect','click','fill'].includes(op) && args.snapshot_id !== current.snapshot) throw Error('stale');
    const snapshotId = current.snapshot;
    if (['click','fill','scroll'].includes(op)) current.snapshot = null;
    const [reply] = await chrome.scripting.executeScript({ target: bound,
      func: (operation, input, origin) => globalThis.__scodexHandoffDom(operation, input, origin),
      args: [map[op], { snapshotId, ref: args.ref || '', text: args.text || '', fingerprint: args.fingerprint || '', y: args.y || 0, x: 0 }, current.origin] });
    verify();
    if (!reply?.result || reply.result.error) throw Error('Invalid result');
    result(reply.result);
  } catch {
    result({ error: true });
  }
}
async function pair(code, tabId) {
  if (!/^[a-f0-9]{32}$/.test(code || '')) throw Error('配对码格式不正确。');
  if (channel) {
    revoke('');
    channel.disconnect();
  }
  const port = chrome.runtime.connectNative(host);
  channel = port; ready = false;
  notice = '正在连接 Scodex…';
  port.onDisconnect.addListener(() => {
    const reason = chrome.runtime.lastError?.message;
    if (channel !== port) return;
    ready = false; active = undefined; channel = undefined;
    notice = reason ? '无法连接本机桥接。请检查安装并在 Scodex 重新生成配对码。' : '与 Scodex 的连接已断开。';
  });
  port.onMessage.addListener(message => {
    if (channel !== port || message?.v !== 1) return;
    if (message.type === 'connected') {
      ready = true; notice = '';
      share(tabId).catch(error => { notice = error.message; });
    } else if (message.type === 'mode' && active && active.token === message.token) {
      if (message.phase === 'closed') { active = undefined; return; }
      if (active.epoch !== message.epoch || active.phase !== message.phase) active.snapshot = null;
      active.phase = message.phase; active.epoch = message.epoch;
    } else if (message.type === 'operation') {
      execute(message).catch(() => { if (channel === port) port.disconnect(); });
    } else if (message.type === 'notice') notice = String(message.text || '').slice(0, 300);
  });
  post({ type: 'hello', code });
}

chrome.tabs.onRemoved.addListener(tabId => { if (active?.id === tabId) revoke('原标签已关闭。'); });
chrome.tabs.onReplaced.addListener((_added, removed) => { if (active?.id === removed) revoke('原标签已替换。'); });
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (active?.id !== id) return;
  if (change.url && originOf(change.url) !== active.origin || change.status === 'complete' && originOf(tab.url) !== active.origin)
    return revoke('标签已跨站，权限已收回。');
  if (change.status === 'loading' || change.url) { active.revision++; active.snapshot = null; }
});
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.url !== chrome.runtime.getURL('popup.html') || sender.tab) return false;
  Promise.resolve().then(async () => {
    if (message.type === 'pair') await pair(message.code, message.tabId);
    else if (message.type === 'share') await share(message.tabId);
    else if (['take','resume','clear'].includes(message.type) && active && message.tabId === active.id) {
      post({ type: 'control', action: message.type, token: active.token });
      notice = '';
    } else if (message.type !== 'state') throw Error('当前没有可操作的共享标签。');
    respond(state(message.tabId));
  }).catch(error => respond({ ...state(message.tabId), notice: error.message }));
  return true;
});
