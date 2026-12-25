'use strict';

// Run the nominated packaged Electron binary. Only the external model service
// is replaced; the desktop controls, IPC, transport, and persisted state are real.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');
const { hashFile, identifyPackagedElectron } = require('./packaged-electron-evidence.cjs');

const [exe, output, version, expectedAsar, ...requested] = process.argv.slice(2);
const cases = ['T01', 'T02', 'T04', 'T07', 'T09', 'T10', 'T13', 'T14', 'T15', 'T11'];
assert.ok(exe && output && version && /^[0-9a-f]{64}$/i.test(expectedAsar || ''),
  'Usage: node reliability-matrix-ui.cjs <EXE> <new report.json> <version> <ASAR SHA256> [case ID ...]');
assert.ok(new Set(requested).size === requested.length && requested.every(id => cases.includes(id)), 'Select known, unique cases');
const selected = requested.length ? requested : cases.filter(id => id !== 'T11');
assert.ok(!selected.includes('T11') || selected.length === 1, 'Run T11 separately; it uses a separate model directory and circuit state');
const writeFixture = selected.some(id => id === 'T04' || id === 'T13');
const hostT13 = process.env.SCODEX_MATRIX_T13_LOCAL_COMMANDS === '1';
assert.ok(!hostT13 || (selected.length === 1 && selected[0] === 'T13'), 'Local verification fallback is restricted to the synthetic T13 workspace');
const executable = path.resolve(exe);
const reportPath = path.resolve(output);
const json = JSON.stringify;
const key = `loopback-${randomUUID()}`;
const final = '本次隔离请求正常结束。';
const composer = '[aria-label="输入工作内容"]';
const stop = '[aria-label="停止生成"]';
const route = 'decoder-only';
const model = 'reliability-matrix';
const bounds = { retryLimit: 2, reconnectInitialDelaySec: 2, reconnectMaxDelaySec: 5, reconnectStrategy: 'fixed', responseHeaderTimeoutSec: 2 };
const report = { version, executable, expectedAsar: expectedAsar.toLowerCase(), environment: { platform: process.platform, node: process.version },
  provider: 'loopback OpenAI-compatible Chat Completions', configuredRoute: route, cases: [], runtimes: [], serverErrors: [] };
let app, server, endpoint, root, fixture, profile, workspace, experiment, cutStream, backupServer;
const verification = ['A', 'B'].map(id => ({ id, file: 'tests/matrix-check-' + id + '.test.cjs', step: '验证隔离测试 ' + id }));
const testCommand = check => 'node --test ' + check.file;

function send(res, content) {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] }));
}

function toolResult(messages, id) {
  const result = messages.find(message => message.role === 'tool' && message.tool_call_id === id);
  assert.ok(result, 'Missing actual tool result for ' + id);
  return JSON.parse(result.content);
}
function tool(res, id, name, args) {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(json({ choices: [{ message: { role: 'assistant', tool_calls: [
    { id, type: 'function', function: { name, arguments: json(args) } },
  ] }, finish_reason: 'tool_calls' }] }));
}

function verificationResponse(res, turn, entry, messages) {
  const [a, b] = verification;
  const plan = (before, after) => ({ steps: [{ text: a.step, status: before }, { text: b.step, status: after }] });
  const expectTest = check => {
    const result = toolResult(messages, 'test-' + check.id);
    assert.equal(result.ok, true, result.error || result.activity?.output?.slice(-700) || 'Fixture verification command did not run');
    assert.equal(result.exitCode, 0);
    assert.match(json(result), new RegExp('matrix-verification-' + check.id));
    entry.successfulTest = { path: check.file, exitCode: result.exitCode };
  };
  if (turn.kind === 'verification-before') {
    if (entry.order === 1) return tool(res, 'matrix-plan-start', 'update_plan', plan('in_progress', 'pending'));
    if (entry.order === 2) return tool(res, 'test-A', 'run_command', { command: testCommand(a), cwd: '.', timeout_ms: 15000 });
    expectTest(a);
    if (entry.order === 3) return tool(res, 'matrix-plan-step-two', 'update_plan', plan('completed', 'in_progress'));
    assert.equal(entry.order, 4);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + json({ choices: [{ delta: { content: '隔离测试 A 已通过，等待下一步。' }, finish_reason: null }] }) + '\n\n');
    cutStream = res;
    return;
  }
  expectTest(a);
  const retained = messages.filter(message => message.role === 'user' && typeof message.content === 'string')
    .flatMap(message => message.content.split('\n')).find(line => line.startsWith('{"proposalId"'));
  assert.ok(retained, 'The resumed turn must contain the durable plan and test evidence');
  const { steps, evidence, proposalVersion } = JSON.parse(retained);
  assert.match(proposalVersion, /^[a-f0-9]{64}$/u);
  assert.deepEqual(steps.map(({ text, status }) => [text, status]), [[a.step, 'completed'], [b.step, 'in_progress']]);
  const firstResult = evidence.find(record => record.command === testCommand(a));
  assert.ok(firstResult, 'The first verification was not preserved in the checkpoint');
  assert.deepEqual([firstResult.status, firstResult.exitCode, firstResult.versionStable], ['passed', 0, true]);
  entry.retained = { proposalVersion, steps, firstResult };
  if (entry.order === 1) return tool(res, 'test-B', 'run_command', { command: testCommand(b), cwd: '.', timeout_ms: 15000 });
  expectTest(b);
  if (entry.order === 2) return tool(res, 'matrix-plan-done', 'update_plan', plan('completed', 'completed'));
  assert.equal(entry.order, 3);
  return send(res, final);
}

function fileResponse(res, turn, entry, messages) {
  const { source, generated } = turn.paths;
  const id = name => 'matrix-' + turn.name + '-' + name;
  const expect = name => {
    const result = toolResult(messages, id(name));
    assert.equal(result.ok, true, name + ' did not succeed');
    return result;
  };
  if (entry.order === 1) return tool(res, id('read-source'), 'read_file', { path: source });
  if (entry.order === 2) return tool(res, id('write-source'), 'write_file', { path: source, content: 'module.exports = 2;\n', expected_hash: expect('read-source').hash });
  expect('write-source');
  if (entry.order === 3) return tool(res, id('write-generated'), 'write_file', { path: generated, content: '// fixture build output\n', expected_hash: 'new' });
  expect('write-generated');
  if (entry.order === 4) return tool(res, id('verify-source'), 'read_file', { path: source });
  if (entry.order === 5) return tool(res, id('verify-generated'), 'read_file', { path: generated });
  assert.match(expect('verify-source').content, /module\.exports = 2;/u);
  assert.match(expect('verify-generated').content, /fixture build output/u);
  if (entry.order === 6) return send(res, final);
  if (entry.order === 7) {
    assert.ok(messages.some(message => message.role === 'user' && typeof message.content === 'string'
      && message.content.includes('请完成本轮写入后的定向验证')
      && [source, generated].every(file => message.content.replace(/\\+/gu, '/').includes(file))), 'Expected the real post-write verification request');
    return tool(res, id('test-files'), 'run_command', { command: testCommand(turn.check), cwd: '.', timeout_ms: 20000 });
  }
  assert.equal(entry.order, 8);
  const checked = expect('test-files');
  assert.equal(checked.exitCode, 0);
  assert.ok(json(checked).includes(turn.check.id), 'Verification command must run the actual fixture assertions');
  entry.verification = { command: testCommand(turn.check), exitCode: checked.exitCode };
  send(res, final);
}

