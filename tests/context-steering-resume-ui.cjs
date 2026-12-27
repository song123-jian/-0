'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');
const { hashFile, identifyPackagedElectron } = require('./packaged-electron-evidence.cjs');
const { estimateContextInput } = require('../electron/context-compression.cjs');
const { SUMMARY_PROMPT } = require('../electron/context-compaction.cjs');

const [binary, output, version, asar, mode = 'loopback'] = process.argv.slice(2);
assert.ok(binary && output && version && /^[a-f0-9]{64}$/i.test(asar) && ['loopback', 'real'].includes(mode));
const real = mode === 'real';
const executable = path.resolve(binary), reportPath = path.resolve(output);
const expectedAsar = asar.toLowerCase();
const json = JSON.stringify;
const report = { status: 'running', version, executable, expectedAsar, mode, runs: [], checks: [], requests: [] };
const andReport = (name, data) => { report.checks.push({ name, ...data }); console.log('PASS ' + name); };
const composer = '[aria-label="输入工作内容"]';
const original = '请在隔离工作区创建文件 verified-once.txt，写入隔离验收 C245 的测试报告。创建后回读核对。';
const amend = '请补充要求 C245-S：回读报告并逐行确认。';
const plan = [
  { text: '核对本轮隔离输入', status: 'completed' },
  { text: '写出并回读隔离报告', status: 'in_progress' },
];
const added = { text: '逐行确认隔离报告', status: 'pending' };
const write = { path: 'verified-once.txt', content: '隔离验收报告 C245。\n', expected_hash: 'new' };
const partial = '已经收到补充，原来完成的写入仍保留。';
const final = '同一任务的隔离报告已回读，逐行确认完成。';
const keep = '已写入隔离报告，等待补充。';
const realMarker = 'C245-LARK-71';
const seedTime = new Date().toISOString();
const model = 'gpt-6.2-sol';
let fixture, profile, home, workspace, reference, agents, server, app, page;
let summaryOpened, summaryEndedAt, heldPrimary, heldSupplement, cutEmitted, phase = 'initial', steeringId, rollbackEntry;

const eventKinds = ['turn/started', 'turn/completed', 'context-compacting', 'context-compacted',
  'context-compaction-failed', 'context-compaction-deferred', 'context-budget', 'request-metrics',
  'steering-queued', 'steering-dispatching', 'steering-accepted', 'steering-deferred',
  'steering-rejected', 'steering-unknown', 'item/completed', 'turn-execution'];
const selector = label => '[aria-label=' + json(label) + ']';
const ev = (fn, ...args) => page.evaluate('(' + fn.toString() + ')(...' + json(args) + ')');
const events = () => page.evaluate('window.__contextSteerEvents');
const stored = async () => JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8')).conversations.find(c => c.id === 'context-steering-joint');
const checksum = text => createHash('sha256').update(text).digest('hex');
const absent = async name => assert.rejects(fs.stat(path.join(workspace, name)), { code: 'ENOENT' });
function frame(res, value) { res.write('data: ' + json(value) + '\n\n'); }
function delta(res, text) { frame(res, { choices: [{ delta: { content: text }, finish_reason: null }] }); }
function send(res, message, finish_reason = 'stop', usage) {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(json({ choices: [{ message, finish_reason }], ...(usage && { usage }) }));
}
function tool(res, id, name, args, usage) {
  send(res, { tool_calls: [{ id, type: 'function', function: { name, arguments: json(args) } }] }, 'tool_calls', usage);
}
function checkResult(messages, id) {
  const item = messages.find(message => message.role === 'tool' && message.tool_call_id === id);
  assert.ok(item, 'Missing paired result for ' + id);
  const result = JSON.parse(item.content);
  assert.equal(result.ok, true, id + ' did not succeed');
  return result;
}

