const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');

const root = path.resolve(__dirname, '..');
const round = path.join(root, 'release/round-1.3.81');
const executable = path.resolve(process.env.SCODEX_SEARCH_EXE || path.join(round, 'candidate-r12/win-unpacked/Scodex工作台.exe'));
const output = path.resolve(process.env.SCODEX_SEARCH_OUTPUT || path.join(round, 'search-settings-r12-ui'));
const relativeOutput = path.relative(round, output);
const testPermissions = process.env.SCODEX_SEARCH_PERMISSIONS === '1';
const testRecentNavigation = process.env.SCODEX_SEARCH_NAVIGATION === '1';
const testCommandSearch = process.env.SCODEX_SEARCH_PALETTE === '1';
assert.ok(relativeOutput && !relativeOutput.startsWith('..') && !path.isAbsolute(relativeOutput));
const fixture = path.join(output, 'fixture-' + randomUUID());
const profile = path.join(fixture, 'profile');
const configRoot = path.join(fixture, 'config');
const parent = path.join(fixture, 'parent');
const nested = path.join(parent, 'nested');
const sibling = path.join(parent, 'sibling');
const paths = { parent, nested, sibling };
const configPath = directory => path.join(directory, '.scodex', 'codex-settings.json');
const profileSettings = path.join(profile, 'settings.json');
const report = { version: require('../package.json').version, executable, status: '未测试', checks: [] };
let app, socket, page, fixtureOwned = false;
const note = name => report.checks.push({ name, status: '成功' });
const read = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const sha256 = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
const state = expression => page.evaluate('window.scodex.getAppState().then(state => ' + expression + ')');
const click = selector => page.evaluate(`(() => { const item = document.querySelector(${JSON.stringify(selector)}); if (!item || item.disabled) throw Error('Button unavailable'); item.click(); })()`);
const clickLabel = (selector, label) => page.evaluate(`(() => { const item = [...document.querySelectorAll(${JSON.stringify(selector)})].find(button => button.textContent.trim() === ${JSON.stringify(label)}); if (!item || item.disabled) throw Error('Button unavailable: ' + ${JSON.stringify(label)}); item.click(); })()`);

async function launch() {
  const port = await freePort();
  app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--disable-gpu'], {
    windowsHide: true, stdio: 'ignore',
    env: { ...process.env, SCODEX_HOME: configRoot, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'rules') },
  });
  const target = await wait(async () => (await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json()))
    .find(item => item.type === 'page' && item.url.startsWith('file:')), 'Workbench page', 45000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket);
  await wait(() => page.evaluate('Boolean(document.querySelector(".task-topbar"))'), 'Workbench ready');
  assert.equal(await state('state.version'), report.version);
}

async function stop() {
  if (page && app?.exitCode === null) await page.evaluate('window.scodex.quitApp()').catch(() => {});
  if (app?.exitCode === null) await wait(() => app.exitCode !== null || app.signalCode !== null, 'Workbench exit', 15000);
  socket?.close(); socket = null; page = null;
}

async function selectProject(id) {
  await click(`[data-project-id=${JSON.stringify(id)}]`);
  await wait(async () => (await state('state.activeProjectId')) === id && await page.evaluate('Boolean(document.querySelector(".composer-plus"))'), 'Select ' + id);
}

