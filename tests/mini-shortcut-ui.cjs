const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const round = path.resolve(__dirname, '../release/round-1.3.81');
const executable = path.resolve(process.env.SCODEX_MINI_EXE || path.join(round, 'candidate-r49/win-unpacked/Scodex工作台.exe'));
const version = require('../package.json').version;
const externalTitle = 'Scodex Mini Windows Hotkey Fixture';
const defaultKey = 'Alt+Win+P';
const changedKey = 'Ctrl+Alt+Win+F9';
const conflictKey = 'Ctrl+Alt+Shift+F10';
const report = { status: '未测试', executable, version, environment: `${os.platform()} ${os.release()} ${os.arch()}`, checks: [] };
const quote = JSON.stringify;
const mainComposer = 'textarea[aria-label="输入工作内容"]';
const miniComposer = 'textarea[aria-label="独立窗口输入工作内容"]';
let output, fixture, profile, historyPath, app, external, port, page, mainSocket, externalReady = false, externalFocus = 0, externalForeground = false;
const replies = new Map();
let controlPath, requestNumber = 0;
const nativeLimit = 105000;
const restartOnly = process.argv.includes('--restart-only');
const nativeOnly = restartOnly || process.argv.includes('--native-only');
report.scope = restartOnly ? 'restart-only' : nativeOnly ? 'native-only' : 'full';

const record = (name, evidence) => { report.checks.push({ status: '成功', name, evidence }); console.log(`PASS ${name}`); };
const live = child => child && child.exitCode === null && child.signalCode === null;
const targets = () => fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) }).then(response => response.json());
const minis = async () => (await targets()).filter(item => item.type === 'page' && item.url.includes('workspaceWindow=chat') && item.url.includes('compact=1'));
const prefs = async () => (await readSettings()).preferences;
const readSettings = async () => JSON.parse(await fs.readFile(path.join(profile, 'settings.json'), 'utf8'));
const history = async () => JSON.parse(await fs.readFile(historyPath, 'utf8'));
const status = () => page.evaluate('window.scodex.miniShortcut()');
const miniField = '.settings-detail .shortcut-field';
const bindingText = () => page.evaluate(`document.querySelector(${quote(miniField + ' kbd')})?.textContent`);

async function opened(child) {
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
}

async function attach(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  return socket;
}

