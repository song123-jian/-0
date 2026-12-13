const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

module.exports = async ({ cdp, socket, clickByText, replaceFocusedText, waitFor, profileRoot, fixtureRoot, codeFile, captureEvidence }) => {
  const toolPanel = '.composer-popover:not(.permission-popover)';
  const click = async (label) => {
    assert.equal(await cdp.evaluate(`(() => { const button = document.querySelector(${JSON.stringify('[aria-label="' + label + '"]')}); if (!button || button.disabled) return false; button.click(); return true; })()`), true, `Available control: ${label}`);
  };
  const open = async () => {
    await click('添加工具和上下文');
    await waitFor(() => cdp.evaluate(`Boolean(document.querySelector(${JSON.stringify(toolPanel)}))`), 'tool menu open');
  };
  const press = async (key, code = key, windowsVirtualKeyCode) => {
    await cdp.command('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode });
    await cdp.command('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
  };
  const mouseClick = async (selector) => {
    const point = await cdp.evaluate(`(() => { const element=document.querySelector(${JSON.stringify(selector)}); const rect=element.getBoundingClientRect(); const x=rect.x+rect.width/2,y=rect.y+rect.height/2; return {x,y,hit:element.contains(document.elementFromPoint(x,y))}; })()`);
    assert.equal(point.hit, true, 'Mouse target must not be covered by another control: ' + selector);
    delete point.hit;
    await cdp.command('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
    await cdp.command('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
  };
  const closed = () => waitFor(() => cdp.evaluate('!document.querySelector(".composer-popover")'), 'menu closed');
  const removeContext = async (value) => {
    await cdp.evaluate(`(() => { const disclosure=document.querySelector('.composer-attachment-disclosure'); if(!disclosure) return false; disclosure.open=true; const card=[...disclosure.querySelectorAll('.chat-file-card')].find(item=>item.querySelector('strong')?.textContent.includes(${JSON.stringify(value)})); const button=card?.querySelector('button[aria-label^="移除附件"]'); if(!button) return false; button.click(); return true; })()`);
    await waitFor(() => cdp.evaluate(`![...document.querySelectorAll('.composer-attachment-disclosure .chat-file-card strong')].some(item => item.textContent.includes(${JSON.stringify(value)}))`), 'context removed ' + value);
  };
  const expectContext = (value) => waitFor(() => cdp.evaluate(`Boolean([...document.querySelectorAll('.composer-attachment-disclosure .chat-file-card strong')].find(item => item.textContent.includes(${JSON.stringify(value)})))`), 'selected context ' + value);
  const captureDraft = async () => {
    await open(); await clickByText(cdp, '.composer-menu-item', '附加 Scodex 工作台'); await closed();
    const captured = await waitFor(() => cdp.evaluate(`(() => {
      const image = document.querySelector('.composer-image-preview-list img[alt="Scodex 工作台截图.jpg"]');
      return image?.naturalWidth > 500 && image.src.startsWith('data:image/jpeg;base64,') && { width: image.naturalWidth, height: image.naturalHeight };
    })()`), 'real workbench image');
    assert.ok(captured.width <= 1600 && captured.height > 100);
    assert.equal(await cdp.evaluate('Boolean(document.querySelector(".message-list .user-message"))'), false, 'Snapshot waits in the composer rather than sending');
  };

  await cdp.evaluate("window.__composerErrors=[]; addEventListener('error',event=>window.__composerErrors.push(event.message)); addEventListener('unhandledrejection',event=>window.__composerErrors.push(String(event.reason)));");
  await fs.mkdir(path.join(fixtureRoot, 'nested'));
  await fs.writeFile(path.join(fixtureRoot, 'nested', 'nested-note.txt'), '真实 EXE 的嵌套附件测试 🚀');
  await click('新聊天');
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('textarea[aria-label=\"输入工作内容\"]'))"), 'new conversation composer');
  assert.equal(await cdp.evaluate("document.querySelectorAll('.composer-tools > button[aria-label=\"附加工作区文件\"], .composer-tools > button[aria-label=\"从已安装技能中选择\"]').length"), 0);
  assert.equal(await cdp.evaluate("document.querySelectorAll('button[aria-label=\"设置\"]').length"), 1);

  await open();
  for (const label of ['添加', '文件和文件夹', '附加 Scodex 工作台', '目标', '计划模式', '绘图', '插件', '插件中心', '全部技能', '更多工具', '图片', '浏览工作区文件夹', '浏览器', '终端', '运行与预览', '文件和聊天']) assert.ok(await cdp.evaluate(`document.querySelector(${JSON.stringify(toolPanel)}).textContent.includes(${JSON.stringify(label)})`), label);
  assert.deepEqual(await cdp.evaluate("[...document.querySelectorAll('.composer-menu-group > .composer-menu-caption[role=heading]')].map((item) => item.textContent.trim())"), ['本轮技能', '更多工具'], 'Composer separates selected skills from plugin configuration and tool shortcuts');
  assert.deepEqual(await cdp.evaluate("[...document.querySelectorAll('.composer-primary-actions .composer-item-copy > span')].map((item) => item.textContent.trim())"), ['文件和文件夹', '项目文件夹', '计算器', '附加 Scodex 工作台', '目标', '计划模式', '绘图'], 'Primary actions follow the current Scodex menu order');
  assert.equal(await cdp.evaluate("document.querySelector('.composer-popover-heading strong')?.textContent"), '添加', 'The menu title matches the Codex add menu');
  assert.equal(await cdp.evaluate("document.querySelector('.composer-menu-scroll').scrollHeight > document.querySelector('.composer-menu-scroll').clientHeight"), true, 'The menu scrolls without moving the search footer');
  await cdp.evaluate("document.querySelector('.composer-menu-item').focus()");
  await press('ArrowDown');
  assert.ok(await cdp.evaluate("document.activeElement.textContent.includes('项目文件夹')"));
  await press('Escape', 'Escape', 27);
  await closed();
  assert.equal(await cdp.evaluate('document.activeElement.getAttribute("aria-label")'), '添加工具和上下文');
  await open(); await mouseClick('.rail-spacer'); await closed();
  await open(); await click('添加工具和上下文'); await closed();
  await open(); await cdp.evaluate("document.querySelector('input[aria-label=\"搜索文件或聊天\"]').focus()");
  for (let index = 0; index < 40 && await cdp.evaluate(`Boolean(document.querySelector(${JSON.stringify(toolPanel)}))`); index += 1) await press('Tab', 'Tab', 9);
  await closed();
  console.log('Tool menu verified: contents, scrolling, Escape/focus return, arrow navigation, outside click and Tab dismissal.');

  await waitFor(() => cdp.evaluate("document.querySelector('.history-save-state')?.textContent === '已保存到本机'"), 'conversation saved before opening tools');
  const chatBeforeTools = await cdp.evaluate('window.scodex.getAppState().then(({ library }) => library.activeId)');
  assert.ok(chatBeforeTools, 'Tool shortcuts start from an active conversation');
  if (await cdp.evaluate("Boolean(document.querySelector('.browser-pane:not([hidden])'))")) await click('隐藏第三工作台');
  await waitFor(() => cdp.evaluate("!document.querySelector('.browser-pane:not([hidden])')"), 'tool panel hidden before testing the browser shortcut');
  const openTool = async (label) => {
    await open();
    await waitFor(() => cdp.evaluate(`(() => {
      const group = [...document.querySelectorAll('.composer-menu-group')].find(item => item.firstElementChild?.textContent.trim() === '更多工具');
      const button = [...(group?.querySelectorAll('.composer-menu-item') || [])].find(item => item.querySelector('.composer-item-copy > span')?.textContent === ${JSON.stringify(label)});
      if (!button || button.disabled) return false;
      button.click(); return true;
    })()`), `open extra tool ${label}`);
    await closed();
  };
  await openTool('浏览器');
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.browser-pane:not([hidden]) .browser-address-toolbar'))"), 'browser panel opened from composer');
  await openTool('终端');
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.browser-pane:not([hidden]) .terminal-panel input[aria-label=\"PowerShell 命令\"]:not(:disabled)'))"), 'integrated terminal ready from composer', 15000);
  await openTool('运行与预览');
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.browser-pane:not([hidden]) .dev-services-panel .dev-services-empty'))"), 'services panel opened without starting a service');
  assert.equal(await cdp.evaluate('window.scodex.getAppState().then(({ library }) => library.activeId)'), chatBeforeTools, 'Opening tools preserves the active conversation');
  assert.equal(await cdp.evaluate("Boolean(document.querySelector('textarea[aria-label=\"输入工作内容\"]'))"), true, 'The current chat composer remains available');
  console.log('Composer tool shortcuts opened the browser, integrated terminal and idle services panel.');

  await open(); await clickByText(cdp, '.composer-menu-item', '计划模式'); await closed();
  assert.match(await cdp.evaluate("document.querySelector('.composer-plan-status')?.innerText || ''"), /计划模式 · 只读/u);
  assert.equal(await cdp.evaluate("document.querySelector('.composer-plan-status [aria-label=\\\"退出计划模式\\\"]')?.textContent"), '退出计划模式');
  const planMessagesBeforeExit = await cdp.evaluate('window.scodex.getAppState().then(({ library }) => library.conversations.find(item => item.id === library.activeId).messages.length)');
  await click('退出计划模式');
  await waitFor(() => cdp.evaluate('!document.querySelector(".composer-plan-status")'), 'explicit Plan exit');
  assert.equal(await cdp.evaluate('window.scodex.getAppState().then(({ library }) => library.conversations.find(item => item.id === library.activeId).messages.length)'), planMessagesBeforeExit, 'Exiting Plan sends no model request or message');
  await open();
  assert.equal(await cdp.evaluate("Boolean([...document.querySelectorAll('.composer-menu-item')].find((item) => item.textContent.includes('计划模式'))?.querySelector('.composer-item-check'))"), false, 'Answer mode is restored');
  await click('添加工具和上下文'); await closed();
  await open(); await clickByText(cdp, '.composer-menu-item', '目标');
  const goal = '完成本次桌面工作台任务，保留清晰中文 🚀';
  await replaceFocusedText(cdp, '#composer-goal', goal);
  await clickByText(cdp, '.composer-goal-form button', '保存目标'); await closed();
  await waitFor(async () => JSON.parse(await fs.readFile(path.join(profileRoot, 'conversations.json'), 'utf8')).conversations.some((chat) => chat.goal === goal), 'goal persisted to actual profile');
  await cdp.command('Page.reload');
  await waitFor(() => cdp.evaluate("document.querySelector('.history-save-state')?.textContent === '已保存到本机'"), 'conversation restored after renderer reload');
  await open();
  assert.match(await cdp.evaluate("document.querySelector('.composer-goal-entry .composer-item-copy small')?.textContent || ''"), /编辑当前对话目标/);
  await click('添加工具和上下文'); await closed();
  for (const [status, expected] of [['running', '目标已暂停 · 2 轮'], ['completed', '目标已完成 · 2 轮'], ['blocked', '目标需要处理 · 2 轮'], ['paused', '目标已暂停 · 2 轮'], ['budget', '目标已达到执行上限 · 2 轮']]) {
    await cdp.evaluate(`window.scodex.getAppState().then(({ library }) => { const chat = library.conversations.find((item) => item.goal === ${JSON.stringify(goal)}); if (!chat) throw new Error('Goal fixture missing'); chat.goalRun = { status: ${JSON.stringify(status)}, runId: 'goal-ui-seeded-run', rounds: 2, elapsedMs: 65000, summary: 'isolated UI state' }; return window.scodex.saveHistory(library); })`);
    await cdp.command('Page.reload');
    await waitFor(() => cdp.evaluate("document.querySelector('.history-save-state')?.textContent === '已保存到本机'"), 'goal fixture restored for ' + status);
    await open();
    assert.equal(await cdp.evaluate("document.querySelector('.composer-goal-entry .composer-item-copy small')?.textContent"), expected);
    await click('添加工具和上下文'); await closed();
  }

  const goalBar = await cdp.evaluate(`(() => { const bar=document.querySelector('.composer-goal-run-bar'); return bar && {
    label:bar.getAttribute('aria-label'), text:bar.innerText,
    controls:[...bar.querySelectorAll('button')].map(button=>button.getAttribute('aria-label')),
    overflow:bar.scrollWidth>bar.clientWidth
  }; })()`);
  assert.equal(goalBar.label, '持续目标状态');
  assert.match(goalBar.text, /完成本次桌面工作台任务/u);
  assert.match(goalBar.text, /1m 5s/u);
  assert.deepEqual(goalBar.controls, ['继续持续目标', '编辑持续目标', '清除持续目标']);
  assert.equal(goalBar.overflow, false);
  await click('编辑持续目标');
  await waitFor(() => cdp.evaluate("document.querySelector('#composer-goal')?.value === " + JSON.stringify(goal)), 'Goal editor opened with current objective');
  const editedGoal = '编辑后目标，保留既有完成时长';
  await replaceFocusedText(cdp, '#composer-goal', editedGoal);
  await clickByText(cdp, '.composer-goal-form button', '保存目标'); await closed();
  await waitFor(async () => JSON.parse(await fs.readFile(path.join(profileRoot, 'conversations.json'), 'utf8')).conversations.some((chat) => chat.goal === editedGoal), 'edited goal persisted');
  const editedGoalState = await cdp.evaluate(`window.scodex.getAppState().then(({ library }) => { const chat = library.conversations.find((item) => item.goal === ${JSON.stringify(editedGoal)}); return chat?.goalRun; })`);
  assert.equal(editedGoalState.status, 'paused');
  assert.notEqual(editedGoalState.runId, 'goal-ui-seeded-run');
  assert.equal(editedGoalState.rounds, 2);
  assert.equal(editedGoalState.elapsedMs, 65000);
  assert.match(await cdp.evaluate("document.querySelector('.composer-goal-run-bar')?.innerText || ''"), /编辑后目标/u);
  assert.match(await cdp.evaluate("document.querySelector('.composer-goal-run-bar')?.innerText || ''"), /已暂停 · 1m 5s · 2 轮/u);
  await click('清除持续目标'); await closed();
  await waitFor(async () => JSON.parse(await fs.readFile(path.join(profileRoot, 'conversations.json'), 'utf8')).conversations.some((chat) => chat.goal === ''), 'goal cleared');
  assert.equal(await cdp.evaluate("Boolean(document.querySelector('.composer-goal-run-bar'))"), false);
  assert.equal(await cdp.evaluate('window.scodex.getAppState().then(({ library }) => library.conversations.find((chat) => chat.id === library.activeId)?.goalRun)'), undefined);

  await captureDraft();
  await click('移除图片 Scodex 工作台截图.jpg');
  await fs.mkdir(path.join(fixtureRoot, 'empty-folder'));
  let chooserBackendNodeId;
  const onChooser = ({ data }) => { const event = JSON.parse(data); if (event.method === 'Page.fileChooserOpened') chooserBackendNodeId = event.params?.backendNodeId; };
  socket.addEventListener('message', onChooser);
  try {
    await cdp.command('Page.enable');
    await cdp.command('Page.setInterceptFileChooserDialog', { enabled: true });
    await open(); await clickByText(cdp, '.composer-menu-item', '文件和文件夹');
    await waitFor(() => cdp.evaluate(`(() => {
      const panel = document.querySelector('.composer-files-popover[aria-label="文件和文件夹"]');
      const list = panel?.querySelector('.composer-menu-scroll');
      return panel?.querySelector('.composer-popover-heading strong')?.textContent === '文件和文件夹'
        && panel.querySelector('.composer-folder-path span')?.textContent === ${JSON.stringify(fixtureRoot)}
        && list.getAttribute('aria-busy') === 'false' && list.textContent.includes('editor-check.txt')
        && list.textContent.includes('选择文件…') && list.textContent.includes('当前文件夹')
        && list.textContent.includes('仅包含目录清单，不读取文件内容')
        && panel.getBoundingClientRect().width <= 441 && !panel.querySelector('.composer-menu-search');
    })()`), 'compact files and folders view opens at the current workspace');
    assert.equal(chooserBackendNodeId, undefined, 'Opening the files view does not open a file chooser');
    await clickByText(cdp, '.composer-files-popover .composer-menu-item', 'empty-folder');
    await waitFor(() => cdp.evaluate("document.querySelector('.composer-files-popover .composer-menu-empty')?.textContent === '文件夹为空'"), 'empty folder state');
    await captureEvidence();
    await click('返回工具菜单');
    assert.equal(await cdp.evaluate("document.querySelector('.composer-popover-heading strong')?.textContent"), '添加');
    await clickByText(cdp, '.composer-primary-actions .composer-menu-item', '文件和文件夹');
    await clickByText(cdp, '.composer-files-popover .composer-menu-item', '选择文件…');
    await waitFor(() => chooserBackendNodeId, 'Choose file opens the file-input chooser');
    await cdp.command('DOM.setFileInputFiles', { files: [codeFile], backendNodeId: chooserBackendNodeId });
    await closed(); await expectContext(path.basename(codeFile)); await removeContext(path.basename(codeFile));
  } finally {
    socket.removeEventListener('message', onChooser);
    await cdp.command('Page.setInterceptFileChooserDialog', { enabled: false });
  }
  console.log('Files view verified: current path, both actions, empty folder, back and file selection.');

  await open(); await clickByText(cdp, '.composer-menu-item', '浏览工作区文件夹');
  await clickByText(cdp, '.composer-menu-item', 'image-check.png');
  await closed();
  await waitFor(() => cdp.evaluate(`Boolean(document.querySelector('.composer-image-preview-list img[alt="image-check.png"]')?.naturalWidth)`), 'known image is attached as an image');
  await click('移除图片 image-check.png');
  await open(); await clickByText(cdp, '.composer-menu-item', '浏览工作区文件夹');
  await clickByText(cdp, '.composer-menu-item', path.basename(codeFile)); await closed(); await expectContext(path.basename(codeFile)); await removeContext(path.basename(codeFile));
  await open(); await clickByText(cdp, '.composer-menu-item', '浏览工作区文件夹');
  await clickByText(cdp, '.composer-menu-item', 'nested');
  await waitFor(() => cdp.evaluate("document.querySelector('.composer-folder-path')?.textContent.includes('nested') && Boolean(document.querySelector('button[aria-label=\"返回上级文件夹\"]'))"), 'nested folder browser');
  await click('返回上级文件夹');
  await waitFor(() => cdp.evaluate("!document.querySelector('button[aria-label=\"返回上级文件夹\"]') && document.querySelector('.composer-menu-scroll')?.textContent.includes('editor-check.txt')"), 'root directory boundary');
  await clickByText(cdp, '.composer-menu-item', 'nested');
  await waitFor(() => cdp.evaluate("document.querySelector('.composer-folder-path')?.textContent.endsWith('nested') && document.querySelector('.composer-menu-scroll')?.textContent.includes('nested-note.txt')"), 'folder contents before attachment');
  await clickByText(cdp, '.composer-menu-item', '附加此文件夹'); await closed(); await expectContext('nested'); await removeContext('nested');

  await open(); await replaceFocusedText(cdp, 'input[aria-label="搜索文件或聊天"]', 'nested-note');
  await clickByText(cdp, '.composer-search-results .composer-menu-item', 'nested-note.txt'); await closed(); await expectContext('nested-note.txt'); await removeContext('nested-note.txt');
  await open(); await replaceFocusedText(cdp, 'input[aria-label="搜索文件或聊天"]', '无匹配文件-9267');
  await waitFor(() => cdp.evaluate("document.querySelector('.composer-search-results')?.textContent.includes('没有匹配的文件或聊天') && document.querySelector('.composer-menu-scroll').getAttribute('aria-busy') === 'false'"), 'empty search result');
  await click('清除文件和聊天搜索');
  await waitFor(() => cdp.evaluate("document.querySelector('.composer-menu-scroll')?.textContent.includes('附加 Scodex 工作台')"), 'clear restores full menu');
  const skillLabels = await cdp.evaluate("[...document.querySelectorAll('.composer-installed-skill .composer-item-copy > span')].map(el=>el.textContent)");
  console.log('Installed skill menu:', JSON.stringify(skillLabels));
  await cdp.evaluate("document.querySelector('.composer-installed-skill').click()");
  await closed();
  await open();
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.composer-installed-skill .composer-item-check'))"), 'selected actual installed skill');
  await click('添加工具和上下文'); await closed();
  await captureDraft();

  await click('更改权限'); await clickByText(cdp, '.permission-option', '仅对话'); await closed();
  await waitFor(() => cdp.evaluate("!document.querySelector('.composer-attachment-disclosure,.composer-image-preview-list,.composer-skill-target') && Boolean(document.querySelector('.composer-permission.restricted'))"), 'chat-only clears local selections');
  await waitFor(async () => JSON.parse(await fs.readFile(path.join(profileRoot, 'settings.json'), 'utf8')).preferences.contextAccess === 'chat-only', 'permission persisted');
  const denied = await cdp.evaluate("window.scodex.sendMessage({prompt:'Permission guard test; do not send',fileContext:'blocked local content'}).then(()=>'',error=>error.message)");
  assert.match(denied, /仅对话/, 'Main-process guard rejects context before requesting the remote model');
  const deniedSkill = await cdp.evaluate("window.scodex.sendMessage({prompt:'Permission guard test; do not send',skill:'blocked skill'}).then(()=>'',error=>error.message)");
  assert.match(deniedSkill, /仅对话/);
  assert.match(await cdp.evaluate("window.scodex.captureWorkbench().then(()=>'',error=>error.message)"), /仅对话/, 'IPC does not capture in chat-only mode');
  await cdp.command('Page.reload');
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.composer-permission.restricted'))"), 'permission restored');
  await open();
  assert.equal(await cdp.evaluate("[...document.querySelectorAll('.composer-menu-item')].find(el=>el.textContent.includes('文件和文件夹')).disabled"), true);
  assert.equal(await cdp.evaluate("Boolean(document.querySelector('.composer-installed-skill .composer-item-check'))"), false, 'Chat-only permission clears the selected skill');
  await replaceFocusedText(cdp, 'input[aria-label="搜索文件或聊天"]', 'nested-note');
  await waitFor(() => cdp.evaluate("document.querySelector('.composer-search-results')?.textContent.includes('仅对话权限下不附加')"), 'restricted file search');
  assert.equal(await cdp.evaluate("document.querySelectorAll('.composer-search-results .composer-menu-item').length"), 0);
  await press('Escape', 'Escape', 27);
  await click('更改权限'); await clickByText(cdp, '.permission-option', '完全访问'); await closed();
  await waitFor(async () => JSON.parse(await fs.readFile(path.join(profileRoot, 'settings.json'), 'utf8')).preferences.contextAccess === 'manual', 'manual permission restored');
  console.log('Files, image and folder attachment, nested search, workbench capture, skills, goals and permission persistence/IPC enforcement passed. No model request made.');

  await click('新聊天');
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('textarea[aria-label=\"输入工作内容\"]'))"), 'new conversation composer');
  await open();
  assert.equal(await cdp.evaluate("document.querySelector('.composer-goal-entry .composer-item-copy small')?.textContent || ''"), '设置本次对话目标', 'A new conversation does not inherit the previous conversation goal');
  await click('添加工具和上下文'); await closed();
  await open(); await replaceFocusedText(cdp, 'input[aria-label="搜索文件或聊天"]', '旧版中文对话');
  await click('引用聊天片段 导入的历史对话'); await closed();
  await expectContext('导入的历史对话');
  assert.match(await cdp.evaluate("document.querySelector('.composer-context-excerpt').textContent"), /旧版中文对话/);
  assert.equal(await cdp.evaluate("Boolean(document.querySelector('.message-list'))"), false, 'Selecting a quote does not open the source chat');
  await removeContext('导入的历史对话');
  await open(); await clickByText(cdp, '.composer-menu-item', '绘图');
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.image-view'))"), 'drawing opens image editor');
  await click('主页');
  await open(); await clickByText(cdp, '.composer-menu-item', '插件中心');
  await waitFor(() => cdp.evaluate("document.querySelector('.extension-center .extension-heading h1')?.textContent === '插件'"), 'plugin center route');
  await click('主页');
  await open(); await clickByText(cdp, '.composer-menu-item', '全部技能');
  await waitFor(() => cdp.evaluate("document.querySelector('.extension-center .extension-heading h1')?.textContent === '技能'"), 'all skills route');
  await click('设置');
  await clickByText(cdp, '.settings-category', '外观');
  await cdp.evaluate("{const select=document.querySelector('select[aria-label=\"字体大小\"]');select.value='20';select.dispatchEvent(new Event('change',{bubbles:true}));}");
  await waitFor(() => cdp.evaluate("getComputedStyle(document.querySelector('.app-shell')).fontSize==='20px'"), 'large readable font');
  await click('主页');
  await cdp.command('Emulation.setDeviceMetricsOverride', { width: 1064, height: 660, deviceScaleFactor: 1, mobile: false });
  await open();
  const layout = await cdp.evaluate("(() => {const panel=document.querySelector('.composer-popover');const rect=panel.getBoundingClientRect();const box=document.querySelector('.composer-box').getBoundingClientRect();const footer=document.querySelector('.composer-menu-search').getBoundingClientRect();return {left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom,width:innerWidth,height:innerHeight,boxRight:box.right,footerBottom:footer.bottom,minFont:Math.min(...[...panel.querySelectorAll('span,small,p,input')].filter(el=>el.textContent||el.tagName==='INPUT').map(el=>parseFloat(getComputedStyle(el).fontSize)))};})()");
  assert.ok(layout.left >= 0 && layout.right <= layout.width && layout.top >= 0 && layout.bottom <= layout.height, JSON.stringify(layout));
  assert.ok(layout.right <= layout.boxRight + 1 && layout.footerBottom <= layout.bottom, 'Popover remains inside composer and the search stays visible: ' + JSON.stringify(layout));
  assert.ok(layout.minFont >= 18, '20px preference retains readable >=18px auxiliary text');
  await cdp.command('DOM.enable'); await cdp.command('CSS.enable');
  const { root } = await cdp.command('DOM.getDocument', { depth: 0 });
  const { nodeId } = await cdp.command('DOM.querySelector', { nodeId: root.nodeId, selector: '.composer-menu-item .composer-item-copy > span' });
  const { fonts } = await cdp.command('CSS.getPlatformFontsForNode', { nodeId });
  assert.ok(fonts.some(font => /Microsoft YaHei|微软雅黑/i.test(font.familyName)), JSON.stringify(fonts));
  console.log('Composer layout at 1064x660 / 20px:', JSON.stringify(layout), 'Actual font:', JSON.stringify(fonts.map(({familyName})=>familyName)));
  await clickByText(cdp, '.composer-primary-actions .composer-menu-item', '文件和文件夹');
  await waitFor(() => cdp.evaluate(`(() => {
    const panel = document.querySelector('.composer-files-popover');
    return Boolean(panel && panel.getAnimations().every(animation => animation.playState !== 'running'));
  })()`), 'file panel transition completes before measuring');
  const filesLayout = await cdp.evaluate(`(() => {
    const panel = document.querySelector('.composer-files-popover');
    const { left, right, top, bottom, width } = panel.getBoundingClientRect();
    const attach = [...panel.querySelectorAll('.composer-menu-item')].find(item => item.textContent.includes('附加此文件夹')).querySelector('small');
    return { left, right, top, bottom, width, boxRight: document.querySelector('.composer-box').getBoundingClientRect().right,
      textFits: attach.scrollWidth <= attach.clientWidth + 1, viewportWidth: innerWidth, viewportHeight: innerHeight };
  })()`);
  assert.ok(filesLayout.left >= 0 && filesLayout.right <= Math.min(filesLayout.boxRight + 1, filesLayout.viewportWidth)
    && filesLayout.top >= 0 && filesLayout.bottom <= filesLayout.viewportHeight && filesLayout.width <= 441 && filesLayout.textFits, JSON.stringify(filesLayout));
  console.log('Files layout at 1064x660 / 20px:', JSON.stringify(filesLayout));
  await press('Escape', 'Escape', 27);
  await cdp.command('Emulation.clearDeviceMetricsOverride');
  await click('设置'); await clickByText(cdp, '.settings-category', '外观');
  await cdp.evaluate("{const select=document.querySelector('select[aria-label=\"字体大小\"]');select.value='16';select.dispatchEvent(new Event('change',{bubbles:true}));}");
  await waitFor(() => cdp.evaluate("getComputedStyle(document.querySelector('.app-shell')).fontSize==='16px'"), 'restore 16px');
  await click('主页');
  assert.deepEqual(await cdp.evaluate('window.__composerErrors || []'), [], 'No renderer errors during this scope');
};
