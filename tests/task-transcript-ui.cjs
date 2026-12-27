const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createHash, randomUUID } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');
const { identifyPackagedElectron } = require('./packaged-electron-evidence.cjs');

const [executable, reportPath, launcher] = process.argv.slice(2).map(value => path.resolve(value));
const report = { executable, launcher: launcher || executable, expectedVersion: require('../package.json').version, checks: [], requests: [], errors: [] };
const project = 'timeline-fixture';
const token = randomUUID();
const model = 't238-loopback';
const assistant = '.message-list .assistant-message';
const input = '[aria-label="输入工作内容"]';
const sendButton = '[aria-label="发送消息"]';
const steerButton = '[aria-label="提交运行中补充"]';
const stopButton = '[aria-label="停止生成"]';
const openText = '已经读回准备脚本，下面运行一次验证。';
const readyText = '按补充更新计划，保留已完成步骤。';
const finalText = '结果文件已经回读，实际只写入一次。';
const resumedText = '已经接续原任务，送达未知的补充仍待核对。';
const commandSummary = '.transcript-activity-summary';
const bottomDetails = '.transcript-process';
const processSummary = bottomDetails + ' > summary';
const records = '.process-record-scroll';
const selectedRecord = '[data-process-record][data-selected="true"]';
const filterRecords = '[aria-label="筛选实施记录"]';
const processAction = name => '[data-process-action="' + name + '"]';
const planDetails = '.transcript-plan';
const verifying = '运行实际验证命令';
const amendmentStep = '生成结果文件并回读 RESULT_T238';
const fileContents = 'RESULT_T238\n';
const first = 'AMEND_A 改为写入指定内容并重新从磁盘回读。';
const second = 'AMEND_B 仍须保留已完成的源文件核对记录。';
const longText = openText + '\n\n' + Array.from({ length: 28 }, (_, n) => '已核对的工作记录 ' + (n + 1) + '，这段过程文字应始终直接可读。').join('\n\n');
const existingPlan = [{ text: '读取并核对准备脚本', status: 'completed' }, { text: verifying, status: 'in_progress' },
  { text: '按原要求生成结果文件', status: 'pending' }];
const newPlan = [existingPlan[0], { ...existingPlan[1], status: 'completed' }, { text: amendmentStep, status: 'in_progress' }];
const historyId = 'long-process-history';
const historyTask = randomUUID();
const historyStep = '验收备份和导出';
const historyText = '已读回历史任务结果。此处的进展说明始终可见。';
const historyAnswer = '验收已收尾，历史记录可以按需要复查。';
const json = JSON.stringify;
let fixture, profile, workspace, server, page, socket, child, debugPort, detachedSocket, commandGate, planGate;
const failed = new Map();

function sse(res, { text = '', calls, hold = false } = {}) {
  if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write('data: ' + json({ choices: [{ delta: { ...(text && { content: text }),
    ...(calls && { tool_calls: calls.map((entry, index) => ({ ...entry, index })) }) } }] }) + '\n\n');
  if (!hold) res.end('data: [DONE]\n\n');
}
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: json(args) } });
const messageText = content => typeof content === 'string' ? content : (content || []).map(item => item.text || '').join('\n');
const idOf = (users, marker) => users.find(text => text.includes(marker))?.match(/补充编号 ([0-9a-f-]{36})/i)?.[1];
const resultOf = (messages, id) => JSON.parse(messages.find(item => item.tool_call_id === id).content);
const write = (file, contents) => fs.writeFile(file, contents, { flag: 'wx' });
const exists = file => fs.access(file).then(() => true, () => false);
const sha = async file => {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest('hex');
};

function historyFixture() {
  const createdAt = new Date().toISOString();
  const proposalVersion = 'a'.repeat(64);
  const plan = [{ text: '核对资料', status: 'completed' }, { text: historyStep, status: 'completed' }];
  const association = stepId => ({ taskId: historyTask, proposalVersion, stepId });
  const operation = (id, name, fields = {}) => ({
    id, name, status: 'succeeded', contentOffset: historyText.length, ...fields,
  });
  const stamp = offset => new Date(Date.parse(createdAt) + offset).toISOString();
  const command = (id, status, detail, time, fields = {}) => operation(id, 'run_command', {
    ...association('step-2'), status, detail, path: workspace, startedAt: stamp(time), endedAt: stamp(time + 10), ...fields,
  });
  const operations = [
    ...Array.from({ length: 114 }, (_, index) => operation('history-read-' + index, 'read_file', {
      path: path.join(workspace, 'item-' + index + '.txt'), output: '合成历史内容 ' + index,
      ...(index < 57 && association('step-1')),
    })),
    command('history-first-failure', 'failed', './check-backup.ps1', 10, { exitCode: 1, output: 'FIXTURE_INITIAL_FAILURE' }),
    command('history-successful-retry', 'succeeded', './check-backup.ps1', 30, { exitCode: 0, output: 'FIXTURE_RETRY_SUCCEEDED' }),
    command('history-unrecovered', 'failed', './export.ps1', 50, { exitCode: 1 }),
    command('history-not-run', 'deferred', './pending.ps1', 70),
    command('history-unknown', 'interrupted', './check-copy.ps1', 90, { output: 'FIXTURE_RESULT_UNKNOWN' }),
    command('history-report-failure', 'succeeded', './verify-entry.ps1', 110, { exitCode: 0, output: json({ entry: 'Scodex.exe',
      version: '1.3.237.0', status: 'failed', sha256: 'a'.repeat(64), checks: { startup: false, history: true } }) }),
    command('history-report-passed', 'succeeded', './verify-entry.ps1', 130, { exitCode: 0, output: json({ entry: 'Scodex.exe',
      version: '1.3.238.0', status: 'passed', sha256: 'b'.repeat(64), checks: { startup: true, history: true } }) }),
    operation('history-plan', 'update_plan', { plan, planRevision: 3 }),
  ];
  const base = { projectId: project, mode: 'answer', createdAt, updatedAt: createdAt };
  return { version: 2, activeId: historyId, conversations: [{ ...base, id: historyId, title: '长实施记录验收', messages: [
    { id: 'history-request', role: 'user', content: '核对资料，验收备份并导出。' },
    { id: historyTask, role: 'assistant', content: historyText + '\n\n' + historyAnswer, finalContentOffset: historyText.length,
      operations, turnExecution: { turnId: historyTask, route: { mode: 'main', model }, status: 'succeeded', taskRecord: {
        version: 1, id: historyTask, terminal: 'complete', proposal: { id: 'history-proposal', version: proposalVersion },
        omitted: { tools: 8, verification: 2 },
        plan: { steps: plan.map((item, index) => ({ ...item, id: 'step-' + (index + 1) })) },
      } } },
  ] }] };
}

