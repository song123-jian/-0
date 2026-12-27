// Real Electron UI, IPC and storage with a loopback model service.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const { estimateTokens, estimateContextInput, compressContext } = require('../electron/context-compression.cjs');
const { historyHash, SUMMARY_PROMPT, createNativeCheckpoint, createResponsesCheckpoint, connectionContextBinding } = require('../electron/context-compaction.cjs');
const { compactionHistory } = require('../electron/chat-policy.cjs');
const { legacyDirectory } = require('../electron/model-directory.cjs');
const root = path.resolve(__dirname, '..'), { version } = require('../package.json');
const scope = process.env.SCODEX_COMPACTION_SCOPE || 'all';
const architecture = process.env.SCODEX_COMPACTION_ARCHITECTURE;
if (architecture) assert.ok(['current', 'app-server', 'decoder-only', 'encoder-decoder'].includes(architecture));
const busyExit = scope === 'busy-exit';
const transcriptCommand = busyExit || scope === 'transcript-command';
const nativeSuite = scope === 'native-context';
const solSuite = scope === 'sol-context';
const responsesSuite = scope === 'responses-context';
const nativeReview = scope === 'native-review';
const reviewDirectoryTiming = nativeReview && process.env.SCODEX_REVIEW_DIRECTORY === '1';
if (!transcriptCommand && !nativeReview && !['all', 'context', 'layout', 'remaining', 'failure-retry', 'automatic-fallback', 'mid-turn', 'attachment-steer', 'unknown-capacity', 'reference-read', 'timeout-recovery', 'timeout-team', 'native-context', 'responses-context', 'sol-context'].includes(scope)) throw Error('Unknown scope');
const source = process.env.SCODEX_COMPACTION_SOURCE === '1';
const executable = path.resolve(process.env.SCODEX_COMPACTION_EXE || (source ? require('electron') : path.join(root, `release/Scodex-Workbench-${version}/win-unpacked/Scodex工作台.exe`)));
const output = path.resolve(process.env.SCODEX_COMPACTION_OUTPUT || path.join(root, `release/codex-alignment-${version}/candidate-ui`));
const tempRoot = path.resolve(process.env.SystemRoot || 'C:\\Windows', 'Temp');
const fixture = path.join(tempRoot, 'scodex-context-' + crypto.randomUUID());
const profile = path.join(fixture, 'profile'), home = path.join(fixture, 'home'), workspace = path.join(fixture, 'project');
const json = JSON.stringify, promptSelector = '[aria-label="输入工作内容"]';
const report = { status: 'running', version, executable, scope, fixture, entry: source ? 'source Electron' : 'packaged EXE', checks: [], requests: [], ...(architecture && { architecture, routeMetrics: [] }), limitations: ['Model HTTP responses/credentials are deterministic loopback fixtures. EXE, renderer, IPC, encrypted settings, history and restart are real. Public provider compaction quality and capacity thresholds are not tested.'] };
const bodies = [], holds = new Set(), keys = { main: 'context-main-fixture', subagent: 'context-two-fixture', advisor: 'context-three-fixture' };
const summary = '目标：完成工作流。路径 D:/project/core.js。已确认错误 E123；保留用户修改及队列20条上限。已有验证通过，公网尚未验证。下一步：核对最新文件后继续当前需求，不重复已成功命令。';
let app, page, socket, server, base, heldDragResponse, pendingDragReceipt, stage = 'setup', failSummary = true;
const attachmentSteer = scope === 'attachment-steer';
const referenceRead = scope === 'reference-read';
const timeoutTeam = scope === 'timeout-team';
const timeoutRecovery = scope === 'timeout-recovery' || timeoutTeam;
const cycleLimit = 244_800;
const cycleFixture = ['context', 'mid-turn', 'automatic-fallback', 'responses-context'].includes(scope);
const executionFixture = responsesSuite || scope === 'mid-turn' || attachmentSteer || referenceRead || transcriptCommand || timeoutRecovery || nativeReview;
const fixtureContextWindow = solSuite || scope === 'unknown-capacity' || referenceRead || nativeReview ? 0
  : timeoutRecovery ? 120_000 : cycleFixture ? 272_000 : executionFixture ? 30_000 : 12_000;
const procedure = 'C:/Users/Administrator/.codex/AGENTS-配套/专项流程.md';
const protectedFixture = path.join(fixture, '.codex', 'config.toml');
const unknownReply = '模型收到完整历史和当前请求。';
const referenceReply = '已读取指定专项流程。';
let procedureHash;
async function persist() { await fs.writeFile(path.join(output, 'context-compaction-ui.json'), json(report, null, 2) + '\n'); }
async function check(name, fn) { stage = name; const evidence = await fn(); report.checks.push({ name, status: 'passed', evidence }); await persist(); console.log('PASS ' + name); }
async function click(selector) {
  if (selector === '[aria-label="模型与连接"]') {
    await click('.task-topbar [aria-label="聊天选项"]');
    await click('.workspace-chat-header-menu [data-action="chat-tools"]');
    selector = '.workspace-chat-header-submenu [data-action="model-dialog"]';
  }
  await wait(() => page.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e||e.disabled||!e.getBoundingClientRect().width)return false;e.scrollIntoView({block:'nearest'});e.click();return true})()`), 'Clickable ' + selector);
}
async function textClick(selector, text) { await wait(() => page.evaluate(`(()=>{const e=[...document.querySelectorAll(${json(selector)})].find(e=>e.textContent.trim()===${json(text)}&&e.getBoundingClientRect().width);if(!e||e.disabled)return false;e.scrollIntoView({block:'nearest'});e.click();return true})()`), 'Button ' + text); }
async function input(selector, text) { await page.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e||e.disabled)throw Error('Input unavailable');e.focus();Object.getOwnPropertyDescriptor(e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${json(text)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`); }
async function saved(id) { return JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8')).conversations.find(chat => chat.id === id); }
async function switchChat(id) { await click('[data-chat-id=' + json(id) + ']'); await wait(() => page.evaluate(`document.querySelector('[data-chat-id=${json(id)}][aria-current=true]')!==null`), 'Selected chat ' + id); }
async function events() { return page.evaluate('window.__contextEvents'); }
async function settled(count, expected = 'complete') {
  const event = await wait(async () => (await events()).slice(count).find(event => ['complete', 'error', 'cancelled'].includes(event.type)), 'Request terminal event', 45000);
  assert.equal(event.type, expected, json(event));
  await wait(() => page.evaluate('!document.querySelector("[aria-label=停止生成]")'), 'Request settled');
  if (architecture) {
    const metrics = (await events()).slice(count).filter(item => item.type === 'request-metrics');
    const actual = metrics.map(({ configuredRoute, executionRoute }) => ({ configuredRoute, executionRoute }));
    const expected = { configuredRoute: architecture, executionRoute: architecture === 'current' ? 'app-server' : architecture };
    actual.forEach(item => assert.deepEqual(item, expected));
    report.routeMetrics.push(...actual);
  }
  return event;
}
async function send(text, expected = 'complete') { const count = (await events()).length; await input(promptSelector, text); await click('[aria-label="发送消息"]'); return settled(count, expected); }
async function launch() {
  const port = await freePort();
  if (nativeReview) reviewPort = port;
  app = spawn(executable, [...(source ? [root] : []), '--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--scodex-profile=' + profile, '--scodex-home=' + home, '--disable-gpu', '--disable-background-networking', '--no-proxy-server'], { cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore',
    env: { ...process.env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents'), APPDATA: path.join(fixture, 'appdata'), LOCALAPPDATA: path.join(fixture, 'localappdata') } });
  const target = await wait(async () => { if (app.exitCode !== null) throw Error('App exited: ' + app.exitCode); return (await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json())).find(t => t.type === 'page' && t.url.startsWith(source ? 'http://127.0.0.1:4178' : 'file:')); }, 'Electron startup', 45000);
  socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); }); page = connect(socket);
  await wait(() => page.evaluate('Boolean(document.querySelector(".composer-execution-options > summary"))'), 'Renderer ready');
  const identity = await page.evaluate('window.scodex.getAppState().then(s=>({version:s.version,userDataPath:s.userDataPath,workspaceRoot:s.workspaceRoot}))');
  assert.equal(identity.version, version); assert.equal(path.resolve(identity.userDataPath), profile); assert.equal(path.resolve(identity.workspaceRoot), workspace);
  await page.evaluate('window.__contextEvents=[];window.scodex.onChatEvent(e=>window.__contextEvents.push(e))');
  return identity;
}
async function quit() { if (page && app?.exitCode === null) await page.evaluate('window.scodex.quitApp()'); if (app) await wait(() => Promise.resolve(app.exitCode !== null), 'App exit', 20000); socket?.close(); page = socket = null; }
const midPrompt = '只读查看 mid.txt 中的测试内容，不要修改；核对标记。';
const responsesMarker = 'RESPONSES_FIXTURE_READ_81';
const autoWindowItem = { type: 'compaction', id: 'cmp_auto_fixture', encrypted_content: 'auto-fixture-window' };
const manualWindowItem = { type: 'compaction', id: 'cmp_manual_fixture', encrypted_content: 'manual-fixture-window' };
const responsesUpdate = { type: 'configuration_update', reasoning: { effort: 'high' } };
const responsesToolCall = { type: 'function_call', name: 'read_file', status: 'completed', call_id: 'call_compaction_fixture',
  arguments: json({ path: 'mid.txt' }) };
const responsesReply = '已读取测试资料并核对标记。';
const autoReopenPrompt = '请概述重开前自动保存的摘要。';
const legacyReopenPrompt = '请只总结此前的 Responses 交接要点。';
const receiptPrompt = '自动压缩后继续：保持当前需求原文。';
const failurePrompt = '核对既有资料后正常完成本轮。';
const recoveryPrompt = '继续核对旧资料，自动整理仍有必要。';
const cancellationPrompt = '请用一句话介绍此前保存的资料。';
const midFile = 'MID_EVIDENCE_73\n' + '真实读取测试数据，不能依靠模型猜测。'.repeat(1670);
const midSummary = '已读取 mid.txt，真实标记 MID_EVIDENCE_73；继续本次只读核对，不重放读取。';
const dragText = '追加核对两批拖放附件和图片。';
const dragReply = '已核对两批附件、图片及工具结果。';
const dragNames = ['drop-first.txt', 'drop-second.txt', 'drop-image.png'];
const dragMarkers = ['DROPPED_FILE_ONE_57', 'DROPPED_FILE_TWO_19'];
const removedName = 'drop-remove.txt', removedMarker = 'DROPPED_FILE_CANCELLED_16';
const midReply = '已通过真实文件读取核对 MID_EVIDENCE_73。';
const commandOpening = '我先运行测试命令。';
const commandOutput = 'TRANSCRIPT_COMMAND_FIXTURE';
const commandDirectory = 'tool-fixture';
const script = `Start-Sleep -Seconds 4; Write-Output '${commandOutput}'`;
const transcriptQuery = 'TRANSCRIPT_SEARCH_FIXTURE';
const transcriptSearchLine = commandDirectory + '/record.txt:1 ' + transcriptQuery;
const transcriptReadCommand = "Get-Content -LiteralPath 'record.txt' -TotalCount 1";
const transcriptWebQuery = 'Scodex transcript test';
const transcriptCommandFailure = 'TRANSCRIPT_COMMAND_FAILED';
let releaseCommand, releaseCommandReply, releaseFinalCommandReply;
let releaseReview, releaseReviewAnswer, reviewPort;
const reviewFiles = { 'delegate.js': 'function quote() {\n  return 42;\n}\n', 'verify.js': 'assert.equal(quote(), 42);\n' };
const reviewResult = [
  '已核对 delegate.js 和 verify.js，未修改项目。',
  '',
  '| 检查项 | 源码 |',
  '| --- | --- |',
  '| 导出 | [导出入口](delegate.js#L2-L3) |',
  '',
  '[文件不存在](missing.js#L1) · [行号越界](verify.js:999) · [项目之外](<'+fixture.replaceAll('\\', '/')+'/outside.js#L1>)',
  '',
  '::code-comment{title="[P1] 导出返回值固定" body="当前实现直接返回 42。" file="delegate.js" start=2 end=3 priority=1}',
  '::code-comment{title="核对测试断言" body="补充不同输入的覆盖。" file="verify.js" start=1 priority=2}',
].join('\n');
const rawReviewMarker = 'STALE_REVIEW_PAYLOAD_92064';
const reviewLimit = 244800;
function respond(res, content, reportedInputTokens) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const usage = reportedInputTokens ? { usage: { prompt_tokens: reportedInputTokens, completion_tokens: 10, total_tokens: reportedInputTokens + 10 } } : {};
  res.end('data: ' + json({ choices: [{ delta: { content }, finish_reason: 'stop' }], ...usage }) + '\n\ndata: [DONE]\n\n');
}
function attachLegacyCompaction(chat, checkpoint) {
  assert.ok(checkpoint);
  chat.messages.push({ id: chat.id + '-old-command', role: 'user', content: '/compact', contextAction: true },
    { id: chat.id + '-old-compaction', role: 'assistant', content: '已压缩当前聊天的上下文。', contextAction: true, contextCheckpoint: checkpoint });
}
const solCases = [
  { id: 'old-limit', input: 490_762 },
  { id: 'before-threshold', input: 829_499 },
  { id: 'at-threshold', input: 829_500 },
  { id: 'over-threshold', input: 829_501 },
  { id: 'million-history', input: 1_000_000 },
  { id: 'gateway-accepts-retry', input: 22_000 },
  { id: 'gateway-refuses-retry', input: 22_000 },
  { id: 'summary-failure', input: 829_501 },
];
const solLimit = 829_500;
const solOutput = 128_000;
const solWindow = 1_050_000;
const solGatewayInput = 8_000;
const solCalibrationHistory = 4_096;
const solPrompt = '继续核对本期采购数据。只汇总现有信息，保留初始口径及附件来源。';
const solHistoryNote = '追加纠偏：只核对已签收记录，出处为采购.csv 的确认页。';
const solSummary = '保留采购报告目标、已签收口径、采购.csv 和未完成的汇总。';
const solReply = '已续接采购数据核对，口径与采购.csv 来源均已保留。';
let solCase;

function seedSolChats(now) {
  return solCases.map(({ id }) => ({
    id: 'sol-' + id, title: 'Sol ' + id, projectId: 'context-project', createdAt: now, updatedAt: now,
    mode: 'answer', modelMode: 'main', messages: [
      { id: 'scope', role: 'user', content: '目标：核对本期采购，不提交业务改动。' },
      { id: 'history', role: 'assistant', content: '史'.repeat(solCalibrationHistory) },
      { id: 'correction', role: 'user', content: solHistoryNote },
      { id: 'reviewed', role: 'assistant', content: '已记录补充口径。' },
    ].map(message => ({ ...message, model: 'gpt-6.2-sol', modelMode: 'main', executionEnabled: false })),
  }));
}

