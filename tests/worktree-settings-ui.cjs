const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const execFileAsync = promisify(execFile);
const root = path.resolve(__dirname, '..');
const executable = path.resolve(process.env.SCODEX_WORKTREE_EXE || path.join(root, 'release/round-1.3.81/candidate-r6/win-unpacked/Scodex工作台.exe'));
const output = path.resolve(process.env.SCODEX_WORKTREE_OUTPUT || path.join(root, 'release/round-1.3.81/worktree-settings-ui'));
const fixture = path.join(output, 'fixture');
const profile = path.join(fixture, 'profile');
const home = path.join(fixture, 'home');
const repo = path.join(fixture, 'repo');
const custom = path.join(fixture, 'managed-worktrees');
const restoredOnly = process.argv.includes('--restored-settings');
const remoteOnly = restoredOnly || process.argv.includes('--remote');
const storageDetailsOnly = process.argv.includes('--storage-details');
const storageBreakdownOnly = process.argv.includes('--storage-breakdown');
const nativeRootOnly = process.argv.includes('--native-root');
const isolatedGit = { GIT_CONFIG_GLOBAL: path.join(fixture, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
const version = require(path.join(root, 'package.json')).version;
const bundledGitOnly = process.env.SCODEX_TEST_SYSTEM_PATH === '1';
const appEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !bundledGitOnly || !/^(path|SCODEX_GIT)$/i.test(key)));
if (bundledGitOnly) {
  const windows = process.env.SystemRoot || 'C:\\Windows';
  appEnvironment.Path = [path.join(windows, 'System32'), windows].join(path.delimiter);
}
const report = { status: '未测试', executable, version, checks: [] };
let app, socket, page, fixtureOwned = false;

async function launch(port) {
  app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--disable-gpu'], {
    windowsHide: true, stdio: 'ignore',
    env: { ...appEnvironment, ...(remoteOnly || storageDetailsOnly || nativeRootOnly ? isolatedGit : {}), SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') },
  });
  const target = await wait(async () => (await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json()))
    .find(item => item.type === 'page' && item.url.startsWith('file:')), 'Electron ready', 45000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket);
  await wait(() => page.evaluate('document.querySelector(".app-menu-trigger") && window.scodex.getAppState().then(state => state.version)'), 'Workbench ready');
  assert.equal(await page.evaluate('window.scodex.getAppState().then(state => state.version)'), version);
}

async function stop() {
  if (page && app?.exitCode === null) await page.evaluate('window.scodex.quitApp()').catch(() => {});
  if (app && app.exitCode === null) await wait(() => app.exitCode !== null || app.signalCode !== null, 'Electron exit', 15000).catch(() => app.kill());
  socket?.close(); socket = null; page = null;
}