async function startExternal() {
  const root = path.join(fixture, 'outside-app');
  controlPath = path.join(root, 'control.json');
  await fs.mkdir(root);
  await fs.writeFile(path.join(root, 'package.json'), quote({ name: 'scodex-mini-fixture', version: '1.0.0', main: 'main.cjs' }), { flag: 'wx' });
  await fs.writeFile(path.join(root, 'main.cjs'), `
const { app, BrowserWindow, globalShortcut } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
app.setPath('userData', path.join(__dirname, 'profile'));
const conflict = 'Ctrl+Alt+Shift+F10';
app.whenReady().then(async () => {
  if (!globalShortcut.register(conflict, () => {})) throw Error('Test conflict key was already occupied');
  const window = new BrowserWindow({ title: ${quote(externalTitle)}, width: 590, height: 260, autoHideMenuBar: true, show: false });
  window.on('focus', () => console.log('FOCUS'));
  window.on('blur', () => console.log('BLUR'));
  await window.loadURL('data:text/html;charset=UTF-8,' + encodeURIComponent('<title>Scodex Mini Windows Hotkey Fixture</title><main style="margin:36px;font:18px Segoe UI"><h1>Mini hotkey test</h1><p>This separate window supplies the foreground for Windows shortcut checks.</p></main>'));
  window.show();
  console.log('READY');
  let seen = 0;
  const control = setInterval(() => {
    let request;
    try { request = JSON.parse(fs.readFileSync(path.join(__dirname, 'control.json'), 'utf8')); } catch { return; }
    if (request.seq <= seen) return;
    seen = request.seq;
    if (request.action === 'quit') { clearInterval(control); app.quit(); return; }
    // Ask Windows whether Scodex still owns this accelerator. Release it immediately if available.
    if (request.action === 'probe-changed') {
      const key = 'Ctrl+Alt+Super+F9';
      const free = globalShortcut.register(key, () => {});
      if (free) globalShortcut.unregister(key);
      console.log('probe-changed ' + free);
    }
  }, 90);
}).catch(error => { console.error(error.message); app.exit(1); });
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
`, { flag: 'wx' });
  external = spawn(path.resolve(__dirname, '../node_modules/electron/dist/electron.exe'), [root, '--disable-gpu'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  createInterface({ input: external.stdout }).on('line', line => {
    if (line === 'READY') externalReady = true;
    if (line === 'FOCUS') { externalFocus += 1; externalForeground = true; }
    if (line === 'BLUR') externalForeground = false;
    const match = line.match(/^(probe-changed) (true|false)$/);
    if (match) replies.set(match[1], match[2] === 'true');
  });
  await opened(external);
  await wait(() => externalReady, 'Separate Windows fixture and collision binding');
}

async function testAvailability(available) {
  replies.delete('probe-changed');
  assert.ok(live(external));
  await fs.writeFile(controlPath, quote({ seq: ++requestNumber, action: 'probe-changed' }));
  await wait(() => replies.has('probe-changed'), 'Windows ownership probe returned');
  assert.equal(replies.get('probe-changed'), available);
}

async function start(projectId) {
  port = await freePort();
  app = spawn(executable, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--disable-gpu'], {
    windowsHide: true, stdio: 'ignore',
    env: { ...process.env, SCODEX_HOME: path.join(fixture, 'home'), SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'rules') },
  });
  await opened(app);
  const target = await wait(async () => (await targets()).find(item => item.type === 'page' && item.url.startsWith('file:') && !item.url.includes('workspaceWindow=')), 'Packaged Scodex renderer', 30000);
  mainSocket = await attach(target);
  page = connect(mainSocket);
  await wait(() => page.evaluate(`Boolean(document.querySelector(${quote(mainComposer)})) && Boolean(document.querySelector('[data-project-id="${projectId}"][aria-current="true"]'))`), 'Expected isolated project is active');
  assert.equal(await page.evaluate('window.scodex.getAppState().then(state => state.version)'), version);
}

async function stopApp() {
  try {
    if (live(app)) {
      await page?.evaluate('window.scodex.quitApp()').catch(() => {});
      try { await wait(() => !live(app), 'Graceful Scodex exit', 15000); }
      catch (error) { app.kill(); await wait(() => !live(app), 'Candidate exited after termination', 4000); throw error; }
    }
  } finally { mainSocket?.close(); page = null; }
}

async function stopExternal() {
  if (!live(external)) return;
  await fs.writeFile(controlPath, quote({ seq: ++requestNumber, action: 'quit' }));
  try { await wait(() => !live(external), 'External fixture exit', 4500); }
  catch (error) { external.kill(); await wait(() => !live(external), 'External fixture terminated', 4000); throw error; }
}

async function click(selector, text) {
  const box = await page.evaluate(`(() => {
    const selected = [...document.querySelectorAll(${quote(selector)})].find(item => ${text === undefined ? 'true' : `item.textContent.trim() === ${quote(text)}`});
    if (selected?.disabled || !selected?.getClientRects().length) return null;
    selected.scrollIntoView({ block:'nearest', inline:'nearest' });
    const { x,y,width,height } = selected.getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  })()`);
  assert.ok(box, `Missing control: ${selector} ${text || ''}`);
  for (const type of ['mousePressed', 'mouseReleased']) await page.command('Input.dispatchMouseEvent', { ...box, type, button: 'left', clickCount: 1 });
}

async function editKeys(key, flags = 0) {
  const windowsVirtualKeyCode = key === 'Escape' ? 27 : 111 + Number(key.slice(1));
  for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', { type, key, code: key, modifiers: flags, windowsVirtualKeyCode });
}

async function openMiniSettings() {
  await click('.settings-activity');
  await click('button.settings-category', '迷你界面');
  await wait(() => page.evaluate(`Boolean(document.querySelector(${quote(miniField + ' button:not([disabled])')}))`), 'Mini hotkey setting loaded');
}

async function beginEditing() {
  await click(miniField + ' button', '修改');
  await wait(async () => await bindingText() === '请按组合键', 'Hotkey capture active');
}