function handleSolRequest(req, res, body) {
  assert.equal(req.url, '/v1/chat/completions');
  assert.equal(body.model, 'gpt-6.2-sol');
  assert.equal(req.headers.authorization === 'Bearer ' + keys.main, true);
  assert.ok(solCase);
  const compact = body.messages[0]?.content === SUMMARY_PROMPT;
  const input = estimateContextInput(body.messages, body.tools);
  const output = body.max_tokens ?? body.max_completion_tokens;
  assert.ok(Number.isSafeInteger(output) && output > 0 && output <= solOutput);
  assert.ok(input <= solLimit && input + output <= solWindow);
  const current = body.messages.at(-1)?.content;
  const texts = body.messages.map(message => typeof message.content === 'string' ? message.content : '');
  const usedSummary = texts.some(text => text.includes(solSummary));
  const recorded = { case: solCase.id, calibration: Boolean(solCase.calibration), kind: compact ? 'summary' : 'task', input, output, usedSummary,
    correctionPresent: texts.some(text => text.includes(solHistoryNote)) };
  report.requests.push(recorded);
  if (compact && !solCase.calibration && solCase.id === 'summary-failure') {
    recorded.status = 503;
    res.writeHead(503, { 'content-type': 'application/json' });
    res.end(json({ error: { message: 'Controlled summary failure' } }));
    return;
  }
  if (!compact) {
    assert.equal(current, solCase.prompt || solPrompt);
    assert.equal(output, solOutput);
    if (!solCase.calibration && solCase.id.startsWith('gateway-') && (input > solGatewayInput || solCase.id === 'gateway-refuses-retry')) {
      recorded.status = 400;
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(json({ error: { code: 'context_length_exceeded', message: 'Maximum input tokens: 8,000' } }));
      return;
    }
  }
  recorded.status = 200;
  respond(res, compact ? solSummary : solReply);
}

async function solContextChecks() {
  const originalHash = (messages, count) => historyHash(messages.slice(0, count).map(({ id, role, content }) => [id, role, content]));
  const persisted = () => path.join(profile, 'conversations.json');
  const sendCase = async (test, expected = 'complete') => {
    solCase = test;
    const id = 'sol-' + test.id;
    await switchChat(id);
    const original = (await saved(id)).messages;
    const previousRequests = report.requests.length;
    const previousEvents = (await events()).length;
    const started = performance.now();
    const result = await send(test.prompt || solPrompt, expected);
    const elapsedMs = Math.round(performance.now() - started);
    const chat = await wait(async () => {
      const value = await saved(id);
      const entry = value.messages.at(-1);
      return (expected === 'complete' ? entry.content === solReply : entry.error) && value;
    }, 'Original conversation and outcome persisted', 20000);
    assert.equal(originalHash(chat.messages, original.length), originalHash(original, original.length));
    const emitted = (await events()).slice(previousEvents);
    const requests = report.requests.slice(previousRequests);
    const timings = emitted.filter(event => event.type === 'request-metrics').map(event => event.contextCompression?.budgetMs).filter(Number.isFinite);
    return { result, emitted, requests, timings, elapsedMs, messageHash: originalHash(chat.messages, chat.messages.length) };
  };

  // Include the current system prompt and fixed history messages in the seed.
  const library = JSON.parse(await fs.readFile(persisted(), 'utf8'));
  const initial = await sendCase({ ...solCases[0], calibration: true });
  assert.deepEqual(initial.requests.map(request => request.kind), ['task']);
  const wireTokens = initial.requests[0].input;
  const overhead = wireTokens - solCalibrationHistory;
  assert.ok(overhead > 0 && overhead < Math.min(...solCases.map(test => test.input)));
  for (const test of solCases) {
    const chat = library.conversations.find(chat => chat.id === 'sol-' + test.id);
    chat.messages.find(message => message.id === 'history').content = '史'.repeat(test.input - overhead);
  }
  report.solCalibration = { historyTokens: solCalibrationHistory, wireTokens, overhead };
  await quit();
  await fs.writeFile(persisted(), json(library));
  await launch();

  const budgetMs = [];
  for (const test of solCases.slice(0, 5)) {
    await check('sol-' + test.id, async () => {
      const { requests, emitted, timings, elapsedMs } = await sendCase(test);
      budgetMs.push(...timings);
      const taskRequests = requests.filter(request => request.kind === 'task');
      assert.equal(taskRequests.length, 1);
      const taskIndex = requests.indexOf(taskRequests[0]);
      const preTurnSummaries = requests.slice(0, taskIndex);
      const postReplySummaries = requests.slice(taskIndex + 1);
      const compactions = emitted.filter(event => event.type === 'context-compacted');
      const preTurn = compactions.find(event => event.stage === 'pre-turn');
      assert.ok([...preTurnSummaries, ...postReplySummaries].every(request => request.kind === 'summary' && request.status === 200));
      if (test.input < solLimit) {
        assert.equal(taskRequests[0].input, test.input);
        assert.equal(preTurnSummaries.length, 0);
        assert.equal(preTurn, undefined);
        // A reply can take an otherwise in-budget request over the threshold.
        if (test.id === 'before-threshold') {
          const afterReply = compactions.find(event => event.stage === 'mid-turn');
          assert.ok(postReplySummaries.length > 0 && afterReply?.beforeTokens >= solLimit + solOutput);
          assert.ok(afterReply.afterTokens < solLimit + solOutput);
        } else {
          assert.equal(postReplySummaries.length, 0);
        }
      } else {
        assert.ok(preTurnSummaries.length > 0);
        assert.equal(preTurn?.beforeTokens, test.input + solOutput);
        assert.ok(taskRequests[0].input < solLimit && taskRequests[0].usedSummary);
      }
      assert.ok(taskRequests[0].correctionPresent || taskRequests[0].usedSummary);
      return { originalInput: test.input, taskInput: taskRequests[0].input,
        preTurnSummaryRequests: preTurnSummaries.length, postReplySummaryRequests: postReplySummaries.length,
        compactionStages: compactions.map(({ stage, beforeTokens, afterTokens }) => ({ stage, beforeTokens, afterTokens })),
        outputReserve: solOutput, elapsedMs, originalHistoryPreserved: true };
    });
  }

  await check('sol-retry-reduces-provider-limit-once', async () => {
    const { requests, timings } = await sendCase(solCases[5]);
    budgetMs.push(...timings);
    const task = requests.filter(request => request.kind === 'task');
    assert.deepEqual(task.map(item => item.status), [400, 200]);
    assert.ok(task[0].input > solGatewayInput && task[1].input <= solGatewayInput);
    const summaries = requests.slice(1, -1);
    assert.ok(summaries.every(item => item.kind === 'summary' && item.status === 200 && item.input <= solGatewayInput));
    return { rejectedInput: task[0].input, retriedInput: task[1].input, retryCount: 1, reportedInputLimit: solGatewayInput };
  });

  for (const test of solCases.slice(6)) {
    await check('sol-' + test.id + '-reopens-without-losing-history', async () => {
      const fallback = test.id === 'summary-failure';
      const { result, requests, emitted, timings, messageHash } = await sendCase(test, fallback ? 'complete' : 'error');
      budgetMs.push(...timings);
      const task = requests.filter(request => request.kind === 'task');
      if (fallback) {
        assert.deepEqual(requests.map(item => [item.kind, item.status]), [['summary', 503], ['task', 200]]);
        assert.ok(task[0].input < test.input && task[0].input <= solLimit);
        assert.ok(task[0].correctionPresent && !task[0].usedSummary);
        assert.ok(emitted.some(event => event.type === 'context-compaction-failed' && event.httpStatus === 503));
        assert.ok(!emitted.some(event => event.type === 'context-compacted'));
        const sent = emitted.find(event => event.type === 'request-metrics' && event.requestKind === 'model');
        assert.ok(sent?.contextCompression?.compressedUnits > 0);
      } else {
        assert.equal(result.resumable, true);
        assert.deepEqual(task.map(item => item.status), [400, 400]);
        assert.ok(requests.slice(1).every(item => item.input <= solGatewayInput));
      }
      const count = report.requests.length;
      await quit(); await launch(); await switchChat('sol-' + test.id);
      const reopened = (await saved('sol-' + test.id)).messages;
      assert.equal(originalHash(reopened, reopened.length), messageHash);
      assert.equal(report.requests.length, count);
      if (fallback) assert.ok(!reopened.some(message => message.contextCheckpoint));
      return { taskAttempts: task.length, historySha256: messageHash, requestsAfterReopening: 0,
        ...(fallback && { inputAfterFallback: task[0].input, excerptUsed: true, noNewCheckpoint: true }) };
    });
  }
  assert.ok(budgetMs.length > 0, 'Desktop reported budgeting metrics');
  budgetMs.sort((a,b) => a-b);
  report.solBudget = { samples: budgetMs.length, p95Ms: budgetMs[Math.ceil(budgetMs.length * 0.95) - 1] };
  assert.ok(report.solBudget.p95Ms <= 1000, 'Desktop budget p95 <= 1 s');
}

