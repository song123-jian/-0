// Real Electron, live tabs and UI. The model and authenticated site are isolated local fixtures.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const root = path.resolve(__dirname, '..'), json = JSON.stringify;
const fixture = process.env.SCODEX_HANDOFF_FIXTURE || path.join(os.tmpdir(), 'scodex-browser-handoff-ui-' + require('node:crypto').randomUUID());
const profile = path.join(fixture, 'profile'), workspace = path.join(fixture, 'project'), home = path.join(fixture, 'home');
const packaged = process.env.SCODEX_HANDOFF_EXE;
const exe = packaged || path.join(root, 'node_modules/electron/dist/electron.exe');
const secret = 'synthetic-fixture-private-value';
const report = { fixture, status: 'running', checks: [], effects: 0, modelCalls: 0, timing: [] };
let app, browser, devPort, base, server, socket, fixtureError, lastReturn, formSubmissions = 0;
const pages = new Set();
const badCommands = ['browser_cdp','browser_history','browser_close','run_command','desktop_list_windows','external_browser_tabs'];
const modelState = new Map();
const ev = (fn, ...args) => browser.evaluate('(' + fn.toString() + ')(...' + json(args) + ')');
const state = () => ev(() => window.scodex.getBrowserState());

function send(res, message, reason = 'stop') {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
  res.end('data: ' + json({ choices: [{ delta: message, finish_reason: null }] }) + '\n\ndata: ' + json({ choices: [{ delta: {}, finish_reason: reason }] }) + '\n\ndata: [DONE]\n\n');
}
function model(req, res) {
  report.modelCalls++;
  const raw = json(req);
  assert.ok(!raw.includes(secret), 'Private fixture value reached the model');
  const user = req.messages.findLastIndex(message => message.role === 'user');
  const prompt = json(req.messages[user]);
  const scenario = prompt.includes('HANDOFF_WEB_MANUAL') ? 'manual' : prompt.includes('HANDOFF_WEB_AGENT') ? 'agent' : prompt.includes('HANDOFF_WEB_CLOSE') ? 'close' : '';
  assert.ok(scenario, 'No scenario in request');
  const names = req.tools.map(t => t.function.name);
  const previous = modelState.get(scenario) || 0;
  modelState.set(scenario, previous + 1);
  const results = req.messages.slice(user + 1).filter(message => message.role === 'tool').map(message => JSON.parse(message.content));
  const last = results.at(-1);
  if (last?.snapshot_id && lastReturn !== undefined) {
    report.timing.push({ event: 'return-to-observation', milliseconds: performance.now() - lastReturn });
    lastReturn = undefined;
  }
  const tabId = results.find(result => result.tabs)?.tabs[0]?.id || results.find(result => result.tab)?.tab?.id;
  const observe = () => call('browser_snapshot', { tab_id: tabId });
  function call(name, args) {
    assert.ok(names.includes(name), name + ' omitted from model tools');
    send(res, { tool_calls: [{ index: 0, id: 'handoff_' + scenario + '_' + previous, type: 'function', function: { name, arguments: json(args) } }] }, 'tool_calls');
  }
  if (scenario === 'manual') {
    assert.ok(badCommands.every(name => !names.includes(name)), 'Shared tab granted an unrelated tool');
    if (!results.length) return call('browser_tabs', {});
    if (results.length === 1 || !last.ok) return observe();
    if (last.snapshot_id && last.text.includes('Saved once')) return send(res, { content: '真实回读完成。' });
    if (last.snapshot_id) {
      const draft = last.elements.find(item => item.name === 'Document draft');
      assert.ok(draft, 'Rich text draft was missing');
      if (last.text.includes('Human draft')) return call('browser_fill', { tab_id: tabId, snapshot_id: last.snapshot_id, ref: draft.ref, text: 'Final collaborative draft' });
      assert.match(last.text, /Final collaborative draft/);
      const submit = last.elements.find(item => item.name === 'Save draft');
      return call('browser_click', { tab_id: tabId, snapshot_id: last.snapshot_id, ref: submit.ref });
    }
    return observe();
  }
  if (!results.length) return call('browser_open', { url: base + (scenario === 'close' ? '/sign-in' : '/editor') });
  if (results.length === 1) return call('browser_request_takeover', { tab_id: tabId, reason: 'sign-in' });
  if (scenario === 'close') return send(res, { content: '原网页关闭，任务已停止操作。' });
  if (results.length === 2) return observe();
  assert.equal(last.ok, true);
  assert.match(last.text, /Agent target draft/);
  return send(res, { content: '已读取同一窗口里的登录后草稿。' });
}

