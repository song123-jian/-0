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
let rendererServer;
let stderr = '';

const { estimateContextInput } = require('../electron/context-compression.cjs');
const historyPath = path.join(profile, 'conversations.json');
const longChatId = 'large-context-fixture';
const receiptMode = process.env.SCODEX_CONTEXT_SCOPE === 'receipt';
const sourceRenderer = process.env.SCODEX_CONTEXT_SOURCE_RENDERER;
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


async function serveBuiltRenderer() {
  const directory = path.resolve(sourceRenderer);
  await fs.access(path.join(directory, 'index.html'));
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
  rendererServer = http.createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      const target = path.resolve(directory, '.' + (pathname === '/' ? '/index.html' : pathname));
      const relative = path.relative(directory, target);
      if (relative.startsWith('..') || path.isAbsolute(relative)) { res.writeHead(404).end(); return; }
      const data = await fs.readFile(target);
      res.writeHead(200, { 'content-type': types[path.extname(target)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(data);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((resolve, reject) => {
    rendererServer.once('error', reject);
    rendererServer.listen(4178, '127.0.0.1', resolve);
  });
}

async function launch() {
  const port = await freePort();
  app = spawn(executable, [...(sourceRenderer ? [root] : []), '--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--scodex-profile=' + profile, '--disable-gpu', '--no-proxy-server'], {
    cwd: path.dirname(executable), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, APPDATA: path.join(fixture, 'appdata'), LOCALAPPDATA: path.join(fixture, 'localappdata'), SCODEX_HOME: home, SCODEX_REFERENCE_HOME: reference, SCODEX_REFERENCE_AGENTS_HOME: agents },
  });
  app.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
  const target = await wait(async () => {
    if (app.exitCode !== null) throw Error('候选程序提前退出：' + app.exitCode + (stderr ? '\n' + stderr : ''));
    return (await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json())).find(item => item.type === 'page' && item.url.startsWith(sourceRenderer ? 'http://127.0.0.1:4178/' : 'file:'));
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
    + ' if (["context-budget","request-metrics","context-compacting","context-compacted","context-compaction-failed","operation","complete","error","cancelled"].includes(event.type)) window.contextEvents.push(event); });');

}


async function receiptChecks() {
  const model = 'gpt-6.2-sol', now = new Date().toISOString();
  const ids = ['receipt-ok', 'receipt-fail', 'receipt-stop', 'receipt-resume', 'receipt-preflight', 'receipt-blocked'];
  const prompts = { 'receipt-ok': 'RECEIPT_OK 继续核对本轮输入和附件。', 'receipt-fail': 'RECEIPT_FAIL 继续核对资料。',
    'receipt-stop': 'RECEIPT_STOP 继续核对任务。', 'receipt-resume': 'RECEIPT_RESUME 继续核对原任务。',
    'receipt-preflight': 'RECEIPT_PREFLIGHT 请核对这条新要求。', 'receipt-blocked': 'RECEIPT_BLOCKED 请阅读以下内容。' };
  const replies = { 'receipt-ok': '自动摘要测试第一轮完成。', 'receipt-fail': '摘要失败后原任务仍已完成。',
    'receipt-stop': '将进入可取消的摘要阶段。', 'receipt-resume': '断点接续已经完成。',
    'receipt-preflight': '发送前已经整理旧历史。' };
  const reopenText = '收到摘要后重开，继续使用同一份历史。', reopenReply = '重开后已使用摘要。';
  const fixtureSummary = '历史中已经确认输入口径。保留附件和当前任务完整正文。继续核对 D:/fixture/record.txt。';
  const attachment = path.join(workspace, 'current-material.txt');
  const material = 'CURRENT_MATERIAL_42 本轮材料';
  await write(attachment, material);
  const seeded = ids.map(id => {
    const turns = id === 'receipt-ok' ? 8 : id === 'receipt-preflight' ? 13 : ['receipt-resume', 'receipt-blocked'].includes(id) ? 0 : 3;
    const messages = Array.from({ length: turns }, (_, i) => [
      { id: id + '-user-' + i, role: 'user', content: '旧需求 ' + i + '。' },
      { id: id + '-answer-' + i, role: 'assistant', content: 'HISTORICAL_RAW_' + id + '\n' + '史'.repeat(['receipt-ok', 'receipt-preflight'].includes(id) ? 63_750 : 8_400) },
    ]).flat();
    return { id, title: id + ' 隔离测试', projectId: 'context-fixture', createdAt: now, updatedAt: now,
      mode: 'answer', modelMode: 'main', model, messages };
  });
  await write(historyPath, { version: 2, activeId: ids[0], conversations: seeded });
  await write(path.join(profile, 'settings.json'), { workspaceRoot: workspace, activeProjectId: 'context-fixture',
    projects: [{ id: 'context-fixture', name: '上下文面板验收', path: workspace }],
    preferences: { contextAccess: 'full', trayEnabled: false, browserPanelOpen: false, closeConfirmation: 'never', themeMode: 'light', showContextWindowUsage: true } });
  await write(path.join(home, 'codex-settings.json'), { sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true,
    networkDomains: ['127.0.0.1'], workspaceDependencies: false });

  let stage, releaseFirst, stopResponse, resumeResponse, resumeReleased = false;
  server = http.createServer(async (request, response) => {
    try {
      if (request.method === 'GET') { response.writeHead(200, { 'content-type': 'application/json' }).end(json({ data: [{ id: model }] })); return; }
      let raw = '';
      request.setEncoding('utf8');
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw);
      const isSummary = String(body.messages[0]?.content).startsWith('你负责为同一任务生成紧凑的交接摘要。');
      const wire = json(body.messages), latest = body.messages.at(-1)?.content;
      const inputTokens = estimateContextInput(body.messages, body.tools);
      const result = { kind: isSummary ? 'summary' : 'task', model: body.model, inputTokens, outputTokens: body.max_tokens,
        tools: (body.tools || []).map(item => item.function.name), hasRaw: wire.includes('HISTORICAL_RAW'), includesMaterial: wire.includes(material),
        hasSummary: wire.includes(fixtureSummary), sourceStage: stage };
      report.requests.push(result);
      const reply = (content, reported = inputTokens) => response.writeHead(200, { 'content-type': 'application/json' }).end(json({
        choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: reported, completion_tokens: 8, total_tokens: reported + 8, prompt_tokens_details: { cached_tokens: 7 } },
      }));
      if (isSummary) {
        assert.ok(inputTokens + body.max_tokens <= 24_000);
        assert.ok(body.max_tokens <= 1024);
        assert.equal(result.includesMaterial, false);
        if (stage === 'receipt-fail') { response.writeHead(503).end(json({ error: { message: 'isolated summary failure' } })); return; }
        if (stage === 'receipt-stop') {
          stopResponse = response;
          response.once('close', () => { stopResponse = null; });
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          response.flushHeaders();
          return;
        }
        if (stage === 'receipt-ok' && !releaseFirst) { releaseFirst = () => reply(fixtureSummary); return; }
        reply(fixtureSummary);
        return;
      }
      if (latest === reopenText) { stage = 'reopen'; reply(reopenReply); return; }
      const matched = ids.find(id => wire.includes(prompts[id]));
      stage = matched || stage;
      if (stage === 'receipt-resume' && !resumeReleased) {
        resumeResponse = response;
        response.once('close', () => { resumeResponse = null; });
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write('data: ' + json({ choices: [{ delta: { content: '断点前已经收到这一行。' }, finish_reason: null }] }) + '\n\n');
        return;
      }
      reply(replies[stage] || '服务可用。', ids.slice(0, 3).includes(stage) ? 833_040 : inputTokens);
    } catch (error) {
      report.fixtureError = error.message;
      if (!response.headersSent) response.writeHead(500);
      response.end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1';
  await launch();
  await page.evaluate('window.scodex.saveModelConnection(' + json({ name: '隔离回环', baseUrl: endpoint, apiKey: 'isolated-fixture',
    model, models: [model], contextWindowTokens: 1_050_000, maxOutputTokens: 128_000, apiProtocol: 'chat', toolProtocol: 'native',
    reasoningEffort: '', retryLimit: 0, advisorEnabled: false }) + ')');
  await quit(); await launch();
  report.entry = { type: sourceRenderer ? 'source Electron and isolated renderer build' : 'packaged Electron', renderer: sourceRenderer, profile };

  const switchChat = async id => {
    const selector = '[data-chat-id=' + json(id) + ']';
    await click(selector);
    await wait(() => page.evaluate('document.querySelector(' + json(selector) + ')?.getAttribute("aria-current")==="true"'), 'Selected ' + id);
  };
  const chat = async id => (await savedHistory()).find(item => item.id === id);
  const settled = async (start, type) => wait(async () => {
    const events = await page.evaluate('window.contextEvents.slice(' + start + ')');
    const terminal = events.find(event => ['complete', 'error', 'cancelled'].includes(event.type));
    if (!terminal) return false;
    assert.equal(terminal.type, type, terminal.message);
    return events;
  }, type + ' turn', 120000);
  const start = async text => {
    const events = await page.evaluate('window.contextEvents.length');
    await setValue(promptSelector, text);
    await click('[aria-label="发送消息"]');
    return events;
  };
  const historyUnchanged = async id => {
    const original = seeded.find(item => item.id === id).messages;
    assert.deepEqual((await chat(id)).messages.slice(0, original.length).map(({ id, role, content }) => ({ id, role, content })), original);
  };

  await switchChat(ids[0]);
  const initialRequests = report.requests.length;
  const initialTurns = (await chat(ids[0])).messages.length;
  await setValue(promptSelector, '/compact');
  assert.equal(await page.evaluate('Array.from(document.querySelectorAll(".composer-command-list [role=option]")).some(e=>e.textContent.includes("/compact"))'), false);
  await click('[aria-label="发送消息"]');
  await wait(() => page.evaluate('document.body.innerText.includes("聊天上下文会自动压缩。")'), 'Removed command notice');
  assert.match(await page.evaluate('window.scodex.sendMessage({compactOnly:true}).then(()=>"allowed", e=>e.message)'), /自动压缩/);
  assert.equal(await page.evaluate('document.querySelector(' + json(promptSelector) + ').value'), '/compact');
  assert.equal(report.requests.length, initialRequests);
  assert.equal((await chat(ids[0])).messages.length, initialTurns);
  record('手动压缩入口移除并保留草稿和聊天', { conversationRequests: 0, rejectedLegacyIpc: true });

  await setValue(promptSelector, prompts[ids[0]]);
  const { root: dom } = await page.command('DOM.getDocument');
  const { nodeId } = await page.command('DOM.querySelector', { nodeId: dom.nodeId, selector: '[aria-label="选择聊天附件"]' });
  await page.command('DOM.setFileInputFiles', { files: [attachment], nodeId });
  const draft = await wait(() => page.evaluate('(() => { const t=document.querySelector(".composer-draft-budget")?.textContent; return t?.includes("附件 1 项未计入") && t.includes("草稿约") && t; })()'), 'Draft and attachment estimate');
  assert.equal(await page.evaluate('Boolean(document.getElementById(document.querySelector(' + json(promptSelector) + ').getAttribute("aria-describedby")))'), true);
  assert.equal(report.requests.length, initialRequests);
  record('输入区显示文字估算和未计入的附件', { draft });

  const receiptStart = await start(prompts[ids[0]]);
  await wait(() => releaseFirst, 'Same-request usage triggered automatic summary');
  const live = await panel();
  assert.match(live.text, /正在自动压缩/);
  assert.match(live.text, /第 1 \/ \d+ 批/);
  assert.ok(live.text.includes('833,040'));
  const liveState = await page.evaluate('document.querySelector(".context-compaction-status").dataset.state');
  assert.equal(liveState, 'running');
  releaseFirst();
  const receipt = await settled(receiptStart, 'complete');
  const saved = await wait(async () => {
    const answer = (await chat(ids[0])).messages.at(-1);
    return answer.content === replies[ids[0]] && answer.contextCheckpoint && answer;
  }, 'Bound history checkpoint saved');
  assert.equal(saved.contextUsage.reportedInputTokens, 833_040);
  assert.equal(saved.contextUsage.autoCompactTokens, 829_500);
  assert.equal(saved.contextUsage.reservedOutputTokens, 128_000);
  assert.ok(saved.contextUsage.sentTokens < 829_500);
  assert.ok(saved.contextUsage.breakdown.tokens.systemPrompt > 0);
  assert.equal(Object.values(saved.contextUsage.breakdown.tokens).reduce((a,b)=>a+b), saved.contextUsage.sentTokens);
  assert.ok(report.requests.slice(initialRequests).find(item => item.kind === 'task').includesMaterial, 'Current material reaches the main request');
  const compacted = receipt.find(item => item.type === 'context-compacted');
  const batches = receipt.filter(item => item.type === 'context-compacting');
  assert.ok(compacted.afterTokens < compacted.beforeTokens);
  assert.ok(batches.length > 20);
  assert.equal(batches.at(-1).completed + 1, batches.at(-1).totalBatches);
  await historyUnchanged(ids[0]);
  record('本地估算低于阈值，服务回报跨阈值后分批并保存摘要', { usage: saved.contextUsage, batches: batches.length,
    beforeTokens: compacted.beforeTokens, afterTokens: compacted.afterTokens, checkpoint: saved.contextCheckpoint.throughId });

  const mainPanel = await panel();
  const order = await page.evaluate('[...document.querySelectorAll(".context-budget-grid dt")].map(x=>x.textContent)');
  assert.deepEqual(order, ['输出预留', '上下文压缩额度']);
  assert.ok(mainPanel.text.includes('上下文已自动压缩'));
  assert.ok(mainPanel.text.includes('服务回报'));
  assert.ok(mainPanel.text.includes('833,040') && mainPanel.text.includes('829,500'));
  assert.equal(await page.evaluate('document.querySelectorAll(".context-disclosure[open]").length'), 0);
  await click('.context-disclosure[aria-label="请求上下文分类"] > summary');
  await click('.context-disclosure[aria-label="近 24 小时服务统计"] > summary');
  await wait(() => page.evaluate('document.querySelector(".context-cache-rate")?.innerText.includes("缓存命中率")'), 'Open usage statistics');
  assert.ok((await panel()).text.includes('系统提示词'));
  assert.ok((await panel()).text.includes('未归因'));
  await click('[aria-label="刷新服务统计"]');
  await wait(() => page.evaluate('!document.querySelector("[aria-label=刷新服务统计]").disabled'), 'Statistics refreshed');
  await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  assert.equal(await page.evaluate('document.activeElement.matches(".conversation-context > summary") && !document.querySelector(".conversation-context").open'), true);
  record('面板预算、来源、统计折叠和键盘关闭', { order, refreshCompleted: true, focusRestored: true });

  const beforeRestart = report.requests.length;
  await quit(); await launch(); await switchChat(ids[0]);
  assert.equal(report.requests.length, beforeRestart);
  const restored = (await chat(ids[0])).messages.at(-1);
  assert.deepEqual(restored.contextCheckpoint, saved.contextCheckpoint);
  assert.deepEqual(restored.contextUsage, saved.contextUsage);
  const resumed = await send(reopenText, reopenReply);
  assert.equal(resumed.requests.length, 1);
  assert.ok(resumed.requests[0].hasSummary && !resumed.requests[0].hasRaw);
  assert.ok(resumed.usage.sentTokens < saved.contextUsage.sentTokens);
  await historyUnchanged(ids[0]);
  record('重开后复用摘要且不重发已覆盖历史', { originalInput: saved.contextUsage.sentTokens, nextInput: resumed.usage.sentTokens, restartedRequests: 0 });

  await switchChat(ids[1]);
  const failed = await send(prompts[ids[1]], replies[ids[1]]);
  assert.ok(failed.events.some(event => event.type === 'context-compaction-failed' && event.httpStatus === 503));
  assert.equal(failed.message.contextCheckpoint, undefined);
  await historyUnchanged(ids[1]);
  const alert = (await panel()).text;
  assert.match(alert, /上下文压缩失败/);
  assert.match(alert, /HTTP 503/);
  record('摘要失败可见，原聊天保留且已完成主请求不重发', { failedSummaryRequests: failed.requests.filter(item => item.kind === 'summary').length });

  await switchChat(ids[2]);
  const stopStart = await start(prompts[ids[2]]);
  await wait(() => stopResponse, 'Summary stream received headers');
  assert.match((await panel()).text, /正在自动压缩/);
  await click('[aria-label="停止生成"]');
  const stopped = await settled(stopStart, 'cancelled');
  assert.ok(!stopped.some(event => event.type === 'context-compacted'));
  await wait(() => !stopResponse, 'Cancelled summary connection closed');
  const stoppedAnswer = await wait(async () => {
    const answer = (await chat(ids[2])).messages.at(-1);
    return answer?.cancelled && answer.operations?.some(op => op.name === 'context_compaction' && op.status === 'cancelled') && answer;
  }, 'Cancelled compaction saved');
  assert.equal(stoppedAnswer.contextCheckpoint, undefined);
  await historyUnchanged(ids[2]);
  assert.match((await panel()).text, /上下文压缩已停止/);
  record('取消后连接关闭，聊天不变且没有写入摘要', { connectionClosed: true, noCheckpoint: true });

  await switchChat(ids[3]);
  const interrupted = await start(prompts[ids[3]]);
  await wait(() => resumeResponse && page.evaluate('document.body.innerText.includes("断点前已经收到这一行。")'), 'Resumable stream visible');
  await click('[aria-label="停止生成"]');
  await settled(interrupted, 'cancelled');
  await wait(() => !resumeResponse, 'Interrupted response closed');
  resumeReleased = true;
  const resumeStart = await page.evaluate('window.contextEvents.length');
  await click('.continue-message');
  const resumeEvents = await settled(resumeStart, 'complete');
  const continued = await wait(async () => {
    const answer = (await chat(ids[3])).messages.at(-1);
    return answer.content.endsWith(replies[ids[3]]) && answer.contextUsage && answer;
  }, 'Continuation classification persisted');
  assert.ok(resumeEvents.some(event => event.type === 'operation' && event.operation?.name === 'task_resume'
    && event.operation.detail.includes('已恢复原任务的工具结果和未完成上下文')), 'Used durable continuation');
  assert.ok(continued.contextUsage.breakdown.tokens.systemPrompt > 0);
  assert.equal(Object.values(continued.contextUsage.breakdown.tokens).reduce((a,b)=>a+b), continued.contextUsage.sentTokens);
  record('真实断点接续的系统提示词仍有来源归类', { systemPrompt: continued.contextUsage.breakdown.tokens.systemPrompt });

  await switchChat('receipt-preflight');
  const preflight = await send(prompts['receipt-preflight'], replies['receipt-preflight']);
  assert.ok(preflight.requests[0].kind === 'summary');
  assert.equal(preflight.requests.filter(item => item.kind === 'task').length, 1);
  assert.equal(preflight.requests.at(-1).hasRaw, false);
  assert.equal(preflight.requests.at(-1).hasSummary, true);
  const reduced = preflight.events.find(event => event.type === 'context-compacted');
  assert.ok(reduced.beforeInputTokens > 829_500 && reduced.afterInputTokens <= 829_500);
  assert.ok(preflight.message.contextCheckpoint);
  await historyUnchanged('receipt-preflight');
  record('已超输入预算的旧历史先压缩，随后主请求只发送一次', { before: reduced.beforeInputTokens,
    mainInputTokens: preflight.usage.sentTokens, checkpoint: preflight.message.contextCheckpoint.throughId, mainRequests: 1 });

  await switchChat('receipt-blocked');
  const sentBeforeBlocked = report.requests.length;
  const protectedText = prompts['receipt-blocked'] + '资料'.repeat(415_000);
  const blockedStart = await start(protectedText);
  const blockedEvents = await settled(blockedStart, 'error');
  assert.equal(report.requests.length, sentBeforeBlocked);
  const blockedReceipt = blockedEvents.findLast(event => event.type === 'context-budget');
  assert.equal(blockedReceipt.requestResult, 'not-sent');
  assert.ok(!blockedEvents.some(event => event.type === 'request-metrics' || event.type === 'context-compacting'));
  const blockedChat = await wait(async () => {
    const conversation = await chat('receipt-blocked');
    return conversation.messages.at(-1)?.contextUsage?.overBudget && conversation;
  }, 'Blocked input saved');
  assert.equal(blockedChat.messages.at(-2).content === protectedText, true, 'Input preserved');
  const blockedAnswer = blockedChat.messages.at(-1);
  const blockedBudget = blockedAnswer.contextUsage;
  const compare = ['sentTokens', 'capacityTokens', 'overByTokens', 'reservedOutputTokens', 'windowTokens'];
  const fmt = n => n.toLocaleString('zh-CN');
  const countLabel = fmt(blockedBudget.sentTokens) + ' / ' + fmt(blockedBudget.capacityTokens) + ' tokens';
  const excess = '超出 ' + fmt(blockedBudget.overByTokens) + ' tokens';
  assert.ok(blockedBudget.overByTokens > 0);
  assert.equal(blockedBudget.capacityTokens, 829_500);
  assert.equal(blockedBudget.reservedOutputTokens, 128_000);
  assert.equal(blockedReceipt.callId, blockedBudget.callId);
  for (const field of compare) assert.equal(blockedBudget[field], blockedReceipt.contextCompression[field]);
  assert.ok(blockedAnswer.error.includes(countLabel) && blockedAnswer.error.includes(excess));
  const verifyBlockedPanel = async () => {
    await panel();
    const visible = await page.evaluate('(() => { const budget=document.querySelector(".context-estimate"), notice=document.querySelector(".context-budget-warning"); return {count:budget?.textContent, warning:notice?.textContent, rendered: Boolean(budget?.getClientRects().length && notice?.getClientRects().length)}; })()');
    assert.equal(visible.rendered, true, json(visible));
    assert.equal(visible.count, countLabel);
    assert.ok(visible.warning.includes(excess));
  };
  await verifyBlockedPanel();
  const ledger = await page.evaluate('window.scodex.getModelUsage(' + json(blockedAnswer.id) + ')');
  assert.equal(ledger.requests, 0);
  assert.equal(ledger.cache.requests, 0);
  assert.equal(ledger.blockedContexts.length, 1);
  assert.equal(ledger.blockedContexts[0].callId, blockedReceipt.callId);
  for (const field of compare) assert.equal(ledger.blockedContexts[0].budget[field], blockedBudget[field]);
  assert.equal(blockedBudget.reportedInputTokens, undefined);
  const messageSelector = '[data-message-id=' + json(blockedAnswer.id) + ']';
  assert.ok((await page.evaluate('document.querySelector(' + json(messageSelector + ' .message-error') + ')?.textContent')).includes(countLabel));
  await click(messageSelector + ' .context-budget-record');
  const diagnostic = await wait(() => page.evaluate('document.querySelector(".model-blocked-contexts[open]")?.textContent'), 'Blocked request log from the visible error');
  assert.ok(diagnostic.includes(countLabel) && diagnostic.includes(excess));
  await click('[aria-label="关闭模型与连接"]');
  await quit(); await launch(); await switchChat('receipt-blocked');
  assert.deepEqual((await chat('receipt-blocked')).messages.at(-1).contextUsage, blockedBudget);
  await verifyBlockedPanel();
  assert.equal(report.requests.length, sentBeforeBlocked);
  record('受保护内容超限时面板、错误、日志和重开数据一致，主请求零发送', { countLabel, excess, budget: blockedBudget, mainRequests: 0 });

  await switchChat(ids[0]);
  const fit = async () => {
    await panel();
    await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    return page.evaluate('(() => { const e = document.querySelector(".context-summary"), r = e.getBoundingClientRect(); return { viewport: [innerWidth,innerHeight], box: [r.left,r.top,r.right,r.bottom], placement: e.dataset.placement, scrollable: e.scrollHeight>e.clientHeight, fits: r.left>=0 && r.top>=0 && r.right<=innerWidth && r.bottom<=innerHeight && e.scrollWidth<=e.clientWidth+1 }; })()');
  };
  const desktop = await fit();
  assert.equal(desktop.fits, true, json(desktop));
  await page.command('Emulation.setDeviceMetricsOverride', { width: 520, height: 690, deviceScaleFactor: 1, mobile: false });
  const narrow = await fit();
  assert.equal(narrow.fits, true, json(narrow));
  await page.command('Emulation.clearDeviceMetricsOverride');
  const zoomFactor = await page.evaluate('(async () => { await window.scodex.runWindowCommand("zoom-reset"); await window.scodex.runWindowCommand("zoom-in"); return window.scodex.runWindowCommand("zoom-in"); })()');
  assert.equal(zoomFactor, 1.2);
  await wait(() => page.evaluate('innerWidth'), 'Scaled renderer', 5000);
  const zoom = await fit();
  assert.equal(zoom.fits, true, json(zoom));
  assert.ok(zoom.viewport[0] < desktop.viewport[0], json(zoom));
  assert.equal(await page.evaluate('window.scodex.runWindowCommand("zoom-reset")'), 1);
  assert.equal(report.fixtureError, undefined);
  record('预算面板在桌面、窄窗和实际程序缩放下可达', { desktop, narrow, zoom, zoomFactor });
  const screenshot = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await fs.writeFile(path.join(output, 'context-budget-ui.png'), Buffer.from(screenshot.data, 'base64'), { flag: 'wx' });
  report.screenshot = path.join(output, 'context-budget-ui.png');

  const beforeAppearance = report.requests.length;
  await page.evaluate('window.scodex.savePreferences({themeMode:"dark",fontSize:20})');
  await quit(); await launch(); await switchChat(ids[0]);
  await wait(() => page.evaluate('document.querySelector(".app-shell")?.dataset.theme === "dark"'), 'Dark theme persisted on reopen');
  await page.command('Emulation.setDeviceMetricsOverride', { width: 520, height: 620, deviceScaleFactor: 1, mobile: false });
  await setValue(promptSelector, '长中文草稿。资料仍然保留在输入框，未提交给模型。\n'.repeat(20));
  const darkLabel = await wait(() => page.evaluate('document.querySelector(".composer-draft-budget")?.innerText.includes("草稿约") && document.querySelector(".composer-draft-budget").innerText'), 'Long draft estimate in dark theme');
  const dark = await fit();
  assert.equal(dark.fits, true, json(dark));
  assert.equal(dark.scrollable, true, json(dark));
  await page.command('Emulation.setDeviceMetricsOverride', { width: 520, height: 480, deviceScaleFactor: 1, mobile: false });
  const short = await fit();
  assert.equal(short.fits, true, json(short));
  assert.equal(short.placement, 'below', json(short));
  await page.command('Emulation.setDeviceMetricsOverride', { width: 520, height: 620, deviceScaleFactor: 1, mobile: false });
  assert.equal((await fit()).fits, true);
  await click('.context-disclosure[aria-label="请求上下文分类"] > summary');
  assert.ok((await panel()).text.includes('系统提示词'));
  assert.equal(report.requests.length, beforeAppearance);
  record('深色窄窗下保留长中文草稿并可查看请求组成', { dark, short, draft: darkLabel, noRequests: true });
  report.status = 'passed';
}

async function main() {
  assert.equal(process.platform, 'win32');
  await fs.mkdir(output, { recursive: true });
  for (const directory of [profile, home, workspace, reference, agents]) await fs.mkdir(directory, { recursive: true });
  if (sourceRenderer) await serveBuiltRenderer();
  if (receiptMode) return receiptChecks();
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
    preferences: { contextAccess: 'full', trayEnabled: false, browserPanelOpen: false, closeConfirmation: 'never', themeMode: 'light', showContextWindowUsage: true },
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
    { value: 'current', label: '默认' },
    { value: 'app-server', label: '通用对话与办公' },
    { value: 'decoder-only', label: '代码与工具' },
    { value: 'encoder-decoder', label: '翻译与摘要' },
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
  for (const label of ['本地估算', '输出预留', '上下文压缩额度', '本次请求组成']) assert.ok(short.text.includes(label), short.text);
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
  assert.match(before.text, /上下文已自动压缩/);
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
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  if (rendererServer?.listening) { rendererServer.closeAllConnections(); await new Promise(resolve => rendererServer.close(resolve)); }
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
