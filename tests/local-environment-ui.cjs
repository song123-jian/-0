const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const execute = promisify(execFile);
const dockMode = process.env.SCODEX_ENVIRONMENT_DOCK === '1';
const root = path.resolve(__dirname, '..');
const executable = path.resolve(process.env.SCODEX_ENVIRONMENT_EXE || path.join(root, 'release/round-1.3.81/candidate-r7/win-unpacked/Scodex工作台.exe'));
const output = path.resolve(process.env.SCODEX_ENVIRONMENT_OUTPUT || path.join(root, 'release/round-1.3.81/local-environment-ui'));
const fixture = path.join(output, 'fixture');
const profile = path.join(fixture, 'profile'), home = path.join(fixture, 'home'), repo = path.join(fixture, 'repo'), secondRepo = path.join(fixture, 'second-repo'), reference = path.join(fixture, 'reference');
const report = { status: '未测试', executable, version: require(path.join(root, 'package.json')).version, checks: [] };
let app, socket, page, fixtureOwned = false;

async function launch(port) {
  app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--disable-gpu'], {
    windowsHide: true, stdio: 'ignore', env: { ...process.env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: reference, SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') },
  });
  const target = await wait(async () => (await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json()))
    .find(item => item.type === 'page' && item.url.startsWith('file:')), 'Electron ready', 45000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket);
  await wait(() => page.evaluate('document.querySelector(".app-menu-trigger") && window.scodex.getAppState().then(state => state.version)'), 'Workbench ready');
  assert.equal(await page.evaluate('window.scodex.getAppState().then(state => state.version)'), report.version);
}

async function stop() {
  if (page && app?.exitCode === null) await page.evaluate('window.scodex.quitApp()').catch(() => {});
  if (app && app.exitCode === null) await wait(() => app.exitCode !== null || app.signalCode !== null, 'Electron exit', 15000).catch(() => app.kill());
  socket?.close(); socket = null; page = null;
}

const click = selector => page.evaluate('(() => { const item = document.querySelector(' + JSON.stringify(selector) + '); if (!item || item.disabled) throw Error("Missing button: " + ' + JSON.stringify(selector) + '); item.click(); return true; })()');
const input = (label, value) => page.evaluate('(() => { const item = document.querySelector(' + JSON.stringify(`[aria-label="${label}"]`) + '); if (!item) throw Error("Missing field: " + ' + JSON.stringify(label) + '); const proto = item instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, "value").set.call(item, ' + JSON.stringify(value) + '); item.dispatchEvent(new Event("input", { bubbles: true })); return true; })()');
const select = (label, value) => page.evaluate('(() => { const item = document.querySelector(' + JSON.stringify(`[aria-label="${label}"]`) + '); if (!item) throw Error("Missing select: " + ' + JSON.stringify(label) + '); item.value = ' + JSON.stringify(value) + '; item.dispatchEvent(new Event("change", { bubbles: true })); return true; })()');
const category = name => page.evaluate('(() => { const item = [...document.querySelectorAll(".settings-category")].find(button => button.textContent.trim() === ' + JSON.stringify(name) + '); if (!item) throw Error("Category missing"); item.click(); })()');

async function openSettings() {
  await page.evaluate('[...document.querySelectorAll(".app-menu-trigger")].find(item => item.textContent === "编辑").click()');
  await page.evaluate('[...document.querySelectorAll(".app-menu-popover [role=menuitem]")].find(item => item.textContent.trim().startsWith("设置")).click()');
  await wait(() => page.evaluate('Boolean(document.querySelector(".settings-category-list"))'), 'Settings ready');
}

const activeProject = () => page.evaluate('window.scodex.getAppState().then(state => state.activeProjectId)');

async function selectProject(id) {
  await click('[data-project-id=' + JSON.stringify(id) + ']');
  await wait(async () => await activeProject() === id && await page.evaluate('Boolean(document.querySelector(".task-topbar"))'), 'Project chat opened');
}

