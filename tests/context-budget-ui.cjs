const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');

const root = path.resolve(__dirname, '..');
const { version } = require('../package.json');
const executable = path.resolve(process.env.SCODEX_CONTEXT_EXE || path.join(root, 'release', 'offline-installer-' + version, 'win-unpacked', 'Scodex.exe'));
const output = path.resolve(process.env.SCODEX_CONTEXT_OUTPUT || path.join(root, 'release', 'context-tool-routing-' + version, 'context-ui'));
const tempRoot = path.resolve(os.tmpdir());
const fixture = path.join(tempRoot, 'scodex-context-budget-' + crypto.randomUUID());
const profile = path.join(fixture, 'profile');
const home = path.join(fixture, 'home');
const workspace = path.join(fixture, 'workspace');
const reference = path.join(fixture, 'reference');
const agents = path.join(fixture, 'agents');
const json = JSON.stringify;
const report = { status: 'running', executable, version, checks: [], requests: [], environment: { os: os.release(), node: process.version, arch: process.arch }, modelService: 'loopback fixture' };

let app;
let page;
let socket;
let server;
let stderr = '';

const { estimateContextInput } = require('../electron/context-compression.cjs');
const historyPath = path.join(profile, 'conversations.json');
const longChatId = 'large-context-fixture';
const promptSelector = '[aria-label="输入工作内容"]';
const continuePrompt = '请继续核对上一轮。';
const restartPrompt = '重启后继续核对。';

async function quit() {
  if (page && app?.exitCode === null && app.signalCode === null) {
    await page.evaluate('window.scodex.quitApp()').catch(() => {});
    await wait(() => app.exitCode !== null || app.signalCode !== null, 'Clean exit', 30000);
    assert.equal(app.exitCode, 0);
  }
  socket?.close();
  socket = page = null;
}

async function savedHistory() {
  return JSON.parse(await fs.readFile(historyPath, 'utf8')).conversations;
}

async function send(prompt, reply) {
  const start = await page.evaluate('window.contextEvents.length');
  const requestStart = report.requests.length;
  await setValue(promptSelector, prompt);
  await click('[aria-label="发送消息"]');
  const events = await wait(async () => {
    const events = await page.evaluate('window.contextEvents.slice(' + start + ')');
    return events.some(event => ['complete', 'error', 'cancelled'].includes(event.type)) && events;
  }, 'Reply to ' + prompt, 120000);
  const final = events.findLast(event => ['complete', 'error', 'cancelled'].includes(event.type));
  assert.equal(final.type, 'complete', final.message);
  assert.equal(final.text, reply);
  const metric = events.findLast(event => event.type === 'request-metrics' && event.requestKind === 'model');
  assert.equal(metric.status, 'succeeded');
  const chat = await wait(async () => (await savedHistory()).find(item => item.messages.at(-1)?.content === reply
    && item.messages.at(-1)?.contextUsage?.toolCount === metric.toolCount), 'Wait for full context budget to be saved');
  const message = chat.messages.at(-1);
  const requests = report.requests.slice(requestStart);
  const request = requests.findLast(item => item.kind === 'task');
  const usage = message.contextUsage;
  assert.equal(usage.model, request.model);
  assert.equal(usage.toolCount, request.tools.length);
  assert.equal(usage.sentTokens, request.inputTokens);
  assert.equal(usage.sentTokens, usage.messageTokens + usage.toolTokens);
  assert.equal(usage.reservedOutputTokens, request.outputTokens);
  return { chat, message, usage, events, requests };
}

async function panel() {
  if (!await page.evaluate('document.querySelector(".conversation-context")?.open')) await click('.conversation-context > summary');
  return page.evaluate('({text:document.querySelector(".conversation-context").innerText, overflow:document.documentElement.scrollWidth > innerWidth + 1})');
}

async function selectLongChat() {
  await click('[data-chat-id="' + longChatId + '"]');
  await wait(() => page.evaluate('document.querySelector("[data-chat-id=' + longChatId + ']")?.getAttribute("aria-current")==="true"'), 'Select long history');
}


function record(name, evidence) {
  report.checks.push({ name, status: 'passed', evidence });
  console.log('PASS ' + name);
}