async function fillSearch(selector, value) {
  await click(selector);
  await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).select()`);
  await page.command('Input.insertText', { text: value });
}

async function openAgentSettings() {
  await clickLabel('.app-menu-trigger', '编辑');
  await page.evaluate('[...document.querySelectorAll(".app-menu-popover [role=menuitem]")].find(item => item.textContent.trim().startsWith("设置")).click()');
  await wait(() => page.evaluate('Boolean(document.querySelector(".settings-category-list"))'), 'Settings visible');
  await clickLabel('.settings-category', '配置');
  await wait(() => page.evaluate('Boolean(document.querySelector("[aria-label=配置范围]"))'), 'Agent settings visible');
  await selectValue('配置范围', 'workspace');
}

async function selectValue(label, value) {
  await page.evaluate(`(() => { const item = document.querySelector(${JSON.stringify(`[aria-label="${label}"]`)}); if (!item || item.disabled) throw Error('Select unavailable: ' + ${JSON.stringify(label)}); item.value = ${JSON.stringify(value)}; item.dispatchEvent(new Event('change', { bubbles: true })); })()`);
}

async function withReader(file, share, action) {
  const script = `$share = [IO.FileShare]::${share}; $stream = [IO.File]::Open($env:SCODEX_UI_LOCK_FILE, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share); try { [Console]::WriteLine('ready'); [void][Console]::ReadLine() } finally { $stream.Dispose() }`;
  const reader = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, SCODEX_UI_LOCK_FILE: file },
  });
  let text = '';
  reader.stdout.on('data', chunk => { text += chunk; });
  const exit = new Promise((resolve, reject) => { reader.once('error', reject); reader.once('exit', resolve); });
  try {
    await Promise.race([wait(() => text.includes('ready'), 'Windows reader', 5000), exit.then(() => { throw new Error('Reader exited before ready'); })]);
    return await action();
  } finally {
    reader.stdin.end('\n');
    await exit;
  }
}

async function setup() {
  await fs.mkdir(output, { recursive: true });
  await fs.mkdir(fixture); fixtureOwned = true;
  await Promise.all([profile, configRoot, path.dirname(configPath(parent)), nested, sibling].map(directory => fs.mkdir(directory, { recursive: true })));
  const now = new Date().toISOString();
  const projects = Object.entries(paths).map(([id, directory]) => ({ id, name: id, path: directory, createdAt: now, updatedAt: now }));
  await fs.writeFile(profileSettings, JSON.stringify({ workspaceRoot: nested, activeProjectId: 'nested', projects, preferences: { closeConfirmation: 'never', closeToTray: false } }));
  await fs.writeFile(configPath(parent), JSON.stringify({ webSearch: 'cached', sandboxMode: 'read-only' }));
  await fs.writeFile(path.join(configRoot, 'codex-settings.json'), JSON.stringify({ approvalPolicy: 'never' }));
  const content = '前文 "查找"  alpha\n\tC:\\work\\[note].md  后文';
  const chat = (id, projectId, title, message) => ({ id, projectId, title, createdAt: now, updatedAt: now, messages: [{ id: id + '-message', role: 'user', content: message, createdAt: now }] });
  await fs.writeFile(path.join(profile, 'conversations.json'), JSON.stringify({ version: 2, activeId: 'nested-chat', conversations: [
    chat('nested-chat', 'nested', '子项目命中', content), chat('sibling-chat', 'sibling', '相邻项目命中', content),
    chat('no-match', 'nested', '不匹配', '另一条消息'),
    ...(testRecentNavigation || testCommandSearch ? recentSearchFixtures(now, content) : []),
    ...(testCommandSearch ? paletteSearchFixtures(now, content) : []),
  ] }));
  await fs.writeFile(path.join(nested, 'project-sentinel.txt'), 'nested');
  await fs.writeFile(path.join(sibling, 'project-sentinel-other.txt'), 'sibling');
}

async function main() {
  await setup();
  await launch();
  if (testCommandSearch) await checkCommandSearch();
  else if (testRecentNavigation) await checkRecentNavigation();
  else if (testPermissions) await checkPermissionProfiles();
  else await checkProjectSearchAndSettings();
  report.executableSha256 = await sha256(executable);
  report.asarSha256 = await sha256(path.join(path.dirname(executable), 'resources', 'app.asar'));
  report.status = '成功';
}

function recentSearchFixtures(now, literalContent) {
  const message = (id, role, content) => ({ id, role, content, createdAt: now });
  const filler = prefix => Array.from({ length: 16 }, (_, index) => message(`${prefix}-filler-${index}`, 'user', `其余消息 ${index + 1}`));
  const makeChat = (id, title, messages, extra = {}) => ({ id, title, messages, projectId: 'nested', createdAt: now, updatedAt: now, ...extra });
  return [
    makeChat('jump-chat', '项目交接标题', [
      message('jump-older', 'user', literalContent),
      message('jump-latest-match', 'assistant', literalContent),
      ...filler('jump'),
    ]),
    makeChat('draft-search-chat', '待办事项', [], { draft: '尚未发送的独特草稿词' }),
    makeChat('archive-search-chat', '旧项目记录', [message('archive-match', 'user', '归档正文关键字')], { archivedAt: now }),
    makeChat('active-long-chat', '当前长对话', [
      message('active-match', 'user', '同一对话跳转标记'), ...filler('active'),
    ]),
  ];
}

async function checkRecentNavigation() {
  const input = '[aria-label="搜索对话"]';
  const recentButton = '[aria-label="查看任务与未读聊天"]';
  const search = async value => {
    await fillSearch(input, value);
    await wait(() => page.evaluate(`document.querySelector(${JSON.stringify(input)})?.value === ${JSON.stringify(value)}`), 'Recent query entered');
  };
  const result = id => `.recent-view .history-card[data-chat-id="${id}"] .history-open`;
  const mark = async (id, part, text) => wait(() => page.evaluate(`document.querySelector(${JSON.stringify(`${result(id)} ${part} mark`)})?.textContent === ${JSON.stringify(text)}`), `Highlighted ${id} ${part}`);
  const enter = async selector => {
    await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    const event = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
    await page.command('Input.dispatchKeyEvent', { ...event, type: 'keyDown', text: '\r', unmodifiedText: '\r' });
    await page.command('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
  };

  await click(recentButton);
  await search('"查找"  alpha C:\\work\\[note].md');
  await mark('jump-chat', 'span', '"查找" alpha C:\\work\\[note].md');
  assert.equal(await page.evaluate('document.querySelector(".recent-search [role=status]").textContent'), '2 个对话');
  assert.equal(await page.evaluate(`Boolean(document.querySelector(${JSON.stringify(result('sibling-chat'))}))`), false);
  await page.command('Emulation.setDeviceMetricsOverride', { width: 650, height: 670, deviceScaleFactor: 1, mobile: false });
  assert.ok(await page.evaluate(`(() => {
    const search = document.querySelector('.recent-search');
    const mark = document.querySelector(${JSON.stringify(`${result('jump-chat')} span mark`)});
    return innerWidth === 650 && search.getBoundingClientRect().right <= innerWidth
      && search.scrollWidth <= search.clientWidth + 1 && mark.getBoundingClientRect().right <= innerWidth;
  })()`));
  await page.command('Emulation.clearDeviceMetricsOverride');
  await enter(result('jump-chat'));
  await focusedMessage('jump-latest-match');
  await wait(async () => (await read(path.join(profile, 'conversations.json'))).activeId === 'jump-chat', 'Selected conversation persisted');
  note('literal-body-highlight-keyboard-opens-newest-matching-message-in-another-chat');

  await click(recentButton);
  await search('找不到的查询');
  await wait(() => page.evaluate('document.querySelector(".history-empty p")?.textContent === "没有找到匹配的对话。"'), 'No matching conversation');
  await click('[aria-label="清除搜索"]');
  assert.equal(await page.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(input)}) && document.activeElement.value === ''`), true);
  await wait(() => page.evaluate('document.querySelectorAll(".recent-view .history-card").length === 5'), 'Unfiltered conversations');
  await search('需要用 Esc 清除');
  const escape = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 };
  await page.command('Input.dispatchKeyEvent', { ...escape, type: 'keyDown' });
  await page.command('Input.dispatchKeyEvent', { ...escape, type: 'keyUp' });
  await wait(() => page.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(input)}) && document.activeElement.value === ''`), 'Escape clears and preserves focus');
  note('no-results-clear-button-escape-and-focus');

  await search('项目交接标题');
  await mark('jump-chat', 'strong', '项目交接标题');
  await click(result('jump-chat'));
  await wait(() => page.evaluate(`(() => {
    const scroll = document.querySelector('.conversation-scroll');
    return scroll && Boolean(scroll.querySelector('[data-message-id="jump-filler-15"]'))
      && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 48;
  })()`), 'Title hit opens at latest message');
  await click(recentButton);
  await search('独特草稿词');
  await mark('draft-search-chat', 'span', '独特草稿词');
  await click(result('draft-search-chat'));
  await wait(() => page.evaluate('document.querySelector("[aria-label=输入工作内容]")?.value === "尚未发送的独特草稿词"'), 'Draft is displayed');
  note('title-match-latest-view-and-draft-restored');

  await click(recentButton);
  await click(result('active-long-chat'));
  await wait(() => page.evaluate('Boolean(document.querySelector("[data-message-id=active-filler-15]"))'), 'Long conversation is active');
  await click(recentButton);
  await search('同一对话跳转标记');
  await click(result('active-long-chat'));
  await focusedMessage('active-match');
  note('same-active-chat-body-match-locates-an-older-message');

  await click(recentButton);
  await click('.recent-archive-toggle');
  await search('归档正文关键字');
  await mark('archive-search-chat', 'span', '归档正文关键字');
  await click(result('archive-search-chat'));
  await wait(async () => {
    const library = await state('state.library');
    return library.activeId === 'active-long-chat'
      && library.conversations.some(chat => chat.id === 'archive-search-chat' && chat.archivedAt)
      && await page.evaluate('Boolean(document.querySelector(".recent-view"))');
  }, 'Archived search leaves the main conversation active');
  await assertDetachedArchive();
  note('archived-result-opens-the-detached-chat');
}

async function focusedMessage(id) {
  let position;
  try {
    await wait(async () => {
      position = await page.evaluate(`(() => {
        const scroll = document.querySelector('.conversation-scroll');
        const row = scroll?.querySelector('[data-message-id=${JSON.stringify(id)}]');
        return {
          recent: Boolean(document.querySelector('.recent-view')),
          focus: document.activeElement?.getAttribute('aria-label'),
          found: Boolean(row),
          offset: row && row.getBoundingClientRect().top - scroll.getBoundingClientRect().top,
          distanceFromEnd: scroll && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop,
          notice: document.querySelector('.toast')?.textContent || '',
        };
      })()`);
      return position.found && position.focus === '聊天消息' && position.offset >= 0 && position.offset <= 45 && position.distanceFromEnd > 120;
    }, `Timeline positioned at ${id}`);
  } catch (error) {
    throw new Error(`${error.message}: ${JSON.stringify(position)}; active=${await state('state.library.activeId')}`);
  }
}

async function assertDetachedArchive() {
  const target = await wait(async () => {
    const debuggerUrl = new URL(socket.url);
    const pages = await fetch(`http://${debuggerUrl.host}/json/list`).then(response => response.json());
    return pages.find(item => item.type === 'page' && item.url.includes('workspaceWindow=chat'));
  }, 'Archived chat detached window');
  const archiveSocket = new WebSocket(target.webSocketDebuggerUrl);
  try {
    await new Promise((resolve, reject) => { archiveSocket.addEventListener('open', resolve, { once: true }); archiveSocket.addEventListener('error', reject, { once: true }); });
    const archivePage = connect(archiveSocket);
    await wait(() => archivePage.evaluate('document.querySelector(".detached-heading")?.textContent.includes("旧项目记录") && document.body.innerText.includes("归档正文关键字")'), 'Archived conversation content rendered');
  } finally {
    archiveSocket.close();
  }
}

