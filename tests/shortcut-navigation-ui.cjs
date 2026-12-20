const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const round = path.resolve(__dirname, '../release/round-1.3.81');
const executable = path.resolve(process.env.SCODEX_SHORTCUT_EXE || path.join(round, 'candidate-r29/win-unpacked/Scodex工作台.exe'));
const version = require('../package.json').version;
const webOnly = process.argv.includes('--web');
const historyOnly = process.argv.includes('--web-history');
const webCommands = historyOnly || process.argv.includes('--web-commands');
const browserMenuOnly = process.argv.includes('--browser-menu');
const memoryWebSearch = process.argv.includes('--memory-web-search');
const permissionNotifications = process.argv.includes('--permission-notifications');
const completionNotifications = process.argv.includes('--completion-notifications');
const questionNotifications = process.argv.includes('--question-notifications');
const notificationTests = permissionNotifications || completionNotifications || questionNotifications;
const composerEditions = process.argv.includes('--composer-edits');
const composerStyle = composerEditions || process.argv.includes('--composer-style');
const composerModel = 'composer-style-fixture';
const composerQueueDraft = '# 待发送\n**排队** `one` [链接](https://example.invalid)';
const composerPublished = '# 原始消息\n**历史** `two` [链接](https://example.invalid)';
const memoryLearning = memoryWebSearch || process.argv.includes('--memory-learning');
const preferencesParity = memoryLearning || process.argv.includes('--preferences-parity');
const helpTraceAutoStop = process.argv.includes('--help-trace-auto-stop');
const helpTraceOnly = helpTraceAutoStop || process.argv.includes('--help-trace');
const helpMenuOnly = helpTraceOnly || process.argv.includes('--help-menu');
const commandSettings = process.argv.includes('--commands');
const closeConfirmationRemaining = process.argv.includes('--close-confirmation-remaining');
const closeConfirmationTests = closeConfirmationRemaining || process.argv.includes('--close-confirmation');
const contentViewOnly = process.argv.includes('--content-view');
const navigationPanelWithTabs = process.argv.includes('--navigation-panel-tabs');
const navigationPanelBindings = process.argv.includes('--navigation-panel-bindings');
const navigationPanelOnly = navigationPanelWithTabs || navigationPanelBindings || process.argv.includes('--navigation-panel');
const chatTabsOnly = process.argv.includes('--chat-tabs');
const chatSummaryOnly = process.argv.includes('--chat-summary');
const summaryOutputFiles = process.argv.includes('--summary-output-files');
const summaryOutputOnly = summaryOutputFiles || process.argv.includes('--summary-output');
const autoDebugPort = preferencesParity || composerStyle || summaryOutputOnly || notificationTests || closeConfirmationTests || process.argv.includes('--auto-debug-port');
const webElectronInput = process.argv.includes('--chat-tabs-web-electron');
const chatTabsWebOnly = webElectronInput || process.argv.includes('--chat-tabs-web');
const report = { status: '未测试', executable, version, environment: `${os.platform()} ${os.release()} ${os.arch()}`, checks: [] };
const search = 'input[aria-label="搜索键盘快捷键"]';
const capture = 'button[aria-label="按组合键搜索"]';
const mode = 'select[aria-label="数字快捷键"]';
const input = 'textarea[aria-label="输入工作内容"]';
const tabs = '.browser-tabs [role="tab"]';
const activeTab = `${tabs}[aria-selected="true"]`;
let fixture, profile, debugPort, inspectPort, app, ws, page, server, output;
const quote = JSON.stringify;
const evaluate = expression => page.evaluate(expression);
const state = (key) => evaluate(`window.scodex.getAppState().then(state => state[${quote(key)}])`);
const saved = async () => JSON.parse(await fs.readFile(path.join(profile, 'settings.json'), 'utf8')).preferences;
const storedChats = async () => JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8'));
const targets = () => fetch(`http://127.0.0.1:${debugPort}/json/list`).then(response => response.json());
const record = (name, evidence) => { report.checks.push({ name, status: '成功', evidence }); console.log(`PASS ${name}`); };
const readValue = selector => evaluate(`document.querySelector(${quote(selector)})?.value`);
const focus = selector => evaluate(`document.querySelector(${quote(selector)}).focus()`);
const chatSelected = (id, draft) => evaluate(`document.querySelector('[data-chat-id=${quote(id)}]')?.getAttribute('aria-current') === 'true' && document.querySelector(${quote(input)})?.value === ${quote(draft)}`);

async function attach(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  return socket;
}