async function write(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, typeof value === 'string' ? value : json(value), { flag: 'wx' });
}

async function click(selector) {
  await wait(() => page.evaluate(`(() => {
    const element = document.querySelector(${json(selector)});
    if (!element || element.disabled || !element.getClientRects().length) return false;
    element.scrollIntoView({ block: 'nearest' });
    element.click();
    return true;
  })()`), 'Click ' + selector);
}

async function setValue(selector, value) {
  await page.evaluate(`(() => {
    const element = document.querySelector(${json(selector)});
    if (!element) return false;
    const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, ${json(value)});
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
    return true;
  })()`);
}

async function openSettings() {
  const direct = 'button[aria-label="模型与连接"]';
  if (!(await page.evaluate('Boolean(document.querySelector(' + json(direct) + ')?.getClientRects().length)'))) {
    await click('.task-topbar [aria-label="聊天选项"]');
    await click('.workspace-chat-header-menu [data-action="chat-tools"]');
    await click('.workspace-chat-header-submenu [data-action="model-dialog"]');
  } else {
    await click(direct);
  }
  await click('[role="tab"][aria-controls$="-panel-routing"]');
  await wait(() => page.evaluate('Boolean(document.querySelector(".model-connection-dialog[open] #architecture-main")?.getClientRects().length)'), 'Visible model route settings');
}

async function launch() {
  const port = await freePort();
  app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--scodex-profile=' + profile, '--disable-gpu', '--no-proxy-server'], {
    cwd: path.dirname(executable), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, APPDATA: path.join(fixture, 'appdata'), LOCALAPPDATA: path.join(fixture, 'localappdata'), SCODEX_HOME: home, SCODEX_REFERENCE_HOME: reference, SCODEX_REFERENCE_AGENTS_HOME: agents },
  });
  app.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
  const target = await wait(async () => {
    if (app.exitCode !== null) throw Error('候选程序提前退出：' + app.exitCode + (stderr ? '\n' + stderr : ''));
    return (await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json())).find(item => item.type === 'page' && item.url.startsWith('file:'));
  }, 'Candidate renderer', 60000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  page = connect(socket);
  await wait(() => page.evaluate('Boolean(window.scodex && document.querySelector("[aria-label=输入工作内容]"))'), 'Candidate renderer ready', 60000);
  const state = await page.evaluate('window.scodex.getAppState().then(({version,userDataPath}) => ({version,userDataPath}))');
  assert.equal(state.version, version);
  assert.equal(path.resolve(state.userDataPath), profile);
  await page.evaluate('window.contextEvents = []; window.scodex.onChatEvent(event => {'
    + ' if (["request-metrics","context-compacted","complete","error","cancelled"].includes(event.type)) window.contextEvents.push(event); });');

}