async function handle(req, res, account = 'standard') {
  const current = experiment;
  try {
    assert.ok(current, 'Unexpected model request outside a test input');
    assert.equal(req.url, '/v1/chat/completions');
    assert.ok(req.headers.authorization === 'Bearer ' + (account === 'standard' ? key : key + '-' + account), 'Not the isolated fixture credential');
    const chunks = [];
    let length = 0;
    for await (const chunk of req) {
      length += chunk.length;
      assert.ok(length <= 4 * 1024 * 1024, 'Unexpected request size');
      chunks.push(chunk);
    }
    const { messages, model: wireModel, reasoning_effort } = JSON.parse(Buffer.concat(chunks));
    assert.equal(wireModel, model);
    assert.ok(messages.some(item => item.role === 'user' && typeof item.content === 'string' && item.content.includes(current.prompt)),
      'The service did not receive the original isolated prompt');
    const order = current.requests.length + 1;
    const entry = { order, at: Date.now(), model: wireModel };
    current.requests.push(entry);
    if (account !== 'standard') entry.account = account;
    if (current.kind?.startsWith('verification-')) return verificationResponse(res, current, entry, messages);
    if (current.kind === 'files') return fileResponse(res, current, entry, messages);
    if (current.kind === 'probe-bad-json') {
      entry.action = 'invalid-json-200';
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{');
    }

    if (current.kind === 'probe-empty-content') {
      entry.action = 'empty-content-200';
      return send(res, '   ');
    }
    if (current.kind === 'effort-observation') {
      entry.sentEffort = reasoning_effort ?? null;
      return send(res, final);
    }
    if (current.kind === 'effort') {
      entry.sentEffort = reasoning_effort ?? null;
      if (order === 1) {
        entry.action = 'unsupported-effort';
        res.writeHead(400, { 'content-type': 'application/json' });
        return res.end(json({ error: { code: 'unsupported_parameter', param: 'reasoning_effort', message: 'Unsupported parameter: reasoning_effort is not supported with this model.' } }));
      }
      assert.equal(order, 2, 'Adaptation must not loop');
      return send(res, final);
    }
    if (current.kind === 'headers') {
      entry.action = 'withhold-response-headers';
      res.once('close', () => { entry.closedAt = Date.now(); });
      return;
    }
    if (current.kind === 'sse') {
      entry.action = 'stream-valid-progress';
      entry.frames = [];
      const controller = new AbortController();
      res.once('close', () => controller.abort());
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      function frame(delta, finish_reason = null) {
        res.write('data: ' + json({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
      }
      for (let index = 0; index < (current.prefillHeartbeats || 0); index++) {
        res.write(': prefill keepalive\n\n');
        await delay(375, undefined, { signal: controller.signal });
      }
      if (current.stallAfterFirst) {
        frame({ content: '首段已收到。' });
        entry.frames.push(Date.now());
        const timer = setInterval(() => res.write(': stalled keepalive\n\n'), 375);
        res.once('close', () => { clearInterval(timer); entry.closedAt = Date.now(); });
        return;
      }
      for (let index = 0; index < 12; index++) {
        if (index) await delay(current.frameGap || 375, undefined, { signal: controller.signal });
        frame({ content: `有效段${index + 1}。` });
        entry.frames.push(Date.now());
      }
      frame({ content: final });
      frame({}, 'stop');
      res.end('data: [DONE]\n\n');
      return;
    }
    if (order <= current.rejectCount) {
      entry.action = 'reject-429';
      const headers = { 'content-type': 'application/json' };
      if (current.retryAfter) headers['retry-after'] = String(current.retryAfter);
      res.writeHead(429, headers);
      res.end(json({ error: { code: 'rate_limit_exceeded', message: 'local fixture rejected this attempt' } }));
      return;
    }
    entry.action = 'answer';
    send(res, final);
  } catch (error) {
    report.serverErrors.push(error.message);
    if (!res.headersSent) res.writeHead(400);
    res.end();
  }
}

const evaluate = (fn, ...args) => app.page.evaluate(`(${fn.toString()})(...${json(args)})`);
const state = () => app.page.evaluate('window.scodex.getModelConnection()');
async function click(selector, text) {
  await wait(() => evaluate((selector, text) => {
    const button = [...document.querySelectorAll(selector)].find(node => node.getClientRects().length
      && !node.matches(':disabled') && (text == null || node.textContent.trim() === text));
    if (!button) return false;
    button.click();
    return true;
  }, selector, text ?? null), 'Click ' + (text ?? selector));
}
async function fill(selector, value) {
  await wait(() => evaluate((selector, value) => {
    const input = document.querySelector(selector);
    if (!input || input.disabled) return false;
    const select = input instanceof HTMLSelectElement;
    const prototype = select ? HTMLSelectElement.prototype : input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event(select ? 'change' : 'input', { bubbles: true }));
    return true;
  }, selector, String(value)), 'Set ' + selector);
  await evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve(true))));
}