async function start() {
  const portFile = path.join(profile, 'DevToolsActivePort');
  if (autoDebugPort) await fs.rm(portFile, { force: true });
  debugPort = autoDebugPort ? 0 : await freePort();
  if (webElectronInput || notificationTests) inspectPort = await freePort();
  app = spawn(executable, [`--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, '--disable-gpu', ...(inspectPort ? [`--inspect=127.0.0.1:${inspectPort}`] : [])], {
    windowsHide: true, stdio: 'ignore',
    env: { ...process.env, SCODEX_HOME: path.join(fixture, 'home'), SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'rules') },
  });
  await new Promise((resolve, reject) => { app.once('spawn', resolve); app.once('error', reject); });
  if (autoDebugPort) debugPort = await wait(async () => Number((await fs.readFile(portFile, 'utf8')).split(/\r?\n/, 1)[0]), 'Electron allocated debug port', summaryOutputFiles ? 25000 : 12000);
  const target = await wait(async () => (await targets()).find(item => item.type === 'page' && item.url.startsWith('file:')), 'Electron main target', autoDebugPort ? 75000 : 30000);
  ws = await attach(target);
  page = connect(ws);
  await wait(() => evaluate(`Boolean(document.querySelector(${quote(input)})) && document.querySelectorAll('[data-project-id]').length === 2`), 'Workbench with two projects');
  assert.equal(await state('version'), version);
}

async function stop() {
  if (app?.exitCode === null && app.signalCode === null) {
    if (page) await page.evaluate('window.scodex.quitApp()').catch(() => {});
    try { await wait(() => app.exitCode !== null || app.signalCode !== null, 'Isolated candidate exit', 12000); }
    catch (error) { app.kill(); await wait(() => app.exitCode !== null || app.signalCode !== null, 'Candidate terminated', 5000); throw error; }
  }
  ws?.close(); ws = null; page = null;
}

async function mouseClick(selector, text, target = page) {
  const box = await target.evaluate(`(() => {
    const item = [...document.querySelectorAll(${quote(selector)})].find(element => ${text === undefined ? 'true' : `element.textContent.trim() === ${quote(text)}`});
    if (!item || item.disabled || !item.getClientRects().length) return null;
    item.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const { x, y, width, height } = item.getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  })()`);
  assert.ok(box, `UI control unavailable: ${selector} ${text ?? ''}`);
  for (const type of ['mousePressed', 'mouseReleased']) await target.command('Input.dispatchMouseEvent', { ...box, type, button: 'left', clickCount: 1 });
}

async function press(key, modifiers = 0, text) {
  const special = { Escape: 27, Home: 36, End: 35, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Enter: 13, Tab: 9, PageUp: 33, PageDown: 34, '/': 191, '[': 219, '{': 219, ']': 221, '}': 221 };
  const virtual = special[key] || (/^F\d+$/.test(key) ? 111 + Number(key.slice(1)) : key.toUpperCase().charCodeAt(0));
  const code = /^\d$/.test(key) ? `Digit${key}` : /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : ({ '[':'BracketLeft', '{':'BracketLeft', ']':'BracketRight', '}':'BracketRight' })[key] || key;
  for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', { type, key, code, modifiers, windowsVirtualKeyCode: virtual, nativeVirtualKeyCode: virtual, ...(type === 'keyDown' && text !== undefined ? { text } : {}) });
}

async function openShortcutSettings() {
  await mouseClick('.settings-activity');
  await wait(() => visible('.settings-category'), 'Settings category visible');
  if (!await evaluate(`Boolean(document.querySelector(${quote(mode)}))`)) await mouseClick('.settings-category', '键盘快捷键');
  await wait(() => evaluate(`Boolean(document.querySelector(${quote(mode)}))`), 'Keyboard shortcuts visible');
}

async function changeMode(value) {
  const before = await readValue(mode);
  assert.notEqual(before, value);
  await focus(mode);
  await press(value === 'chats' ? 'End' : 'Home');
  await wait(async () => await readValue(mode) === value && (await saved()).numberShortcutMode === value, 'Selected number mapping saved');
}

const visibleRows = () => evaluate('[...document.querySelectorAll(".settings-detail .settings-row-copy strong")].map(element => element.textContent).filter(text => text !== "数字快捷键")');

async function checkSearch() {
  assert.equal(await readValue(mode), 'tabs');
  assert.equal((await state('preferences')).shortcuts.files, 'Ctrl+3');
  await focus(search);
  await page.command('Input.insertText', { text: '打开文件面板' });
  await wait(async () => (await visibleRows()).join() === '打开文件面板', 'Text search filters by action name');
  await mouseClick(capture);
  assert.equal(await evaluate(`document.activeElement === document.querySelector(${quote(search)})`), true);
  await press('k', 2);
  await wait(async () => await readValue(search) === 'Ctrl+K' && (await visibleRows()).join() === '新建对话', 'Chord filters by exact key');
  assert.equal(await evaluate('document.querySelector(".settings-detail-heading h1")?.textContent'), '键盘快捷键');
  assert.equal((await storedChats()).conversations.length, 6);
  assert.equal((await saved()).shortcuts.files, 'Ctrl+3');
  await press('Escape');
  assert.equal(await evaluate(`document.querySelector(${quote(capture)}).getAttribute('aria-pressed')`), 'false');
  assert.equal(await readValue(search), '');
  await focus(search);
  await page.command('Input.insertText', { text: '打开文件面板' });
  await mouseClick('.settings-detail .shortcut-field .secondary-button', '修改');
  await press('k', 2);
  await wait(() => evaluate('document.querySelector(".settings-detail [role=alert]")?.textContent.includes("新建对话")'), 'Duplicate binding rejected');
  assert.equal((await saved()).shortcuts.files, 'Ctrl+3');
  record('按名称或组合键搜索，避免触发动作并保护现有绑定', { matched: '新建对话', searched: 'Ctrl+K', preserved: 'Ctrl+3' });
}

async function selectChat(key, modifiers, id, draft) {
  await focus(input);
  await press(key, modifiers);
  await wait(() => chatSelected(id, draft), `Selected chat ${id} with its original draft`);
}

async function selectTab(key, modifiers, index) {
  await focus(input);
  await press(key, modifiers);
  await wait(() => evaluate(`document.querySelectorAll(${quote(tabs)})[${index}] === document.querySelector(${quote(activeTab)})`), `Selected workbench tab ${index + 1}`);
}

async function addWebTab() {
  await mouseClick('button[aria-label="新建标签页"]');
  await wait(() => evaluate(`document.querySelectorAll(${quote(tabs)}).length === 2`), 'Two web tabs');
}

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function main() {
  const testRoot = await fs.realpath(process.env.SCODEX_SHORTCUT_OUTPUT_ROOT || round);
  const runName = questionNotifications ? 'question-notifications' : completionNotifications ? 'completion-notifications' : permissionNotifications ? 'permission-notifications' : composerEditions ? 'composer-edits' : composerStyle ? 'composer-style' : memoryWebSearch ? 'memory-web-search' : memoryLearning ? 'memory-learning' : preferencesParity ? 'preferences-parity' : helpTraceAutoStop ? 'help-trace-auto-stop' : helpTraceOnly ? 'help-trace' : helpMenuOnly ? 'help-menu' : summaryOutputFiles ? 'summary-output-files' : summaryOutputOnly ? 'summary-output' : browserMenuOnly ? 'browser-menu' : chatSummaryOnly ? 'chat-summary' : chatTabsWebOnly ? 'chat-tabs-web' : chatTabsOnly ? 'chat-tabs' : navigationPanelBindings ? 'navigation-panel-bindings' : navigationPanelWithTabs ? 'navigation-panel-tabs' : navigationPanelOnly ? 'navigation-panel' : contentViewOnly ? 'content-view' : historyOnly ? 'web-history' : webCommands ? 'browser-commands' : webOnly ? 'native' : commandSettings ? 'commands' : 'settings';
  output = await fs.mkdtemp(path.join(testRoot, `shortcut-navigation-${closeConfirmationTests ? 'close-confirmation' : runName}-ui-`));
  console.log(`RESULT ${output}`);
  fixture = await fs.mkdtemp(path.join(output, 'fixture-'));
  profile = path.join(fixture, 'profile');
  await fs.mkdir(profile);
  const newer = '2026-11-18T12:00:00.000Z';
  const older = '2026-11-18T11:00:00.000Z';
  const projects = [ ['alpha', '项目甲'], ['beta', '项目乙'] ].map(([id, name]) => ({ id, name, path: path.join(fixture, id), createdAt: older, updatedAt: newer }));
  await Promise.all(projects.map(project => fs.mkdir(project.path)));
  const conversation = (id, projectId, title, draft, extra = {}) => ({ id, projectId, title, draft, messages: [], createdAt: older, updatedAt: newer, ...extra });
  const conversations = [
    conversation('a-recent', 'alpha', '甲最近', '甲最近草稿'),
    conversation('a-pinned', 'alpha', '甲置顶', '甲置顶草稿', { pinned: true, updatedAt: older }),
    conversation('b-recent', 'beta', '乙最近', '乙最近草稿', contentViewOnly ? {
      messages: [{ id: 'b-history-message', role: 'user', content: '第二项目已有历史', createdAt: older }],
    } : {}),
    conversation('b-pinned', 'beta', '乙置顶', '乙置顶草稿', { pinned: true, updatedAt: older }),
    conversation('a-archived', 'alpha', '甲归档', '甲归档草稿', { archivedAt: newer }),
    conversation('outside', '', '独立置顶', '独立草稿', { pinned: true }),
  ];
  if (composerEditions) {
    Object.assign(conversations.find(chat => chat.id === 'a-recent'), { queuePaused: true,
      queuedMessages: [{ id: 'style-queued', text: composerQueueDraft, model: composerModel, scopeProjectId: 'alpha', workspaceRoot: projects[0].path }] });
    conversations.find(chat => chat.id === 'b-recent').messages = [
      { id: 'style-user', role: 'user', content: composerPublished, createdAt: older },
      { id: 'style-reply', role: 'assistant', content: '原始回复', createdAt: newer },
    ];
  }
  if (chatSummaryOnly) {
    const source = (id, name) => ({ id, role: 'user', content: '来源记录的正文与附件属于同一个项目。\n'.repeat(72),
      attachments: [{ name, mimeType: 'text/plain', size: 7, parsed: true, text: 'fixture', format: 'text' }] });
    const output = (id, title) => ({ id, role: 'assistant', content: '本聊天生成的输出。', operations: [{
      id: id + '-op', name: 'visualize_render', title: '可视化', status: 'succeeded',
      visualization: { id: id + '-artifact', title, html: '<!doctype html><html><body><main>本地验收图表</main></body></html>' },
    }] });
    conversations.find(chat => chat.id === 'a-recent').messages = [
      ...[1, 2, 3, 4].map(index => source(`alpha-source-${index}`, `甲来源-${index}.txt`)), output('alpha-output', '甲项目图表'),
    ];
    conversations.find(chat => chat.id === 'b-recent').messages = [source('beta-source', '乙来源.txt'), output('beta-output', '乙项目图表')];
  }
  await fs.writeFile(path.join(profile, 'settings.json'), quote({ workspaceRoot: projects[0].path, activeProjectId: 'alpha', projects,
    preferences: { browserPanelOpen: !closeConfirmationTests && !notificationTests && !composerStyle && !preferencesParity && !contentViewOnly && !navigationPanelOnly && !chatTabsOnly && !chatSummaryOnly && !summaryOutputOnly && !browserMenuOnly, closeToTray: false, trayEnabled: false, shortcuts: { files: 'Ctrl+3' },
      ...(closeConfirmationRemaining ? { closeConfirmation: 'keyboardOnly' } : {}),
      ...(composerEditions ? { plainTextEditor: false } : {}), ...(notificationTests ? { notificationSound: 'silent', notifyOnComplete: completionNotifications, notifyOnIssues: false } : {}) } }), { flag: 'wx' });
  await fs.writeFile(path.join(profile, 'conversations.json'), quote({ activeId: 'a-recent', conversations }), { flag: 'wx' });
  if (summaryOutputFiles || memoryLearning || permissionNotifications) {
    await fs.mkdir(path.join(fixture, 'home'));
    await fs.writeFile(path.join(fixture, 'home', 'codex-settings.json'), quote({ sandboxMode: 'workspace-write', approvalPolicy: 'on-request', allowLocalBinding: true, webSearch: 'disabled', workspaceDependencies: false,
      ...(memoryWebSearch ? { networkAccess: true, networkDomains: ['bing.com', '*.bing.com'] } : {}) }), { flag: 'wx' });
  }
  if (closeConfirmationTests) await fs.writeFile(path.join(projects[1].path, 'close-fixture.csv'), 'Original cell,Second column\n', { flag: 'wx' });
  await start();
  if (closeConfirmationTests) {
    await checkCloseConfirmation(projects[1].path);
  } else if (questionNotifications) {
    await checkQuestionNotifications();
  } else if (completionNotifications) {
    await checkCompletionNotifications();
  } else if (permissionNotifications) {
    await checkPermissionNotifications();
  } else if (composerStyle) {
    await checkComposerStyle();
  } else if (memoryLearning) {
    await checkMemoryLearning();
  } else if (preferencesParity) {
    await checkPreferencesParity();
  } else if (helpMenuOnly) {
    await checkHelpMenu(projects);
  } else if (summaryOutputFiles) {
    await checkSummaryOutputFiles(projects);
  } else if (summaryOutputOnly) {
    await checkSummaryOutput();
  } else if (browserMenuOnly) {
    await checkBrowserMenu();
  } else if (chatSummaryOnly) {
    await checkChatSummary();
  } else if (chatTabsOnly) {
    await checkChatTabs();
  } else if (navigationPanelOnly) {
    await checkNavigationPanel();
  } else if (contentViewOnly) {
    await checkContentView();
  } else if (webCommands) {
    await checkWebCommands();
  } else if (webOnly || chatTabsWebOnly) {
    await mouseClick('[data-project-id="beta"]');
    await wait(() => chatSelected('b-recent', '乙最近草稿'), 'Second project active');
    await addWebTab();
    await selectTab('1', 2, 0);
    await checkWebFocus(chatTabsWebOnly);
  } else if (commandSettings) {
    await checkCommands();
  } else {
    await checkSettings();
  }
  report.executableSha256 = await digest(executable);
  report.asarSha256 = await digest(path.join(path.dirname(executable), 'resources/app.asar'));
  report.status = '成功';
}

function clickNativeCloseDialog(productTitle, button, message) {
  assert.ok(Number.isSafeInteger(app?.pid));
  const psText = value => "'" + value.replaceAll("'", "''") + "'";
  const script = `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class CloseDialogInput { [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hwnd, uint msg, IntPtr wparam, IntPtr lparam); }'
$root = [Windows.Automation.AutomationElement]::RootElement
$children = [Windows.Automation.TreeScope]::Children
$descendants = [Windows.Automation.TreeScope]::Descendants
$all = [Windows.Automation.Condition]::TrueCondition
$name = [Windows.Automation.AutomationElement]::NameProperty
$dialogName = '退出 ' + ${psText(productTitle)}
$title = [Windows.Automation.PropertyCondition]::new($name,$dialogName)
$byMessage = [Windows.Automation.PropertyCondition]::new($name,${psText(message)})
$byButton = [Windows.Automation.PropertyCondition]::new($name,${psText(button)})
$deadline = [DateTime]::UtcNow.AddSeconds(10)
do {
  foreach ($window in $root.FindAll($children,$all)) {
    if ($window.Current.ProcessId -ne ${app.pid}) { continue }
    $dialog = if ($window.Current.ClassName -eq '#32770' -and $window.Current.Name -eq $dialogName) { $window } else { $window.FindFirst($descendants,$title) }
    if (!$dialog -or $dialog.Current.ClassName -ne '#32770') { continue }
    if (!$dialog.FindFirst($descendants,$byMessage)) { throw 'Unexpected native close confirmation message' }
    $target = $dialog.FindFirst($descendants,$byButton)
    if (!$target -or $target.Current.AutomationId -notmatch '^CommandButton_([0-9]+)$') { throw 'Native dialog button unavailable' }
    $id = [int]$Matches[1]
    if ($dialog.Current.NativeWindowHandle -eq 0) { throw 'Native dialog has no window handle' }
    [CloseDialogInput]::SendMessage([IntPtr]$dialog.Current.NativeWindowHandle,1126,[IntPtr]$id,[IntPtr]::Zero) | Out-Null
    exit 0
  }
  Start-Sleep -Milliseconds 120
} while ([DateTime]::UtcNow -lt $deadline)
throw 'Expected native close confirmation not found for candidate process'`;
  return new Promise((resolve, reject) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, timeout: 15000 }, (error, _out, err) => error ? reject(Error(err.trim() || error.message)) : resolve()));
}

async function checkCloseConfirmation(betaRoot) {
  const selector = 'select[aria-label="关闭窗口前确认"]';
  const menuButton = '[data-app-menu-id="file"]';
  const menuItem = '.app-menu-popover button[role="menuitem"]';
  const productTitle = await evaluate('document.title');
  const question = '确定退出 ' + productTitle + '？';
  const dirtyWarning = '文件、表格或图片仍有未保存修改。退出会放弃这些修改。';
  const open = async () => {
    await mouseClick('.settings-activity');
    await wait(() => visible('.settings-category'), 'Settings available');
    if (!await visible(selector)) await mouseClick('.settings-category', '常规');
    await wait(() => visible(selector), 'Close confirmation select available');
  };
  const pick = async (key, value) => {
    await focus(selector); await press(key);
    await wait(async () => await readValue(selector) === value && (await saved()).closeConfirmation === value, `Confirmation mode persisted: ${value}`);
  };
  const leave = () => mouseClick('button.activity-button[aria-label="主页"]');
  const menuClose = async () => { await mouseClick(menuButton); await mouseClick(menuItem, '关闭窗口Alt+F4'); };
  const expectExit = async (trigger) => {
    const running = app;
    await Promise.race([trigger(), new Promise(resolve => running.once('exit', resolve))]);
    await wait(() => running.exitCode !== null || running.signalCode !== null, 'Candidate exited after close action', 12000);
    assert.equal(running.exitCode, 0);
    await stop();
  };

  await open();
  if (!closeConfirmationRemaining) {
    assert.equal(await readValue(selector), 'busy');
    assert.deepEqual(await evaluate(`[...document.querySelector(${quote(selector)}).options].map(option => option.value)`), ['busy', 'keyboardOnly', 'always']);
    await pick('ArrowDown', 'keyboardOnly');
    await leave();
    await wait(() => chatSelected('a-recent', '甲最近草稿'), 'First project and draft restored after settings');
    await press('b', 10);
    await wait(() => visible('button[aria-label="新建标签页"]'), 'Right tab panel opened');
    await addWebTab();
    await focus('[aria-label="搜索或输入网址"]'); await press('w', 2);
    await wait(() => evaluate(`document.querySelectorAll(${quote(tabs)}).length === 1`), 'Close shortcut removed only a focused tab');
    assert.equal(app.exitCode, null);
    await press('b', 10);
    await wait(async () => !(await saved()).browserPanelOpen, 'Right tab panel closed');
    await mouseClick('[data-app-menu-id="view"]'); await mouseClick(menuItem, '显示/隐藏底部面板');
    const dock = '.workbench-bottom-dock:not([hidden])';
    await wait(() => visible(dock), 'Bottom panel opened');
    await focus(`${dock} button[aria-label="隐藏底部面板"]`); await press('w', 2);
    await wait(async () => !await visible(dock), 'Close shortcut hid the focused bottom panel');
    assert.equal(app.exitCode, null);
    record('新增档和旧档同时显示；关闭快捷键优先处理右侧标签和底部面板', { project: 'alpha', preference: 'keyboardOnly', key: 'Ctrl+W' });

    await focus(input); await press('w', 2);
    await clickNativeCloseDialog(productTitle, '继续编辑', question);
    assert.equal(await readValue(input), '甲最近草稿');
    await expectExit(menuClose);
    await start(); await open();
  } else {
    assert.equal(await readValue(selector), 'keyboardOnly');
    await leave(); await expectExit(menuClose);
    await start(); await open();
  }
  assert.equal(await readValue(selector), 'keyboardOnly');
  assert.equal((await saved()).closeConfirmation, 'keyboardOnly');
  await leave();
  await mouseClick('[data-project-id="beta"]');
  await wait(() => chatSelected('b-recent', '乙最近草稿'), 'Second project draft remains separate after restart');
  if (!closeConfirmationRemaining) {
    await focus(input); await press('w', 2);
    await clickNativeCloseDialog(productTitle, '继续编辑', question);
    record('快捷键弹系统确认并可取消；菜单直接关闭，第二项目重启后仍生效', { projects: ['alpha', 'beta'], key: 'Ctrl+W', ordinary: '文件 > 关闭窗口', restart: true });
  } else {
    record('项目甲的空闲工作台可直接从文件菜单关闭；重启后项目乙恢复原选项和草稿', { projects: ['alpha', 'beta'], preference: 'keyboardOnly', restart: true });
  }

  const file = path.join(betaRoot, 'close-fixture.csv');
  const entry = '[role="treeitem"][title="close-fixture.csv"]';
  const editor = '.spreadsheet input[aria-label="A1"]';
  await press('3', 2);
  await wait(() => visible(entry), 'Second project CSV listed');
  await mouseClick(entry);
  await wait(async () => await readValue(editor) === 'Original cell', 'Built-in spreadsheet loaded the project file');
  await focus(editor); await press('a', 2); await page.command('Input.insertText', { text: 'Unsaved close fixture' });
  await wait(() => visible('.table-dimensions .dirty-dot'), 'Spreadsheet is dirty');
  await menuClose();
  await clickNativeCloseDialog(productTitle, '继续编辑', dirtyWarning);
  assert.equal(await readValue(editor), 'Unsaved close fixture');
  assert.equal(await fs.readFile(file, 'utf8'), 'Original cell,Second column\n');
  await focus(editor); await press('w', 2);
  await clickNativeCloseDialog(productTitle, '退出', dirtyWarning);
  await expectExit(() => Promise.resolve());
  assert.equal(await fs.readFile(file, 'utf8'), 'Original cell,Second column\n');
  record('普通关闭与快捷键均保留未保存文件保护；取消保留编辑，确认退出未写入 CSV', { project: 'beta', nativeDialog: true });

  await start(); await open(); await pick('End', 'always'); await leave();
  await menuClose(); await clickNativeCloseDialog(productTitle, '继续编辑', question);
  await open(); await pick('Home', 'busy'); await leave();
  await focus(input); await expectExit(() => press('w', 2));
  await start(); await open();
  assert.equal(await readValue(selector), 'busy');
  await leave(); await expectExit(menuClose);
  const library = await storedChats();
  assert.equal(library.conversations.find(chat => chat.id === 'a-recent').draft, '甲最近草稿');
  assert.equal(library.conversations.find(chat => chat.id === 'b-recent').draft, '乙最近草稿');
  record('原每次关闭和有未完成工作两档继续生效，恢复旧档后重启回读，两项目草稿保持', { settings: ['always', 'busy'], restarts: 2 });
}

async function checkChatSummary() {
  const panel = '.chat-summary-panel';
  const pin = '.chat-summary-toggle';
  const summarySwitch = '[role="switch"][aria-label="固定聊天摘要面板"]';
  const summaryEntries = () => evaluate(`[...document.querySelectorAll('${panel} li button')].map(node => node.textContent.trim())`);
  const pinned = async value => await visible(panel) === value && await evaluate(`document.querySelector('${pin}')?.getAttribute('aria-pressed')`) === String(value);
  const settings = async () => {
    await mouseClick('.settings-activity');
    await wait(() => visible('.settings-category'), 'Settings loaded');
    await mouseClick('.settings-category', '工作台与标签');
    await wait(() => visible(summarySwitch), 'Summary preference visible in workspace settings');
  };
  const locate = id => evaluate(`(() => { const scroll = document.querySelector('.conversation-scroll');
    const item = [...scroll.querySelectorAll('[data-message-id]')].find(node => node.dataset.messageId === ${quote(id)});
    const bounds = scroll.getBoundingClientRect(), rect = item.getBoundingClientRect();
    return document.activeElement === scroll && rect.top >= bounds.top - 2 && rect.top < bounds.bottom - 40; })()`);

  await wait(() => pinned(false), 'Old profile keeps chat summary unpinned');
  await mouseClick('.app-menu-trigger[data-app-menu-id="view"]');
  await mouseClick('.app-menu-popover [role="menuitem"] > span', '切换摘要面板固定状态');
  await wait(async () => await pinned(true) && (await saved()).chatSummaryPinned === true, 'View menu pins the summary and writes the preference');
  assert.deepEqual(await summaryEntries(), ['甲项目图表', '甲来源-4.txt', '甲来源-3.txt', '甲来源-2.txt']);
  await mouseClick('.chat-summary-more', '查看全部');
  assert.deepEqual(await summaryEntries(), ['甲项目图表', '甲来源-4.txt', '甲来源-3.txt', '甲来源-2.txt', '甲来源-1.txt']);
  await mouseClick(`${panel} li button`, '甲来源-1.txt');
  await wait(() => locate('alpha-source-1'), 'Oldest source leads to the original message');
  await mouseClick(`${panel} li button`, '甲项目图表');
  await wait(() => locate('alpha-output'), 'Output leads to its conversation message');
  record('视图菜单固定摘要并写盘；来源和输出定位到原消息', { project:'alpha', visibleLimit:3, persisted:true });

  await mouseClick('[data-project-id="beta"]');
  await wait(() => chatSelected('b-recent', '乙最近草稿'), 'Beta chat active');
  assert.deepEqual(await summaryEntries(), ['乙项目图表', '乙来源.txt']);
  await mouseClick('[aria-label="打开第三工作台"]');
  await wait(() => visible('.browser-pane:not([hidden])'), 'Tabs visible beside the summary');
  await page.command('Emulation.setDeviceMetricsOverride', { width: 976, height:660, deviceScaleFactor:1, mobile:false });
  await wait(() => evaluate(`(() => { const a=document.querySelector('${panel}').getBoundingClientRect(), main=document.querySelector('.main-panel').getBoundingClientRect(); const buttons=[...document.querySelectorAll('.task-topbar .topbar-actions button, .task-topbar .topbar-actions summary')].filter(node=>!node.closest('${panel}') && node.getClientRects().length); return innerWidth === 976 && a.left >= main.left && a.right <= main.right && a.bottom <= innerHeight && buttons.every(node=>node.getBoundingClientRect().right <= main.right); })()`), 'Summary and toolbar fit the small split view');
  await page.command('Emulation.clearDeviceMetricsOverride');
  await wait(() => evaluate('innerWidth > 976'), 'Desktop viewport restored');
  await mouseClick('[aria-label="隐藏第三工作台"]');
  await wait(() => pinned(true), 'Summary still pinned after hiding tabs');

  const sourcePath = path.join(fixture, '乙新来源.txt');
  await fs.writeFile(sourcePath, '本机测试来源', { flag: 'wx' });
  let chooser;
  const onChooser = ({ data }) => { const event = JSON.parse(data); if (event.method === 'Page.fileChooserOpened') chooser = event.params?.backendNodeId; };
  ws.addEventListener('message', onChooser);
  try {
    await page.command('Page.enable');
    await page.command('Page.setInterceptFileChooserDialog', { enabled: true });
    await mouseClick(`${panel} [aria-label="添加来源"]`);
    await wait(() => chooser, 'Add source opens the existing file chooser');
    await page.command('DOM.setFileInputFiles', { files: [sourcePath], backendNodeId: chooser });
    await wait(() => evaluate(`document.querySelector('.composer-attachment-list')?.textContent.includes('乙新来源.txt')`), 'New source appears in the current composer');
  } finally { ws.removeEventListener('message', onChooser); await page.command('Page.setInterceptFileChooserDialog', { enabled: false }); }
  record('切换项目只显示该项目的输出和来源；添加来源进入当前草稿', { projects:['alpha','beta'], viewport:[976,660], fileChooser:'CDP intercepted native picker' });

  await stop(); await start();
  await wait(async () => await chatSelected('b-recent','乙最近草稿') && await pinned(true), 'Pinned summary restored after reopening');
  assert.deepEqual(await summaryEntries(), ['乙项目图表', '乙来源.txt']);
  await settings();
  assert.equal(await evaluate(`document.querySelector(${quote(summarySwitch)}).getAttribute('aria-checked')`), 'true');
  await mouseClick(summarySwitch);
  await wait(async () => (await saved()).chatSummaryPinned === false, 'Settings can unpin the panel');
  await mouseClick('.activity-button[aria-label="主页"]');
  await wait(() => pinned(false), 'Unpinning removes the panel');
  await mouseClick(pin);
  await wait(async () => await visible(panel) && (await saved()).chatSummaryPinned === false, 'Toolbar opens a transient summary without changing the pin preference');
  await mouseClick(pin);
  await wait(() => pinned(false), 'Toolbar closes the summary preview');
  await stop(); await start();
  await wait(async () => await chatSelected('b-recent','乙最近草稿') && await pinned(false), 'Unpinned summary remains closed after reopening');
  assert.equal((await saved()).shortcuts.files, 'Ctrl+3');
  assert.equal((await storedChats()).conversations.find(chat=>chat.id==='a-recent').draft, '甲最近草稿');
  record('固定状态在重启后恢复；聊天顶栏预览不改变固定设置', { projects:['alpha','beta'], restarts:2, priorShortcutPreserved:true });
}

async function checkSummaryOutput() {
  const row = '.chat-summary-create-row';
  const plus = '.chat-summary-panel button[aria-label="添加输出"]';
  const menu = '.chat-summary-create-menu';
  const items = `${menu} [role="menuitem"]`;
  const field = 'textarea[aria-label="页面正文"]';
  const hint = '.composer-output-target strong';
  const closePage = 'button[aria-label="关闭标签 页面"]';
  const draftOf = async id => (await storedChats()).conversations.find(chat => chat.id === id);
  const focused = selector => evaluate(`document.activeElement === document.querySelector(${quote(selector)})`);
  const textOf = selector => evaluate(`document.querySelector(${quote(selector)})?.textContent`);
  const choose = async (label, trigger = plus) => {
    await mouseClick(trigger);
    await wait(() => visible(menu), `Creation menu for ${label}`);
    await mouseClick(items, label);
  };
  const chosen = async (id, kind, label, file, prefix) => {
    await wait(async () => await focused(input) && await textOf(hint) === '创建' + label && (await draftOf(id)).draftOutputKind === kind, `Selected ${label} stored and focused`);
    const draft = await readValue(input);
    assert.ok(draft.startsWith(prefix + '\n\n') && draft.includes(file));
    assert.ok(!await visible(menu));
    assert.equal((await draftOf(id)).draft, draft);
    return draft;
  };
  await mouseClick('.app-menu-trigger[data-app-menu-id="view"]');
  await mouseClick('.app-menu-popover [role="menuitem"] > span', '切换摘要面板固定状态');
  await wait(() => visible(row), 'Empty summary creation row');
  await mouseClick(row);
  await wait(() => focused(items), 'First menu action receives focus');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll(${quote(items)})].map(item => item.textContent)`), ['文档', '演示文稿', '电子表格', '站点', '页面']);
  await press('Escape');
  await wait(async () => !await visible(menu) && await focused(row), 'Escape returns to the opening row');
  await choose('文档', row);
  await chosen('a-recent', 'document', '文档', '.docx', '甲最近草稿');
  await mouseClick(plus);
  await wait(() => focused(items), 'Plus opens the same menu');
  await press('ArrowDown');
  await press('Enter', 0, '\r');
  const alphaDraft = await chosen('a-recent', 'presentation', '演示文稿', '.pptx', '甲最近草稿');
  assert.ok(!alphaDraft.includes('.docx'));
  record('行入口和加号共用菜单，键盘可选文档类型并保留原草稿', { project: 'alpha', types: ['document', 'presentation'], keyboard: ['Escape', 'ArrowDown', 'Enter'] });

  await choose('页面');
  await wait(() => focused(field), 'New blank page opens beside the conversation');
  assert.equal(await readValue(field), '');
  await page.command('Input.insertText', { text: '甲的页面正文' });
  await wait(async () => (await draftOf('a-recent')).summaryPage === '甲的页面正文', 'Alpha page is written to history');
  await mouseClick(closePage);
  await wait(async () => !await visible(field) && (await draftOf('a-recent')).summaryPageOpen === false, 'Closing a tab keeps its page text');
  await choose('页面');
  await wait(async () => await focused(field) && await readValue(field) === '甲的页面正文', 'Opening a page again preserves alpha text');
  await mouseClick('[data-project-id="beta"]');
  await wait(() => chatSelected('b-recent', '乙最近草稿'), 'Second project retains its own draft');
  assert.ok(!await visible(field) && !await visible(hint));
  await choose('电子表格');
  await chosen('b-recent', 'spreadsheet', '电子表格', '.xlsx', '乙最近草稿');
  await choose('站点');
  const betaDraft = await chosen('b-recent', 'site', '站点', '可本地预览', '乙最近草稿');
  assert.ok(!betaDraft.includes('.xlsx'));
  await choose('页面');
  await wait(() => focused(field), 'Beta page opens');
  assert.equal(await readValue(field), '');
  await page.command('Input.insertText', { text: '乙的页面正文' });
  await wait(async () => (await draftOf('b-recent')).summaryPage === '乙的页面正文', 'Beta page is written to history');
  record('电子表格和站点意图、草稿与页面正文按聊天保存；关闭页签保留正文', { projects: ['alpha', 'beta'], types: ['spreadsheet', 'site', 'page'] });

  await stop(); await start();
  await wait(async () => await chatSelected('b-recent', betaDraft) && await readValue(field) === '乙的页面正文' && await textOf(hint) === '创建站点', 'Beta page and creation intent restored after restart');
  await mouseClick('[data-project-id="alpha"]');
  await wait(async () => await chatSelected('a-recent', alphaDraft) && await readValue(field) === '甲的页面正文' && await textOf(hint) === '创建演示文稿', 'Alpha page and creation intent restored after switching');
  assert.equal((await draftOf('a-recent')).messages.length + (await draftOf('b-recent')).messages.length, 0, 'Creation does not send a message');
  await mouseClick('button[aria-label="收起标签工作台"]');
  await wait(() => evaluate(`document.querySelector('.browser-pane')?.hidden === true`), 'Hide tabs to test the narrow chat');
  await page.command('Emulation.setDeviceMetricsOverride', { width: 550, height: 460, deviceScaleFactor: 1, mobile: false });
  await mouseClick(plus);
  await wait(() => visible(menu), 'Creation menu at narrow viewport');
  assert.ok(await evaluate(`(() => { const panel = document.querySelector('.chat-summary-panel'), r = panel.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && panel.scrollWidth <= panel.clientWidth; })()`));
  await press('Escape');
  await wait(() => focused(plus), 'Escape restores plus focus at narrow viewport');
  record('重启恢复双项目的创建意图和页面；窄窗菜单不横向溢出', { projects: ['alpha', 'beta'], viewport: [550, 460], restarts: 1, sentMessages: 0 });
}