async function respond(req, res) {
  assert.equal(req.headers.authorization, 'Bearer ' + token, 'isolated connection');
  if (req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' }).end(json({ data: [{ id: model }] }));
    return;
  }
  assert.equal(req.url, '/v1/chat/completions');
  let raw = '';
  for await (const bytes of req) raw += bytes;
  const { messages, tools } = JSON.parse(raw);
  const users = messages.filter(item => item.role === 'user').map(item => messageText(item.content));
  const mode = ['T238-MAIN', 'T238-FORBIDDEN', 'T238-DISCONNECT'].find(marker => users.some(text => text.includes(marker)));
  assert.ok(mode, 'test task marker required');
  const results = messages.filter(item => item.role === 'tool').map(item => item.tool_call_id);
  const supplements = ['AMEND_A', 'AMEND_B', 'AMEND_ERROR'].map(marker => idOf(users, marker) || null);
  assert.equal(users.some(text => text.trim() === '继续'), false, 'running continue must stay out of model input');
  report.requests.push({ mode, results, supplements, standaloneContinue: false });
  if (mode !== 'T238-MAIN') {
    if (!supplements[2]) {
      if (mode === 'T238-DISCONNECT' && report.requests.some(record => record.mode === mode && record.supplements[2])) {
        return sse(res, { text: resumedText });
      }
      failed.set(mode, { closed: false });
      res.on('close', () => { failed.get(mode).closed = true; });
      return sse(res, { text: '错误测试的首段正文。', hold: true });
    }
    if (mode === 'T238-FORBIDDEN') return res.writeHead(403).end(json({ error: { code: 'forbidden' } }));
    res.destroy();
    return;
  }
  assert.ok(tools.some(tool => tool.function.name === 'update_plan'));
  if (!results.includes('prepare')) return sse(res, { text: '先读取验证脚本。', calls: [call('prepare', 'read_file', { path: 'verify.ps1' })] });
  assert.match(resultOf(messages, 'prepare').content, /VERIFY_STARTED/);
  if (!results.includes('original-plan')) return sse(res, { text: longText, calls: [call('original-plan', 'update_plan', { steps: existingPlan })] });
  if (!results.includes('once')) {
    commandGate = () => sse(res, { calls: [call('once', 'run_command', { command: './verify.ps1', cwd: '.', timeout_ms: 60000 }),
      call('obsolete', 'write_file', { path: 'obsolete.txt', content: 'stale', expected_hash: 'new' })] });
    return;
  }
  assert.equal(resultOf(messages, 'once').exitCode, 0);
  assert.equal(resultOf(messages, 'obsolete').skipped_for_steering, true);
  assert.ok(supplements[0] && supplements[1] && supplements[0] !== supplements[1]);
  for (const marker of ['AMEND_A', 'AMEND_B']) assert.equal(users.filter(text => text.includes(marker)).length, 1);
  if (!results.includes('revised-plan')) {
    planGate = () => sse(res, { text: readyText, calls: [call('revised-plan', 'update_plan', { steps: newPlan,
      supplements: [{ id: supplements[0], disposition: 'applied', step: amendmentStep },
        { id: supplements[1], disposition: 'unchanged', reason: '原计划中的准备脚本核对步骤已完成并保留。' }] })] });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.flushHeaders();
    return;
  }
  assert.deepEqual(resultOf(messages, 'revised-plan').acknowledgedSupplements,
    [{ id: supplements[0], status: 'applied' }, { id: supplements[1], status: 'unchanged' }]);
  if (!results.includes('write')) return sse(res, { calls: [call('write', 'write_file', { path: 'result.txt', expected_hash: 'new', content: fileContents })] });
  assert.equal(resultOf(messages, 'write').ok, true);
  if (!results.includes('readback')) return sse(res, { calls: [call('readback', 'read_file', { path: 'result.txt' })] });
  assert.match(resultOf(messages, 'readback').content, /RESULT_T238/);
  return sse(res, { text: finalText });
}