async function start() {
  const port = await freePort();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(systemroot|windir|comspec|systemdrive|path|pathext|tmp|temp|userprofile|appdata|localappdata)$/i.test(key)));
  Object.assign(env, { CODEX_HOME: path.join(fixture, 'home'), SCODEX_HOME: path.join(fixture, 'home'),
    SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents'), NO_PROXY: '127.0.0.1' });
  const child = spawn(executable, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, `--scodex-profile=${profile}`, '--disable-gpu'],
    { cwd: path.dirname(executable), env, stdio: 'ignore', windowsHide: true });
  app = { child };
  child.on('error', error => { app.spawnError = error; });
  const target = await wait(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2500) });
    return (await response.json()).find(item => item.type === 'page' && item.url.startsWith('file:') && item.url.includes('index.html'));
  }, 'Isolated packaged renderer (including portable extraction)', 120000);
  const url = new URL(target.webSocketDebuggerUrl);
  assert.equal(url.origin, `ws://127.0.0.1:${port}`);
  const socket = app.socket = new WebSocket(url.href);
  await Promise.race([once(socket, 'open'), once(socket, 'error').then(() => { throw Error('Renderer debugging socket failed'); }),
    delay(5000, undefined, { ref: false }).then(() => { throw Error('Renderer debugging socket timed out'); })]);
  app.page = connect(socket);
  socket.addEventListener('message', ({ data }) => {
    const event = JSON.parse(data);
    if (event.method !== 'Page.javascriptDialogOpening' || app?.socket !== socket) return;
    const expectedUndo = app.undoArmed && event.params.type === 'confirm' && event.params.message.startsWith('撤销本次任务的文件修改？');
    app.undoArmed = false;
    if (expectedUndo) app.undoConfirmed = true;
    app.page.command('Page.handleJavaScriptDialog', { accept: Boolean(expectedUndo) }).catch(error => report.serverErrors.push(error.message));
  });
  await app.page.command('Page.enable');
  app.runtime = await identifyPackagedElectron(port, child, executable, profile);
  report.runtimes.push(app.runtime);
  assert.equal(app.runtime.asarSha256, report.expectedAsar, 'Wrong packaged application');
  await ready();
}
async function ready() {
  await wait(() => evaluate(selector => Boolean(window.scodex && document.querySelector(selector)), composer), 'Workbench ready', 30000);
  const actual = await evaluate(() => window.scodex.getAppState().then(({ version, activeProjectId, workspaceRoot }) => ({ version, activeProjectId, workspaceRoot })));
  assert.equal(actual.version, version);
  assert.equal(actual.activeProjectId, 'matrix');
  assert.equal((await fs.realpath(actual.workspaceRoot)).toLowerCase(), workspace.toLowerCase());
}
async function close() {
  if (!app) return;
  const { child, page, socket, runtime, spawnError } = app;
  try {
    if (page && child.exitCode === null && child.signalCode === null) {
      await page.evaluate('void window.scodex.quitApp().catch(() => {})').catch(() => {});
      await wait(() => child.exitCode !== null || child.signalCode !== null, 'Isolated packaged exit', 20000);
    }
    if (runtime) runtime.exitCode = child.exitCode;
    if (spawnError) throw spawnError;
    assert.equal(child.exitCode, 0, 'Packaged launcher must exit normally');
    app = null;
  } finally { socket?.close(); }
}

async function installFixture() {
  const config = { name: '可靠性矩阵回环', baseUrl: endpoint, apiKey: key, model, models: [model], toolProtocol: 'native', apiProtocol: 'chat',
    reasoningEffort: 'high', autoReconnect: true, retryLimit: 5, reconnectStrategy: 'exponential', reconnectInitialDelaySec: 1, reconnectMaxDelaySec: 1,
    initialResponseTimeoutSec: selected.includes('T10') ? 5 : 2, sseIdleTimeoutSec: 2, responseChunkTimeoutSec: 3, failoverEnabled: false,
    ...Object.fromEntries(MODEL_MODES.map(mode => [modeField(mode.id, 'routeEnabled'), mode.id === 'main'])),
    modelArchitectures: { main: { type: route, model, baseUrl: endpoint } } };
  await evaluate(config => window.scodex.saveModelConnection(config), config);
  const old = await app.page.evaluate('performance.timeOrigin');
  await app.page.command('Page.reload');
  await wait(() => app.page.evaluate(`performance.timeOrigin !== ${old} && Boolean(window.scodex)`), 'Reload isolated model configuration');
  await ready();
  const loaded = await state();
  assert.equal(loaded.baseUrl.replace(/\/$/, ''), endpoint);
  assert.equal(loaded.retryLimit, 5);
  assert.equal(loaded.modelArchitectures.main.type, route);
}

async function begin(result, input) {
  const prompt = input.prompt || `只回复本地验收服务提供的正文。场景 ${input.name}。`;
  const turn = experiment = { prompt, requests: [], ...input };
  result.turns.push(turn);
  await evaluate(() => {
    window.__matrixUnsubscribe?.();
    const events = window.__matrixEvents = [];
    window.__matrixUnsubscribe = window.scodex.onChatEvent(event => {
      if ((event.type === 'phase' && event.phase === 'retry') || ['request-metrics', 'complete', 'error', 'cancelled'].includes(event.type)
          || (event.type === 'operation' && ['reasoning_compat', 'model_failover', 'model_failover_probe'].includes(event.operation?.name))) {
        const { type, phase, requestId, retryIndex, retryLimit, delayMs, retryAfter, recoveryId, lastKind, status, httpStatus,
          failureStage, networkErrorCode, durationMs, configuredRoute, executionRoute, reasoningEffort, reasoningAdapted, operation } = event;
        events.push({ type, phase, requestId, retryIndex, retryLimit, delayMs, retryAfter, recoveryId, lastKind, status, httpStatus,
          failureStage, networkErrorCode, durationMs, configuredRoute, executionRoute, reasoningEffort, reasoningAdapted, operation, at: Date.now() });
      }
    });
    return true;
  });
  if (input.resume) await click('[aria-label="接续已停止的任务"]');
  else {
    await fill(composer, prompt);
    await click('[aria-label="发送消息"]');
  }
  return turn;
}
const getEvents = () => app.page.evaluate('window.__matrixEvents');
async function finish(turn, type) {
  const terminal = await wait(() => evaluate((stop, final) => {
    const event = window.__matrixEvents?.find(event => ['complete', 'error', 'cancelled'].includes(event.type));
    if (!event || document.querySelector(stop)) return false;
    const reply = [...document.querySelectorAll('.assistant-message')].find(el => el.dataset.messageId === event.requestId);
    if (!reply) return false;
    return { ...event, displayed: reply.querySelector('.message-progress')?.dataset.state ?? null, finalVisible: reply.innerText.includes(final) };
  }, stop, final), 'Visible terminal turn for ' + turn.name, 25000);
  turn.terminal = terminal;
  turn.events = await getEvents();
  const saved = await wait(async () => {
    const library = JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8'));
    const message = library.conversations.flatMap(chat => chat.messages).find(message => message.id === terminal.requestId);
    return message?.finishedAt && message;
  }, 'Persisted terminal reply');
  turn.persisted = { id: saved.id, finishedAt: saved.finishedAt, cancelled: Boolean(saved.cancelled), error: saved.error ?? null,
    finalSaved: saved.content?.includes(final) ?? false };
  assert.equal(terminal.type, type, 'Wrong terminal event');
  if (type === 'complete') assert.ok(terminal.finalVisible && turn.persisted.finalSaved, 'Final must render and persist');
  if (type === 'error') assert.ok(turn.persisted.error && terminal.displayed === 'failed', 'Failure must render and persist');
  if (type === 'cancelled') assert.ok(turn.persisted.cancelled && terminal.displayed === 'cancelled', 'Stop must render and persist');
  assert.ok(turn.events.filter(event => event.type === 'request-metrics').some(event => event.executionRoute === route), 'Ordinary API path must emit real metrics');
  return saved;
}
function retries(turn, count, limit, waitMs) {
  const events = turn.events.filter(event => event.phase === 'retry');
  assert.deepEqual(events.map(event => event.retryIndex), Array.from({ length: count }, (_, i) => i + 1));
  assert.equal(new Set(events.map(event => event.recoveryId)).size, count ? 1 : 0);
  for (const event of events) assert.deepEqual([event.retryLimit, event.delayMs, event.lastKind], [limit, waitMs, 'rejected']);
  for (let i = 1; i < turn.requests.length; i++) {
    assert.ok(turn.requests[i].at - turn.requests[i - 1].at >= waitMs - 80, 'Actual request interval ignored the configured backoff');
  }
}

