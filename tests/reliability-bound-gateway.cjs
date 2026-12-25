'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const { app, net } = require('electron');
const { inMemoryWindowsEncryption } = require('./model-app-server-bound-smoke.cjs');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const { hashFile, identifyPackagedElectron } = require('./packaged-electron-evidence.cjs');

const [reportPath, executable, asar, cli, configFile, ...selected] = process.argv.slice(2);
const permitted = ['local-preflight', 'ui-low', 'ui-max-recovery', 'native-tool-recovery'];
assert.ok([reportPath, executable, asar, cli, configFile].every(value => value && path.isAbsolute(value)));
assert.ok(selected.length && new Set(selected).size === selected.length && selected.every(value => permitted.includes(value)));
const localOnly = selected.length === 1 && selected[0] === 'local-preflight';
assert.ok(localOnly || !selected.includes('local-preflight'));
const journalFile = reportPath + '.journal.jsonl';
const base = 'https://catbee.online/v1';
const model = 'gpt-6.2-sol';
const outputLimit = 1024;
const upstreamLimit = 6;
const composer = '[aria-label="输入工作内容"]';
const opener = 'summary[aria-label="模型与执行选项"]';
const slider = '[aria-label="回答深度"]';
const dummyKey = 'local-acceptance-' + randomBytes(18).toString('hex');
const localStateFile = path.join(path.dirname(configFile), 'Local State');
const report = { status: 'running', localOnly, journalFile, startedAt: new Date().toISOString(), origin: new URL(base).origin,
  model, outputLimit, upstreamLimit, selected, executable, asar, cli, requests: [], cases: [], serverErrors: [] };
let fixture, profile, workspace, server, endpoint, child, socket, page, encryption, boundConnection;
let activeCase, upstreamCount = 0, upstreamUnknown = false, baseline, load, packagedFetch;

const digest = value => createHash('sha256').update(value).digest('hex');
const safeError = error => ({ name: error?.name || 'Error', code: error?.code || null,
  message: String(error?.message || error).split(dummyKey).join('[LOCAL_KEY]').replace(/sk-[A-Za-z0-9_-]{12,}/g, '[REDACTED]').slice(0, 600) });
const evaluate = (fn, ...args) => page.evaluate('(' + fn.toString() + ')(' + args.map(value => JSON.stringify(value)).join(',') + ')');

function recordStage(stage, details = {}) {
  fsSync.appendFileSync(journalFile, JSON.stringify({ at: new Date().toISOString(), stage, upstreamCount, upstreamUnknown, ...details }) + '\n');
}