async function nativeMini(label, key, project, chatId, draft, existing = null) {
  const oldFocus = externalFocus, alreadyForeground = externalForeground;
  console.log(`NATIVE ${label} | ${key} | ${externalTitle}`);
  let socket, mini;
  try {
    const target = await wait(async () => {
      const current = (await minis()).find(item => existing ? item.id === existing : true);
      return current && (alreadyForeground || externalFocus > oldFocus) && current;
    }, 'External window focused and Mini target present', nativeLimit);
    socket = await attach(target);
    mini = connect(socket);
    const snap = await wait(async () => {
      const focused = await mini.evaluate(`document.hasFocus() && document.activeElement?.getAttribute('aria-label') === '独立窗口输入工作内容' && Boolean(document.querySelector(${quote(miniComposer)}))`);
      const state = await mini.evaluate('window.scodexWindow.getSnapshot()');
      return focused && state?.project?.id === project && state?.chat && state;
    }, `Windows foreground and focused composer belong to ${project}`, 12000);
    if (chatId) assert.equal(snap.chat.id, chatId);
    assert.equal(await mini.evaluate(`document.querySelector(${quote(miniComposer)}).value`), draft);
    assert.equal(await mini.evaluate('document.querySelector("main.detached-workspace").dataset.compact'), 'true');
    return { target: target.id, chat: snap.chat.id };
  } finally { socket?.close(); }
}

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function main() {
  assert.equal(process.platform, 'win32');
  const testRoot = await fs.realpath(round);
  output = await fs.mkdtemp(path.join(testRoot, 'mini-shortcut-r49-ui-'));
  console.log(`RESULT ${output}`);
  fixture = await fs.mkdtemp(path.join(output, 'fixture-'));
  profile = path.join(fixture, 'candidate-profile');
  historyPath = path.join(profile, 'conversations.json');
  await fs.mkdir(profile);
  const now = new Date().toISOString();
  const projects = [['alpha', '项目甲'], ['beta', '项目乙']].map(([id, name]) => ({ id, name, path: path.join(fixture, id), createdAt: now, updatedAt: now }));
  await Promise.all(projects.map(project => fs.mkdir(project.path)));
  await fs.writeFile(path.join(profile, 'settings.json'), quote({ activeProjectId: 'alpha', workspaceRoot: projects[0].path, projects, preferences: { browserPanelOpen: false, closeConfirmation: false, closeToTray: false, trayEnabled: false, ...(nativeOnly ? { miniShortcut: changedKey } : {}) } }), { flag: 'wx' });
  await fs.writeFile(historyPath, quote({ version: 2, activeId: 'alpha-chat', conversations: [{ id: 'alpha-chat', projectId: 'alpha', title: '甲窗验收', draft: '只属于项目甲', messages: [], createdAt: now, updatedAt: now }] }), { flag: 'wx' });
  await startExternal();
  await start('alpha');
  if (nativeOnly) {
    assert.deepEqual(await status(), { value: changedKey, active: true });
  } else {
    await openMiniSettings();
    assert.equal(await bindingText(), defaultKey);
    const initial = await status();
    if (initial.active) {
      await nativeMini('default', defaultKey, 'alpha', 'alpha-chat', '只属于项目甲');
    } else {
      assert.match(await page.evaluate('document.querySelector(".settings-detail [role=status]")?.textContent'), /可能已被占用/);
    }
    record('默认组合键和原迷你窗口入口可见', { binding: defaultKey, runtime: initial.active ? '外部窗口触发成功' : '当前桌面有系统冲突，提示可见' });
    assert.equal(await page.evaluate('[...document.querySelectorAll(".settings-detail button")].some(el=>el.textContent.trim()==="打开迷你界面" && !el.disabled)'), true);

    await beginEditing();
    await editKeys('Escape');
    await wait(async () => await bindingText() === defaultKey, 'Escape cancels capture');
    assert.equal((await status()).value, defaultKey);
    await beginEditing();
    await editKeys('F9', 7);
    await wait(async () => (await prefs()).miniShortcut === changedKey && (await status()).active && await bindingText() === changedKey, 'Ctrl, Alt and Win captured and persisted separately');
    await testAvailability(false);
    record('更换绑定保留 Win 键，取消不改原绑定', { persisted: changedKey, cancel: 'Escape', registeredAtOs: true });

    await beginEditing();
    await editKeys('F10', 11);
    await wait(() => page.evaluate(`document.querySelector('.settings-detail [role="alert"]')?.textContent.includes(${quote(conflictKey)})`), 'Windows registration conflict shown');
    assert.equal(await bindingText(), changedKey);
    assert.deepEqual(await status(), { value: changedKey, active: true });
    assert.equal((await prefs()).miniShortcut, changedKey);
    record('系统冲突保留原绑定和磁盘值', { collision: conflictKey, current: changedKey });
  }

  if (!restartOnly) {
    const prior = (await minis())[0]?.id;
    const alpha = await nativeMini('alpha', changedKey, 'alpha', 'alpha-chat', '只属于项目甲', prior);
    await nativeMini('reuse', changedKey, 'alpha', 'alpha-chat', '只属于项目甲', alpha.target);
    assert.equal((await minis()).length, 1);
    record('外部窗口可唤起 Mini，再次按键聚焦同一窗口', { registered: changedKey, project: 'alpha', targetReused: true, composerFocused: true });
  }

  await click('[data-project-id="beta"]');
  await wait(async () => (await readSettings()).activeProjectId === 'beta', 'Switched to project beta');
  await stopApp();
  // Reset only the isolated fixture chat store to test a truly empty destination after restart.
  const before = await history();
  await fs.writeFile(historyPath, quote({ ...before, activeId: 'alpha-chat', conversations: before.conversations.filter(chat => chat.projectId === 'alpha') }));
  await start('beta');
  assert.deepEqual(await status(), { value: changedKey, active: true });
  assert.equal((await history()).conversations.some(chat => chat.projectId === 'beta'), false);
  const beta = await nativeMini('beta-restart', changedKey, 'beta', null, '');
  const after = await history();
  assert.notEqual(beta.chat, 'alpha-chat');
  assert.equal(after.conversations.find(chat => chat.id === beta.chat)?.projectId, 'beta');
  assert.equal(after.conversations.find(chat => chat.id === 'alpha-chat').draft, '只属于项目甲');
  record('重启恢复按键，项目乙无聊天时打开空白输入', { project: 'beta', otherProjectDraftPreserved: true, newChatPersisted: true, key: changedKey });

  await openMiniSettings();
  assert.equal(await bindingText(), changedKey);
  await click(miniField + ' button[title="移除快捷键"]');
  await wait(async () => (await prefs()).miniShortcut === '' && await bindingText() === '未设置', 'Removing the shortcut is persisted');
  await testAvailability(true);
  await stopApp();
  await start('beta');
  await openMiniSettings();
  assert.deepEqual(await status(), { value: '', active: false });
  assert.equal(await bindingText(), '未设置');
  await testAvailability(true);
  assert.equal((await minis()).length, 0);
  record('清除即释放系统组合键，重启后保持未设置', { windowsReleased: true, persisted: '', restarted: true });
  report.executableSha256 = await digest(executable);
  report.asarSha256 = await digest(path.join(path.dirname(executable), 'resources', 'app.asar'));
  report.status = '成功';
}

(async () => {
  try { await main(); }
  catch (error) { console.error(error); process.exitCode = 1; }
  finally {
    for (const stop of [stopApp, stopExternal]) {
      try { await stop(); }
      catch (error) { console.error(error); report.status = '未测试'; process.exitCode = 1; }
    }
    report.processesExited = !live(app) && !live(external);
    if (fixture && report.processesExited) {
      try {
        const resolved = await fs.realpath(fixture);
        assert.equal(path.dirname(resolved), await fs.realpath(output));
        assert.ok(path.basename(resolved).startsWith('fixture-'));
        await fs.rm(resolved, { recursive: true });
        report.fixtureCleaned = true;
      } catch (error) { console.error(error); report.fixtureCleaned = false; process.exitCode = 1; }
    }
    if (output) await fs.writeFile(path.join(output, 'actual-ui.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