async function handle(req, res) {
  try {
    const chunks = [];
    let length = 0;
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(req.method, 'POST');
    assert.equal(req.headers.authorization === 'Bearer joint-loopback-fixture', true);
    for await (const chunk of req) {
      length += chunk.length;
      assert.ok(length <= 3_000_000);
      chunks.push(chunk);
    }
    const { messages, model: selected, tools, max_tokens } = JSON.parse(Buffer.concat(chunks));
    const compact = messages[0]?.content === SUMMARY_PROMPT;
    const input = estimateContextInput(messages, tools);
    assert.equal(selected, model);
    const entry = { phase, kind: compact ? 'summary' : 'primary', input, output: max_tokens, at: Date.now() };
    report.requests.push(entry);
    if (compact) {
      assert.ok(input + max_tokens <= 24000);
      assert.ok(!json(messages).includes('C245-S'));
      if (phase === 'resume') return send(res, { content: '已核对隔离验收资料，原始记录继续保留。' });
      assert.ok(!summaryOpened, 'A stalled summary must not be replayed');
      summaryOpened = entry;
      res.once('close', () => { entry.closed = Date.now(); });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      delta(res, '旧历史已开始整理。');
      return;
    }
    assert.ok(input <= 829500 && max_tokens <= 128000);
    assert.ok(messages.some(item => typeof item.content === 'string' && item.content.includes('隔离验收 C245')));
    const content = messages.filter(item => item.role === 'user' && typeof item.content === 'string');
    const carried = content.filter(item => item.content.includes(amend));
    entry.supplementCopies = carried.length;
    const phaseRows = report.requests.filter(row => row.kind === 'primary' && row.phase === phase);
    const order = phaseRows.length;
    if (phase === 'initial') {
      if (order === 1) {
        entry.action = 'plan';
        return tool(res, 'c245-original-plan', 'update_plan', { steps: plan },
          { prompt_tokens: 833040, completion_tokens: 20, total_tokens: 833060 });
      }
      if (order === 2) {
        checkResult(messages, 'c245-original-plan');
        entry.action = 'write-once';
        return tool(res, 'c245-write-once', 'write_file', write);
      }
      checkResult(messages, 'c245-write-once');
      if (order === 3) {
        entry.action = 'wait-for-supplement';
        heldPrimary = entry;
        res.once('close', () => { entry.closed = Date.now(); });
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        delta(res, keep);
        return;
      }
      assert.equal(order, 4, 'One new request is expected after the supplement');
      assert.equal(carried.length, 1);
      steeringId = /本次补充编号 ([a-f0-9-]{36})/i.exec(carried[0].content)?.[1];
      assert.ok(steeringId);
      entry.action = 'supplement';
      const saved = (await stored()).messages.filter(message => message.steering?.id === steeringId);
      assert.equal(saved.length, 1, 'Supplement must already be durable before provider response');
      assert.equal(saved[0].content, amend);
      assert.ok(['queued', 'unknown'].includes(saved[0].steering.status));
      entry.durableBeforeHeaders = saved[0].steering.status;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.flushHeaders();
      frame(res, { choices: [{ delta: { role: 'assistant' } }] });
      heldSupplement = { entry, sendReceipt: () => delta(res, partial), interrupt: () => {
        frame(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c245-partial-write', type: 'function',
          function: { name: 'write_file', arguments: '{"path":"must-not-exist.txt",' } }] } }] });
        frame(res, { error: { type: 'server_error', message: 'Upstream connection reset by peer (HTTP/2 INTERNAL_ERROR). Content may be incomplete.' } });
        res.end();
        cutEmitted = true;
      } };
      return;
    }
    assert.equal(phase, 'resume');
    assert.equal(carried.length, 1);
    assert.match(carried[0].content, new RegExp(steeringId));
    checkResult(messages, 'c245-write-once');
    if (order === 1) {
      entry.action = 'restore-plan-and-apply-supplement';
      return tool(res, 'c245-apply-supplement', 'update_plan', { steps: [...plan, added],
        supplements: [{ id: steeringId, disposition: 'applied', step: added.text }] });
    }
    const receipt = checkResult(messages, 'c245-apply-supplement');
    assert.deepEqual(receipt.acknowledgedSupplements, [{ id: steeringId, status: 'applied' }]);
    if (order === 2) {
      entry.action = 'read-back';
      return tool(res, 'c245-read', 'read_file', { path: write.path });
    }
    assert.equal(checkResult(messages, 'c245-read').hash, checksum(write.content));
    if (order === 3) {
      entry.action = 'finish-plan';
      return tool(res, 'c245-plan-done', 'update_plan', { steps: [...plan, added].map(step => ({ ...step, status: 'completed' })) });
    }
    assert.equal(order, 4);
    entry.action = 'finish';
    return send(res, { content: final });
  } catch (error) {
    report.fixtureError = String(error.message).replace(/joint-loopback-fixture/g, '[redacted]');
    if (!res.headersSent) res.writeHead(400);
    res.end();
  }
}

