// Isolated Windows UI verification using a real packaged app, browser extension or WinForms fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomUUID } = require('node:crypto');
const { wait, connect, freePort } = require('./agent-workflow-ui.cjs');

const execute = promisify(execFile), j = JSON.stringify;
const [scope, exe, output, browserExe] = process.argv.slice(2);
assert.ok(process.platform === 'win32' && ['desktop', 'Chrome', 'Edge'].includes(scope));
assert.ok(path.isAbsolute(exe || '') && path.isAbsolute(output || ''));
const desktop = scope === 'desktop';
assert.ok(desktop || path.isAbsolute(browserExe || ''));
const bridge = path.join(path.dirname(exe), 'resources', 'browser-handoff');
const extension = path.join(bridge, 'extension');
const extensionId = 'paanplaabmlfakhjniobjikgagapcfeh';
const testShell = process.env.SCODEX_HANDOFF_TEST_POWERSHELL || 'pwsh.exe';
const profile = path.join(output, 'profile'), workspace = path.join(output, 'project'), home = path.join(output, 'home');
const report = { scope, status: 'running', executable: exe, browser: browserExe, checks: [], modelCalls: 0, commits: 0 };
const sockets = new Set(), privateText = 'synthetic-extension-protected-value';
const windowsSecret = 'synthetic-window-protected-value';
let server, app, browser, browserExtension, win, ui, base, appPort, target, errorFromServer, registered = false;
let step = 'setup';

const safeEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:SCODEX_|CODEX_|ELECTRON_)|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|ACCESS_KEY|PRIVATE_KEY/i.test(key)));
const binary = (file, args, options = {}) => spawn(file, args, { env: safeEnv, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, ...options });
const evalIn = (surface, fn, ...args) => surface.evaluate('(' + fn.toString() + ')(...' + j(args) + ')');
const ev = (fn, ...args) => evalIn(ui, fn, ...args);
const targets = port => fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(1800) }).then(r => r.json());
async function attach(row) {
  const socket = new WebSocket(row.webSocketDebuggerUrl);
  await once(socket, 'open');
  sockets.add(socket);
  return connect(socket);
}
async function page(port, picker, label) {
  const row = await wait(async () => (await targets(port)).find(picker), label, 25000);
  return { row, cdp: await attach(row) };
}
async function click(text, surface = ui) {
  return wait(() => evalIn(surface, value => {
    const button = [...document.querySelectorAll('button')].find(el => !el.disabled && !el.hidden && (el.textContent.trim() === value || el.getAttribute('aria-label') === value));
    if (!button) return false;
    button.click(); return true;
  }, text), 'Visible button ' + text, 20000);
}
const state = () => ev(() => window.scodex.getInteractionState());
const phase = (value, key = target?.key) => wait(async () => (await state()).find(row => row.phase === value && row.key === key), 'Interaction ' + value, 25000);
const hasApproval = () => ev(() => Boolean(document.querySelector('.agent-approval')));
const finished = text => wait(() => ev(value => !document.querySelector('[aria-label="停止生成"]') && document.body.innerText.includes(value), text), 'Task answer ' + text, 30000);
const approvalGone = () => wait(async () => !await hasApproval(), 'Old approval removed');
const remember = (name, evidence) => { report.checks.push({ name, ...evidence }); console.log('PASS ' + name); };
async function submit(test) {
  await ev(value => {
    const area = document.querySelector('textarea[aria-label="输入工作内容"]');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, 'SURFACE_TEST ' + value + ' 在已共享的原目标继续操作。');
    area.dispatchEvent(new InputEvent('input', { bubbles: true }));
  }, test);
  await click('发送消息');
}
function response(res, name, args = {}) {
  const delta = name.startsWith('DONE ') ? { content: name.slice(5) } : { tool_calls: [{ index: 0, type: 'function', id: 'call_' + randomUUID(), function: { name, arguments: j(args) } }] };
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
  res.end('data: ' + j({ choices: [{ delta, finish_reason: null }] }) + '\n\ndata: ' + j({ choices: [{ delta: {}, finish_reason: delta.content ? 'stop' : 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
}
function model(body, res) {
  report.modelCalls++;
  assert.ok(!j(body).includes(privateText) && !j(body).includes(windowsSecret), 'Private fixture data reached model');
  const user = body.messages.findLastIndex(m => m.role === 'user' && /SURFACE_TEST/u.test(j(m.content)));
  const scenario = j(body.messages[user]?.content)?.match(/SURFACE_TEST ([a-z]+)/)?.[1];
  assert.ok(scenario);
  const prefix = desktop ? 'desktop_' : 'external_browser_';
  assert.ok(body.tools.length && body.tools.every(t => t.function.name.startsWith(prefix)));
  assert.ok(body.tools.every(t => !t.function.name.endsWith('_cdp')));
  const results = body.messages.slice(user + 1).filter(m => m.role === 'tool').map(m => JSON.parse(m.content));
  const prev = results.at(-1);
  const send = (name, args) => response(res, prefix + name, args);
  const done = () => response(res, 'DONE Verified ' + scenario);
  if (desktop) {
    const handle = Number(target.key.slice('desktop:'.length));
    const inspect = () => send('inspect', { window_handle: handle });
    if (!results.length) return inspect();
    if (scenario === 'replacement') { assert.equal(prev.ok, false); return done(); }
    const first = results[0];
    const commit = row => send('element', { snapshot_id: row.snapshot_id, ref: row.elements.find(e => e.name === 'Commit original').ref, operation: 'invoke' });
    if (results.length === 1) { assert.equal(first.window.handle, handle); return commit(first); }
    if (results.length === 2) { assert.equal(prev.ok, false); return commit(first); }
    if (results.length === 3) { assert.equal(prev.ok, false); assert.match(prev.error, /失效/); return inspect(); }
    if (results.length === 4) { assert.ok(prev.elements.some(e => e.name === 'Human changed draft')); assert.equal(prev.window.handle, handle); return commit(prev); }
    if (results.length === 5) { assert.equal(prev.window.handle, handle); return inspect(); }
    assert.ok(prev.elements.some(e => e.name === 'Committed once'));
    return done();
  }
  if (!results.length) return send('tabs');
  const id = results[0].tabs[0].id;
  assert.equal(id, target.key);
  if (results.length === 1) return send('request_takeover', { tab_id: id });
  if (scenario !== 'browser') { assert.equal(prev.ok, false); return done(); }
  const observe = () => send('snapshot', { tab_id: id });
  if (results.length === 2) { assert.equal(prev.needs_snapshot, true); return observe(); }
  if (!prev.ok || !prev.snapshot_id) return observe();
  if (prev.text.includes('Saved once')) return done();
  const filling = !prev.text.includes('Human changed draft') && !prev.text.includes('Prepared draft');
  const ref = prev.elements.find(e => e.name === (filling ? 'Draft field' : 'Commit once')).ref;
  return send(filling ? 'fill' : 'click', { tab_id: id, snapshot_id: prev.snapshot_id, ref, ...(filling && { text: 'Prepared draft' }) });
}
async function handler(req, res) {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    if (req.url === '/v1/chat/completions') return model(JSON.parse(body), res);
    const signedIn = (req.headers.cookie || '').includes('surface_test=signed_in');
    if (req.url === '/editor' && !signedIn) return res.writeHead(302, { location: '/sign-in' }).end();
    if (req.url === '/login' && req.method === 'POST') {
      assert.equal(new URLSearchParams(body).get('password'), privateText);
      return res.writeHead(303, { 'set-cookie': 'surface_test=signed_in; HttpOnly; SameSite=Lax', location: '/editor' }).end();
    }
    if (req.url === '/commit' && req.method === 'POST') {
      assert.ok(signedIn); assert.equal(body, 'Human changed draft'); report.commits++;
      return res.end('Saved once');
    }
    const html = req.url === '/sign-in' ? '<form method="post" action="/login"><label>Password<input type="password" name="password" required></label><button>Sign in</button></form>'
      : req.url === '/editor' ? '<div role="textbox" aria-label="Draft field" contenteditable="true" style="width:300px;height:40px;border:1px solid">Initial draft</div><button id="commit">Commit once</button><div id="out"></div><script>commit.onclick=async()=>out.textContent=await (await fetch("/commit",{method:"POST",body:document.querySelector("[contenteditable]").innerText})).text()</script>' : '<p>Separate tab</p>';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Surface test</title>' + html);
  } catch (error) { errorFromServer = error; if (!res.headersSent) res.writeHead(500); res.end(); }
}
async function launchApp() {
  for (const dir of [profile, workspace, home]) await fs.mkdir(dir);
  await fs.writeFile(path.join(profile, 'settings.json'), j({ workspaceRoot: workspace, preferences: { computerControlEnabled: desktop,
    browserAiEnabled: !desktop, trayEnabled: false, closeConfirmation: 'never', browserExternalEndpoint: desktop ? '' : base } }), { flag: 'wx' });
  await fs.writeFile(path.join(home, 'codex-settings.json'), j({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true,
    networkDomains: ['*'], allowLocalBinding: true, workspaceDependencies: false }), { flag: 'wx' });
  appPort = await freePort();
  app = binary(exe, ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + appPort, '--scodex-profile=' + profile,
    '--user-data-dir=' + profile, '--scodex-home=' + home, '--disable-gpu', '--no-proxy-server'], { cwd: path.dirname(exe),
    env: { ...safeEnv, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(output, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(output, 'agents') } });
  app.stderr.on('data', chunk => { report.appErrors = ((report.appErrors || '') + chunk.toString()).slice(-2700); });
  ui = (await page(appPort, row => row.url.endsWith('/dist/index.html'), 'Workbench renderer')).cdp;
  await wait(() => ev(() => Boolean(document.querySelector('[aria-label="输入工作内容"]'))), 'Workbench composer', 30000);
  const info = await ev(async () => { const { version, userDataPath, workspaceRoot } = await window.scodex.getAppState(); return { version, userDataPath, workspaceRoot }; });
  assert.equal(path.resolve(info.userDataPath).toLowerCase(), profile.toLowerCase());
  assert.equal(path.resolve(info.workspaceRoot).toLowerCase(), workspace.toLowerCase());
  report.identity = info;
  await ev(input => window.scodex.saveModelConnection(input), { name: 'Surface fixture', baseUrl: base + '/v1', model: 'surface-fixture',
    models: ['surface-fixture'], apiKey: 'fixture-only-value', apiProtocol: 'chat', toolProtocol: 'native', advisorEnabled: false, failoverEnabled: false, retryLimit: 0 });
  await ev(() => window.scodex.saveAgentSettings({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, networkDomains: ['*'], allowLocalBinding: true }, 'shared'));
  await ev(() => { setTimeout(() => location.reload(), 10); return true; });
  await wait(() => ev(async () => Boolean(document.querySelector('[aria-label="输入工作内容"]') && (await window.scodex.getAppState()).hasCredential)), 'Fixture model ready', 30000);
}
async function setupBrowser() {
  const puppeteerPath = process.env.SCODEX_HANDOFF_PUPPETEER;
  assert.ok(path.isAbsolute(puppeteerPath || ''), 'Set SCODEX_HANDOFF_PUPPETEER to the absolute puppeteer-core test module path.');
  const register = path.join(bridge, 'register.ps1');
  const regPath = scope === 'Chrome' ? 'HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.scodex.browser_handoff'
    : 'HKCU:\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.scodex.browser_handoff';
  const exists = await execute(testShell, ['-NoProfile', '-Command', `if (Test-Path -LiteralPath '${regPath}') { [Console]::Write('present') }`], { windowsHide: true });
  if (!exists.stdout.includes('present')) {
    await execute(testShell, ['-NoProfile', '-File', register, '-Action', 'Register', '-Browser', scope], { windowsHide: true });
    registered = true;
  } else throw Error('Native messaging registration already exists. This test leaves it unchanged.');
  const puppeteer = require(puppeteerPath);
  browser = await puppeteer.launch({ executablePath: browserExe, pipe: true, headless: false, enableExtensions: [extension],
    userDataDir: path.join(output, 'browser-profile'), env: safeEnv,
    args: ['--disable-sync', '--disable-background-networking', '--no-default-browser-check', '--no-first-run'] });
  report.browserVersion = await browser.version();
  browserExtension = (await browser.extensions()).get(extensionId);
  assert.equal(browserExtension?.enabled, true);
  report.extensionLoad = 'Chrome DevTools extension test API with a disposable profile and debugging pipe';
}
async function browserClose() {
  if (!browser?.connected) return;
  const process = browser.process();
  await browser.close();
  await wait(() => process.exitCode !== null, 'Isolated browser exit', 9000);
  report.browserExit = process.exitCode;
}
async function openPopup(original) {
  await original.page.bringToFront();
  await original.page.triggerExtensionAction(browserExtension);
  const popup = await browser.waitForTarget(item => item.url() === 'chrome-extension://' + extensionId + '/popup.html', { timeout: 15000 });
  return popup.asPage();
}
async function browserCases() {
  step = 'extension popup and native connection';
  const original = await attachNewTab();
  assert.equal(original.page.url(), base + '/sign-in');
  await click('交接 Chrome／Edge 标签');
  const code = await wait(() => ev(() => document.querySelector('output[aria-label="浏览器接力配对码"]')?.textContent), 'Pairing code');
  let popup = await openPopup(original);
  await evalIn(popup, value => { document.getElementById('code').value = value; document.getElementById('pair').requestSubmit(); }, code);
  target = await wait(async () => (await state()).find(row => row.phase === 'ready' && row.surface === 'extension'), 'Extension has shared the current tab');
  await popup.close();
  await assert.rejects(ev(() => window.scodex.testExternalBrowser()), /接力/);
  await submit('browser');
  const first = await phase('human');
  const count = report.modelCalls;
  await click('归还外部标签');
  await wait(() => ev(() => document.body.innerText.includes('请在原标签完成登录')), 'Reject return on sensitive page');
  assert.equal((await phase('human')).requestId, first.requestId);
  assert.equal(report.modelCalls, count);
  await evalIn(original.page, value => { document.querySelector('input').value = value; document.querySelector('form').requestSubmit(); }, privateText);
  await wait(() => original.page.evaluate('location.pathname==="/editor" && Boolean(document.querySelector("[contenteditable]"))'), 'Same authenticated target');
  await click('归还外部标签');
  await click('允许本次网页操作');
  await wait(() => ev(() => document.querySelector('.agent-approval')?.innerText.includes('Commit once')), 'Pending save approval');
  await click('我来接管外部标签');
  assert.equal((await phase('human')).requestId, first.requestId);
  await approvalGone();
  assert.equal(report.commits, 0);
  await original.page.evaluate('document.querySelector("[contenteditable]").innerText="Human changed draft"');
  popup = await openPopup(original);
  await click('继续原任务', popup);
  await click('允许本次网页操作');
  if (!popup.isClosed()) await popup.close();
  await finished('Verified browser');
  assert.equal(report.commits, 1);
  assert.match(await original.page.evaluate('document.getElementById("out").textContent'), /Saved once/);
  assert.equal((await original.cdp.send('Target.getTargetInfo')).targetInfo.targetId, original.id);
  remember('real extension, same tab and request, expired approval, private login, saved once', { chromiumTarget: original.id, requestId: first.requestId });

  for (const scenario of ['cross', 'closure', 'disconnect']) {
    step = 'browser revocation: ' + scenario;
    const next = scenario === 'cross' ? original : await attachNewTab();
    popup = await openPopup(next);
    await click('共享当前标签', popup);
    target = await wait(async () => (await state()).find(row => row.phase === 'ready' && row.surface === 'extension'), 'Share for ' + scenario);
    await popup.close();
    await submit(scenario);
    await phase('human');
    if (scenario === 'cross') await next.page.goto(base.replace('127.0.0.1', 'localhost') + '/idle');
    else if (scenario === 'closure') await next.page.close();
    else await browserClose();
    await wait(async () => !(await state()).some(row => row.key === target.key), 'Revoked ' + scenario);
    await finished('Verified ' + scenario);
    assert.equal(report.commits, 1);
    remember('revocation on ' + scenario, { noAdditionalCommits: true });
  }
}
async function attachNewTab() {
  const page = await browser.newPage();
  await page.goto(base + '/editor');
  const cdp = await page.createCDPSession();
  return { page, cdp, id: (await cdp.send('Target.getTargetInfo')).targetInfo.targetId };
}
const nativeState = () => fs.readFile(path.join(output, 'window.json'), 'utf8').then(JSON.parse);
async function nativeCommand(action) {
  const id = randomUUID();
  await fs.writeFile(path.join(output, 'window-command.json'), j({ id, action }));
  if (action !== 'exit') return wait(async () => { const row = await nativeState(); return row.seen === id && row; }, 'Native fixture ' + action);
}
async function desktopCases() {
  step = 'Desktop target and first operation';
  win = binary(testShell, ['-NoProfile', '-STA', '-File', path.join(__dirname, 'desktop-handoff-fixture.ps1'), '-Directory', output]);
  win.stderr.on('data', chunk => { report.fixtureErrors = ((report.fixtureErrors || '') + chunk.toString()).slice(-1800); });
  const native = await wait(nativeState, 'Independent Windows fixture');
  assert.ok(native.visible, 'The fixture must expose a visible Win32 window');
  assert.equal(await ev(() => [...document.querySelectorAll('button')].filter(button => button.textContent.trim() === '交接 Windows 窗口').length), 1);
  const capture = await ev(async () => (await window.scodex.listSnapshotWindows()).find(row => row.name === 'Scodex handoff original fixture')?.id);
  assert.ok(capture);
  await click('交接 Windows 窗口');
  await click('Scodex handoff original fixture');
  target = await phase('ready', 'desktop:' + native.original);
  await assert.rejects(ev(id => window.scodex.captureAppWindow(id), capture), /接力/);
  await submit('desktop');
  const first = await phase('ai');
  await wait(hasApproval, 'Pending Windows commit approval', 30000);
  const banner = (await page(appPort, row => row.url.endsWith('/desktop-control.html'), 'Desktop floating controls')).cdp;
  await click('我来接管', banner);
  assert.equal((await phase('human')).requestId, first.requestId);
  await approvalGone();
  const count = report.modelCalls;
  await nativeCommand('private');
  await click('归还原窗口', banner);
  await wait(() => banner.evaluate('document.body.innerText.includes("受保护输入")'), 'Protected window cannot be returned');
  assert.equal((await phase('human')).requestId, first.requestId);
  await assert.rejects(ev(id => window.scodex.captureAppWindow(id), capture), /接力/);
  assert.equal(report.modelCalls, count);
  assert.equal((await nativeState()).commits, 0);
  await nativeCommand('manual');
  await click('归还原窗口', banner);
  await click('允许本次窗口操作');
  await finished('Verified desktop');
  assert.equal((await nativeState()).commits, 1);
  report.commits = 1;
  await wait(async () => !(await targets(appPort)).some(row => row.url.endsWith('/desktop-control.html')), 'Floating controls closed');
  remember('floating controls, protected window, revoked approval and snapshot, original commit once', { handle: native.original, requestId: first.requestId });

  step = 'Desktop closes and reopens while human holds it';
  await click('交接 Windows 窗口');
  await click('Scodex handoff original fixture');
  target = await phase('ready', 'desktop:' + native.original);
  await nativeCommand('private');
  await submit('replacement');
  await phase('human');
  const replaced = await nativeCommand('replace');
  assert.notEqual(replaced.original, native.original);
  await click('归还原窗口');
  await finished('Verified replacement');
  assert.equal((await nativeState()).commits, 1);
  assert.ok(!(await state()).some(row => row.key === target.key));
  remember('native privacy detection and replacement refusal', { previous: native.original, replacement: replaced.original });
}
async function main() {
  await fs.mkdir(output);
  server = http.createServer(handler);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port;
  if (!desktop) await setupBrowser();
  await launchApp();
  if (desktop) await desktopCases(); else await browserCases();
  if (errorFromServer) throw errorFromServer;
  report.status = 'passed';
}
main().catch(async error => {
  report.status = 'failed'; report.step = step; report.error = String(errorFromServer?.stack || error.stack || error);
  process.exitCode = 1;
  if (ui) report.failureUi = await ev(() => document.body?.innerText.slice(-1800)).catch(() => null);
}).finally(async () => {
  if (ui) await ui.evaluate('void window.scodex.quitApp()').catch(() => {});
  if (app?.exitCode === null) await wait(() => app.exitCode !== null, 'Isolated app shutdown', 15000).catch(() => {});
  report.appExit = app?.exitCode;
  if (app?.exitCode === null) app.kill();
  if (win?.exitCode === null) {
    await nativeCommand('exit').catch(() => {});
    await wait(() => win.exitCode !== null, 'WinForms fixture shutdown', 4000).catch(() => {});
    if (win.exitCode === null) win.kill();
  }
  if (browser?.connected) await browserClose().catch(() => browser.process()?.kill());
  if (registered) {
    try { await execute(testShell, ['-NoProfile', '-File', path.join(bridge, 'register.ps1'), '-Action', 'Unregister', '-Browser', scope], { windowsHide: true }); report.registrationRestored = true; }
    catch (error) { report.registrationRestored = false; report.cleanupError = error.message; process.exitCode = 1; }
  }
  if (report.status === 'passed' && report.appExit !== 0) { report.status = 'failed-shutdown'; process.exitCode = 1; }
  for (const socket of sockets) socket.close();
  server?.closeAllConnections(); server?.close();
  await fs.writeFile(path.join(output, 'surface-handoff-ui.json'), j(report, null, 2) + '\n', { flag: 'wx' });
  console.log(j(report));
});
