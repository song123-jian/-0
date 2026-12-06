// Actual packaged application and IPC. Only provider HTTP/credentials use a
// loopback fixture so transient failures and protocol capabilities are repeatable.
const fs = require('node:fs/promises'), path = require('node:path'), crypto = require('node:crypto');
const http = require('node:http'), assert = require('node:assert/strict'), { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const root = path.resolve(__dirname, '..'), version = require('../package.json').version, json = JSON.stringify;
const output = path.resolve(process.env.SCODEX_CAPABILITY_OUTPUT || path.join(root, 'release/connection-adaptation-1.3.71/candidate-ui'));
const executable = path.resolve(process.env.SCODEX_CAPABILITY_EXE || path.join(root, 'release/connection-adaptation-1.3.71/candidate/win-unpacked/Scodex工作台.exe'));
const remaining = process.env.SCODEX_CAPABILITY_SCOPE === 'remaining';
const fixture = path.join(process.env.SystemRoot || 'C:\\Windows', 'Temp', 'scodex-capability-ui-' + crypto.randomUUID());
const profile = path.join(fixture, 'profile'), home = path.join(fixture, 'home'), workspace = path.join(fixture, 'project');
const modes = ['main', 'subagent', 'advisor'];
const keys = Object.fromEntries(modes.map(mode => [mode, 'loopback-' + crypto.randomUUID()]));
const report = { status: '未测试', executable, version, checks: [], requests: [], fixture,
  limitation: 'Actual EXE, renderer, IPC and disk; model HTTP/credentials are loopback fixtures. Public four-key hello verification is recorded separately.' };
let app, page, socket, server, stage, base, connectionBytes, gatewaySent = false;
const persist = () => fs.writeFile(path.join(output, 'model-capability-ui.json'), json(report, null, 2) + '\n');
async function check(name, fn) { stage = name; const evidence = await fn(); report.checks.push({ name, status: '成功', evidence }); await persist(); console.log('PASS ' + name); }
async function click(selector) { await wait(() => page.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e||e.disabled)return false;e.click();return true})()`), 'Clickable ' + selector); }
async function value(selector, text) { await page.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e)throw Error('Missing input');const type=e instanceof HTMLSelectElement?HTMLSelectElement:HTMLInputElement;Object.getOwnPropertyDescriptor(type.prototype,'value').set.call(e,${json(text)});e.dispatchEvent(new Event(type===HTMLSelectElement?'change':'input',{bubbles:true}));return true})()`); }
async function tab(mode) { await click(`.model-config-tabs [role="tab"]:nth-child(${modes.indexOf(mode) + 1})`); }
async function settings() {
  await click('[aria-label="设置"]');
  await page.evaluate('(()=>{const e=[...document.querySelectorAll(".settings-category")].find(e=>e.textContent.includes("模型与连接"));if(!e)throw Error("Missing model settings");e.click();return true})()');
  await wait(() => page.evaluate('Boolean(document.querySelector(".model-connection-form"))'), 'Model settings');
}
async function effortValues(label) {
  await click(`[role="combobox"][aria-label="${label}"]`);
  const options = await page.evaluate(`[...document.querySelectorAll('[role="listbox"][aria-label="${label}选项"] [role="option"]')].map(e=>e.textContent.trim())`);
  await click(`[role="combobox"][aria-label="${label}"]`); return options;
}
async function model(req, res) {
  const mode = req.url.split('/')[1]; assert.ok(modes.includes(mode)); assert.equal(req.headers.authorization, 'Bearer ' + keys[mode]);
  let raw = ''; for await (const chunk of req) raw += chunk; const body = JSON.parse(raw);
  assert.ok(body.messages.every(message => typeof message.content === 'string' && message.content.length < 10000));
  const structured = body.messages.some(m => m.content.includes('每次回复只能是一个完整 JSON 对象'));
  const record = { mode, model: body.model, reasoningEffort: body.reasoning_effort ?? null, protocol: structured ? 'json' : 'native' }; report.requests.push(record);
  const reject = (message, status = 400) => { record.httpStatus = status; res.writeHead(status, { 'content-type': 'application/json' }); res.end(json({ error: { message } })); };
  if (mode === 'main' && !gatewaySent) { gatewaySent = true; return reject('Controlled temporary gateway outage', 503); }
  if (mode === 'advisor' && body.tools?.length) return reject('Unsupported parameter: tools');
  if (mode === 'subagent' && body.reasoning_effort) return reject('Unsupported parameter: reasoning_effort');
  if (mode !== 'subagent' && body.reasoning_effort === 'ultra') return reject("reasoning_effort 'ultra' is not supported. Supported values: low, medium, high");
  record.httpStatus = 200; res.writeHead(200, { 'content-type': 'application/json' });
  res.end(json({ choices: [{ message: { content: structured ? json({ type: 'final', content: '你好' }) : '你好' }, finish_reason: 'stop' }] }));
}
async function launch() {
  const port = await freePort();
  app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--disable-gpu'], { cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore', env: { ...process.env, SCODEX_HOME: home,
    SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents'), APPDATA: path.join(fixture, 'appdata'), LOCALAPPDATA: path.join(fixture, 'localappdata') } });
  const target = await wait(async () => { if (app.exitCode !== null) throw Error('App exited ' + app.exitCode); return (await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json())).find(t => t.type === 'page' && t.url.startsWith('file:')); }, 'Actual EXE startup', 45000);
  socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket); await page.command('Page.enable');
  await wait(() => page.evaluate('Boolean(document.querySelector(".composer-model-mode"))'), 'Renderer ready');
  const state = await page.evaluate('window.scodex.getAppState().then(s=>({version:s.version,userDataPath:s.userDataPath}))'); assert.equal(state.version, version); assert.equal(path.resolve(state.userDataPath), profile);
  return state;
}
async function stop() { if (app?.exitCode === null && page) { await page.evaluate('window.scodex.quitApp()'); await wait(() => Promise.resolve(app.exitCode !== null), 'Normal application exit', 30000); } socket?.close(); page = null; socket = null; }
async function main() {
  try {
    for (const dir of [output, profile, home, workspace]) await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: workspace, projects: [{ id: 'capability-project', name: '模型连接能力验收', path: workspace }], activeProjectId: 'capability-project', preferences: { contextAccess: 'full', browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'never' } }));
    await fs.writeFile(path.join(home, 'codex-settings.json'), json({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, networkDomains: ['*'], workspaceDependencies: false }));
    server = http.createServer((req, res) => model(req, res).catch(error => { report.serverError = error.message; if (!res.headersSent) res.writeHead(500); res.end(); })); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = 'http://127.0.0.1:' + server.address().port;
    if (remaining) { await launch(); report.prerequisite = 'Connection setup is real IPC; capability records are seeded fixtures matching the prior six accepted UI cases. Only composer and restart acceptance are continued.'; }
    else await check('actual-exe-version-and-isolated-profile', launch);
    await page.evaluate('window.scodex.saveModelConnection(' + json({ baseUrl: base + '/main/v1', apiKey: keys.main, model: 'reasoning-main', models: ['reasoning-main', 'gpt-4o'], reasoningEffort: 'ultra', toolProtocol: 'native',
      subagentBaseUrl: base + '/subagent/v1', subagentApiKey: keys.subagent, subagentModel: 'plain-model', subagentModels: ['plain-model'], subagentReasoningEffort: 'ultra', subagentToolProtocol: 'native',
      advisorBaseUrl: base + '/advisor/v1', advisorApiKey: keys.advisor, advisorModel: 'compatible-advisor', advisorModels: ['compatible-advisor'], advisorReasoningEffort: 'ultra', advisorToolProtocol: 'native', advisorEnabled: false, retryLimit: 0 }) + ')');
    connectionBytes = await fs.readFile(path.join(profile, 'model-connection.json'));
    if (remaining) {
      const records = Object.fromEntries(modes.map(mode => [json([base + '/' + mode + '/v1', { main: 'reasoning-main', subagent: 'plain-model', advisor: 'compatible-advisor' }[mode]]), { supported: mode !== 'subagent', efforts: mode === 'subagent' ? [] : ['low', 'medium', 'high'], complete: true, source: 'response' }]));
      await fs.writeFile(path.join(profile, 'model-capabilities.json'), json(records)); await stop(); await launch();
    }
    const origin = await page.evaluate('performance.timeOrigin'); await page.command('Page.reload'); await wait(() => page.evaluate(`performance.timeOrigin!==${origin}&&Boolean(document.querySelector(".composer-model-mode"))`), 'Configured renderer');
    await settings();
    if (!remaining) {
    await check('three-visible-connection-tests-and-unknown-strength-hidden', async () => {
      for (const [mode, label] of [['main', '模型1'], ['subagent', '模型2'], ['advisor', '模型3']]) { await tab(mode); assert.equal(await page.evaluate(`Boolean(document.querySelector('[aria-label="测试${label}连接"]'))`), true); assert.equal(await page.evaluate(`Boolean(document.querySelector('[aria-label="${label}推理强度"]'))`), false); }
      return { tests: 3, unknownStrengthHidden: true };
    });
    for (const [mode, label] of [['main', '模型1'], ['subagent', '模型2'], ['advisor', '模型3']]) await check(mode + '-connection-button-uses-own-profile-and-shared-adaptation', async () => {
      await tab(mode); const from = report.requests.length; await click(`[aria-label="测试${label}连接"]`);
      const panel = '.model-config-panel:not([hidden])';
      await wait(() => page.evaluate(`document.querySelector(${json(panel)})?.textContent.includes('连接成功')`), mode + ' connection success', 45000);
      const text = await page.evaluate(`document.querySelector(${json(panel)}).textContent`); const requests = report.requests.slice(from);
      assert.ok(requests.every(request => request.mode === mode)); assert.equal(requests.at(-1).httpStatus, 200); assert.equal(report.serverError, undefined);
      if (mode === 'main') { assert.ok(text.includes('已自动切换')); assert.ok(text.includes('直连')); assert.deepEqual(requests.map(r => r.httpStatus), [503, 400, 200]); }
      if (mode === 'subagent') { assert.deepEqual(requests.map(r => r.reasoningEffort), ['ultra', null]); assert.equal(await page.evaluate('Boolean(document.querySelector(\'[aria-label="模型2推理强度"]\'))'), false); }
      else { assert.deepEqual(await effortValues(label + '推理强度'), ['默认强度', 'low', 'medium', 'high']); assert.equal(requests.at(-1).reasoningEffort, 'high'); }
      if (mode === 'advisor') { assert.ok(text.includes('兼容 JSON')); assert.deepEqual(requests.map(r => r.protocol), ['native', 'json', 'json']); }
      assert.deepEqual(await fs.readFile(path.join(profile, 'model-connection.json')), connectionBytes);
      return { mode, requests, configUnchanged: true };
    });
    await check('model-and-endpoint-switch-only-display-applicable-strengths', async () => {
      await tab('main'); await value('#model-default', 'gpt-4o'); assert.equal(await page.evaluate('Boolean(document.querySelector(\'[aria-label="模型1推理强度"]\'))'), false);
      await value('#model-default', 'reasoning-main'); await wait(() => page.evaluate('Boolean(document.querySelector(\'[aria-label="模型1推理强度"]\'))'), 'Known strengths restored');
      await value('#model-base-url', base + '/other/v1'); assert.equal(await page.evaluate('Boolean(document.querySelector(\'[aria-label="模型1推理强度"]\'))'), false);
      await value('#model-base-url', base + '/main/v1'); await wait(() => page.evaluate('Boolean(document.querySelector(\'[aria-label="模型1推理强度"]\'))'), 'Endpoint strengths restored');
      for (const width of [600, 1280]) { await page.command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false }); const layout = await page.evaluate('new Promise(r=>requestAnimationFrame(()=>r({width:innerWidth,scroll:document.documentElement.scrollWidth})))'); assert.ok(layout.scroll <= layout.width + 1); }
      return { nonReasoningHidden: true, endpointIsolation: true, widths: [600, 1280] };
    });
    }
    await check('composer-shows-capabilities-for-each-mode', async () => {
      await click('[data-project-id="capability-project"]');
      await click('[aria-label="新聊天"]'); await wait(() => page.evaluate('Boolean(document.querySelector(".composer-model-mode"))'), 'Chat composer');
      const actual = [];
      for (const mode of modes) { await value('.composer-model-mode', mode); await wait(() => page.evaluate('document.querySelector(".composer-model-mode").value===' + json(mode)), 'Mode changed');
        const options = await page.evaluate('[...document.querySelectorAll(\'[aria-label="回答深度"] option\')].map(e=>e.value)');
        assert.deepEqual(options, mode === 'subagent' ? [] : ['', 'low', 'medium', 'high']); actual.push({ mode, options }); }
      return actual;
    });
    await check('capabilities-survive-actual-restart-without-editing-connection', async () => {
      const saved = JSON.parse(await fs.readFile(path.join(profile, 'model-capabilities.json'), 'utf8')); assert.equal(Object.keys(saved).length, 3);
      assert.ok(!/loopback-|connection_probe|你好/.test(json(saved)));
      await stop(); await launch(); await settings(); await tab('main'); assert.deepEqual(await effortValues('模型1推理强度'), ['默认强度', 'low', 'medium', 'high']);
      await tab('subagent'); assert.equal(await page.evaluate('Boolean(document.querySelector(\'[aria-label="模型2推理强度"]\'))'), false);
      await tab('advisor'); assert.deepEqual(await effortValues('模型3推理强度'), ['默认强度', 'low', 'medium', 'high']);
      assert.deepEqual(await fs.readFile(path.join(profile, 'model-connection.json')), connectionBytes);
      return { records: 3, restart: true, configUnchanged: true };
    });
    report.status = '成功';
  } catch (error) { report.status = '未测试'; report.gap = '尚未通过验收；当前阶段：' + stage; process.exitCode = 1; console.error(error.stack); }
  finally {
    try { await stop(); report.processExited = app?.exitCode !== null; } catch (error) { report.exitGap = error.message; process.exitCode = 1; }
    server?.closeAllConnections(); if (server) await new Promise(resolve => server.close(resolve));
    if (report.processExited) { assert.equal(path.dirname(fixture).toLowerCase(), path.join(process.env.SystemRoot || 'C:\\Windows', 'Temp').toLowerCase()); await fs.rm(fixture, { recursive: true }); report.cleanup = '成功'; }
    report.completedAt = new Date().toISOString(); await persist(); console.log(json({ status: report.status, checks: report.checks.length, cleanup: report.cleanup }));
  }
}
main();