async function click(css, count = 1) {
  await wait(() => ev((css, count) => {
    const el = document.querySelector(css);
    if (!el || el.disabled || !el.getClientRects().length) return false;
    el.scrollIntoView({ block: 'nearest' });
    for (let i = 0; i < count; i++) el.click();
    return true;
  }, css, count), 'Missing control ' + css);
}

async function submit(text, button = '发送消息') {
  await ev((css, text) => {
    const el = document.querySelector(css);
    if (!el) throw Error('No composer');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, composer, text);
  await click(selector(button));
}

async function launch() {
  const safe = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !/^(ELECTRON_|CODEX_|SCODEX_)|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|ACCESS_KEY|PRIVATE_KEY/i.test(key)));
  const tmp = path.join(fixture, 'tmp');
  const env = { ...safe, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: reference, SCODEX_REFERENCE_AGENTS_HOME: agents,
    APPDATA: path.join(fixture, 'appdata'), LOCALAPPDATA: path.join(fixture, 'localappdata'), TEMP: tmp, TMP: tmp };
  const kind = process.env.SCODEX_JOINT_ENTRY;
  if (kind) {
    rollbackEntry = require(process.env.SCODEX_JOINT_ENTRY_RUNTIME);
    app = await rollbackEntry.launchEntry({ kind, fixture, profile, workspace, home, reference, agents, index: report.runs.length + 1 });
    assert.equal(app.details.version, version);
    assert.equal(app.details.appAsarSha256, expectedAsar);
    page = app.page;
    report.runs.push(app.details);
  } else {
    const port = await freePort();
    const child = spawn(executable, ['--remote-debugging-port=' + port, '--remote-debugging-address=127.0.0.1',
      '--user-data-dir=' + profile, '--scodex-profile=' + profile, '--scodex-home=' + home,
      '--disable-gpu', ...(!real ? ['--no-proxy-server'] : [])], { env, cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore' });
    app = { child };
    const target = await wait(async () => {
      const response = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(2000) });
      return (await response.json()).find(item => item.type === 'page' && item.url.startsWith('file:'));
    }, 'Isolated renderer', 45000);
    assert.equal(new URL(target.webSocketDebuggerUrl).origin, 'ws://127.0.0.1:' + port);
    const ws = app.socket = new WebSocket(target.webSocketDebuggerUrl);
    await Promise.race([once(ws, 'open'), delay(5000, undefined, { ref: false }).then(() => { throw Error('CDP socket timeout'); })]);
    page = app.page = connect(ws);
    const info = await identifyPackagedElectron(port, child, executable, profile);
    assert.equal(info.asarSha256, expectedAsar);
    app.details = { ...info, normalExit: false };
    report.runs.push(app.details);
  }
  await wait(() => ev(composer => Boolean(window.scodex && document.querySelector(composer)), composer), 'Desktop composer');
  const state = await ev(async () => {
    const { version, userDataPath, workspaceRoot, codexConfigPath } = await window.scodex.getAppState();
    return { version, userDataPath, workspaceRoot, codexConfigPath };
  });
  assert.equal(state.version, version);
  for (const [a, b] of [[state.userDataPath, profile], [state.workspaceRoot, workspace], [path.dirname(state.codexConfigPath), home]]) {
    assert.equal((await fs.realpath(a)).toLowerCase(), (await fs.realpath(b)).toLowerCase());
  }
  await ev(kinds => {
    window.__contextSteerEvents = [];
    window.scodex.onChatItemEvent(e => {
      if (kinds.includes(e.type)) window.__contextSteerEvents.push(e);
    });
  }, eventKinds);
}

