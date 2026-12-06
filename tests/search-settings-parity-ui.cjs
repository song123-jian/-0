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
  ] }));
  await fs.writeFile(path.join(nested, 'project-sentinel.txt'), 'nested');
  await fs.writeFile(path.join(sibling, 'project-sentinel-other.txt'), 'sibling');
}

async function main() {
  await setup();
  await launch();
  if (testPermissions) await checkPermissionProfiles();
  else await checkProjectSearchAndSettings();
  report.executableSha256 = await sha256(executable);
  report.asarSha256 = await sha256(path.join(path.dirname(executable), 'resources', 'app.asar'));
  report.status = '成功';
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

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await stop().catch(error => { console.error(error); report.status = '未测试'; process.exitCode = 1; });
  if (fixtureOwned && (!app || app.exitCode !== null || app.signalCode !== null)) {
    assert.equal(path.dirname(path.resolve(fixture)), output);
    await fs.rm(fixture, { recursive: true, force: true });
    report.fixtureRemoved = true;
  }
  await fs.writeFile(path.join(output, 'actual-ui.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`${report.status} ${report.checks.length} checks`);
}).catch(error => { console.error(error); process.exitCode = 1; });