function paletteSearchFixtures(now, literalContent) {
  const message = (id, content) => ({ id, role: 'user', content, createdAt: now });
  return [
    { id: 'independent-chat', projectId: '', title: '文件与代码笔记', createdAt: now, updatedAt: now,
      messages: [message('independent-message', '独立任务记录')] },
    { id: 'cross-scope-chat', projectId: 'sibling', title: '跨项目长对话', createdAt: now, updatedAt: now,
      messages: [message('cross-scope-hit', literalContent), message('same-view-hit', '保持当前聊天并跳转标记'),
        ...Array.from({ length: 16 }, (_, index) => message(`cross-scope-filler-${index}`, `后续消息 ${index + 1}`))] },
  ];
}

async function checkCommandSearch() {
  const dialog = '.command-palette[open]';
  const input = `${dialog} [role="combobox"]`;
  const opener = 'button.icon-button[aria-label="搜索工具与聊天"]';
  const option = id => `${dialog} #command-chat-${id}`;
  const tool = `${dialog} #command-tool-files`;
  const closeButton = `${dialog} [aria-label="关闭搜索"]`;
  const opened = () => page.evaluate(`Boolean(document.querySelector(${JSON.stringify(dialog)}))`);
  const text = selector => page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent`);
  const selected = () => page.evaluate(`document.querySelector(${JSON.stringify(input)})?.getAttribute('aria-activedescendant')`);
  const focused = selector => page.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(selector)})`);
  const press = async (key, virtualKey, { modifiers = 0, text } = {}) => {
    const code = key.length === 1 ? `Key${key.toUpperCase()}` : key;
    const event = { key, code, windowsVirtualKeyCode: virtualKey, nativeVirtualKeyCode: virtualKey, modifiers };
    await page.command('Input.dispatchKeyEvent', { ...event, type: 'keyDown', ...(text ? { text, unmodifiedText: text } : {}) });
    await page.command('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
  };
  const enter = () => press('Enter', 13, { text: '\r' });
  const open = async () => {
    await page.evaluate(`document.querySelector(${JSON.stringify(opener)}).focus()`);
    await click(opener);
    await wait(() => focused(input), 'Search input focused');
  };
  const search = async value => {
    await fillSearch(input, value);
    await wait(() => page.evaluate(`document.querySelector(${JSON.stringify(input)})?.value === ${JSON.stringify(value)}`), 'Palette query entered');
  };
  const history = () => read(path.join(profile, 'conversations.json'));

  await press('P', 80, { modifiers: 10 });
  await wait(() => focused(input), 'Ctrl+Shift+P focuses the command search');
  assert.equal(await text(`${dialog} [aria-label="聊天"]`), undefined);
  await search('文件与代码');
  assert.match(await text(`${tool} kbd`), /Ctrl.*P/);
  assert.equal(await text(`${option('independent-chat')} strong mark`), '文件与代码');
  assert.match(await text(option('independent-chat')), /独立对话/);
  assert.equal(await selected(), 'command-tool-files');
  await press('ArrowUp', 38);
  assert.equal(await selected(), 'command-chat-independent-chat');
  await press('ArrowDown', 40);
  assert.equal(await selected(), 'command-tool-files');
  await enter();
  await wait(() => page.evaluate('Boolean(document.querySelector(".workspace-root-button"))'), 'Tool opened by Enter');
  assert.equal(await opened(), false);
  note('shortcut-combined-results-and-arrow-selection-to-open-a-tool');

  await open();
  await search('不存在的搜索结果_1759');
  assert.equal(await text(`${dialog} [role="status"]`), '没有匹配的工具或聊天');
  await enter();
  assert.equal(await focused(input), true);
  await press('Escape', 27);
  await wait(() => focused(opener), 'Escape restores search opener focus');
  assert.equal(await opened(), false);
  await open();
  await press('Tab', 9);
  assert.equal(await focused(closeButton), true);
  await enter();
  await wait(() => focused(opener), 'Close button restores search opener focus');
  assert.equal(await opened(), false);
  assert.ok(await page.evaluate('Boolean(document.querySelector(".workspace-root-button"))'));
  note('no-results-and-keyboard-dismissal-restore-focus');

  await open();
  const literal = '"查找"  alpha C:\\work\\[note].md';
  await search(literal);
  assert.equal(await text(`${option('cross-scope-chat')} .command-chat-snippet mark`), '"查找" alpha C:\\work\\[note].md');
  assert.match(await text(option('nested-chat')), /nested/);
  assert.match(await text(option('cross-scope-chat')), /sibling/);
  await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 480, deviceScaleFactor: 1, mobile: false });
  assert.ok(await page.evaluate(`(() => {
    const dialog = document.querySelector('.command-palette');
    const list = dialog.querySelector('.command-list');
    const footer = dialog.querySelector('footer');
    const row = dialog.querySelector('#command-chat-cross-scope-chat');
    return innerWidth === 390 && dialog.getBoundingClientRect().right <= innerWidth
      && footer.getBoundingClientRect().bottom <= dialog.getBoundingClientRect().bottom
      && list.scrollWidth <= list.clientWidth + 1 && row.getBoundingClientRect().right <= innerWidth;
  })()`));
  await page.command('Emulation.clearDeviceMetricsOverride');
  await click(option('cross-scope-chat'));
  await focusedMessage('cross-scope-hit');
  await wait(async () => (await read(profileSettings)).activeProjectId === 'sibling'
    && (await history()).activeId === 'cross-scope-chat', 'Project and selected conversation persisted');
  note('literal-body-highlight-narrow-layout-and-cross-project-message-jump');

  await open();
  await search('保持当前聊天并跳转');
  assert.equal(await selected(), 'command-chat-cross-scope-chat');
  await enter();
  await focusedMessage('same-view-hit');
  assert.equal(await opened(), false);
  assert.equal((await history()).activeId, 'cross-scope-chat');
  note('same-active-chat-keyboard-jump-focuses-the-matching-message');

  await open();
  await search('文件与代码笔记');
  assert.equal(await text(`${option('independent-chat')} strong mark`), '文件与代码笔记');
  await enter();
  await wait(async () => (await history()).activeId === 'independent-chat'
    && !(await state('state.activeProjectId')) && await page.evaluate('Boolean(document.querySelector("[data-message-id=independent-message]"))'), 'Independent conversation opened');
  await open();
  await search('独特草稿词');
  assert.equal(await text(`${option('draft-search-chat')} .command-chat-snippet mark`), '独特草稿词');
  await enter();
  await wait(async () => (await history()).activeId === 'draft-search-chat'
    && await page.evaluate('document.querySelector("[aria-label=输入工作内容]")?.value === "尚未发送的独特草稿词"'), 'Draft restored');
  note('title-opens-independent-conversation-and-draft-restores-composer');

  await open();
  await search('归档正文关键字');
  assert.match(await text(option('archive-search-chat')), /nested · 已归档/);
  await enter();
  await assertDetachedArchive();
  assert.equal(await state('state.library.activeId'), 'draft-search-chat');
  assert.ok((await history()).conversations.find(chat => chat.id === 'archive-search-chat')?.archivedAt);
  note('archive-result-opens-detached-window-and-keeps-main-chat');
}