async function main() {
  assert.equal(process.platform, 'win32');
  await fs.mkdir(output, { recursive: true });
  for (const directory of [profile, home, workspace, reference, agents]) await fs.mkdir(directory, { recursive: true });
  const model = 'gpt-6.2-sol', now = new Date().toISOString();
  const oldHistory = Array.from({ length: 8 }, (_, i) => [
    { id: 'request-' + i, role: 'user', content: '历史范围 ' + i + '：只统计已签收记录，来源 qa-evidence.txt。' },
    { id: 'reply-' + i, role: 'assistant', content: '历史长记录样本 ' + i + '\n' + '史'.repeat(191100) },
  ]).flat();
  await write(historyPath, { version: 2, activeId: longChatId, conversations: [
    { id: longChatId, title: '超长会话模拟', projectId: 'context-fixture', createdAt: now, updatedAt: now,
      mode: 'answer', modelMode: 'main', model, messages: oldHistory },
  ] });
  await write(path.join(profile, 'settings.json'), {
    workspaceRoot: workspace,
    projects: [{ id: 'context-fixture', name: '上下文面板验收', path: workspace }],
    activeProjectId: 'context-fixture',
    preferences: { contextAccess: 'full', trayEnabled: false, browserPanelOpen: false, closeConfirmation: 'never', themeMode: 'light' },
  });
  await write(path.join(home, 'codex-settings.json'), {
    sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true,
    networkDomains: ['127.0.0.1'], workspaceDependencies: false,
  });

  server = http.createServer(async (request, response) => {
    try {
      if (request.method === 'GET') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(json({ data: [{ id: model }] }));
        return;
      }
      request.setEncoding('utf8');
      let raw = '';
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw);
      const summary = String(body.messages[0]?.content).startsWith('你负责为同一任务生成紧凑的交接摘要。');
      const latest = body.messages.at(-1)?.content;
      report.requests.push({ kind: summary ? 'summary' : 'task', path: request.url, model: body.model,
        tools: (body.tools || []).map(tool => tool.function.name), inputTokens: estimateContextInput(body.messages, body.tools),
        outputTokens: body.max_tokens, receivedSummary: body.messages.some(message => String(message.content).startsWith('此前对话的压缩摘要')),
        ...(!summary && { latest, receivedRawHistory: body.messages.some(message => String(message.content).includes('史'.repeat(1000))) }) });
      const content = summary ? '继续核对历史记录，只统计已签收项，来源 qa-evidence.txt，保留既有范围。'
        : latest === continuePrompt ? 'SCODEX_CONTEXT_LONG_OK'
        : latest === restartPrompt ? 'SCODEX_CONTEXT_RESUMED_OK' : 'SCODEX_CONTEXT_OK';
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(json({ id: 'context-fixture-response', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] }));
    } catch (error) {
      report.fixtureError = error.message;
      if (!response.headersSent) response.writeHead(500);
      response.end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}/v1`;

  await launch();
  await page.evaluate('window.scodex.saveModelConnection(' + json({
    name: '上下文回环模型', baseUrl: endpoint, apiKey: 'context-fixture-key', model, models: [model], contextWindowTokens: 272000,
    apiProtocol: 'chat', toolProtocol: 'auto', reasoningEffort: '', retryLimit: 0, maxOutputTokens: 512, advisorEnabled: false,
  }) + ')');
  await quit();
  await launch();

  const executionOptions = '.composer-execution-options > summary';
  await click(executionOptions);
  const routes = await page.evaluate('Array.from(document.querySelector(".composer-architecture").options, option => ({value:option.value,label:option.textContent.trim()}))');
  const architectureOptions = [
    { value: 'current', label: '现有 App Server 路线' },
    { value: 'app-server', label: 'Scodex App Server' },
    { value: 'decoder-only', label: 'Decoder-Only' },
    { value: 'encoder-decoder', label: 'Encoder-Decoder' },
  ];
  assert.deepEqual(routes, [
    { value: 'auto', label: '自动选路' }, { value: 'configured', label: '按模型配置' }, ...architectureOptions,
  ]);
  await openSettings();
  const settingsRoutes = await page.evaluate('Array.from(document.querySelector("#architecture-main").options, option => ({value:option.value,label:option.textContent.trim()}))');
  assert.deepEqual(settingsRoutes, architectureOptions);
  await setValue('#architecture-main', 'decoder-only');
  assert.equal(await page.evaluate('document.querySelector("#architecture-main").value'), 'decoder-only');
  await click('.model-connection-dialog .model-save-button');
  await wait(() => page.evaluate('window.scodex.getModelConnection().then(c => c.modelArchitectures?.main?.type === "decoder-only")'), 'Saved Decoder-Only settings');
  await click('[aria-label="关闭模型与连接"]');
  record('对话和设置路线入口显示相同的四项标签及顺序', { routes, settingsRoutes });

  await click('[aria-label="主页"]');
  await click('.reference-new-chat');
  await wait(() => page.evaluate('document.querySelector(".composer-model-button")?.value === ' + json(model)), 'Configured chat model');
  await click(executionOptions);
  await setValue('.composer-architecture', 'configured');
  await click(executionOptions);
  const first = await send('请解释这段内容，并保留当前对话上下文。', 'SCODEX_CONTEXT_OK');
  assert.deepEqual(first.requests.map(request => request.kind), ['task']);
  for (const field of ['configuredRoute', 'executionRoute', 'architecture']) assert.equal(first.usage[field], 'decoder-only');
  assert.ok(first.usage.toolCount > 0);
  assert.equal(first.usage.reservedOutputTokens, 512);
  const short = await panel();
  for (const label of ['消息', '工具目录', '输出预留', 'Decoder-Only', '启用 core']) assert.ok(short.text.includes(label), short.text);
  assert.equal(short.overflow, false);
  record('按模型配置发送并核对请求预算与路线', { usage: first.usage, panel: short.text });

  await selectLongChat();
  const rawEstimate = estimateContextInput(oldHistory);
  assert.ok(rawEstimate > 1500000);
  const long = await send(continuePrompt, 'SCODEX_CONTEXT_LONG_OK');
  assert.ok(long.events.some(event => event.type === 'context-compacted' && event.mode === 'auto'));
  const task = long.requests.at(-1);
  assert.equal(task.latest, continuePrompt);
  assert.ok(task.receivedSummary);
  assert.equal(task.receivedRawHistory, false);
  assert.ok(task.inputTokens + task.outputTokens <= 272000);
  assert.deepEqual(long.chat.messages.slice(0, oldHistory.length).map(({ id, role, content }) => ({ id, role, content })), oldHistory);
  const checkpoint = long.message.contextCheckpoint;
  assert.ok(checkpoint);
  const before = await panel();
  assert.match(before.text, /已自动压缩历史/);
  record('超过 150 万估算 tokens 的历史压缩后发送短消息', { rawEstimate, usage: long.usage, checkpointThrough: checkpoint.throughId,
    summaryRequests: long.requests.filter(item => item.kind === 'summary').length, originalMessages: oldHistory.length });

  const count = report.requests.length;
  await quit();
  await launch();
  await selectLongChat();
  await openSettings();
  assert.equal(await page.evaluate('document.querySelector("#architecture-main").value'), 'decoder-only');
  await click('[aria-label="关闭模型与连接"]');
  const reopened = (await savedHistory()).find(chat => chat.id === longChatId).messages.at(-1);
  assert.deepEqual(reopened.contextUsage, long.usage);
  assert.deepEqual(reopened.contextCheckpoint, checkpoint);
  assert.equal((await panel()).text, before.text);
  assert.equal(report.requests.length, count);
  const resumed = await send(restartPrompt, 'SCODEX_CONTEXT_RESUMED_OK');
  assert.deepEqual(resumed.requests.map(request => request.kind), ['task']);
  assert.equal(resumed.requests[0].receivedRawHistory, false);
  assert.ok(resumed.requests[0].receivedSummary);
  assert.equal(report.fixtureError, undefined);
  record('重启后预算、路线和摘要一致且不自动重发', { restored: reopened.contextUsage, continued: resumed.usage, restartedRequests: 0, followUpRequests: 1 });

  const screenshot = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await fs.writeFile(path.join(output, 'context-budget-ui.png'), Buffer.from(screenshot.data, 'base64'), { flag: 'wx' });
  report.screenshot = path.join(output, 'context-budget-ui.png');
  report.status = 'passed';
}

async function close() {
  try {
    await quit();
  } catch (error) {
    report.status = 'failed';
    report.exitError = error.message;
    process.exitCode = 1;
  } finally {
    socket?.close();
    if (app?.exitCode === null && app.signalCode === null) app.kill();
    if (server) await new Promise(resolve => server.close(resolve));
    try {
      const resolved = await fs.realpath(fixture);
      const parent = await fs.realpath(tempRoot);
      assert.equal(path.dirname(resolved).toLowerCase(), parent.toLowerCase());
      assert.match(path.basename(resolved), /^scodex-context-budget-[a-f0-9-]{36}$/);
      await fs.rm(resolved, { recursive: true });
      await assert.rejects(fs.stat(fixture), { code: 'ENOENT' });
      report.temporaryProfileRemoved = true;
    } catch (error) {
      report.cleanupError = error.message;
    }
    report.finishedAt = new Date().toISOString();
    await fs.writeFile(path.join(output, 'context-budget-ui.json'), json(report, null, 2) + '\n', { flag: 'wx' });
  }
}

main().catch(error => {
  report.status = 'failed';
  report.error = error.stack || String(error);
  console.error(report.error);
  process.exitCode = 1;
}).finally(close).catch(error => { console.error(error); process.exitCode = 1; });