const editor = '<main><h1>Authenticated editor</h1><div contenteditable="true" role="textbox" aria-label="Document draft" style="border:1px solid;padding:20px">Initial draft</div><p><button id="save">Save draft</button></p><output></output></main><script>save.addEventListener("click",async()=>{const r=await fetch("/save", {method:"POST",body:document.querySelector("[contenteditable]").innerText});document.querySelector("output").textContent=await r.text()});</script>';
async function handle(req, res) {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const data = Buffer.concat(chunks).toString();
    if (req.url === '/v1/chat/completions') return model(JSON.parse(data), res);
    const loggedIn = String(req.headers.cookie || '').includes('handoff_fixture=logged_in');
    if (req.url === '/editor' && !loggedIn) return res.writeHead(302, { location: '/sign-in' }).end();
    if (req.url === '/login' && req.method === 'POST') {
      assert.equal(new URLSearchParams(data).get('password'), secret);
      formSubmissions++;
      return res.writeHead(303, { 'set-cookie': 'handoff_fixture=logged_in; HttpOnly; Path=/; SameSite=Lax', location: '/editor' }).end();
    }
    if (req.url === '/save' && req.method === 'POST') {
      assert.equal(loggedIn, true);
      assert.equal(data, 'Final collaborative draft');
      report.effects++;
      return res.end('Saved once');
    }
    const html = req.url === '/sign-in' ? '<h1>Fixture login</h1><form action="/login" method="POST"><label>Password<input type="password" name="password"></label><button>Log in</button></form>' : editor;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><meta charset="utf-8"><title>Handoff fixture</title>' + html);
  } catch (error) { fixtureError = error; if (!res.headersSent) res.writeHead(500); res.end(); }
}

async function connectPage(predicate, label) {
  const target = await wait(async () => (await fetch(`http://127.0.0.1:${devPort}/json/list`).then(response => response.json())).find(predicate), label, 25000);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await once(ws, 'open'); pages.add(ws);
  return { id: target.id, cdp: connect(ws), ws };
}
const button = label => ev(text => [...document.querySelectorAll('button')].find(e => !e.disabled && (e.textContent.trim() === text || e.getAttribute('aria-label') === text))?.outerHTML, label);
const approval = () => ev(() => document.querySelector('.agent-approval[aria-label="网页操作审批"]')?.textContent);
async function approve(operation) {
  await wait(async () => (await approval())?.includes(operation), 'Browser approval for ' + operation, 20000);
  await ev(() => document.querySelector('.agent-approval[aria-label="网页操作审批"] .primary-button').click());
}
async function click(label) {
  await wait(() => button(label), 'UI button ' + label, 20000);
  return ev(text => [...document.querySelectorAll('button')].find(e => !e.disabled && (e.textContent.trim() === text || e.getAttribute('aria-label') === text)).click(), label);
}
async function submit(text) {
  await ev(value => {
    const area = document.querySelector('textarea[aria-label="输入工作内容"]');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, value);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  }, text);
  await click('发送消息');
}
async function waitPhase(id, phase) {
  return wait(async () => (await state()).tabs.find(item => item.id === id && item.handoff?.phase === phase), 'Tab ' + phase, 25000);
}
async function untilText(text) {
  return wait(() => ev(word => document.body.innerText.includes(word) && !document.querySelector('[aria-label="停止生成"]'), text), 'Final ' + text, 30000);
}
async function login(label, original) {
  const page = original || await connectPage(row => row.url === base + '/sign-in', label);
  await wait(() => page.cdp.evaluate('location.href===' + json(base + '/sign-in') + '&&Boolean(document.querySelector("input[type=password]"))'), 'Original sign-in controls ready');
  await page.cdp.evaluate('document.querySelector("input").value=' + json(secret) + '; document.querySelector("form").requestSubmit()');
  await wait(() => page.cdp.evaluate('location.href===' + json(base + '/editor') + '&&Boolean(document.querySelector("[contenteditable]"))'), 'Original target returned to editor', 15000);
  return page;
}