async function close() {
  if (!app) return;
  if (rollbackEntry) await rollbackEntry.closeEntry(app);
  else {
    await page?.evaluate('void window.scodex.quitApp()').catch(() => {});
    await wait(() => app.child.exitCode !== null || app.child.signalCode !== null, 'Isolated app exit', 30000);
    assert.equal(app.child.exitCode, 0);
    app.details.normalExit = true;
    app.socket?.close();
  }
  app = page = null;
}

async function settled(previous, expected) {
  const current = await wait(async () => {
    const rows = await events();
    const done = rows.slice(previous).find(e => e.type === 'turn/completed');
    return done && { done, rows };
  }, 'Terminal turn ' + expected, 150000);
  if (real && current.done.outcome !== expected) {
    const message = String(current.done.message || '');
    const classes = [['credentials',/API Key|凭据|解密|密钥/],['input-budget',/上下文容量|输入预算/],['model-settings',/模型设置|模型与连接|所选模型|模型通道/],
      ['network-permission',/网络访问|联网权限|域名/],['reasoning',/推理强度|回答深度/],['method',/输入.*无效|不能为空/],['provider',/模型服务|网络请求|模型未/]];
    const reason = classes.find(([,pattern])=>pattern.test(message))?.[0] || 'uncategorized';
    report.realTerminal = { outcome: current.done.outcome, reason, digest: checksum(message), http: message.match(/HTTP ([45][0-9]{2})/)?.[1],
      budgets: current.rows.filter(e => e.type === 'context-budget').map(e => ({ result:e.requestResult, sent:e.contextCompression?.sentTokens, budget:e.contextCompression?.capacityTokens })),
      requests: current.rows.filter(e => e.type === 'request-metrics').map(metrics) };
    throw Error('Configured model did not finish the isolated task');
  }
  assert.equal(current.done.outcome, expected, current.done.message);
  const msg = await wait(async () => {
    if (await ev(() => document.querySelector('[aria-label="停止生成"]') !== null)) return false;
    const chat = await stored();
    const reply = chat?.messages.find(item => item.id === current.done.requestId);
    return reply?.finishedAt && !reply.pending && (expected === 'error' ? reply.error : !reply.error) && { reply, chat };
  }, 'Saved terminal reply');
  return { ...current, ...msg };
}

function metrics(item) {
  const { callId, requestKind, httpStatus, status, failureStage, requestResult, retriesStarted, responseHeadersMs, firstTextMs, durationMs, serviceErrorCode,
    recoveryStopReason, contextCompression } = item;
  return { callId, requestKind, httpStatus, status, failureStage, requestResult, retriesStarted, responseHeadersMs, firstTextMs, durationMs,
    serviceErrorCode, recoveryStopReason, sent: contextCompression?.sentTokens, budget: contextCompression?.capacityTokens };
}