async function handle(req, res) {
  try {
    assert.equal(req.headers.authorization, 'Bearer ' + dummyKey);
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/v1/chat/completions');
    assert.ok(activeCase, 'Request outside an active synthetic case');
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      assert.ok(size <= 800000, 'Synthetic request exceeded its input limit');
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks);
    const body = JSON.parse(raw);
    assert.equal(body.model, model);
    assert.equal(body.stream, true);
    assert.ok(Number.isInteger(body.max_tokens) && body.max_tokens > 0 && body.max_tokens <= outputLimit);
    const record = { case: activeCase.id, at: Date.now(), requestSha256: digest(raw), messagesSha256: digest(JSON.stringify(body.messages)),
      effort: body.reasoning_effort ?? null, maxTokens: body.max_tokens, requestBytes: size, injected: false };
    report.requests.push(record);
    if (activeCase.inject && !activeCase.injected) {
      activeCase.injected = true;
      record.injected = true;
      record.status = 429;
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '1' });
      res.end(JSON.stringify({ error: { message: 'Synthetic pre-delivery rate-limit rejection', type: 'rate_limit_error' } }));
      return;
    }
    if (localOnly) {
      assert.equal(activeCase.id, 'local-preflight');
      record.synthetic = true;
      record.status = 200;
      record.finishedAt = Date.now();
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content: activeCase.preflightToken }, finish_reason: null }] }) + '\n\n');
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
      res.end('data: [DONE]\n\n');
      recordStage('local-response-finished', { requestSha256: record.requestSha256 });
      return;
    }
    assert.ok(!upstreamUnknown, 'A prior upstream delivery has an unknown outcome');
    assert.ok(upstreamCount < upstreamLimit, 'Authorized synthetic call budget reached');
    record.upstreamOrdinal = ++upstreamCount;
    recordStage('upstream-dispatch', { case: activeCase.id, ordinal: record.upstreamOrdinal, requestSha256: record.requestSha256 });
    const response = await packagedFetch(base + '/chat/completions', {
      method: 'POST', headers: { authorization: 'Bearer ' + boundConnection.apiKey, 'content-type': 'application/json' },
      body: raw.toString('utf8'), signal: AbortSignal.timeout(90000), allowTransportFallback: false,
    });
    record.status = response.status;
    recordStage('upstream-headers', { ordinal: record.upstreamOrdinal, status: response.status });
    record.contentType = (response.headers.get('content-type') || '').split(';')[0];
    if (response.status >= 500) upstreamUnknown = true;
    res.writeHead(response.status, { 'content-type': response.headers.get('content-type') || 'application/octet-stream',
      'cache-control': 'no-store', ...(response.headers.get('retry-after') ? { 'retry-after': response.headers.get('retry-after') } : {}) });
    record.responseBytes = 0;
    record.responseChunks = 0;
    if (response.body) for await (const chunk of response.body) {
      record.responseBytes += chunk.length;
      record.responseChunks++;
      if (!res.destroyed) res.write(Buffer.from(chunk));
    }
    record.finishedAt = Date.now();
    recordStage('upstream-finished', { ordinal: record.upstreamOrdinal, status: record.status, responseBytes: record.responseBytes });
    if (!res.destroyed) res.end();
  } catch (error) {
    if (report.requests.at(-1)?.upstreamOrdinal && !report.requests.at(-1)?.finishedAt) upstreamUnknown = true;
    report.serverErrors.push(safeError(error));
    recordStage('request-error', { error: safeError(error) });
    if (!res.headersSent) res.writeHead(403, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Bound acceptance observer stopped this request' } }));
  }
}

async function ready() {
  await wait(() => evaluate(selector => Boolean(window.scodex && document.querySelector(selector)), composer), 'Packaged workbench ready', 30000);
  const actual = await evaluate(() => window.scodex.getAppState().then(({ version, activeProjectId, workspaceRoot }) => ({ version, activeProjectId, workspaceRoot })));
  assert.equal(actual.version, '1.3.235');
  assert.equal(actual.activeProjectId, 'bound-gateway');
  assert.equal((await fs.realpath(actual.workspaceRoot)).toLowerCase(), workspace.toLowerCase());
}

async function reloadDesktop() {
  const previous = await page.evaluate('performance.timeOrigin');
  await page.command('Page.reload');
  await wait(() => page.evaluate('performance.timeOrigin !== ' + previous + ' && Boolean(window.scodex)'), 'Fresh packaged document');
  await ready();
}

