const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const root = path.resolve(__dirname, '..');
const version = require(path.join(root, 'package.json')).version;
const executable = path.resolve(process.env.SCODEX_CLAUDE_SYNC_EXE || path.join(root, 'release/round-1.3.81/candidate-r2/win-unpacked/Scodex工作台.exe'));
const output = path.resolve(process.env.SCODEX_CLAUDE_SYNC_OUTPUT || path.join(root, 'release/round-1.3.81/claude-sync-ui'));
const release = path.join(root, 'release');
const relative = path.relative(release, output);
if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw Error('UI 报告目录必须在项目 release 内。');
const fixture = path.join(output, 'fixture');
const profile = path.join(fixture, 'profile');
const home = path.join(fixture, 'home');
const source = path.join(fixture, 'claude-projects');
const session = path.join(source, 'project', 'session.jsonl');
const report = { status: '未测试', executable, version, checks: [] };
let app, socket, page;
let fixtureOwned = false;

function record(role, id, timestamp, content) {
  return JSON.stringify({ type: role, sessionId: 'claude-sync-ui', uuid: id, timestamp, message: { role, content } }) + '\n';
}

async function launch(port) {
  app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--disable-gpu'], {
    windowsHide: true, stdio: 'ignore', env: { ...process.env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') },
  });
  const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json()))
    .find(item => item.type === 'page' && item.url.startsWith('file:')), 'Electron ready', 45000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket);
  await wait(() => page.evaluate('document.querySelector(".app-menu-trigger") && window.scodex.getAppState().then(state => state.version)'), 'Workbench ready');
  assert.equal(await page.evaluate('window.scodex.getAppState().then(state => state.version)'), version);
}

async function imported() {
  return page.evaluate('window.scodex.getAppState().then(state => ({ directory: state.preferences.claudeImportDirectory, auto: state.preferences.claudeAutoSync, chats: state.library.conversations.filter(chat => chat.title.startsWith("[Claude] ")).map(chat => ({ id: chat.id, messages: chat.messages.map(message => message.content) })) }))');
}

async function stop() {
  if (page && app?.exitCode === null) await page.evaluate('window.scodex.quitApp()').catch(() => {});
  if (app && app.exitCode === null) await wait(() => app.exitCode !== null || app.signalCode !== null, 'Electron exit', 15000).catch(() => app.kill());
  socket?.close(); socket = null; page = null;
}