async function loopbackChecks() {
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1';
  await ev(config => window.scodex.saveModelConnection(config), { name: '隔离回环', baseUrl: endpoint, apiKey: 'joint-loopback-fixture',
    model, models: [model], contextWindowTokens: 1050000, maxOutputTokens: 128000, toolProtocol: 'native', apiProtocol: 'chat',
    reasoningEffort: '', autoReconnect: true, retryLimit: 5, advisorEnabled: false, failoverEnabled: false,
    modelArchitectures: { main: { type: 'decoder-only', model, baseUrl: endpoint } } });
  await close(); await launch();
  await submit(original);
  await wait(() => heldPrimary && summaryOpened && ev(text => document.body.innerText.includes(text), keep), 'Main request advances with summary streaming', 55000);
  assert.ok(!summaryOpened.closed);
  const initialEvents = await events();
  assert.ok(initialEvents.some(e => e.type === 'context-compacting' && e.background));
  andReport('摘要运行时主请求已推进并完成一次真实写入', { summaryInput: summaryOpened.input, primaryRequests: 3 });
  await submit(amend, '提交运行中补充');
  await wait(() => heldSupplement, 'Supplement reached service before prior request completed', 20000);
  await wait(() => heldPrimary.closed, 'Superseded response closed');
  const mid = heldSupplement.entry.durableBeforeHeaders;
  const bubble = '[data-message-id=' + json(steeringId) + ']';
  await wait(() => ev(css => document.querySelector(css + ' .steering-message-status')?.dataset.state === 'dispatching', bubble),
    'Visible supplement dispatching before provider receipt');
  assert.equal((await events()).some(e => e.type === 'steering-accepted'), false);
  assert.equal(await ev(css => document.querySelectorAll(css).length, bubble), 1);
  assert.match(await ev(css => document.querySelector(css + ' .steering-message-status')?.innerText, bubble), /正在提交给模型/);
  heldSupplement.sendReceipt();
  await wait(async () => (await events()).some(e => e.steeringId === steeringId && e.type === 'steering-accepted'), 'Semantic provider receipt');
  const activeSnapshot = await wait(async () => {
    const rows = (await stored()).messages.filter(m => m.steering?.id === steeringId);
    return rows.length === 1 && rows[0].steering.status === 'accepted' && rows[0];
  }, 'Unique persisted supplement');
  assert.equal(activeSnapshot.steering.plan?.status, 'unconfirmed');
  await wait(() => ev(css => document.querySelector(css + ' .steering-plan-status')?.dataset.planState === 'pending', bubble),
    'Visible plan awaiting the active model receipt');
  andReport('补充在模型受理前已保存，HTTP 200 和角色帧没有确认受理', { id: steeringId, beforeBody: mid, chatCopies: 1 });
  const failure = await wait(async () => (await events()).find(e => e.type === 'context-compaction-failed' && e.timeoutStage === 'progress'),
    'Actual summary progress deadline', 70000);
  summaryEndedAt = Date.now();
  await wait(() => summaryOpened.closed, 'Stalled summary connection released');
  assert.ok(failure.background);
  assert.ok(summaryOpened.closed - summaryOpened.at >= 43000);
  const warning = await ev(() => document.body.innerText.includes('摘要正文停滞') || [...document.querySelectorAll('details')].some(item => item.textContent.includes('摘要正文停滞')));
  assert.ok(warning, 'Chinese timeout detail should be accessible in the desktop');
  heldSupplement.interrupt();
  const stopped = await settled(0, 'error');
  assert.ok(cutEmitted && stopped.reply.resumable);
  assert.match(stopped.reply.content, new RegExp(partial));
  assert.match(stopped.reply.error, /HTTP\/2 连接被重置/);
  assert.match(stopped.reply.error, /未自动重发/);
  assert.equal(stopped.reply.contextCheckpoint, undefined);
  assert.equal(stopped.reply.turnExecution.contextStatus, 'failed');
  assert.equal(stopped.chat.messages.find(item => item.id === steeringId).steering.plan.status, 'unconfirmed');
  assert.deepEqual(report.requests.filter(e => e.kind === 'primary').map(e => e.action),
    ['plan', 'write-once', 'wait-for-supplement', 'supplement']);
  const reset = stopped.rows.filter(e => e.type === 'request-metrics' && e.requestKind === 'model').at(-1);
  assert.deepEqual([reset.httpStatus, reset.failureStage, reset.serviceErrorCode, reset.requestResult, reset.retriesStarted],
    [200, 'stream-interrupted', 'upstream_stream_reset', 'incomplete', 0]);
  const b = stopped.rows.find(e => e.type === 'context-budget' && e.callId === reset.callId);
  assert.equal(b.contextCompression.sentTokens, stopped.reply.contextUsage.sentTokens);
  assert.equal(b.contextCompression.capacityTokens, stopped.reply.contextUsage.capacityTokens);
  const ledger = await ev(id => window.scodex.getModelUsage(id), stopped.reply.id);
  assert.ok(ledger.requests >= 4);
  await absent('must-not-exist.txt');
  const before = await fs.stat(path.join(workspace, write.path));
  assert.equal(await fs.readFile(path.join(workspace, write.path), 'utf8'), write.content);
  andReport('摘要正文停滞与模型断流分别落账，预算一致且不自动重发', { compactionTimeoutMs: summaryOpened.closed - summaryOpened.at,
    compactionObservedAt: summaryEndedAt, reset: metrics(reset), seenRequests: ledger.requests, replyId: stopped.reply.id });
  await close(); await launch();
  phase = 'resume';
  const button = selector('接续已停止的任务');
  assert.equal(await ev(css => document.querySelector(css)?.textContent.trim(), button), '继续原任务');
  const resumedAt = (await events()).length;
  await click(button, 2);
  const complete = await settled(resumedAt, 'complete');
  const starts = complete.rows.slice(resumedAt).filter(e => e.type === 'turn/started');
  assert.equal(starts.length, 1);
  assert.equal(starts[0].requestId, stopped.reply.id);
  assert.equal(starts[0].resuming, true);
  assert.notEqual(starts[0].runId, stopped.done.runId);
  assert.equal(complete.reply.id, stopped.reply.id);
  assert.ok(complete.reply.content.includes(partial) && complete.reply.content.includes(final));
  const saved = complete.chat.messages.filter(m => m.steering?.id === steeringId);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].steering.requestId, stopped.reply.id);
  assert.equal(saved[0].steering.plan.status, 'applied');
  assert.equal(saved[0].steering.plan.taskId, stopped.reply.id);
  assert.equal(saved[0].steering.plan.step, added.text);
  const planEvent = complete.rows.find(e => e.type === 'item/completed' && e.runId === starts[0].runId
    && e.item.operation?.steeringPlanReceipts?.some(r => r.id === steeringId));
  assert.deepEqual(planEvent?.item.operation.plan, [...plan, added]);
  assert.equal(planEvent.item.operation.planRevision, saved[0].steering.plan.revision);
  const finalPlan = [...plan, added].map(step => ({ ...step, status: 'completed' }));
  const storedPlan = complete.reply.operations.findLast(op => op.name === 'update_plan' && op.status === 'succeeded');
  assert.deepEqual(storedPlan?.plan, finalPlan);
  assert.ok(storedPlan.planRevision > saved[0].steering.plan.revision);
  assert.equal(await ev(css => document.querySelectorAll(css).length, bubble), 1);
  await wait(() => ev(css => document.querySelector(css + ' .steering-plan-status')?.dataset.planState === 'applied', bubble),
    'Visible applied supplement on the original task');
  const replySelector = '[data-message-id=' + json(complete.reply.id) + ']';
  const planSelector = replySelector + ' .transcript-plan';
  await click(planSelector + ' summary');
  const visiblePlan = await ev(css => {
    const panel = document.querySelector(css);
    return panel?.open && [...panel.querySelectorAll('ol li')].map(item => ({ text: item.lastChild.textContent, status: item.dataset.state }));
  }, planSelector);
  assert.deepEqual(visiblePlan, finalPlan);
  assert.ok(complete.reply.operations.some(op => op.name === 'task_resume' && op.status === 'succeeded' && /已恢复原任务的工具结果/.test(op.detail)));
  assert.equal(complete.reply.operations.filter(op => op.name === 'write_file' && op.status === 'succeeded').length, 1);
  assert.equal((await fs.stat(path.join(workspace, write.path))).mtimeMs, before.mtimeMs);
  await absent('must-not-exist.txt');
  assert.equal(report.fixtureError, undefined);
  assert.deepEqual(report.requests.filter(item => item.phase === 'resume' && item.kind === 'primary').map(item => item.action),
    ['restore-plan-and-apply-supplement', 'read-back', 'finish-plan', 'finish']);
  andReport('重启后双击仅续接一次，计划关联原补充，已完成写入没重做', { replyId: complete.reply.id, runId: starts[0].runId,
    planRevision: saved[0].steering.plan.revision, successfulWrites: 1, incompleteWrites: 0, resumeRuns: starts.length });
  await page.command('Page.enable');
  const shot = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  report.screenshot = reportPath.replace(/\.json$/, '.png');
  await fs.writeFile(report.screenshot, Buffer.from(shot.data, 'base64'), { flag: 'wx' });
}