async function runToolbarAction(name, outputSelector, expectedPath, excludedText) {
  await click('.task-topbar [aria-label="聊天选项"]');
  await click('.workspace-chat-header-menu [data-action="chat-tools"]');
  const action = '.workspace-chat-header-submenu [data-action^="environment:"][title="Run"]:not(:disabled)';
  await wait(() => page.evaluate(`Boolean(document.querySelector(${JSON.stringify(action)}))`), 'Toolbar action available');
  await click(action);
  const selector = JSON.stringify(outputSelector + ' .environment-output');
  const result = await wait(() => page.evaluate('(() => { const item = document.querySelector(' + selector + '); return item?.textContent.includes("执行成功") && item.textContent; })()'), 'Environment output visible');
  assert.ok(result.includes(name) && result.toLowerCase().includes(expectedPath.toLowerCase()), result);
  assert.ok(!excludedText || !result.includes(excludedText));
}

async function runTerminal(where, expectedPath) {
  await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'j', code: 'KeyJ', modifiers: 2, windowsVirtualKeyCode: 74 });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'j', code: 'KeyJ', modifiers: 2, windowsVirtualKeyCode: 74 });
  const control = where + ' [aria-label="PowerShell 命令"]';
  const escaped = JSON.stringify(control);
  await wait(() => page.evaluate('document.querySelector(' + escaped + ')?.disabled === false'), 'Integrated terminal ready');
  const prompt = await page.evaluate('document.querySelector(' + escaped + ').previousElementSibling.textContent');
  assert.ok(prompt.toLowerCase().includes(expectedPath.toLowerCase()), prompt);
  const command = JSON.stringify("Write-Output ('dock' + '-check')");
  await page.evaluate('(() => { const item = document.querySelector(' + escaped + '); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(item, ' + command + '); item.dispatchEvent(new Event("input", { bubbles: true })); })()');
  await click(where + ' [aria-label="执行命令"]');
  await wait(() => page.evaluate('document.querySelector(' + JSON.stringify(where + ' .terminal-output') + ')?.textContent.includes("dock-check")'), 'Terminal command ran');
}

async function checkDock(port) {
  await category('常规');
  await wait(() => page.evaluate('Boolean(document.querySelector("[aria-label=默认终端位置]"))'), 'General settings ready');
  await select('默认终端位置', 'bottom');
  await wait(() => page.evaluate('window.scodex.getAppState().then(state => state.preferences.terminalPlacement === "bottom")'), 'Bottom preference persisted');
  await selectProject('environment-test');
  await runToolbarAction('action-ok', '.workbench-bottom-dock:not([hidden])', repo, 'second-ok');
  await runTerminal('.workbench-bottom-dock:not([hidden])', repo);
  report.checks.push({ name: 'bottom-dock-uses-first-project', status: '成功' });
  await selectProject('environment-second');
  await runToolbarAction('second-ok', '.workbench-bottom-dock:not([hidden])', secondRepo, 'action-ok');
  await runTerminal('.workbench-bottom-dock:not([hidden])', secondRepo);
  report.checks.push({ name: 'bottom-dock-switches-project-without-mixing-output', status: '成功' });
  await click('[aria-label="隐藏底部面板"]');
  await openSettings(); await category('常规');
  await select('默认终端位置', 'right');
  await wait(() => page.evaluate('window.scodex.getAppState().then(state => state.preferences.terminalPlacement === "right")'), 'Right preference persisted');
  await selectProject('environment-test');
  await runToolbarAction('action-ok', '.browser-pane:not([hidden]) .browser-tool-tab-content:not([hidden])', repo, 'second-ok');
  await runTerminal('.browser-pane:not([hidden]) .browser-tool-tab-content:not([hidden])', repo);
  report.checks.push({ name: 'right-dock-uses-current-project', status: '成功' });
  await stop(); await launch(port);
  assert.equal(await page.evaluate('window.scodex.getAppState().then(state => state.preferences.terminalPlacement)'), 'right');
  await selectProject('environment-second');
  await runToolbarAction('second-ok', '.browser-pane:not([hidden]) .browser-tool-tab-content:not([hidden])', secondRepo, 'action-ok');
  report.checks.push({ name: 'dock-preference-and-project-actions-survive-restart', status: '成功' });
}

