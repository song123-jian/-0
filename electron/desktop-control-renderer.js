const stop = document.getElementById('stop');
const transfer = document.getElementById('handoff');
let selected;
stop.addEventListener('click', () => window.desktopControl.stop());
transfer.addEventListener('click', () => {
  if (selected && ['ai','human'].includes(selected.phase)) window.desktopControl.handoff({ key: selected.key, type: selected.phase === 'ai' ? 'take' : 'resume' });
});
window.desktopControl.onHandoffError(text => { document.getElementById('hint').textContent = text; });
window.desktopControl.onState(({ stopping, count, config = {}, handoff }) => {
  selected = handoff;
  transfer.hidden = !handoff;
  transfer.disabled = stopping || !['ai','human'].includes(handoff?.phase);
  transfer.textContent = handoff?.phase === 'human' ? '归还原窗口' : '我来接管';
  const strings = config.strings || {};
  document.documentElement.lang = config.locale || 'zh-CN';
  document.documentElement.dir = config.direction === 'rtl' ? 'rtl' : 'ltr';
  document.documentElement.dataset.theme = config.theme === 'light' ? 'light' : 'dark';
  for (const [key, property] of [['accentColor', '--accent'], ['backgroundColor', '--paper'], ['foregroundColor', '--ink']]) {
    if (/^#[a-f\d]{6}$/i.test(config[key] || '')) document.documentElement.style.setProperty(property, config[key]);
    else document.documentElement.style.removeProperty(property);
  }
  for (const [key, property] of [['uiFontFamily', '--ui-font-family'], ['uiFontWeight', '--ui-font-weight'], ['uiFontStyle', '--ui-font-style']]) {
    if (config[key] != null) document.documentElement.style.setProperty(property, String(config[key]));
    else document.documentElement.style.removeProperty(property);
  }
  document.getElementById('title').textContent = stopping ? (strings.stopping || '正在停止电脑操控…')
    : handoff?.phase === 'human' ? '由你操作，AI 已暂停观察'
      : handoff && handoff.phase !== 'ai' ? '正在切换窗口操作权…'
        : (strings.usingComputer || 'Scodex 正在使用你的电脑');
  const cancelText = strings.escToCancel || '按 Esc 可停止';
  const activeHint = strings.activeHint || `${cancelText}${count > 1 ? ` · ${count} 个任务` : ''}`;
  document.getElementById('hint').textContent = stopping ? (strings.stoppingHint || '已阻止后续操作，正在结束任务') : activeHint;
  const stopText = strings.stop || '停止';
  const stopLabel = strings.stopLabel || stopText;
  stop.textContent = stopText;
  stop.setAttribute('aria-label', stopLabel);
  stop.disabled = stopping;
});