async function seedRealConnection() {
  const sourceProfile = path.join(process.env.APPDATA, 'scodex-workbench');
  const source = path.join(sourceProfile, 'model-connection.json');
  const localState = path.join(sourceProfile, 'Local State');
  const raw = await fs.readFile(source, 'utf8');
  const stored = JSON.parse(raw), config = stored.config;
  const url = new URL(config.baseUrl);
  const mainService = config.directory?.services?.find(item => item.id === config.directory.bindings?.main);
  assert.ok(url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search);
  assert.ok(config.model === model && config.apiProtocol === 'chat' && (!mainService || mainService.baseUrl === config.baseUrl));
  assert.ok(stored.encryptedKey && stored.keyOrigin === url.origin, 'No existing bound Windows credential for the selected model');
  // Keep both Windows-protected inputs inside the disposable profile. Electron uses its normal safeStorage path.
  const state = JSON.parse(await fs.readFile(localState, 'utf8'));
  const encrypted = state.os_crypt?.encrypted_key;
  assert.ok(process.platform === 'win32' && typeof encrypted === 'string' && encrypted.length > 0
    && !state.os_crypt?.app_bound_encrypted_key, 'No existing compatible Windows protected profile state');
  await fs.writeFile(path.join(profile, 'Local State'), json({ os_crypt: { encrypted_key: encrypted } }), { flag: 'wx' });
  const isolated = { baseUrl: config.baseUrl, name: '现有主模型隔离验收', model, models: [model],
    contextWindowTokens: 12000, maxOutputTokens: 512, apiProtocol: 'chat', toolProtocol: 'native',
    reasoningEffort: '', retryLimit: 0, autoReconnect: false, failoverEnabled: false, reportUsage: true,
    modelArchitectures: { main: { type: 'decoder-only', model, baseUrl: config.baseUrl } }, advisorEnabled: false };
  // Preserve the encrypted key for the same origin. The program decrypts it during use.
  await fs.writeFile(path.join(profile, 'model-connection.json'),
    json({ config: isolated, encryptedKey: stored.encryptedKey, keyOrigin: stored.keyOrigin }), { flag: 'wx' });
  assert.equal(await fs.readFile(source, 'utf8') === raw, true, 'Real configuration changed concurrently');
  assert.equal(JSON.parse(await fs.readFile(localState, 'utf8')).os_crypt?.encrypted_key === encrypted, true,
    'Windows protected profile state changed concurrently');
  report.connection = { model, protocol: 'chat', isolatedWindow: 12000, maxOutput: 512, noRetry: true, protectedProfileState: true };
}