async function main() {
  if (!path.relative(path.join(root, 'release'), output) || path.relative(path.join(root, 'release'), output).startsWith('..')) throw Error('报告目录必须位于 release。');
  await fs.mkdir(output, { recursive: true }); await fs.mkdir(fixture); fixtureOwned = true;
  for (const directory of [profile, home, repo, secondRepo, reference, path.join(repo, '.codex')]) await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(reference, 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'Write-Output user-hook' }] }] } }));
  await fs.writeFile(path.join(repo, '.codex', 'config.toml'), '[[hooks.PreToolUse]]\nmatcher = "Bash"\n[[hooks.PreToolUse.hooks]]\ntype = "command"\ncommand = "Write-Output project-hook"\n');
  await execute('git', ['-C', repo, 'init'], { windowsHide: true });
  await fs.writeFile(path.join(repo, 'readme.txt'), 'environment test');
  await execute('git', ['-C', repo, 'add', '.'], { windowsHide: true });
  await execute('git', ['-C', repo, '-c', 'user.name=UI Test', '-c', 'user.email=ui@example.invalid', 'commit', '-m', 'fixture'], { windowsHide: true });
  const now = new Date().toISOString();
  await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ workspaceRoot: repo, activeProjectId: 'environment-test', projects: [
    { id: 'environment-test', name: '环境验收', path: repo, createdAt: now, updatedAt: now },
    { id: 'environment-second', name: '第二项目', path: secondRepo, createdAt: now, updatedAt: now },
  ], preferences: { closeConfirmation: 'never', closeToTray: false } }));
  await fs.writeFile(path.join(home, 'codex-settings.json'), JSON.stringify({ sandboxMode: 'danger-full-access', approvalPolicy: 'never' }));
  const port = await freePort(); await launch(port); await openSettings();
  await category('环境');
  await wait(() => page.evaluate('Boolean(document.querySelector("[aria-label=环境名称]"))'), 'Environment page');
  assert.equal(await page.evaluate('document.querySelector("[aria-label=环境项目]")?.value'), 'environment-test');
  await input('环境名称', 'Environment UI');
  await click('[role="tab"][aria-selected="false"]:nth-child(2)');
  await input('Windows 设置脚本', "Write-Output 'setup-ok'");
  await input('Windows 清理脚本', "Write-Output 'cleanup-ok'");
  await click('[aria-label="添加操作"]');
  await input('操作 1 名称', 'Run');
  await input('Run win32 脚本', dockMode ? "Write-Output 'action-ok'; (Get-Location).Path" : "Write-Output 'action-ok'");
  await click('.environment-footer .primary-button');
  await wait(async () => (await page.evaluate('window.scodex.getLocalEnvironment("environment-test")')).trusted, 'Environment saved and trusted');
  assert.equal((await page.evaluate('window.scodex.getLocalEnvironment("environment-test")')).config.actions[0].name, 'Run');
  report.checks.push({ name: 'environment-save-and-trust', status: '成功' });
  await click('[aria-label="运行 Run"]');
  await wait(() => page.evaluate('document.querySelector(".environment-result")?.textContent.includes("action-ok")'), 'Action completed');
  report.checks.push({ name: 'custom-action-execution', status: '成功' });
  await select('环境项目', 'environment-second');
  await wait(() => page.evaluate('document.querySelector("[aria-label=环境名称]")?.value === ""'), 'Second project environment');
  await input('环境名称', 'Second environment');
  await click('[aria-label="添加操作"]');
  await input('操作 1 名称', 'Run');
  await input('Run win32 脚本', dockMode ? "Write-Output 'second-ok'; (Get-Location).Path" : "Write-Output 'second-ok'");
  await click('.environment-footer .primary-button');
  await wait(async () => (await page.evaluate('window.scodex.getLocalEnvironment("environment-second")')).trusted, 'Second environment saved');
  assert.equal(await page.evaluate('document.querySelector(' + JSON.stringify('[aria-label="运行 Run"]') + ')?.disabled'), true);
  await click('[data-project-id="environment-second"]');
  await wait(() => page.evaluate('window.scodex.getAppState().then(state => state.activeProjectId === "environment-second")'), 'Second project selected');
  await openSettings(); await category('环境');
  await wait(() => page.evaluate('document.querySelector("[aria-label=环境项目]")?.value === "environment-second" && document.querySelector("[aria-label=环境名称]")?.value === "Second environment"'), 'Second environment loaded');
  const secondActions = (await page.evaluate('window.scodex.getLocalEnvironment("environment-second")')).config.actions;
  const actionButtons = await page.evaluate('[...document.querySelectorAll(".environment-actions button")].map(item => item.getAttribute("aria-label"))');
  assert.equal(secondActions.length, 1, JSON.stringify({ secondActions, actionButtons }));
  assert.ok(actionButtons.includes('运行 Run'), JSON.stringify({ secondActions, actionButtons }));
  await click('[aria-label="运行 Run"]');
  await wait(() => page.evaluate('document.querySelector(".environment-result")?.textContent.includes("second-ok")'), 'Second action completed');
  await click('[data-project-id="environment-test"]');
  await wait(() => page.evaluate('window.scodex.getAppState().then(state => state.activeProjectId === "environment-test")'), 'First project selected again');
  await openSettings(); await category('环境');
  await wait(() => page.evaluate('document.querySelector("[aria-label=环境名称]")?.value === "Environment UI"'), 'First environment restored');
  assert.equal((await page.evaluate('window.scodex.getLocalEnvironment("environment-second")')).config.name, 'Second environment');
  report.checks.push({ name: 'two-project-switch-and-isolation', status: '成功' });
  if (dockMode) {
    await checkDock(port);
    report.status = '成功';
    return;
  }
  const tree = await page.evaluate('window.scodex.createWorktree(true)');
  assert.equal(tree.setupResult.ok, true); assert.match(tree.setupResult.output, /setup-ok/);
  assert.equal((await page.evaluate('window.scodex.removeWorktree(' + JSON.stringify(tree.id) + ')')).head, tree.head);
  report.checks.push({ name: 'worktree-setup-and-cleanup', status: '成功' });
  await category('钩子');
  await wait(() => page.evaluate('document.querySelectorAll(".settings-row-copy strong").length >= 2'), 'Hooks listed');
  assert.equal((await page.evaluate('window.scodex.listHooks()')).entries.length, 2);
  await click('[aria-label="重新加载钩子"]');
  report.checks.push({ name: 'hook-sources-and-refresh', status: '成功' });
  await category('环境');
  await page.command('Emulation.setDeviceMetricsOverride', { width: 1064, height: 660, deviceScaleFactor: 1, mobile: false });
  await wait(() => page.evaluate('Boolean(document.querySelector(".environment-platforms"))'), 'Environment layout');
  assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth + 1'), false);
  const screenshot = await page.command('Page.captureScreenshot', { format: 'png' });
  report.screenshot = path.join(output, 'environment-settings.png');
  await fs.writeFile(report.screenshot, Buffer.from(screenshot.data, 'base64'));
  await page.command('Emulation.clearDeviceMetricsOverride');
  report.checks.push({ name: 'narrow-layout', status: '成功' });
  await stop(); await launch(port);
  assert.equal((await page.evaluate('window.scodex.getLocalEnvironment("environment-test")')).config.name, 'Environment UI');
  assert.equal((await page.evaluate('window.scodex.listHooks()')).entries.length, 2);
  report.checks.push({ name: 'restart-persists-environment', status: '成功' });
  report.status = '成功';
}

(async () => {
  try { await main(); }
  catch (error) { console.error(error); process.exitCode = 1; }
  finally {
    await stop();
    if (fixtureOwned && (!app || app.exitCode !== null || app.signalCode !== null)) { await fs.rm(fixture, { recursive: true, force: true }); report.fixtureRemoved = true; }
    if (report.status === '成功') await fs.writeFile(path.join(output, 'actual-ui.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ status: report.status, checks: report.checks.map(item => item.name), fixtureRemoved: report.fixtureRemoved }));
  }
})();