async function editAndReopen() {
  await click('[aria-label="设置"]');
  await click('.settings-category', '模型与连接');
  await click('.mc button', '更多设置');
  await click('.mc-more button', '请求与配置');
  const controls = { '最大自动重连次数': bounds.retryLimit, '重连间隔策略': bounds.reconnectStrategy,
    '最大重连等待（秒）': bounds.reconnectMaxDelaySec, '首次重连等待（秒）': bounds.reconnectInitialDelaySec, '等待响应头（秒）': bounds.responseHeaderTimeoutSec };
  for (const [name, value] of Object.entries(controls)) await fill(`.mc-reliability [aria-label=${json(name)}]`, value);
  await click('.mc button', '保存配置');
  const pick = config => Object.fromEntries(Object.keys(bounds).map(key => [key, config[key]]));
  await wait(async () => { const config = await state(); return Object.keys(bounds).every(key => config[key] === bounds[key]); }, 'Saved reliability settings');
  const before = pick(await state());
  await click('[aria-label="返回聊天"]');
  await close();
  await start();
  const after = pick(await state());
  assert.deepEqual(before, bounds);
  assert.deepEqual(after, before);
  return { before, after };
}

async function verifyInterruptedTests(result) {
  const prompt = '请运行两个隔离的 Node 测试，先完成测试 A 再测试 B，保留实际通过的测试记录。';
  const initial = await begin(result, { name: 'T04-before', kind: 'verification-before', prompt });
  await wait(() => cutStream && evaluate(() => document.querySelector('.message-list')?.innerText.includes('隔离测试 A 已通过，等待下一步。')),
    'First test passed and its progress reached the renderer', 40000);
  cutStream.destroy();
  cutStream = null;
  const interrupted = await finish(initial, 'error');
  assert.equal(initial.requests.length, 4, 'Unknown delivery must not be retried');
  assert.equal(interrupted.resumable, true);
  await close();
  await start();
  const resumed = await begin(result, { name: 'T04-after-restart', kind: 'verification-after', prompt, resume: true });
  const completed = await finish(resumed, 'complete');
  assert.equal(completed.id, interrupted.id, 'The original reply must be resumed');
  assert.equal(resumed.requests.length, 3);
  const testOps = completed.operations.filter(op => op.name === 'run_command' && op.status === 'succeeded');
  assert.equal(testOps.length, 2, 'Only the missing test may be run after reopening');
  result.successfulTestOps = testOps.map(({ id, status, exitCode, detail }) => ({ id, status, exitCode, detail }));
}

async function verifyFiles(result) {
  for (const kind of ['undo', 'conflict']) {
    const files = { source: 'src/matrix-' + kind + '.js', generated: 'dist/matrix-' + kind + '.js' };
    const source = path.join(workspace, files.source), generated = path.join(workspace, files.generated);
    const check = { id: 'matrix-files-' + kind, file: 'tests/matrix-files-' + kind + '.test.cjs' };
    await fs.writeFile(source, 'module.exports = 1;\n', { flag: 'wx' });
    await fs.writeFile(path.join(workspace, check.file), [
      "const fs = require('node:fs');",
      "const assert = require('node:assert/strict');",
      "const path = require('node:path');",
      `require('node:test')(${json(check.id)}, () => {`,
      `  assert.equal(fs.readFileSync(path.resolve(__dirname, '..', ${json(files.source)}), 'utf8'), 'module.exports = 2;\\n');`,
      `  assert.equal(fs.readFileSync(path.resolve(__dirname, '..', ${json(files.generated)}), 'utf8'), '// fixture build output\\n');`,
      '});', '',
    ].join('\n'), { flag: 'wx' });
    const turn = await begin(result, { name: 'T13-' + kind, kind: 'files', paths: files, check,
      prompt: '请在当前隔离工作区执行文件修改：更新 ' + files.source + '，生成 ' + files.generated + '，然后回读两者。' });
    const saved = await finish(turn, 'complete');
    assert.equal(turn.requests.length, 8);
    assert.deepEqual(turn.requests.at(-1).verification, { command: testCommand(check), exitCode: 0 });
    assert.ok(saved.fileChanges?.id, 'Real files must have a task change record');
    const card = '.assistant-message[data-message-id=' + json(saved.id) + ']';
    turn.fileSummary = await wait(() => evaluate(card => document.querySelector(card + ' [aria-label="文件分类统计"]')?.textContent, card), 'Actual file classification');
    assert.equal(turn.fileSummary, '源码 1 · 生成物 1');
    const details = await evaluate(id => window.scodex.taskChangeDetails(id, 'matrix-chat', { summaryOnly: true }), saved.fileChanges.id);
    turn.categories = details.files.map(({ path, category }) => ({ path, category }));
    assert.equal(details.fileSummary.complete, true);
    assert.deepEqual(Object.fromEntries(turn.categories.map(item => [item.path, item.category])), { [files.source]: 'source', [files.generated]: 'generated' });
    assert.equal(await fs.readFile(source, 'utf8'), 'module.exports = 2;\n');
    assert.equal(await fs.readFile(generated, 'utf8'), '// fixture build output\n');
    if (kind === 'conflict') await fs.writeFile(source, 'module.exports = 3; // later user edit\n');
    app.undoArmed = true;
    app.undoConfirmed = false;
    await evaluate(card => { setTimeout(() => document.querySelector(card + ' .task-changes-actions button:first-child')?.click(), 0); return true; }, card);
    await wait(() => app.undoConfirmed, 'Undo confirmation from actual app');
    if (kind === 'conflict') {
      turn.undoOutcome = await wait(() => evaluate(card => {
        const text = document.querySelector(card + ' .task-file-changes [role="alert"]')?.textContent;
        return text?.includes('后续修改') && text;
      }, card), 'Later modification blocks actual undo');
      assert.equal(await fs.readFile(source, 'utf8'), 'module.exports = 3; // later user edit\n');
      assert.equal(await fs.readFile(generated, 'utf8'), '// fixture build output\n', 'Conflict must not partially undo the build output');
    } else {
      await wait(() => evaluate(card => document.querySelector(card + ' .task-changes-undone')?.textContent === '已撤销', card), 'Actual task undo');
      assert.equal(await fs.readFile(source, 'utf8'), 'module.exports = 1;\n');
      await assert.rejects(fs.stat(generated), { code: 'ENOENT' });
      turn.undoOutcome = 'Source restored; newly created output removed';
    }
    assert.equal(await fs.readFile(path.join(workspace, 'unrelated-user.txt'), 'utf8'), '保留合成用户资料\n');
  }
}