async function setup() {
  await fs.mkdir(output, { recursive: true });
  for (const dir of [profile, home, workspace, path.join(fixture, 'appdata'), path.join(fixture, 'localappdata')]) await fs.mkdir(dir, { recursive: true });
  if (transcriptCommand) await fs.mkdir(path.join(workspace, commandDirectory));
  if (transcriptCommand && !busyExit) {
    await fs.writeFile(path.join(workspace, commandDirectory, 'record.txt'), transcriptQuery + '\n', { flag: 'wx' });
  }
  if (timeoutRecovery) await fs.writeFile(path.join(fixture, timeoutAttachment), timeoutAttachmentContent, { flag: 'wx' });
  const now = new Date().toISOString();
  const canonicalWorkspace = await fs.realpath(workspace);
  const contextAccess = executionFixture || scope === 'context' ? 'full' : 'chat-only';
  const longHistory = (kind) => kind === 'auto' || (kind === 'fail' && scope === 'automatic-fallback');
  const chats = solSuite ? seedSolChats(now) : (nativeReview ? ['review'] : responsesSuite ? ['auto', 'manual'] : timeoutRecovery ? timeoutCases : executionFixture ? ['mid'] : ['auto', 'manual', 'fail', 'cancel']).map(kind => ({ id: kind + '-chat', title: kind + '上下文验收', projectId: 'context-project', createdAt: now, updatedAt: now, mode: 'answer', modelMode: 'main',
    messages: Array.from({ length: kind === 'timeout-new' ? 0 : longHistory(kind) || timeoutRecovery ? 16 : 8 }, (_, index) => ({ id: kind + '-' + index, role: index % 2 ? 'assistant' : 'user',
      content: `${kind}-${index}：路径 D:/project/core.js；错误 E123；${kind === 'fail' ? 'FAIL_SUMMARY' : kind === 'cancel' ? 'HOLD_SUMMARY' : '保留队列20条上限'}\n` + '历史资料需要继续核对。'.repeat(longHistory(kind) ? 110 : 40), model: 'context-main', modelMode: 'main', executionEnabled: false })) }));
  if (cycleFixture) {
    const firstRequest = responsesSuite ? midPrompt : scope === 'context' ? '自动压缩后继续：保持当前需求原文。'
      : scope === 'automatic-fallback' ? '请继续原来的验收任务。' : midPrompt;
    const capacityFixture = scope === 'context';
    for (const chat of chats) {
      const seed = chat.id === 'auto-chat' && !capacityFixture || chat.id === 'fail-chat' && scope === 'automatic-fallback'
        ? cycleLimit - estimateTokens(firstRequest) : chat.id === 'mid-chat' ? cycleLimit - 1000 : null;
      if (seed !== null) chat.messages.at(-1).contextCycle = {
        scope: historyHash([historyHash(['context-project', canonicalWorkspace, executionFixture || scope === 'context' ? 'manual' : 'chat-only']), chat.id]),
        pendingTokens: String(seed),
      };
      if (chat.id === 'auto-chat' && capacityFixture) {
        const target = chat.messages.findLast(entry => entry.role === 'assistant');
        const log = 'Error E919 D:/fixture/duplicate.log: '.repeat(1000) + '\n'
          + Array.from({ length: 4500 }, (_, i) => `ERROR E941 D:/fixture/archive-${i}.log ${'record '.repeat(50)}`).join('\n')
          + '\nError E975 D:/fixture/newest.log: newest failure evidence';
        target.operations = [{ id: 'large-error-log', name: 'run_command', title: '历史错误日志', status: 'failed', output: log }];
      }
    }
  }
  if (nativeReview) {
    const notes = chats[0].messages.at(-1);
    notes.operations = [{ id: 'review-old-output', name: 'read_file', status: 'succeeded', path: 'delegate.js', detail: '从第 1 行',
      output: '1: earlier evidence\n' + 'old data '.repeat(1400) + rawReviewMarker }];
    const reference = path.join(fixture, 'reference');
    await fs.mkdir(reference);
    await fs.writeFile(path.join(reference, 'config.toml'), 'model_catalog_json = "models.json"\n', { flag: 'wx' });
    await fs.writeFile(path.join(reference, 'models.json'), json({ models: [{ slug: 'context-main', context_window: 272000, auto_compact_token_limit: reviewLimit }] }), { flag: 'wx' });
    for (const [file, content] of Object.entries(reviewFiles)) await fs.writeFile(path.join(workspace, file), content, { flag: 'wx' });
  }
  await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: workspace, projects: [{ id: 'context-project', name: '上下文隔离验收', path: workspace }], activeProjectId: 'context-project',
    preferences: { contextAccess, trayEnabled: false, closeConfirmation: busyExit ? 'busy' : 'never', browserPanelOpen: false,
      showContextWindowUsage: true,
      ...(transcriptCommand && !busyExit && { browserAiEnabled: true, browserSiteRules: [{ host: 'www.bing.com', browse: 'block' }] }),
      notifyOnComplete: false, notifyOnIssues: false, notifyOnPermissions: false, notifyOnQuestions: false } }));

  if (scope === 'mid-turn' || responsesSuite) await fs.writeFile(path.join(workspace, 'mid.txt'), responsesSuite ? responsesMarker : midFile);
  if (referenceRead) {
    procedureHash = crypto.createHash('sha256').update(await fs.readFile(procedure)).digest('hex');
    await fs.mkdir(path.dirname(protectedFixture));
    await fs.writeFile(protectedFixture, 'FIXTURE_PROTECTED_FIELD');
  }
  if (attachmentSteer) {
    await fs.writeFile(path.join(workspace, 'mid.txt'), 'DRAG_TOOL_EVIDENCE_89');
    await fs.writeFile(path.join(fixture, removedName), removedMarker);
    for (const [index, marker] of dragMarkers.entries()) await fs.writeFile(path.join(fixture, dragNames[index]), marker);
    await fs.copyFile(path.join(root, 'build', 'icon.png'), path.join(fixture, dragNames[2]));
  }
  await fs.writeFile(path.join(home, 'codex-settings.json'), json({ sandboxMode: referenceRead || transcriptCommand || timeoutRecovery ? 'danger-full-access' : 'read-only', approvalPolicy: 'never', networkAccess: true, networkDomains: ['127.0.0.1'], allowLocalBinding: executionFixture, workspaceDependencies: false }));
  server = http.createServer(async (req, res) => {
    try {
      const role = req.url.includes('/two/') ? 'subagent' : req.url.includes('/three/') ? 'advisor' : 'main';
      if (req.method === 'GET' && req.url.endsWith('/models')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(json({ data: [{ id: 'context-main' }, { id: 'context-fast' }] })); return; }
      req.setEncoding('utf8');
      let raw = '';
      for await (const part of req) raw += part;
      const body = JSON.parse(raw);
      if (responsesSuite) return handleResponsesFixture(req, res, body);
      if (solSuite) return handleSolRequest(req, res, body);
      const text = json(body.messages), isSummary = nativeSuite || nativeReview
        ? String(body.messages.at(-1)?.content).startsWith('You are performing a CONTEXT CHECKPOINT COMPACTION.')
          || String(body.messages[0]?.content).includes(SUMMARY_PROMPT)
        : String(body.messages[0]?.content).includes('你负责为同一任务生成紧凑的交接摘要');
      const credentialMatched = req.headers.authorization === 'Bearer ' + keys[role];
      const rawStarts = prefix => body.messages.some(message => typeof message.content === 'string' && message.content.startsWith(prefix));
      const returnedSummary = scope === 'mid-turn' ? midSummary : summary;
      const request = { kind: isSummary ? 'summary' : 'task', model: body.model, role, credentialMatched, toolCount: body.tools?.length || 0, hasSummary: body.messages.some(message => typeof message.content === 'string' && message.content.includes(returnedSummary)), hasRawAutoStart: rawStarts('auto-0：'), hasRawManualStart: rawStarts('manual-0：'), prompt: String(body.messages.at(-1)?.content).slice(0, 180) };
      report.requests.push(request); bodies.push(body);
      const receipt = !isSummary && ([failurePrompt, recoveryPrompt, cancellationPrompt].includes(request.prompt)
        || scope !== 'context' && request.prompt === receiptPrompt) ? fixtureContextWindow : undefined;
      assert.equal(credentialMatched, true);
      if (nativeReview) return await handleNativeReview(res, body, text, request);
      if (nativeSuite) {
        if (isSummary) {
          assert.equal(request.toolCount, 0);
          if (text.includes('HOLD_SUMMARY')) {
            holds.add(res); res.on('close', () => holds.delete(res));
            res.writeHead(200, { 'content-type': 'text/event-stream' }); res.flushHeaders();
            return;
          }
          if (failSummary && text.includes('FAIL_SUMMARY')) { res.writeHead(401).end('{}'); return; }
          return respond(res, summary);
        }
        return respond(res, '原生上下文中的后续答复。', receipt);
      }
      if (timeoutRecovery) {
        await handleTimeoutFixture(body, request, text, res);
        return;
      }
      if (transcriptCommand) {
        assert.equal(isSummary, false);
        holds.add(res);
        res.on('close', () => holds.delete(res));
        if (bodies.length === 1) {
          assert.ok(body.tools.some(tool => tool.function.name === 'run_command'));
          const call = { index: 0, id: 'fixture-transcript-command', type: 'function',
            function: { name: 'run_command', arguments: json({ command: script, cwd: commandDirectory, timeout_ms: 15000 }) } };
          releaseCommand = () => {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.end('data: ' + json({ choices: [{ delta: { content: commandOpening + '\n\n' }, finish_reason: null }] }) + '\n\ndata: '
              + json({ choices: [{ delta: { tool_calls: [call] }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
          };
        } else {
          const results = body.messages.filter(message => message.role === 'tool');
          assert.equal(results[0].tool_call_id, 'fixture-transcript-command');
          assert.match(results[0].content, new RegExp(commandOutput));
          if (busyExit) {
            assert.equal(results.length, 1);
            assert.ok(bodies.length === 2 || bodies.length === 3);
            if (bodies.length === 3) respond(res, '测试命令已完成。');
            else releaseCommandReply = () => respond(res, '测试命令已完成。');
          } else if (bodies.length === 2) {
            assert.equal(results.length, 1);
            const operations = [
              ['search_text', { query: transcriptQuery, path: commandDirectory }],
              ['browser_search', { query: transcriptWebQuery }],
              ['run_command', { command: `Start-Sleep -Seconds 5; Write-Output '${transcriptCommandFailure}'; exit 7`, cwd: commandDirectory }],
              ['run_command', { command: transcriptReadCommand, cwd: commandDirectory }],
              ['list_directory', { path: commandDirectory }],
            ];
            const toolCalls = operations.map(([name, args], index) => {
              assert.ok(body.tools.some(tool => tool.function.name === name), 'Tool catalog: ' + name);
              return { index, id: 'fixture-transcript-followup-' + index, type: 'function', function: { name, arguments: json(args) } };
            });
            releaseCommandReply = () => {
              res.writeHead(200, { 'content-type': 'text/event-stream' });
              res.end('data: ' + json({ choices: [{ delta: { tool_calls: toolCalls }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
            };
          } else {
            assert.equal(bodies.length, 3);
            assert.equal(results.length, 6);
            assert.equal(JSON.parse(results[1].content).matches[0].text, transcriptQuery);
            assert.match(JSON.parse(results[2].content).error, /浏览器权限中禁止访问/);
            assert.equal(JSON.parse(results[3].content).exitCode, 7);
            assert.match(JSON.parse(results[3].content).output, new RegExp(transcriptCommandFailure));
            assert.match(JSON.parse(results[4].content).output, new RegExp(transcriptQuery));
            assert.match(results[5].content, /record\.txt/);
            releaseFinalCommandReply = () => respond(res, '本轮验收已完成。');
          }
        }
        return;
      }
      if (scope === 'unknown-capacity') {
        assert.equal(isSummary, false);
        assert.equal(request.hasRawAutoStart, true);
        assert.ok(text.includes('未知容量普通发送'));
        respond(res, unknownReply);
        return;
      }
      if (referenceRead) {
        assert.equal(isSummary, false);
        if (bodies.length === 1) {
          assert.ok(body.tools.some(tool => tool.function.name === 'read_file'));
          const calls = [procedure, protectedFixture].map((file, index) => ({ index, id: 'fixture-read-' + index, type: 'function',
            function: { name: 'read_file', arguments: json({ path: file, max_lines: 5 }) } }));
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end('data: ' + json({ choices: [{ delta: { content: '我先核对指定文档。\n\n' }, finish_reason: null }] }) + '\n\ndata: '
            + json({ choices: [{ delta: { tool_calls: calls }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
        } else {
          assert.equal(bodies.length, 2);
          const results = body.messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content));
          assert.equal(results.length, 2);
          assert.equal(results[0].ok, true);
          assert.equal(results[0].hash, procedureHash);
          assert.equal(results[0].path, procedure);
          assert.deepEqual(results[0].instructions, []);
          assert.equal(results[1].ok, false);
          assert.match(results[1].error, /受保护目录/);
          assert.ok(!text.includes('FIXTURE_PROTECTED_FIELD'));
          respond(res, referenceReply);
        }
        return;
      }
      if (attachmentSteer) {
        assert.equal(isSummary, false);
        if (bodies.length === 1) {
          assert.equal(dragMarkers.some(marker => text.includes(marker)), false, 'Drafts are not sent on drop');
          assert.ok(body.tools.some(tool => tool.function.name === 'read_file'));
          heldDragResponse = res;
          holds.add(res);
          res.on('close', () => holds.delete(res));
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write('data: ' + json({ choices: [{ delta: { content: '正在核对测试资料。' }, finish_reason: null }] }) + '\n\n');
        } else {
          assert.equal(bodies.length, 2, 'One original round and one continuation');
          assert.ok(dragMarkers.every(marker => text.includes(marker)), 'Both file bodies reach the model');
          assert.ok(!text.includes(removedMarker), 'Removed and withdrawn file body stays out of the request');
          assert.ok(body.messages.some(message => message.role === 'tool' && String(message.content).includes('DRAG_TOOL_EVIDENCE_89')));
          const steering = body.messages.find(message => message.role === 'user' && json(message.content).includes(dragText));
          assert.ok(Array.isArray(steering?.content), 'Steering is a multimodal user message');
          assert.equal(steering.content.filter(part => part.type === 'image_url' && part.image_url.url.startsWith('data:image/jpeg;base64,')).length, 1);
          pendingDragReceipt = res;
          holds.add(res);
          res.on('close', () => holds.delete(res));
        }
        return;
      }
      if (scope === 'mid-turn' && !isSummary) {
        assert.ok(body.tools.some(tool => tool.function.name === 'read_file'));
        assert.ok(body.messages.some(message => message.role === 'user' && message.content === midPrompt));
        if (report.requests.filter(entry => entry.kind === 'task').length === 1) {
          assert.equal(request.hasSummary, false);
          const call = { index: 0, id: 'fixture-mid-read', type: 'function', function: { name: 'read_file', arguments: json({ path: 'mid.txt' }) } };
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end('data: ' + json({ choices: [{ delta: { content: '我先读取测试文件。\n\n' }, finish_reason: null }] }) + '\n\ndata: '
            + json({ choices: [{ delta: { tool_calls: [call] }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
        } else {
          assert.ok(request.hasSummary, 'follow-up uses the semantic summary');
          assert.ok(text.includes('MID_EVIDENCE_73'));
          respond(res, midReply);
        }
        return;
      }
      if (scope !== 'context' || isSummary) assert.equal(request.toolCount, 0);
      if (isSummary && failSummary && text.includes('FAIL_SUMMARY')) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(json({ error: { message: 'Controlled summary failure' } })); return; }
      if (isSummary && text.includes('HOLD_SUMMARY')) { holds.add(res); res.on('close', () => holds.delete(res)); return; }
      respond(res, isSummary ? returnedSummary : '已接续当前需求，并保留已有工作。', receipt);
    } catch (error) { report.fixtureError ??= error.stack; if (!res.headersSent) res.writeHead(500); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); base = 'http://127.0.0.1:' + server.address().port;
  const legacy = !responsesSuite && !nativeSuite && chats.find(chat => chat.id === 'manual-chat');
  if (legacy) {
    const { messages, historyIds } = compactionHistory(legacy.messages);
    attachLegacyCompaction(legacy, { throughId: historyIds.at(-1), sourceHash: historyHash(messages), summary, createdAt: now });
  }
  await fs.writeFile(path.join(profile, 'conversations.json'), json({ version: 2, activeId: chats[0].id, conversations: chats }));
}
async function configure() {
  const model = solSuite ? 'gpt-6.2-sol' : 'context-main';
  await page.evaluate('window.scodex.saveModelConnection(' + json({ name: '模型与上下文验收', note: '原备注', baseUrl: base + '/v1', apiKey: keys.main, models: [model, 'context-fast'], model, contextWindowTokens: fixtureContextWindow,
    ...(solSuite && { maxOutputTokens: 160_000 }),
    ...(responsesSuite && { apiProtocol: 'responses' }),
    ...(architecture && architecture !== 'current' && { modelArchitectures: {
      main: { type: architecture, model: 'context-main', baseUrl: base + '/v1' },
    } }),
    subagentBaseUrl: base + '/two/v1', subagentApiKey: keys.subagent, subagentModel: 'context-two', subagentModels: ['context-two'], subagentContextWindowTokens: 12000,
    advisorBaseUrl: base + '/three/v1', advisorApiKey: keys.advisor, advisorModel: 'context-three', advisorModels: ['context-three'], advisorContextWindowTokens: 12000, advisorEnabled: false, toolProtocol: 'native', retryLimit: 0,
    ...(executionFixture ? { subagentRouteEnabled: timeoutTeam, advisorRouteEnabled: false, mode4RouteEnabled: false, mode5RouteEnabled: false, mode6RouteEnabled: false } : {}) }) + ')');
  if (responsesSuite) {
    const savedConnection = await page.evaluate('window.scodex.getModelConnection()');
    const directory = savedConnection.directory || legacyDirectory(savedConnection);
    directory.preferences.main.threshold = 1000;
    await page.evaluate('window.scodex.saveModelConnection(' + json({ ...savedConnection, directory }) + ')');
  }
  await quit(); await launch();
  if (architecture) {
    assert.equal(await page.evaluate('window.scodex.getModelConnection().then(c=>c.modelArchitectures?.main?.type || "current")'), architecture);
  }
}
async function dragFiles(selector, names, expectedOverlay = '松开即可添加') {
  const center = await page.evaluate(`(() => { const el = document.querySelector(` + json(selector) + `); const rect = el.getBoundingClientRect(); return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) }; })()`);
  const data = { items: [], files: names.map(name => path.join(fixture, name)), dragOperationsMask: 1 };
  await page.command('Input.dispatchDragEvent', { type: 'dragEnter', ...center, data });
  try {
    await page.command('Input.dispatchDragEvent', { type: 'dragOver', ...center, data });
    const overlay = await wait(() => page.evaluate('document.querySelector(".chat-file-drop-overlay strong")?.textContent'), 'Drop overlay');
    assert.equal(overlay, expectedOverlay, 'Visible drag eligibility for ' + names.join(', '));
    await page.command('Input.dispatchDragEvent', { type: 'drop', ...center, data });
    await wait(() => page.evaluate('!document.querySelector(".chat-file-drop-overlay")'), 'Drop overlay cleared');
  } catch (error) {
    await page.command('Input.dispatchDragEvent', { type: 'dragCancel', ...center, data }).catch(() => {});
    throw error;
  }
}
async function attachmentSteeringChecks() {
  await check('running-generation-accepts-consecutive-file-drops-and-steers', async () => {
    await input(promptSelector, midPrompt);
    await click('[aria-label="发送消息"]');
    await wait(() => Boolean(heldDragResponse), 'Original request is streaming');
    await wait(() => page.evaluate('Boolean(document.querySelector("[aria-label=停止生成]"))'), 'Original turn stop button');
    await page.evaluate(`(() => {
      const read = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = function () {
        const bytes = read.call(this);
        if (this.name !== 'drop-remove.txt' || window.__releaseFirstDrop) return bytes;
        return new Promise((resolve, reject) => {
          window.__releaseFirstDrop = () => bytes.then(resolve, reject);
        });
      };
      window.__trustedDrops = [];
      window.addEventListener('drop', (event) => window.__trustedDrops.push({ trusted: event.isTrusted, files: [...event.dataTransfer.files].map(file => file.name) }), true);
    })()`);
    try {
      await dragFiles(promptSelector, [removedName]);
      await wait(() => page.evaluate('typeof window.__releaseFirstDrop === "function"'), 'First attachment held during read');
      await dragFiles(promptSelector, dragNames.slice(0, 1));
      assert.equal(heldDragResponse.writableEnded, false, 'Initial response still streaming');
      await dragFiles('.assistant-view', dragNames.slice(1));
      const remove = '[aria-label=' + json('移除附件 ' + removedName) + ']';
      await click(remove);
      await wait(() => page.evaluate('!document.querySelector(' + json(remove) + ')'), 'In-progress preview disappears before the read completes');
    } finally {
      await page.evaluate('window.__releaseFirstDrop?.()').catch(() => {});
    }
    const previews = await wait(() => page.evaluate(`(() => {
      const files = [...document.querySelectorAll('.composer-attachment-list .chat-file-card strong')].map(el => el.textContent);
      const images = [...document.querySelectorAll('.composer-image-preview-list img')].map(el => el.alt);
      return files.length === 2 && images.length === 1 && { files, images, drops: window.__trustedDrops };
    })()`), 'Both drops appear in the draft');
    assert.deepEqual(previews.files, dragNames.slice(0, 2));
    assert.deepEqual(previews.images, dragNames.slice(2));
    assert.deepEqual(previews.drops, [{ trusted: true, files: [removedName] }, { trusted: true, files: dragNames.slice(0, 1) }, { trusted: true, files: dragNames.slice(1) }]);
    assert.equal(bodies.length, 1);
    assert.equal(heldDragResponse.writableEnded, false);
    const toolCalls = [
      { index: 0, id: 'attachment-steering-read', type: 'function', function: { name: 'read_file', arguments: json({ path: 'mid.txt' }) } },
      { index: 1, id: 'attachment-steering-question', type: 'function', function: { name: 'request_user_input', arguments: json({ questions: [{
        id: 'continue', header: '测试任务', question: '何时继续核对附件？',
        options: [{ label: '现在继续', description: '核对已附加内容' }, { label: '稍后继续', description: '等待其他资料' }],
      }] }) } },
    ];
    heldDragResponse.end('data: ' + json({ choices: [{ delta: { tool_calls: toolCalls }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
    await wait(() => page.evaluate('Boolean(document.querySelector("form.input-question"))'), 'Model waits after the original read');
    await input(promptSelector, dragText);
    await click('[aria-label="提交运行中补充"]');
    await wait(async () => (await saved('mid-chat'))?.messages.some(message => message.content === dragText && message.steering?.status === 'queued'), 'Queued steering persisted while waiting');
    assert.equal(bodies.length, 1, 'The model is still waiting for an answer');
    await dragFiles(promptSelector, [removedName]);
    await wait(() => page.evaluate('Boolean(document.querySelector(".composer-attachment-list .chat-file-card"))'), 'Second supplement preview');
    await click('[aria-label="提交运行中补充"]');
    const withdrawn = await wait(async () => (await saved('mid-chat'))?.messages.find(message => message.steering?.status === 'queued' && message.attachments?.some(item => item.name === removedName)), 'Second supplement queued');
    await click('[data-message-id=' + json(withdrawn.id) + '] [aria-label="撤回补充"]');
    await wait(async () => !(await saved('mid-chat'))?.messages.some(message => message.id === withdrawn.id), 'Withdrawn supplement removed from history');
    assert.equal(bodies.length, 1, 'The withdrawn supplement is never sent');
    await textClick('.input-question-actions button', '跳过提问');
    await wait(() => Boolean(pendingDragReceipt), 'Continuation started');
    await wait(() => page.evaluate('document.querySelector(".steering-message-status[data-state=queued]")?.innerText.includes("正在提交给模型") && !document.querySelector("[aria-label=撤回补充]")'), 'In-flight supplement cannot be withdrawn');
    respond(pendingDragReceipt, dragReply);
    const terminal = await settled(0);
    const emitted = await events();
    assert.equal(new Set(emitted.filter(event => event.requestId).map(event => event.requestId)).size, 1);
    assert.equal(emitted.filter(event => event.type === 'steering-accepted').length, 1);
    await wait(async () => (await saved('mid-chat'))?.messages.some(message => message.role === 'assistant' && message.content.includes(dragReply)), 'Final response persisted');
    const chat = await saved('mid-chat');
    const followUp = chat.messages.find(message => message.content === dragText);
    assert.equal(followUp?.steering?.status, 'accepted');
    assert.equal(followUp.attachments.length, 2);
    assert.equal(followUp.images.length, 1);
    assert.ok(!chat.messages.some(message => message.attachments?.some(item => item.name === removedName)));
    assert.ok(!chat.queuedMessages?.some(item => item.id === withdrawn.id));
    await quit(); await launch();
    await wait(() => page.evaluate('document.body.innerText.includes(' + json(dragReply) + ')'), 'Same chat response after restart');
    assert.deepEqual((await saved('mid-chat')).messages.map(message => message.id), chat.messages.map(message => message.id));
    return { ...previews, requestId: terminal.requestId, modelRequests: bodies.length, toolRounds: 1, removedDuringRead: true, unsentSupplementWithdrawn: true, steeringAccepted: true, reopened: true };
  });
}
async function contextChecks() {
  if (scope === 'unknown-capacity') {
    await check('unknown-capacity-sends-the-original-history-without-proactive-compaction', async () => {
      const original = (await saved('auto-chat')).messages;
      const completed = await send('未知容量普通发送：继续原来的工作。');
      await wait(async () => (await saved('auto-chat')).messages.at(-1)?.content === unknownReply, 'Original-history answer persisted');
      assert.equal(completed.text, unknownReply);
      assert.deepEqual((await saved('auto-chat')).messages.slice(0, original.length), original);
      assert.equal(bodies.length, 1);
      assert.ok(!(await events()).some(event => event.type.startsWith('context-compact')));
      assert.equal(await page.evaluate('document.querySelector(".assistant-transcript")?.innerText.includes("准备工作")'), false);
      const chip = await page.evaluate('document.querySelector(".conversation-context summary")?.innerText');
      assert.match(chip, /^[\d,]+ tokens$/);
      assert.equal(await page.evaluate('document.querySelectorAll(".context-usage-ring").length'), 0);
      return { requestCount: bodies.length, originalHistoryPreserved: true, usageWithoutKnownCapacity: chip };
    });
    return;
  }
  if (referenceRead) {
    await check('explicit-procedure-path-read-and-protected-fixture-denial', async () => {
      const result = await send('只读查看 ' + procedure + '，确认可以读取。');
      assert.ok(result.text.endsWith(referenceReply));
      await wait(async () => (await saved('mid-chat')).messages.at(-1)?.content === result.text, 'Read response persisted');
      const chat = await saved('mid-chat');
      const reply = chat.messages.at(-1);
      assert.deepEqual(reply.operations.filter(op => op.name === 'read_file').map(op => op.status), ['succeeded', 'failed']);
      const before = crypto.createHash('sha256').update(json(chat.messages)).digest('hex');
      await quit(); await launch();
      assert.equal(crypto.createHash('sha256').update(json((await saved('mid-chat')).messages)).digest('hex'), before);
      assert.ok(await page.evaluate('document.querySelector(".chat-message-list, .assistant-transcript") && document.body.innerText.includes(' + json(referenceReply) + ')'));
      assert.equal(crypto.createHash('sha256').update(await fs.readFile(procedure)).digest('hex'), procedureHash);
      return { originalProcedureHash: procedureHash, toolReadSucceeded: true, protectedFixtureDenied: true, reopened: true };
    });
    return;
  }
  if (scope === 'mid-turn') {
    await check('actual-tool-round-triggers-semantic-compaction-and-preserves-chat', async () => {
      await switchChat('mid-chat');
      const before = (await saved('mid-chat')).messages;
      const done = await send(midPrompt);
      await wait(async () => (await saved('mid-chat')).messages.at(-1)?.content.includes(midReply), 'Visible answer saved');
      const chat = await saved('mid-chat'), answer = chat.messages.at(-1);
      assert.deepEqual(chat.messages.slice(0, before.length), before);
      assert.equal(answer.content, done.text);
      assert.equal(answer.operations.filter(op => op.name === 'read_file' && op.status === 'succeeded').length, 1);
      assert.equal(answer.operations.filter(op => op.name === 'context_compaction' && op.status === 'succeeded').length, 1);
      const readSummaries = `Array.from(document.querySelectorAll('.assistant-transcript .activity-files[data-operation-name=read_file]'),
        row => [row.querySelector('.activity-label').textContent, row.querySelector('.activity-file-link').textContent].join(' '))`;
      const expectedReadSummaries = ['已读取 mid.txt'];
      assert.deepEqual(await page.evaluate(readSummaries), expectedReadSummaries);
      assert.equal(await page.evaluate('document.querySelectorAll(".assistant-transcript .message-file-read").length'), 0);
      const completed = (await events()).filter(event => event.type === 'context-compacted');
      assert.deepEqual(completed.map(event => event.stage), ['mid-turn']);
      assert.equal(completed[0].cycle.peakTokens, cycleLimit);
      assert.ok(completed[0].afterTokens < completed[0].beforeTokens);
      assert.deepEqual(report.requests.map(item => item.kind), ['task', 'summary', 'task']);
      const [, summaryRequest, followUp] = bodies;
      const toolCallId = 'fixture-mid-read';
      const summaryInput = summaryRequest.messages.map(message => String(message.content));
      assert.ok(summaryInput.some(text => text.includes('[工具调用记录]') && text.includes('"id":"' + toolCallId + '"') && text.includes('"name":"read_file"')));
      assert.ok(summaryInput.some(text => text.includes('[工具结果对应调用 ' + toolCallId + ']')));
      assert.ok(summaryInput.some(text => text.includes('MID_EVIDENCE_73')));
      assert.ok(followUp.messages.some(message => String(message.content).includes(midSummary)));
      const observedCalls = followUp.messages.flatMap(message => message.tool_calls || []).map(call => call.id);
      assert.deepEqual(followUp.messages.filter(message => message.role === 'tool').map(message => message.tool_call_id), observedCalls);
      const endSignature = crypto.createHash('sha256').update(json(chat.messages)).digest('hex');
      await quit(); await launch(); await switchChat('mid-chat');
      assert.equal(crypto.createHash('sha256').update(json((await saved('mid-chat')).messages)).digest('hex'), endSignature);
      assert.ok(await page.evaluate(`document.querySelector('.assistant-transcript [data-operation-name="context_compaction"] summary')?.textContent.includes('自动压缩')`));
      assert.deepEqual(await page.evaluate(readSummaries), expectedReadSummaries);
      assert.equal(report.requests.length, 3);
      return { afterTokens: completed[0].afterTokens, beforeTokens: completed[0].beforeTokens, transcriptSha256: endSignature,
        toolExecutions: 1, taskRequests: 2, summaryToolCall: toolCallId, followUpToolCalls: observedCalls,
        readSummary: expectedReadSummaries[0], reopened: true };
    });
    return;
  }
  if (scope === 'automatic-fallback') {
    await check('automatic-compaction-failure-remains-visible-and-the-request-continues', async () => {
      await switchChat('fail-chat');
      const original = (await saved('fail-chat')).messages;
      const start = (await events()).length;
      const completed = await send('请继续原来的验收任务。');
      const emitted = (await events()).slice(start);
      const failure = emitted.find(event => event.type === 'context-compaction-failed');
      assert.equal(failure?.message, '未生成新摘要。已保留原聊天和已有摘要。');
      assert.ok(emitted.some(event => event.type === 'context-compacting'));
      assert.ok(report.requests.some(request => request.kind === 'summary'));
      assert.ok(report.requests.some(request => request.kind === 'task' && !request.hasSummary));
      await wait(async () => (await saved('fail-chat')).messages.at(-1)?.content === completed.text, 'Fallback answer persisted');
      const persisted = (await saved('fail-chat')).messages;
      assert.deepEqual(persisted.slice(0, original.length), original);
      assert.equal(persisted.at(-1).contextCheckpoint, undefined);
      assert.ok(Number(persisted.at(-1).contextCycle.pendingTokens) >= cycleLimit);
      const visible = await page.evaluate(`(() => {
        const row = document.querySelector('.agent-operation.failed[data-operation-name=context_compaction]');
        return row && { closed: !row.open, label: row.querySelector('summary').innerText, standalone: !row.closest('.agent-activity-group') };
      })()`);
      assert.ok(visible?.closed && visible.standalone);
      assert.match(visible.label, /上下文压缩失败/);
      assert.ok(!visible.label.includes('保留原聊天'));
      await click('.agent-operation.failed[data-operation-name=context_compaction] > summary');
      const detail = await page.evaluate('document.querySelector(".agent-operation.failed[data-operation-name=context_compaction]")?.innerText');
      assert.equal(detail.split('已保留原聊天和已有摘要。').length, 2);
      assert.ok(!detail.includes('容量保护'));
      return { originalHistoryPreserved: true, fallbackAnswerGenerated: true, warningVisible: true };
    });
    return;
  }
  if (!['remaining', 'failure-retry'].includes(scope)) {
  await check('automatic-summary-keeps-current-request-and-full-chat', async () => {
    const original = (await saved('auto-chat')).messages;
    if (scope === 'context') {
      const before = report.requests.length, initial = '先核对新错误是否仍在，保持当前需求原文。';
      const completed = await send(initial);
      const reportTurn = await wait(async () => {
        const entry = (await saved('auto-chat')).messages.at(-1);
        return entry?.content === completed.text && entry.contextCycle && entry;
      }, 'The uncompressed cycle counter was persisted');
      assert.equal(report.requests.length, before + 1);
      assert.equal(reportTurn.contextCycle.pendingTokens, String(estimateTokens(initial) + estimateTokens(completed.text)));
      const first = bodies[before];
      assert.equal(first.messages.at(-1).content, initial);
      assert.ok(json(first).includes('Error E975 D:/fixture/newest.log: newest failure evidence'));
      assert.ok(compressContext(first.messages, { tools: first.tools }).finalTokens <= 258_400);
      assert.deepEqual((await saved('auto-chat')).messages.slice(0, original.length), original);
      const increments = ['甲', '乙', '丙', '丁'];
      for (const mark of increments) await send(mark.repeat(60_000));
      await wait(async () => Number((await saved('auto-chat')).messages.at(-1)?.contextCycle?.pendingTokens) >= 240_000, 'Saved accumulated new input');
      await quit(); await launch(); await switchChat('auto-chat');
      const beforeCycle = (await saved('auto-chat')).messages.at(-1).contextCycle;
      const boundary = '戊'.repeat(cycleLimit - Number(beforeCycle.pendingTokens));
      const summaryStart = report.requests.length;
      await send(boundary);
      const entry = await wait(async () => {
        const item = (await saved('auto-chat')).messages.at(-1);
        return item.contextCheckpoint && !item.pending && item;
      }, 'Cycle checkpoint saved');
      const reset = (await events()).find(event => event.type === 'context-compacted').cycle;
      assert.equal(reset.peakTokens, cycleLimit);
      assert.equal(reset.startTokens, 0);
      assert.equal(reset.remainderTokens, 0);
      assert.equal(reset.cycles, '1');
      assert.ok(Number.isFinite(Date.parse(reset.resetAt)));
      assert.match(entry.operations.find(item => item.name === 'context_compaction').detail, /244800/);
      assert.equal(report.requests.filter(r => r.kind === 'summary').length, 1);
      assert.equal(report.requests.length, summaryStart + 2);
      assert.deepEqual((await saved('auto-chat')).messages.slice(0, original.length), original);
      return { reset, checkpointThrough: entry.contextCheckpoint.throughId, oldEvidencePreserved: true, firstRequestWithoutSummary: true };
    }
    await send(receiptPrompt);
    await wait(async () => (await saved('auto-chat')).messages.at(-1)?.contextCheckpoint, 'Checkpoint saved');
    const chat = await saved('auto-chat'), checkpoint = chat.messages.at(-1).contextCheckpoint;
    assert.deepEqual(chat.messages.slice(0, 16), original); assert.equal(chat.messages.length, 18);
    assert.equal(checkpoint.throughId, 'auto-15');
    assert.ok(checkpoint.summary.startsWith(summary));
    assert.match(checkpoint.summary, /D:\/project\/core\.js/);
    assert.ok(report.requests.some(req => req.kind === 'summary'));
    const task = report.requests.findLast(request => request.kind === 'task');
    assert.equal(task.prompt, receiptPrompt);
    assert.ok((await events()).some(event => event.type === 'context-compacted' && event.mode === 'auto'));
    return { throughId: checkpoint.throughId, retainedMessages: 18, summaryRequests: report.requests.filter(req => req.kind === 'summary').length, currentInputIntact: true };
  });
  await check('restart-restores-summary-and-does-not-replay-covered-history', async () => {
    const before = (await saved('auto-chat')).messages.at(-1).contextCheckpoint, count = report.requests.length;
    await quit(); await launch(); await switchChat('auto-chat'); assert.equal(report.requests.length, count);
    assert.deepEqual((await saved('auto-chat')).messages.at(-1).contextCheckpoint, before);
    const completed = await send('重开后继续同一任务');
    assert.equal(report.requests.length, count + 1);
    assert.equal(report.requests.at(-1).hasSummary, true);
    assert.ok(!bodies.at(-1).messages.some(item => String(item.content).startsWith('auto-1：')));
    if (scope !== 'context') assert.equal(report.requests.at(-1).hasRawAutoStart, false);
    if (!await page.evaluate('Boolean(document.querySelector(".conversation-context[open]"))')) {
      await click('.conversation-context > summary');
    }
    const estimate = await wait(() => page.evaluate('document.querySelector(".conversation-context[open] .context-estimate")?.innerText'),
      'Request context estimate after reopening');
    assert.match(estimate, /[\d,]+\s*\/\s*[\d,]+ tokens/);
    let secondCycle;
    if (scope === 'context') {
      for (const mark of ['己', '庚', '辛', '壬']) await send(mark.repeat(60_000));
      const current = await wait(async () => {
        const item = (await saved('auto-chat')).messages.at(-1);
        return item?.content === completed.text && !item.pending && Number(item.contextCycle?.pendingTokens) >= 240_000 && item.contextCycle;
      }, 'Saved second cycle');
      const next = '癸'.repeat(cycleLimit - Number(current.pendingTokens) + 9);
      const beforeSend = report.requests.length;
      await send(next);
      assert.equal(report.requests.length, beforeSend + 2);
      secondCycle = (await events()).findLast(event => event.type === 'context-compacted').cycle;
      assert.equal(secondCycle.peakTokens, cycleLimit);
      assert.equal(secondCycle.remainderTokens, 9);
      assert.equal(secondCycle.startTokens, 0);
    }
    return { checkpointRestored: true, restartRequests: 0, followupRequests: 1, contextEstimateVisible: true, secondCycle };
  });
  }
  if (scope !== 'failure-retry') {
  await check('legacy-text-checkpoint-preserves-history-and-is-reused', async () => {
    await switchChat('manual-chat'); const original = (await saved('manual-chat')).messages;
    assert.equal(original.at(-1).contextCheckpoint.throughId, 'manual-7');
    const start = report.requests.length;
    await send('请概述旧摘要中的事实');
    assert.deepEqual((await saved('manual-chat')).messages.slice(0, original.length), original);
    assert.deepEqual(report.requests.slice(start).map(request => request.kind), ['task']);
    assert.ok(report.requests.at(-1).hasSummary);
    assert.equal(report.requests.at(-1).hasRawManualStart, false);
    assert.ok(!bodies.at(-1).messages.some(item => item.content === '/compact'));
    return { fullHistoryRetained: true, nextRequestUsesSummary: true };
  });
  await check('editing-latest-message-reuses-summary-and-replaces-the-previous-turn', async () => {
    const original = await wait(async () => {
      const { messages } = await saved('manual-chat');
      return messages.at(-2)?.content === '请概述旧摘要中的事实' && !messages.at(-1)?.pending && messages;
    }, 'Legacy checkpoint follow-up saved');
    const latest = original.at(-2);
    assert.equal(latest.role, 'user');
    assert.equal(await page.evaluate('Boolean(document.querySelector(\'[data-message-id="manual-6"] [aria-label="编辑此消息"]\'))'), false);
    await click('[data-message-id=' + json(latest.id) + '] [aria-label="编辑此消息"]');
    await wait(() => page.evaluate('Boolean(document.querySelector(".user-message-inline-editor"))'), 'Inline message editor');
    const edited = '请概述旧摘要中的约束，保留原文数字';
    const count = (await events()).length;
    const requests = report.requests.length;
    await input('[aria-label="在原消息内编辑"]', edited);
    await textClick('.user-message-inline-buttons button', '发送');
    await settled(count);
    const chat = await wait(async () => {
      const conversation = await saved('manual-chat');
      return conversation.messages.at(-2)?.content === edited && !conversation.messages.at(-1)?.pending && conversation;
    }, 'Edited turn saved');
    assert.deepEqual(chat.messages.slice(0, -2), original.slice(0, -2));
    assert.equal(report.requests.length, requests + 1);
    const request = report.requests.at(-1);
    assert.equal(request.prompt, edited);
    assert.equal(request.hasSummary, true);
    assert.equal(request.hasRawManualStart, false);
    assert.ok(!bodies.at(-1).messages.some(message => message.content === latest.content));
    return { editedPromptSent: true, previousPromptOmitted: true, checkpointRetained: true };
  });
  }
  await automaticFailureAndStop();
  await check('one-million-context-window-saves-and-restores', async () => {
    const modelRow = '.mc-item[data-model="main"]';
    const windowValue = () => page.evaluate(`(() => {
      const label = [...document.querySelectorAll(${json(modelRow + ' .mc-parameters label')})]
        .find(element => element.textContent.trim() === '上下文窗口');
      return label?.querySelector('input')?.value;
    })()`);
    const openContextSetting = async () => {
      await click('[aria-label="模型与连接"]');
      await click(modelRow + ' .mc-expand');
      await click(modelRow + ' .mc-parameters > summary');
    };
    await openContextSetting();
    await wait(async () => await windowValue() === String(fixtureContextWindow), 'Model context setting loaded');
    await page.evaluate(`(() => {
      const label = [...document.querySelectorAll(${json(modelRow + ' .mc-parameters label')})]
        .find(element => element.textContent.trim() === '上下文窗口');
      label.querySelector('input').setAttribute('data-test-context-window', '');
    })()`);
    await input('[data-test-context-window]', '1000000');
    await textClick('.mc button', '保存配置');
    await wait(() => page.evaluate('window.scodex.getModelConnection().then(c=>c.contextWindowTokens===1000000)'), 'One-million context saved');
    assert.equal(await windowValue(), '1000000');
    await click('[aria-label="关闭模型与连接"]');
    await quit(); await launch();
    assert.equal((await page.evaluate('window.scodex.getModelConnection()')).contextWindowTokens, 1_000_000);
    await openContextSetting();
    await wait(async () => await windowValue() === '1000000', 'One-million context restored in settings');
    await click('[aria-label="关闭模型与连接"]');
    return { previousValue: fixtureContextWindow, inputValue: 1_000_000, saved: true, readBack: true, restoredAfterRestart: true };
  });
}
async function automaticFailureAndStop() {
  await check('automatic-compaction-failure-recovery-and-cancellation-preserve-history', async () => {
    await switchChat('fail-chat'); const original = (await saved('fail-chat')).messages;
    const first = (await events()).length;
    const answer = await send(failurePrompt);
    const failure = (await events()).slice(first).find(event => event.type === 'context-compaction-failed');
    assert.equal(failure?.httpStatus, nativeSuite ? 401 : 500);
    await wait(async () => (await saved('fail-chat')).messages.at(-1)?.content === answer.text, 'Answer after failed automatic summary saved');
    const failed = await saved('fail-chat');
    assert.deepEqual(failed.messages.slice(0, original.length), original);
    assert.ok(failed.messages.every(message => !message.contextCheckpoint));
    failSummary = false;
    await send(recoveryPrompt);
    const checkpoint = await wait(async () => (await saved('fail-chat')).messages.at(-1)?.contextCheckpoint, 'Automatic summary on a later request saved');
    assert.equal(checkpoint.throughId, failed.messages.at(-1).id);
    assert.deepEqual((await saved('fail-chat')).messages.slice(0, original.length), original);
    const followUp = report.requests.length;
    await send('摘要恢复后继续普通请求');
    assert.deepEqual(report.requests.slice(followUp).map(request => request.kind), ['task']);
    assert.ok(report.requests.at(-1).hasSummary);
    await switchChat('cancel-chat'); const before = (await saved('cancel-chat')).messages, count = (await events()).length;
    await input(promptSelector, cancellationPrompt); await click('[aria-label="发送消息"]');
    await wait(async () => holds.size > 0, 'Held automatic summary request');
    if (!await page.evaluate('Boolean(document.querySelector(".conversation-context[open]"))')) await click('.conversation-context > summary');
    await wait(() => page.evaluate('document.querySelector(".context-compaction-status[data-state=running]")?.innerText.includes("正在自动压缩")'), 'Automatic compaction visible');
    await click('[aria-label="停止生成"]'); await settled(count, 'cancelled');
    await wait(async () => holds.size === 0 && (await saved('cancel-chat')).messages.at(-1)?.cancelled, 'Cancelled summary saved and connection closed');
    const cancelled = await saved('cancel-chat');
    assert.deepEqual(cancelled.messages.slice(0, before.length), before);
    assert.ok(cancelled.messages.every(message => !message.contextCheckpoint));
    return { errorStatus: failure.httpStatus, automaticRetryOnNextTurn: true, originalKept: true, noCheckpointOnFailureOrCancellation: true };
  });
}

async function layoutChecks() {
  await check('model-tabs-preserve-drafts-and-save-roles-independently', async () => {
    await click('[aria-label="模型与连接"]');
    await wait(() => page.evaluate('Boolean(document.querySelector(".model-config-tabs"))'), 'Model config ready');
    assert.deepEqual(await page.evaluate('[...document.querySelectorAll(".model-config-tabs [role=tab]")].map(e=>e.textContent)'), ['模型1', '模型2', '模型3', '通用设置', '用量与诊断']);
    await textClick('.model-config-details > summary', '服务信息'); await input('#model-service-note', '模型1尚未保存的备注');
    await textClick('.model-config-tabs button', '模型2'); await input('#model-subagent-api-key', 'new-two-fixture');
    await textClick('.model-key-input button', '保存模型2'); keys.subagent = 'new-two-fixture';
    await wait(() => page.evaluate('document.querySelector(".model-message")?.textContent.includes("模型2配置和密钥已单独保存")'), 'Model two saved');
    assert.equal(await page.evaluate('window.scodex.getModelConnection().then(c=>c.note)'), '原备注');
    await textClick('.model-config-tabs button', '模型3'); await input('#model-advisor-api-key', 'new-three-fixture');
    await textClick('.model-config-tabs button', '模型1'); assert.equal(await page.evaluate('document.querySelector("#model-service-note").value'), '模型1尚未保存的备注');
    await textClick('.model-key-input button', '保存模型1');
    await wait(() => page.evaluate('document.querySelector(".model-message")?.textContent.includes("模型1配置和密钥已单独保存")'), 'Model one saved');
    await textClick('.model-config-tabs button', '模型3'); assert.equal(await page.evaluate('document.querySelector("#model-advisor-api-key").value'), 'new-three-fixture');
    await textClick('.model-key-input button', '保存模型3'); keys.advisor = 'new-three-fixture';
    await wait(() => page.evaluate('document.querySelector(".model-message")?.textContent.includes("模型3配置和密钥已单独保存")'), 'Model three saved');
    await textClick('.model-config-tabs button', '通用设置'); await input('#model-image', 'optional-image-fixture');
    await textClick('.model-form-footer button', '保存配置');
    await wait(() => page.evaluate('window.scodex.getModelConnection().then(c=>c.imageModel==="optional-image-fixture")'), 'All config saved');
    await page.evaluate('document.querySelector(".model-config-tabs [aria-selected=true]").focus()');
    for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', { type, key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
    assert.equal(await page.evaluate('document.querySelector(".model-config-tabs [aria-selected=true]").textContent'), '用量与诊断');
    assert.equal(await page.evaluate('[...document.querySelectorAll(".model-config-panel")].filter(e=>!e.hidden).length'), 1);
    await click('[aria-label="关闭模型与连接"]');
    for (const role of ['subagent', 'advisor']) {
      await page.evaluate(`(()=>{const e=document.querySelector('[aria-label="选择执行模型"]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,${json(role)});e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
      await send('验证独立凭据 ' + role); assert.equal(report.requests.at(-1).role, role); assert.equal(report.requests.at(-1).credentialMatched, true);
    }
    return { categories: 5, draftRetainedAcrossTabs: true, independentSaves: 3, allConfigSaved: true, keyboardTabs: true, actualNewCredentialsUsed: ['subagent', 'advisor'] };
  });
  await check('model-layout-narrow-desktop-and-final-view', async () => {
    await click('[aria-label="模型与连接"]'); const geometry = [];
    for (const width of [600, 1280]) {
      await page.command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      for (const label of ['模型1', '模型2', '模型3', '通用设置', '用量与诊断']) {
        await textClick('.model-config-tabs button', label); await page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
        const state = await page.evaluate('(()=>{const d=document.querySelector(".model-connection-dialog"),b=d.getBoundingClientRect();const controls=[...d.querySelectorAll("input,select,button")].filter(e=>e.getBoundingClientRect().width&&getComputedStyle(e).visibility!=="hidden").map(e=>{const r=e.getBoundingClientRect();return {label:e.getAttribute("aria-label")||e.id||e.textContent,left:r.left,right:r.right,top:r.top,bottom:r.bottom}});return {width:innerWidth,height:innerHeight,documentWidth:document.documentElement.scrollWidth,bodyWidth:d.querySelector(".model-dialog-body").clientWidth,bodyScroll:d.querySelector(".model-dialog-body").scrollWidth,left:b.left,right:b.right,controls}})()');
        assert.ok(state.documentWidth <= width + 1 && state.left >= 0 && state.right <= width + 1 && state.bodyScroll <= state.bodyWidth + 1, json(state));
        for (const control of state.controls) assert.ok(control.left >= state.left && control.right <= state.right, json(control));
        const saveAll = state.controls.find(control => control.label === '保存配置');
        assert.ok(saveAll && saveAll.top > 0 && saveAll.bottom < state.height, json(saveAll));
        for (const field of ['model-api-key', 'model-subagent-api-key', 'model-advisor-api-key']) {
          const input = state.controls.find(c => c.label === field), save = state.controls.find(c => /^保存模型/.test(c.label));
          if (input && save) assert.ok(save.top >= input.bottom - 1 || save.left >= input.right - 1, json({ input, save }));
        }
        geometry.push({ width, tab: label, noHorizontalOverflow: true });
      }
    }
    await textClick('.model-config-tabs button', '模型1');
    await page.evaluate('document.querySelector(".model-dialog-body").scrollTop=0');
    const screenshot = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    report.screenshot = path.join(output, 'model-connection-final.png'); await fs.writeFile(report.screenshot, Buffer.from(screenshot.data, 'base64'));
    await click('[aria-label="关闭模型与连接"]');
    return { geometry, saveButtonDoesNotOverlapKey: true, screenshot: report.screenshot };
  });
}
async function checkLiveCommand() {
  const count = (await events()).length;
  await input(promptSelector, busyExit ? '请实际运行测试命令，核对控制台输出。'
    : '请实际运行测试命令，核对控制台输出、项目搜索和网页搜索的权限提示。');
  await click('[aria-label="发送消息"]');
  const transcript = '.assistant-message:last-of-type .assistant-transcript';
  const activity = transcript + ' > [data-operation-name="run_command"]';
  const group = transcript + ' > [data-group=steps]:has([data-operation-name=search_text])';
  const rowDetails = ' > .agent-operation-body';
  const successSelector = '[data-operation-name=run_command].succeeded';
  const groupedSuccess = group + ' ' + successSelector;
  const local = group + ' [data-operation-name=search_text].succeeded';
  const web = group + ' [data-operation-name=browser_search].failed';
  const failedCommand = group + ' [data-operation-name=run_command].failed';
  const readOpenText = (row, selector) => page.evaluate(`document.querySelector(${json(row + '[open] ' + selector)})?.innerText.trim()`);
  const detailsVisible = row => page.evaluate(`document.querySelector(${json(row + rowDetails)})?.checkVisibility({ visibilityProperty: true })`);
  const progress = () => page.evaluate(`document.querySelector(${json(transcript + ' .message-progress-label')})?.innerText`);
  const firstWait = await wait(async () => releaseCommand && await progress(), 'Visible progress before any prose');
  assert.match(firstWait, /已提交请求.*回复或操作/);
  assert.equal(await page.evaluate(`Boolean(document.querySelector(${json(transcript + ' .assistant-message-content')}))`), false);
  releaseCommand();
  const running = await wait(() => page.evaluate(`(() => {
    const row = document.querySelector(${json(activity + '.running')});
    if (!row) return false;
    const transcript = row.closest('.assistant-transcript');
    const label = transcript.querySelector('.message-progress-label')?.innerText;
    if (!label?.includes(${json(commandDirectory)})) return false;
    const summary = row.querySelector('summary');
    return { before: row.previousElementSibling?.innerText, label, expanded: row.open,
      detailVisible: row.querySelector('.activity-shell')?.checkVisibility({ visibilityProperty: true }) ?? false,
      preview: summary.innerText, height: summary.getBoundingClientRect().height };
  })()`), 'Live command names the authorized working directory');
  assert.equal(running.before, commandOpening);
  assert.match(running.label, /^正在运行项目命令/);
  assert.equal(running.expanded, false);
  assert.equal(running.detailVisible, false);
  assert.match(running.preview, /Start-Sleep/);
  assert.equal(running.height, 33);
  if (!busyExit) {
    await click(activity + '.running > summary');
    assert.equal(await readOpenText(activity + '.running', '.agent-shell-heading'), 'Shell');
    assert.equal(await readOpenText(activity + '.running', '.agent-exit-code'), '等待进程退出');
  }
  const secondWait = await wait(async () => releaseCommandReply && await progress(), 'Waiting for model after real command exits');
  assert.match(secondWait, /第 2 轮.*下一步/);
  assert.doesNotMatch(secondWait, /正在运行/);
  if (busyExit) {
    const exitDraft = '正在运行时新输入的草稿。';
    await input(promptSelector, exitDraft);
    await quit();
    const exitCode = app.exitCode;
    assert.equal(exitCode, 0);
    await wait(() => holds.size === 0, 'Upstream connection closed');
    const stopped = (await saved('mid-chat')).messages.at(-1);
    assert.equal(stopped.pending, undefined);
    assert.equal(stopped.cancelled, true);
    assert.match(stopped.content, new RegExp(commandOpening));
    assert.equal((await saved('mid-chat')).draft, exitDraft);
    await launch();
    assert.equal(await page.evaluate(`document.querySelector(${json(promptSelector)}).value`), exitDraft);
    await click('[aria-label="接续已停止的任务"]');
    await settled(0);
    const finished = await wait(async () => {
      const current = (await saved('mid-chat')).messages.at(-1);
      return !current.pending && current.content.includes('测试命令已完成。') && current;
    }, 'Resumed answer is saved to the conversation');
    assert.equal(finished.id, stopped.id);
    assert.match(finished.content, /测试命令已完成/);
    assert.equal(finished.operations.filter(item => item.name === 'run_command' && item.status === 'succeeded').length, 1);
    return { firstWait, running, secondWait, exitCode, draftRestored: true, checkpointResumed: true, commandRequests: bodies.length };
  }
  const readOutput = row => readOpenText(row, '.agent-operation-output');
  assert.equal(await readOutput(activity + '.succeeded'), commandOutput);
  assert.equal(await readOpenText(activity + '.succeeded', '.agent-exit-code'), '0');
  releaseCommandReply();
  const groupBeforeClick = await wait(() => page.evaluate(`(() => {
    const group = document.querySelector(${json(group)});
    if (!group?.querySelector('[data-operation-name=run_command].running')) return false;
    return { open: group.open, visible: group.querySelector('.agent-command-operation').checkVisibility(), caption: group.querySelector('summary').innerText };
  })()`), 'Live tool group displayed');
  assert.equal(groupBeforeClick.open, true, 'The visible command stays open as subsequent calls join the running group');
  assert.equal(groupBeforeClick.visible, true);
  assert.match(groupBeforeClick.caption, /进行中/);
  await page.evaluate(`document.querySelector(${json(group + ' > summary')}).scrollIntoView({ block: 'center' })`);
  const capture = await page.command('Page.captureScreenshot', { format: 'png', fromSurface: true });
  await fs.writeFile(path.join(output, 'running-commands.png'), Buffer.from(capture.data, 'base64'), { flag: 'wx' });
  await click(group + ' > summary');
  assert.equal(await page.evaluate(`document.querySelector(${json(group)}).open`), false);
  await click(group + ' > summary');
  const grouped = await wait(() => page.evaluate(`(() => {
    const group = document.querySelector(${json(group + '[open]')});
    if (!group?.querySelector('[data-operation-name=run_command].running')) return false;
    const rows = [...group.querySelectorAll(':scope > .agent-operation-body > .agent-operation')];
    return { names: rows.map(row => row.dataset.operationName), expanded: rows.map(row => row.open),
      heights: rows.map(row => row.querySelector('summary').getBoundingClientRect().height) };
  })()`), 'Consecutive live commands and searches are visible as rows');
  assert.deepEqual(grouped.names, ['run_command', 'search_text', 'browser_search', 'run_command']);
  assert.deepEqual(grouped.expanded, [true, false, false, false]);
  assert.ok(grouped.heights.every(height => height === 33), json(grouped.heights));
  assert.equal(await readOutput(groupedSuccess), commandOutput);
  await click(groupedSuccess + ' > summary');
  for (const row of [groupedSuccess, local, web, group + ' [data-operation-name=run_command].running']) {
    assert.equal(await detailsVisible(row), false);
  }
  const finalWait = await wait(async () => releaseFinalCommandReply && await progress(), 'Waiting for model after grouped tools exit');
  assert.match(finalWait, /第 3 轮.*下一步/);
  assert.equal(await page.evaluate(`document.querySelector(${json(group)})?.open`), true);
  assert.equal(await detailsVisible(failedCommand), false);
  const listing = group + ' .activity-files[data-operation-name=list_directory]';
  assert.equal(await page.evaluate(`document.querySelector(${json(listing + ' .activity-target')})?.textContent`), commandDirectory);
  assert.equal(await page.evaluate(`document.querySelectorAll(${json(transcript + ' .agent-command-operation')}).length`), 3);
  await click(group + ' > summary');
  releaseFinalCommandReply();
  await settled(count);
  assert.equal(await progress(), '用时');
  const finishedTime = transcript + ' .message-progress[data-state="complete"] .message-finished-at';
  assert.ok(await page.evaluate(`document.querySelector(${json(finishedTime)})?.dateTime`));
  assert.match(await page.evaluate(`document.querySelector(${json(group + ' > summary')}).getAttribute('aria-label')`), /失败/);
  assert.equal(await page.evaluate(`document.querySelectorAll(${json(group + ' .activity-row.failed')}).length`), 2);
  assert.equal(await page.evaluate(`document.querySelector(${json(group)})?.open`), false);
  await click(group + ' > summary');
  for (const row of [groupedSuccess, local, web, failedCommand]) assert.equal(await detailsVisible(row), false);
  await click(groupedSuccess + ' > summary');
  assert.equal(await readOutput(groupedSuccess), commandOutput);
  assert.equal(await readOpenText(groupedSuccess, '.agent-exit-code'), '0');
  const shellStatus = groupedSuccess + ' .activity-shell-status';
  assert.match(await page.evaluate(`document.querySelector(${json(shellStatus)}).getAttribute('aria-label')`), /工作目录.*tool-fixture.*退出码 0/s);
  await click(groupedSuccess + ' > summary');
  await click(local + ' > summary');
  assert.equal(await readOutput(local), transcriptSearchLine);
  assert.match(await readOpenText(local, '.agent-tool-details'), /搜索范围.*tool-fixture/s);
  await click(local + ' > summary');
  assert.match(await page.evaluate(`document.querySelector(${json(web + ' > summary')}).innerText`), /失败.*Scodex transcript test/s);
  await click(web + ' > summary');
  assert.match(await readOutput(web), /浏览器权限中禁止访问/);
  await click(web + ' > summary');
  await click(failedCommand + ' > summary');
  assert.match(await readOutput(failedCommand), new RegExp(transcriptCommandFailure));
  assert.equal(await readOpenText(failedCommand, '.agent-exit-code'), '7');
  const entries = (await wait(async () => {
    const message = (await saved('mid-chat')).messages.at(-1);
    return message.content.endsWith('本轮验收已完成。') && !message.pending && message.operations;
  }, 'Completed operations persisted'));
  assert.equal(await page.evaluate(`document.querySelectorAll(${json(listing)}).length`), 1);
  assert.equal(entries.find(item => item.name === 'list_directory').status, 'succeeded');
  assert.equal(entries.filter(item => item.name === 'run_command').length, 3);
  assert.match(entries.find(item => item.detail === transcriptReadCommand).output, new RegExp(transcriptQuery));
  assert.equal(entries.find(item => item.name === 'browser_search').detail, transcriptWebQuery);
  assert.equal(entries.find(item => item.name === 'search_text').output, transcriptSearchLine);
  return { firstWait, running, groupBeforeClick, grouped, secondWait, finalWait, nativeDirectoryRows: 1, shellRows: 3, commandOutput, exitCodes: [0, 7], projectSearch: transcriptSearchLine,
    webSearchBlockedAndRecorded: true, modelRequests: bodies.length, persisted: true };
}
const timeoutCases = timeoutTeam ? [scope] : ['timeout-recover', 'timeout-repeat', 'timeout-summary', 'timeout-new'];
const timeoutAttachment = 'synthetic-project.txt';
const timeoutAttachmentContent = 'PROJECT_ATTACHMENT_524_91';
const commandFile = 'command-receipt.txt';
const commandReceipt = 'PROJECT_COMMAND_524_19';
const recoveryCommand = `Add-Content -LiteralPath '${commandFile}' -Value '${commandReceipt}'; Write-Output '${commandReceipt}'`;
const recoveryReply = '已核对项目附件。\n\n- **项目命令**执行一次。\n- 标记为 `PROJECT_COMMAND_524_19`。';
const recoveryOpening = '我先运行项目验收命令。';
const timeoutPrompt = kind => kind === 'timeout-recover' || timeoutTeam ? `请实际运行测试命令。验收项目 ${kind}，核对附件和操作结果。` : `验收项目 ${kind}。核对附件和操作结果，完成后报告。`;

async function handleTimeoutFixture(body, request, text, res) {
  if (body.messages.some(message => message.role === 'user' && message.content === '你好')) {
    request.kind = 'probe';
    assert.equal(body.messages.length, 2);
    assert.ok(body.tools.some(tool => tool.function.name === 'connection_probe'));
    respond(res, '你好');
    return;
  }
  const isSummary = request.kind === 'summary';
  const kind = timeoutCases.find(id => text.includes(isSummary ? id + '-0' : timeoutPrompt(id)));
  assert.ok(kind, 'Unexpected fixture request');
  request.case = kind;
  request.messageSize = text.length;
  const count = report.requests.filter(item => item.case === kind && item.kind === request.kind).length;
  const fail = (status, message) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(json({ error: { message } }));
  };
  const tool = (id, name, args, opening = '') => {
    const call = { index: 0, id, type: 'function', function: { name, arguments: json(args) } };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (opening) res.write('data: ' + json({ choices: [{ delta: { content: opening }, finish_reason: null }] }) + '\n\n');
    res.end('data: ' + json({ choices: [{ delta: { tool_calls: [call] }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
  };
  if (isSummary) {
    assert.equal(request.toolCount, 0);
    assert.ok((body.max_tokens ?? body.max_completion_tokens) <= 1024);
    assert.equal(text.includes(commandReceipt), false);
    assert.equal(text.includes(timeoutPrompt(kind)), false);
    assert.equal(text.includes(timeoutAttachmentContent), false);
    if (kind === 'timeout-summary') fail(500, 'Controlled summary rejection');
    else respond(res, '合成项目旧记录。继续当前核对并保留本轮证据。');
    return;
  }
  if (timeoutTeam) {
    assert.ok(String(body.messages[0]?.content).includes('只读候选分析者'));
    assert.ok(body.tools.some(tool => tool.function.name === 'read_file'));
    assert.ok(!body.tools.some(tool => tool.function.name === 'run_command'));
    if (request.role === 'subagent') respond(res, '模型2已经完成项目资料候选。');
    else fail(524, 'Controlled candidate upstream timeout');
    return;
  }
  if (kind !== 'timeout-recover') {
    fail(524, 'Controlled project upstream timeout');
    return;
  }
  assert.ok(text.includes(timeoutAttachmentContent), 'Current attachment kept in all project requests');
  const args = { command: recoveryCommand, cwd: '.', timeout_ms: 15000 };
  const evidence = id => JSON.parse(body.messages.find(message => message.tool_call_id === id)?.content || '{}');
  if (count === 1) {
    assert.ok(text.includes(kind + '-0'));
    assert.ok(body.tools.some(entry => entry.function.name === 'run_command'));
    tool('timeout-original', 'run_command', args, recoveryOpening + '\n\n');
  } else if (count === 2) {
    assert.match(evidence('timeout-original').output, new RegExp(commandReceipt));
    fail(524, 'Controlled project upstream timeout');
  } else if (count === 3) {
    assert.ok(request.hasSummary);
    assert.equal(body.messages.some(message => typeof message.content === 'string' && message.content.startsWith(kind + '-0：')), false);
    assert.match(evidence('timeout-original').output, new RegExp(commandReceipt));
    assert.ok(request.messageSize < report.requests.find(item => item.case === kind && item.kind === 'task' && item.hasSummary === false).messageSize);
    tool('timeout-duplicate', 'run_command', args);
  } else if (count === 4) {
    assert.equal(evidence('timeout-duplicate').loop_replay_blocked, true);
    tool('timeout-wrong-directory', 'list_directory', { path: commandFile });
  } else {
    assert.equal(count, 5);
    assert.match(evidence('timeout-wrong-directory').error, /不是目录.*读取文件请使用 read_file/);
    respond(res, recoveryReply);
  }
}

async function timeoutChecks() {
  await check('short-connection-test-succeeds-on-the-same-chat-interface', async () => {
    const probe = await page.evaluate('window.scodex.testModelConnection()');
    assert.equal(probe.status, 'succeeded');
    assert.equal(probe.httpStatus, 200);
    assert.equal(probe.model, 'context-main');
    assert.equal(report.requests[0].kind, 'probe');
    return { model: probe.model, httpStatus: probe.httpStatus };
  });
  let answer;
  const recoveryCase = timeoutCases[0];
  await check('project-timeout-compacts-only-old-history-and-completed-command-runs-once', async () => {
    await dragFiles(promptSelector, [timeoutAttachment]);
    await wait(() => page.evaluate(`document.body.innerText.includes(${json(timeoutAttachment)})`), 'Attached synthetic file');
    const start = (await events()).length;
    const done = await send(timeoutPrompt(recoveryCase));
    const observed = (await events()).slice(start);
    assert.equal(observed.filter(event => event.type === 'context-compacted' && event.stage === 'timeout-recovery').length, 1);
    assert.ok(done.text.endsWith(recoveryReply));
    assert.deepEqual((await fs.readFile(path.join(workspace, commandFile), 'utf8')).trim().split(/\r?\n/), [commandReceipt]);
    answer = await wait(async () => {
      const chat = await saved(recoveryCase + '-chat');
      const last = chat?.messages.at(-1);
      return last?.content === done.text && !last.pending && last;
    }, 'Persisted completed recovery');
    const row = '[data-message-id=' + json(answer.id) + ']';
    const stepGroup = row + ' .assistant-transcript [data-group=steps]:has([data-operation-name=run_command])';
    await wait(() => page.evaluate(`document.querySelector(${json(stepGroup)})?.open === false`), 'Command group defaults to collapsed');
    await click(stepGroup + ' > summary');
    const command = stepGroup + ' [data-operation-name=run_command].succeeded';
    await click(command + ' > summary');
    assert.equal(await page.evaluate(`document.querySelector(${json(command + ' .agent-operation-output')})?.innerText.trim()`), commandReceipt);
    const rendered = await page.evaluate(`Array.from(document.querySelectorAll(${json(row + ' .assistant-message-content')}), e => e.innerText).join(String.fromCharCode(10))`);
    assert.match(rendered, /我先运行项目验收命令。/);
    assert.match(rendered, /项目命令执行一次。/);
    assert.match(rendered, /PROJECT_COMMAND_524_19/);
    await page.evaluate('Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: async value => { window.__timeoutCopied = value; } })');
    await click(row + ' [aria-label="复制回答"]');
    const copied = await wait(() => page.evaluate('window.__timeoutCopied'), 'Copy button delivered answer');
    assert.equal(copied, done.text);
    return { commandExecutions: 1, copyMatchesModel: true, replySha256: crypto.createHash('sha256').update(done.text).digest('hex') };
  });
  for (const [kind, taskCount, summaryCount] of [['timeout-repeat', 2, 1], ['timeout-summary', 1, 1], ['timeout-new', 1, 0]]) {
    await check(kind + '-stops-with-actionable-failure', async () => {
      await switchChat(kind + '-chat');
      const terminal = await send(timeoutPrompt(kind), 'error');
      const requests = report.requests.filter(item => item.case === kind);
      assert.equal(requests.filter(item => item.kind === 'task').length, taskCount);
      assert.equal(requests.filter(item => item.kind === 'summary').length, summaryCount);
      const message = terminal.message || terminal.error || '';
      assert.match(message, /HTTP 524.*保留/);
      const chat = await saved(kind + '-chat');
      if (kind !== 'timeout-new') assert.ok(chat.messages.some(item => item.id === kind + '-0'));
      return { taskCount, summaryCount, message };
    });
  }
  await check('restart-preserves-original-project-history-attachment-and-final-answer', async () => {
    const previousRequests = report.requests.length;
    await quit();
    await launch();
    await switchChat(recoveryCase + '-chat');
    const row = '[data-message-id=' + json(answer.id) + ']';
    await wait(() => page.evaluate(`document.querySelector(${json(row)})?.innerText.includes('项目命令执行一次。')`), 'Final answer visible after restart');
    const chat = await saved(recoveryCase + '-chat');
    assert.equal(chat.messages.find(item => item.id === answer.id).content, answer.content);
    assert.ok(chat.messages.some(item => item.id === recoveryCase + '-0'));
    assert.ok(chat.messages.some(item => item.role === 'user' && item.attachments?.some(attachment => attachment.name === timeoutAttachment)));
    assert.equal(report.requests.length, previousRequests);
    return { persistedAnswer: true, retainedHistory: true, retainedAttachment: true, replayedRequests: 0 };
  });
}

function handleResponsesFixture(req, res, body) {
  assert.equal(req.headers.authorization, 'Bearer ' + keys.main);
  assert.equal(body.model, 'context-main');
  assert.ok(Array.isArray(body.input));
  bodies.push(body);
  const step = bodies.length;
  report.requests.push({ kind: req.url.endsWith('/compact') ? 'automatic-compaction' : 'responses',
    route: req.url, streaming: body.stream === true, threshold: body.context_management?.[0]?.compact_threshold,
    replayTypes: body.input.map(item => item.type || item.role) });
  if (step === 1) {
    assert.equal(req.url, '/v1/responses/compact');
    assert.ok(body.input.some(item => typeof item.content === 'string' && item.content.startsWith('auto-0：')));
    assert.ok(!body.input.some(item => item.role === 'system' || String(item.content).startsWith(midPrompt)));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(json({ output: [autoWindowItem, responsesUpdate] }));
    return;
  }
  assert.equal(req.url, '/v1/responses');
  assert.equal(body.stream, true);
  assert.equal(body.store, false);
  assert.equal(typeof body.instructions, 'string');
  assert.equal(body.context_management, undefined);
  let reply = responsesReply;
  let items;
  if (step === 2) {
    assert.ok(body.input.some(item => String(item.content).startsWith(midPrompt)));
    assert.deepEqual(body.input.slice(0, 2), [autoWindowItem, responsesUpdate]);
    assert.ok(body.tools.some(tool => tool.type === 'function' && tool.name === 'read_file'));
    items = [responsesToolCall];
    reply = '';
  } else if (step === 3) {
    assert.deepEqual(body.input.slice(0, 2), [autoWindowItem, responsesUpdate]);
    const callIndex = body.input.findIndex(item => item.type === 'function_call');
    assert.deepEqual(body.input[callIndex], responsesToolCall);
    assert.equal(body.input[callIndex + 1].type, 'function_call_output');
    assert.equal(body.input[callIndex + 1].call_id, responsesToolCall.call_id);
    assert.match(body.input[callIndex + 1].output, new RegExp(responsesMarker));
  } else if (step === 4) {
    assert.equal(body.input[0].type, 'message');
    assert.ok(body.input[0].content.startsWith('manual-0：'));
    assert.deepEqual(body.input[1], manualWindowItem);
    assert.ok(!body.input.some(item => typeof item.content === 'string' && item.content.startsWith('manual-7：')));
    assert.ok(body.input.some(item => item.content === legacyReopenPrompt));
    assert.ok(!body.input.some(item => item.content === '/compact'));
  } else {
    assert.equal(step, 5);
    assert.deepEqual(body.input.slice(0, 2), [autoWindowItem, responsesUpdate]);
    assert.ok(!body.input.some(item => typeof item.content === 'string' && item.content.startsWith('auto-0：')));
    assert.ok(body.input.some(item => item.content === responsesReply || String(item.content).startsWith(responsesReply)));
    assert.ok(body.input.some(item => item.content === autoReopenPrompt));
  }
  items ||= [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: reply }] }];
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  if (reply) res.write('data: ' + json({ type: 'response.output_text.delta', delta: reply }) + '\n\n');
  for (const item of items) res.write('data: ' + json({ type: 'response.output_item.done', item }) + '\n\n');
  res.end('data: ' + json({ type: 'response.completed', response: { status: 'completed', model: 'context-main', output: items } }) + '\n\n');
}

async function responsesContextChecks() {
  let automaticCheckpoint;
  await check('responses-auto-compaction-continues-with-real-tool-output', async () => {
    await switchChat('auto-chat');
    const original = (await saved('auto-chat')).messages;
    assert.equal((await send(midPrompt + '合成长输入用于校验压缩窗口。'.repeat(110))).text, responsesReply);
    const answer = await wait(async () => {
      const entry = (await saved('auto-chat')).messages.at(-1);
      return !entry.pending && entry.content === responsesReply && entry.contextCheckpoint && entry;
    }, 'Automatic Responses checkpoint persisted');
    assert.equal(answer.contextCheckpoint.engine, 'responses');
    automaticCheckpoint = answer.contextCheckpoint;
    assert.deepEqual(answer.contextCheckpoint.window, [autoWindowItem, responsesUpdate]);
    assert.equal(answer.operations.filter(item => item.name === 'read_file' && item.status === 'succeeded').length, 1);
    assert.ok(answer.operations.some(item => item.name === 'context_compaction' && item.detail.includes('加密压缩项')));
    await wait(() => page.evaluate('document.body.innerText.includes("上下文已自动压缩")'), 'Responses compaction visible in the transcript');
    assert.deepEqual((await saved('auto-chat')).messages.slice(0, original.length), original);
    return { originalMessages: original.length, requests: bodies.length, reads: 1, checkpointRetained: true };
  });
  await check('responses-legacy-and-automatic-checkpoints-reused-after-restart', async () => {
    await quit();
    const file = path.join(profile, 'conversations.json');
    const library = JSON.parse(await fs.readFile(file, 'utf8'));
    const legacy = library.conversations.find(chat => chat.id === 'manual-chat');
    const { messages, historyIds } = compactionHistory(legacy.messages);
    // Seed the removed command's historical records without sending a request.
    const checkpoint = createResponsesCheckpoint(messages, historyIds, { scope: automaticCheckpoint.scope, binding: automaticCheckpoint.binding,
      window: [{ type: 'message', ...messages[0] }, manualWindowItem] });
    attachLegacyCompaction(legacy, checkpoint);
    await fs.writeFile(file, json(library));
    const original = legacy.messages;
    await launch(); await switchChat('manual-chat');
    assert.equal((await send(legacyReopenPrompt)).text, responsesReply);
    assert.deepEqual((await saved('manual-chat')).messages.slice(0, original.length), original);
    await switchChat('auto-chat');
    assert.equal((await send(autoReopenPrompt)).text, responsesReply);
    assert.equal(bodies.length, 5);
    return { originalMessages: original.length, requests: bodies.length, legacyWindowReused: true, automaticWindowReused: true };
  });
}

async function nativeContextChecks() {
  await check('legacy-codex-checkpoint-is-reused-after-restart', async () => {
    const config = await page.evaluate('window.scodex.getModelConnection()');
    const service = config.directory?.services.find(item => item.id === config.directory.bindings.main);
    const connection = { serviceId: service?.id || 'legacy-main', endpoint: config.baseUrl + '/chat/completions',
      model: config.model, apiProtocol: config.apiProtocol || 'chat', toolProtocol: config.toolProtocol,
      proxyUrl: service?.proxyUrl || undefined };
    if (service) {
      const revision = config.serviceRevisions?.[service.id];
      assert.ok(revision, "Configured fixture credential has a revision");
      connection.accountBinding = historyHash([service.id, service.baseUrl, service.proxyUrl || '', revision, connection.apiProtocol]);
    } else {
      connection.accountBinding = historyHash([connection.serviceId, connection.endpoint, connection.apiProtocol, keys.main]);
    }
    const checkpointScope = historyHash(['context-project', await fs.realpath(workspace), 'chat-only', connectionContextBinding(connection)]);
    await quit();
    const file = path.join(profile, 'conversations.json');
    const library = JSON.parse(await fs.readFile(file, 'utf8'));
    const legacy = library.conversations.find(chat => chat.id === 'manual-chat');
    const { messages, historyIds } = compactionHistory(legacy.messages);
    const checkpoint = createNativeCheckpoint(messages, historyIds, {
      scope: checkpointScope, summary, messages: [{ role: 'user', content: summary }],
    });
    assert.equal(checkpoint.engine, 'codex');
    assert.equal(checkpoint.throughId, 'manual-7');
    attachLegacyCompaction(legacy, checkpoint);
    const original = legacy.messages;
    await fs.writeFile(file, json(library));
    await launch(); await switchChat('manual-chat');
    assert.equal(report.requests.length, 0);
    await send('请只总结此前交接的要点。');
    assert.deepEqual(report.requests.map(request => request.kind), ['task']);
    assert.ok(report.requests.at(-1).hasSummary);
    assert.ok(!report.requests.at(-1).hasRawManualStart, 'Covered history stays in local chat');
    assert.ok(!bodies.at(-1).messages.some(msg => msg.content === '/compact' || String(msg.content).startsWith('manual-7：')));
    assert.deepEqual((await saved('manual-chat')).messages.slice(0, original.length), original);
    return { completeChatRetained: true, restartReusesCodexReplacement: true };
  });
  await automaticFailureAndStop();
}

async function handleNativeReview(res, body, text, request) {
  const step = bodies.length;
  assert.doesNotMatch(text, new RegExp(rawReviewMarker));
  if (step > 3) {
    assert.ok(request.hasSummary);
    assert.ok(!body.messages.some(item => String(item.content).startsWith('review-7：')));
    if (step !== 4) return respond(res, '已核对重启后的上下文。');
    const split = reviewResult.indexOf('::code-comment') + '::code-comment{title="'.length;
    const frame = (content, finish_reason) => 'data: ' + json({ choices: [{ delta: { content }, finish_reason }] }) + '\n\n';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(frame(reviewResult.slice(0, split), null));
    holds.add(res);
    await new Promise(resolve => { releaseReviewAnswer = resolve; res.once('close', resolve); });
    holds.delete(res);
    if (!res.destroyed) res.end(frame(reviewResult.slice(split), 'stop') + 'data: [DONE]\n\n');
    return;
  }
  if (step === 3) {
    assert.equal(request.kind, 'summary');
    assert.equal(request.toolCount, 0);
    assert.match(text, /return 42/);
    return respond(res, summary);
  }
  assert.equal(request.kind, 'task');
  assert.ok(!body.tools.some(tool => ['write_file', 'edit_file'].includes(tool.function.name)));
  assert.equal(body.stream_options, undefined);
  if (step === 1) {
    assert.match(text, /earlier evidence/);
    if (reviewDirectoryTiming) {
      const system = body.messages.find(item => item.role === 'system')?.content || '';
      const hint = system.split('\n').find(line => line.startsWith('{"items":'));
      assert.ok(hint, 'The first review round must include bounded root metadata');
      const index = JSON.parse(hint);
      assert.deepEqual(index, { items: Object.keys(reviewFiles).map(name => ({ name, directory: false })), truncated: false });
      assert.doesNotMatch(system, /return 42|assert\.equal\(quote/);
      report.reviewDirectory = index;
    }
    report.requestedInlineComments = text.includes('::code-comment');
    assert.ok(body.tools.some(tool => tool.function.name === 'read_files'));
  } else {
    const batch = JSON.parse(body.messages.find(item => item.role === 'tool').content);
    assert.deepEqual(batch.reads.map(item => item.path), Object.keys(reviewFiles));
    assert.ok(batch.reads[0].content.includes('2:   return 42;\n3: }'));
    holds.add(res);
    await new Promise(resolve => { releaseReview = resolve; res.once('close', resolve); });
    holds.delete(res);
    if (res.destroyed) return;
  }
  const call = { index: 0, id: `review-read-${step}`, type: 'function', function: step === 1
    ? { name: 'read_files', arguments: json({ files: [{ path: 'delegate.js', max_lines: 2 }, { path: 'delegate.js', start_line: 2, max_lines: 2 }, { path: 'verify.js' }] }) }
    : { name: 'read_file', arguments: json({ path: 'verify.js' }) } };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write('data: ' + json({ choices: [{ delta: { tool_calls: [call] }, finish_reason: 'tool_calls' }] }) + '\n\n');
  await new Promise(resolve => setTimeout(resolve, 35));
  const input = step === 1 ? reviewLimit - 2000 : reviewLimit;
  res.end('data: ' + json({ choices: [], usage: { prompt_tokens: input, completion_tokens: 15, total_tokens: input + 15,
    prompt_tokens_details: { cached_tokens: 1200 }, completion_tokens_details: { reasoning_tokens: 9 } } }) + '\n\ndata: [DONE]\n\n');
}

async function nativeReviewChecks() {
  await check('default connection aligns auto compact, keeps original evidence and shows the real waiting round', async () => {
    await switchChat('review-chat');
    const original = (await saved('review-chat')).messages;
    assert.ok(original.at(-1).operations[0].output.includes(rawReviewMarker));
    const count = (await events()).length;
    await input(promptSelector, '检查一遍代码质量给出合理方案，只读取证，不要修改项目文件。');
    await click('[aria-label="发送消息"]');
    const waitLabel = await wait(async () => {
      if (report.fixtureError) throw new Error(report.fixtureError);
      const terminal = (await events()).slice(count).find(item => ['error', 'cancelled', 'complete'].includes(item.type));
      if (terminal) throw new Error('Expected an active second round: ' + (terminal.message || terminal.type));
      if (!releaseReview) return false;
      return page.evaluate(`document.querySelector('.assistant-transcript .message-progress[data-state="running"]')?.innerText.includes('第 2 轮') && document.querySelector('.assistant-transcript .message-progress[data-state="running"]').innerText`);
    }, 'Waiting label after batch reading');
    assert.match(waitLabel, /第 2 轮.*等待模型返回下一步/s);
    assert.doesNotMatch(waitLabel, /已批量读取文件/);
    assert.match(waitLabel, /等待.*总用时/s);
    await page.evaluate(`document.querySelector('.assistant-transcript .message-progress[data-state="running"]').scrollIntoView({ block: 'center' })`);
    const screenshot = path.join(output, 'native-review-waiting.png');
    const capture = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    await fs.writeFile(screenshot, Buffer.from(capture.data, 'base64'), { flag: 'wx' });
    releaseReview();
    await wait(() => releaseReviewAnswer && page.evaluate(`Array.from(document.querySelectorAll('.assistant-message-content')).some(node => node.innerText.includes('已核对 delegate.js 和 verify.js'))`), 'Prose while final stream is still open');
    assert.equal(await page.evaluate(`document.querySelectorAll('.review-comment').length`), 0, 'No actionable card from a partial directive');
    assert.equal(await page.evaluate(`document.querySelector('.message-list').innerText.includes('::code-comment{')`), false);
    releaseReviewAnswer();
    const answer = await settled(count);
    assert.match(answer.text, /未修改项目/);
    assert.deepEqual(report.requests.map(item => item.kind), ['task', 'task', 'summary', 'task']);
    const allEvents = await events();
    const compaction = allEvents.filter(item => item.type === 'context-compacted');
    assert.equal(compaction.length, 1);
    assert.equal(compaction[0].mode, 'auto');
    assert.equal(compaction[0].checkpoint.engine, 'codex');
    assert.equal(allEvents.filter(item => item.type === 'operation' && item.operation.name === 'read_files' && item.operation.status === 'succeeded').length, 1);
    const after = await wait(async () => {
      const chat = await saved('review-chat');
      const last = chat?.messages.at(-1);
      return last?.role === 'assistant' && last.content === answer.text && last.contextCheckpoint && chat;
    }, 'Review answer and native checkpoint saved');
    assert.deepEqual(after.messages.slice(0, original.length), original);
    assert.match(after.messages.at(-1).contextCheckpoint.summary, /E123/);
    const usage = await page.evaluate('window.scodex.getModelUsage()');
    assert.ok(usage.records.some(item => item.usage?.cachedInputTokens === 1200 && item.usage.reasoningOutputTokens === 9));
    assert.equal(usage.records.filter(item => item.requestKind === 'compact').length, 1);
    const inputBytes = bodies.slice(0, 4).map(body => Buffer.byteLength(json(body.messages)));
    assert.ok(inputBytes[3] < inputBytes[1], 'First ordinary request after compaction must carry a smaller input');
    for (const [file, content] of Object.entries(reviewFiles)) assert.equal(await fs.readFile(path.join(workspace, file), 'utf8'), content);
    return { waitLabel, screenshot, inputBytes, requests: report.requests.map(item => item.kind), lateUsageRetained: true, transcriptPreserved: true, workspaceUnchanged: true };
  });
  await check('review body and structured comments navigate to exact source lines', async () => {
    const visible = await page.evaluate(`({cards:document.querySelectorAll('.review-comment').length,raw:document.querySelector('.message-list').innerText.includes('::code-comment{'),table:document.querySelectorAll('table .message-path-link').length})`);
    assert.deepEqual(visible, { cards: 2, raw: false, table: 1 }, 'Review must show two cards, not protocol text, and a line link in the table');
    assert.equal(report.requestedInlineComments, true, 'The selected model receives the review presentation contract');
    const locate = async (selector, line, expected) => {
      await click(selector);
      return wait(() => page.evaluate(`(()=>{const e=document.querySelector('.source-reference-row[data-line="${line}"]');return document.activeElement===e && e?.textContent.includes(${json(expected)})})()`), 'Exact source line ' + line);
    };
    await locate('table .message-path-link', 2, 'return 42');
    const range = await page.evaluate('[...document.querySelectorAll(".source-reference-row.is-target")].map(e=>Number(e.dataset.line))');
    assert.deepEqual(range, [2, 3]);
    await locate('.review-comment:nth-child(2) .review-comment-jump', 1, 'assert.equal');
    for (const [label, expected] of [['文件不存在','不存在'], ['行号越界','超出'], ['项目之外','当前项目']]) {
      await click('.assistant-message-content .message-path-link[aria-label^=' + json('定位源码：' + label + '，') + ']');
      await wait(() => page.evaluate(`document.querySelector('.source-reference [role=alert]')?.textContent.includes(${json(expected)})`), label);
      assert.equal(await page.evaluate('document.querySelectorAll(".source-reference-row").length'), 0);
    }
    await locate('.review-comment:nth-child(1) .review-comment-jump', 2, 'return 42');
    const screenshot = path.join(output, 'native-review-source-reference.png');
    const capture = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    await fs.writeFile(screenshot, Buffer.from(capture.data, 'base64'), { flag: 'wx' });
    return { ...visible, range, firstLine: 2, secondFileLine: 1, missingRejected: true, invalidLineRejected: true, outsideRejected: true, screenshot };
  });
  await check('automatic replacement survives desktop restart and lean review does not restore old tool output', async () => {
    await quit(); await launch(); await switchChat('review-chat');
    await wait(() => page.evaluate('document.querySelectorAll(".review-comment").length===2'), 'Saved review cards after restart');
    await click('.review-comment:nth-child(1) .review-comment-jump');
    await wait(() => page.evaluate('document.activeElement?.classList.contains("source-reference-row") && document.activeElement.dataset.line === "2"'), 'Saved reference opens exact source after restart');
    await send('检查代码质量，核对重启后的压缩上下文。');
    assert.equal(report.requests.length, 5);
    assert.ok(report.requests.at(-1).hasSummary);
    return { requests: report.requests.length, resumedReplacement: true, sourceReferenceRestored: true };
  });
  await check('detached review opens its cited file and rejects uncited line changes', async () => {
    await page.evaluate('window.scodex.openWorkspaceWindow("chat","review-chat")');
    const childTarget = await wait(async () => (await fetch(`http://127.0.0.1:${reviewPort}/json/list`).then(response => response.json())).find(item => item.url.includes('workspaceWindow=chat')), 'Detached chat window');
    const childSocket = new WebSocket(childTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { childSocket.addEventListener('open', resolve, { once: true }); childSocket.addEventListener('error', reject, { once: true }); });
    const child = connect(childSocket);
    try {
      const id = (await saved('review-chat')).messages.findLast(item => item.content === reviewResult).id;
      await wait(() => child.evaluate('document.querySelectorAll(".review-comment").length === 2'), 'Detached comments');
      const invalid = await child.evaluate(`window.scodexWindow.action(${json({ type: 'source-reference', messageId: id, reference: { path: 'delegate.js', line: 3 } })}).then(()=>'', e=>e.message)`);
      assert.match(invalid, /不属于当前聊天/);
      await child.evaluate(`document.querySelector('.review-comment:nth-child(2) .review-comment-jump').click()`);
      await wait(() => page.evaluate(`document.activeElement?.classList.contains('source-reference-row') && document.activeElement?.dataset.line === '1' && document.activeElement.textContent.includes('assert.equal')`), 'Detached target in main workbench');
    } finally { childSocket.close(); }
    return { transfer: true, uncitedPositionDenied: true };
  });
}

async function main() {
  try {
    await setup(); await check('electron-and-isolated-profile', launch); await configure();
    if (solSuite) await solContextChecks();
    else if (responsesSuite) await responsesContextChecks();
    else if (nativeSuite) await nativeContextChecks();
    else if (nativeReview) await nativeReviewChecks();
    else if (timeoutTeam) await check('candidate-timeout-keeps-peer-result-and-offers-continue', async () => {
      const error = await send(timeoutPrompt(timeoutCases[0]), 'error');
      assert.match(error.message, /模型1.*HTTP 524.*已保留已完成的候选/);
      assert.equal(error.resumable, true);
      assert.deepEqual(report.requests.filter(item => item.role === 'main').map(item => item.kind), ['task', 'summary', 'task']);
      assert.deepEqual(report.requests.filter(item => item.role === 'subagent').map(item => item.kind), ['task']);
      const candidate = (await events()).find(event => event.type === 'operation' && event.operation.name === 'independent_model' && event.operation.status === 'succeeded');
      assert.match(candidate?.operation.output, /模型2已经完成项目资料候选/);
      assert.ok((await events()).some(event => event.type === 'operation' && event.operation.name === 'context_compaction' && event.operation.status === 'succeeded'));
      await wait(() => page.evaluate('Array.from(document.querySelectorAll("button")).some(e => e.textContent.trim() === "继续" && !e.disabled)'), 'Visible Continue button');
      return { timedOutLaneRequests: 2, summaryRequests: 1, completedPeerRequests: 1, resumable: true };
    });
    else if (timeoutRecovery) await timeoutChecks();
    else if (transcriptCommand) await check(busyExit ? 'busy-exit-preserves-the-executed-command' : 'live-command-and-search-details-disclose-results-and-failures', checkLiveCommand);
    else {
      if (attachmentSteer) await attachmentSteeringChecks();
      else if (scope !== 'layout') await contextChecks();
      if (!['context', 'failure-retry', 'automatic-fallback', 'mid-turn', 'attachment-steer', 'unknown-capacity', 'reference-read'].includes(scope)) await layoutChecks();
    }
    if (report.fixtureError) throw Error(report.fixtureError);
    if (architecture) assert.ok(report.routeMetrics.length, 'The desktop runtime emitted request metrics');
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed'; report.failedStage = stage; report.error = error.stack; process.exitCode = 1; console.error(error);
    if (page) report.failureUI = await page.evaluate('({text:document.body.innerText.slice(-5500),dialog:document.querySelector("dialog[open]")?.innerText,focus:document.activeElement?.tagName})').catch(() => null);
  } finally {
    try {
      if (page && app?.exitCode === null) {
        await page.evaluate('document.querySelector("[aria-label=停止生成]")?.click()');
        for (const res of holds) res.destroy(); holds.clear();
        await wait(() => page.evaluate('!document.querySelector("[aria-label=停止生成]")'), 'Final request settled', 10000);
      }
      await quit(); report.processExited = true;
    } catch (error) { report.exitError = error.message; report.status = 'failed'; process.exitCode = 1; }
    server?.closeAllConnections(); if (server) await new Promise(resolve => server.close(resolve));
    if (report.processExited) {
      assert.equal(path.dirname(path.resolve(fixture)).toLowerCase(), tempRoot.toLowerCase());
      try { await fs.rm(fixture, { recursive: true }); report.cleanup = 'passed'; }
      catch (error) { report.cleanup = 'retained'; report.cleanupError = error.message; }
    }
    report.completedAt = new Date().toISOString(); await persist(); console.log(json({ status: report.status, checks: report.checks.length, failedStage: report.failedStage, cleanup: report.cleanup }));
  }
}
main();