async function main() {
  for (const dir of [profile, home, workspace]) await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: workspace,
    preferences: { browserPanelOpen: true, browserAiEnabled: true, trayEnabled: false } }));
  await fs.writeFile(path.join(home, 'codex-settings.json'), json({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, networkDomains: ['*'], allowLocalBinding: true, workspaceDependencies: false }));
  server = http.createServer(handle);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port;
  devPort = await freePort();
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:SCODEX_|CODEX_|ELECTRON_)|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|ACCESS_KEY|PRIVATE_KEY/i.test(name)));
  app = spawn(exe, [...(packaged ? [] : [root]), '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + devPort,
    '--user-data-dir=' + profile, '--scodex-profile=' + profile, '--scodex-home=' + home, '--disable-gpu', '--no-proxy-server'], {
    cwd: packaged ? path.dirname(exe) : root, windowsHide: true, stdio: ['ignore','ignore','pipe'],
    env: { ...env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') },
  });
  app.stderr.on('data', chunk => { report.stderrTail = ((report.stderrTail || '') + chunk.toString()).slice(-12000); });
  const renderer = await connectPage(row => row.type === 'page' && (packaged ? row.url.startsWith('file:') : row.url.startsWith('http://127.0.0.1:4178')), 'Workbench renderer');
  browser = renderer.cdp; socket = renderer.ws;
  const rendererErrors = [];
  socket.addEventListener('message', ({ data }) => {
    const result = JSON.parse(data);
    if (result.method === 'Runtime.exceptionThrown' && rendererErrors.length < 12) rendererErrors.push(result.params.exceptionDetails.exception?.description || result.params.exceptionDetails.text);
    if (result.method === 'Log.entryAdded' && result.params.entry.level === 'error' && rendererErrors.length < 12) rendererErrors.push(result.params.entry.text);
  });
  await Promise.all([browser.command('Runtime.enable'), browser.command('Log.enable')]);
  report.rendererErrors = rendererErrors;
  await wait(() => ev(() => Boolean(document.querySelector('[aria-label="输入工作内容"]'))), 'Composer', 30000).catch(async error => {
    report.startup = await ev(() => ({ document: location.pathname, body: document.body?.innerText.slice(0, 800), bridge: Boolean(window.scodex) })).catch(() => null);
    throw error;
  });
  const info = await ev(async () => { const { version, userDataPath, workspaceRoot } = await window.scodex.getAppState(); return { version, userDataPath, workspaceRoot }; });
  assert.equal(path.resolve(info.userDataPath).toLowerCase(), path.resolve(profile).toLowerCase());
  assert.equal(path.resolve(info.workspaceRoot).toLowerCase(), path.resolve(workspace).toLowerCase());
  report.entry = { exe, ...info };
  if (process.env.SCODEX_HANDOFF_STARTUP_ONLY === '1') { report.status = 'startup-passed'; return; }
  await ev(input => window.scodex.saveModelConnection(input), { name: '网页登录隔离验收', baseUrl: base+'/v1', model: 'handoff-fixture', models: ['handoff-fixture'], apiKey: 'fixture-only', apiProtocol: 'chat', toolProtocol: 'native', advisorEnabled: false, failoverEnabled: false });
  await ev(() => window.scodex.saveAgentSettings({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess:true, networkDomains:['*'], allowLocalBinding:true }, 'shared'));
  await ev(() => window.scodex.savePreferences({ browserPanelOpen:true, browserAiEnabled:true }));
  await ev(() => window.scodex.saveIntegrationConfig({ browser: { approvalMode: 'never_ask' } }));
  await ev(() => { setTimeout(() => location.reload(), 10); return true; });
  await wait(() => ev(async () => Boolean(document.querySelector('[aria-label="输入工作内容"]') && (await window.scodex.getAppState()).hasCredential)), 'Composer with local fixture provider', 20000);
  const manual = await ev(url => window.scodex.browserAction({ type: 'new', url }), base+'/editor');
  const original = await login('Manual page sign-in');
  await original.cdp.evaluate('document.querySelector("[contenteditable]").innerText="Human draft"');
  await click('交给 AI');
  await waitPhase(manual.activeId, 'ready');
  await submit('HANDOFF_WEB_MANUAL 浏览器里填写选中的草稿，保存一次并回读。');
  await waitPhase(manual.activeId, 'ai');
  await approve('填入网页内容');
  const samples = process.env.SCODEX_HANDOFF_TIMING === '1' ? 20 : 1;
  for (let n = 0; n < samples; n++) {
    await wait(async () => (await approval())?.includes('Save draft'), 'Pending save approval', 15000);
    const start = performance.now();
    await click('我来接管');
    await waitPhase(manual.activeId, 'human');
    report.timing.push({ event: 'take', milliseconds: performance.now() - start });
    assert.equal(report.effects, 0);
    assert.equal(await approval(), undefined);
    const count = report.modelCalls;
    if (n === 0) await new Promise(resolve => setTimeout(resolve, 350));
    assert.equal(report.modelCalls, count);
    assert.equal(await original.cdp.evaluate('document.querySelector("[contenteditable]").innerText'), 'Final collaborative draft');
    lastReturn = performance.now();
    await click('继续原任务');
  }
  await approve('Save draft');
  await untilText('真实回读完成。');
  assert.equal(report.effects, 1);
  assert.equal((await state()).tabs.some(item => item.id === manual.activeId && !item.ai), true);
  report.checks.push({ name: 'manual-to-AI, revoke approval, return and save once', browserTab: manual.activeId, chromiumTarget: original.id, privateModelCalls: 0 });

  await submit('HANDOFF_WEB_AGENT 浏览器打开原编辑器，遇到登录请让我接管，完成后读取编辑器。');
  const aiTab = await wait(async () => (await state()).tabs.find(item => item.ai && item.handoff?.phase === 'human'), 'AI requests user login', 25000);
  const aiPage = await connectPage(row => row.url === base + '/sign-in', 'Original AI-owned target');
  if (samples > 1) {
    const cross = base.replace('127.0.0.1', 'localhost') + '/sign-in';
    await ev(async ({ id, url }) => window.scodex.browserAction({ type: 'navigate', id, url }), { id: aiTab.id, url: cross });
    await wait(() => aiPage.cdp.evaluate('location.href===' + json(cross) + '&&document.readyState==="complete"'), 'Original Chromium target commits the foreign origin');
    await wait(async () => (await state()).tabs.some(item => item.id === aiTab.id && item.url === cross && !item.loading), 'Cross-origin manual page');
    await click('继续原任务');
    await wait(() => ev(() => document.body.innerText.includes('请返回原站点')), 'Foreign site cannot be resumed');
    assert.equal((await state()).tabs.find(item => item.id === aiTab.id).handoff.phase, 'human');
    await ev(async ({ id, url }) => window.scodex.browserAction({ type: 'navigate', id, url }), { id: aiTab.id, url: base + '/sign-in' });
  }
  const active = await login('AI page sign-in', aiPage);
  await active.cdp.evaluate('document.querySelector("[contenteditable]").innerText="Agent target draft"');
  report.returnTarget = await wait(async () => (await state()).tabs.find(item => item.id === aiTab.id && item.url === base + '/editor' && !item.loading), 'Original workbench tab commits authenticated editor');
  await click('继续原任务');
  await untilText('已读取同一窗口里的登录后草稿。');
  assert.equal((await state()).tabs.some(item => item.id === aiTab.id && item.url.endsWith('/editor')), true);
  assert.equal(formSubmissions, 2);
  if (fixtureError) throw fixtureError;
  report.checks.push({ name: 'AI-to-user login and resume same task and tab', browserTab: aiTab.id, chromiumTarget: active.id, syntheticLogins: formSubmissions });
  if (samples > 1) {
    await submit('HANDOFF_WEB_CLOSE 浏览器打开登录页面，请交给我手动处理。');
    const closing = await wait(async () => (await state()).tabs.find(item => item.ai && item.handoff?.phase === 'human'), 'Closing private target');
    await ev(id => window.scodex.browserAction({ type: 'close', id }), closing.id);
    await untilText('原网页关闭，任务已停止操作。');
    assert.equal((await state()).tabs.some(item => item.id === closing.id), false);
    assert.equal(report.effects, 1);
    for (const [event, limit] of [['take', 300], ['return-to-observation', 1500]]) {
      const values = report.timing.filter(item => item.event === event).map(item => item.milliseconds).sort((a,b) => a-b);
      assert.equal(values.length, samples);
      const p95 = values[Math.ceil(values.length * 0.95) - 1];
      (report.p95 ||= {})[event] = p95;
      assert.ok(p95 <= limit, event + ' P95 ' + p95.toFixed(1) + ' ms exceeds ' + limit + ' ms');
    }
    report.checks.push({ name: 'Repeated takeover, cross-origin denial and private tab closure', samples });
  }
  report.status = 'passed';
}

main().catch(async error => {
  report.status = 'failed'; report.error = String(fixtureError?.stack || error.stack || error); process.exitCode = 1;
  if (browser) report.uiAtFailure = await ev(() => ({ text: document.body?.innerText.slice(-2600), composer: Boolean(document.querySelector('[aria-label="输入工作内容"]')) })).catch(() => null);
}).finally(async () => {
  if (browser) await browser.evaluate('void window.scodex.quitApp()').catch(() => {});
  if (app && app.exitCode === null) await wait(() => app.exitCode !== null, 'Isolated app exit', 15000).catch(() => {});
  report.normalExit = app?.exitCode === 0;
  for (const page of pages) page.close();
  socket?.close();
  server?.closeAllConnections(); server?.close();
  if (app && app.exitCode === null && app.signalCode === null) app.kill();
  await fs.writeFile(path.join(fixture, 'browser-handoff-ui.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
});