async function realChecks() {
  assert.ok(await ev(async () => {
    const config = await window.scodex.getModelConnection();
    return config.hasCredential === true && config.model === 'gpt-6.2-sol' && config.contextWindowTokens === 12000;
  }), 'Isolated app does not see the configured credential');
  await submit('读取之前隔离历史里的唯一验收代号。只输出代号，不解释。');
  const first = await settled(0, 'complete');
  const rolls = first.rows.filter(e => e.type === 'request-metrics').map(metrics);
  report.realTerminal = { requests: rolls };
  assert.ok(first.reply.content.includes(realMarker), 'Real model could not use the known synthetic fact');
  assert.ok(first.rows.some(e => e.type === 'context-compacted') && first.reply.contextCheckpoint, 'Actual service did not produce a reusable summary');
  assert.equal(rolls.filter(e => e.requestKind === 'model').length, 1);
  assert.ok(rolls.some(e => e.requestKind === 'compact' && e.status === 'succeeded'));
  andReport('现有真实模型生成摘要并答对合成资料', { requests: rolls, checkpoint: first.reply.contextCheckpoint.throughId });
  const start = (await events()).length;
  await submit('请再输出刚才核对的验收代号。');
  const follow = await settled(start, 'complete');
  assert.ok(follow.reply.content.includes(realMarker));
  const continuation = follow.rows.slice(start).filter(e => e.type === 'request-metrics').map(metrics);
  assert.equal(continuation.length, 1);
  assert.equal(continuation[0].requestKind, 'model');
  assert.ok(continuation[0].sent < 12000);
  andReport('现有真实模型复用已保存的摘要', { request: continuation[0] });
}

