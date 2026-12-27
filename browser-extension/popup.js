'use strict';
const element = id => document.getElementById(id);
const call = message => chrome.runtime.sendMessage(message);
async function refresh(message = { type: 'state' }) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const status = await call({ ...message, tabId: tab?.id });
    element('pair').hidden = status.connected;
    element('share').hidden = !status.connected || Boolean(status.picked);
    element('transfer').hidden = !status.originalTab || !['ai','human'].includes(status.phase);
    element('transfer').textContent = status.phase === 'human' ? '继续原任务' : '我来接管';
    element('transfer').dataset.action = status.phase === 'human' ? 'resume' : 'take';
    element('clear').hidden = !status.originalTab || status.phase !== 'ready';
    element('status').textContent = status.notice || (status.picked ? (status.phase === 'human' ? '由你操作，AI 已暂停观察' : status.phase === 'ready' ? '已共享，请在 Scodex 发送任务' : '当前共享标签') + ' · ' + status.picked : '');
  } catch { element('status').textContent = '扩展暂时没有响应。'; }
}
element('pair').addEventListener('submit', event => {
  event.preventDefault();
  const code = element('code').value.trim();
  element('code').value = '';
  refresh({ type: 'pair', code });
});
element('share').addEventListener('click', () => refresh({ type: 'share' }));
element('transfer').addEventListener('click', () => refresh({ type: element('transfer').dataset.action }));
element('clear').addEventListener('click', () => refresh({ type: 'clear' }));
refresh();
setInterval(() => refresh(), 300);