async function checkSummaryOutputFiles(projects) {
  const zip = require('jszip');
  const { CRITERIA } = require('../electron/model-review.cjs');
  const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');
  const approval = '.agent-approval-actions button.primary-button';
  const send = '[aria-label="发送消息"]';
  const stopButton = '[aria-label="停止生成"]';
  const menu = '.chat-summary-create-menu';
  const plus = '.chat-summary-panel button[aria-label="添加输出"]';
  const model = 'summary-output-fixture';
  const activate = async selector => {
    await wait(() => visible(selector), 'Ready: ' + selector);
    assert.ok(await evaluate(`(() => { const control = document.querySelector(${quote(selector)}); if (!control || control.disabled) return false; control.click(); return true; })()`), 'Activated: ' + selector);
  };
  const cases = [
    { project: 'beta', label: '站点', file: 'summary.html', mode: 'code', tool: 'write_file', read: 'read_file', marker: '乙的站点' },
    { project: 'alpha', label: '文档', file: 'summary.docx', mode: 'office', tool: 'artifact_write', read: 'artifact_read', marker: '甲的文档', entry: 'word/document.xml' },
    { project: 'beta', label: '演示文稿', file: 'summary.pptx', mode: 'office', tool: 'artifact_write', read: 'artifact_read', marker: '乙的演示', entry: 'ppt/slides/slide1.xml' },
    { project: 'alpha', label: '电子表格', file: 'summary.xlsx', mode: 'office', tool: 'spreadsheet_edit', read: 'spreadsheet_read', marker: '甲的表格', entry: 'xl/sharedStrings.xml' },
  ];
  const site = cases.find(item => item.mode === 'code');
  const siteProject = projects.find(project => project.id === site.project);
  const verificationFile = 'verify-summary-site.test.cjs';
  // The workspace sandbox grants the fixture directory. Node can launch the test without resolving the drive root.
  const verificationCommand = 'node --preserve-symlinks-main --test ' + verificationFile;
  await fs.writeFile(path.join(siteProject.path, verificationFile), [
    "const { test } = require('node:test');",
    "const assert = require('node:assert/strict');",
    "const fs = require('node:fs');",
    "test('generated page has the expected title and heading', () => {",
    "  const html = fs.readFileSync(" + quote(site.file) + ", 'utf8');",
    "  assert.ok(html.includes(" + quote('<title>' + site.marker + '</title>') + "));",
    "  assert.ok(html.includes(" + quote('<h1>' + site.marker + '</h1>') + "));",
    "});",
  ].join('\n'), { flag: 'wx' });
  let active, fixtureError;
  const completionFor = item => `已生成并核对 ${item.file}。`;
  const messageText = message => typeof message?.content === 'string' ? message.content
    : (message?.content || []).filter(part => part.type === 'text').map(part => part.text).join('\n');
  const stream = (res, delta) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
    res.end(`data: ${quote({ choices: [{ delta }] })}\n\ndata: ${quote({ choices: [{ delta: {}, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
  };
  const call = (res, name, args) => stream(res, { tool_calls: [{ index: 0, id: ['summary', active.project, ++active.calls].join('_'), type: 'function', function: { name, arguments: quote(args) } }] });
  server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/v1/models') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(quote({ data: [{ id: model }] })); return; }
      if (!active || req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        assert.ok(length < 2_000_000, 'Fixture model request too large');
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks));
      const system = body.messages.filter(message => message.role === 'system').map(messageText).join(' ');
      const names = (body.tools || []).map(tool => tool.function.name);
      const plan = '在当前项目生成并回读 ' + active.file + '，正文包含 ' + active.marker + '。';
      if (system.includes('平等、独立处理同一任务')) {
        assert.ok(!names.includes(active.tool) && !names.includes('register_implementation_plan'), 'Candidate must be read only');
        active.candidate = true;
        return stream(res, { content: plan });
      }
      if (system.includes('只读复审自己原始方案')) {
        assert.deepEqual(names, []);
        const review = JSON.parse(body.messages.at(-1).content);
        assert.equal(review.reviewer, 'main');
        assert.deepEqual(review.files.map(file => file.path), [active.file]);
        const project = projects.find(project => project.id === active.project);
        const bytes = await fs.readFile(path.join(project.path, active.file));
        const [file] = review.files;
        assert.equal(file.afterHash, createHash('sha256').update(bytes).digest('hex'));
        if (active.entry) {
          assert.equal(file.diffFormat, 'ooxml-parts');
          const part = JSON.parse(file.diff).find(part => part.part === active.entry);
          assert.ok(part?.after.includes(active.marker), 'Review receives the actual document part');
        } else assert.ok(file.diff.includes(active.marker), 'Review receives actual text');
        active.reviewed = true;
        return stream(res, { content: quote({ scores: Object.fromEntries(Object.keys(CRITERIA).map(key => [key, 10])), summary: '已核对项目内的实际文件和正文。', findings: [] }) });
      }
      const user = body.messages.findLastIndex(message => message.role === 'user' && messageText(message).includes(active.label));
      assert.ok(active.candidate && user >= 0, 'Actual prompt and candidate reached the writer');
      const results = body.messages.slice(user + 1).filter(message => message.role === 'tool').map(message => JSON.parse(message.content));
      assert.ok(results.every(result => result.ok === true), quote(results.map(result => result.error || result.ok)));
      assert.ok(names.includes(active.tool) && names.includes(active.read), 'Expected ' + active.tool + ' and ' + active.read + ' for ' + active.label + '; available: ' + (names.join(', ') || '(none)') + '; prior results: ' + results.length + '; scored: ' + system.includes('评分未达到实施门槛'));
      if (results.length === 0) return call(res, 'register_implementation_plan', { fragments: [{ id: 'summary-output', owner: 'main', title: '生成并核对', source: plan, files: [active.file] }] });
      if (results.length === 2) return call(res, active.read, { path: active.file, ...(active.read === 'spreadsheet_read' ? { range: 'A1:A1' } : {}) });
      if (results.length >= 3) {
        assert.ok(quote(results[2]).includes(active.marker), 'The tool read back the actual content');
        if (active === site) {
          if (results.length === 3) return call(res, 'run_command', {
            command: verificationCommand, cwd: '.', timeout_ms: 10_000, plan_fragment: 'summary-output',
          });
          assert.equal(results[3].exitCode, 0, 'Site verification command exits successfully');
        }
        active.resultReceived = true;
        return stream(res, { content: completionFor(active) });
      }
      const args = { path: active.file, expected_hash: 'new' };
      if (active.tool === 'artifact_write') args.spec = { title: active.marker, sections: [{ heading: active.marker, paragraphs: [active.marker] }] };
      else if (active.tool === 'spreadsheet_edit') args.operations = [{ type: 'set_cells', cells: [{ address: 'A1', value: active.marker }] }];
      else args.content = `<!doctype html><meta charset="utf-8"><title>${active.marker}</title><h1>${active.marker}</h1>`;
      return call(res, active.tool, args);
    } catch (error) { fixtureError ||= error; if (!res.headersSent) res.writeHead(500); res.end(); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const connection = { name: '隔离输出验收', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model, models: [model], toolProtocol: 'native', apiKey: 'fixture-only', retryLimit: 0, independentPreferenceVersion: 1,
    multiModelEnabled: true, collaborationMode: 'candidates', subagentRouteEnabled: true,
    subagentModel: model, subagentCredentialMode: 'main',
    ...Object.fromEntries(MODEL_MODES.map(mode => [modeField(mode.id, 'independentEnabled'), mode.id === 'main'])) };
  await evaluate(`window.scodex.saveModelConnection(${quote(connection)})`);
  const origin = await evaluate('performance.timeOrigin');
  await page.command('Page.reload');
  await wait(() => evaluate(`performance.timeOrigin !== ${origin} && document.querySelector('select[aria-label="选择模型"]')?.value === ${quote(model)}`), 'Isolated loopback model selected after reload');
  for (const item of cases) {
    active = item;
    item.calls = 0;
    if (await state('activeProjectId') !== item.project) await mouseClick(`[data-project-id="${item.project}"]`);
    const id = item.project === 'alpha' ? 'a-recent' : 'b-recent';
    const selected = `[data-project-chat-id="${id}"][aria-current="true"]`;
    await wait(async () => await state('activeProjectId') === item.project && (await storedChats()).activeId === id && await visible(selected), 'Project and its chat available');
    if (!await visible(plus)) await activate('.chat-summary-toggle');
    await wait(() => visible(plus + ':enabled'), 'Output creation is enabled');
    const row = '.chat-summary-create-row:enabled';
    if (!await visible(menu)) await activate(await visible(row) ? row : plus + ':enabled');
    await wait(() => visible(menu), `Create ${item.label}`);
    await mouseClick(`${menu} [role="menuitem"]`, item.label);
    await wait(() => evaluate(`document.activeElement === document.querySelector(${quote(input)}) && document.querySelector(${quote(input)}).value.includes(${quote(item.label)})`), 'Actual draft prepared');
    await mouseClick(send);
    const promptCheck = async () => {
      if (fixtureError) return { error: fixtureError };
      if (await visible(approval)) return { approval: true };
      const lib = await storedChats();
      if (lib.activeId !== id) return null;
      const chat = lib.conversations.find(c => c.id === id);
      const last = chat?.messages.at(-1);
      const user = chat?.messages.findLast(message => message.role === 'user');
      if (!user?.content.includes(item.label) || last?.role !== 'assistant' || await visible(stopButton)) return null;
      if (last.error) return { error: new Error(String(last.error)) };
      return item.resultReceived && last.content.includes(completionFor(item)) ? { chat } : null;
    };
    let outcome = await wait(promptCheck, `Output tool starts: ${item.label}`, 18000);
    if (outcome.approval) {
      const approvalText = () => evaluate("document.querySelector('.agent-approval')?.textContent || ''");
      const confirm = async target => {
        const current = await approvalText();
        assert.ok(current.includes(target), 'Approval is for the current project fixture');
        await mouseClick(approval);
        await wait(async () => await approvalText() !== current, 'Current tool approval is resolved');
        return wait(promptCheck, `Output tool verified: ${item.label}`, 20000);
      };
      const firstApproval = await approvalText();
      outcome = await confirm(firstApproval.includes(item.file) ? item.file : verificationCommand);
      if (outcome.approval && item === site) outcome = await confirm(verificationCommand);
    }
    if (outcome.error) throw outcome.error;
    assert.equal(item.reviewed, true, 'Actual ownership review finished');
    assert.equal(outcome.chat.projectId, item.project);
    assert.equal(outcome.chat.messages.findLast(message => message.role === 'user').mode, item.mode);
    assert.equal(outcome.chat.draftOutputKind, undefined);
    const project = projects.find(project => project.id === item.project);
    const other = projects.find(project => project.id !== item.project);
    const bytes = await fs.readFile(path.join(project.path, item.file));
    assert.ok(bytes.length > 0);
    const content = item.entry ? await (await zip.loadAsync(bytes)).file(item.entry).async('string') : bytes.toString('utf8');
    assert.ok(content.includes(item.marker));
    await assert.rejects(fs.access(path.join(other.path, item.file)), { code: 'ENOENT' });
    await fs.writeFile(path.join(output, item.file), bytes, { flag: 'wx' });
    record(`${item.label}通过实际程序生成并回读，文件只在发起项目`, {
      project: item.project, file: item.file, bytes: bytes.length, tool: item.tool, mode: item.mode,
      ...(item === site ? { verificationCommand, exitCode: 0 } : {}),
    });
  }
}

async function observeDesktopNotifications() {
  const target = await wait(async () => (await (await fetch(`http://127.0.0.1:${inspectPort}/json/list`)).json()).find(item => item.type === 'node'), 'Isolated main debug endpoint');
  const socket = await attach(target);
  const main = connect(socket);
  try {
    assert.equal(await main.evaluate('process.pid'), app.pid);
    const exposed = await main.evaluate(`(() => {
      const api = process.getBuiltinModule('module').createRequire(process.resourcesPath + '/app.asar/package.json')('electron');
      const window = api.BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('file:'));
      const original = api.Notification.prototype.show;
      const observed = [], handles = [];
      api.Notification.prototype.show = function (...args) {
        const item = { body: this.body, silent: this.silent, shown: false };
        observed.push(item); handles.push(this);
        this.once('show', () => { item.shown = true; });
        this.once('failed', (event, error) => { item.error = String(error || event?.error || 'native notification failed'); });
        return original.apply(this, args);
      };
      globalThis.__desktopNoticeTest = {
        minimize: () => window.minimize(), focus: () => { window.show(); window.focus(); },
        focused: () => window.isFocused(), minimized: () => window.isMinimized(), observed,
        miniFocused: () => new URL(api.BrowserWindow.getFocusedWindow()?.webContents.getURL() || 'about:blank').searchParams.get('compact') === '1',
        closeMini: () => api.BrowserWindow.getAllWindows().find(w => new URL(w.webContents.getURL() || 'about:blank').searchParams.get('compact') === '1')?.close(),
        dismiss: () => { for (const item of handles.splice(0)) item.close(); },
      };
      return api.Notification.isSupported();
    })()`);
    assert.equal(exposed, true);
    const control = expression => main.evaluate('globalThis.__desktopNoticeTest.' + expression);
    return { socket, control };
  } catch (error) { socket.close(); throw error; }
}

async function checkCompletionNotifications() {
  const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');
  const model = 'completion-notification-fixture';
  let pending, requests = 0;
  server = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
    req.resume();
    req.once('end', () => {
      if (pending) { res.writeHead(409).end(); return; }
      const content = `本机轮次完成回执 ${++requests}`;
      pending = () => {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
        res.end('data: ' + quote({ choices: [{ delta: { content }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
        return content;
      };
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  await evaluate('window.scodex.saveModelConnection(' + quote({ name: '本机轮次回执', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    model, models: [model], toolProtocol: 'native', apiKey: 'local-fixture', retryLimit: 0, independentPreferenceVersion: 1,
    ...Object.fromEntries(MODEL_MODES.map(mode => [modeField(mode.id, 'independentEnabled'), mode.id === 'main'])) }) + ')');
  const choice = 'select[aria-label="任务完成通知"]';
  const showSettings = async () => {
    if (!await visible('.settings-category')) await mouseClick('.settings-activity');
    await wait(() => visible('.settings-category'), 'Settings ready');
    if (!await visible(choice)) await mouseClick('.settings-category', '常规');
    await wait(() => visible(choice), 'Completion notification setting ready');
  };
  const setMode = async value => {
    await showSettings(); await focus(choice); await press(value === 'always' ? 'End' : 'Home');
    await wait(async () => {
      const prefs = await saved();
      return await readValue(choice) === value && prefs.notifyOnComplete === (value !== 'off') && prefs.notifyOnCompleteWhenFocused === (value === 'always');
    }, 'Notification mode persisted: ' + value);
  };
  const project = async (id, chatId) => {
    if (await visible('.settings-category')) await mouseClick('.app-shell > .activity-rail [aria-label="主页"]');
    await mouseClick(`[data-project-id="${id}"]`);
    await wait(async () => await state('activeProjectId') === id && await visible(`[data-chat-id="${chatId}"]`), 'Selected ' + id);
    await mouseClick(`[data-chat-id="${chatId}"]`);
  };
  let observer;
  const reopen = async () => { observer?.socket.close(); observer = null; await stop(); await start(); observer = await observeDesktopNotifications(); };
  const complete = async (chatId, location, expectNotice) => {
    const { control } = observer;
    const count = await control('observed.length');
    await control('focus()'); await wait(() => control('focused()'), 'Main window in foreground');
    await focus(input); await press('a', 2); await page.command('Input.insertText', { text: `只回复本机验收，场景 ${requests + 1}。` });
    await mouseClick('button[aria-label="发送消息"]');
    const release = await wait(() => pending, 'Completion request reached local endpoint');
    if (location === 'background') {
      await control('minimize()'); await wait(() => control('minimized()'), 'Main window in background');
    } else if (location === 'mini') {
      await mouseClick('.app-menu-trigger[data-app-menu-id="view"]');
      await mouseClick('.app-menu-popover [role="menuitem"] > span', '打开迷你界面');
      await wait(() => control('miniFocused()'), 'Mini is the focused Scodex window');
    }
    pending = null;
    const expected = release();
    await wait(async () => {
      const message = (await storedChats()).conversations.find(item => item.id === chatId).messages.at(-1);
      return message?.content === expected && message.pending !== true;
    }, 'Actual reply saved to ' + chatId);
    if (expectNotice) {
      const received = await wait(async () => {
        const items = await control('observed');
        const notice = items[count];
        if (notice?.error) throw Error(notice.error);
        return notice?.shown ? notice : false;
      }, 'Native completion notice shown', 9000);
      assert.deepEqual(received, { body: '任务已完成。', silent: true, shown: true });
    }
    assert.equal(await control('observed.length'), count + (expectNotice ? 1 : 0));
    if (location === 'background') assert.equal(await control('minimized()'), true);
    if (location === 'mini') await control('closeMini()');
    await control('dismiss()'); await control('focus()');
  };

  try {
    await reopen();
    await showSettings();
    assert.equal(await readValue(choice), 'background');
    assert.deepEqual(await evaluate(`[...document.querySelector(${quote(choice)}).options].map(option => option.textContent)`), ['从不', '仅在未聚焦时', '始终']);
    await project('alpha', 'a-recent');
    await complete('a-recent', 'main', false);
    await complete('a-recent', 'mini', false);
    await complete('a-recent', 'background', true);
    record('旧开启设置继承后台提醒；主窗口和迷你界面聚焦均不显示', { project: 'alpha', nativeShowEvent: true });
    await setMode('always'); await project('alpha', 'a-recent');
    await complete('a-recent', 'main', true);
    record('键盘设为始终即时落盘，前台完成收到原生通知', { project: 'alpha', nativeShowEvent: true });
    await reopen(); await showSettings(); assert.equal(await readValue(choice), 'always');
    await project('beta', 'b-recent'); await complete('b-recent', 'main', true);
    record('重启后在项目乙前台仍收到原生通知', { project: 'beta', nativeShowEvent: true });
    await setMode('off'); await project('beta', 'b-recent'); await complete('b-recent', 'background', false);
    await reopen(); await showSettings(); assert.equal(await readValue(choice), 'off');
    await project('beta', 'b-recent'); await complete('b-recent', 'background', false);
    assert.equal(requests, 7);
    record('从不立即停止后台通知，第二次重启后仍关闭', { project: 'beta', requests, nativeNotices: 0 });
  } finally { observer?.socket.close(); pending?.(); }
}

async function checkQuestionNotifications() {
  const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');
  const pending = new Map(), submitted = new Map();
  const card = '.input-question';
  const noticeToggle = 'button[aria-label="问题通知"]';
  const issueToggle = 'button[aria-label="任务故障通知"]';
  const model = 'question-notification-fixture';
  const option = (label, description) => ({ label, description });
  const stream = (res, delta, stop) => {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    res.end('data: ' + quote({ choices: [{ delta, finish_reason: stop }] }) + '\n\ndata: [DONE]\n\n');
  };
  let fixtureError, observer, child, childSocket;
  server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
    try {
      const data = []; for await (const chunk of req) data.push(chunk);
      const body = JSON.parse(Buffer.concat(data));
      const turn = body.messages.findLastIndex(item => item.role === 'user' && typeof item.content === 'string' && /Q76-[\w-]+/.test(item.content));
      assert.ok(turn >= 0, 'A user turn reached the fixture');
      const key = body.messages[turn].content.match(/Q76-([\w-]+)/)[1], id = `call_${key}`;
      const response = body.messages.slice(turn + 1).find(item => item.role === 'tool');
      if (response) {
        assert.equal(response.tool_call_id, id);
        assert.ok(!submitted.has(key), 'Answers returned exactly once');
        submitted.set(key, JSON.parse(response.content));
        return stream(res, { content: `本机答复回执 ${key}` }, 'stop');
      }
      assert.ok(body.tools.some(tool => tool.function.name === 'request_user_input'), 'Interactive root turn exposes the question tool');
      assert.ok(!pending.has(key));
      const questions = [{ id: 'format', header: '输出形式', question: `需要哪种结果？ ${key}`, options: [option('摘要', '用一段说明要点'), option('清单', '逐条列出')] }];
      if (key === 'multi') questions.push({ id: 'audience', header: '读者', question: '交给谁阅读？', options: [option('团队', '写给同事'), option('个人', '写给自己')] });
      pending.set(key, () => stream(res, { tool_calls: [{ index: 0, id, type: 'function', function: { name: 'request_user_input', arguments: quote({ questions }) } }] }, 'tool_calls'));
    } catch (error) { fixtureError ||= error; if (!res.headersSent) res.writeHead(500); res.end(); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  await evaluate('window.scodex.saveModelConnection(' + quote({ name: '本机提问验收', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model, models: [model], toolProtocol: 'native', apiKey: 'fixture-only', retryLimit: 0, independentPreferenceVersion: 1,
    ...Object.fromEntries(MODEL_MODES.map(mode => [modeField(mode.id, 'independentEnabled'), mode.id === 'main'])) }) + ')');
  await stop(); await start();
  assert.equal(await state('hasCredential'), true);
  const checked = selector => evaluate(`document.querySelector(${quote(selector)})?.getAttribute('aria-checked')`);
  const settings = async () => {
    if (!await visible('.settings-category')) await mouseClick('.settings-activity');
    await wait(() => visible('.settings-category'), 'Settings ready');
    if (!await visible(noticeToggle)) await mouseClick('.settings-category', '常规');
    await wait(() => visible(noticeToggle), 'Question notification setting ready');
    assert.equal(await checked(issueToggle), 'false');
  };
  const setNotice = async value => {
    await settings(); assert.notEqual(await checked(noticeToggle), String(value));
    await mouseClick(noticeToggle);
    await wait(async () => await checked(noticeToggle) === String(value) && (await saved()).notifyOnQuestions === value, 'Question preference saved');
    assert.equal((await saved()).notifyOnIssues, false);
  };
  const select = async (projectId, chatId) => {
    if (await visible('.settings-category')) await mouseClick('.app-shell > .activity-rail [aria-label="主页"]');
    const projectSelector = `[data-project-id="${projectId}"]`;
    const chatSelector = `[data-chat-id="${chatId}"]`;
    const selected = selector => evaluate(`document.querySelector(${quote(selector)})?.getAttribute('aria-current') === 'true'`);
    if (!await selected(projectSelector)) await mouseClick(projectSelector);
    await wait(async () => await selected(projectSelector) && await visible(chatSelector), 'Project ready: ' + projectId);
    if (!await selected(chatSelector)) await mouseClick(chatSelector);
    await wait(async () => await selected(chatSelector) && await visible(input), 'Chat ready: ' + chatId);
  };
  const noticeCount = () => observer.control('observed.length');
  const focusMain = async () => { await observer.control('focus()'); await wait(() => observer.control('focused()'), 'Main window focused'); };
  const reopen = async () => { observer.socket.close(); observer = null; await stop(); await start(); observer = await observeDesktopNotifications(); };
  const ask = async (key, chatId, minimized, expectNotice) => {
    const count = await noticeCount();
    await focusMain();
    await focus(input); await press('a', 2); await page.command('Input.insertText', { text: `请先问我，再给建议。Q76-${key}` });
    await mouseClick('button[aria-label="发送消息"]');
    const respond = await wait(async () => {
      if (fixtureError) throw fixtureError;
      if (pending.has(key)) return pending.get(key);
      const error = await evaluate(`document.querySelector('.assistant-message:last-of-type .message-error')?.textContent || ''`);
      if (error) throw Error(error);
      return null;
    }, 'Request reached local model: ' + key);
    if (minimized) { await observer.control('minimize()'); await wait(() => observer.control('minimized()'), 'Window minimized'); }
    pending.delete(key); respond();
    await wait(() => visible(card), 'Question card rendered: ' + key);
    assert.equal(submitted.has(key), false);
    if (expectNotice) {
      const notice = await wait(async () => {
        const entry = (await observer.control('observed'))[count];
        if (entry?.error) throw Error(entry.error);
        return entry?.shown ? entry : false;
      }, 'Native question notice shown');
      assert.deepEqual(notice, { body: '有对话等待你的回答。', silent: true, shown: true });
    }
    assert.equal(await noticeCount(), count + Number(expectNotice));
    if (minimized) { assert.equal(await observer.control('minimized()'), true); await focusMain(); }
    await observer.control('dismiss()');
    const token = await evaluate(`(() => { const form = document.querySelector(${quote(card)}); return { requestId: form.closest('article').dataset.messageId, questionId: form.querySelector('input').name.slice(0, -2) }; })()`);
    return { ...token, conversationId: chatId };
  };
  const submit = (action, target = page) => mouseClick(`${card} button`, action, target);
  const choose = (label, target = page) => mouseClick(`${card} label strong`, label, target);
  const stored = async token => (await storedChats()).conversations.find(chat => chat.id === token.conversationId)?.messages.find(message => message.id === token.requestId);
  const checkAnswer = async (key, token, answers) => {
    await wait(async () => { if (fixtureError) throw fixtureError; return (await stored(token))?.content === `本机答复回执 ${key}`; }, `Same reply saved to ${token.conversationId}`);
    assert.deepEqual(submitted.get(key), { answers });
    assert.equal((await stored(token)).inputQuestion, undefined);
  };
  const replyThroughMain = input => evaluate(`window.scodex.answerQuestion(${quote(input)})`);
  try {
    observer = await observeDesktopNotifications();
    await settings(); assert.equal(await checked(noticeToggle), 'true');
    await select('alpha', 'a-recent');
    const multi = await ask('multi', 'a-recent', false, false);
    await assert.rejects(() => replyThroughMain({ ...multi, answers: ['摘要'] }), /请回答所有问题/);
    await choose('摘要'); await mouseClick(`${card} fieldset:nth-of-type(2) label strong`, '其他');
    await focus(`${card} textarea`); await page.command('Input.insertText', { text: '项目甲的验收人员' });
    await submit('提交回答');
    await checkAnswer('multi', multi, { format: { answers: ['摘要'] }, audience: { answers: ['项目甲的验收人员'] } });
    await assert.rejects(() => replyThroughMain({ ...multi, answers: ['清单', '团队'] }), /此提问已结束/);
    record('主窗口选择和手填回到同一轮次，拒绝缺项和重复提交，前台不弹通知', { project: 'alpha', questions: 2 });

    await setNotice(false); await select('beta', 'b-recent');
    const skipped = await ask('disabled', 'b-recent', true, false);
    await submit('跳过提问'); await checkAnswer('disabled', skipped, {});
    record('问题通知关闭即时落盘，后台仍可收到答题卡并跳过', { project: 'beta', nativeNotices: 0 });

    await setNotice(true); await select('alpha', 'a-recent');
    const alpha = await ask('detached', 'a-recent', true, true);
    await mouseClick('.app-menu-trigger[data-app-menu-id="view"]');
    await mouseClick('.app-menu-popover [role="menuitem"] > span', '打开迷你界面');
    child = await wait(async () => (await targets()).find(item => item.type === 'page' && /[?&]compact=1/.test(item.url)), 'Mini window ready');
    childSocket = await attach(child);
    const mini = connect(childSocket);
    await wait(() => mini.evaluate(`document.querySelector(${quote(card)})?.textContent.includes('detached')`), 'The original question reached the mini window');
    assert.equal(await mini.evaluate(`(() => { const form = document.querySelector(${quote(card)}); return form.scrollWidth <= form.clientWidth + 1; })()`), true);
    await focusMain(); await select('beta', 'b-recent');
    assert.equal(await visible(card), false);
    const beta = await ask('stopped', 'b-recent', false, false);
    await assert.rejects(() => mini.evaluate(`window.scodexWindow.action(${quote({ ...beta, type: 'answer-question', answers: ['清单'] })})`), /不属于当前聊天/);
    await assert.rejects(() => replyThroughMain({ ...alpha, conversationId: 'b-recent', answers: ['清单'] }), /不属于当前聊天/);
    await choose('清单', mini); await submit('提交回答', mini);
    await checkAnswer('detached', alpha, { format: { answers: ['清单'] } });
    assert.equal(await visible(card), true);
    await focusMain(); await mouseClick('button[aria-label="停止生成"]');
    await wait(async () => !await visible(card) && (await stored(beta))?.cancelled, 'Stopped question removed and cancellation saved');
    await assert.rejects(() => replyThroughMain({ ...beta, answers: ['摘要'] }), /此提问已结束/);
    assert.equal(submitted.has('stopped'), false);
    record('两个项目同时待答，迷你窗口只能答自己的问题，停止释放另一轮等待', { projects: ['alpha', 'beta'], nativeShowEvent: true, compactOverflow: false });
    await fetch(`http://127.0.0.1:${debugPort}/json/close/${child.id}`); childSocket.close(); childSocket = null;

    await reopen(); await settings(); assert.equal(await checked(noticeToggle), 'true');
    await select('beta', 'b-recent'); assert.equal(await visible(card), false);
    const reopened = await ask('reopened', 'b-recent', true, true);
    await submit('跳过提问'); await checkAnswer('reopened', reopened, {});
    await setNotice(false); await reopen(); await settings(); assert.equal(await checked(noticeToggle), 'false');
    await select('alpha', 'a-recent'); assert.equal(await visible(card), false);
    const off = await ask('reopened-off', 'a-recent', true, false);
    await submit('跳过提问'); await checkAnswer('reopened-off', off, {});
    assert.equal(submitted.size, 5);
    record('开启和关闭分别经重启实际生效，没有残留的答题卡', { projects: ['alpha', 'beta'], restarts: 2, structuredResponses: submitted.size });
  } finally { childSocket?.close(); observer?.socket.close(); for (const send of pending.values()) send(); }
}

async function checkPermissionNotifications() {
  const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');
  const { toolAlias } = require('../electron/mcp-runtime.cjs');
  const { createHttpFixture } = require('./mcp-fixture.cjs');
  const mcpLog = path.join(fixture, 'approval-calls.jsonl');
  const mcp = await createHttpFixture({ logFile: mcpLog });
  const model = 'permission-notification-fixture';
  const reply = '本机审批回执';
  let alias, pending, modelError, inspectedSocket;
  const stream = (res, delta, stop) => {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    res.end('data: ' + quote({ choices: [{ delta, finish_reason: stop }] }) + '\n\ndata: [DONE]\n\n');
  };
  try {
    server = http.createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
      try {
        const data = []; for await (const chunk of req) data.push(chunk);
        const payload = JSON.parse(Buffer.concat(data));
        const boundary = payload.messages.findLastIndex(item => item.role === 'user');
        if (payload.messages.slice(boundary + 1).some(item => item.role === 'tool')) return stream(res, { content: reply }, 'stop');
        assert.ok(payload.tools.some(item => item.function.name === alias), 'The connected read-only fixture is registered');
        assert.ok(!pending, 'Only one approval round is active');
        pending = () => stream(res, { tool_calls: [{ index: 0, id: 'approval-fixture', type: 'function', function: { name: alias, arguments: quote({ message: '本机审批验收' }) } }] }, 'tool_calls');
      } catch (error) { modelError ||= error; if (!res.headersSent) res.writeHead(500); res.end(); }
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    await evaluate('window.scodex.saveModelConnection(' + quote({ name: '本机审批验收', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model, models: [model], toolProtocol: 'native', apiKey: 'fixture-only', retryLimit: 0, independentPreferenceVersion: 1,
      ...Object.fromEntries(MODEL_MODES.map(mode => [modeField(mode.id, 'independentEnabled'), mode.id === 'main'])) }) + ')');
    const configured = await evaluate('window.scodex.saveMcpConnection(' + quote({ name: '隔离审批 MCP', transport: 'http', url: mcp.url, readOnlyTools: ['echo'] }) + ')');
    const id = configured.servers[0].id;
    alias = toolAlias(id, 'echo');
    const notice = 'button[aria-label="权限通知"]';
    const selector = '.agent-approval-actions button';
    const savedNotice = () => evaluate(`document.querySelector(${quote(notice)})?.getAttribute('aria-checked')`);
    const prefs = async () => {
      if (!await visible('.settings-category')) await mouseClick('.settings-activity');
      await wait(() => visible('.settings-category'), 'Settings ready');
      if (!await visible(notice)) await mouseClick('.settings-category', '常规');
      await wait(() => visible(notice), 'Notifications setting ready');
    };
    const setNotice = async value => {
      await prefs(); assert.notEqual(await savedNotice(), String(value));
      await mouseClick(notice);
      await wait(async () => await savedNotice() === String(value) && (await saved()).notifyOnPermissions === value, 'Permission notification saved');
    };
    const project = async (projectId, chatId) => {
      if (await visible('.settings-category')) await mouseClick('.app-shell > .activity-rail [aria-label="主页"]');
      await mouseClick(`[data-project-id="${projectId}"]`);
      await wait(async () => await state('activeProjectId') === projectId && await visible(`[data-chat-id="${chatId}"]`), 'Selected ' + projectId);
      await mouseClick(`[data-chat-id="${chatId}"]`);
      const connected = await evaluate('window.scodex.connectMcp(' + quote(id) + ')');
      assert.equal(connected.servers.find(item => item.id === id)?.status, 'connected');
    };
    const attachInspector = async () => {
      const observation = await observeDesktopNotifications();
      inspectedSocket = observation.socket;
      return observation.control;
    };
    const waitForNewTool = async () => wait(() => {
      if (modelError) throw modelError;
      return pending;
    }, 'Model fixture reached the tool request');
    const run = async (control, chatId, marker, minimized, expectNative) => {
      const countBefore = (await control('observed')).length;
      const count = () => control('observed.length');
      const messageCount = (await storedChats()).conversations.find(item => item.id === chatId).messages.length;
      await control('focus()');
      await wait(() => control('focused()'), 'Candidate focused');
      await focus(input); await press('a', 2); await page.command('Input.insertText', { text: '请查看并调用验收工具：' + marker });
      await mouseClick('button[aria-label="发送消息"]');
      const release = await waitForNewTool(); pending = null;
      if (minimized) { await control('minimize()'); await wait(() => control('minimized()'), 'Candidate minimized before approval'); }
      release();
      await wait(() => visible(selector), 'Actual approval card awaits a decision');
      if (expectNative) {
        const last = await wait(async () => {
          const items = await control('observed');
          const item = items.at(-1);
          if (item?.error) throw Error(item.error);
          return items.length === countBefore + 1 && item.shown ? item : false;
        }, 'Windows notification shown', 9000);
        assert.deepEqual(last, { body: '有任务等待权限确认。', silent: true, shown: true });
      } else assert.equal(await count(), countBefore);
      if (minimized) assert.equal(await control('minimized()'), true);
      await control('focus()'); await wait(() => control('focused()'), 'Return to workbench');
      await mouseClick(selector, '允许本次调用');
      await wait(async () => {
        const messages = (await storedChats()).conversations.find(item => item.id === chatId).messages;
        return messages.length > messageCount && messages.at(-1).role === 'assistant' && messages.at(-1).content === reply;
      }, 'Explicit approval and actual MCP receipt');
      await control('dismiss()');
    };
    await stop(); await start();
    let control = await attachInspector();
    await prefs(); assert.equal(await savedNotice(), 'true');
    await project('alpha', 'a-recent');
    await run(control, 'a-recent', '甲前台', false, false);
    await setNotice(false); await project('alpha', 'a-recent');
    await run(control, 'a-recent', '甲后台关闭', true, false);
    record('项目甲前台有审批卡但无系统通知；关闭设置后后台不提醒也不抢焦点', { project: 'alpha' });

    await setNotice(true); await project('beta', 'b-recent');
    await run(control, 'b-recent', '乙后台开启', true, true);
    record('项目乙后台审批显示原生静音通知，并等待实际点击批准', { project: 'beta', nativeShowEvent: true });
    inspectedSocket.close(); inspectedSocket = null;
    await stop(); await start(); control = await attachInspector();
    await prefs(); assert.equal(await savedNotice(), 'true');
    await project('beta', 'b-recent');
    await run(control, 'b-recent', '乙重启', true, true);
    const calls = (await fs.readFile(mcpLog, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(calls.filter(item => item.name === 'echo').length, 4);
    record('重启后仍按已保存设置显示 Windows 通知，两项目实际审批完成', { calls: 4, nativeShowEvent: true });
  } finally {
    inspectedSocket?.close();
    if (pending) { pending(); pending = null; }
    await mcp.close();
  }
}

async function checkComposerStyle() {
  const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');
  const endpointModel = composerModel;
  const reply = '本机编辑器验收回执';
  const prompts = [];
  server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      prompts.push(JSON.parse(Buffer.concat(chunks)).messages.findLast(message => message.role === 'user')?.content);
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      res.end('data: ' + quote({ choices: [{ delta: { content: reply }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
    } catch { if (!res.headersSent) res.writeHead(500); res.end(); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  await evaluate('window.scodex.saveModelConnection(' + quote({ name: '本机编辑器验收', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: endpointModel,
    models: [endpointModel], apiKey: 'fixture-only', retryLimit: 0, independentPreferenceVersion: 1,
    ...Object.fromEntries(MODEL_MODES.map(mode => [modeField(mode.id, 'independentEnabled'), mode.id === 'main'])) }) + ')');
  await stop(); await start();

  const mainDraft = '# 项目甲\n**中文** 与 `code` [链接](https://example.invalid)\n<img src=x>\n';
  const betaDraft = '# 项目乙\n**第二份** `work` [链接](https://example.invalid)';
  const editorSwitch = 'button[aria-label="纯文本编辑器"]';
  const topMenu = async (id, label) => {
    await mouseClick(`.app-menu-trigger[data-app-menu-id="${id}"]`);
    await mouseClick('.app-menu-popover [role="menuitem"] > span', label);
  };
  const prefs = async () => {
    if (!await visible('.settings-category')) await mouseClick('.settings-activity');
    await wait(() => visible('.settings-category'), 'Opened preferences');
    if (!await visible(editorSwitch)) await mouseClick('.settings-category', '常规');
    await wait(() => visible(editorSwitch), 'Composer setting available');
    return evaluate(`document.querySelector(${quote(editorSwitch)}).getAttribute('aria-checked')`);
  };
  const setPlain = async value => {
    assert.notEqual(await prefs(), String(value));
    await mouseClick(editorSwitch);
    await wait(async () => await prefs() === String(value) && (await saved()).plainTextEditor === value, 'Composer style saved');
  };
  const showProject = async (project, id) => {
    if (await visible('.settings-category')) await mouseClick('.app-shell > .activity-rail [aria-label="主页"]');
    await wait(() => visible(`[data-project-id="${project}"]`), 'Project selector available');
    await mouseClick(`[data-project-id="${project}"]`);
    await wait(async () => await state('activeProjectId') === project && await visible(`[data-chat-id="${id}"]`), 'Selected project ' + project);
    await mouseClick(`[data-chat-id="${id}"]`);
    await wait(() => visible(input), 'Composer available');
  };
  const type = async (selector, text) => {
    await wait(() => visible(selector), 'Draft input available');
    await focus(selector); await press('a', 2); await page.command('Input.insertText', { text });
    await wait(async () => await readValue(selector) === text, 'Draft retained verbatim');
  };
  const editor = (client, selector) => client.evaluate(`(() => {
    const node = document.querySelector(${quote(selector)});
    const wrapper = node?.closest('.composer-textarea');
    const overlay = wrapper?.querySelector('.composer-markdown-overlay');
    if (!wrapper) return null;
    const link = overlay?.querySelector('.composer-markdown-link');
    const width = overlay?.getBoundingClientRect().width;
    const tokens = overlay ? Array.from(overlay.querySelectorAll('span')).map(span => span.className).join(' ') : '';
    return { value: node.value, mode: wrapper.dataset.editorStyle, tokens, layout: !overlay || (Math.abs(width - node.clientWidth) < 2 && overlay.scrollTop === node.scrollTop),
      passive: !overlay || (getComputedStyle(overlay).pointerEvents === 'none' && !overlay.querySelector('a,img')), visibleLink: Boolean(link && getComputedStyle(link).textDecorationLine === 'underline') };
  })()`);
  const verify = async (client, selector, draft, mode) => {
    const current = await wait(async () => {
      const value = await editor(client, selector);
      return value?.value === draft && value.mode === mode && value.layout ? value : false;
    }, 'Composer mode and draft: ' + mode);
    assert.equal(current.passive, true);
    if (mode === 'plain') assert.equal(current.tokens, '');
    else { assert.match(current.tokens, /composer-markdown-markup/); assert.match(current.tokens, /composer-markdown-code/); assert.equal(current.visibleLink, true); }
  };

  const row = async id => (await storedChats()).conversations.find(item => item.id === id);
  if (composerEditions) {
    await showProject('alpha', 'a-recent');
    const queue = 'textarea[aria-label="编辑待发送消息"]';
    await mouseClick('button[aria-label="编辑待发送消息 1"]');
    await verify(page, queue, composerQueueDraft, 'markdown');
    const editorGap = await evaluate(`(() => {
      const input = document.querySelector(${quote(queue)});
      const actions = input.form.querySelector('.conversation-queue-actions');
      return actions.getBoundingClientRect().left - input.getBoundingClientRect().right;
    })()`);
    assert.ok(editorGap >= 0 && editorGap <= 12, 'Queue input width preserves action spacing: ' + editorGap);
    const editedQueue = composerQueueDraft.replace('**排队**', '**已改**');
    await type(queue, editedQueue); await mouseClick('button[aria-label="保存待发送消息"]');
    await wait(async () => (await row('a-recent')).queuedMessages[0]?.text === editedQueue, 'Edited queue preserved verbatim');
    assert.deepEqual(prompts, []);
    record('编辑已排队消息时标记可见，保存原文且未发送', { project: 'alpha', editorGap });

    await showProject('beta', 'b-recent');
    await mouseClick('[data-message-id="style-user"] button[aria-label="编辑此消息"]');
    const revision = 'textarea[aria-label="在原消息内编辑"]';
    await verify(page, revision, composerPublished, 'markdown');
    const edited = composerPublished.replace('**历史**', '**新版本**');
    await type(revision, edited);
    await mouseClick('.user-message-inline-buttons button[type="submit"]');
    await wait(async () => (await row('b-recent')).messages.at(-1)?.content === reply, 'Revised reply completed');
    const revised = await row('b-recent');
    assert.equal(revised.messages.findLast(message => message.role === 'user').content, edited);
    assert.ok(revised.revisions.some(version => version.messages.some(message => message.content === composerPublished)));
    assert.equal((await row('a-recent')).queuedMessages[0].text, editedQueue);
    assert.equal(prompts.length, 1);
    assert.ok(String(prompts[0]).includes(edited));
    record('编辑已发送消息时标记可见，重发原文、保留旧版本和另一项目队列', { project: 'beta' });
    return;
  }

  await showProject('alpha', 'a-recent'); await type(input, mainDraft);
  await verify(page, input, mainDraft, 'plain');
  assert.equal(await prefs(), 'true');
  await setPlain(false);
  await showProject('alpha', 'a-recent'); await verify(page, input, mainDraft, 'markdown');
  await page.command('Emulation.setDeviceMetricsOverride', { width: 550, height: 460, deviceScaleFactor: 1, mobile: false });
  await verify(page, input, mainDraft, 'markdown');
  await page.command('Emulation.clearDeviceMetricsOverride');
  record('旧配置保留原生纯文本输入；关闭后窄窗显示 Markdown、代码和链接标记，草稿及原文不变', { viewport: [550, 460], project: 'alpha' });

  await topMenu('view', '打开侧边聊天');
  const visibleTab = '.browser-tool-tab-content:not([hidden]) ';
  const side = visibleTab + 'textarea[aria-label="输入侧边聊天内容"]';
  await type(side, mainDraft); await verify(page, side, mainDraft, 'markdown');
  await topMenu('file', '临时聊天');
  const temporary = visibleTab + 'textarea[aria-label="输入临时聊天内容"]';
  await type(temporary, betaDraft); await verify(page, temporary, betaDraft, 'markdown');
  await topMenu('view', '打开迷你界面');
  const child = await wait(async () => (await targets()).find(item => item.type === 'page' && /[?&]compact=1/.test(item.url)), 'Mini window debugging target');
  const childSocket = await attach(child);
  try {
    const childPage = connect(childSocket);
    const detached = 'textarea[aria-label="独立窗口输入工作内容"]';
    await verify(childPage, detached, mainDraft, 'markdown');
    await setPlain(true);
    await verify(childPage, detached, mainDraft, 'plain');
    await setPlain(false);
    await verify(childPage, detached, mainDraft, 'markdown');
  } finally {
    await fetch(`http://127.0.0.1:${debugPort}/json/close/${child.id}`).catch(() => {});
    childSocket.close();
  }
  record('侧边、临时及迷你窗口使用同一设置；已打开的迷你窗口即时切换且保留草稿', { surfaces: ['side', 'temporary', 'mini'] });

  await showProject('beta', 'b-recent'); await type(input, betaDraft);
  await verify(page, input, betaDraft, 'markdown');
  await wait(async () => (await row('a-recent')).draft === mainDraft && (await row('b-recent')).draft === betaDraft, 'Project drafts saved independently');
  await stop(); await start();
  assert.equal(await prefs(), 'false');
  await showProject('alpha', 'a-recent'); await verify(page, input, mainDraft, 'markdown');
  await showProject('beta', 'b-recent'); await verify(page, input, betaDraft, 'markdown');
  record('重启恢复编辑器设置以及两个项目的独立草稿', { projects: ['alpha', 'beta'] });

  await focus(input); await press('End', 2);
  await page.command('Input.imeSetComposition', { text: '中文', selectionStart: 0, selectionEnd: 2 });
  await wait(async () => (await editor(page, input))?.tokens === '', 'Composition keeps the input undecorated');
  await page.command('Input.insertText', { text: '中文' });
  const composed = betaDraft + '中文';
  await verify(page, input, composed, 'markdown');
  assert.deepEqual(prompts, []);
  await press('Enter', 2);
  await wait(async () => (await row('b-recent')).messages.at(-1)?.content === reply, 'Ctrl+Enter sends and saves a real reply');
  assert.equal(prompts.length, 1);
  assert.ok(String(prompts[0]).includes(composed));
  assert.equal((await row('b-recent')).messages.findLast(item => item.role === 'user').content, composed);
  assert.equal((await row('a-recent')).draft, mainDraft);
  record('输入法组合期间自动隐藏标记，提交后恢复；Ctrl+Enter 完整发送原文且不改另一个项目', { shortcut: 'Ctrl+Enter', composition: 'Chromium IME' });
}

async function checkMemoryLearning() {
  const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');
  const { toolAlias } = require('../electron/mcp-runtime.cjs');
  const { createHttpFixture } = require('./mcp-fixture.cjs');
  const mcpLog = path.join(fixture, 'memory-mcp-calls.jsonl');
  const mcp = memoryWebSearch ? null : await createHttpFixture({ logFile: mcpLog });
  let modelError, alias = memoryWebSearch ? 'browser_search' : undefined;
  const replies = [], searches = [];
  const model = 'isolated-memory-learning';
  const alpha = '以后标题使用青蓝标记';
  const beta = '以后小标题使用橙色标记';
  const toolText = '请记住：不得采集的 MCP 工具正文';
  const query = 'Chromium';
  const memory = () => evaluate('window.scodex.getLearningMemory()');
  const stream = (res, delta, stop = 'stop') => {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    res.end('data: ' + quote({ choices: [{ delta }] }) + '\n\ndata: ' + quote({ choices: [{ delta: {}, finish_reason: stop }] }) + '\n\ndata: [DONE]\n\n');
  };
  try {
    server = http.createServer(async (req, res) => {
      try {
        if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
        const chunks = []; for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks));
        const last = body.messages.findLastIndex(item => item.role === 'user');
        const tool = String(body.messages[last]?.content).includes('调用验收工具');
        const results = body.messages.slice(last + 1).filter(item => item.role === 'tool');
        if (tool && !results.length) {
          assert.ok(body.tools?.some(item => item.function.name === alias), 'Expected tool is exposed: ' + alias);
          const args = memoryWebSearch ? { query } : { message: toolText };
          return stream(res, { tool_calls: [{ index: 0, id: 'call-memory-' + replies.length, type: 'function', function: { name: alias, arguments: quote(args) } }] }, 'tool_calls');
        }
        if (tool && memoryWebSearch) {
          const result = JSON.parse(results.at(-1).content);
          assert.ok(result.ok && result.tab?.url && !result.tab.error, 'Actual search did not load: ' + (result.error || result.message || result.tab?.error || 'missing result'));
          const url = new URL(result.tab.url);
          assert.match(url.hostname, /(?:^|\.)bing\.com$/i);
          assert.equal(url.pathname, '/search');
          assert.equal(url.searchParams.get('q'), query);
          assert.match(result.tab.title, /Chromium/i, 'Actual search result title');
          searches.push({ host: url.hostname, title: result.tab.title });
        } else if (tool) assert.ok(results.some(result => JSON.parse(result.content).ok && result.content.includes(toolText)), 'Actual MCP result was read');
        const context = body.messages.find(item => String(item.content).startsWith('历史学习记忆'))?.content || '';
        const text = '本机自动记忆验收回执 ' + (replies.length + 1);
        replies.push({ text, context, tool });
        return stream(res, { content: text });
      } catch (error) { modelError ||= error; if (!res.headersSent) res.writeHead(500); res.end(); }
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    await evaluate('window.scodex.configureLearningMemory({enabled:false})');
    await evaluate('window.scodex.saveModelConnection(' + quote({ name: '隔离记忆验收', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model, models: [model], toolProtocol: 'native', apiKey: 'fixture-only', retryLimit: 0, independentPreferenceVersion: 1,
      ...Object.fromEntries(MODEL_MODES.map(mode => [modeField(mode.id, 'independentEnabled'), mode.id === 'main'])) }) + ')');
    let id;
    if (mcp) {
      const savedMcp = await evaluate('window.scodex.saveMcpConnection(' + quote({ name: '隔离记忆 MCP', transport: 'http', url: mcp.url, readOnlyTools: ['echo'] }) + ')');
      id = savedMcp.servers[0].id;
      alias = toolAlias(id, 'echo');
    } else {
      await evaluate('window.scodex.savePreferences({browserAiEnabled:true})');
    }
    const mcpState = async () => (await evaluate('window.scodex.listMcpConnections()')).servers.find(item => item.id === id);
    const connectMcp = async () => {
      const connected = await evaluate('window.scodex.connectMcp(' + quote(id) + ')');
      const entry = connected.servers.find(item => item.id === id);
      assert.equal(entry?.status, 'connected');
      assert.ok(entry.tools.some(item => item.name === 'echo' && item.allowedInPlan));
    };
    const selector = text => 'button[aria-label=' + quote(text) + ']';
    const generate = selector('从聊天中生成学习记忆');
    const allowTool = selector('允许从使用工具的聊天中生成记忆');
    const use = selector('在聊天中使用学习记忆');
    const checked = el => evaluate('document.querySelector(' + quote(el) + ')?.getAttribute("aria-checked")');
    const disabled = el => evaluate('document.querySelector(' + quote(el) + ')?.disabled');
    const settings = async name => {
      if (!await visible('.settings-category')) await mouseClick('.settings-activity');
      await wait(() => visible('.settings-category'), 'Settings list ready');
      await mouseClick('.settings-category', name);
      await wait(() => evaluate('document.querySelector(".settings-detail-heading h1")?.textContent === ' + quote(name)), 'Settings category ' + name);
    };
    const project = async id => {
      if (await visible('.settings-category')) await mouseClick('.app-shell > .activity-rail ' + selector('主页'));
      await wait(() => visible('[data-project-id=' + quote(id) + ']'), 'Project list ready');
      await mouseClick('[data-project-id=' + quote(id) + ']');
      await wait(async () => await state('activeProjectId') === id && await visible(input), 'Selected project ' + id);
    };
    const chat = async (projectId, text, tool = false) => {
      const chatId = projectId === 'alpha' ? 'a-recent' : 'b-recent';
      const chatSelector = '[data-chat-id=' + quote(chatId) + ']';
      await mouseClick(chatSelector);
      await wait(() => evaluate('document.querySelector(' + quote(chatSelector) + ')?.getAttribute("aria-current") === "true"'), 'Selected chat');
      await focus(input); await press('a', 2); await page.command('Input.insertText', { text });
      await wait(async () => await readValue(input) === text, 'Entered memory fixture message');
      const count = replies.length;
      await mouseClick(selector('发送消息'));
      if (tool) {
        const approval = '.agent-approval-actions button';
        const state = await wait(async () => {
          if (modelError) throw modelError;
          return replies.length > count ? 'done' : await visible(approval) ? 'approval' : false;
        }, 'Tool result or approval', 15000);
        if (state === 'approval') await mouseClick(approval, memoryWebSearch ? '允许本次网页操作' : '允许本次调用');
      }
      await wait(async () => {
        if (modelError) throw modelError;
        const item = (await storedChats()).conversations.find(item => item.id === chatId)?.messages.at(-1);
        return replies.length > count && item?.role === 'assistant' && item.content === replies[count].text;
      }, 'Memory fixture chat completed', memoryWebSearch && tool ? 45000 : 15000);
      return replies[count];
    };

    await stop(); await start();
    if (memoryWebSearch) {
      await settings('个性化'); await mouseClick(generate);
      await wait(async () => await checked(generate) === 'true' && (await saved()).learnFromChats, 'Learning enabled');
      assert.equal(await checked(allowTool), 'false');
      await project('alpha');
      const blocked = await chat('alpha', '请记住：' + alpha + '\n请调用验收工具搜索 Chromium。', true);
      assert.equal(blocked.tool, true);
      assert.deepEqual((await memory()).entries, []);
      await settings('个性化'); await mouseClick(allowTool);
      await wait(async () => await checked(allowTool) === 'true' && (await saved()).learnFromToolChats, 'Web chat preference saved');
      await project('beta');
      const allowed = await chat('beta', '请记住：' + beta + '\n请调用验收工具搜索 Chromium。', true);
      assert.equal(allowed.tool, true);
      assert.equal(searches.length, 2);
      assert.deepEqual((await memory()).entries.map(entry => [entry.projectId, entry.text]), [['beta', beta]]);
      record('两个项目实际执行网页搜索，仅在许可开启时保存当前项目的用户偏好', { searches, projects: ['alpha', 'beta'] });
      await stop(); await start();
      await settings('个性化'); assert.equal(await checked(allowTool), 'true');
      await project('beta');
      assert.ok((await chat('beta', '请概括小标题格式。')).context.includes(beta));
      await project('alpha');
      assert.equal((await chat('alpha', '请概括标题格式。')).context, '');
      record('网页搜索聊天许可在重启后恢复，学习记忆未跨项目传递', { projects: ['alpha', 'beta'] });
      return;
    }
    await connectMcp();
    await settings('个性化');
    assert.equal(await checked(generate), 'false');
    assert.equal(await disabled(allowTool), true);
    await project('alpha'); await chat('alpha', '请记住：默认不记录这一条');
    assert.deepEqual((await memory()).entries, []);
    await settings('个性化'); await mouseClick(generate);
    await wait(async () => await checked(generate) === 'true' && (await saved()).learnFromChats, 'Learning enabled and saved');
    await project('alpha'); await chat('alpha', '请记住：' + alpha);
    assert.ok((await memory()).entries.some(entry => entry.projectId === 'alpha' && entry.text === alpha));
    assert.ok((await chat('alpha', '请概括标题格式。')).context.includes(alpha));
    record('默认关闭，开启后只保存本机甲项目的明确偏好并用于后续聊天', { project: 'alpha' });

    await project('beta');
    assert.equal((await mcpState())?.status, 'disconnected');
    await connectMcp();
    const blocked = await chat('beta', '请记住：工具开关关闭不记录\n请查看并调用验收工具', true);
    assert.ok(blocked.tool && !blocked.context.includes(alpha));
    assert.ok(!(await memory()).entries.some(entry => entry.projectId === 'beta'));
    await settings('个性化'); await mouseClick(allowTool);
    await wait(async () => await checked(allowTool) === 'true' && (await saved()).learnFromToolChats, 'Tool chat preference saved');
    await project('beta');
    await chat('beta', '请记住：' + beta + '\n请查看并调用验收工具', true);
    const calls = (await fs.readFile(mcpLog, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(calls.filter(item => item.name === 'echo').length, 2);
    assert.deepEqual((await memory()).entries.map(entry => [entry.projectId, entry.text]).sort(), [['alpha', alpha], ['beta', beta]]);
    record('两次真实 MCP 调用后，仅在许可打开时生成乙项目记忆，工具正文未保存', { toolCalls: 2, reconnectedAfterSwitch: true });

    const disk = await fs.readFile(path.join(profile, 'learning-memory.json'), 'utf8');
    assert.ok(JSON.parse(disk).encrypted && !disk.includes(alpha) && !disk.includes(beta));
    await stop(); await start();
    await settings('学习成长');
    assert.equal(await checked(generate), 'true');
    assert.equal(await checked(allowTool), 'true');
    const persisted = await memory();
    assert.equal(persisted.entries.length, 2);
    await project('beta');
    const reopened = await chat('beta', '请概括小标题格式。');
    assert.ok(reopened.context.includes(beta) && !reopened.context.includes(alpha));
    await settings('个性化'); await mouseClick(use);
    await wait(async () => await disabled(generate) && await disabled(allowTool) && (await saved()).useLearningMemory === false, 'Master switch disables generation');
    await project('beta');
    assert.equal((await chat('beta', '请记住：关闭后不应新建')).context, '');
    assert.equal((await memory()).entries.length, 2);
    record('重启恢复两个设置与加密记忆，关闭主开关立即停止使用和生成并保留原条目', { projects: ['alpha', 'beta'], encrypted: true });

    await settings('个性化');
    const clear = selector('删除本机学习记忆');
    await wait(async () => await disabled(clear) === false, 'Deletion control available');
    await page.command('Page.enable');
    let confirmation;
    const onDialog = event => {
      const message = JSON.parse(event.data);
      if (message.method === 'Page.javascriptDialogOpening') confirmation = message.params;
    };
    ws.addEventListener('message', onDialog);
    try {
      const click = mouseClick(clear);
      await wait(() => confirmation?.type === 'confirm', 'Native deletion confirmation');
      await page.command('Page.handleJavaScriptDialog', { accept: true });
      await click;
      await wait(async () => (await memory()).entries.length === 0 && await disabled(clear), 'All fixture entries deleted');
    } finally { ws.removeEventListener('message', onDialog); }
    await stop(); await start();
    assert.deepEqual((await memory()).entries, []);
    record('个性化删除入口通过系统确认清空测试记忆，重启后仍为空', { nativeConfirmation: true });
  } finally { await mcp?.close(); }
}

async function checkPreferencesParity() {
  const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');
  const marker = '本机验收偏好：青蓝标记';
  const model = 'parity-preferences-fixture';
  const prompts = [];
  const replies = [];
  let fixtureError;
  server = http.createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const messages = JSON.parse(Buffer.concat(chunks)).messages;
      prompts.push({ body: messages.findLast(message => message.role === 'user')?.content,
        memory: messages.some(message => String(message.content).startsWith('历史学习记忆') && String(message.content).includes(marker)) });
      const reply = '本机设置验收回执 ' + prompts.length;
      replies.push(reply);
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.end('data: ' + quote({ choices: [{ delta: { content: reply }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
    } catch (error) { fixtureError ||= error; if (!res.headersSent) res.writeHead(500); res.end(); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const connection = { name: '本机设置验收', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', model, models: [model], toolProtocol: 'native', apiKey: 'fixture-only', retryLimit: 0, independentPreferenceVersion: 1,
    ...Object.fromEntries(MODEL_MODES.map(mode => [modeField(mode.id, 'independentEnabled'), mode.id === 'main'])) };
  await evaluate('window.scodex.configureLearningMemory({enabled:false})');
  await evaluate('window.scodex.addLearningMemory(' + quote({ kind: 'preference', text: marker }) + ')');
  await evaluate('window.scodex.saveModelConnection(' + quote(connection) + ')');
  await evaluate('window.scodex.savePreferences({contextAccess:"chat-only"})');
  await stop();
  await start();

  const switchConfetti = 'button[aria-label="彩纸礼炮"]';
  const switchMemory = 'button[aria-label="在聊天中使用学习记忆"]';
  const preview = 'button.secondary-button';
  const confetti = '.workbench-confetti';
  const emulateMotion = value => page.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
  const label = selector => evaluate('document.querySelector(' + quote(selector) + ')?.getAttribute("aria-checked")');
  const category = async name => {
    if (!await visible('.settings-category')) await mouseClick('.settings-activity');
    await wait(() => visible('.settings-category'), 'Settings categories are ready');
    await mouseClick('.settings-category', name);
    await wait(() => evaluate('document.querySelector(".settings-detail-heading h1")?.textContent === ' + quote(name)), 'Settings ' + name);
  };
  const selectProject = async id => {
    if (await visible('.settings-category')) {
      await mouseClick('.app-shell > .activity-rail button[aria-label="主页"]');
      await wait(async () => !await visible('.settings-category'), 'Returned from settings to Workbench');
    }
    await mouseClick('[data-project-id="' + id + '"]');
    await wait(async () => await state('activeProjectId') === id && await visible(input), 'Selected project ' + id);
  };
  const setDraft = async text => {
    await focus(input);
    await press('a', 2);
    await page.command('Input.insertText', { text });
    await wait(async () => await readValue(input) === text, 'Composer text entered');
  };
  const chatRound = async (project, text, memory) => {
    const chatId = project === 'alpha' ? 'a-recent' : 'b-recent';
    await mouseClick('[data-chat-id="' + chatId + '"]');
    await wait(() => evaluate('document.querySelector(' + quote('[data-chat-id="' + chatId + '"]') + ')?.getAttribute("aria-current") === "true"'), 'Selected project chat ' + chatId);
    const count = prompts.length;
    await setDraft(text);
    await mouseClick('button[aria-label="发送消息"]');
    await wait(async () => {
      if (fixtureError) throw fixtureError;
      const chat = (await storedChats()).conversations.find(item => item.id === chatId);
      return replies.length > count && chat?.messages.at(-1)?.role === 'assistant' && chat?.messages.at(-1)?.content === replies[count];
    }, 'Real chat round finished for ' + project, 13000);
    assert.equal(prompts.length, count + 1);
    assert.equal(prompts.at(-1).body, text);
    assert.equal(prompts.at(-1).memory, memory);
  };

  await emulateMotion('no-preference');
  await category('常规');
  assert.equal(await label(switchConfetti), 'false');
  await mouseClick(switchConfetti);
  await wait(async () => await label(switchConfetti) === 'true' && (await saved()).confettiEffects === true, 'Confetti written and selectable');
  await mouseClick(preview, '预览');
  await wait(() => visible(confetti), 'Confetti preview appears');
  const shape = await evaluate('(() => { const overlay = document.querySelector(".workbench-confetti"); const style = getComputedStyle(overlay.firstElementChild); return { pieceCount: overlay.childElementCount, pointerEvents: getComputedStyle(overlay).pointerEvents, animation: style.animationName }; })()');
  assert.equal(shape.pieceCount, 24);
  assert.equal(shape.pointerEvents, 'none');
  assert.equal(shape.animation, 'workbench-confetti-fall');
  await wait(async () => !await visible(confetti), 'Preview clears');
  await emulateMotion('reduce');
  await mouseClick(preview, '预览');
  await wait(() => visible(confetti), 'Reduced motion preview appears');
  const reducedAnimation = await evaluate('getComputedStyle(document.querySelector(".workbench-confetti span")).animationName');
  assert.equal(reducedAnimation, 'none');
  await wait(async () => !await visible(confetti), 'Reduced motion preview clears');
  await selectProject('alpha');
  await setDraft('/confetti');
  await mouseClick('button[aria-label="发送消息"]');
  await wait(async () => await visible(confetti) && await readValue(input) === '', 'Command consumed locally');
  assert.equal(prompts.length, 0);
  record('甲项目的预览和聊天命令均显示彩纸并应用保存的开关', { ...shape, reducedAnimation });

  await chatRound('alpha', '请用一句话解释什么是书签。', true);
  await category('个性化');
  assert.equal(await label(switchMemory), 'true');
  await mouseClick(switchMemory);
  await wait(async () => await label(switchMemory) === 'false' && (await saved()).useLearningMemory === false, 'Memory opt out saved');
  await selectProject('beta');
  await chatRound('beta', '请用一句话解释什么是标签。', false);
  record('甲乙项目的真实聊天请求随记忆开关即时改变', { alphaIncluded: true, betaExcluded: true });

  await stop();
  await start();
  assert.equal(await state('activeProjectId'), 'beta');
  await category('学习成长');
  assert.equal(await label(switchMemory), 'false');
  const restored = await state('learningMemory');
  assert.deepEqual(restored.entries.map(entry => entry.text), [marker]);
  await category('常规');
  assert.equal(await label(switchConfetti), 'true');
  await selectProject('beta');
  await setDraft('/confetti');
  await mouseClick('button[aria-label="发送消息"]');
  await wait(() => visible(confetti), 'Confetti works after restart');
  await wait(async () => !await visible(confetti), 'Burst clears');
  await chatRound('beta', '请用一句话解释目录的用途。', false);
  await category('常规');
  await mouseClick(switchConfetti);
  await wait(async () => !(await saved()).confettiEffects && await label(switchConfetti) === 'false', 'Confetti off saved');
  await selectProject('beta');
  await setDraft('/confetti');
  await mouseClick('button[aria-label="发送消息"]');
  await wait(() => evaluate('document.body.innerText.includes("请先在常规设置中启用彩纸礼炮。")'), 'Disabled command explains the setting');
  assert.equal(await visible(confetti), false);
  assert.equal(prompts.length, 3);
  record('重启后恢复两个开关并保存原记忆，乙项目可再次关闭特效', { beta: true, memoryRetained: true, confettiOptOut: true });
}

async function checkHelpMenu(projects) {
  const trigger = '[data-app-menu-id="help"]';
  const menu = '.app-menu-popover[aria-label="帮助"]';
  const modal = '.workbench-help-dialog[open]';
  const heading = () => evaluate('document.querySelector("#workbench-help-title")?.textContent');
  const status = () => evaluate('document.querySelector(".workbench-help-dialog [role=status]")?.textContent');
  const button = label => mouseClick(modal + ' button', label);
  const open = async (label, title) => {
    await mouseClick(trigger);
    await wait(() => visible(menu), 'Help menu opens');
    await mouseClick(menu + ' [role="menuitem"] > span:first-child', label);
    await wait(async () => await heading() === title, 'Dialog ' + title);
  };
  const close = async () => {
    await button('关闭');
    await wait(async () => !await visible(modal), 'Help dialog closes');
  };

  if (!helpTraceOnly) {
    await focus(trigger);
    await press('ArrowDown');
    const labels = await evaluate(`[...document.querySelectorAll(${quote(menu + ' [role="menuitem"] > span:first-child')})].map(item => item.textContent)`);
    assert.deepEqual(labels, ['文档', '显示键盘快捷键', '新功能', '故障排除', '系统状态', '反馈', '任务管理器', '性能跟踪…', '检查更新…', '关于 Scodex']);
    await wait(() => evaluate('document.activeElement?.textContent.trim() === "文档"'), 'Documentation receives keyboard focus');
    await press('Enter', 0, '\r');
    await wait(async () => await heading() === '工作台文档', 'Keyboard opens documentation');
    assert.ok(await evaluate('document.querySelector(".workbench-help-dialog dl").textContent.includes("控制文件与终端权限")'));
    await page.command('Emulation.setDeviceMetricsOverride', { width: 550, height: 460, deviceScaleFactor: 1, mobile: false });
    assert.ok(await evaluate('(() => { const dialog = document.querySelector(".workbench-help-dialog"); return dialog.getBoundingClientRect().right <= innerWidth && dialog.scrollWidth <= dialog.clientWidth + 1; })()'));
    await press('Escape');
    await wait(async () => !await visible(modal), 'Escape closes help');
    await page.command('Emulation.clearDeviceMetricsOverride');
    await open('新功能', '新功能');
    assert.ok(await evaluate(`document.querySelector(${quote(modal)}).textContent.includes(${quote(version)})`));
    await close();
    await open('反馈', '反馈');
    assert.ok(await evaluate(`[...document.querySelectorAll(${quote(modal + ' button')})].some(button => button.textContent === '打开项目问题页' && !button.disabled)`));
    await close();
    record('帮助入口和现有命令可达，文档与版本说明实际可读', { project: 'alpha', labels, viewport: '550x460', feedback: '问题页入口可用' });

    await open('检查更新…', '检查工作台更新');
    await wait(async () => /^\d+\.\d+\.\d+$/.test(await evaluate('document.querySelector(".workbench-help-dialog dd:last-of-type")?.textContent')), 'Public release resolved', 14000);
    const comparedVersions = await evaluate('[...document.querySelectorAll(".workbench-help-dialog dd")].map(item=>item.textContent)');
    assert.equal(comparedVersions[0], version);
    assert.match(await status(), /有更新可用|当前正式版本|高于当前公开版本/);
    assert.equal(await visible(modal + ' [role=alert]'), false);
    record('工作台检查更新用本机版本比较实际公开发布版本', { installed: comparedVersions[0], published: comparedVersions[1], status: await status() });
    await close();
  }

  await open('性能跟踪…', '性能跟踪');
  await wait(() => evaluate(`document.querySelector(${quote(modal + ' .primary-button')})?.disabled === false`), 'Trace loaded');
  await button('开始跟踪');
  await wait(async () => await status() === '正在跟踪', 'Electron tracing starts');
  if (helpTraceAutoStop) {
    const autoStopStartedAt = Date.now();
    await wait(async () => (await status())?.startsWith('已保存：'), 'Trace automatically stops and saves', 90000);
    const elapsedMs = Date.now() - autoStopStartedAt;
    assert.ok(elapsedMs >= 55000 && elapsedMs <= 75000, `Trace duration outside expected 55-75 seconds: ${elapsedMs}ms`);
    const traceDir = path.join(profile, 'performance-traces');
    const names = await fs.readdir(traceDir);
    const traceNames = names.filter(name => /\.pftrace$/i.test(name));
    assert.equal(traceNames.length, 1);
    assert.deepEqual(names.filter(name => name.endsWith('.partial')), []);
    const trace = await fs.readFile(path.join(traceDir, traceNames[0]));
    assert.ok(trace.length > 256 && trace[0] === 0x0a, 'Real Perfetto trace packet on disk');
    assert.equal(await status(), '已保存：' + traceNames[0]);
    assert.equal(await evaluate(`document.querySelector(${quote(modal + ' .primary-button')})?.textContent.trim()`), '开始跟踪');
    record('性能跟踪在 60 秒时限内自动停止并保存实际 Perfetto 文件', { elapsedMs, bytes: trace.length, sha256: createHash('sha256').update(trace).digest('hex'), partialFiles: 0, location: '隔离工作台用户目录' });
    await close();
    return;
  }
  await close();
  await mouseClick('[data-project-id="beta"]');
  await wait(async () => await state('activeProjectId') === 'beta', 'Second project selected');
  await open('性能跟踪…', '性能跟踪');
  await wait(async () => await status() === '正在跟踪', 'Trace active after switching projects');
  await button('停止并保存');
  await wait(async () => (await status())?.startsWith('已保存：'), 'Trace is saved');
  const traceDir = path.join(profile, 'performance-traces');
  const names = await fs.readdir(traceDir);
  assert.equal(names.length, 1);
  assert.match(names[0], /\.pftrace$/);
  const file = path.join(traceDir, names[0]);
  const trace = await fs.readFile(file);
  assert.ok(trace.length > 256 && trace[0] === 0x0a, 'Real Perfetto trace packet on disk');
  for (const project of projects) await assert.rejects(fs.access(path.join(project.path, names[0])), { code: 'ENOENT' });
  record('甲项目启动性能跟踪，切换乙项目后可停止并保存实际 Perfetto 文件', { bytes: trace.length, sha256: createHash('sha256').update(trace).digest('hex'), location: '隔离工作台用户目录' });
  await close();
  await stop();
  await start();
  assert.equal(await state('activeProjectId'), 'beta');
  await open('性能跟踪…', '性能跟踪');
  await wait(async () => (await status()) === '已保存：' + names[0], 'Saved trace visible after restart');
  assert.deepEqual(await fs.readFile(file), trace);
  await close();
  assert.deepEqual(await fs.readdir(traceDir), names);
  if (!helpTraceOnly) {
    await open('文档', '工作台文档');
    await close();
  }
  record('重启后可在乙项目找到之前保存的跟踪文件', { project: 'beta', restored: true });
}

async function checkBrowserMenu() {
  const trigger = '.app-menu-trigger[data-app-menu-id="view"]';
  const parent = '.app-menu-popover[aria-label="视图"] button[aria-haspopup="menu"]';
  const popup = '.app-menu-submenu';
  const address = '[aria-label="搜索或输入网址"]';
  const focused = selector => evaluate(`document.activeElement?.matches(${quote(selector)})`);
  const focusText = () => evaluate('document.activeElement?.querySelector("span")?.textContent');
  const menuGeometry = () => evaluate(`(() => {
    const menu = document.querySelector(${quote(popup)});
    if (!menu) return null;
    const {left,top,right,bottom} = menu.getBoundingClientRect();
    return {left,top,right,bottom,width:innerWidth,height:innerHeight,placed:Boolean(menu.style.left && menu.style.top),visible:getComputedStyle(menu).visibility === 'visible'};
  })()`);
  const waitForMenuPlacement = async label => {
    let geometry;
    await wait(async () => {
      geometry = await menuGeometry();
      return geometry?.placed && geometry.visible && geometry.left >= 0 && geometry.top >= 0
        && geometry.right <= geometry.width && geometry.bottom <= geometry.height;
    }, label, 6000).catch(error => { throw Error(error.message + ' ' + JSON.stringify(geometry)); });
  };
  const pick = async title => {
    await mouseClick(trigger);
    await mouseClick(parent);
    await waitForMenuPlacement('Browser menu has a visible in-window position');
    await mouseClick(`${popup} button > span`, title);
    await wait(async () => !await visible(popup), 'Browser action dismisses the menu');
  };
  assert.equal((await saved()).browserPanelOpen, false);
  await mouseClick(trigger);
  await focus(parent);
  await press('ArrowRight');
  await wait(async () => await focusText() === '新建浏览器标签页', 'ArrowRight focuses first browser action');
  const items = await evaluate(`[...document.querySelectorAll(${quote(`${popup} button > span`)})].map(node => node.textContent)`);
  assert.deepEqual(items, ['新建浏览器标签页', '聚焦浏览器地址栏', '刷新网页', '网页后退', '网页前进']);
  await press('End');
  assert.equal(await focusText(), '网页前进');
  await press('ArrowLeft');
  assert.equal(await focused(parent), true);
  assert.equal(await visible(popup), false);
  await press('Enter');
  await wait(async () => await focusText() === '新建浏览器标签页', 'Enter reopens the submenu');
  await press('ArrowDown');
  assert.equal(await focusText(), '聚焦浏览器地址栏');
  await press('Enter', 0, '\r');
  await wait(async () => await focused(address) && (await saved()).browserPanelOpen, 'Focus command opens browser and persists visibility');
  assert.equal(await chatSelected('a-recent', '甲最近草稿'), true);
  record('浏览器子菜单支持方向键、Enter 和返回父菜单，地址命令可打开面板并保存', { project: 'alpha', commands: items });

  const visits = new Map();
  server = http.createServer((request, response) => {
    if (!['/first', '/second'].includes(request.url)) { response.writeHead(404).end(); return; }
    visits.set(request.url, (visits.get(request.url) || 0) + 1);
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(`<!doctype html><meta charset="utf-8"><title>菜单验收 ${request.url}</title><p>${request.url}</p>`);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const url = id => `http://127.0.0.1:${server.address().port}/${id}`;
  const at = id => evaluate(`window.scodex.getBrowserState().then(state => state.tabs.some(tab => tab.id === state.activeId && tab.url === ${quote(url(id))} && !tab.loading))`);
  const navigate = async id => {
    await mouseClick(address);
    await press('a', 2);
    await page.command('Input.insertText', { text: url(id) });
    await wait(async () => await readValue(address) === url(id), 'Address entered');
    await mouseClick('.browser-search-suggestion');
    await wait(() => at(id), `Embedded browser rendered ${id}`);
  };
  await navigate('first');
  await navigate('second');
  await pick('网页后退');
  await wait(() => at('first'), 'Submenu navigates back');
  await pick('网页前进');
  await wait(() => at('second'), 'Submenu navigates forward');
  const previous = visits.get('/second');
  await pick('刷新网页');
  await wait(async () => visits.get('/second') > previous && await at('second'), 'Reload reaches the loopback site');
  const tabCount = () => evaluate('window.scodex.getBrowserState().then(state => state.tabs.length)');
  const count = await tabCount();
  await pick('新建浏览器标签页');
  await wait(async () => await tabCount() === count + 1, 'New tab command opens exactly one tab');
  assert.equal(await chatSelected('a-recent', '甲最近草稿'), true);
  record('子菜单对实际内嵌网页执行后退、前进、刷新和新建标签', { project: 'alpha', requests: visits.get('/second') - previous, newTabs: 1 });

  await mouseClick('[data-project-id="beta"]');
  await wait(() => chatSelected('b-recent', '乙最近草稿'), 'Second project retains its own draft');
  await stop();
  await start();
  assert.equal(await state('activeProjectId'), 'beta');
  assert.equal((await saved()).browserPanelOpen, true);
  await page.command('Emulation.setDeviceMetricsOverride', { width: 550, height: 460, deviceScaleFactor: 1, mobile: false });
  await focus(trigger);
  await press('ArrowDown');
  await mouseClick(parent);
  await waitForMenuPlacement('Browser submenu fits inside the narrow viewport');
  await focus(`${popup} button`);
  await press('Escape');
  assert.equal(await focused(parent), true);
  assert.equal(await visible(popup), false);
  await press('Escape');
  assert.equal(await focused(trigger), true);
  await pick('聚焦浏览器地址栏');
  await wait(() => focused(address), 'Address action remains usable after restart');
  const chats = (await storedChats()).conversations;
  assert.equal(chats.find(chat => chat.id === 'a-recent').draft, '甲最近草稿');
  assert.equal(chats.find(chat => chat.id === 'b-recent').draft, '乙最近草稿');
  record('第二项目重启后恢复浏览器，窄窗菜单可达并保留两项目草稿', { project: 'beta', viewport: [550, 460], input: 'Electron Chromium DevTools Protocol' });
}

async function checkChatTabs() {
  const selector = '.browser-pane:not([hidden])';
  const command = '在聊天与标签间切换';
  const menu = async action => {
    await mouseClick('.app-menu-trigger[data-app-menu-id="view"]');
    await mouseClick('.app-menu-popover [role="menuitem"] > span', action);
  };
  const tabFocus = () => wait(() => hasFocus(activeTab), 'Selected tab receives keyboard focus');
  const chatFocus = () => wait(() => hasFocus(input), 'Main chat receives keyboard focus');
  const expand = '[aria-label="放大标签工作台"]';
  const full = () => evaluate('document.querySelector(".reference-shell").classList.contains("browser-expanded")');
  const toChat = async (id, draft) => wait(() => chatSelected(id, draft), 'Chat draft ' + id);

  await toChat('a-recent','甲最近草稿');
  await focus(input); await press('b',3); await tabFocus(); assert.ok(await visible(selector));
  await press('b',3); await chatFocus();
  await menu(command); await tabFocus(); await menu(command); await chatFocus();
  await mouseClick(expand); await wait(full,'Expanded tabs');
  await focus(activeTab); await press('b',3); await chatFocus(); assert.equal(await full(),false);
  await toChat('a-recent','甲最近草稿');
  record('菜单和默认键从聊天进入标签再返回；完整视图还原为并排', { project:'alpha', expandedRestored:true, key:'Ctrl+Alt+B' });

  await addWebTab();
  await focus(input); await press('{',10); await wait(() => tabSelected(0),'Ctrl+Shift+Left bracket');
  await press('}',10); await wait(() => tabSelected(1),'Ctrl+Shift+Right bracket');
  await press('Tab',2); await wait(() => tabSelected(0),'Original Ctrl+Tab');
  await press('Tab',10); await wait(() => tabSelected(1),'Original Ctrl+Shift+Tab');
  await page.command('Emulation.setDeviceMetricsOverride',{width:744,height:660,deviceScaleFactor:1,mobile:false});
  await wait(() => evaluate('innerWidth === 744 && innerHeight === 660'), 'Narrow viewport');
  await focus(activeTab); await press('b',3); await chatFocus(); assert.equal(await visible(selector),false);
  await press('b',3); await tabFocus(); assert.equal(await tabSelected(1),true);
  await page.command('Emulation.clearDeviceMetricsOverride');
  await wait(() => evaluate('innerWidth > 850'), 'Wide viewport restored');
  record('括号及原快捷键选择正确标签；窄窗返回聊天仍保留标签', { project:'alpha', tabPreserved:true, viewport:[744,660] });

  await openShortcutSettings();
  await setBinding('switchChatTabs',command,['F6',0,'F6']);
  await setBinding('tabNextBracket','下一个标签页（括号快捷键）',['PageDown',2,'Ctrl+PageDown']);
  await setBinding('tabPreviousBracket','上一个标签页（括号快捷键）',['PageUp',2,'Ctrl+PageUp']);
  await menu('下一个侧栏项目'); await toChat('b-recent','乙最近草稿');
  await stop(); await start(); await toChat('b-recent','乙最近草稿');
  await menuHint('视图',command,'F6');
  await menuHint('视图','下一个标签页','Ctrl+PageDown');
  await menuHint('视图','上一个标签页','Ctrl+PageUp');
  await focus(input); await press('F6'); await tabFocus();
  await press('F6'); await chatFocus();
  if (await evaluate(`document.querySelectorAll(${quote(tabs)}).length`) === 1) await addWebTab();
  await focus(input); await press('PageUp',2); await wait(() => tabSelected(0),'Restored previous binding');
  await press('PageDown',2); await wait(() => tabSelected(1),'Restored next binding');
  const { conversations } = await storedChats();
  assert.equal(conversations.find(chat => chat.id === 'a-recent' && chat.projectId === 'alpha').draft,'甲最近草稿');
  assert.equal(conversations.find(chat => chat.id === 'b-recent' && chat.projectId === 'beta').draft,'乙最近草稿');
  record('三项改键与菜单提示重启后生效，两个项目草稿未变', { projects:['alpha','beta'], keys:['F6','Ctrl+PageUp','Ctrl+PageDown'] });
}

async function checkNavigationPanel() {
  const toggle = '显示/隐藏导航面板';
  const setting = '[role="switch"][aria-label="显示导航面板"]';
  const menu = async (name, action) => {
    await mouseClick(`.app-menu-trigger[data-app-menu-id="${name}"]`);
    await mouseClick('.app-menu-popover [role="menuitem"] > span', action);
  };
  const layout = () => evaluate(`(() => {
    const shell = document.querySelector('.reference-shell');
    const rail = shell.querySelector('.activity-rail');
    const sidebar = shell.querySelector(':scope > .rail');
    const main = shell.querySelector('.main-panel');
    const browser = shell.querySelector('.browser-pane');
    const tracks = getComputedStyle(shell).gridTemplateColumns.split(' ').map(parseFloat);
    return { navigation: tracks[0], sidebar: sidebar.getBoundingClientRect().width, main: main.getBoundingClientRect().width,
      browser: browser?.getBoundingClientRect().width || 0, hidden: getComputedStyle(rail).visibility === 'hidden', viewport: innerWidth, scrollWidth: document.documentElement.scrollWidth };
  })()`);
  const mode = async enabled => wait(async () => {
    const measured = await layout();
    return measured.hidden === !enabled && measured.navigation === (enabled ? 48 : 0)
      && (await saved()).showNavigationPanel === enabled ? measured : null;
  }, 'Navigation panel ' + (enabled ? 'shown' : 'hidden') + ' and persisted');
  const settings = async () => {
    await menu('edit', '设置');
    await mouseClick('.settings-category', '工作台与标签');
    await wait(() => visible(setting), 'Visible navigation setting');
  };
  const checked = () => evaluate(`document.querySelector(${quote(setting)})?.getAttribute('aria-checked')`);
  const project = async id => {
    const [chat, draft] = id === 'alpha' ? ['a-recent','甲最近草稿'] : ['b-recent','乙最近草稿'];
    await wait(async () => await state('activeProjectId') === id && await chatSelected(chat, draft), 'Selected project ' + id + ' and its own draft');
  };

  if (navigationPanelBindings) {
    await openShortcutSettings();
    await setBinding('navigationPanel', '显示或隐藏导航面板', ['F6',0,'F6']);
    await setBinding('nextProjectBracket', '下一个侧边栏项目（括号快捷键）', ['PageDown',2,'Ctrl+PageDown']);
    await setBinding('previousProjectBracket', '上一个侧边栏项目（括号快捷键）', ['PageUp',2,'Ctrl+PageUp']);
    const hints = async () => {
      await menuHint('视图',toggle,'F6');
      await menuHint('视图','上一个侧栏项目','Ctrl+PageUp');
      await menuHint('视图','下一个侧栏项目','Ctrl+PageDown');
    };
    await hints(); await stop(); await start(); await project('alpha');
    await hints();
    await focus(input); await press('F6'); await mode(false);
    await focus(input); await press('PageDown',2); await project('beta');
    await focus(input); await press('PageUp',2); await project('alpha');
    await focus(input); await press('F6'); await mode(true);
    record('三个新增快捷键可改键；重启后菜单提示与真实触发一致', { keys:['F6','Ctrl+PageUp','Ctrl+PageDown'], projects:['alpha','beta'], restart:true });
    return;
  }

  if (navigationPanelWithTabs) {
    await menu('view', '新建浏览器标签页');
    await wait(async () => (await layout()).browser > 0 && await visible(activeTab), 'Active content tab in split panel');
    const split = await layout();
    assert.equal(split.navigation,48); assert.ok(split.main > 0 && split.sidebar > 0);
    await menu('view', toggle);
    const hiddenSplit = await mode(false);
    assert.equal(hiddenSplit.browser, split.browser);
    assert.equal(hiddenSplit.main - split.main,48);
    await settings();
    const settingsSplit = await layout();
    assert.equal(settingsSplit.navigation,0); assert.equal(settingsSplit.sidebar,0);
    assert.equal(settingsSplit.browser,split.browser); assert.ok(settingsSplit.main > hiddenSplit.main);
    await mouseClick('button[aria-label="返回聊天"]');
    await mouseClick('button[aria-label="放大标签工作台"]');
    await wait(async () => (await layout()).main === 0, 'Expanded content tab');
    const full = await mode(false);
    assert.equal(full.browser,full.viewport); assert.equal(full.sidebar,0);
    await menu('view', toggle);
    const shown = await mode(true);
    assert.equal(shown.main,0); assert.equal(full.browser-shown.browser,48);
    await mouseClick('button[aria-label="还原标签工作台"]');
    await wait(async () => (await layout()).main > 0, 'Returned to split layout');
    const restored = await layout();
    assert.equal(restored.browser,split.browser); assert.equal(restored.main,split.main);
    assert.equal(await evaluate(`document.querySelector(${quote(activeTab)})?.getAttribute('aria-selected')`),'true');
    record('并排、设置与完整标签视图随导航开关调整，标签和宽度恢复', { split, hiddenSplit, settingsSplit, full, shown, restored });
    return;
  }

  await project('alpha');
  const open = await layout();
  assert.equal(open.navigation, 48); assert.equal(open.hidden, false);
  await menu('view', toggle);
  const hidden = await mode(false);
  assert.equal(hidden.sidebar, open.sidebar); assert.equal(hidden.main - open.main, 48);
  await settings(); assert.equal(await checked(), 'false');
  await mouseClick('button[aria-label="返回聊天"]'); await project('alpha');
  record('旧配置默认显示；视图菜单隐藏面板并保留项目侧栏；设置可返回聊天', { project:'alpha', open, hidden });

  await menu('view', '下一个侧栏项目'); await project('beta');
  await menu('view', '上一个侧栏项目'); await project('alpha');
  await focus(input); await press(']',3); await project('beta');
  await focus(input); await press('[',3); await project('alpha');
  await focus(input); await press('ArrowRight',3); await project('beta');
  record('菜单、括号快捷键和原方向键均可切换双项目，草稿隔离', { project:'beta', keys:['Ctrl+Alt+]','Ctrl+Alt+[','Ctrl+Alt+ArrowRight'] });

  await stop(); await start(); await project('beta'); await mode(false);
  await settings(); assert.equal(await checked(), 'false');
  await mouseClick(setting); await mode(true); assert.equal(await checked(), 'true');
  await mouseClick('.activity-rail [aria-label="主页"]'); await project('beta');
  record('第一次重启隐藏保留，设置开关立即恢复面板并写盘', { project:'beta', preference:true });

  await stop(); await start(); await project('beta'); await mode(true);
  await page.command('Emulation.setDeviceMetricsOverride', { width:976, height:660, deviceScaleFactor:1, mobile:false });
  await wait(() => evaluate('innerWidth === 976 && innerHeight === 660'), 'Narrow workbench viewport');
  await focus(input); await press('e',10);
  const narrowHidden = await mode(false);
  assert.ok(narrowHidden.sidebar > 0 && narrowHidden.main > 0 && narrowHidden.scrollWidth <= narrowHidden.viewport);
  await menu('view', toggle);
  const narrowOpen = await mode(true);
  assert.equal(narrowHidden.main - narrowOpen.main, 48); assert.ok(narrowOpen.scrollWidth <= narrowOpen.viewport);
  const drafts = (await storedChats()).conversations;
  assert.equal(drafts.find(chat => chat.id === 'a-recent' && chat.projectId === 'alpha').draft, '甲最近草稿');
  assert.equal(drafts.find(chat => chat.id === 'b-recent' && chat.projectId === 'beta').draft, '乙最近草稿');
  record('第二次重启显示保留，窄窗快捷键和菜单复原后项目、草稿不变', { project:'beta', key:'Ctrl+Shift+E', narrowHidden, narrowOpen });
}

async function checkContentView() {
  const setting = '[role="switch"][aria-label="新聊天的内容标签页使用完整视图"]';
  const legacy = '[role="switch"][aria-label="默认使用完整视图"]';
  const field = 'select[aria-label="默认终端位置"]';
  const menu = async (name, action) => {
    await mouseClick('.app-menu-bar > .app-menu-slot > button', name);
    await mouseClick('.app-menu-popover [role="menuitem"] > span', action);
  };
  const settings = async () => {
    await mouseClick('.settings-activity');
    await viewHeading('常规');
    await wait(() => visible(setting), 'Content view setting visible');
  };
  const settingState = selector => evaluate('document.querySelector(' + quote(selector) + ')?.getAttribute("aria-checked")');
  const home = async () => { await mouseClick('[aria-label="主页"]'); await wait(() => visible(input), 'Chat home visible'); };
  const layout = (mode) => wait(async () => {
    const [panelVisible, chatVisible, full] = await Promise.all([
      visible('.browser-pane'), visible('.main-panel'), evaluate('document.querySelector(".app-shell").classList.contains("browser-expanded")'),
    ]);
    return panelVisible === (mode !== 'closed') && chatVisible === (mode !== 'full') && full === (mode === 'full');
  }, 'Content layout: ' + mode);
  const close = async () => { await mouseClick('[aria-label="收起标签工作台"]'); await layout('closed'); };
  const restore = async () => { await mouseClick('[aria-label="还原标签工作台"]'); await layout('split'); };
  const title = value => wait(() => visible('#browser-tab-content[aria-label=' + quote(value) + ']'), 'Active content tab: ' + value);
  const newChat = async project => {
    const previous = (await state('library')).activeId;
    await menu('文件', '新聊天');
    return wait(async () => {
      const library = await state('library');
      const chat = library.conversations.find(item => item.id === library.activeId);
      return chat?.id !== previous && chat?.projectId === project && chat.messages.length === 0 ? chat.id : null;
    }, 'New chat in ' + project);
  };

  await menu('视图', '新建浏览器标签页');
  await layout('split'); await title('新标签页'); await close();
  await settings();
  assert.equal(await settingState(setting), 'false');
  assert.equal(await settingState(legacy), 'false');
  await mouseClick(setting);
  await wait(async () => (await saved()).defaultFullViewForNewChatTabs === true, 'New preference persisted');
  await home();
  const a = await newChat('alpha');
  await menu('视图', '新建浏览器标签页');
  await layout('full'); await title('新标签页');
  await restore();
  await mouseClick('.browser-tool-list button', '文件');
  await title('打开文件'); await layout('split'); await close();
  record('新聊天完整视图、配对的手动还原和文件标签', { project: 'alpha', chatId: a, oldProfileDefault: 'split' });

  await mouseClick('[data-project-id="beta"]');
  await wait(() => chatSelected('b-recent', '乙最近草稿'), 'Existing chat in second project');
  await menu('视图', '打开侧边聊天');
  await title('侧边聊天'); await layout('split'); await close();
  const b = await newChat('beta');
  await menu('视图', '打开终端');
  await title('终端'); await layout('full'); await close();
  record('第二项目已有聊天保持并排，新聊天打开右侧终端时完整展开', { project: 'beta', chatId: b });

  await stop(); await start();
  assert.equal(await state('activeProjectId'), 'beta');
  assert.equal((await state('library')).activeId, b);
  await settings(); assert.equal(await settingState(setting), 'true');
  await home();
  await mouseClick('.main-panel [aria-label="打开第三工作台"]');
  await layout('full'); await close();
  record('重启恢复设置并再次应用于真实标签区域', { project: 'beta', chatId: b });

  await mouseClick('[data-chat-id="b-recent"]');
  await wait(() => chatSelected('b-recent', '乙最近草稿'), 'Same-project history selected after closing full view');
  await mouseClick('.main-panel [aria-label="打开第三工作台"]');
  await layout('split'); await close();
  await mouseClick('[data-chat-id=' + quote(b) + ']');
  await wait(() => chatSelected(b, ''), 'Return to new chat in the same project');
  record('同项目历史聊天的标题栏打开不继承新聊天的全宽布局', { project: 'beta', historyChatId: 'b-recent' });

  await settings(); await focus(field); await press('Home'); await press('Enter');
  await wait(async () => (await saved()).terminalPlacement === 'bottom', 'Bottom terminal placement persisted');
  await home();
  await menu('视图', '打开终端');
  await wait(() => visible('.workbench-bottom-dock:not([hidden])'), 'Terminal is shown in bottom dock');
  await layout('closed');
  record('底部终端不转为右侧标签布局', { project: 'beta', terminalPlacement: 'bottom' });

  await settings(); await mouseClick(setting); await mouseClick(legacy);
  await wait(async () => { const p = await saved(); return p.defaultFullView && p.defaultFullViewForNewChatTabs === false; }, 'Settings remain independent');
  await home();
  await newChat('beta');
  await wait(() => evaluate('document.querySelector(".app-shell").classList.contains("rail-collapsed")'), 'Legacy new chat layout is still applied');
  await menu('视图', '新建浏览器标签页');
  await layout('split'); await title('新标签页');
  record('关闭新增选项恢复并排，原有新聊天收起侧栏设置独立生效', { project: 'beta' });
}

async function checkSettings() {
  await openShortcutSettings();
  await checkSearch();
  await mouseClick('[aria-label="主页"]');
  await addWebTab();
  await selectTab('1', 2, 0);
  await selectChat('1', 1, 'a-pinned', '甲置顶草稿');
  await selectChat('2', 1, 'a-recent', '甲最近草稿');
  await press('9', 1);
  assert.equal(await chatSelected('a-recent', '甲最近草稿'), true);
  await press('3', 2);
  await wait(() => evaluate('Boolean(document.querySelector(".file-browser"))'), 'Existing Ctrl+3 opens files');
  record('默认模式可切换标签和当前项目聊天', { project: 'alpha', keys: ['Ctrl+1', 'Alt+1', 'Alt+2'], unchangedAfter: 'Alt+9', existingBinding: 'Ctrl+3' });

  await openShortcutSettings();
  await changeMode('chats');
  await mouseClick('[aria-label="主页"]');
  await selectChat('1', 2, 'a-pinned', '甲置顶草稿');
  await selectTab('2', 1, 1);
  await mouseClick('[data-project-id="beta"]');
  await wait(() => chatSelected('b-recent', '乙最近草稿'), 'Project beta active');
  await selectChat('1', 2, 'b-pinned', '乙置顶草稿');
  await selectTab('1', 1, 0);
  assert.equal(await state('activeProjectId'), 'beta');
  assert.equal((await storedChats()).conversations.find(chat => chat.id === 'a-pinned').draft, '甲置顶草稿');
  record('切换数字模式立即生效，两个项目保持各自草稿', { projects: ['alpha', 'beta'], numberShortcutMode: (await saved()).numberShortcutMode });

  await stop();
  await start();
  await openShortcutSettings();
  assert.equal(await readValue(mode), 'chats');
  assert.equal((await saved()).shortcuts.files, 'Ctrl+3');
  await mouseClick('[aria-label="主页"]');
  await addWebTab();
  await selectChat('2', 2, 'b-recent', '乙最近草稿');
  await selectTab('1', 1, 0);
  assert.equal(await state('activeProjectId'), 'beta');
  record('选择聊天模式落盘并在重启后继续导航', { activeProject: 'beta', mode: 'chats', keys: ['Ctrl+2', 'Alt+1'] });

  await openShortcutSettings();
  await changeMode('tabs');
  await stop();
  await start();
  await openShortcutSettings();
  assert.equal(await readValue(mode), 'tabs');
  const viewport = { width: 1064, height: 660, deviceScaleFactor: 1, mobile: false };
  await page.command('Emulation.setDeviceMetricsOverride', viewport);
  await wait(() => evaluate(`innerWidth === 1064 && document.querySelector('.settings-detail').scrollWidth <= document.querySelector('.settings-detail').clientWidth && document.querySelector(${quote(mode)}).getBoundingClientRect().right <= innerWidth`), 'No horizontal overflow in shortcut settings');
  const { data } = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const screenshot = path.join(output, 'keyboard-settings.png');
  await fs.writeFile(screenshot, Buffer.from(data, 'base64'), { flag: 'wx' });
  await page.command('Emulation.clearDeviceMetricsOverride');
  await mouseClick('[aria-label="主页"]');
  await addWebTab();
  await selectTab('1', 2, 0);
  await selectChat('1', 1, 'b-pinned', '乙置顶草稿');
  record('切换标签模式重启复验及窄窗布局', { activeProject: 'beta', mode: 'tabs', keys: ['Ctrl+1', 'Alt+1'], screenshot, viewport });

}

const profileShortcut = async (id) => (await saved()).shortcuts[id];
const viewHeading = async (text) => wait(() => evaluate(`document.querySelector('.settings-detail-heading h1')?.textContent === ${quote(text)}`), `Settings: ${text}`);
const visible = selector => evaluate(`Boolean(document.querySelector(${quote(selector)})?.getClientRects().length)`);
const hasFocus = selector => evaluate(`document.activeElement === document.querySelector(${quote(selector)})`);
const tabSelected = index => evaluate(`document.querySelectorAll(${quote(tabs)})[${index}] === document.querySelector(${quote(activeTab)})`);

async function setBinding(id, label, value) {
  if (!await visible(search)) await openShortcutSettings();
  await focus(search);
  await press('a', 2);
  await page.command('Input.insertText', { text: label });
  const row = `.settings-detail [data-shortcut-id=${quote(id)}]`;
  await wait(() => evaluate(`document.querySelector(${quote(row)})?.querySelector('.settings-row-copy strong')?.textContent === ${quote(label)}`), `Shortcut row ${label}`);
  if (!value) await mouseClick(`${row} button[aria-label=${quote('移除'+label+'快捷键')}]`);
  else {
    await mouseClick(row + ' .shortcut-field button.secondary-button', '修改');
    await wait(() => evaluate(`document.querySelector(${quote(row + ' .shortcut-field kbd')})?.textContent === '请按组合键'`), 'Editor capture is active');
    const [key, mods] = value;
    await press(key, mods);
  }
  const expected = value ? value[2] : '';
  await wait(async () => await profileShortcut(id) === expected, `Binding persisted: ${id}=${expected}`);
}

async function menuHint(menu, label, expected) {
  await mouseClick('.app-menu-bar > .app-menu-slot > button', menu);
  assert.equal(await evaluate(`[...document.querySelectorAll('.app-menu-popover [role="menuitem"]')].find(item=>item.querySelector('span')?.textContent===${quote(label)})?.querySelector('kbd')?.textContent || ''`), expected);
  await press('Escape');
}

async function checkCommands() {
  await openShortcutSettings();
  await checkSearch();
  await setBinding('bottomPanel', '显示或隐藏底部面板', ['F8', 0, 'F8']);
  await setBinding('tabNext', '下一个标签页', ['PageDown', 2, 'Ctrl+PageDown']);
  await setBinding('newChatMenu', '新聊天（备用组合键）', ['n', 3, 'Ctrl+Alt+N']);
  await setBinding('newProject', '新建项目', ['F7', 0, 'F7']);
  await setBinding('openImport', '从其他 AI 应用导入', ['F6', 0, 'F6']);
  await setBinding('openMcp', 'MCP 配置', ['F5', 0, 'F5']);
  await setBinding('manageScheduled', '管理已安排任务', ['F4', 0, 'F4']);
  await setBinding('browserBack', '浏览器返回', ['PageUp', 3, 'Ctrl+Alt+PageUp']);
  await setBinding('browserForward', '浏览器前进', ['PageDown', 3, 'Ctrl+Alt+PageDown']);
  await setBinding('sidebar', '显示或隐藏侧边栏', ['F9', 0, 'F9']);
  await setBinding('browserNewTab', '新建浏览器标签页', null);
  await menuHint('文件', '新聊天', 'Ctrl+Alt+N');
  await menuHint('视图', '显示/隐藏底部面板', 'F8');
  await menuHint('视图', '新建浏览器标签页', '');
  record('设置自定义与清除后菜单即时显示实际绑定', { saved: ['bottomPanel', 'tabNext', 'newChatMenu', 'sidebar'], removed: 'browserNewTab', preserved: ['files', 'sideChat'] });

  await mouseClick('[aria-label="返回聊天"]');
  await wait(() => chatSelected('a-recent', '甲最近草稿'), 'First project visible');
  await press('F8');
  await wait(() => visible('.workbench-bottom-dock:not([hidden])'), 'Bottom panel opens');
  await press('F8');
  await wait(async () => !await visible('.workbench-bottom-dock:not([hidden])'), 'Bottom panel closes');
  await press('F9');
  await wait(() => evaluate('document.querySelector(".app-shell").classList.contains("rail-collapsed")'), 'Sidebar collapses');
  await press('F9');
  await wait(() => evaluate('!document.querySelector(".app-shell").classList.contains("rail-collapsed")'), 'Sidebar opens');
  await press('F7');
  await wait(() => visible('.project-editor'), 'Project form opens');
  assert.equal(await readValue('[aria-label="项目名称"]'), '');
  await mouseClick('.project-editor .project-editor-actions button', '取消');
  assert.equal(await state('activeProjectId'), 'alpha');
  await press('ArrowRight', 3);
  await wait(() => chatSelected('b-recent', '乙最近草稿'), 'Next project selects beta and its draft');
  await press('ArrowLeft', 3);
  await wait(() => chatSelected('a-recent', '甲最近草稿'), 'Previous project selects alpha and its draft');
  record('面板和项目快捷键触发真实操作且两个项目草稿保持独立', { projects: ['alpha', 'beta'], bindings: ['F8', 'F9', 'F7', 'Ctrl+Alt+→', 'Ctrl+Alt+←'] });

  await press('F6'); await viewHeading('导入');
  await press('F5'); await viewHeading('插件');
  await press('F4'); await wait(() => visible('.scheduled-sidebar-heading'), 'Scheduled tasks view');
  await press('/', 2); await viewHeading('键盘快捷键');
  await mouseClick('[aria-label="返回聊天"]');
  await press('s', 3);
  await wait(() => visible('.side-chat-view'), 'Side chat opens');
  await mouseClick('.browser-tabs [role="tab"]', '侧边聊天');
  await press('l', 1);
  await wait(() => hasFocus(input), 'Focus returns to main composer');
  assert.equal(await readValue(input), '甲最近草稿');
  record('快捷键打开导入、插件、定时任务和侧边聊天并回到主输入框', { bindings: ['F6', 'F5', 'F4', 'Ctrl+/', 'Ctrl+Alt+S', 'Alt+L'] });

  await stop(); await start();
  assert.equal(await profileShortcut('sidebar'), 'F9');
  assert.equal(await profileShortcut('tabNext'), 'Ctrl+PageDown');
  assert.equal(await profileShortcut('browserNewTab'), '');
  await menuHint('文件', '新聊天', 'Ctrl+Alt+N');
  await press('t', 2);
  assert.equal(await evaluate(`document.querySelectorAll(${quote(tabs)}).length`), 1);
  await addWebTab();
  await press('PageDown', 2);
  await wait(() => tabSelected(0), 'Remapped next tab wraps');
  await press('Tab', 10);
  await wait(() => tabSelected(1), 'Previous tab does not use a hidden tab');
  await focus('[aria-label="搜索或输入网址"]');
  await press('w', 2);
  await wait(() => evaluate(`document.querySelectorAll(${quote(tabs)}).length === 1`), 'Panel close command closes the tab');
  await press('ArrowRight', 3);
  await wait(() => chatSelected('b-recent', '乙最近草稿'), 'Next project still works after restart');
  await press('n', 2);
  assert.equal(await readValue(input), '乙最近草稿');
  await wait(async () => (await storedChats()).activeId === 'b-recent', 'Project switching is persisted before opening the draft');
  const beforeDraft = await storedChats();
  await press('n', 3);
  await wait(async () => await readValue(input) === '' && await visible('.composer-area.has-draft-scope') && await hasFocus(input), 'New shortcut opens an unsent chat draft');
  assert.equal(await evaluate('document.querySelector(".draft-project-trigger span")?.textContent'), '项目乙');
  const library = await storedChats();
  assert.deepEqual(library, beforeDraft, 'Opening an unsent draft does not modify saved chat history');
  assert.equal(library.conversations.find(item => item.id === 'a-recent').draft, '甲最近草稿');
  assert.equal(library.conversations.find(item => item.id === 'b-recent').draft, '乙最近草稿');
  record('重启后新键生效、旧键与清除项停用并在项目乙打开未发送的聊天草稿', { keys: ['Ctrl+PageDown', 'Ctrl+Shift+Tab', 'Ctrl+W', 'Ctrl+Alt+N'], project: 'beta', chatCount: library.conversations.length });
}

async function checkWebFocus(checkChatTabsFromPage = false) {
  server = http.createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><meta charset="utf-8"><title>数字快捷键验收网页</title><main style="font:16px system-ui;padding:24px"><h2>数字快捷键验收</h2><label>点此聚焦 <input id="sample" value="local test"></label></main>');
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const url = `http://127.0.0.1:${server.address().port}/shortcut-fixture`;
  const address = '[aria-label="搜索或输入网址"]';
  await mouseClick(address);
  await page.command('Input.insertText', { text: url });
  await wait(async () => await readValue(address) === url, 'Address field contains the local test URL');
  await mouseClick('.browser-search-suggestion');
  const webTarget = await wait(async () => (await targets()).find(target => target.url === url), 'Real embedded page target');
  await wait(() => evaluate(`document.querySelector(${quote(activeTab)})?.textContent.includes('数字快捷键验收网页')`), 'Loaded embedded page visible');
  const webSocket = await attach(webTarget);
  let inspectorSocket;
  try {
    const web = connect(webSocket);
    let sendWebKey, focusWebContents;
    if (webElectronInput) {
      inspectorSocket = await attach(await wait(async () => (await (await fetch(`http://127.0.0.1:${inspectPort}/json/list`)).json()).find(target => target.type === 'node'), 'Isolated Electron main inspector', 8000));
      const inspector = connect(inspectorSocket);
      assert.equal(await inspector.evaluate('process.pid'), app.pid);
      const findWebContents = `const api = process.getBuiltinModule('module').createRequire(process.resourcesPath + '/app.asar/package.json')('electron');
        const contents = api.webContents.getAllWebContents().find(item => item.getURL() === ${quote(url)});`;
      focusWebContents = () => inspector.evaluate(`(() => {
        ${findWebContents}
        if (!contents || !api.BrowserWindow.getFocusedWindow()) return false;
        contents.focus();
        return api.webContents.getFocusedWebContents() === contents;
      })()`);
      sendWebKey = async (keyCode, modifiers) => {
        const result = await inspector.evaluate(`(() => {
          ${findWebContents}
          if (!contents || api.webContents.getFocusedWebContents() !== contents || !api.BrowserWindow.getFocusedWindow()) return false;
          contents.sendInputEvent({ type:'keyDown', keyCode:${quote(keyCode)}, modifiers:${quote(modifiers)} });
          return true;
        })()`);
        assert.equal(result, true, 'Targeted Electron input uses the focused test webpage');
      };
    }
    const focusWeb = async label => {
      if (webElectronInput) {
        await web.command('Page.bringToFront');
        const point = await web.evaluate(`(() => { const { x,y,width,height } = document.querySelector('#sample').getBoundingClientRect(); return { x:x+width/2,y:y+height/2 }; })()`);
        for (const type of ['mousePressed', 'mouseReleased']) await web.command('Input.dispatchMouseEvent', { ...point, type, button:'left', clickCount:1 });
        await wait(focusWebContents, 'Focused Electron WebContentsView', 8000);
      } else console.log(`READY PID ${app.pid}, ${url}: focus the local webpage input for ${label}`);
      await wait(() => web.evaluate('document.hasFocus() && document.activeElement?.id === "sample"'), `Embedded webpage has focus for ${label}`, webElectronInput ? 8000 : 45000);
      console.log(`READY ${label}: embedded webpage input has focus`);
    };
    const key = checkChatTabsFromPage ? 'Ctrl+Shift+]' : 'Ctrl+2';
    await focusWeb(key);
    if (sendWebKey) await sendWebKey(']', ['control', 'shift']);
    await wait(() => tabSelected(1), `Embedded ${key} switches tab`, webElectronInput ? 8000 : 45000);
    if (checkChatTabsFromPage) {
      await selectTab('1', 2, 0);
      await focusWeb('Ctrl+Alt+B');
      if (sendWebKey) await sendWebKey('B', ['control', 'alt']);
      await wait(() => hasFocus(input), 'Embedded Ctrl+Alt+B moves focus to chat', webElectronInput ? 8000 : 45000);
      assert.equal(await web.evaluate('document.hasFocus()'), false);
      assert.equal(await tabSelected(0), true);
      assert.equal(await readValue(input), '乙最近草稿');
    }
    assert.equal(await web.evaluate('document.querySelector("#sample")?.value'), 'local test');
    assert.equal(await state('activeProjectId'), 'beta');
  } finally { inspectorSocket?.close(); webSocket.close(); }
  if (checkChatTabsFromPage) record('从原生网页输入框切换标签并返回聊天，网页和项目草稿保留', { input: webElectronInput ? 'CDP mouse and Electron WebContentsView.sendInputEvent' : 'Windows native mouse and keyboard', keys: ['Ctrl+Shift+]', 'Ctrl+Alt+B'], site: '127.0.0.1', project: 'beta' });
  else record('内置网页获得焦点后仍可按组合键切换标签', { input: 'Windows native mouse and keyboard', key: 'Ctrl+2', site: '127.0.0.1', project: 'beta' });
}

async function checkWebCommands() {
  await openShortcutSettings();
  if (!historyOnly) await setBinding('tabNext', '下一个标签页', ['F8', 0, 'F8']);
  await setBinding('browserBack', '浏览器返回', ['F6', 0, 'F6']);
  await setBinding('browserForward', '浏览器前进', ['F7', 0, 'F7']);
  await stop();
  await start();
  if (!historyOnly) assert.equal(await profileShortcut('tabNext'), 'F8');
  assert.equal(await profileShortcut('browserBack'), 'F6');
  assert.equal(await profileShortcut('browserForward'), 'F7');
  await mouseClick('[data-project-id="beta"]');
  await wait(() => chatSelected('b-recent', '乙最近草稿'), 'Second project active');

  const visits = new Map();
  server = http.createServer((request, response) => {
    const id = request.url.slice(1);
    if (!['first', 'second', 'other-tab'].includes(id)) {
      response.writeHead(404).end();
      return;
    }
    const load = (visits.get(id) || 0) + 1;
    visits.set(id, load);
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=600' });
    response.end(`<!doctype html><meta charset="utf-8"><title>验收 ${id}</title><main style="font:16px system-ui;padding:24px" data-load="${load}"><h2>验收 ${id}</h2><label>聚焦输入框 <input id="sample" value="${id}"></label></main>`);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const localUrl = id => `http://127.0.0.1:${server.address().port}/${id}`;
  const openPage = async id => {
    const address = '[aria-label="搜索或输入网址"]';
    await mouseClick(address);
    await press('a', 2);
    await page.command('Input.insertText', { text: localUrl(id) });
    await wait(async () => await readValue(address) === localUrl(id), `Address for ${id}`);
    await mouseClick('.browser-search-suggestion');
    await wait(() => evaluate(`document.querySelector(${quote(activeTab)})?.textContent.includes(${quote('验收 ' + id)})`), `Loaded ${id}`);
    return wait(async () => (await targets()).find(target => target.url === localUrl(id)), `Web contents for ${id}`);
  };
  await openPage('first');
  const historyTarget = await openPage('second');
  let otherSocket;
  const historySocket = await attach(historyTarget);
  try {
    const historyPage = connect(historySocket);
    const nativeFocus = async (web, id, key) => {
      console.log(`READY PID ${app.pid} ${localUrl(id)}: focus the local webpage input for ${key}`);
      await wait(() => web.evaluate('document.hasFocus() && document.activeElement?.id === "sample"'), `Native input focus for ${key}`, 90000);
      console.log(`READY ${key} on ${id}`);
    };
    const historyAt = id => historyPage.evaluate(`location.href === ${quote(localUrl(id))} && document.querySelector('#sample')?.value === ${quote(id)}`);
    if (!historyOnly) {
      await addWebTab();
      const otherTarget = await openPage('other-tab');
      await selectTab('1', 2, 0);
      otherSocket = await attach(otherTarget);
      const otherPage = connect(otherSocket);
      await nativeFocus(historyPage, 'second', 'Ctrl+2');
      await wait(() => tabSelected(1), 'Native Ctrl+2 selects second tab', 60000);
      await nativeFocus(otherPage, 'other-tab', 'F8');
      await wait(() => tabSelected(0), 'Native F8 wraps to first tab', 60000);
      assert.equal(await otherPage.evaluate('document.querySelector("#sample")?.value'), 'other-tab');
      assert.equal(await state('activeProjectId'), 'beta');
      record('内置网页有焦点时可使用数字键和重启恢复的组合键切换标签', { keys: ['Ctrl+2', 'F8'], project: 'beta', input: 'Windows native mouse and keyboard' });
    }

    await nativeFocus(historyPage, 'second', 'F6');
    await wait(() => historyAt('first'), 'Native F6 returned to first page', 60000);
    await nativeFocus(historyPage, 'first', 'F7');
    await wait(() => historyAt('second'), 'Native F7 advanced to second page', 60000);
    const previousLoads = visits.get('second');
    await nativeFocus(historyPage, 'second', 'Ctrl+Shift+R');
    await wait(async () => visits.get('second') > previousLoads && await historyPage.evaluate(`Number(document.querySelector('main')?.dataset.load) > ${previousLoads}`), 'Force reload retrieved a fresh response', 60000);
    assert.equal(await tabSelected(0), true);
    assert.equal(await state('activeProjectId'), 'beta');
    assert.equal((await storedChats()).conversations.find(chat => chat.id === 'a-recent').draft, '甲最近草稿');
    assert.equal((await storedChats()).conversations.find(chat => chat.id === 'b-recent').draft, '乙最近草稿');
    record('网页内的返回、前进和强制刷新实际执行并保留双项目草稿', { keys: ['F6', 'F7', 'Ctrl+Shift+R'], project: 'beta', freshRequests: visits.get('second') - previousLoads });
  } finally {
    historySocket.close();
    otherSocket?.close();
  }
}

(async () => {
  try { await main(); }
  catch (error) { report.error = error.message; console.error(error); process.exitCode = 1; }
  finally {
    try { await stop(); }
    catch (error) { console.error(error); report.status = '未测试'; process.exitCode = 1; }
    if (server) await new Promise(resolve => server.close(resolve));
    if (fixture && process.env.SCODEX_SHORTCUT_KEEP_FIXTURE !== '1') {
      try {
        const resolved = await fs.realpath(fixture);
        assert.equal(path.dirname(resolved), output);
        assert.ok(path.basename(resolved).startsWith('fixture-'));
        await fs.rm(resolved, { recursive: true });
        report.fixtureCleaned = true;
      } catch (error) { console.error(error); report.fixtureCleaned = false; }
    }
    if (fixture) await fs.writeFile(path.join(output, 'actual-ui.json'), quote(report, null, 2) + '\n', { flag: 'wx' });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
