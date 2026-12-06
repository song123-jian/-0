const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const root = path.resolve(__dirname, '..');
const expectedVersion = require(path.join(root, 'package.json')).version;
const executable = path.resolve(process.env.SCODEX_MENU_EXE || path.join(root, 'release/round-1.3.80/candidate/win-unpacked/Scodex工作台.exe'));
const output = path.resolve(process.env.SCODEX_MENU_OUTPUT || path.join(root, 'release/round-1.3.80/menu-ui'));
const releaseRoot = path.join(root, 'release');
if (!path.relative(releaseRoot, output) || path.relative(releaseRoot, output).startsWith('..') || path.isAbsolute(path.relative(releaseRoot, output))) throw Error('UI 报告目录必须在项目 release 内。');
const fixture = path.join(output, 'fixture');
const profile = path.join(fixture, 'profile');
const home = path.join(fixture, 'home');
const report = { status: '未测试', executable, checks: [] };
let app, socket, page, miniSocket;

async function main() {
  await fs.mkdir(profile, { recursive: true });
  await fs.mkdir(home, { recursive: true });
  await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ projects: [], activeProjectId: '', preferences: { contextAccess: 'chat-only', closeConfirmation: 'never', closeToTray: false } }));
  await fs.writeFile(path.join(home, 'codex-settings.json'), JSON.stringify({ sandboxMode: 'danger-full-access', approvalPolicy: 'never' }));
  const port = await freePort();
  app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--disable-gpu'], {
    windowsHide: true, stdio: 'ignore', env: { ...process.env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') },
  });
  const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json()))
    .find(item => item.type === 'page' && item.url.startsWith('file:')), 'Electron menu ready', 45000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket);
  await wait(() => page.evaluate('document.querySelectorAll(".app-menu-trigger").length === 4'), 'Application menus rendered');
  await wait(() => page.evaluate('document.querySelector(".history-save-state")?.textContent === "已保存到本机"'), 'Initial chat persisted');
  const initial = await page.evaluate('window.scodex.getAppState().then(state => ({ version: state.version, chat: state.library.activeId }))');
  assert.equal(initial.version, expectedVersion);
  assert.equal(await page.evaluate('document.querySelector(".app-shell")?.classList.contains("has-browser")'), false);
  report.checks.push({ name: 'initial-tabs-collapsed', status: '成功' });
  await page.evaluate('document.querySelector(".app-menu-trigger").click()');
  const labels = await page.evaluate('[...document.querySelectorAll(".app-menu-popover [role=menuitem]")].map(item => item.textContent.trim())');
  assert.ok(labels.some(label => label.includes('新聊天')));
  assert.ok(labels.some(label => label.includes('打开文件夹')));
  assert.ok(labels.some(label => label.includes('退出 Scodex')));
  report.checks.push({ name: 'menu-render', status: '成功', labels });
  const screenshot = await page.command('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(path.join(output, 'menu.png'), Buffer.from(screenshot.data, 'base64'));
  await page.evaluate('[...document.querySelectorAll(".app-menu-popover [role=menuitem]")].find(item => item.textContent.includes("新聊天")).click()');
  const created = await wait(async () => { const id = await page.evaluate('window.scodex.getAppState().then(state => state.library.activeId)'); return id !== initial.chat ? id : null; }, 'New chat created');
  assert.notEqual(created, initial.chat);
  report.checks.push({ name: 'new-chat', status: '成功', idChanged: true });
  await page.evaluate('[...document.querySelectorAll(".app-menu-trigger")].find(item => item.textContent === "视图").click()');
  await page.evaluate('[...document.querySelectorAll(".app-menu-popover [role=menuitem]")].find(item => item.textContent.includes("放大")).click()');
  const reset = await page.evaluate('window.scodex.runWindowCommand("zoom-out")');
  assert.equal(reset, 1);
  report.checks.push({ name: 'window-zoom', status: '成功', zoomAfterReset: reset });
  await page.evaluate('window.scodex.openWorkspaceWindow("chat", ' + JSON.stringify(created) + ', "mini")');
  const miniTarget = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json()))
    .find(item => item.type === 'page' && item.url.includes('compact=1')), 'Mini window ready');
  miniSocket = new WebSocket(miniTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { miniSocket.addEventListener('open', resolve, { once: true }); miniSocket.addEventListener('error', reject, { once: true }); });
  const miniPage = connect(miniSocket);
  const mini = await wait(async () => {
    const value = await miniPage.evaluate('({ compact: document.querySelector(".detached-workspace")?.dataset.compact, width: innerWidth, title: document.querySelector(".detached-heading strong")?.textContent, hasComposer: !!document.querySelector(".detached-composer textarea") })');
    return value.hasComposer ? value : null;
  }, 'Mini chat snapshot');
  assert.equal(mini.compact, 'true');
  assert.ok(mini.width >= 380 && mini.width <= 500);
  report.checks.push({ name: 'mini-chat', status: '成功', ...mini });
  assert.equal(await miniPage.evaluate('window.scodexWindow.action({ type: "draft", text: "迷你窗口草稿同步" })'), true);
  await wait(() => page.evaluate('window.scodex.getAppState().then(state => state.library.conversations.find(chat => chat.id === state.library.activeId)?.draft === "迷你窗口草稿同步")'), 'Mini draft synced');
  report.checks.push({ name: 'mini-draft-sync', status: '成功' });
  await fetch('http://127.0.0.1:' + port + '/json/close/' + miniTarget.id);
  await wait(async () => !(await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json()))
    .some(item => item.type === 'page' && item.url.includes('compact=1')), 'Mini window closed');
  assert.equal(await page.evaluate('document.querySelectorAll(".app-menu-trigger").length'), 4);
  report.checks.push({ name: 'mini-close-main-retained', status: '成功' });
  await page.evaluate('[...document.querySelectorAll(".app-menu-trigger")].find(item => item.textContent === "文件").click()');
  await page.evaluate('[...document.querySelectorAll(".app-menu-trigger")].find(item => item.textContent === "帮助").click()');
  await page.evaluate('[...document.querySelectorAll(".app-menu-popover [role=menuitem]")].find(item => item.textContent.includes("显示键盘快捷键")).click()');
  await wait(() => page.evaluate('document.querySelector(".settings-category-list") && document.querySelector(".settings-detail-heading h1")?.textContent === "键盘快捷键"'), 'Shortcut settings opened');
  report.checks.push({ name: 'help-shortcuts-navigation', status: '成功' });
  await page.evaluate('document.querySelector(".settings-shortcut-search input").focus()');
  await page.command('Input.insertText', { text: '新建对话' });
  const matching = await wait(() => page.evaluate('document.querySelector(".shortcut-field .icon-button")?.outerHTML'), 'Shortcut search result');
  assert.ok(matching.includes('移除新建对话快捷键'));
  await page.evaluate('document.querySelector(".shortcut-field .icon-button").click()');
  await wait(() => page.evaluate('window.scodex.getAppState().then(state => state.preferences.shortcuts.newChat === "")'), 'Shortcut cleared and saved');
  report.checks.push({ name: 'shortcut-search-clear-save', status: '成功' });
  await page.evaluate('[...document.querySelectorAll(".settings-category")].find(item => item.textContent.trim() === "外观").click()');
  await wait(() => page.evaluate('document.querySelector(".settings-detail-heading h1")?.textContent === "外观"'), 'Appearance settings opened');
  await page.evaluate('(() => { const select = [...document.querySelectorAll("select")].find(item => item.getAttribute("aria-label") === "减少动态效果"); select.value = "on"; select.dispatchEvent(new Event("change", { bubbles: true })); })()');
  await wait(() => page.evaluate('window.scodex.getAppState().then(state => state.preferences.reduceMotion === "on")'), 'Reduced motion saved');
  assert.equal(await page.evaluate('document.querySelector(".app-shell")?.dataset.reducedMotion'), 'true');
  report.checks.push({ name: 'reduced-motion-save-apply', status: '成功' });
  await page.evaluate('[...document.querySelectorAll(".settings-category")].find(item => item.textContent.trim() === "电脑操控").click()');
  await wait(() => page.evaluate('document.querySelector(".settings-detail-heading h1")?.textContent === "电脑操控"'), 'Computer settings opened');
  const apps = await page.evaluate('[...document.querySelectorAll(".integration-settings .settings-row-copy strong")].map(item => item.textContent.trim())');
  assert.ok(apps.some(name => /Word/i.test(name)));
  assert.ok(apps.includes('任意应用'));
  report.checks.push({ name: 'computer-word-any-app', status: '成功', apps: apps.filter(name => /Word|任意应用/.test(name)) });
  await page.evaluate('[...document.querySelectorAll(".settings-category")].find(item => item.textContent.trim() === "常规").click()');
  await wait(() => page.evaluate('document.querySelector(".settings-detail-heading h1")?.textContent === "常规"'), 'General settings opened');
  await page.evaluate('[...document.querySelectorAll("[role=switch]")].find(item => item.getAttribute("aria-label") === "首页建议").click()');
  await wait(() => page.evaluate('window.scodex.getAppState().then(state => state.preferences.homeSuggestions === true)'), 'Home suggestions saved');
  await page.evaluate('[...document.querySelectorAll(".app-menu-trigger")].find(item => item.textContent === "文件").click()');
  await page.evaluate('[...document.querySelectorAll(".app-menu-popover [role=menuitem]")].find(item => item.textContent.includes("新聊天")).click()');
  await wait(() => page.evaluate('document.querySelectorAll(".workspace-home-suggestions button").length === 3'), 'Home suggestions rendered');
  await page.evaluate('document.querySelector(".workspace-home-suggestions button").click()');
  const suggestion = await page.evaluate('[...document.querySelectorAll("textarea")].find(item => item.getAttribute("aria-label") === "输入工作内容")?.value');
  assert.ok(suggestion?.includes('概览当前项目'));
  report.checks.push({ name: 'home-suggestion-composer', status: '成功' });
  await page.evaluate('[...document.querySelectorAll(".app-menu-trigger")].find(item => item.textContent === "编辑").click()');
  await page.evaluate('[...document.querySelectorAll(".app-menu-popover [role=menuitem]")].find(item => item.textContent.includes("设置")).click()');
  await wait(() => page.evaluate('document.querySelector(".settings-detail-heading h1")?.textContent === "常规"'), 'General settings reopened');
  await page.evaluate('[...document.querySelectorAll("[role=switch]")].find(item => item.getAttribute("aria-label") === "默认使用独立聊天").click()');
  await wait(() => page.evaluate('window.scodex.getAppState().then(state => state.preferences.defaultIndependentChat === true)'), 'Detached chat default saved');
  await page.evaluate('[...document.querySelectorAll(".app-menu-trigger")].find(item => item.textContent === "文件").click()');
  await page.evaluate('[...document.querySelectorAll(".app-menu-popover [role=menuitem]")].find(item => item.textContent.includes("新聊天")).click()');
  const detachedTarget = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json()))
    .find(item => item.type === 'page' && item.url.includes('workspaceWindow=chat') && !item.url.includes('compact=1')), 'Default detached chat opened');
  const detachedSocket = new WebSocket(detachedTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { detachedSocket.addEventListener('open', resolve, { once: true }); detachedSocket.addEventListener('error', reject, { once: true }); });
  const detachedPage = connect(detachedSocket);
  assert.equal(await wait(() => detachedPage.evaluate('document.querySelector(".detached-workspace")?.dataset.compact'), 'Detached chat rendered'), 'false');
  report.checks.push({ name: 'default-detached-chat', status: '成功' });
  await fetch('http://127.0.0.1:' + port + '/json/close/' + detachedTarget.id);
  detachedSocket.close();
  await page.evaluate('window.scodex.quitApp()');
  await wait(() => app.exitCode !== null, 'Electron exited before restart', 15000);
  socket.close();
  const restartPort = await freePort();
  app = spawn(executable, ['--remote-debugging-port=' + restartPort, '--user-data-dir=' + profile, '--disable-gpu'], {
    windowsHide: true, stdio: 'ignore', env: { ...process.env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') },
  });
  const restartTarget = await wait(async () => (await fetch('http://127.0.0.1:' + restartPort + '/json/list').then(response => response.json()))
    .find(item => item.type === 'page' && item.url.startsWith('file:')), 'Restarted Electron ready', 45000);
  socket = new WebSocket(restartTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket);
  const restored = await wait(() => page.evaluate('window.scodex.getAppState().then(state => ({ version: state.version, homeSuggestions: state.preferences.homeSuggestions, defaultIndependentChat: state.preferences.defaultIndependentChat, reduceMotion: state.preferences.reduceMotion, newChatShortcut: state.preferences.shortcuts.newChat }))'), 'Preferences after restart');
  assert.deepEqual(restored, { version: expectedVersion, homeSuggestions: true, defaultIndependentChat: true, reduceMotion: 'on', newChatShortcut: '' });
  report.checks.push({ name: 'restart-preferences', status: '成功', ...restored });
  report.status = '成功';
  report.version = initial.version;
  report.screenshot = path.join(output, 'menu.png');
}

(async () => {
  try { await main(); }
  catch (error) { report.error = String(error?.stack || error); process.exitCode = 1; }
  finally {
    if (page && app?.exitCode === null) await page.evaluate('window.scodex.quitApp()').catch(() => {});
    if (app && app.exitCode === null) await wait(() => app.exitCode !== null, 'Electron process exit', 15000).catch(() => app.kill());
    if (app && app.exitCode === null && app.signalCode === null) await wait(() => app.exitCode !== null || app.signalCode !== null, 'Electron stopped after termination', 15000).catch(() => {});
    socket?.close();
    miniSocket?.close();
    await fs.mkdir(output, { recursive: true });
    if (!app || app.exitCode !== null || app.signalCode !== null) {
      await fs.rm(fixture, { recursive: true, force: true });
      report.fixtureRemoved = true;
    }
    await fs.writeFile(path.join(output, 'actual-ui.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ status: report.status, checks: report.checks.map(item => item.name), error: report.error }));
  }
})();