async function main() {
  await fs.mkdir(output, { recursive: true });
  await fs.mkdir(fixture);
  fixtureOwned = true;
  await fs.mkdir(path.dirname(session), { recursive: true });
  await fs.mkdir(profile, { recursive: true });
  await fs.mkdir(home, { recursive: true });
  await fs.writeFile(session, record('user', 'u1', '2026-01-01T10:00:00Z', '请检查项目')
    + record('assistant', 'a1', '2026-01-01T10:01:00Z', [{ type: 'text', text: '已检查。' }]));
  await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ projects: [], activeProjectId: '', preferences: {
    contextAccess: 'chat-only', closeConfirmation: 'never', closeToTray: false, claudeImportDirectory: source, claudeAutoSync: false,
  } }));
  await fs.writeFile(path.join(home, 'codex-settings.json'), JSON.stringify({ sandboxMode: 'danger-full-access', approvalPolicy: 'never' }));
  const port = await freePort();
  await launch(port);
  const initial = await imported();
  assert.equal(initial.directory, source);
  assert.equal(initial.auto, false);
  assert.equal(initial.chats.length, 0);
  report.checks.push({ name: 'isolated-source-loaded', status: '成功' });

  await page.evaluate('[...document.querySelectorAll(".app-menu-trigger")].find(item => item.textContent === "编辑").click()');
  await page.evaluate('[...document.querySelectorAll(".app-menu-popover [role=menuitem]")].find(item => item.textContent.trim().startsWith("设置")).click()');
  await wait(() => page.evaluate('Boolean(document.querySelector(".settings-category-list"))'), 'Settings opened');
  await page.evaluate('[...document.querySelectorAll(".settings-category")].find(item => item.textContent.trim() === "导入").click()');
  await wait(() => page.evaluate('document.querySelector(".settings-detail-heading h1")?.textContent === "导入"'), 'Import settings opened');
  const controls = await page.evaluate(`({ source: [...document.querySelectorAll('.settings-row')].find(item => item.textContent.includes('当前来源目录'))?.textContent, auto: document.querySelector('[aria-label="持续同步 Claude Code 聊天"]')?.getAttribute('aria-checked'), manual: [...document.querySelectorAll('.settings-row')].find(item => item.textContent.includes('立即同步'))?.querySelector('button')?.disabled })`);
  assert.ok(controls.source.includes(source));
  assert.equal(controls.auto, 'false');
  assert.equal(controls.manual, false);
  report.checks.push({ name: 'import-settings-controls', status: '成功' });

  await page.evaluate('[...document.querySelectorAll(".settings-row")].find(item => item.textContent.includes("立即同步")).querySelector("button").click()');
  await wait(async () => (await imported()).chats[0]?.messages.length === 2, 'Manual sync imported two messages');
  assert.match(await page.evaluate('document.querySelector(".settings-section [role=status]")?.textContent || ""'), /新增 1 个，更新 0 个聊天/);
  report.checks.push({ name: 'manual-sync', status: '成功', messages: 2 });

  await fs.appendFile(session, record('user', 'u2', '2026-01-01T10:02:00Z', '继续检查'));
  await page.evaluate('[...document.querySelectorAll(".settings-row")].find(item => item.textContent.includes("立即同步")).querySelector("button").click()');
  await wait(async () => (await imported()).chats[0]?.messages.length === 3, 'Manual sync merged appended message');
  assert.equal((await imported()).chats.length, 1);
  report.checks.push({ name: 'append-merge', status: '成功', messages: 3 });

  await page.evaluate(`document.querySelector('[aria-label="持续同步 Claude Code 聊天"]').click()`);
  await wait(async () => (await imported()).auto === true, 'Auto sync preference saved');
  await fs.appendFile(session, record('assistant', 'a2', '2026-01-01T10:03:00Z', [{ type: 'text', text: '继续检查完成。' }]));
  await wait(async () => (await imported()).chats[0]?.messages.length === 4, 'Idle automatic sync merged appended message', 25000);
  report.checks.push({ name: 'idle-auto-sync', status: '成功', messages: 4 });

  await page.evaluate('[...document.querySelectorAll(".settings-row")].find(item => item.textContent.includes("立即同步")).querySelector("button").click()');
  await wait(() => page.evaluate('document.querySelector(".settings-section [role=status]")?.textContent?.includes("新增 0 个，更新 0 个聊天")'), 'Repeat sync reported no changes');
  assert.equal((await imported()).chats[0].messages.length, 4);
  const disk = JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8'));
  assert.equal(disk.conversations.filter(chat => chat.title.startsWith('[Claude] ')).length, 1);
  assert.equal(disk.conversations.find(chat => chat.title.startsWith('[Claude] ')).messages.length, 4);
  report.checks.push({ name: 'repeat-sync-and-disk', status: '成功', messages: 4 });

  await stop();
  await launch(port);
  const restored = await imported();
  assert.equal(restored.directory, source);
  assert.equal(restored.auto, true);
  assert.equal(restored.chats.length, 1);
  assert.deepEqual(restored.chats[0].messages, ['请检查项目', '已检查。', '继续检查', '继续检查完成。']);
  report.checks.push({ name: 'restart-restores-preferences-and-chat', status: '成功', messages: 4 });
  report.status = '成功';
}

(async () => {
  try { await main(); }
  catch (error) { report.error = String(error?.stack || error); process.exitCode = 1; }
  finally {
    await stop();
    await fs.mkdir(output, { recursive: true });
    if (fixtureOwned && (!app || app.exitCode !== null || app.signalCode !== null)) {
      await fs.rm(fixture, { recursive: true, force: true });
      report.fixtureRemoved = true;
    }
    await fs.writeFile(path.join(output, 'actual-ui.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ status: report.status, checks: report.checks.map(item => item.name), error: report.error }));
  }
})();