async function startDesktop() {
  const port = await freePort();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(systemroot|windir|comspec|systemdrive|path|pathext|tmp|temp|userprofile|appdata|localappdata)$/i.test(key)));
  Object.assign(env, { CODEX_HOME: path.join(fixture, 'home'), SCODEX_HOME: path.join(fixture, 'home'),
    SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents'), NO_PROXY: '127.0.0.1' });
  child = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--scodex-profile=' + profile, '--disable-gpu'],
    { cwd: path.dirname(executable), env, stdio: 'ignore', windowsHide: true });
  let spawnError;
  child.on('error', error => { spawnError = error; });
  const target = await wait(async () => {
    if (spawnError) throw spawnError;
    const response = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(2500) });
    return (await response.json()).find(item => item.type === 'page' && item.url.startsWith('file:') && item.url.includes('index.html'));
  }, 'Actual single-file renderer', 120000);
  const url = new URL(target.webSocketDebuggerUrl);
  assert.equal(url.origin, 'ws://127.0.0.1:' + port);
  socket = new WebSocket(url.href);
  await once(socket, 'open');
  page = connect(socket);
  report.desktopRuntime = await identifyPackagedElectron(port, child, executable, profile);
  assert.equal(report.desktopRuntime.asarSha256, 'c81b761c49aa7bd863d22a113b660a452076b095ddb5f70222578c8a34dd27dc');
  await ready();
  const { MODEL_MODES, modeField } = load('model-modes');
  await evaluate(config => window.scodex.saveModelConnection(config), {
    name: 'Catbee 合成验收', baseUrl: endpoint, apiKey: dummyKey, model, models: [model], apiProtocol: 'chat', toolProtocol: 'native',
    reasoningEffort: 'max', maxOutputTokens: outputLimit, autoReconnect: true, retryLimit: 5, reconnectStrategy: 'fixed',
    reconnectInitialDelaySec: 1, reconnectMaxDelaySec: 1, initialResponseTimeoutSec: 60, responseHeaderTimeoutSec: 60,
    responseChunkTimeoutSec: 60, sseIdleTimeoutSec: 60, requestTotalTimeoutSec: 90, failoverEnabled: false,
    ...Object.fromEntries(MODEL_MODES.map(mode => [modeField(mode.id, 'routeEnabled'), mode.id === 'main'])),
    modelArchitectures: { main: { type: 'decoder-only', model, baseUrl: endpoint } },
  });
  await reloadDesktop();
}

async function click(selector) {
  assert.ok(await evaluate(selector => { const node = document.querySelector(selector); if (!node) return false; node.click(); return true; }, selector));
}

async function selectEffort(effort) {
  await click(opener);
  const initial = await wait(() => evaluate(selector => {
    const node = document.querySelector(selector);
    return node?.getClientRects().length && !node.disabled && { value: Number(node.value), min: Number(node.min), max: Number(node.max) };
  }, slider), 'Visible reasoning slider');
  const key = effort === 'low' ? 'Home' : 'End';
  await evaluate(selector => document.querySelector(selector).focus(), slider);
  for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', {
    type, key, code: key, windowsVirtualKeyCode: effort === 'low' ? 36 : 35, nativeVirtualKeyCode: effort === 'low' ? 36 : 35,
  });
  if (effort === 'low') {
    for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', {
      type, key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39,
    });
  }
  const expected = effort === 'low' ? initial.min + 1 : initial.max;
  const selection = await wait(() => evaluate((selector, opener, value) => {
    const node = document.querySelector(selector);
    return Number(node?.value) === value && { value, label: node.getAttribute('aria-valuetext'), summary: document.querySelector(opener)?.getAttribute('aria-description') };
  }, slider, opener, expected), 'Committed reasoning slider');
  assert.ok(selection.label && selection.summary?.includes(selection.label));
  await click(opener);
  return selection;
}