async function verifyEffort(result) {
  const opener = 'summary[aria-label="模型与执行选项"]';
  const slider = '[aria-label="回答深度"]';
  const configBefore = (await state()).reasoningEffort;
  const warmup = await begin(result, { name: 'T14-observe-max', kind: 'effort-observation' });
  await finish(warmup, 'complete');
  assert.deepEqual(warmup.requests.map(request => request.sentEffort), ['max']);
  result.observedCapability = await wait(async () => {
    const observed = (await state()).reasoningCapabilities?.[json([endpoint, model])];
    return observed?.supported === true && observed.complete === false && observed.efforts.includes('max') && observed;
  }, 'Actual single-level, incomplete capability observation');
  assert.deepEqual(result.observedCapability.efforts, ['max']);
  await click(opener);
  const read = () => evaluate((slider, opener) => {
    const node = document.querySelector(slider);
    if (!node?.getClientRects().length || node.disabled) return false;
    return { value: Number(node.value), min: Number(node.min), max: Number(node.max),
      label: node.getAttribute('aria-valuetext'), summary: document.querySelector(opener)?.getAttribute('aria-description') };
  }, slider, opener);
  const initial = await wait(read, 'Visible reasoning strength range');
  assert.ok(initial.max >= 3 && initial.min === 0, 'Expected available reasoning range: ' + json(initial));
  result.uiSteps = [initial];
  const press = async (key, virtualKey) => {
    await evaluate(selector => document.querySelector(selector).focus(), slider);
    for (const type of ['keyDown', 'keyUp']) {
      await app.page.command('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: virtualKey, nativeVirtualKeyCode: virtualKey });
    }
  };
  const waitStep = async (value, previousLabel) => await wait(async () => {
    const step = await read();
    return step?.value === value && step.label && step.summary?.includes(step.label)
      && (!previousLabel || previousLabel !== step.label) && step;
  }, 'Committed native reasoning value ' + value);
  await press('End', 35);
  let step = await waitStep(initial.max);
  assert.notEqual(step.label, '高', 'Start from a different strength before switching');
  result.uiSteps.push(step);
  for (let i = initial.max - 1; i >= initial.min && step.label !== '高'; i--) {
    await press('ArrowLeft', 37);
    step = await waitStep(i, step.label);
    result.uiSteps.push(step);
  }
  assert.equal(step.label, '高');
  result.uiSelection = step;
  await click(opener);
  const turn = await begin(result, { name: 'T14', kind: 'effort' });
  const saved = await finish(turn, 'complete');
  assert.deepEqual(turn.requests.map(request => request.sentEffort), ['high', null], 'Expected one explicit provider fallback from high');
  const adaptation = saved.operations?.find(op => op.name === 'reasoning_compat');
  assert.ok(adaptation && adaptation.status === 'succeeded');
  const card = '.assistant-message[data-message-id=' + json(saved.id) + ']';
  await click(card + ' summary[aria-label="本轮执行详情"]');
  result.visibleDiagnostic = await wait(() => evaluate(card => {
    const rows = [...document.querySelectorAll(card + ' .turn-execution[open] dt')];
    return rows.find(row => row.textContent === '推理强度')?.nextElementSibling?.innerText;
  }, card), 'Visible reasoning diagnostic');
  assert.match(result.visibleDiagnostic, /所选 高.*发送 未带参数.*明确拒绝调整一次/u);
  const persistedSelection = (await state()).reasoningEffort;
  assert.equal(persistedSelection, configBefore, 'Fallback must not silently change the saved connection effort');
  const metrics = turn.events.filter(event => event.type === 'request-metrics');
  assert.deepEqual(metrics.map(event => [event.reasoningEffort, event.reasoningAdapted]), [['high', false], ['', true]]);
  result.adaptation = { title: adaptation.title, detail: adaptation.detail, persistedSelection };
}

const scrollSelector = '.conversation-scroll';
async function measureLayout() {
  return evaluate((scrollSelector, composer) => {
    const scroll = document.querySelector(scrollSelector), input = document.querySelector(composer), area = input?.closest('.composer-area');
    if (!scroll || !area) return null;
    const rect = el => { const { left, top, right, bottom, width, height } = el.getBoundingClientRect(); return { left, top, right, bottom, width, height }; };
    const sr = rect(scroll), cr = rect(area), ir = rect(input);
    const hit = document.elementFromPoint(ir.left + ir.width / 2, ir.top + ir.height / 2);
    const rows = [...scroll.querySelectorAll('.message-list [data-message-id]')];
    const anchor = rows.find(row => row.getBoundingClientRect().bottom > sr.top + 1);
    return { width: innerWidth, height: innerHeight, screen: [screen.availWidth, screen.availHeight], documentWidth: document.documentElement.scrollWidth,
      scroll: sr, area: cr, input: ir, hittable: hit === input || input.contains(hit), top: scroll.scrollTop,
      bottomGap: scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight, ids: rows.map(row => row.dataset.messageId), anchor: anchor?.dataset.messageId };
  }, scrollSelector, composer);
}
async function verifyLayout(result) {
  await click('.recent-item[data-chat-id="matrix-layout"]');
  const first = await wait(async () => {
    const info = await measureLayout();
    return info?.ids.length === 56 && info.bottomGap < 48 && info;
  }, 'Long conversation starts pinned to latest');
  const turn = await begin(result, { name: 'T15', kind: 'sse', frameGap: 525 });
  await wait(() => evaluate(() => document.querySelector('.message-list')?.innerText.includes('有效段1。')), 'Visible active output');
  const { scroll } = await measureLayout();
  await app.page.command('Input.dispatchMouseEvent', { type: 'mouseWheel', x: scroll.left + scroll.width / 2, y: scroll.top + scroll.height / 2, deltaX: 0, deltaY: -1220 });
  const reading = await wait(async () => {
    const info = await measureLayout();
    return info.bottomGap > 400 && info;
  }, 'Real mouse-wheel scroll goes away from latest');
  await finish(turn, 'complete');
  const stable = await measureLayout();
  assert.equal(stable.anchor, reading.anchor, 'Stream must not jump away from the user’s reading position');
  assert.ok(Math.abs(stable.top - reading.top) <= 4, 'History must not jump during streaming');
  assert.equal(stable.ids.length, 58);
  assert.equal(new Set(stable.ids).size, 58, 'Each message must render only once');
  await click('[aria-label="回到最新消息"]');
  const latest = await wait(async () => { const info = await measureLayout(); return info.bottomGap < 48 && info; }, 'Return to latest via actual control');
  for (const view of [first, reading, stable, latest]) {
    assert.ok(view.documentWidth <= view.width + 1 && view.hittable, 'Composer cannot be clipped or covered');
    assert.ok(view.scroll.bottom <= view.area.top + 1 && view.input.top >= view.area.top && view.area.bottom <= view.height + 1,
      'Chat viewport and composer must stay separate and on screen');
  }
  const image = await app.page.command('Page.captureScreenshot', { format: 'png' });
  const screenshot = reportPath.replace(/\.json$/i, '') + '-T15.png';
  await fs.writeFile(screenshot, Buffer.from(image.data, 'base64'), { flag: 'wx' });
  result.layout = { first, reading, stable, latest, screenshot };
  await click('.recent-item[data-chat-id="matrix-chat"]');
}

async function closeServer(server) {
  if (!server?.listening) return;
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
}

async function verifyFailover(result) {
  const srv = (id, name, baseUrl) => ({ id, name, baseUrl, models: [model], apiProtocol: 'chat' });
  const base = port => 'http://127.0.0.1:' + port + '/v1';
  backupServer = http.createServer((req, res) => handle(req, res, 'svc-b'));
  backupServer.listen(0, '127.0.0.1');
  await once(backupServer, 'listening');
  const c = srv('svc-c', '验收备用 C', endpoint);
  const b = srv('svc-b', '验收备用 B', base(backupServer.address().port));
  const a = srv('svc-a', '验收主线路 A', base(await freePort()));
  const failover = { enabled: true, order: [b.id, c.id], failureThreshold: 1, cooldownSec: 15, probeSuccesses: 2 };
  const config = await state();
  const bindings = Object.fromEntries(MODEL_MODES.map(({ id }) => [id, a.id]));
  const slotAddresses = Object.fromEntries(MODEL_MODES.map(({ id }) => [modeField(id, 'baseUrl'), a.baseUrl]));
  const next = { ...config, ...slotAddresses, failoverEnabled: true,
    modelArchitectures: { main: { type: route, baseUrl: a.baseUrl, model } },
    directory: { services: [c, a, b], bindings,
      routes: { current: 'main' }, defaultMode: 'main', network: 'direct', failover },
    serviceKeys: Object.fromEntries([a, b, c].map(service => [service.id, key + '-' + service.id])),
  };
  await evaluate(next => window.scodex.saveModelConnection(next), next);
  const old = await app.page.evaluate('performance.timeOrigin');
  await app.page.command('Page.reload');
  await wait(() => app.page.evaluate(`performance.timeOrigin !== ${old} && Boolean(window.scodex)`), 'Reload isolated failover directory');
  await ready();
  const loaded = await state();
  result.configuration = { primary: loaded.directory.bindings.main, directoryOrder: loaded.directory.services.map(service => service.id), failover: loaded.directory.failover };
  assert.equal(loaded.failoverEnabled, true);
  assert.equal(result.configuration.primary, a.id);
  assert.deepEqual(loaded.directory.failover, failover);

  async function approval(turn, target, decision) {
    const visible = await wait(() => evaluate(name => {
      const approval = [...document.querySelectorAll('.agent-approval')].find(node => node.innerText.includes('发送资料') && node.innerText.includes(name));
      return approval?.innerText;
    }, target.name), 'Visible approval for ' + target.name, 12000);
    assert.equal(turn.requests.length, 0, 'No request to a different account before approval');
    (turn.approvals ??= []).push({ account: target.id, target: target.name, decision, visible, at: Date.now() });
    await click('.agent-approval-actions button', decision === 'allow' ? '允许本轮发送' : '拒绝');
  }
  async function switched(turn, chain) {
    await finish(turn, 'complete');
    assert.deepEqual(turn.requests.map(request => request.account), [chain.at(-1)]);
    const switches = turn.events.filter(event => event.operation?.name === 'model_failover');
    for (let i = 0; i < chain.length; i++) assert.ok(switches[i]?.operation.detail.includes(chain[i]));
    assert.equal(switches.length, chain.length);
    const phases = turn.events.filter(event => event.phase === 'retry');
    assert.deepEqual(phases.map(event => [event.retryIndex, event.retryLimit, event.lastKind]), chain.map((_, index) => [index + 1, 5, 'pre-send']));
    assert.equal(new Set(phases.map(event => event.recoveryId)).size, 1);
    assert.ok(turn.requests[0].at >= turn.approvals.at(-1).at);
  }

  const denied = await begin(result, { name: 'T11-deny', rejectCount: 0 });
  await approval(denied, b, 'deny');
  await finish(denied, 'error');
  assert.match(denied.persisted.error, /拒绝|未批准|未授权/u);
  await delay(1200);
  assert.equal(denied.requests.length, 0);

  const first = await begin(result, { name: 'T11-priority', rejectCount: 0 });
  await approval(first, b, 'allow');
  await switched(first, [b.id]);

  await closeServer(backupServer);
  const twoHop = await begin(result, { name: 'T11-two-hop', rejectCount: 0 });
  await approval(twoHop, b, 'allow');
  await approval(twoHop, c, 'allow');
  await switched(twoHop, [b.id, c.id]);
  result.circuitOpenedBy = twoHop.approvals.at(-1).at;

  // Bring B back while its circuit is still open. C must be independently approved
  // and receive the request instead of the now-listening, higher-priority B.
  backupServer.listen(Number(new URL(b.baseUrl).port), '127.0.0.1');
  await once(backupServer, 'listening');
  const cooling = await begin(result, { name: 'T11-cooling', rejectCount: 0 });
  await approval(cooling, c, 'allow');
  await switched(cooling, [c.id]);
  assert.ok(cooling.requests[0].at - result.circuitOpenedBy < failover.cooldownSec * 1000 - 1000, 'The test must finish inside the open-circuit window');

  const afterCooldown = at => delay(Math.max(0, at + failover.cooldownSec * 1000 + 200 - Date.now()));
  const tryBackup = async name => {
    const turn = await begin(result, { name, rejectCount: 0 });
    await approval(turn, b, 'allow');
    await switched(turn, [b.id]);
    return turn;
  };
  const probes = turn => turn.events.filter(event => event.operation?.name === 'model_failover_probe').map(event => event.operation);
  await afterCooldown(result.circuitOpenedBy);
  const firstProbe = await tryBackup('T11-half-open-success');
  const failed = await begin(result, { name: 'T11-half-open-invalid', kind: 'probe-bad-json' });
  await approval(failed, b, 'allow');
  await finish(failed, 'error');
  assert.deepEqual(failed.requests.map(request => [request.account, request.action]), [[b.id, 'invalid-json-200']]);
  assert.match(failed.persisted.error, /JSON/u);
  assert.deepEqual(failed.events.filter(event => event.phase === 'retry').map(event => event.retryIndex), [1]);

  const reopened = await begin(result, { name: 'T11-reopened', rejectCount: 0 });
  const nextApproval = await wait(() => evaluate(() => document.querySelector('.agent-approval')?.innerText), 'Approval after malformed probe');
  assert.ok(nextApproval.includes(c.name), 'A malformed HTTP 200 must reopen B; actual approval: ' + nextApproval);
  await approval(reopened, c, 'allow');
  await switched(reopened, [c.id]);
  assert.ok(reopened.requests[0].at - failed.terminal.at < failover.cooldownSec * 1000 - 1000, 'Must verify B is skipped during the second cooldown');

  await afterCooldown(failed.terminal.at);
  const refused = await begin(result, { name: 'T11-half-open-denied', rejectCount: 0 });
  await approval(refused, b, 'deny');
  await finish(refused, 'error');
  assert.deepEqual(refused.requests, [], 'A half-open circuit is not permission to send without consent');

  const beforeEmpty = await tryBackup('T11-before-empty');
  assert.match(probes(beforeEmpty)[0]?.detail ?? '', /1\/2.*半开/u);
  const empty = await begin(result, { name: 'T11-half-open-empty', kind: 'probe-empty-content' });
  await approval(empty, b, 'allow');
  await finish(empty, 'error');
  assert.deepEqual(empty.requests.map(request => [request.account, request.action]), [[b.id, 'empty-content-200']]);
  assert.match(empty.persisted.error, /空内容/u);
  assert.equal(probes(empty).length, 1);
  assert.match(probes(empty)[0].detail, /失败.*冷却/u);
  const coolingEmpty = await begin(result, { name: 'T11-empty-reopened', rejectCount: 0 });
  await approval(coolingEmpty, c, 'allow');
  await switched(coolingEmpty, [c.id]);
  assert.ok(coolingEmpty.requests[0].at - empty.terminal.at < failover.cooldownSec * 1000 - 1000, 'Empty answer must reopen B');
  await afterCooldown(empty.terminal.at);

  const recoveryOne = await tryBackup('T11-recovery-probe-one');
  const recoveryTwo = await tryBackup('T11-recovery-probe-two');
  const healthy = await tryBackup('T11-recovered-normal');
  assert.equal(probes(firstProbe).length, 1);
  assert.match(probes(firstProbe)[0].detail, /1\/2.*半开/u);
  assert.equal(probes(failed).length, 1);
  assert.match(probes(failed)[0].detail, /失败.*冷却/u);
  assert.equal(probes(refused).length, 0);
  assert.equal(probes(recoveryOne).length, 1);
  assert.match(probes(recoveryOne)[0].detail, /1\/2.*半开/u, 'A failed probe resets the success streak');
  assert.equal(probes(recoveryTwo).length, 1);
  assert.match(probes(recoveryTwo)[0].detail, /2\/2.*恢复/u);
  assert.equal(probes(healthy).length, 0, 'No extra probe after the circuit closes');
}

async function runCase(result) {
  const { id } = result;
  const initialErrors = report.serverErrors.length;
  if (id === 'T11') await verifyFailover(result);
  else if (id === 'T04') await verifyInterruptedTests(result);
  else if (id === 'T13') await verifyFiles(result);
  else if (id === 'T14') await verifyEffort(result);
  else if (id === 'T15') await verifyLayout(result);
  else if (id === 'T01' || id === 'T02') {
    const all = id === 'T01';
    const turn = await begin(result, { name: id, rejectCount: all ? 6 : 3 });
    await finish(turn, all ? 'error' : 'complete');
    await delay(1250);
    assert.equal(turn.requests.length, all ? 6 : 4);
    assert.ok(turn.requests.slice(0, all ? 6 : 3).every(entry => entry.action === 'reject-429'));
    if (!all) assert.equal(turn.requests.at(-1).action, 'answer');
    retries(turn, all ? 5 : 3, 5, 1000);
  } else if (id === 'T07') {
    const turn = await begin(result, { name: id, rejectCount: 5, retryAfter: 5 });
    const retry = await wait(async () => (await getEvents()).find(event => event.phase === 'retry'), 'Entered backoff');
    assert.equal(retry.delayMs, 5000);
    assert.equal(turn.requests.length, 1, 'Click must happen before the next request');
    turn.stopClickedAt = Date.now();
    await click(stop);
    assert.ok(Date.now() < retry.at + retry.delayMs, 'Stop must be activated during backoff');
    await finish(turn, 'cancelled');
    await delay(Math.max(0, retry.at + retry.delayMs + 350 - Date.now()));
    turn.observedThrough = Date.now();
    assert.equal(turn.requests.length, 1, 'A stopped turn sent another request');
    retries(turn, 1, 5, 5000);
  } else if (id === 'T09') {
    result.settings = await editAndReopen();
    const turn = await begin(result, { name: 'T09-budget', rejectCount: 3 });
    await finish(turn, 'error');
    assert.equal(turn.requests.length, 3);
    retries(turn, 2, 2, 2000);
    const header = await begin(result, { name: 'T09-headers', kind: 'headers' });
    await finish(header, 'error');
    assert.equal(header.requests.length, 1, 'Unknown delivery must not be replayed');
    retries(header, 0, 2, 0);
    await wait(() => header.requests[0]?.closedAt, 'Header timeout closes the socket');
    const elapsed = header.requests[0].closedAt - header.requests[0].at;
    assert.ok(elapsed >= 1500 && elapsed < 5000, `Configured header timeout not observed: ${elapsed} ms`);
    assert.match(header.persisted.error, /响应头.*超时/);
  } else if (id === 'T10') {
    const config = await state();
    assert.equal(config.initialResponseTimeoutSec, 5);
    assert.equal(config.sseIdleTimeoutSec, 2);
    result.settings = { initialResponseTimeoutSec: config.initialResponseTimeoutSec, sseIdleTimeoutSec: config.sseIdleTimeoutSec, responseChunkTimeoutSec: config.responseChunkTimeoutSec };
    const turn = await begin(result, { name: 'T10-prefill-and-progress', kind: 'sse', prefillHeartbeats: 8 });
    await finish(turn, 'complete');
    assert.equal(turn.requests.length, 1);
    const frames = turn.requests[0].frames;
    assert.equal(frames.length, 12);
    assert.ok(frames[0] - turn.requests[0].at > config.sseIdleTimeoutSec * 1000, 'The first frame must arrive after the later idle budget');
    assert.ok(frames.at(-1) - frames[0] > config.sseIdleTimeoutSec * 1000);
    assert.ok(frames.slice(1).every((at, i) => at - frames[i] < config.sseIdleTimeoutSec * 1000));
    retries(turn, 0, config.retryLimit, 0);
    const stalled = await begin(result, { name: 'T10-stall-after-first', kind: 'sse', stallAfterFirst: true });
    const saved = await finish(stalled, 'error');
    assert.equal(stalled.requests.length, 1, 'Do not resend after effective content');
    assert.match(stalled.persisted.error, /SSE.*空闲超时/u);
    assert.ok(saved.content.includes('首段已收到。'));
    await wait(() => stalled.requests[0].closedAt, 'Later idle timeout closes the stream');
    const idle = stalled.requests[0].closedAt - stalled.requests[0].frames[0];
    assert.ok(idle >= 1500 && idle < 4500, `Subsequent idle did not use the 2s setting: ${idle}ms`);
    retries(stalled, 0, config.retryLimit, 0);
  }
  assert.deepEqual(report.serverErrors.slice(initialErrors), []);
}

async function main() {
  await fs.access(reportPath).then(() => { throw Error('Report already exists'); }, error => { if (error.code !== 'ENOENT') throw error; });
  try {
    report.executableSha256 = await hashFile(executable);
    root = await fs.realpath(os.tmpdir());
    fixture = await fs.realpath(await fs.mkdtemp(path.join(root, 'scodex-matrix-ui-')));
    report.fixture = fixture;
    profile = path.join(fixture, 'profile');
    workspace = path.join(fixture, 'workspace');
    await Promise.all(['profile', 'workspace', 'home', 'reference', 'agents'].map(dir => fs.mkdir(path.join(fixture, dir))));
    const seed = (name, value) => fs.writeFile(path.join(profile, name), json(value), { flag: 'wx' });
    const now = new Date().toISOString();
    await seed('settings.json', { workspaceRoot: workspace, projects: [{ id: 'matrix', name: '网络矩阵隔离工作区', path: workspace }], activeProjectId: 'matrix',
      preferences: { contextAccess: 'full', trayEnabled: false, closeConfirmation: 'never', notifyOnIssues: false, notifyOnComplete: false } });
    const chat = (id, title, messages = []) => ({ id, title, projectId: 'matrix', messages, createdAt: now, updatedAt: now });
    const chats = [chat('matrix-chat', '网络矩阵隔离验收')];
    if (selected.includes('T15')) {
      const messages = Array.from({ length: 28 }, (_, index) => [
        { id: 'hist-u-' + index, role: 'user', content: '隔离历史需求 ' + (index + 1), createdAt: now },
        { id: 'hist-a-' + index, role: 'assistant', content: '用于实机验证单屏中文长对话的历史回答。'.repeat(15), createdAt: now, finishedAt: now },
      ]).flat();
      chats.push(chat('matrix-layout', '长对话布局隔离验收', messages));
    }
    await seed('conversations.json', { version: 2, activeId: 'matrix-chat', conversations: chats });
    if (writeFixture) await fs.mkdir(path.join(workspace, 'tests'));
    if (selected.includes('T04')) {
      for (const check of verification) await fs.writeFile(path.join(workspace, check.file),
        "require('node:test')('matrix-verification-" + check.id + "', () => require('node:assert/strict').equal(2 + 2, 4));\n", { flag: 'wx' });
    }
    if (selected.includes('T13')) {
      await fs.mkdir(path.join(workspace, 'src'));
      await fs.writeFile(path.join(workspace, 'unrelated-user.txt'), '保留合成用户资料\n', { flag: 'wx' });
    }
    // On hosts without Windows ProcessContainer, this opt-in exercises the same real
    // tool/undo flow with fixed test files in a new, loopback-only synthetic profile.
    const sandboxMode = selected.includes('T04') || hostT13 ? 'danger-full-access' : writeFixture ? 'workspace-write' : 'read-only';
    report.fixtureSandboxMode = sandboxMode;
    await fs.writeFile(path.join(fixture, 'home', 'codex-settings.json'), json({ sandboxMode, approvalPolicy: 'never',
      networkAccess: true, networkDomains: ['127.0.0.1'], workspaceDependencies: false,
      ...(selected.includes('T14') && { availableReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultReasoningEffort: 'max' }),
    }), { flag: 'wx' });
    server = http.createServer((req, res) => handle(req, res, selected.includes('T11') ? 'svc-c' : 'standard'));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    endpoint = `http://127.0.0.1:${server.address().port}/v1`;
    await start();
    await installFixture();
    for (const id of selected) {
      const result = { id, status: 'running', turns: [] };
      report.cases.push(result);
      try {
        await runCase(result);
        result.status = 'passed';
      } catch (error) {
        result.status = 'failed';
        result.error = error.message;
        if (app?.page && result.turns.length) {
          result.lastEvents = await getEvents().catch(() => null);
        }
        const busy = await app?.page?.evaluate(`Boolean(document.querySelector(${json(stop)}))`).catch(() => true);
        if (busy || !app?.page) break;
      } finally { console.log(result.id, result.status, result.error || ''); }
    }
    report.status = report.cases.length === selected.length && report.cases.every(result => result.status === 'passed') ? 'passed' : 'failed';
  } catch (error) {
    report.status = 'failed';
    report.error = error.stack;
  } finally {
    try { await close(); }
    catch (error) { report.status = 'failed'; report.cleanupError = error.message; }
    await closeServer(backupServer);
    await closeServer(server);
    if (fixture && report.status === 'passed') {
      try {
        const real = await fs.realpath(fixture);
        assert.equal(real, fixture);
        assert.equal(path.dirname(real).toLowerCase(), root.toLowerCase());
        assert.match(path.basename(real), /^scodex-matrix-ui-/);
        await fs.rm(real, { recursive: true });
        report.fixtureRemoved = true;
      } catch (error) { report.status = 'failed'; report.cleanupError = error.message; }
    }
    await fs.writeFile(reportPath, json(report, null, 2) + '\n', { flag: 'wx' });
  }
  console.log(report.status, reportPath, report.error || report.cleanupError || '');
  if (report.status !== 'passed') process.exitCode = 1;
}

main().catch(error => { console.error(error); process.exitCode = 1; });