const list = () => page.evaluate('window.scodex.listWorktrees()');
const clickText = text => wait(() => page.evaluate('(() => { const item = [...document.querySelectorAll(".storage-panel button")].find(button => button.textContent.trim() === ' + JSON.stringify(text) + '); if (!item || item.disabled) return false; item.click(); return true; })()'), 'Action available: ' + text);
const ui = code => page.evaluate(code);
const quoted = JSON.stringify;
const clickVisible = selector => ui('(() => { const item = document.querySelector(' + quoted(selector) + '); if (!item?.getClientRects().length || item.disabled) throw Error("Unavailable control: " + ' + quoted(selector) + '); item.click(); })()');
const category = async label => {
  await ui('[...document.querySelectorAll(".settings-category")].find(item => item.textContent.trim() === ' + quoted(label) + ').click()');
  await wait(() => ui('document.querySelector(".settings-detail-heading h1")?.textContent === ' + quoted(label)), 'Settings ready: ' + label);
};
const input = (selector, value) => ui('(() => { const el = document.querySelector(' + quoted(selector) + '); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, ' + quoted(value) + '); el.dispatchEvent(new Event("input", {bubbles:true})); })()');
const switchSelector = label => 'button[role=switch][aria-label=' + quoted(label) + ']';
const switchChecked = label => ui('document.querySelector(' + quoted(switchSelector(label)) + ')?.getAttribute("aria-checked") === "true"');
const storedChats = async () => JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8')).conversations;
const memoryText = '本地设置恢复验收：保留合成学习记录。';
const prepRestoredPanels = async () => {
  await category('存储空间');
  await wait(() => ui('Boolean(document.querySelector(".storage-scan-note")) && /[0-9]/.test(document.querySelector("[data-testid=storage-total]")?.textContent)'), 'Storage usage loaded');
  const categories = await ui('Array.from(document.querySelectorAll(".storage-legend [data-category]"), element => element.dataset.category)');
  for (const expected of ['chats', 'agents', 'archived', 'worktrees', 'other']) assert.ok(categories.includes(expected), expected);
  await ui('[...document.querySelectorAll(".storage-management-row")].find(row => row.textContent.includes("已归档的聊天")).querySelector("button").click()');
  await wait(() => ui('document.querySelectorAll(".storage-record").length === 2'), 'Storage entry opens archived chats');
  report.checks.push({ name: 'storage-usage-and-navigation', status: '成功' });

  await category('已归档的聊天');
  await input('[aria-label="搜索存储聊天"]', '归档验收词甲');
  await wait(() => ui('document.querySelectorAll(".storage-record").length === 1 && document.querySelector(".storage-record strong")?.textContent === "项目甲合成归档"'), 'Archived search filters by content');
  await clickVisible('[aria-label="选择聊天 项目甲合成归档"]');
  await clickText('恢复所选');
  await wait(async () => (await storedChats()).some(chat => chat.id === 'archive-a' && chat.projectId === 'first' && !chat.archivedAt && chat.draft === '甲草稿'), 'Restored chat persisted in its original project');

  await category('学习成长');
  const sync = '退出时同步学习记忆';
  if (await switchChecked(sync)) await clickVisible(switchSelector(sync));
  await wait(() => ui('window.scodex.getLearningMemory().then(memory => memory.sync.enabled === false)'), 'External memory sync disabled');
  await input('[aria-label="学习记忆内容"]', memoryText);
  await clickVisible('.learning-memory-settings .primary-button');
  await wait(() => ui('document.querySelector(".learning-memory-item p")?.textContent === ' + quoted(memoryText)), 'Local memory visible');
  assert.ok(!(await fs.readFile(path.join(profile, 'learning-memory.json'), 'utf8')).includes(memoryText));

  await category('工作台与标签');
  for (const [label, state] of [['收起左侧导航', true], ['显示标签工作台', true], ['显示编辑器底部状态栏', false]]) {
    if (await switchChecked(label) !== state) await clickVisible(switchSelector(label));
    await wait(async () => await switchChecked(label) === state, 'Layout option active: ' + label);
  }
  await wait(() => ui('Boolean(document.querySelector(".app-shell.rail-collapsed.has-browser.hide-editor-statusbar"))'), 'Restored layout options affect actual app shell');
  await clickVisible(switchSelector('放大标签工作台'));
  await wait(() => ui('Boolean(document.querySelector(".app-shell.browser-expanded")) && getComputedStyle(document.querySelector(".main-panel")).display === "none"'), 'Workbench expands and hides the main panel');
  await wait(async () => {
    const { preferences } = JSON.parse(await fs.readFile(path.join(profile, 'settings.json'), 'utf8'));
    return preferences.railCollapsed && preferences.browserPanelOpen && preferences.browserPanelExpanded && preferences.showEditorStatusBar === false;
  }, 'All four layout options reached disk');
};

const checkRestoredAfterRestart = async () => {
  await wait(() => ui('Boolean(document.querySelector(".app-shell.rail-collapsed.has-browser.browser-expanded.hide-editor-statusbar"))'), 'All layout choices restored after restart');
  report.checks.push({ name: 'workspace-rail-tabs-expansion-and-editor-status-restore', status: '成功' });
  await clickVisible('.activity-rail [aria-label="主页"]');
  await wait(() => ui('!document.querySelector(".app-shell.browser-expanded")'), 'Main workbench visible again');
  await openSettings();
  await category('学习成长');
  await wait(() => ui('document.querySelector(".learning-memory-item p")?.textContent === ' + quoted(memoryText)), 'Memory restored after restart');
  assert.equal(await switchChecked('退出时同步学习记忆'), false);
  report.checks.push({ name: 'learning-memory-restores-locally-with-sync-disabled', status: '成功' });
  await category('已归档的聊天');
  await wait(() => ui('document.querySelectorAll(".storage-record").length === 1 && document.querySelector(".storage-record strong")?.textContent === "项目乙合成归档"'), 'Archived restore persisted and other project is unchanged');
  await clickVisible('[aria-label="选择聊天 项目乙合成归档"]');
  await clickText('删除所选');
  await clickVisible('.storage-confirm .danger-button');
  await wait(async () => { const chats = await storedChats(); return chats.some(chat => chat.id === 'archive-a' && chat.draft === '甲草稿') && !chats.some(chat => chat.id === 'archive-b'); }, 'Only selected synthetic archived chat removed');
  report.checks.push({ name: 'archived-search-and-restore-persist-and-confirmed-delete-is-targeted', status: '成功' });
};
const select = value => page.evaluate('(() => { const item = document.querySelector("select[aria-label=\\"保留工作树数量\\"]"); item.value = ' + JSON.stringify(String(value)) + '; item.dispatchEvent(new Event("change", { bubbles: true })); })()');

async function openSettings() {
  await page.evaluate('[...document.querySelectorAll(".app-menu-trigger")].find(item => item.textContent === "编辑").click()');
  await page.evaluate('[...document.querySelectorAll(".app-menu-popover [role=menuitem]")].find(item => item.textContent.trim().startsWith("设置")).click()');
  await wait(() => page.evaluate('Boolean(document.querySelector(".settings-category-list"))'), 'Settings ready');
  await page.evaluate('[...document.querySelectorAll(".settings-category")].find(item => item.textContent.trim() === "Worktrees").click()');
  await wait(() => page.evaluate('document.querySelector(".settings-detail-heading h1")?.textContent === "Worktrees"'), 'Worktree settings ready');
  await wait(() => page.evaluate('Boolean(document.querySelector(".storage-panel[aria-busy=false] .storage-retention"))'), 'Worktree settings loaded');
}