async function checkProjectSearchAndSettings() {
  const display = '"查找" alpha C:\\work\\[note].md';
  const query = '"查找"  alpha C:\\work\\[note].md';
  await click('.composer-plus');
  await fillSearch('#composer-search', query);
  const composerMatches = await wait(() => page.evaluate(`(() => { const text = document.querySelector('#composer-tools-popover')?.innerText || ''; return text.includes(${JSON.stringify(display)}) && text; })()`), 'Composer matching snippet');
  assert.match(composerMatches, /子项目命中/);
  assert.doesNotMatch(composerMatches, /相邻项目命中|不匹配/);
  note('composer-whitespace-and-literal-punctuation');
  await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await click('[aria-label="查看任务与未读聊天"]');
  await fillSearch('[aria-label="搜索对话"]', query);
  const recent = await wait(() => page.evaluate('document.querySelector(".history-card[data-chat-id=nested-chat] .history-open span")?.innerText'), 'Recent match');
  assert.ok(recent.includes(display));
  assert.equal(await page.evaluate('document.querySelectorAll(".history-card").length'), 1);
  note('recent-search-current-project-and-normalized-snippet');
  const firstFiles = await page.evaluate('window.scodex.searchWorkspace("project-sentinel")');
  assert.deepEqual(firstFiles.items.map(item => item.name), ['project-sentinel.txt']);
  await selectProject('sibling');
  const siblingFiles = await page.evaluate('window.scodex.searchWorkspace("project-sentinel")');
  assert.deepEqual(siblingFiles.items.map(item => item.name), ['project-sentinel-other.txt']);
  await click('.composer-plus');
  await fillSearch('#composer-search', query);
  const siblingChat = await wait(() => page.evaluate('document.querySelector("#composer-tools-popover")?.innerText.includes("相邻项目命中") && document.querySelector("#composer-tools-popover").innerText'), 'Sibling match');
  assert.doesNotMatch(siblingChat, /子项目命中/);
  note('file-and-chat-search-switch-projects');
  await selectProject('nested');
  await openAgentSettings();
  const parentBefore = await fs.readFile(configPath(parent), 'utf8');
  const scope = await state('state.agentSettingsScopes.workspace');
  assert.equal(scope.path, configPath(nested));
  assert.equal(scope.settings.webSearch, 'cached');
  await selectValue('网页搜索', 'live');
  await wait(async () => (await read(configPath(nested))).webSearch === 'live', 'Child override saved');
  assert.equal(await fs.readFile(configPath(parent), 'utf8'), parentBefore);
  await selectProject('sibling');
  assert.equal(await state('state.agentSettings.webSearch'), 'cached');
  note('project-override-keeps-parent-and-sibling');
  await selectProject('nested');
  await stop(); await launch();
  assert.equal(await state('state.activeProjectId'), 'nested');
  assert.equal(await state('state.agentSettings.webSearch'), 'live');
  await openAgentSettings();
  const childBefore = await fs.readFile(configPath(nested), 'utf8');
  await withReader(configPath(nested), 'Read', async () => {
    await assert.rejects(page.evaluate('window.scodex.saveAgentSettings({webSearch:"disabled"}, "workspace")'));
    assert.equal(await fs.readFile(configPath(nested), 'utf8'), childBefore);
    assert.equal(await state('state.agentSettings.webSearch'), 'live');
    assert.deepEqual((await fs.readdir(path.dirname(configPath(nested)))).filter(name => name.endsWith('.tmp')), []);
  });
  note('windows-reader-without-delete-keeps-old-file');
  await withReader(configPath(nested), 'ReadWrite -bor [IO.FileShare]::Delete', async () => {
    await clickLabel('button', '使用默认设置');
    await wait(async () => (await state('state.agentSettings.webSearch')) === 'cached', 'Restore inherited settings');
    assert.deepEqual(await read(configPath(nested)), {});
  });
  assert.equal(await fs.readFile(configPath(parent), 'utf8'), parentBefore);
  note('restart-and-reset-inheritance-with-overlapping-reader');
}

