// Actual Electron and settings IPC; only the model service is a fixture.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');
const { capabilityKey, EFFORT_ORDER } = require('../electron/model-capabilities.cjs');
const { modeField } = require('../electron/model-modes.cjs');
const { createExecutionService, runExecutionUi } = require('./model-execution-ui.cjs');
const { hasAppServer } = require('./app-server-ui-process.cjs');

const root = path.resolve(__dirname, '..');
const packagedExe = process.env.SCODEX_REASONING_EXE && path.resolve(process.env.SCODEX_REASONING_EXE);
const testAsar = process.env.SCODEX_REASONING_ASAR && path.resolve(process.env.SCODEX_REASONING_ASAR);
const executable = packagedExe || require('electron');
const json = JSON.stringify;
const outputPath = process.argv.slice(2).find(arg => !arg.startsWith('--'));
const output = outputPath && path.resolve(outputPath);
const delegation = process.argv.includes('--delegation');
const http2Fallback = process.argv.includes('--http2-fallback');
const execution = http2Fallback || delegation || process.argv.includes('--execution');
const connectionOnly = process.argv.includes('--connection-only');
const appServerPreview = process.argv.includes('--app-server');
const version = process.env.SCODEX_REASONING_VERSION || require('../package.json').version;
const routes = [
  { id: 'main', digit: '1', keyField: 'apiKey', efforts: ['low', 'high', 'ultra'], attempts: [...EFFORT_ORDER].reverse() },
  { id: 'subagent', digit: '2', keyField: 'subagentApiKey', efforts: ['low', 'medium', 'high'], attempts: ['ultra', 'high', 'medium', 'low'] },
  { id: 'advisor', digit: '3', keyField: 'advisorApiKey', efforts: [], attempts: ['ultra', null] },
  { id: 'mode4', digit: '4', keyField: 'mode4ApiKey', efforts: ['medium', 'xhigh'], attempts: ['ultra', 'xhigh', 'high', 'medium'] },
  { id: 'mode5', digit: '5', keyField: 'mode5ApiKey', efforts: ['high'], attempts: [...EFFORT_ORDER].reverse() },
  { id: 'mode6', digit: '6', keyField: 'mode6ApiKey', efforts: ['none'], attempts: [...EFFORT_ORDER].reverse() },
];
const requests = [], fixtureErrors = [], checks = [];
const appServerLanes = new Set();
let temporary, profile, home, launcher, rendererOrigin, preview, server, app, exited, page, socket, throttled = false, unauthorized = false, succeeded = false;

async function check(name, operation) {
  checks.push({ name, evidence: await operation() });
  console.log('PASS ' + name);
}

async function click(selector, text = null) {
  const point = await wait(() => page.evaluate(`(() => {
    const target = [...document.querySelectorAll(${json(selector)})].find(el => !el.matches(':disabled') && el.getClientRects().length && (${json(text)} === null || el.textContent.trim() === ${json(text)}));
    if (!target) return false;
    target.scrollIntoView({ block: 'center', behavior: 'instant' });
    const rect = target.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  })()`), text || selector);
  for (const type of ['mousePressed', 'mouseReleased']) await page.command('Input.dispatchMouseEvent', { ...point, type, button: 'left', clickCount: 1 });
}