const git = async (cwd, ...args) => (await execFileAsync('git', ['-C', cwd, '-c', 'user.name=Worktree Test', '-c', 'user.email=test@example.invalid', ...args],
  { windowsHide: true, env: { ...process.env, ...isolatedGit }, timeout: 15000 })).stdout.trim();

async function seedRemote(id, checkout) {
  const remote = path.join(fixture, id + '.git');
  const publisher = path.join(fixture, id + '-publisher');
  await git(fixture, 'init', '--bare', '--initial-branch=main', remote);
  await git(fixture, 'clone', remote, publisher);
  const initial = id + ' initial\n';
  const publish = async content => {
    await fs.writeFile(path.join(publisher, 'readme.txt'), content);
    await git(publisher, 'add', '--', 'readme.txt');
    await git(publisher, 'commit', '-m', content.trim());
    await git(publisher, 'push', 'origin', 'HEAD:refs/heads/main');
    return git(publisher, 'rev-parse', 'HEAD');
  };
  const base = await publish(initial);
  await git(fixture, 'clone', remote, checkout);
  const latest = await publish(id + ' update\n');
  return { checkout, base, latest, initial };
}

async function checkRemoteFetch() {
  const second = path.join(fixture, 'repo-two');
  await fs.writeFile(isolatedGit.GIT_CONFIG_GLOBAL, '', { flag: 'wx' });
  const a = await seedRemote('first', repo);
  const b = await seedRemote('second', second);
  if (restoredOnly) {
    const now = new Date().toISOString();
    const archived = (id, projectId, title, content, draft) => ({ id, projectId, title, archivedAt: now, createdAt: now, updatedAt: now, draft,
      messages: [{ id: id + '-message', role: 'user', content, createdAt: now }] });
    await fs.writeFile(path.join(profile, 'conversations.json'), JSON.stringify({ version: 2, conversations: [
      archived('archive-a', 'first', '项目甲合成归档', '归档验收词甲', '甲草稿'),
      archived('archive-b', 'second', '项目乙合成归档', '归档验收词乙', '乙草稿'),
    ] }), {flag:'wx'});
  }
  const now = new Date().toISOString();
  await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ workspaceRoot: repo, activeProjectId: 'first', projects: [
    { id: 'first', name: '第一个项目', path: repo, createdAt: now, updatedAt: now },
    { id: 'second', name: '第二个项目', path: second, createdAt: now, updatedAt: now },
  ], preferences: { closeConfirmation: 'never', closeToTray: false } }));
  await fs.writeFile(path.join(home, 'codex-settings.json'), JSON.stringify({ sandboxMode: 'danger-full-access', approvalPolicy: 'never' }));
  const port = await freePort();
  await launch(port); await openSettings();
  const field = '.storage-retention input[type=checkbox]';
  const enabled = () => page.evaluate('document.querySelector(' + JSON.stringify(field) + ').checked');
  const tracking = fixtureRepo => git(fixtureRepo.checkout, 'rev-parse', 'refs/remotes/origin/main');
  async function createIn(fixtureRepo) {
    const previous = new Set((await list()).trees.map(tree => tree.id));
    await clickText('从当前工作区创建');
    const tree = await wait(async () => (await list()).trees.find(item => !previous.has(item.id)), 'Worktree created for active project');
    assert.equal(path.resolve(tree.repository), fixtureRepo.checkout);
    assert.equal(tree.head, fixtureRepo.base);
    assert.equal(await git(tree.path, 'rev-parse', 'HEAD'), fixtureRepo.base);
    assert.equal(await git(fixtureRepo.checkout, 'rev-parse', 'HEAD'), fixtureRepo.base);
    assert.equal(await fs.readFile(path.join(tree.path, 'readme.txt'), 'utf8'), fixtureRepo.initial);
    assert.equal(await fs.readFile(path.join(fixtureRepo.checkout, 'readme.txt'), 'utf8'), fixtureRepo.initial);
  }
  assert.equal(await enabled(), false);
  await createIn(a);
  assert.equal(await tracking(a), a.base);
  report.checks.push({ name: 'off-does-not-fetch-from-origin', status: '成功' });

  await page.evaluate('document.querySelector(' + JSON.stringify(field) + ').click()');
  await wait(async () => (await list()).fetchBeforeCreate && await enabled(), 'Fetch preference enabled');
  await createIn(a);
  assert.equal(await tracking(a), a.latest);
  assert.equal(await tracking(b), b.base);
  report.checks.push({ name: 'fetch-updates-only-first-project-origin-and-preserves-local-head', status: '成功', origin: a.latest, localHead: a.base });

  if (restoredOnly) await prepRestoredPanels();
  await stop(); await launch(port);
  if (restoredOnly) await checkRestoredAfterRestart();
  await page.evaluate('document.querySelector(".activity-rail [aria-label=主页]").click()');
  await page.evaluate('document.querySelector("[data-project-id=second]").click()');
  await wait(() => page.evaluate('document.querySelector("[data-project-id=second]").getAttribute("aria-current") === "true"'), 'Second project active');
  await openSettings();
  assert.equal((await list()).fetchBeforeCreate, true, 'Main process restored the saved fetch setting');
  assert.equal(await enabled(), true, 'Settings UI reflects the restored value');
  await createIn(b);
  assert.equal(await tracking(b), b.latest);
  assert.equal(await tracking(a), a.latest);
  report.checks.push({ name: 'restart-keeps-fetch-enabled-for-independent-second-project', status: '成功', origin: b.latest, localHead: b.base });
  for (const [key, file] of [['executableSha256', executable], ['asarSha256', path.join(path.dirname(executable), 'resources', 'app.asar')]]) {
    const sha = createHash('sha256');
    try {
      for await (const part of createReadStream(file)) sha.update(part);
    } catch (error) {
      if (key !== 'asarSha256' || error.code !== 'ENOENT') throw error;
      continue; // A single-file portable executable embeds the ASAR.
    }
    report[key] = sha.digest('hex');
  }
  report.status = '成功';
}