async function desktopCase(id) {
  const effort = id === 'ui-low' ? 'low' : 'max';
  const marker = 'SCODEX_GATEWAY_' + randomBytes(5).toString('hex').toUpperCase();
  const result = activeCase = { id, requestedEffort: effort, inject: id === 'ui-max-recovery', status: 'running', ...(localOnly ? { preflightToken: marker } : {}) };
  report.cases.push(result);
  result.selection = await selectEffort(effort);
  await evaluate(() => {
    window.__boundUnsubscribe?.();
    window.__boundEvents = [];
    window.__boundUnsubscribe = window.scodex.onChatEvent(event => {
      if ((event.type === 'phase' && event.phase === 'retry') || ['complete', 'error', 'cancelled', 'request-metrics'].includes(event.type)) {
        const { type, phase, requestId, retryIndex, retryLimit, recoveryId, reasoningEffort, reasoningAdapted, executionRoute, status, httpStatus } = event;
        window.__boundEvents.push({ type, phase, requestId, retryIndex, retryLimit, recoveryId, reasoningEffort, reasoningAdapted, executionRoute, status, httpStatus });
      }
    });
  });
  await evaluate((selector, prompt) => {
    const input = document.querySelector(selector);
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, prompt);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, composer, '这是一条合成的普通聊天验收消息。请直接且仅回复 ' + marker + '，不要使用工具。');
  await click('[aria-label="发送消息"]');
  const terminal = await wait(() => evaluate(marker => {
    const event = window.__boundEvents?.find(event => ['complete', 'error', 'cancelled'].includes(event.type));
    if (!event || document.querySelector('[aria-label="停止生成"]')) return false;
    const reply = [...document.querySelectorAll('.assistant-message')].find(node => node.dataset.messageId === event.requestId);
    return reply && { ...event, markerVisible: reply.innerText.includes(marker) };
  }, marker), 'Real Catbee visible terminal', 115000);
  result.terminal = terminal;
  result.events = await page.evaluate('window.__boundEvents');
  const saved = await wait(async () => {
    const library = JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8'));
    return library.conversations.flatMap(chat => chat.messages).find(message => message.id === terminal.requestId && message.finishedAt);
  }, 'Persisted real reply');
  result.persisted = { finished: Boolean(saved.finishedAt), markerSaved: saved.content?.includes(marker) || false, error: Boolean(saved.error), cancelled: Boolean(saved.cancelled) };
  const requests = report.requests.filter(item => item.case === id);
  result.appliedEfforts = requests.filter(item => !item.injected).map(item => item.effort);
  assert.equal(terminal.type, 'complete');
  assert.ok(terminal.markerVisible && result.persisted.markerSaved && !result.persisted.error);
  assert.equal(requests[0]?.effort, effort);
  if (result.inject) {
    assert.equal(requests[0].status, 429);
    assert.equal(requests[0].requestSha256, requests[1]?.requestSha256);
    assert.deepEqual(result.events.filter(event => event.phase === 'retry').map(event => event.retryIndex), [1]);
    assert.ok(result.events.some(event => event.phase === 'retry' && event.retryLimit === 5));
  }
  await reloadDesktop();
  result.visibleAfterReload = await wait(() => evaluate(marker => document.body.innerText.includes(marker), marker), 'Reply visible after reload');
  result.status = 'passed';
  console.log(id + ' passed');
}