async function key(key, windowsVirtualKeyCode) {
  const event = { key, code: key, windowsVirtualKeyCode };
  await page.command('Input.dispatchKeyEvent', { type: 'keyDown', ...event, ...(key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
}

const rail = '.reference-shell > .activity-rail';
const railButton = label => `${rail} button[aria-label=${json(label)}]`;
const panel = '.model-config-panel:not([hidden])';
const action = `${panel} .model-actions button`;
const probe = '测试连接并识别档位';
const waitStatus = text => wait(() => page.evaluate(`document.querySelector(${json(panel + ' .model-actions + [role=status]')})?.textContent.includes(${json(text)})`), text);
const tab = ({ digit }) => click('.model-config-tabs [role=tab]', '模型' + digit);
const ready = () => wait(() => page.evaluate(`Boolean(window.scodex && document.querySelector(${json(rail)}))`), 'Workbench rail', 45000);
async function settings() {
  await click(railButton('设置'));
  await click('.settings-category', '模型与连接');
}

async function verifyOptions({ digit, efforts }) {
  const picker = `${panel} [role=combobox][aria-label="模型${digit}推理强度"]`;
  if (!efforts.length) return assert.equal(await page.evaluate(`Boolean(document.querySelector(${json(picker)}))`), false);
  await click(picker);
  const actual = await page.evaluate(`Array.from(document.querySelectorAll(${json(panel + ' [role=option]')}), option => option.textContent.trim())`);
  assert.deepEqual(actual, ['默认强度', ...efforts]);
  await key('Escape', 27);
  return actual;
}

async function handleRequest(request, response) {
  const send = (status, message) => response.writeHead(status, { 'content-type': 'application/json' }).end(json({ error: { message } }));
  const route = routes.find(item => request.url === `/${item.id}/v1/chat/completions`);
  assert.ok(route);
  assert.equal(request.method, 'POST');
  assert.equal(request.headers.authorization, 'Bearer fixture-' + route.id);
  let raw = '';
  for await (const chunk of request) raw += chunk;
  const body = JSON.parse(raw), effort = body.reasoning_effort ?? null;
  assert.equal(body.model, route.id + '-fixture');
  assert.equal(body.stream, true);
  const kind = Object.hasOwn(body, 'tools') || body.messages.some(item => item.role === 'system' && item.content.includes('这是独立的连接测试')) ? 'connection' : 'probe';
  requests.push([route.id, kind, effort]);
  if (kind === 'connection') {
    assert.ok(!Object.hasOwn(body, 'reasoning_effort'));
    if (unauthorized) return send(401, 'Unauthorized');
    const native = Object.hasOwn(body, 'tools');
    if (native) assert.ok(body.tools.some(tool => tool.function.name === 'connection_probe'));
    if (route.id === 'mode4' && native) return response.writeHead(200, { 'content-type': 'application/json' }).end(json({ choices: [{ message: { content: '你好' } }] }));
    if (route.id === 'mode5' && native) return send(400, 'tools is not supported');
    const done = body.messages.some(item => item.role === 'tool' || item.role === 'user' && String(item.content).startsWith('本机工具实际结果'));
    const message = native ? done ? { content: '你好' } : { tool_calls: [{ id: 'probe-call', type: 'function', function: { name: 'connection_probe', arguments: '{}' } }] }
      : { content: json(done ? { type: 'final', content: '你好' } : { type: 'tool', name: 'connection_probe', arguments: {} }) };
    return response.writeHead(200, { 'content-type': 'application/json' }).end(json({ choices: [{ message }] }));
  } else {
    assert.deepEqual(body.messages, [{ role: 'user', content: '你好' }]);
    if (appServerPreview && !appServerLanes.has(route.id)) {
      assert.equal(await hasAppServer(app.pid), true, 'Connection sample did not use the bundled App Server');
      appServerLanes.add(route.id);
    }
    if (unauthorized) return send(401, 'Unauthorized');
    assert.equal(body.max_tokens, 256);
  }
  if (route.id === 'subagent' && throttled && effort) return send(429, 'Fixture rate limit.');
  if (effort && !route.efforts.includes(effort)) {
    if (route.id === 'advisor') return send(400, "Unsupported parameter: 'reasoning_effort'");
    const message = `Invalid value '${effort}' for parameter 'reasoning_effort'.`;
    return route.id === 'subagent' ? send(422, message + ' Supported values: low, medium, high')
      : route.id === 'mode4' ? send(422, message + ' Supported values: medium, high, xhigh') : send(400, message);
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' }).end('data: ' + json({ choices: [{ delta: { content: '你好' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
}

async function start() {
  const port = await freePort();
  app = spawn(executable, [...(packagedExe ? [] : [launcher]), '--user-data-dir=' + profile, '--scodex-home=' + home, '--remote-debugging-port=' + port, '--disable-gpu', '--no-proxy-server'], {
    cwd: root, windowsHide: true, stdio: 'ignore', env: { ...process.env, SCODEX_TASK_ENGINE: appServerPreview ? 'app-server-preview' : '', CODEX_HOME: home, SCODEX_HOME: home,
      SCODEX_REFERENCE_HOME: path.join(temporary, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(temporary, 'agents'),
      APPDATA: path.join(temporary, 'appdata'), LOCALAPPDATA: path.join(temporary, 'localappdata') },
  });
  exited = once(app, 'exit');
  const target = await wait(async () => (await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json()))
    .find(t => t.type === 'page' && (testAsar ? t.url === rendererOrigin
      : packagedExe ? t.url.startsWith('file:') && !t.url.includes('workspaceWindow=') : t.url.startsWith(rendererOrigin + '/'))), 'Electron renderer', 60000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, 'open');
  page = connect(socket);
  await ready();
  const state = await page.evaluate('window.scodex.getAppState().then(({version,userDataPath}) => ({version,userDataPath}))');
  assert.equal(state.version, version);
  assert.equal(path.normalize(state.userDataPath), profile);
  await page.command('Page.bringToFront');
  await page.command('Emulation.setDeviceMetricsOverride', { width: 1064, height: 680, deviceScaleFactor: 1, mobile: false });
  await wait(() => page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(innerWidth === 1064 && innerHeight === 680))))'), 'Narrow viewport rendered');
}

async function stop() {
  if (!app) return;
  try {
    if (app.exitCode === null && app.signalCode === null && page) {
      await page.evaluate('window.scodex.quitApp()').catch(() => {});
      await wait(() => app.exitCode !== null || app.signalCode !== null, 'Workbench exit', 8000);
    }
  } finally {
    if (app.exitCode === null && app.signalCode === null) app.kill(); // Only this isolated test process.
    await exited;
    socket?.close();
    app = page = socket = null;
  }
}

async function verifyRail() {
  const result = await page.evaluate(`Array.from(document.querySelectorAll(${json(rail + ' .activity-button')}), button => {
    const svg = button.querySelector('svg'), box = button.getBoundingClientRect(), icon = svg.getBoundingClientRect();
    return { label: button.getAttribute('aria-label'), base: Number(svg.getAttribute('width')), icon: Math.round(icon.width * 100) / 100,
      box: [box.width, box.height], centered: Math.abs(box.x + box.width / 2 - icon.x - icon.width / 2) < 0.1 && Math.abs(box.y + box.height / 2 - icon.y - icon.height / 2) < 0.1,
      hit: document.elementFromPoint(box.x + 4, box.y + box.height / 2)?.closest('button') === button };
  })`);
  assert.deepEqual(result.map(row => row.label), ['主页', '最近', '定时任务', '电脑工作台', '更多', '设置']);
  for (const row of result) {
    assert.deepEqual(row.box, [36, 36]);
    assert.equal(row.icon, Math.round(row.base * 111) / 100);
    assert.ok(row.centered && row.hit, json(row));
  }
  const verifyView = async label => {
    await click(railButton(label));
    await wait(() => page.evaluate(`document.querySelector(${json(railButton(label))})?.getAttribute('aria-current') === 'page'`), label);
  };
  await verifyView('最近');
  await verifyView('定时任务');
  await verifyView('电脑工作台');
  await key('Tab', 9);
  assert.equal(await page.evaluate('document.activeElement.matches("[aria-label=更多]:focus-visible")'), true);
  await key('Enter', 13);
  await wait(() => page.evaluate('Boolean(document.querySelector("#activity-more-menu button"))'), 'More menu');
  assert.deepEqual(await page.evaluate('Array.from(document.querySelectorAll(".app-menu-navigation svg, #activity-more-menu svg"), svg => getComputedStyle(svg).transform).filter(value => value !== "none")'), []);
  await key('Escape', 27);
  await wait(() => page.evaluate('!document.querySelector("#activity-more-menu") && document.activeElement.getAttribute("aria-label") === "更多"'), 'More menu dismissed');
  await verifyView('主页');
  return result;
}

async function main() {
  assert.ok(!http2Fallback || (!packagedExe && !delegation), 'Run the HTTP/2 fault scenario through the isolated instrumented launcher.');
  assert.ok(!testAsar || (http2Fallback && path.basename(testAsar) === 'app.asar'), 'An ASAR is used only for the HTTP/2 fault scenario.');
  if (output) await assert.rejects(fs.access(output), { code: 'ENOENT' });
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-reasoning-ui-'));
  const dir = name => path.join(temporary, name);
  profile = dir('profile'); home = dir('home'); launcher = dir('launcher');
  const workspace = dir('workspace');
  await Promise.all(['profile', 'home', 'launcher', 'workspace', 'reference', 'agents', 'appdata', 'localappdata'].map(name => fs.mkdir(dir(name))));
  const write = (file, value) => fs.writeFile(file, json(value), { flag: 'wx' });
  await write(path.join(profile, 'settings.json'), { workspaceRoot: workspace, projects: [{ id: 'fixture', name: 'Fixture', path: workspace }], activeProjectId: 'fixture', preferences: { ...(execution ? { contextAccess: 'full', browserPanelOpen: false } : {}), trayEnabled: false, closeConfirmation: 'never' } });
  await write(path.join(home, 'codex-settings.json'), { sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, networkDomains: ['127.0.0.1'], workspaceDependencies: false });
  const executionService = execution && createExecutionService();
  server = http.createServer((request, response) => {
    const routed = executionService && request.url.startsWith('/execution/');
    return (routed ? executionService.handle : handleRequest)(request, response).catch(error => {
      (routed ? executionService.errors : fixtureErrors).push(routed ? error.message : error.code || error.name);
      if (routed) console.error('Execution fixture:', error.message);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  if (!packagedExe) {
    if (testAsar) {
      rendererOrigin = pathToFileURL(path.join(testAsar, 'dist', 'index.html')).href;
    } else {
      const { build, preview: serve } = await import('vite');
      const outDir = dir('dist');
      await build({ root, build: { outDir, emptyOutDir: false } });
      preview = await serve({ root, preview: { host: '127.0.0.1', port: 0, strictPort: true }, build: { outDir } });
      rendererOrigin = 'http://127.0.0.1:' + preview.httpServer.address().port;
    }
    await write(path.join(launcher, 'package.json'), { name: require('../package.json').name, version, main: 'start.cjs' });
    // Keep the real main module and scope the optional transport fault to the loopback candidate.
    await fs.writeFile(path.join(launcher, 'start.cjs'), `
      const { BrowserWindow } = require('electron');
      ${http2Fallback ? `
      const { net } = require('electron');
      const systemFetch = net.fetch.bind(net);
      let injected = false;
      net.fetch = async (url, options) => {
        if (!injected && url === ${json(`http://127.0.0.1:${server.address().port}/execution/subagent/v1/chat/completions`)}
          && options?.body?.includes('EXEC_HTTP2') && options.body.includes('平等、独立处理同一任务')) {
          injected = true;
          throw Error('net::ERR_HTTP2_PROTOCOL_ERROR');
        }
        return systemFetch(url, options);
      };` : ''}
      const loadURL = BrowserWindow.prototype.loadURL;
      BrowserWindow.prototype.loadURL = function (url, ...args) {
        if (url === 'http://127.0.0.1:4178') {
          BrowserWindow.prototype.loadURL = loadURL;
          url = ${json(rendererOrigin)};
        }
        return loadURL.call(this, url, ...args);
      };
      require(${json(path.join(testAsar || root, 'electron', 'main.cjs'))});
    `, { flag: 'wx' });
  }
  if (execution) {
    await start();
    return runExecutionUi({ evalPage: code => page.evaluate(code), click, settings, restart: async () => { await stop(); await start(); },
      check, workspace, server, service: executionService, key, command: (...args) => page.command(...args), delegation, http2Fallback,
      skipLong: process.argv.includes('--skip-long') });
  }
  const config = { name: 'Fixture', toolProtocol: 'native' }, initial = {};
  for (const route of routes) {
    const baseUrl = `http://127.0.0.1:${server.address().port}/${route.id}/v1`, model = route.id + '-fixture';
    for (const [key, value] of Object.entries({ baseUrl, model, models: [model] })) config[modeField(route.id, key)] = value;
    config[route.keyField] = 'fixture-' + route.id;
    route.record = capabilityKey(baseUrl, model);
    if (route.id !== 'advisor') initial[route.record] = route.id === 'main' ? { supported: false } : { supported: true, efforts: ['minimal'], complete: true };
  }
  const capFile = path.join(profile, 'model-capabilities.json'), configFile = path.join(profile, 'model-connection.json');
  await write(capFile, initial);
  await start();
  if (!connectionOnly) await check('Navigation size, mouse and keyboard', verifyRail);
  await page.evaluate('window.scodex.saveModelConnection(' + json(config) + ')');
  const configBefore = await fs.readFile(configFile);
  await page.command('Page.reload');
  await ready();
  await settings();
  for (const route of routes) await check('Detect efforts: ' + route.id, async () => {
    await tab(route);
    const offset = requests.length;
    await click(action, probe);
    await waitStatus('连接成功');
    await waitStatus(route.efforts.length ? route.efforts.join('、') : '未识别到可用推理档位');
    const attempts = [null, ...route.attempts.filter(Boolean)];
    assert.deepEqual(requests.slice(offset), attempts.map(effort => [route.id, 'probe', effort]));
    return { requests: attempts, options: await verifyOptions(route) || [], ...(appServerPreview ? { appServer: appServerLanes.has(route.id) } : {}) };
  });
  for (const route of routes) await check('Actual connection tool roundtrip: ' + route.id, async () => {
    await tab(route);
    const offset = requests.length;
    await click(action, '验证工具调用');
    await waitStatus('工具调用已验证');
    const protocol = ['mode4', 'mode5'].includes(route.id) ? '兼容 JSON' : '原生调用';
    await waitStatus(protocol);
    assert.deepEqual(requests.slice(offset), Array.from({ length: ['mode4', 'mode5'].includes(route.id) ? 3 : 2 }, () => [route.id, 'connection', null]));
    assert.deepEqual(await fs.readFile(configFile), configBefore, 'Connection test does not silently save the draft');
    return { protocol, requests: requests.slice(offset), noProjectEffects: true };
  });
  await check('429 preserves evidence and default connection omits effort', async () => {
    await tab(routes[1]);
    const before = await fs.readFile(capFile), offset = requests.length;
    throttled = true;
    await click(action, probe);
    await waitStatus('HTTP 429');
    assert.deepEqual(await fs.readFile(capFile), before);
    await verifyOptions(routes[1]);
    await tab(routes[0]);
    await click(action, '验证工具调用');
    await waitStatus('工具调用已验证');
    assert.deepEqual(requests.slice(offset), [['subagent', 'probe', null], ['subagent', 'probe', 'ultra'], ['main', 'connection', null], ['main', 'connection', null]]);
    assert.deepEqual(await fs.readFile(configFile), configBefore);
    return { recordsUnchanged: true, defaultRequestOmitsEffort: true, configUnchanged: true };
  });
  await check('Authentication does not retry or fall back', async () => {
    const before = await fs.readFile(capFile), offset = requests.length;
    unauthorized = true;
    await click(action, probe);
    await waitStatus('401');
    unauthorized = false;
    assert.deepEqual(requests.slice(offset), [['main', 'probe', null]]);
    assert.deepEqual(await fs.readFile(capFile), before);
    return { requests: 1, capabilitiesPreserved: true };
  });
  await check('Saved efforts and all probe controls survive restart', async () => {
    await stop();
    await start();
    await settings();
    const offset = requests.length, saved = JSON.parse(await fs.readFile(capFile, 'utf8'));
    for (const route of routes) {
      await tab(route);
      await waitStatus(route.efforts.length ? route.efforts.join('、') : '此模型不支持推理强度');
      assert.equal(await page.evaluate(`Array.from(document.querySelectorAll(${json(action)})).some(el => el.getClientRects().length && el.textContent.trim() === ${json(probe)})`), true);
      await verifyOptions(route);
      assert.deepEqual(saved[route.record].efforts, route.efforts);
      assert.equal(saved[route.record].complete, true);
    }
    assert.equal(requests.length, offset);
    assert.deepEqual(await fs.readFile(configFile), configBefore);
    assert.deepEqual(fixtureErrors, []);
    return { newRequests: 0, configUnchanged: true, persistedRoutes: routes.length };
  });
}

async function cleanup() {
  try { await stop(); }
  finally {
    if (server?.listening) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    await preview?.close();
    if (temporary && succeeded) {
      const actual = await fs.realpath(temporary);
      assert.equal(path.dirname(actual).toLowerCase(), (await fs.realpath(os.tmpdir())).toLowerCase());
      assert.match(path.basename(actual), /^scodex-reasoning-ui-[a-zA-Z0-9]+$/);
      await fs.rm(actual, { recursive: true });
      await assert.rejects(fs.access(actual), { code: 'ENOENT' });
    }
  }
}

async function fingerprint() {
  const files = ['src/styles.css', 'src/components/shell-panels.jsx', 'src/components/model-connection-panel.jsx',
    'electron/model-connection.cjs', 'electron/model-reasoning-probe.cjs', 'electron/model-capabilities.cjs',
    'electron/model-capability-store.cjs', 'electron/agent-runtime.cjs'];
  if (appServerPreview) files.push('electron/main.cjs', 'electron/app-server-engine.cjs', 'electron/app-server-provider.cjs', 'tests/app-server-ui-process.cjs', 'tests/model-reasoning-ui.cjs');
  if (execution) files.push('electron/main.cjs', 'electron/model-execution-policy.cjs', 'electron/model-team.cjs',
    'electron/model-modes.cjs', 'electron/model-fetch.cjs', 'electron/model-network-errors.cjs', 'electron/subagent-coordinator.cjs', 'electron/model-loop-guard.cjs',
    'electron/chat-policy.cjs', 'electron/conversations.cjs', 'electron/model-usage.cjs', 'src/workbench.jsx',
    'src/components/model-team-settings.jsx', 'src/lib/conversation-steering.js', 'src/lib/model-connection-draft.js',
    'tests/model-execution-ui.cjs', 'tests/model-reasoning-ui.cjs');
  return Object.fromEntries(await Promise.all(files.map(async file => [file, createHash('sha256').update(await fs.readFile(path.join(root, file))).digest('hex')])));
}

(async () => {
  const sourceSha256 = await fingerprint();
  const digest = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
  const packaged = async () => packagedExe ? { path: packagedExe, exeSha256: await digest(packagedExe),
    asarSha256: await digest(path.join(path.dirname(packagedExe), 'resources', 'app.asar')) }
    : testAsar ? { path: testAsar, asarSha256: await digest(testAsar), instrumentedLauncher: true } : undefined;
  const packageIdentity = await packaged();
  try { await main(); succeeded = true; }
  finally { await cleanup(); }
  assert.deepEqual(await fingerprint(), sourceSha256, 'Source changed during the desktop run.');
  assert.deepEqual(await packaged(), packageIdentity, 'Application changed during the desktop run.');
  if (output) await fs.writeFile(output, json({ status: '成功', version, packageIdentity, electron: require('electron/package.json').version, environment: `${os.platform()} ${os.release()} ${os.arch()} / Node ${process.version}`, viewport: '1064x680', modelService: 'loopback', appServerLanes: [...appServerLanes], fixtureRemoved: true, checks, sourceSha256 }, null, 2) + '\n', { flag: 'wx' });
  console.log('Verified ' + checks.length + ' desktop scenarios.');
})().catch(async error => {
  console.error(error.stack);
  if (output) await fs.writeFile(output, json({ status: '未测试（已执行，尚未通过验收）', version, temporary, checks, requests, fixtureErrors, error: error.stack }, null, 2) + '\n', { flag: 'wx' });
  process.exitCode = 1;
});