async function checkStorageDetails() {
  const beta = path.join(fixture, 'repo-two');
  const chatDirectory = path.join(fixture, 'chats');
  const projects = [[repo, 'alpha', '存储项目甲'], [beta, 'beta', '存储项目乙']];
  const now = new Date().toISOString();
  await fs.mkdir(beta);
  await fs.mkdir(chatDirectory);
  await fs.writeFile(isolatedGit.GIT_CONFIG_GLOBAL, '', { flag: 'wx' });
  for (const [directory, id] of projects) {
    await git(directory, 'init', '-q');
    await fs.writeFile(path.join(directory, 'readme.txt'), '文件 ' + id + '\n');
    await git(directory, 'add', '--', 'readme.txt');
    await git(directory, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Controlled project ' + id);
  }
  await fs.writeFile(path.join(custom, 'unmanaged.bin'), Buffer.alloc(24_000));
  await fs.writeFile(path.join(chatDirectory, 'unrelated.bin'), Buffer.alloc(48_000));
  const active = { id: 'storage-alpha-chat', projectId: 'alpha', title: '项目甲测试聊天', createdAt: now, updatedAt: now, messages: [] };
  const conversationFile = path.join(chatDirectory, 'conversations.json');
  await fs.writeFile(conversationFile, quoted({ version: 2, activeId: active.id, conversations: [active] }));
  await fs.writeFile(path.join(profile, 'settings.json'), quoted({ workspaceRoot: repo, activeProjectId: 'alpha',
    projects: projects.map(([directory, id, name]) => ({ id, name, path: directory, createdAt: now, updatedAt: now })),
    preferences: { conversationDirectory: chatDirectory, closeConfirmation: 'never', closeToTray: false } }));
  await fs.writeFile(path.join(home, 'codex-settings.json'), quoted({ sandboxMode: 'danger-full-access', approvalPolicy: 'never' }));
  const port = await freePort();
  await launch(port);
  await openSettings();
  assert.equal(await ui('window.scodex.setWorktreeSettings({rootDirectory:' + quoted(custom) + '}).then(value=>value.rootDirectory)'), await fs.realpath(custom));
  const activeId = () => ui('window.scodex.getAppState().then(state=>state.activeProjectId)');
  async function switchTo(projectId) {
    await clickVisible('.activity-rail [aria-label="主页"]');
    await clickVisible('[data-project-id=' + quoted(projectId) + ']');
    await wait(async () => (await activeId()) === projectId, 'Project ready: ' + projectId);
  }
  const firstTree = await (async () => {
    await clickText('从当前工作区创建');
    return wait(async () => (await list()).trees.find(tree => path.resolve(tree.repository) === repo), 'First managed worktree');
  })();
  await switchTo('beta');
  await openSettings();
  await clickText('从当前工作区创建');
  const secondTree = await wait(async () => (await list()).trees.find(tree => path.resolve(tree.repository) === beta), 'Second managed worktree');
  const filesForTree = await Promise.all([firstTree, secondTree].map(async tree => {
    const entries = await fs.readdir(tree.path, { withFileTypes: true });
    assert.ok(entries.every(entry => entry.isFile()), 'Expected only fixture Git marker and text file');
    return Promise.all(entries.map(async file => (await fs.stat(path.join(tree.path, file.name))).size));
  }));
  const bytes = filesForTree.flat().reduce((sum, value) => sum + value, 0);
  const readUsage = () => ui('window.scodex.storageUsage()');
  const snapshot = () => ui('([...document.querySelectorAll(".storage-folder-details [data-folder-kind]")].map(row=>({kind:row.dataset.folderKind,path:row.querySelector(".storage-folder-path").textContent,bytes:Number.parseInt(row.querySelector("dd").title,10),visible:row.getClientRects().length>0})))');
  async function showDetails(expectedWorktreeBytes) {
    await category('存储空间');
    await wait(() => ui('Boolean(document.querySelector(".storage-panel[aria-busy=false] .storage-folder-details"))'), 'Actual storage calculation ready');
    await clickVisible('.storage-folder-details summary');
    const contents = await snapshot();
    const actual = await readUsage();
    assert.ok(contents.every(row => row.visible));
    assert.equal(contents.find(row => row.kind === 'application')?.path, await fs.realpath(profile));
    assert.deepEqual(contents.find(row => row.kind === 'worktrees'), { kind:'worktrees', path:await fs.realpath(custom), bytes:expectedWorktreeBytes, visible:true });
    assert.deepEqual(contents.find(row => row.kind === 'conversations'), { kind:'conversations', path:await fs.realpath(chatDirectory), bytes:(await fs.stat(conversationFile)).size, visible:true });
    assert.equal(actual.sizes.worktrees, expectedWorktreeBytes);
    assert.equal(actual.total, actual.folders.reduce((total, folder) => total + folder.bytes, 0));
  }
  await showDetails(bytes);
  report.checks.push({ name: 'two-real-projects-managed-worktrees-and-external-chat-bytes', status: '成功', worktreeBytes: bytes });
  const extraBytes = 3072;
  await fs.writeFile(path.join(secondTree.path, 'grown.bin'), Buffer.alloc(extraBytes));
  await clickVisible('[aria-label="刷新存储空间"]');
  await wait(async () => (await snapshot()).find(row => row.kind === 'worktrees')?.bytes === bytes + extraBytes, 'Refresh updates rendered bytes after real write');
  assert.equal(await fs.readFile(path.join(firstTree.path, 'readme.txt'), 'utf8'), '文件 alpha\n');
  report.checks.push({ name: 'explicit-refresh-updates-only-counted-bytes', status: '成功', growth: extraBytes });

  await stop();
  await launch(port);
  assert.equal(await activeId(), 'beta');
  await switchTo('alpha');
  await openSettings();
  await showDetails(bytes + extraBytes);
  report.checks.push({ name: 'both-roots-and-real-usage-survive-restart-and-project-switch', status: '成功' });

  const explorerButton = '[aria-label="打开应用数据文件夹"]';
  const expected = await fs.realpath(profile);
  const explorer = async action => (await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
      $scShell = New-Object -ComObject Shell.Application
      foreach ($scWindow in @($scShell.Windows())) {
        if (!$scWindow -or [IO.Path]::GetFileName($scWindow.FullName) -ine 'explorer.exe') { continue }
        if ($env:SCODEX_TEST_STORAGE_ACTION -eq 'list') { [long]$scWindow.HWND; continue }
        if ($scWindow.Document.Folder.Self.Path -ine $env:SCODEX_TEST_STORAGE_PATH) { continue }
        if ($env:SCODEX_TEST_STORAGE_ACTION -eq 'close') {
          if ([string]$scWindow.HWND -eq $env:SCODEX_TEST_STORAGE_WINDOW) { $scWindow.Quit() }
        } else { [long]$scWindow.HWND }
      }
    `], { windowsHide: true, timeout: 5000, env: { ...process.env, SCODEX_TEST_STORAGE_PATH: expected, SCODEX_TEST_STORAGE_ACTION: action, SCODEX_TEST_STORAGE_WINDOW: ownedExplorer || '' } })).stdout.trim();
  let ownedExplorer;
  const existingExplorer = new Set((await explorer('list')).split(/\s+/));
  await clickVisible(explorerButton);
  const observed = await wait(async () => (await explorer('find')).split(/\s+/).find(value => /^\d+$/.test(value)), 'Windows Explorer opened the isolated data folder', 18000);
  if (!existingExplorer.has(observed)) ownedExplorer = observed;
  if (ownedExplorer) await explorer('close');
  report.checks.push({ name: 'application-folder-button-opens-verified-native-folder', status: '成功' });

  await page.command('Emulation.setDeviceMetricsOverride', { width: 720, height: 660, deviceScaleFactor: 1, mobile: false });
  const layout = await ui('(()=>{const row=document.querySelector(".storage-data-folder"),details=document.querySelector(".storage-folder-details");return {width:innerWidth,root:document.documentElement.scrollWidth,rows:[row,details].map(el=>({width:el.clientWidth,scroll:el.scrollWidth}))}})()');
  assert.ok(layout.root <= layout.width && layout.rows.every(({width, scroll}) => width > 0 && scroll <= width));
  report.checks.push({ name: 'storage-paths-and-actions-fit-narrow-window', status: '成功', width: layout.width });
  for (const [key, file] of [['executableSha256', executable], ['asarSha256', path.join(path.dirname(executable), 'resources', 'app.asar')]]) {
    const sha = createHash('sha256');
    for await (const part of createReadStream(file)) sha.update(part);
    report[key] = sha.digest('hex');
  }
  report.status = '成功';
}

async function checkStorageBreakdown() {
  const second = path.join(fixture, 'repo-two');
  await fs.mkdir(second);
  const now = new Date().toISOString();
  const projects = [{ id:'alpha', name:'项目甲', path:repo, createdAt:now, updatedAt:now },
    { id:'beta', name:'项目乙', path:second, createdAt:now, updatedAt:now }];
  const chart = { id:'chart-bytes', title:'存储用量', html:'<main>项目甲图表</main>', widgetState:{ active:true } };
  const chats = [{ id:'chat-alpha', title:'甲项目图表', projectId:'alpha', createdAt:now, updatedAt:now, messages:[{
    id:'chart-reply', role:'assistant', content:'生成图表', createdAt:now, operations:[{ id:'chart-op', name:'visualize_render', status:'succeeded', visualization:chart }],
  }] }, { id:'chat-beta', title:'乙项目归档', projectId:'beta', createdAt:now, updatedAt:now, archivedAt:now, messages:[] }];
  const library = quoted({ version:2, activeId:chats[0].id, conversations:chats });
  const unreadableHistory = '{未分类历史';
  const historyFile = path.join(profile, 'conversations.json');
  await fs.writeFile(historyFile, library);
  await fs.writeFile(path.join(profile, 'conversation.json'), unreadableHistory);
  await fs.writeFile(path.join(profile, 'settings.json'), quoted({ workspaceRoot:repo, activeProjectId:'alpha', projects,
    preferences:{ closeConfirmation:'never', closeToTray:false, compressHistory:false } }));
  const port = await freePort();
  await launch(port);
  async function checkPanel() {
    await openSettings();
    await category('存储空间');
    const detail = '.storage-chat-details';
    await wait(() => ui('Boolean(document.querySelector(".storage-panel[aria-busy=false] .storage-chat-details"))'), 'Chat storage calculated');
    await ui('document.querySelector(' + quoted(detail + ' summary') + ').focus()');
    const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
    await page.command('Input.dispatchKeyEvent', { type: 'keyDown', ...enter, text: '\r', unmodifiedText: '\r' });
    await page.command('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
    await wait(() => ui('Boolean(document.querySelector(' + quoted(detail + '[open]') + '))'), 'Expand chat storage with keyboard');
    const exact = key => ui('Number.parseInt(document.querySelector(' + quoted('[data-chat-storage=' + quoted(key) + ']') + ').title,10)');
    const usage = await ui('window.scodex.storageUsage()');
    const { conversations } = JSON.parse(await fs.readFile(historyFile, 'utf8'));
    const storedChart = conversations.find(chat => chat.id === 'chat-alpha').messages[0].operations[0].visualization;
    assert.equal(usage.sizes.visualizations, Buffer.byteLength(quoted(storedChart)));
    assert.match(await ui('document.querySelector("[data-category=visualizations]").textContent'), /[1-9][0-9]* 字节/);
    assert.equal(await exact('unclassified'), Buffer.byteLength(unreadableHistory));
    assert.ok(await exact('chats') > 0 && await exact('archived') > 0 && await exact('envelope') > 0);
    assert.equal(usage.total, Object.values(usage.sizes).reduce((sum, size) => sum + size, 0));
  }
  await checkPanel();
  report.checks.push({ name:'saved-chart-and-chat-details-render-with-keyboard-expansion', status:'成功' });
  await clickVisible('.activity-rail [aria-label="主页"]');
  await clickVisible('[data-project-id="beta"]');
  await wait(() => ui('window.scodex.getAppState().then(value=>value.activeProjectId==="beta")'), 'Project beta');
  await stop();
  await launch(port);
  assert.equal(await ui('window.scodex.getAppState().then(value=>value.activeProjectId)'), 'beta');
  await checkPanel();
  report.checks.push({ name:'chat-and-visualization-counts-recover-after-project-switch-and-restart', status:'成功' });
  for (const [key, file] of [['executableSha256', executable], ['asarSha256', path.join(path.dirname(executable), 'resources', 'app.asar')]]) {
    const sha = createHash('sha256');
    for await (const part of createReadStream(file)) sha.update(part);
    report[key] = sha.digest('hex');
  }
  report.status = '成功';
}

async function checkNativeRoot() {
  const second = path.join(fixture, 'second-repo');
  const selected = path.join(fixture, '所选 工作树');
  await Promise.all([fs.mkdir(second), fs.mkdir(selected)]);
  const expected = await fs.realpath(selected);
  const projects = [{ id: 'first', path: repo }, { id: 'second', path: second }];
  for (const project of projects) {
    await git(project.path, 'init', '--initial-branch=main');
    await fs.writeFile(path.join(project.path, 'readme.txt'), project.id);
    await git(project.path, 'add', '--', 'readme.txt');
    await git(project.path, 'commit', '-m', 'Worktree root fixture');
    project.head = await git(project.path, 'rev-parse', 'HEAD');
  }
  const now = new Date().toISOString();
  await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ workspaceRoot: repo, activeProjectId: 'first',
    projects: projects.map(({ id, path }) => ({ id, name: `根目录验收 ${id}`, path, createdAt: now, updatedAt: now })),
    preferences: { closeConfirmation: 'never', closeToTray: false } }), { flag: 'wx' });
  await fs.writeFile(path.join(home, 'codex-settings.json'), JSON.stringify({ sandboxMode: 'danger-full-access', approvalPolicy: 'never' }), { flag: 'wx' });
  const port = await freePort();
  const index = path.join(profile, 'worktree-state.json');
  const initialRoot = await fs.realpath(fixture);
  await fs.writeFile(index, JSON.stringify({ version: 2, retainCount: 5, trees: [], snapshots: [], rootDirectory: initialRoot }), { flag: 'wx' });
  const readIndex = async () => JSON.parse(await fs.readFile(index, 'utf8'));
  const idle = () => ui('document.querySelector(".storage-panel")?.getAttribute("aria-busy") === "false"');
  const visibleRoot = () => ui('document.querySelector(".storage-worktree-setting p")?.textContent');
  const record = name => report.checks.push({ name, status: '成功' });
  async function choose(action) {
    await clickText('更改根目录');
    await wait(async () => !(await idle()), 'Native root picker pending');
    console.log(JSON.stringify({ nativeRootReady: action, pid: app.pid, selection: action === 'select' ? selected : null }));
    await wait(idle, `Complete native folder picker (${action})`, 180_000);
    assert.equal(await ui('Boolean(document.querySelector(".storage-panel [role=alert]"))'), false);
  }
  async function createFor(project) {
    await clickText('从当前工作区创建');
    const tree = await wait(async () => (await list()).trees.find(item => path.resolve(item.repository) === project.path), `Tree for ${project.id}`);
    const actual = await fs.realpath(tree.path);
    assert.equal(path.dirname(actual), expected);
    assert.equal(await git(actual, 'rev-parse', 'HEAD'), project.head);
    assert.equal(await git(project.path, 'rev-parse', 'HEAD'), project.head);
    assert.equal(await fs.readFile(path.join(actual, 'readme.txt'), 'utf8'), project.id);
    assert.equal(await fs.readFile(path.join(project.path, 'readme.txt'), 'utf8'), project.id);
    assert.ok((await readIndex()).trees.some(item => item.id === tree.id && item.path === tree.path));
  }

  await launch(port); await openSettings();
  assert.equal((await list()).rootDirectory, initialRoot);
  await choose('select');
  assert.equal(await visibleRoot(), expected);
  assert.equal((await readIndex()).rootDirectory, expected);
  record('native-folder-selection-is-shown-and-written');

  const saved = await fs.readFile(index, 'utf8');
  await choose('cancel');
  assert.equal(await visibleRoot(), expected);
  assert.equal(await fs.readFile(index, 'utf8'), saved);
  record('native-picker-cancel-keeps-saved-root');

  await createFor(projects[0]);
  await stop(); await launch(port);
  await clickVisible('.activity-rail [aria-label="主页"]');
  await clickVisible('[data-project-id="second"]');
  await wait(() => ui('document.querySelector("[data-project-id=second]")?.getAttribute("aria-current") === "true"'), 'Second project active');
  await openSettings();
  assert.equal(await visibleRoot(), expected);
  assert.equal((await list()).rootDirectory, expected);
  assert.equal((await list()).trees.length, 1);
  await createFor(projects[1]);
  assert.equal((await readIndex()).trees.length, 2);
  record('two-projects-create-real-worktrees-in-selected-root-across-restart');

  for (const [key, file] of Object.entries({ executableSha256: executable, asarSha256: path.join(path.dirname(executable), 'resources', 'app.asar') })) {
    const sha = createHash('sha256');
    for await (const part of createReadStream(file)) sha.update(part);
    report[key] = sha.digest('hex');
  }
  report.environment = 'Windows x64; isolated Electron profile and two local Git repositories';
  report.nativeDialogs = 'Real Windows folder picker; selection and cancellation are performed in the isolated candidate window, without dialog stubs.';
  report.status = '成功';
}

async function main() {
  const relative = path.relative(path.join(root, 'release'), output);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw Error('UI 报告目录必须在项目 release 内。');
  await fs.mkdir(output, { recursive: true });
  await fs.mkdir(fixture); fixtureOwned = true;
  for (const directory of [profile, home, repo, custom]) await fs.mkdir(directory, { recursive: true });
  if (nativeRootOnly) {
    await assert.rejects(fs.access(path.join(output, 'actual-ui.json')), { code: 'ENOENT' });
    return checkNativeRoot();
  }
  if (storageDetailsOnly) return checkStorageDetails();
  if (storageBreakdownOnly) return checkStorageBreakdown();
  if (remoteOnly) return checkRemoteFetch();
  await execFileAsync('git', ['-C', repo, 'init'], { windowsHide: true });
  await fs.writeFile(path.join(repo, 'readme.txt'), 'recoverable worktree');
  await execFileAsync('git', ['-C', repo, 'add', '.'], { windowsHide: true });
  await execFileAsync('git', ['-C', repo, '-c', 'user.name=UI Test', '-c', 'user.email=ui@example.invalid', 'commit', '-m', 'fixture'], { windowsHide: true });
  const now = new Date().toISOString();
  await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ workspaceRoot: repo, activeProjectId: 'worktree-test', projects: [{ id: 'worktree-test', name: '工作树验收', path: repo, createdAt: now, updatedAt: now }], preferences: { closeConfirmation: 'never', closeToTray: false } }));
  await fs.writeFile(path.join(home, 'codex-settings.json'), JSON.stringify({ sandboxMode: 'danger-full-access', approvalPolicy: 'never' }));
  const port = await freePort();
  await launch(port);
  await openSettings();
  const initial = await list();
  assert.equal(initial.autoCleanup, false);
  assert.equal(initial.confirmDelete, true);
  assert.equal(await page.evaluate('document.querySelectorAll(".storage-retention input[type=checkbox]").length'), 3);
  report.checks.push({ name: 'settings-visible-defaults', status: '成功' });

  await page.evaluate('window.scodex.setWorktreeSettings({ rootDirectory: ' + JSON.stringify(custom) + ' })');
  await clickText('刷新工作树');
  await wait(() => page.evaluate('document.querySelector(".storage-worktree-setting p")?.textContent.includes("managed-worktrees")'), 'Root shown in UI');
  await page.evaluate('document.querySelectorAll(".storage-retention input[type=checkbox]")[0].click()');
  await wait(async () => (await list()).fetchBeforeCreate === true, 'Fetch preference saved');
  await select(1);
  await wait(async () => (await list()).retainCount === 1, 'Retention saved');
  await clickText('从当前工作区创建');
  const first = await wait(async () => (await list()).trees[0], 'First worktree created');
  assert.equal(first.rootDirectory, await fs.realpath(custom));
  assert.equal(await fs.readFile(path.join(first.path, 'readme.txt'), 'utf8'), 'recoverable worktree');
  report.checks.push({ name: 'root-fetch-retention-and-create', status: '成功', rootDirectory: first.rootDirectory });

  await page.evaluate('document.querySelectorAll(".storage-retention input[type=checkbox]")[1].click()');
  await wait(async () => (await list()).autoCleanup === true, 'Auto cleanup preference saved');
  await clickText('从当前工作区创建');
  await wait(async () => (await list()).trees.length === 2, 'Confirmation keeps older tree');
  await fs.access(first.path);
  report.checks.push({ name: 'confirmation-protects-auto-cleanup', status: '成功' });

  await page.evaluate('document.querySelectorAll(".storage-retention input[type=checkbox]")[2].click()');
  await wait(async () => (await list()).confirmDelete === false, 'Delete confirmation preference saved');
  await clickText('从当前工作区创建');
  const cleaned = await wait(async () => { const state = await list(); return state.trees.length === 1 && state.snapshots.length === 2 ? state : null; }, 'Automatic cleanup and recovery points');
  await assert.rejects(fs.access(first.path));
  assert.equal(cleaned.trees[0].rootDirectory, await fs.realpath(custom));
  report.checks.push({ name: 'auto-cleanup-keeps-newest-and-snapshots', status: '成功', snapshotCount: cleaned.snapshots.length });

  await clickText('恢复为工作树');
  const restored = await wait(async () => (await list()).trees.length === 2 ? (await list()).trees.find(tree => tree.name.includes('恢复')) : null, 'Snapshot restored from UI');
  assert.equal(await fs.readFile(path.join(restored.path, 'readme.txt'), 'utf8'), 'recoverable worktree');
  await page.command('Emulation.setDeviceMetricsOverride', { width: 1064, height: 660, deviceScaleFactor: 1, mobile: false });
  await page.evaluate('document.querySelector(".storage-retention").scrollIntoView({ block: "center" })');
  assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth + 1'), false);
  const screenshot = await page.command('Page.captureScreenshot', { format: 'png' });
  report.screenshot = path.join(output, 'worktree-settings.png');
  await fs.writeFile(report.screenshot, Buffer.from(screenshot.data, 'base64'));
  await page.command('Emulation.clearDeviceMetricsOverride');
  report.checks.push({ name: 'restore-ui-and-narrow-layout', status: '成功', restoredPath: restored.path });

  await stop();
  await launch(port);
  const persisted = await list();
  assert.deepEqual([persisted.fetchBeforeCreate, persisted.autoCleanup, persisted.confirmDelete, persisted.retainCount], [true, true, false, 1]);
  assert.equal(persisted.rootDirectory, await fs.realpath(custom));
  assert.equal(persisted.trees.length, 2);
  assert.equal(persisted.snapshots.length, 2);
  report.checks.push({ name: 'restart-persists-settings-trees-and-snapshots', status: '成功' });
  report.status = '成功';
}

(async () => {
  try { await main(); }
  catch (error) { console.error(error); process.exitCode = 1; }
  finally {
    await stop();
    if (fixtureOwned && (!app || app.exitCode !== null || app.signalCode !== null)) {
      const [actual, reportRoot, releaseRoot] = await Promise.all([fs.realpath(fixture), fs.realpath(output), fs.realpath(path.join(root, 'release'))]);
      const relative = path.relative(releaseRoot, actual);
      assert.equal(path.dirname(actual), reportRoot);
      assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
      await fs.rm(actual, { recursive: true });
      await assert.rejects(fs.access(fixture), { code: 'ENOENT' });
      report.fixtureRemoved = true;
    }
    if (report.status === '成功') await fs.writeFile(path.join(output, 'actual-ui.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ status: report.status, checks: report.checks.map(item => item.name), fixtureRemoved: report.fixtureRemoved }));
  }
})();