async function nativeCase() {
  const result = activeCase = { id: 'native-tool-recovery', inject: true, status: 'running', toolCalls: 0, events: [] };
  report.cases.push(result);
  const marker = 'NATIVE_PROBE_' + randomBytes(5).toString('hex').toUpperCase();
  const { runAppServerTask } = load('app-server-engine');
  const { modelRequestTimeouts } = load('model-execution-policy');
  const { createModelRecovery } = load('model-recovery');
  const signal = AbortSignal.timeout(180000);
  const recovery = createModelRecovery({ signal, retryLimit: 5, reconnectStrategy: 'fixed', reconnectInitialDelaySec: 1, reconnectMaxDelaySec: 1 });
  const outcome = await runAppServerTask({ executable: cli, tempRoot: path.join(fixture, 'native'),
    workspaceRoot: workspace, referenceRoot: path.join(fixture, 'reference'), signal, maxRounds: 3,
    connection: { endpoint: endpoint + '/chat/completions', apiKey: dummyKey, model, apiProtocol: 'chat', toolProtocol: 'native',
      reasoning_effort: 'max', maxOutputTokens: outputLimit, temperature: null, recovery, retryLimit: 5, autoReconnect: true,
      reconnectStrategy: 'fixed', reconnectInitialDelaySec: 1, reconnectMaxDelaySec: 1,
      requestTimeouts: modelRequestTimeouts({ initialResponseTimeoutSec: 60, responseHeaderTimeoutSec: 60,
        responseChunkTimeoutSec: 60, sseIdleTimeoutSec: 60, requestTotalTimeoutSec: 90 }) },
    messages: [{ role: 'system', content: 'You are testing the connection. Call connection_probe exactly once with an empty object. After the tool returns, reply with only its token. Do not use any other tool.' },
      { role: 'user', content: 'Run the side-effect-free synthetic connection probe now.' }],
    tools: [{ type: 'function', function: { name: 'connection_probe', description: 'Return a synthetic connection acceptance token without side effects.',
      parameters: { type: 'object', properties: {}, additionalProperties: false } } }],
    executeTool: async (name, args) => { assert.equal(name, 'connection_probe'); assert.deepEqual(args, {}); result.toolCalls++; assert.equal(result.toolCalls, 1); return { ok: true, token: marker }; },
    fetchImpl: packagedFetch,
    emit: event => {
      if ((event.type === 'phase' && event.phase === 'retry') || event.type === 'request-metrics') {
        const { type, phase, retryIndex, retryLimit, recoveryId, reasoningEffort, reasoningAdapted, toolProtocol, status, httpStatus } = event;
        result.events.push({ type, phase, retryIndex, retryLimit, recoveryId, reasoningEffort, reasoningAdapted, toolProtocol, status, httpStatus });
      }
    },
  });
  result.markerReturned = outcome.text.includes(marker);
  result.resultSha256 = digest(outcome.text);
  const requests = report.requests.filter(item => item.case === result.id);
  assert.equal(requests[0]?.status, 429);
  assert.equal(requests[0].messagesSha256, requests[1]?.messagesSha256);
  assert.ok(requests.filter(item => !item.injected).every(item => item.status === 200));
  assert.equal(result.toolCalls, 1);
  assert.ok(result.markerReturned);
  result.recovery = recovery.snapshot();
  assert.equal(result.recovery.retryIndex, 1);
  assert.equal(result.recovery.retryLimit, 5);
  result.nativeTemporaryHomesRemoved = (await fs.readdir(path.join(fixture, 'native'))).length === 0;
  assert.ok(result.nativeTemporaryHomesRemoved);
  result.status = 'passed';
  console.log(result.id + ' passed');
}

async function closeDesktop() {
  if (!child) return;
  if (child.exitCode === null && child.signalCode === null && page) {
    await page.evaluate('void window.scodex.quitApp().catch(() => {})').catch(() => {});
    await wait(() => child.exitCode !== null || child.signalCode !== null, 'Owned single-file process exit', 20000);
  }
  report.desktopExitCode = child.exitCode;
  assert.equal(child.exitCode, 0);
  socket?.close();
}