const targets = () => fetch('http://127.0.0.1:' + debugPort + '/json/list', { signal: AbortSignal.timeout(2000) }).then(response => response.json());
async function connectTarget(entry) {
  const ws = new WebSocket(entry.webSocketDebuggerUrl);
  await once(ws, 'open');
  return { ws, cdp: connect(ws) };
}
const evaluate = expression => page.evaluate(expression);
const until = (expression, label, client = page) => wait(() => client.evaluate(expression), label, 20000);
async function click(selector, client = page) {
  await until('(()=>{const e=document.querySelector(' + json(selector) + ');if(!e||e.disabled)return false;e.click();return true})()', 'click ' + selector, client);
}
async function send(value, button, client = page, composer = input) {
  assert.equal(await client.evaluate('(()=>{const e=document.querySelector(' + json(composer)
    + ');if(!e)return false;e.focus();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(e,'
    + json(value) + ');e.dispatchEvent(new Event("input",{bubbles:true}));return true})()'), true);
  await click(button, client);
}
async function key(name, client = page) {
  const virtual = { Enter: 13, Escape: 27, End: 35 }[name];
  const event = { key: name, code: name, windowsVirtualKeyCode: virtual, nativeVirtualKeyCode: virtual };
  await client.command('Input.dispatchKeyEvent', { type: 'keyDown', ...event, ...(name === 'Enter' && { text: '\r', unmodifiedText: '\r' }) });
  await client.command('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
}
async function enter(selector, client = page) {
  assert.equal(await client.evaluate('(()=>{const e=document.querySelector(' + json(selector) + ');e.focus();return document.activeElement===e})()'),
    true, 'focus ' + selector);
  await key('Enter', client);
}
const lastAnswer = expression => '(()=>{const a=[...document.querySelectorAll(' + json(assistant) + ')].at(-1);return a&&(' + expression + ')})()';
const chatText = () => evaluate(lastAnswer('a.innerText'));
const entire = (expr, label, client = page) => until(lastAnswer(expr), label, client);

async function openDetached() {
  await click('[aria-label="聊天选项"]');
  await until('(()=>{const e=[...document.querySelectorAll("[role=menuitem]")].find(e=>e.textContent.includes("在新窗口中打开"));if(!e)return false;e.click();return true})()',
    'open detached via chat menu');
  const target = await wait(async () => (await targets()).find(item => item.type === 'page' && item.url.includes('workspaceWindow=chat')),
    'detached chat window');
  const det = await connectTarget(target);
  detachedSocket = det.ws;
  return det.cdp;
}
async function closeDetached(client) {
  await client.evaluate('window.close()').catch(() => {});
  await wait(async () => !(await targets()).some(item => item.type === 'page' && item.url.includes('workspaceWindow=chat')),
    'detached chat window closed');
  detachedSocket?.close();
  detachedSocket = null;
}

const recordRow = id => '[data-process-record="' + id + '"]';
const listIds = client => client.evaluate('[...document.querySelectorAll("[data-process-record]")].map(row=>row.dataset.processRecord)');
async function selectRecords(value, client = page) {
  assert.equal(await client.evaluate('(()=>{const e=document.querySelector(' + json(filterRecords) + ');e.value=' + json(value)
    + ';if(!e.value)return false;e.dispatchEvent(new Event("change",{bubbles:true}));return true})()'), true, 'available filter: ' + value);
  await until('document.activeElement===document.querySelector(' + json(filterRecords) + ')', 'filter keeps focus', client);
}
async function openHistoryOverview(client = page) {
  await entire('a.dataset.messageId===' + json(historyTask) + ' && a.innerText.includes(' + json(historyText)
    + ') && a.innerText.includes(' + json(historyAnswer) + ')', 'same seeded history and visible text', client);
  const collapsed = await client.evaluate('(()=>{const e=document.querySelector(' + json(bottomDetails)
    + ');const title=e.querySelector("summary");return {open:e.open,text:title.innerText.trim(),height:e.getBoundingClientRect().height,'
    + 'summaryHeight:title.getBoundingClientRect().height,atEnd:e.closest(".assistant-transcript").lastElementChild===e}})()');
  assert.equal(collapsed.open, false);
  assert.equal(collapsed.text, '实施过程');
  assert.equal(collapsed.atEnd, true);
  assert.ok(collapsed.height <= collapsed.summaryHeight + 2 && collapsed.summaryHeight <= 40, 'collapsed entry is one short row');
  await enter(processSummary, client);
  await entire('a.querySelector(".process-overview")?.innerText.includes("计划步骤已完成") && !a.querySelector(' + json(records) + ')',
    'first open shows only the overview', client);
  const overview = await client.evaluate('document.querySelector(".process-overview").innerText');
  for (const text of ['1 项失败待核对', '1 项结果待核实', '1 项未执行', '命令已执行成功']) assert.ok(overview.includes(text), text);
  assert.match(await client.evaluate('document.querySelector(".process-record-warning")?.textContent || ""'), /工具 8 条、验收 2 条/);
  assert.equal(await client.evaluate('document.querySelectorAll(".transcript-plan").length'), 1, 'only the existing plan renders');
  return collapsed;
}
async function locateHistoryIssue(client = page) {
  await enter(processAction('attention'), client);
  await until('Boolean(document.querySelector(' + json(selectedRecord + recordRow('history-unknown')) + '))', 'location of unresolved result', client);
  assert.deepEqual(await listIds(client), ['history-unrecovered', 'history-not-run', 'history-unknown']);
  const operation = recordRow('history-unknown') + ' [data-operation-name="run_command"]';
  const row = await client.evaluate('(()=>{const e=document.querySelector(' + json(operation)
    + ');const a=e.getBoundingClientRect(),b=e.closest(' + json(records) + ').getBoundingClientRect();return {'
    + 'shown:a.top<b.bottom&&a.bottom>b.top,open:e.open,focused:document.activeElement===e.querySelector("summary")}})()');
  assert.deepEqual(row, { shown: true, open: false, focused: true });
  assert.equal(await client.evaluate('Boolean(document.querySelector(' + json(operation + ' .activity-console') + '))'), false);
  await key('Enter', client);
  await until('document.querySelector(' + json(operation + ' [aria-label="命令输出"]') + ')?.textContent==="FIXTURE_RESULT_UNKNOWN"',
    'raw saved output is available on demand', client);
}
async function checkListHeight(composer, client = page) {
  const result = await client.evaluate('(()=>{const e=document.querySelector(' + json(records) + ');const i=document.querySelector(' + json(composer)
    + ').getBoundingClientRect();const b=e.getBoundingClientRect();return {screen:innerHeight,list:b.height,scrollHeight:e.scrollHeight,'
    + 'composerVisible:i.height>0&&i.top>=0&&i.bottom<=innerHeight+1,horizontalOverflow:e.scrollWidth>e.clientWidth+1}})()');
  assert.ok(result.list <= result.screen * 0.38 + 4 && result.scrollHeight > result.list * 3, 'large record list has independent bounded scrolling');
  assert.equal(result.composerVisible, true);
  assert.equal(result.horizontalOverflow, false);
  return result;
}

async function launch() {
  debugPort = await freePort();
  const actualLauncher = launcher || executable;
  const args = ['--remote-debugging-port=' + debugPort, '--user-data-dir=' + profile, '--scodex-profile=' + profile, '--disable-gpu'];
  const env = { ...process.env, SCODEX_HOME: path.join(fixture, 'home'), SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'),
    SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') };
  const options = { cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore', env };
  if (actualLauncher.toLowerCase().endsWith('.lnk')) {
    env.SCODEX_TEST_SHORTCUT = actualLauncher;
    env.SCODEX_TEST_ARGUMENTS = args.map(arg => '"' + arg + '"').join(' ');
    child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Start-Process -FilePath $env:SCODEX_TEST_SHORTCUT -ArgumentList $env:SCODEX_TEST_ARGUMENTS -WindowStyle Hidden'], options);
  } else {
    child = spawn(actualLauncher, args, options);
  }
  child.on('error', error => report.errors.push(error.message));
  const target = await wait(async () => (await targets()).find(item => item.type === 'page' && item.url.includes('index.html') && !item.url.includes('workspaceWindow')),
    'isolated Electron renderer', 30000);
  ({ ws: socket, cdp: page } = await connectTarget(target));
  await until('Boolean(window.scodex && document.querySelector(".app-shell"))', 'workbench ready');
  const state = await evaluate('window.scodex.getAppState().then(({version,taskEngine,workspaceRoot})=>({version,taskEngine,workspaceRoot}))');
  assert.equal(state.version, report.expectedVersion);
  assert.equal(state.taskEngine, 'app-server');
  assert.equal(path.resolve(state.workspaceRoot).toLowerCase(), workspace.toLowerCase());
  const runtime = await identifyPackagedElectron(debugPort, child, actualLauncher, profile);
  assert.equal(runtime.executable.toLowerCase(), (await fs.realpath(executable)).toLowerCase());
  assert.equal(runtime.asarSha256, report.asarSha256);
  (report.runtimeEntries ||= []).push(runtime);
  report.programVersion = state.version;
  report.engine = state.taskEngine;
}
async function quit() {
  if (!page) return;
  await evaluate('void window.scodex.quitApp().catch(()=>{})').catch(() => {});
  await wait(async () => !(await targets().then(() => true, () => false)), 'isolated Electron has quit', 20000);
  const lastRuntime = report.runtimeEntries?.at(-1);
  if (lastRuntime) {
    await wait(() => {
      try { process.kill(lastRuntime.pid, 0); return false; }
      catch (error) { if (error.code === 'ESRCH') return true; throw error; }
    }, 'isolated Electron process ended', 20000);
    lastRuntime.exited = true;
  }
  socket?.close();
  detachedSocket?.close();
  page = null;
}
async function check(name, work) {
  const result = await work();
  report.checks.push({ name, status: 'passed', result });
  console.log('PASS ' + name);
}
async function newChat() {
  await click('.reference-new-chat');
  await until('!document.querySelector(' + json(assistant) + ')', 'new chat');
}

async function run() {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-timeline-'));
  report.fixture = fixture;
  profile = path.join(fixture, 'profile'); workspace = path.join(fixture, 'workspace');
  for (const name of ['profile', 'workspace', 'home', 'agents', 'reference']) await fs.mkdir(path.join(fixture, name));
  const settings = json({ workspaceRoot: workspace,
    projects: [{ id: project, name: '对话时间线验收', path: workspace }], activeProjectId: project,
    preferences: { contextAccess: 'full', railCollapsed: false, trayEnabled: false, closeConfirmation: 'never', notifyOnComplete: false } });
  await write(path.join(profile, 'settings.json'), settings);
  await write(path.join(homePath(), 'codex-settings.json'), json({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, workspaceDependencies: false }));
  await write(path.join(workspace, 'verify.ps1'), [
    "Add-Content -LiteralPath command.log -Value ('entered' + [char]10) -NoNewline -Encoding ASCII",
    "[Console]::WriteLine('VERIFY_STARTED')",
    "while (!(Test-Path -LiteralPath release.flag)) { Start-Sleep -Milliseconds 40 }",
    "Add-Content -LiteralPath command.log -Value ('finished' + [char]10) -NoNewline -Encoding ASCII",
    "[Console]::WriteLine('VERIFIED_ONCE')",
  ].join('\n'));
  if (launcher) report.launcherSha256 = await sha(launcher);
  report.asarSha256 = await sha(path.join(path.dirname(executable), 'resources', 'app.asar'));
  report.executableSha256 = await sha(executable);
  server = http.createServer((req, res) => respond(req, res).catch(error => {
    report.errors.push(error.stack || error.message);
    if (!res.headersSent) res.writeHead(500);
    res.destroy();
  }));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  await launch();

  const config = { name: '本机聊天交互验收', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', model, models: [model],
    apiProtocol: 'chat', toolProtocol: 'native', apiKey: token, retryLimit: 0 };
  for (const item of MODEL_MODES) config[modeField(item.id, 'routeEnabled')] = item.id === 'main';
  await evaluate('window.scodex.saveModelConnection(' + json(config) + ').then(()=>true)');
  await page.command('Page.reload');
  await until('Boolean(document.querySelector(' + json(input) + '))', 'composer ready');
  await click('[data-project-id="' + project + '"]');
  await until('document.querySelector(".draft-project-trigger")?.textContent === "对话时间线验收"', 'project scope selected');
  await evaluate('window.__events = []; window.scodex.onChatItemEvent(e=>window.__events.push(e)); true');
  await page.command('Emulation.setDeviceMetricsOverride', { width: 1064, height: 720, deviceScaleFactor: 1, mobile: false });
  await send('T238-MAIN 请实施项目修改，生成结果文件并验收。', sendButton);
  await wait(() => commandGate, 'established plan and held command');
  const task = await entire('a.dataset.messageId', 'one active reply');
  const chatId = await until('window.scodex.getAppState().then(s=>s.library.activeId)', 'active chat ID');

  await check('正文常显，运行中命令默认折叠，键盘可打开底部明细并返回焦点', async () => {
    commandGate();
    await wait(() => exists(path.join(workspace, 'command.log')), 'shell actually running');
    const actionId = await until('window.__events.find(e=>e.type==="item/commandExecution/outputDelta"&&e.delta.includes("VERIFY_STARTED"))?.itemId', 'live command output');
    const summary = commandSummary + ':has(svg.spin)';
    await entire('a.innerText.includes(' + json(openText) + ') && Boolean(a.querySelector(' + json(summary) + '))', 'prose and unobtrusive operation summary');
    assert.equal(await evaluate(lastAnswer('a.querySelector(' + json(bottomDetails) + ').open')), false);
    assert.equal(await evaluate(lastAnswer('Boolean(a.querySelector("[data-operation-name=run_command]"))')), false);
    const selectedCommand = selectedRecord + ' [data-operation-name="run_command"]';
    const openedFrom = await evaluate('(()=>{const e=document.querySelector(' + json(summary)
      + ');e.scrollIntoView({block:"center"});return e.getBoundingClientRect().top - e.closest(".conversation-scroll").getBoundingClientRect().top})()');
    await enter(summary);
    await entire('a.querySelector(' + json(bottomDetails) + ').open && a.querySelector(' + json(selectedCommand) + ')?.open === false',
      'located command without showing raw output');
    assert.equal(await evaluate('document.querySelector(' + json(selectedRecord) + ').dataset.processRecord'), actionId);
    assert.equal(await evaluate('Boolean(document.querySelector(' + json(selectedRecord + ' .activity-console') + '))'), false);
    assert.equal(await evaluate('document.activeElement===document.querySelector(' + json(selectedCommand + ' > summary') + ')'), true);
    await key('Enter');
    await entire('a.querySelector(' + json(selectedCommand + ' [aria-label="命令输出"]') + ')?.textContent.includes("VERIFY_STARTED")',
      'actual shell output after expanding the selected record');
    await key('Escape');
    await until('document.activeElement===document.querySelector(' + json(summary) + ')', 'focus restored to original summary');
    assert.equal(await evaluate(lastAnswer('a.querySelector(' + json(bottomDetails) + ').open')), false);
    const restored = await evaluate('(()=>{const e=document.activeElement;return e.getBoundingClientRect().top - e.closest(".conversation-scroll").getBoundingClientRect().top})()');
    assert.ok(Math.abs(restored - openedFrom) <= 2, 'restore original reading offset');
    return { actionId, keyboard: true, initialRawDetails: false, openedFrom, restored, commandOnDisk: await fs.readFile(path.join(workspace, 'command.log'), 'utf8') };
  });

  await check('历史阅读时不跳动，补充和两次继续按时间插入同一回复', async () => {
    await evaluate('(()=>{const s=document.querySelector(".conversation-scroll");document.activeElement?.blur();s.scrollTop=0;return true})()');
    await until('Boolean(document.querySelector(".jump-to-latest"))', 'history scroll detected');
    const requests = report.requests.length;
    await send(first, steerButton);
    await send('继续', steerButton); await send('继续', steerButton);
    assert.equal(await evaluate('document.querySelector(".conversation-scroll").scrollTop'), 0);
    assert.equal(report.requests.length, requests);
    const selectors = 'a.querySelectorAll("article.user-message")';
    assert.deepEqual(await evaluate(lastAnswer('[...' + selectors + '].map(e=>e.dataset.resumeCommand==="true" ? "continue" : e.innerText.includes("AMEND_A") ? "amend" : "?")')),
      ['amend', 'continue', 'continue']);
    await click('.jump-to-latest');
    await until('!document.querySelector(".jump-to-latest")', 'jump to latest');
    return { task, order: ['补充 A', '继续', '继续'], modelRequests: 0, scrollAtHistory: 0 };
  });

  await check('独立窗口提交第二条补充，两窗口共用顺序、任务及折叠状态', async () => {
    const det = await openDetached();
    await entire('a.dataset.messageId===' + json(task) + ' && a.innerText.includes("AMEND_A")', 'detached matching task', det);
    await send(second, '[aria-label="独立窗口提交运行中补充"]', det, '[aria-label="独立窗口输入工作内容"]');
    await entire('a.innerText.includes("AMEND_B")', 'main sees detached supplement');
    await entire('a.innerText.includes("AMEND_B")', 'detached shows supplement itself', det);
    const reading = lastAnswer('({task:a.dataset.messageId, open:a.querySelector(".transcript-process").open, sequence:[...a.querySelectorAll("article.user-message")].map(e=>e.dataset.messageId)})');
    const main = await evaluate(reading);
    assert.deepEqual(await det.evaluate(reading), main);
    assert.equal(main.sequence.length, 4);
    assert.equal(main.open, false);
    await closeDetached(det);
    return main;
  });

  let mainSnapshot;
  await check('接收与计划回执分开，已完成步骤保留，实际文件和命令各执行一次', async () => {
    await enter(processSummary);
    await entire('a.querySelector(".process-overview")?.innerText.includes(' + json(verifying) + ') && !a.querySelector(' + json(records) + ')',
      'running overview shows the active step and starts without a record list');
    await enter(processAction('all'));
    const commandRecord = records + ' [data-operation-name="run_command"]';
    await enter(commandRecord + ' > summary');
    const livePosition = '({inner:document.querySelector(' + json(records)
      + ').scrollTop,outer:document.querySelector(".conversation-scroll").scrollTop,focus:document.activeElement===document.querySelector('
      + json(commandRecord + ' > summary') + ')})';
    const before = await evaluate(livePosition);
    assert.equal(before.focus, true);
    await write(path.join(workspace, 'release.flag'), 'yes');
    await wait(() => planGate, 'both supplements reached the service');
    await until('document.querySelectorAll(".steering-plan-status[data-plan-state=pending]").length===2', 'two accepted supplements still awaiting plan');
    assert.equal(await evaluate('document.querySelectorAll(".steering-plan-status[data-plan-state=applied]").length'), 0);
    planGate();
    await until('document.querySelectorAll(".steering-plan-status[data-plan-state=applied]").length===1 && document.querySelectorAll(".steering-plan-status[data-plan-state=unchanged]").length===1', 'linked plan receipts');
    await until('!document.querySelector(' + json(stopButton) + ')', 'implementation completed');
    assert.deepEqual(report.errors, []);
    const text = await chatText();
    assert.ok(text.includes(finalText) && text.indexOf(openText) < text.indexOf('AMEND_A') && text.indexOf('AMEND_A') < text.indexOf('AMEND_B')
      && text.indexOf('AMEND_B') < text.indexOf(readyText) && text.indexOf(readyText) < text.indexOf(finalText));
    assert.equal(await fs.readFile(path.join(workspace, 'result.txt'), 'utf8'), fileContents);
    assert.equal(await fs.readFile(path.join(workspace, 'command.log'), 'utf8'), 'entered\nfinished\n');
    assert.equal(await exists(path.join(workspace, 'obsolete.txt')), false);
    assert.equal(report.requests.filter(r => r.results.includes('write') && !r.results.includes('readback')).length, 1);
    await until('document.querySelector(' + json(commandRecord + ' [aria-label="命令输出"]') + ')?.textContent.includes("VERIFIED_ONCE")',
      'new records leave the active command detail open');
    const after = await evaluate(livePosition);
    assert.equal(after.focus, true, 'operation keeps keyboard focus as new records arrive');
    assert.ok(Math.abs(after.inner - before.inner) <= 2, 'inner list does not jump when records arrive');
    await key('Escape');
    await until('document.activeElement===document.querySelector(' + json(processSummary) + ')', 'return to the implementation process entry');
    assert.equal(await evaluate(lastAnswer('a.querySelector(".transcript-process").open')), false);
    assert.equal(await evaluate(lastAnswer('Boolean(a.querySelector(".transcript-process").compareDocumentPosition([...a.querySelectorAll(".assistant-message-content")].at(-1)) & Node.DOCUMENT_POSITION_PRECEDING)')), true);
    await click(planDetails + ' > summary');
    assert.match(await evaluate('document.querySelector(".transcript-plan").innerText'), /已完成.*读取并核对准备脚本/s);
    assert.match(await evaluate('document.querySelector(".transcript-plan").innerText'), new RegExp(amendmentStep));
    await click(planDetails + ' > summary');
    mainSnapshot = await evaluate(lastAnswer('({id:a.dataset.messageId, entries:[...a.querySelectorAll("article.user-message")].map(e=>e.dataset.messageId), plan:a.querySelector(".transcript-plan > summary").innerText})'));
    return { ...mainSnapshot, runCount: 1, writeCount: 1, readBack: true, recordsDuringExecution: { before, after } };
  });

  await check('完全退出并重开，四条用户消息及关联计划保持原位且不自行重发', async () => {
    const count = report.requests.length;
    await quit(); await launch();
    await entire('a.dataset.messageId===' + json(task) + ' && a.innerText.includes(' + json(finalText) + ')', 'original reply restored');
    const restored = await evaluate(lastAnswer('({id:a.dataset.messageId, entries:[...a.querySelectorAll("article.user-message")].map(e=>e.dataset.messageId), plan:a.querySelector(".transcript-plan > summary").innerText})'));
    assert.deepEqual(restored, mainSnapshot);
    assert.equal(await evaluate('document.querySelectorAll(".steering-plan-status[data-plan-state=applied]").length'), 1);
    assert.equal(await evaluate(lastAnswer('a.querySelector(".transcript-process").open')), false);
    assert.equal(report.requests.length, count);
    return restored;
  });

  for (const [mode, status] of [['T238-FORBIDDEN', 'rejected'], ['T238-DISCONNECT', 'unknown']]) {
    await check(mode === 'T238-FORBIDDEN' ? 'HTTP 403 单独标明服务拒收，不误判密钥或重发' : '连接断开时保留送达未知，不重复投递', async () => {
      await newChat();
      await send(mode + ' 请核对当前项目并继续输出。', sendButton);
      const running = await entire('a.innerText.includes("错误测试的首段正文") && a.dataset.messageId', 'error task is in flight');
      const old = await evaluate('window.scodex.steerMessage(' + json({ requestId: task, conversationId: chatId, steeringId: randomUUID(), text: 'LATE_OLD_TASK' }) + ')');
      assert.equal(old.queued, false);
      await send('AMEND_ERROR 这条补充必须只尝试一次。', steerButton);
      await until('!document.querySelector(' + json(stopButton) + ') && Boolean(document.querySelector(".steering-message-status[data-state=' + status + ']"))', 'terminal delivery receipt ' + status);
      const text = await chatText();
      assert.ok(text.includes('AMEND_ERROR'));
      assert.equal(await evaluate('document.querySelectorAll(".steering-plan-status").length'), 0);
      const attempts = report.requests.filter(entry => entry.mode === mode && entry.supplements[2]);
      assert.equal(attempts.length, 1);
      assert.equal(await evaluate('Boolean(document.querySelector("[data-queue-id]"))'), false);
      assert.ok(failed.get(mode).closed);
      if (status === 'rejected') assert.match(text, /HTTP 403.*访问权限/s);
      assert.doesNotMatch(text, /拒绝了当前密钥/);
      assert.equal(await evaluate(lastAnswer('a.dataset.messageId')), running);
      return { state: status, attempts: attempts.length, oldRunIgnored: true };
    });
  }

  await check('送达未知的消息重开后仍保留，未进入下一任务队列', async () => {
    const count = report.requests.length;
    await quit(); await launch();
    await until('Boolean(document.querySelector(".steering-message-status[data-state=unknown]"))', 'unknown persists after reopening');
    assert.equal(await evaluate('Boolean(document.querySelector("[data-queue-id]"))'), false);
    assert.equal(report.requests.length, count);
    const restored = await evaluate(lastAnswer('a.dataset.messageId'));
    await send('继续', sendButton);
    await entire('a.dataset.messageId===' + json(restored) + ' && a.innerText.includes(' + json(resumedText) + ')', 'continue the interrupted reply');
    await until('!document.querySelector(' + json(stopButton) + ')', 'resumed task terminal');
    assert.equal(report.requests.length, count + 1);
    assert.equal(report.requests.filter(entry => entry.mode === 'T238-DISCONNECT' && entry.supplements[2]).length, 1);
    return { attempts: 1, resumedSameReply: true };
  });
  await check('长历史在主窗口按需展开，筛选及定位准确，独立滚动保留输入框', async () => {
    await quit();
    profile = path.join(fixture, 'history-profile');
    await fs.mkdir(profile);
    await write(path.join(profile, 'settings.json'), settings);
    await write(path.join(profile, 'conversations.json'), json(historyFixture()));
    await launch();
    await page.command('Emulation.setDeviceMetricsOverride', { width: 1064, height: 720, deviceScaleFactor: 1, mobile: false });
    const collapsed = await openHistoryOverview();
    await locateHistoryIssue();
    await selectRecords('recovered');
    assert.deepEqual(await listIds(page), ['history-first-failure', 'history-report-failure']);
    await enter(recordRow('history-first-failure') + ' .process-record-state button');
    await until('Boolean(document.querySelector(' + json(selectedRecord + recordRow('history-successful-retry')) + '))',
      'recovered operation links to the successful retry');
    await enter(recordRow('history-report-failure') + ' .process-record-state button');
    await until('Boolean(document.querySelector(' + json(selectedRecord + recordRow('history-report-passed')) + '))',
      'historical report links to the newer passing version');
    assert.equal(await evaluate('document.querySelector(' + json(recordRow('history-report-failure') + ' .process-record-state span') + ').textContent'), '旧版本已由新版替代');
    const step = await evaluate('[...document.querySelector(' + json(filterRecords) + ').options].find(e=>e.textContent===' + json(historyStep) + ').value');
    await selectRecords(step);
    assert.deepEqual(await listIds(page), ['history-first-failure', 'history-successful-retry', 'history-unrecovered', 'history-not-run', 'history-unknown',
      'history-report-failure', 'history-report-passed']);
    await selectRecords('unassigned');
    const unassigned = await listIds(page);
    assert.equal(unassigned.length, 58);
    assert.equal(unassigned[0], 'history-read-57');
    await selectRecords('all');
    assert.equal((await listIds(page)).length, 122);
    const metrics = await checkListHeight(input);
    await evaluate('document.querySelector(' + json(records) + ').focus({preventScroll:true}); true');
    const outerTop = await evaluate('document.querySelector(".conversation-scroll").scrollTop');
    await key('End');
    const innerTop = await until('(()=>{const s=document.querySelector(' + json(records)
      + ');return s.scrollHeight-s.clientHeight-s.scrollTop<3 && s.scrollTop})()', 'keyboard scrolls the record list to the end');
    assert.ok(Math.abs(await evaluate('document.querySelector(".conversation-scroll").scrollTop') - outerTop) <= 2, 'outer conversation stays in place');
    await enter(processAction('back'));
    await until('document.querySelector(".process-overview") && !document.querySelector(' + json(records)
      + ') && document.activeElement===document.querySelector(' + json(processSummary) + ')', 'back to overview with focus restored');
    await enter('.process-overview-row:first-child button');
    await until('document.querySelector(".transcript-plan")?.open && document.activeElement===document.querySelector(".transcript-plan > summary")',
      'view plan opens and focuses the single existing plan');
    await enter(planDetails + ' > summary');
    await enter(processSummary);
    return { source: 'synthetic history restored from disk', collapsed, total: 122, byStep: 7, unassigned: unassigned.length, innerTop, outerTop, ...metrics };
  });
  await check('独立窗口重用概览与记录，在窄窗口仍保留输入框和退出焦点', async () => {
    const count = report.requests.length;
    const det = await openDetached();
    await det.command('Emulation.setDeviceMetricsOverride', { width: 520, height: 620, deviceScaleFactor: 1, mobile: false });
    const collapsed = await openHistoryOverview(det);
    await locateHistoryIssue(det);
    await selectRecords('all', det);
    assert.equal((await listIds(det)).length, 122);
    const metrics = await checkListHeight('[aria-label="独立窗口输入工作内容"]', det);
    await key('Escape', det);
    await until('document.querySelector(' + json(bottomDetails) + ').open===false && document.activeElement===document.querySelector('
      + json(processSummary) + ')', 'exit returns focus to detached implementation process entry', det);
    assert.equal(await evaluate('document.querySelector(' + json(bottomDetails) + ').open'), false);
    await closeDetached(det);
    assert.equal(report.requests.length, count, 'history inspection does not send any model request');
    return { source: 'synthetic history restored from disk', collapsed, total: 122, ...metrics };
  });
  if (process.env.SCODEX_TRANSCRIPT_SCREENSHOT !== '0') {
    await enter(processSummary);
    await entire('Boolean(a.querySelector(".process-overview"))', 'overview visible for final evidence');
    report.screenshot = reportPath.replace(/\.json$/i, '.png');
    const shot = await page.command('Page.captureScreenshot', { format: 'png' });
    await write(report.screenshot, Buffer.from(shot.data, 'base64'));
  }
  assert.deepEqual(report.errors, []);
  report.status = 'passed';
}
const homePath = () => path.join(fixture, 'home');

run().catch(error => { report.status = 'failed'; report.failure = error.stack || error.message; process.exitCode = 1; })
  .finally(async () => {
    try {
      if (page && report.status !== 'passed') {
        report.visibleText = (await evaluate('document.querySelector(".message-list")?.innerText || ""').catch(() => '')).slice(-5000);
        report.processDiagnostic = await evaluate('(()=>{const e=[...document.querySelectorAll(".transcript-process")].at(-1);'
          + 'if(!e)return null;return {open:e.open,focus:document.activeElement?.outerHTML.slice(0,600),'
          + 'selected:e.querySelector("[data-selected]")?.dataset.processRecord,'
          + 'records:[...e.querySelectorAll("[data-process-record]")].slice(0,8).map(r=>({id:r.dataset.processRecord,state:r.dataset.processState,'
          + 'operation:r.querySelector("[data-operation-name]")?.dataset.operationName}))}})()').catch(() => null);
        if (workspace && !await exists(path.join(workspace, 'release.flag'))) await write(path.join(workspace, 'release.flag'), 'cleanup');
        if (await evaluate('Boolean(document.querySelector(' + json(stopButton) + '))').catch(() => false)) await click(stopButton);
      }
      await quit();
    } catch (error) {
      report.cleanupError = error.message;
      process.exitCode = 1;
    }
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    if (fixture && report.status === 'passed' && !report.cleanupError) {
      const real = await fs.realpath(fixture);
      const parent = await fs.realpath(os.tmpdir());
      assert.equal(path.dirname(real).toLowerCase(), parent.toLowerCase());
      assert.match(path.basename(real), /^scodex-timeline-[a-z0-9]+$/i);
      await fs.rm(real, { recursive: true });
      report.fixtureRemoved = !await exists(real);
    }
    await write(reportPath, json(report, null, 2) + '\n');
    if (report.failure) console.error(report.failure);
  }).catch(error => { console.error(error); process.exitCode = 1; });
