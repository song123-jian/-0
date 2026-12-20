const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

module.exports = async ({ cdp, socket, clickControl, openView, newChat, clickByText, replaceFocusedText, waitFor, profileRoot, fixtureRoot, codeFile, captureEvidence }) => {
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
  const saved = async () => JSON.parse(await fs.readFile(path.join(profileRoot, 'conversations.json'), 'utf8'));
  const reload = async () => {
    const origin = await cdp.evaluate('performance.timeOrigin');
    await cdp.command('Page.reload');
    await waitFor(() => cdp.evaluate(`performance.timeOrigin !== ${origin} && document.documentElement.dataset.workbenchReady === 'true' && Boolean(document.querySelector('textarea[aria-label="输入工作内容"]'))`), 'new renderer ready');
  };
  const input = 'textarea[aria-label="输入工作内容"]';
  const appearance = async () => {
    await click('设置'); await clickControl(cdp, '[data-settings-id="appearance"]');
    await cdp.evaluate(`document.querySelector('.settings-appearance-toggle[aria-expanded=false]')?.click()`);
    await waitFor(() => cdp.evaluate(`Boolean(document.querySelector('select[aria-label="字体大小"]'))`), 'advanced appearance settings');
  };
  const commands = ['/plan', '/model', '/reasoning', '/goal', '/skill', '/search', '/plugins', '/memory'];
  const slash = async (command, pointer = false) => {
    await replaceFocusedText(cdp, input, command);
    await waitFor(() => cdp.evaluate(`document.querySelector('.composer-command-list [aria-selected=true] span')?.textContent === ${JSON.stringify(command)}`), 'filtered command ' + command);
    if (pointer) await mouseClick('.composer-command-list [aria-selected=true]');
    else await press('Enter', 'Enter', 13);
  };
  const inspectCommands = async (theme) => {
    await cdp.command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
    await replaceFocusedText(cdp, input, '/');
    await waitFor(() => cdp.evaluate(`document.querySelectorAll('.composer-command-list [role=option]').length === 8`), 'eight slash commands');
    const items = await cdp.evaluate(`(() => {
      const menu = document.querySelector('.composer-command-list');
      const rect = menu.getBoundingClientRect();
      return { theme: document.querySelector('.app-shell').dataset.theme,
        visible: rect.top >= 0 && rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
        scroll: menu.scrollWidth - menu.clientWidth,
        icons: menu.querySelectorAll('[role=option] svg[aria-hidden=true]').length,
        commands: [...menu.querySelectorAll('[role=option] span')].map(node => node.textContent),
        labels: [...menu.querySelectorAll('[role=option] strong')].map(node => node.textContent) };
    })()`);
    assert.deepEqual(items.commands, commands);
    assert.deepEqual(items.labels, ['计划模式', '选择模型', '回答深度', '持续目标', '选择技能', '搜索文件和聊天', '插件中心', '学习记忆']);
    assert.equal(items.icons, 8); assert.equal(items.theme, theme); assert.ok(items.visible && items.scroll <= 1, JSON.stringify(items));
    await captureEvidence(`slash-${theme}.png`);
    for (const [key, keyCode, command] of [['ArrowDown', 40, '/model'], ['ArrowUp', 38, '/plan'], ['ArrowUp', 38, '/memory'], ['ArrowDown', 40, '/plan']]) {
      await press(key, key, keyCode);
      await waitFor(() => cdp.evaluate(`(() => {
        const option = document.querySelector('.composer-command-list [aria-selected=true]');
        if (!option || option.querySelector('span').textContent !== ${JSON.stringify(command)}) return false;
        const rect = option.getBoundingClientRect(), menu = option.parentElement.getBoundingClientRect();
        const input = document.querySelector('textarea[aria-label="输入工作内容"]');
        return input.getAttribute('aria-activedescendant') === option.id && input.getAttribute('aria-controls') === option.parentElement.id
          && rect.top >= menu.top - 1 && rect.bottom <= menu.bottom + 1;
      })()`), 'visible active slash command ' + command);
    }
    await press('Escape', 'Escape', 27);
    assert.equal(await cdp.evaluate(`document.querySelector('${input}').value`), '/');
    assert.equal(await cdp.evaluate(`Boolean(document.querySelector('.composer-command-list'))`), false);
    await replaceFocusedText(cdp, input, '');
    console.log('Verified slash labels, icons, active descendant, wrap scroll and dismissal:', theme);
  };
  const removeContext = async (value) => {
    await cdp.evaluate(`(() => { const disclosure=document.querySelector('.composer-attachment-list'); if(!disclosure) return false; const card=[...disclosure.querySelectorAll('.chat-file-card')].find(item=>item.querySelector('strong')?.textContent.includes(${JSON.stringify(value)})); const button=card?.querySelector('button[aria-label^="移除"]'); if(!button) return false; button.click(); return true; })()`);
    await waitFor(() => cdp.evaluate(`![...document.querySelectorAll('.composer-attachment-list .chat-file-card strong')].some(item => item.textContent.includes(${JSON.stringify(value)}))`), 'context removed ' + value);
  };
  const expectContext = (value) => waitFor(() => cdp.evaluate(`Boolean([...document.querySelectorAll('.composer-attachment-list .chat-file-card strong')].find(item => item.textContent.includes(${JSON.stringify(value)})))`), 'selected context ' + value);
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
  const baseline = await waitFor(async () => { const library = await saved(); return library.activeId && library.conversations.length && library; }, 'migrated chat');
  const chatBeforeTools = baseline.activeId;
  const historyChat = async () => (await saved()).conversations.find(chat => chat.id === chatBeforeTools);
  const historyButton = `button[data-chat-id="${chatBeforeTools}"]`;
  await newChat(cdp);
  assert.equal(await cdp.evaluate(`Boolean(document.querySelector('button[data-chat-id][aria-current=true]'))`), false);
  assert.equal(await cdp.evaluate("document.querySelectorAll('.composer-tools > button[aria-label=\"附加工作区文件\"], .composer-tools > button[aria-label=\"从已安装技能中选择\"]').length"), 0);
  assert.equal(await cdp.evaluate("document.querySelectorAll('button[aria-label=\"设置\"]').length"), 1);

  await open();
  for (const label of ['添加', '文件和文件夹', '附加 Scodex 工作台', '目标', '计划模式', '绘图', '插件', '插件中心', '全部技能', '更多工具', '图片', '浏览工作区文件夹', '浏览器', '终端', '运行与预览', '文件和聊天']) assert.ok(await cdp.evaluate(`document.querySelector(${JSON.stringify(toolPanel)}).textContent.includes(${JSON.stringify(label)})`), label);
  assert.deepEqual(await cdp.evaluate("[...document.querySelectorAll('.composer-menu-group > .composer-menu-caption[role=heading]')].map((item) => item.textContent.trim())"), ['本轮技能', '更多工具'], 'Composer separates selected skills from plugin configuration and tool shortcuts');
  assert.deepEqual(await cdp.evaluate("[...document.querySelectorAll('.composer-primary-actions .composer-item-copy > span')].map((item) => item.textContent.trim())"), ['添加照片和文件', '文件和文件夹', '添加视频', '项目文件夹', '项目资料', '项目研究', '计算器', '附加 Scodex 工作台', '应用快照', '目标', '计划模式', '绘图'], 'Primary actions follow the current Scodex menu order');
  assert.equal(await cdp.evaluate("document.querySelector('.composer-popover-heading strong')?.textContent"), '添加', 'The menu title matches the Codex add menu');
  assert.equal(await cdp.evaluate("document.querySelector('.composer-menu-scroll').scrollHeight > document.querySelector('.composer-menu-scroll').clientHeight"), true, 'The menu scrolls without moving the search footer');
  await cdp.evaluate("document.querySelector('.composer-menu-item').focus()");
  await press('ArrowDown');
  assert.ok(await cdp.evaluate("document.activeElement.textContent.includes('文件和文件夹')"));
  await press('Escape', 'Escape', 27);
  await closed();
  assert.equal(await cdp.evaluate('document.activeElement.getAttribute("aria-label")'), '添加工具和上下文');
  await open(); await mouseClick('.rail-spacer'); await closed();
  await open(); await click('添加工具和上下文'); await closed();
  await open(); await cdp.evaluate("document.querySelector('input[aria-label=\"搜索文件或聊天\"]').focus()");
  for (let index = 0; index < 40 && await cdp.evaluate(`Boolean(document.querySelector(${JSON.stringify(toolPanel)}))`); index += 1) await press('Tab', 'Tab', 9);
  await closed();
  console.log('Tool menu verified: contents, scrolling, Escape/focus return, arrow navigation, outside click and Tab dismissal.');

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
  await waitFor(async () => (await saved()).composerDraft?.goal === goal, 'goal-only draft persisted');
  const draftState = await saved();
  assert.equal(draftState.composerDraft.text, '');
  assert.deepEqual(draftState.conversations.map(chat => chat.id), baseline.conversations.map(chat => chat.id));
  assert.equal((await historyChat()).goal, '');
  await reload();
  await click('打开对话目标');
  await waitFor(() => cdp.evaluate(`document.querySelector('#composer-goal')?.value === ${JSON.stringify(goal)}`), 'goal-only draft restored');
  await clickByText(cdp, '.composer-goal-form button', '清除目标'); await closed();
  await waitFor(async () => !(await saved()).composerDraft, 'empty draft cleared without creating a conversation');
  await clickControl(cdp, historyButton);
  await waitFor(async () => (await saved()).activeId === chatBeforeTools && await cdp.evaluate(`document.querySelector('${historyButton}')?.getAttribute('aria-current') === 'true'`), 'original conversation selected');
  await open(); await clickControl(cdp, '.composer-goal-entry');
  await replaceFocusedText(cdp, '#composer-goal', goal);
  await clickByText(cdp, '.composer-goal-form button', '保存目标'); await closed();
  await waitFor(async () => (await historyChat())?.goal === goal, 'goal persisted on selected history ID');
  await reload(); await open();
  assert.equal(await cdp.evaluate("document.querySelector('.composer-goal-entry .composer-item-copy small')?.textContent"), '编辑当前对话目标');
  await click('添加工具和上下文'); await closed();
  for (const [status, expected] of [['running', '目标已暂停 · 2 轮'], ['completed', '目标已完成 · 2 轮'], ['blocked', '目标需要处理 · 2 轮'], ['paused', '目标已暂停 · 2 轮'], ['budget', '目标已达到执行上限 · 2 轮']]) {
    await waitFor(() => cdp.evaluate(`!document.querySelector('.history-save-state')`), 'previous goal autosave finished');
    await cdp.evaluate(`window.scodex.getAppState().then(({ library }) => { const chat = library.conversations.find((item) => item.id === ${JSON.stringify(chatBeforeTools)}); if (!chat) throw new Error('Goal fixture missing'); chat.goalRun = { status: ${JSON.stringify(status)}, runId: 'goal-ui-seeded-run', rounds: 2, elapsedMs: 65000, summary: 'isolated UI state' }; return window.scodex.saveHistory(library); })`);
    const restored = status === 'running' ? 'paused' : status;
    await waitFor(async () => (await historyChat())?.goalRun?.status === restored, 'seed saved on original history ID ' + status);
    await reload();
    await waitFor(() => cdp.evaluate(`document.querySelector('.composer-goal-run-bar[data-goal-run-status="${restored}"] .composer-goal-run-title')?.textContent === ${JSON.stringify(goal)}`), 'goal fixture restored for ' + status);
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
  assert.deepEqual(goalBar.controls, ['清除持续目标', '继续持续目标', '编辑持续目标']);
  assert.equal(goalBar.overflow, false);
  await click('编辑持续目标');
  await waitFor(() => cdp.evaluate("document.querySelector('#composer-goal')?.value === " + JSON.stringify(goal)), 'Goal editor opened with current objective');
  const editedGoal = '编辑后目标，保留既有完成时长';
  await replaceFocusedText(cdp, '#composer-goal', editedGoal);
  await clickByText(cdp, '.composer-goal-form button', '保存目标'); await closed();
  await waitFor(async () => (await historyChat())?.goal === editedGoal, 'edited goal persisted');
  const editedGoalState = await cdp.evaluate(`window.scodex.getAppState().then(({ library }) => { const chat = library.conversations.find((item) => item.id === ${JSON.stringify(chatBeforeTools)}); return chat?.goalRun; })`);
  assert.equal(editedGoalState.status, 'paused');
  assert.notEqual(editedGoalState.runId, 'goal-ui-seeded-run');
  assert.equal(editedGoalState.rounds, 2);
  assert.equal(editedGoalState.elapsedMs, 65000);
  assert.match(await cdp.evaluate("document.querySelector('.composer-goal-run-bar')?.innerText || ''"), /编辑后目标/u);
  assert.match(await cdp.evaluate("document.querySelector('.composer-goal-run-bar')?.innerText || ''"), /已暂停 · 1m 5s · 2 轮/u);
  await click('清除持续目标'); await closed();
  await waitFor(async () => (await historyChat())?.goal === '', 'goal cleared');
  assert.equal(await cdp.evaluate("Boolean(document.querySelector('.composer-goal-run-bar'))"), false);
  assert.equal(await cdp.evaluate('window.scodex.getAppState().then(({ library }) => library.conversations.find((chat) => chat.id === library.activeId)?.goalRun)'), undefined);

  console.log('Goal-only draft and original history ID: saved, reloaded, edited, recovered and cleared.');
  await clickByText(cdp, '.project-item', path.basename(fixtureRoot));
  const fixturePath = await fs.realpath(fixtureRoot);
  await waitFor(async () => {
    const state = await cdp.evaluate('window.scodex.getAppState()');
    return Boolean(state.activeProjectId) && state.workspaceRoot === fixturePath
      && await cdp.evaluate(`document.querySelector('.draft-project-trigger')?.textContent.includes(${JSON.stringify(path.basename(fixtureRoot))})`);
  }, 'reselect fixture project after opening a non-project conversation');
  await inspectCommands('light');
  await replaceFocusedText(cdp, input, '/plan');
  await cdp.command('Input.imeSetComposition', { text: '中文', selectionStart: 2, selectionEnd: 2 });
  await waitFor(() => cdp.evaluate(`!document.querySelector('.composer-command-list')`), 'IME composition hides commands');
  await cdp.command('Input.insertText', { text: '中文' });
  assert.match(await cdp.evaluate(`document.querySelector('${input}').value`), /中文/u);
  await slash('/plan'); await clickControl(cdp, '.composer-plan-status [aria-label="退出计划模式"]');
  for (const command of ['/model', '/reasoning']) {
    await slash(command);
    await waitFor(() => cdp.evaluate(`(() => {
      const picker = document.querySelector('.composer-execution-options[open]');
      const depth = ${command === '/reasoning'} && picker?.querySelector('[aria-label="回答深度"]');
      return Boolean(picker && document.activeElement === (depth || picker.querySelector('[aria-label="快速搜索模型"]')));
    })()`), 'model or depth focus ' + command);
    await press('Escape', 'Escape', 27);
  }
  for (const [cmd, target] of [['/goal', '#composer-goal'], ['/skill', '.composer-installed-skill:enabled'], ['/search', '#composer-search']]) {
    await slash(cmd, cmd === '/goal');
    await waitFor(() => cdp.evaluate(`document.activeElement.matches('${target}')`), 'command focus ' + cmd);
    await press('Escape', 'Escape', 27); await closed();
    await open();
    await waitFor(() => cdp.evaluate(`document.activeElement === document.querySelector('.composer-primary-actions .composer-menu-item')`), 'plus resets command focus');
    await press('Escape', 'Escape', 27); await closed();
  }
  await slash('/plugins', true);
  await waitFor(() => cdp.evaluate(`document.querySelector('.extension-heading h1')?.textContent === '插件'`), 'slash and plus plugin center agree');
  await openView(cdp, '主页');
  await slash('/memory');
  await waitFor(() => cdp.evaluate(`Boolean(document.querySelector('[data-settings-id=learning][aria-current=page]') && document.querySelector('.learning-skill-generation-card'))`), 'slash opens project learning');
  await click('返回聊天');
  await waitFor(async () => !(await saved()).composerDraft, 'commands do not persist as a draft');
  assert.deepEqual((await saved()).conversations.map(chat => chat.id), baseline.conversations.map(chat => chat.id));
  console.log('All eight slash routes, Chinese composition safety, mouse and keyboard passed.');
  await captureDraft();
  await click('移除图片 Scodex 工作台截图.jpg');
  await fs.mkdir(path.join(fixtureRoot, 'empty-folder'));
  let chooserBackendNodeId;
  const onChooser = ({ data }) => { const event = JSON.parse(data); if (event.method === 'Page.fileChooserOpened') chooserBackendNodeId = event.params?.backendNodeId; };
  socket.addEventListener('message', onChooser);
  try {
    await cdp.command('Page.enable');
    await cdp.command('Page.setInterceptFileChooserDialog', { enabled: true });
    await open(); await clickControl(cdp, '.composer-primary-actions .composer-menu-item:first-child');
    await waitFor(() => chooserBackendNodeId, 'first tool opens the multi-file chooser');
    await cdp.command('DOM.setFileInputFiles', { files: [codeFile, path.join(fixtureRoot, 'image-check.png')], backendNodeId: chooserBackendNodeId });
    await closed(); await expectContext(path.basename(codeFile));
    await waitFor(() => cdp.evaluate(`Boolean(document.querySelector('.composer-image-preview-list img[alt="image-check.png"]')?.naturalWidth)`), 'mixed image preview');
    assert.equal(await cdp.evaluate('document.querySelectorAll(".message-list .user-message").length'), 0);
    await click('移除图片 image-check.png'); await removeContext(path.basename(codeFile));
    chooserBackendNodeId = undefined;
    await open(); await clickByText(cdp, '.composer-menu-item', '文件和文件夹');
    await waitFor(() => cdp.evaluate(`(() => {
      const panel = document.querySelector('.composer-files-popover[aria-label="文件和文件夹"]');
      const list = panel?.querySelector('.composer-menu-scroll');
      return panel?.querySelector('.composer-popover-heading strong')?.textContent === '文件和文件夹'
        && panel.querySelector('.composer-folder-path span')?.textContent === ${JSON.stringify(fixtureRoot)}
        && list.getAttribute('aria-busy') === 'false' && list.textContent.includes('editor-check.txt')
        && list.textContent.includes('选择文件…') && list.textContent.includes('当前文件夹')
        && list.textContent.includes('发送时限量读取 Markdown/TXT 正文，仅本轮使用')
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

  const protectedDraft = '仅对话切换保留中文草稿';
  await replaceFocusedText(cdp, input, protectedDraft);
  await click('更改权限');
  assert.equal(await cdp.evaluate(`document.querySelectorAll('.permission-options [role=radio]').length`), 3);
  await clickControl(cdp, '.composer-context-permission[role=switch][aria-checked=false]'); await closed();
  assert.equal(await cdp.evaluate(`document.querySelector('${input}').value`), protectedDraft);
  await waitFor(() => cdp.evaluate("!document.querySelector('.composer-attachment-list,.composer-image-preview-list,.composer-skill-target') && Boolean(document.querySelector('.composer-permission.restricted'))"), 'chat-only clears local selections');
  await waitFor(async () => JSON.parse(await fs.readFile(path.join(profileRoot, 'settings.json'), 'utf8')).preferences.contextAccess === 'chat-only', 'permission persisted');
  const denied = await cdp.evaluate("window.scodex.sendMessage({prompt:'Permission guard test; do not send',fileContext:'blocked local content'}).then(()=>'',error=>error.message)");
  assert.match(denied, /仅对话/, 'Main-process guard rejects context before requesting the remote model');
  const deniedSkill = await cdp.evaluate("window.scodex.sendMessage({prompt:'Permission guard test; do not send',skill:'blocked skill'}).then(()=>'',error=>error.message)");
  assert.match(deniedSkill, /仅对话/);
  assert.match(await cdp.evaluate("window.scodex.captureWorkbench().then(()=>'',error=>error.message)"), /仅对话/, 'IPC does not capture in chat-only mode');
  await waitFor(async () => (await saved()).composerDraft?.text === protectedDraft, 'protected draft persisted');
  await reload();
  assert.equal(await cdp.evaluate(`document.querySelector('${input}').value`), protectedDraft);
  await open();
  assert.equal(await cdp.evaluate("[...document.querySelectorAll('.composer-menu-item')].find(el=>el.textContent.includes('文件和文件夹')).disabled"), true);
  assert.equal(await cdp.evaluate("Boolean(document.querySelector('.composer-installed-skill .composer-item-check'))"), false, 'Chat-only permission clears the selected skill');
  await replaceFocusedText(cdp, 'input[aria-label="搜索文件或聊天"]', 'nested-note');
  await waitFor(() => cdp.evaluate("document.querySelector('.composer-search-results')?.textContent.includes('仅对话权限下不附加')"), 'restricted file search');
  assert.equal(await cdp.evaluate("document.querySelectorAll('.composer-search-results .composer-menu-item').length"), 0);
  await press('Escape', 'Escape', 27);
  await click('更改权限'); await clickControl(cdp, '.composer-context-permission[role=switch][aria-checked=true]'); await closed();
  await waitFor(async () => JSON.parse(await fs.readFile(path.join(profileRoot, 'settings.json'), 'utf8')).preferences.contextAccess === 'manual', 'manual permission restored');
  console.log('Files, image and folder attachment, nested search, workbench capture, skills, goals and permission persistence/IPC enforcement passed. No model request made.');

  await newChat(cdp);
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
  await waitFor(() => cdp.evaluate("Boolean(document.querySelector('dialog.composer-image-dialog[open] [aria-label=草图画布]'))"), 'drawing opens image editor');
  await click('关闭绘图');
  await open(); await clickByText(cdp, '.composer-menu-item', '插件中心');
  await waitFor(() => cdp.evaluate("document.querySelector('.extension-heading h1')?.textContent === '插件'"), 'plugin center route');
  await openView(cdp, '主页');
  await open(); await clickByText(cdp, '.composer-menu-item', '全部技能');
  await waitFor(() => cdp.evaluate("document.querySelector('.extension-heading h1')?.textContent === '技能'"), 'all skills route');
  await appearance();
  await cdp.evaluate("{const select=document.querySelector('select[aria-label=\"字体大小\"]');select.value='20';select.dispatchEvent(new Event('change',{bubbles:true}));}");
  await waitFor(() => cdp.evaluate("getComputedStyle(document.querySelector('.app-shell')).fontSize==='20px'"), 'large readable font');
  await openView(cdp, '主页');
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
  await closed();
  await appearance(); await clickControl(cdp, '.settings-mode-choice[aria-label="深色"]');
  await waitFor(() => cdp.evaluate(`Boolean(document.querySelector('.app-shell[data-theme=dark]'))`), 'dark theme applied');
  await click('返回聊天');
  if (await cdp.evaluate(`Boolean(document.querySelector('.browser-pane:not([hidden])'))`)) await click('隐藏第三工作台');
  await waitFor(() => cdp.evaluate(`!document.querySelector('.browser-pane:not([hidden])')`), 'chat visible before narrow-window check');
  await cdp.command('Emulation.setDeviceMetricsOverride', { width: 720, height: 620, deviceScaleFactor: 1, mobile: false });
  await inspectCommands('dark');
  await cdp.command('Emulation.clearDeviceMetricsOverride');
  await appearance(); await clickControl(cdp, '.settings-mode-choice[aria-label="浅色"]');
  await cdp.evaluate("{const select=document.querySelector('select[aria-label=\"字体大小\"]');select.value='16';select.dispatchEvent(new Event('change',{bubbles:true}));}");
  await waitFor(() => cdp.evaluate("getComputedStyle(document.querySelector('.app-shell')).fontSize==='16px'"), 'restore 16px');
  await openView(cdp, '主页');
  assert.deepEqual(await cdp.evaluate('window.__composerErrors || []'), [], 'No renderer errors during this scope');
};