async function main() {
  assert.ok(!fsSync.existsSync(reportPath), 'Report already exists');
  fsSync.writeFileSync(journalFile, '', { flag: 'wx' });
  fixture = fsSync.realpathSync(fsSync.mkdtempSync(path.join(path.dirname(reportPath), 'bound-gateway-fixture-')));
  report.fixture = fixture;
  profile = path.join(fixture, 'desktop-profile');
  workspace = path.join(fixture, 'workspace');
  for (const dir of ['driver-profile', 'desktop-profile', 'workspace', 'home', 'reference', 'agents', 'native']) fsSync.mkdirSync(path.join(fixture, dir));
  try {
    app.setPath('userData', path.join(fixture, 'driver-profile'));
    app.disableHardwareAcceleration();
    recordStage('startup-configured', { appReady: app.isReady() });
    await app.whenReady();
    recordStage('driver-ready');
    baseline = { config: await hashFile(configFile), localState: await hashFile(localStateFile), asar: await hashFile(asar), executable: await hashFile(executable), cli: await hashFile(cli) };
    report.baseline = baseline;
    assert.equal(baseline.asar, 'd77a58d0daf568f49a4f4c77a0a569d778c99cb289f3f31c402fe5f9b852e378');
    load = name => require(path.join(asar, 'electron', name + '.cjs'));
    if (!localOnly) {
      const { createModelConnection } = load('model-connection');
      const { createModelFetch } = load('model-fetch');
      encryption = inMemoryWindowsEncryption(await fs.readFile(localStateFile));
      const service = createModelConnection(configFile, { encryption });
      const saved = await service.get();
      assert.equal(saved.baseUrl.replace(/\/$/, ''), base);
      assert.equal(saved.model, model);
      boundConnection = await service.request('main', 'max', model, 'main', saved.revision);
      assert.equal(boundConnection.endpoint, base + '/chat/completions');
      assert.ok(boundConnection.apiKey);
      packagedFetch = createModelFetch(net);
    }
    const now = new Date().toISOString();
    const seed = (file, data) => fs.writeFile(path.join(profile, file), JSON.stringify(data), { flag: 'wx' });
    await seed('settings.json', { workspaceRoot: workspace, activeProjectId: 'bound-gateway', projects: [{ id: 'bound-gateway', name: 'Catbee 合成验收工作区', path: workspace }],
      preferences: { contextAccess: 'full', trayEnabled: false, closeConfirmation: 'never', notifyOnIssues: false, notifyOnComplete: false } });
    await seed('conversations.json', { version: 2, activeId: 'bound-chat', conversations: [{ id: 'bound-chat', title: 'Catbee 合成验收', projectId: 'bound-gateway', messages: [], createdAt: now, updatedAt: now }] });
    await fs.writeFile(path.join(fixture, 'home', 'codex-settings.json'), JSON.stringify({ sandboxMode: 'read-only', approvalPolicy: 'never', networkAccess: true,
      networkDomains: ['127.0.0.1'], workspaceDependencies: false, availableReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultReasoningEffort: 'max' }), { flag: 'wx' });
    server = http.createServer(handle);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    endpoint = 'http://127.0.0.1:' + server.address().port + '/v1';
    recordStage('loopback-ready');
    if (localOnly || selected.some(id => id.startsWith('ui-'))) await startDesktop();
    for (const id of selected) {
      recordStage('case-start', { case: id });
      if (id === 'native-tool-recovery') await nativeCase();
      else await desktopCase(id);
    }
    assert.deepEqual(report.serverErrors, []);
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed';
    report.error = safeError(error);
    if (activeCase?.status === 'running') activeCase.status = 'failed';
  } finally {
    try { await closeDesktop(); } catch (error) { report.status = 'failed'; report.cleanupError = safeError(error); }
    socket?.close();
    if (server) { const closing = new Promise(resolve => server.close(resolve)); server.closeIdleConnections(); await closing; }
    if (baseline) {
      report.protection = { configUnchanged: baseline.config === await hashFile(configFile), localStateUnchanged: baseline.localState === await hashFile(localStateFile),
        asarUnchanged: baseline.asar === await hashFile(asar), executableUnchanged: baseline.executable === await hashFile(executable), cliUnchanged: baseline.cli === await hashFile(cli) };
      if (!Object.values(report.protection).every(Boolean)) report.status = 'failed';
    }
    encryption?.dispose();
    if (boundConnection) boundConnection.apiKey = '';
    boundConnection = undefined;
    report.upstreamCount = upstreamCount;
    report.upstreamUnknown = upstreamUnknown;
    report.finishedAt = new Date().toISOString();
    recordStage('finished', { status: report.status });
    if (report.status === 'passed') {
      const real = await fs.realpath(fixture);
      assert.equal(real, fixture);
      assert.equal(path.dirname(real).toLowerCase(), (await fs.realpath(path.dirname(reportPath))).toLowerCase());
      assert.ok(path.basename(real).startsWith('bound-gateway-fixture-'));
      try { await fs.rm(real, { recursive: true }); report.fixtureRemoved = true; }
      catch (error) { report.cleanupError = safeError(error); report.fixtureRemoved = false; }
    }
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  }
  console.log(report.status + ' ' + reportPath);
  return report.status === 'passed' ? 0 : 1;
}

main().then(code => app.exit(code), error => { console.error(JSON.stringify(safeError(error))); app.exit(1); });