async function checkPermissionProfiles() {
  const target = path.join(nested, 'project-sentinel.txt');
  const other = path.join(sibling, 'project-sentinel-other.txt');
  const write = (file, payload) => page.evaluate(`window.scodex.saveTextFile(${JSON.stringify(file)}, ${JSON.stringify(payload)})`);
  assert.equal(await state('state.permissionPolicy.sandboxMode'), 'read-only');
  await assert.rejects(write(target, 'no mutation'), /只读/);
  assert.equal(await fs.readFile(target, 'utf8'), 'nested');
  note('read-only-inheritance-blocks-local-write');
  await openAgentSettings();
  await selectValue('沙盒设置', 'workspace-write');
  await wait(async () => await state('state.permissionPolicy.sandboxMode') === 'workspace-write', 'Workspace settings active');
  assert.equal(await page.evaluate('document.querySelector("[aria-label=沙盒设置]").value'), 'workspace-write');
  await write(target, 'nested changed');
  assert.equal(await fs.readFile(target, 'utf8'), 'nested changed');
  await assert.rejects(write(other, 'no mutation'), /只能访问当前工作区/);
  note('workspace-write-allows-only-current-project-path');
  await selectProject('sibling');
  assert.equal(await state('state.permissionPolicy.sandboxMode'), 'read-only');
  await assert.rejects(write(other, 'no mutation'), /只读/);
  assert.equal(await fs.readFile(other, 'utf8'), 'sibling');
  note('project-switch-preserves-parent-and-sibling-policy');
  await selectProject('nested');
  await stop(); await launch();
  assert.equal(await state('state.activeProjectId'), 'nested');
  assert.equal(await state('state.permissionPolicy.sandboxMode'), 'workspace-write');
  await write(target, 'persisted workspace-write');
  assert.equal(await fs.readFile(target, 'utf8'), 'persisted workspace-write');
  await openAgentSettings();
  await clickLabel('button', '使用默认设置');
  await wait(async () => await state('state.permissionPolicy.sandboxMode') === 'read-only', 'Parent permission restored');
  await assert.rejects(write(target, 'no mutation'), /只读/);
  note('restart-and-reset-restore-the-selected-profile');
}

main().catch(error => { report.status = '失败'; report.error = error.message; console.error(error); process.exitCode = 1; }).finally(async () => {
  await stop().catch(error => { console.error(error); report.status = '未测试'; process.exitCode = 1; });
  if (fixtureOwned && (!app || app.exitCode !== null || app.signalCode !== null)) {
    assert.equal(path.dirname(path.resolve(fixture)), output);
    await fs.rm(fixture, { recursive: true, force: true });
    report.fixtureRemoved = true;
  }
  await fs.writeFile(path.join(output, 'actual-ui.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`${report.status} ${report.checks.length} checks`);
}).catch(error => { console.error(error); process.exitCode = 1; });