async function main() {
  try {
    assert.equal(await hashFile(path.join(path.dirname(executable), 'resources', 'app.asar')), expectedAsar);
    fixture = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'scodex-context-steer-ui-'));
    [profile, workspace, home, reference, agents] = ['profile', 'workspace', 'home', 'reference', 'agents'].map(name => path.join(fixture, name));
    await Promise.all([profile, workspace, home, reference, agents, path.join(fixture, 'tmp')].map(dir => fs.mkdir(dir)));
    const project = { id: 'context-steer', name: '隔离联验', path: workspace };
    const seed = (name, value) => fs.writeFile(path.join(profile, name), json(value), { flag: 'wx' });
    await seed('settings.json', { workspaceRoot: workspace, activeProjectId: project.id, projects: [project],
      preferences: { contextAccess: real ? 'chat-only' : 'manual', trayEnabled: false, browserPanelOpen: false, closeConfirmation: 'never',
        showContextWindowUsage: true, notifyOnIssues: false, notifyOnComplete: false, useLearningMemory: false } });
    const history = Array.from({ length: 4 }, (_, index) => [
      { id: 'history-user-' + index, role: 'user', content: '历史隔离资料，第 ' + index + ' 段。', createdAt: seedTime },
      { id: 'history-assistant-' + index, role: 'assistant', content: (real ? '唯一验收代号为 ' + realMarker + '。' : '隔离历史，仅用于测试。')
        + '验'.repeat(real ? 3400 : 25500), createdAt: seedTime, finishedAt: seedTime },
    ]).flat();
    await seed('conversations.json', { version: 2, activeId: 'context-steering-joint', conversations: [
      { id: 'context-steering-joint', title: '上下文与续接联验', projectId: project.id, messages: history, createdAt: seedTime, updatedAt: seedTime,
        mode: real ? 'answer' : 'code', modelMode: 'main', model },
    ] });
    await fs.writeFile(path.join(home, 'codex-settings.json'), json({ sandboxMode: real ? 'read-only' : 'danger-full-access', approvalPolicy: 'never',
      networkAccess: true, ...(!real && { networkDomains: ['127.0.0.1'] }), workspaceDependencies: false }), { flag: 'wx' });
    if (real) await seedRealConnection();
    else {
      server = http.createServer(handle);
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    }
    await launch();
    if (real) await realChecks();
    else await loopbackChecks();
    const end = await stored();
    assert.deepEqual(end.messages.slice(0,history.length).map(({ id, role, content }) => ({ id, role, content })),
      history.map(({ id, role, content }) => ({ id, role, content })));
    report.historyUnchanged = true;
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed';
    if (real) {
      // Provider error bodies and response text are deliberately omitted from this receipt.
      report.error = /^\s*(?:Configured model|Actual service|Real model|Isolated app|No existing)/.test(error.message) ? error.message : 'Real-route verification did not reach the expected state';
      if (page) report.lastMetrics = (await events().catch(() => [])).filter(e => e.type === 'request-metrics').map(metrics);
    } else {
      report.error = error.stack;
      if (page) report.lastEvents = (await events().catch(() => [])).filter(e => e.type !== 'turn-execution');
    }
  } finally {
    try { await close(); }
    catch {
      report.status = 'failed'; report.closeError = 'Isolated application did not confirm normal exit';
    }
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    if (fixture) {
      const realPath = await fs.realpath(fixture);
      assert.equal(path.dirname(realPath).toLowerCase(), (await fs.realpath(os.tmpdir())).toLowerCase());
      assert.match(path.basename(realPath), /^scodex-context-steer-ui-[A-Za-z0-9]{6}$/);
      // The fixture, including the copy of the bound Windows credential, is disposable.
      if (!app) {
        await fs.rm(realPath, { recursive: true });
        await assert.rejects(fs.stat(realPath), { code: 'ENOENT' });
        report.fixtureRemoved = true;
      } else report.retainedFixture = fixture;
    }
    await fs.writeFile(reportPath, json(report, null, 2) + '\n', { flag: 'wx' });
  }
  console.log(report.status, reportPath, report.error || '');
  if (report.status !== 'passed') process.exitCode = 1;
}
main().catch(error => {
  console.error(real ? 'Real-route isolation or receipt failed' : error.stack);
  process.exitCode = 1;
});
