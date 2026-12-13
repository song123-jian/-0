'use strict';

const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const { constants, createReadStream } = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');
const { readConversationLibrary } = require('../electron/conversation-storage.cjs');
const { LOCAL_MODEL } = require('../electron/local-model-runtime.cjs');

const [exeArg, outputArg, ...options] = process.argv.slice(2);
const modelRootArg = options.find(option => !option.startsWith('--'));
const officeKernel = options.includes('--office-kernel');
const officeMatrix = options.includes('--office-a2-docx');
const officeRecovery = options.includes('--office-a2-recovery');
const officeExpiry = options.includes('--office-a2-expiry');
const officeMixed = options.includes('--office-a5-mixed');
const publicOffice = options.includes('--online-office');
const onlineFixture = options.includes('--online-office-fixture');
const onlineOffice = publicOffice || onlineFixture;
const officeMode = officeKernel || officeMatrix || officeRecovery || officeExpiry || officeMixed || onlineOffice || options.includes('--office');
const periodMode = officeMode || options.includes('--period');
const evidenceMode = periodMode || options.includes('--evidence');
const revisions = evidenceMode || options.includes('--revisions');
const includeBoundaries = options.includes('--paired-boundaries');
const publicGpt = options.includes('--public-gpt');
const sampleId = options.find(option => option.startsWith('--sample='))?.slice('--sample='.length);
const alternate = revisions || options.includes('--clarify-first');
const schemaMode = periodMode ? 'schema-period' : evidenceMode ? 'schema-evidence' : revisions ? 'schema-revisions' : alternate ? 'schema-clarify' : 'schema';
if (!exeArg || !outputArg) throw new Error('Usage: node tests/task-intent-ui.cjs <candidate.exe> <new-evidence-directory> [bundled-model-root] [--clarify-first | --revisions | --evidence | --period] [--paired-boundaries] [--public-gpt [--sample=<id>]] [--office | --office-kernel | --office-a2-docx | --office-a2-recovery | --office-a2-expiry | --office-a5-mixed | --online-office | --online-office-fixture]');
if (officeMode && (modelRootArg || publicGpt)) throw new Error('Choose one office mode without the legacy relay or local weights.');
if (publicOffice && onlineFixture) throw new Error('Choose one online office mode.');
const exe = path.resolve(exeArg), output = path.resolve(outputArg);
const modelRoot = modelRootArg ? path.resolve(modelRootArg) : '';
if (publicGpt && (modelRoot || !evidenceMode || !includeBoundaries)) {
  throw new Error('Public GPT comparison requires --evidence or --period, --paired-boundaries and no local weights argument.');
}
if (sampleId !== undefined && (!publicGpt || !sampleId)) {
  throw new Error('--sample requires a named case in a public GPT comparison.');
}
const fixture = path.join(output, 'fixture');
const reportPath = path.join(output, 'task-intent-ui.json');
const json = JSON.stringify;
const composer = '[aria-label="输入工作内容"]';
const report = { status: 'running', executable: exe, version: require('../package.json').version,
  mode: officeMixed ? 'office-a5-mixed' : officeRecovery ? 'office-a2-recovery' : officeExpiry ? 'office-a2-expiry' : officeMatrix ? 'office-a2-docx'
    : publicOffice ? 'online-office-public' : onlineFixture ? 'online-office-https-fixture'
      : officeKernel ? 'office-kernel' : officeMode ? 'office-loopback' : alternate ? schemaMode : 'baseline',
  model: modelRoot ? LOCAL_MODEL.id : 'controlled loopback', os: os.release(), cpu: os.cpus()[0].model,
  logicalProcessors: os.cpus().length, node: process.version, checks: [], samples: [], exits: [] };
let child, socket, page, server, mainInspector, testCertificate;
let stage = 'setup';
const persist = async () => fs.writeFile(reportPath, json(report, null, 2) + '\n');
const stopped = () => child && (child.exitCode !== null || child.signalCode !== null);
const sha256 = async file => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
};

async function launch(mode, profileName = mode, inspect = false, executable = exe) {
  stage = 'launch ' + (mode || 'normal');
  const profile = path.join(fixture, profileName);
  const own = environment => Object.fromEntries(Object.entries(environment).filter(([key]) =>
    !/^(SCODEX_|CODEX_|PORTABLE_EXECUTABLE_DIR$|ELECTRON_RUN_AS_NODE$|NODE_USE_ENV_PROXY$)|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|ACCESS_KEY|PRIVATE_KEY/i.test(key)));
  const env = { ...own(process.env), SCODEX_REFERENCE_HOME: path.join(profile, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(profile, 'agents'),
    ...(testCertificate ? { NODE_EXTRA_CA_CERTS: testCertificate } : {}),
    ...(modelRoot ? { PORTABLE_EXECUTABLE_DIR: modelRoot } : {}) };
  const port = await freePort();
  const inspectorPort = inspect ? await freePort() : 0;
  child = spawn(executable, ['--user-data-dir=' + profile, '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=' + port, '--disable-gpu', '--disable-background-networking',
    ...(inspectorPort ? ['--inspect=127.0.0.1:' + inspectorPort] : []),
    ...(mode ? ['--scodex-intent-preview=' + mode] : []), ...(officeMode && mode ? ['--scodex-office-execution'] : []),
    ...(onlineOffice && mode && executable === exe ? ['--scodex-online-gpt'] : []),
    ...(modelRoot ? ['--scodex-offline'] : [])],
  { cwd: fixture, env, windowsHide: true, stdio: 'ignore' });
  const target = await wait(async () => {
    if (stopped()) throw new Error('Program exited ' + child.exitCode);
    return (await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json()))
      .find(item => item.type === 'page' && item.url.startsWith('file:'));
  }, 'Packaged workbench', 35_000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, 'open');
  page = connect(socket);
  await wait(() => page.evaluate('Boolean(window.scodex && document.querySelector(' + json(composer) + '))'), 'Renderer ready');
  const state = await page.evaluate('window.scodex.getAppState().then(s=>({version:s.version,userDataPath:s.userDataPath,workspaceRoot:s.workspaceRoot}))');
  assert.equal(state.version, executable === exe ? report.version : '1.3.188');
  assert.equal(path.resolve(state.userDataPath), profile);
  const relative = path.relative(fixture, state.workspaceRoot);
  assert(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'The workspace must be inside the fixture');
  const marker = JSON.parse(await fs.readFile(path.join(profile, 'device-profile.json'), 'utf8'));
  assert.equal(marker.isolatedHome, true);
  // Seed settings after the app establishes the isolated profile marker.
  try { await fs.writeFile(path.join(profile, 'settings.json'), json({ preferences: {} }), { flag: 'wx' }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  await page.evaluate('window.__intentEnds = []; window.__intentOperations = []; window.scodex.onChatItemEvent(e=>{if(e.type==="turn/completed") window.__intentEnds.push(e); if(e.item?.operation) window.__intentOperations.push(e.item.operation.name);}); true');
  if (officeMode) await page.evaluate('window.__officeEvents=[]; window.scodex.onChatItemEvent(e=>{if(e.approval||e.type==="notice"||e.item?.operation?.name==="update_plan"||e.type.endsWith("/progress"))window.__officeEvents.push({...e,observedAt:Date.now()});}); true');
  if (inspectorPort) {
    const target = await wait(async () => (await fetch('http://127.0.0.1:' + inspectorPort + '/json/list').then(res => res.json()))
      .find(item => item.type === 'node'), 'Isolated Electron main inspector', 10_000);
    const url = new URL(target.webSocketDebuggerUrl);
    assert.equal(url.host, '127.0.0.1:' + inspectorPort);
    const ws = new WebSocket(url);
    await once(ws, 'open');
    const inspector = mainInspector = { ws, client: connect(ws), pause: null };
    ws.addEventListener('message', ({ data }) => {
      const event = JSON.parse(data);
      if (event.method === 'Debugger.paused') inspector.pause = event.params;
    });
    await mainInspector.client.command('Debugger.enable');
  }
  return state.workspaceRoot;
}

async function quit() {
  if (mainInspector?.pause && !stopped()) child.kill();
  if (page && !stopped()) await page.evaluate('void window.scodex.quitApp().catch(()=>{})').catch(() => {});
  if (child) {
    if (!page && !stopped()) child.kill();
    await wait(() => stopped(), 'Isolated process exit', 30_000);
    report.exits.push({ pid: child.pid, code: child.exitCode, signal: child.signalCode });
    child = null;
  }
  socket?.close();
  socket = page = null;
  mainInspector?.ws.close();
  mainInspector = null;
}

async function compose(prompt) {
  await page.evaluate('(()=>{const e=document.querySelector(' + json(composer) + ');e.focus();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(e,' + json(prompt) + ');e.dispatchEvent(new Event("input",{bubbles:true}));})()');
  await wait(() => page.evaluate('(()=>{const b=document.querySelector("[aria-label=发送消息]");if(!b||b.disabled)return false;b.click();return true;})()'), 'Compose and send');
}

async function uiSend(prompt, expected) {
  const count = await page.evaluate('window.__intentEnds.length');
  await compose(prompt);
  const event = await wait(() => page.evaluate('window.__intentEnds[' + count + ']'), 'UI result', publicOffice ? 90_000 : officeMode ? 25_000 : 150_000).catch(async error => {
    if (!officeMode) throw error;
    const observed = await page.evaluate('({toast:document.querySelector(".toast")?.innerText, progress:document.querySelector(".message-list .message-progress")?.dataset.state})');
    throw new Error(error.message + ' ' + json(observed), { cause: error });
  });
  if (event.outcome === 'complete') {
    await wait(() => page.evaluate('Boolean(document.querySelector(".message-list")?.innerText.includes('
      + json(expected || (event.taskIntentPreview ? '需求预检 · ' : '普通聊天回归已完成')) + '))'), 'Visible conversation reply');
  }
  return event;
}

async function dispatch(prompt, requestId, input) {
  const payload = { requestId, prompt, mode: 'answer', messages: [], ...input };
  await page.evaluate('void window.scodex.sendMessage(' + json(payload) + ').catch(error=>{window.__intentEnds.push({requestId:'
    + json(requestId) + ',outcome:"rejected",message:error.message});})');
}

async function send(prompt, input = {}) {
  const requestId = input.requestId || randomUUID();
  await dispatch(prompt, requestId, input);
  return wait(() => page.evaluate('window.__intentEnds.find(event=>event.requestId===' + json(requestId) + ')'), 'IPC result', 150_000);
}

async function attach(file) {
  const { root } = await page.command('DOM.getDocument');
  const { nodeId } = await page.command('DOM.querySelector', { nodeId: root.nodeId, selector: '[aria-label="选择聊天附件"]' });
  assert(nodeId);
  await page.command('DOM.setFileInputFiles', { nodeId, files: [file] });
  await wait(() => page.evaluate('document.body.innerText.includes(' + json(path.basename(file)) + ')'), 'Parsed attachment is visible');
}

const ready = { status: 'ready', goal: '整理库存与缺货', scope: ['第三店'], deliverables: ['库存.xlsx'],
  constraints: ['保留原始条目'], sourceIds: [], assumptions: [], acceptanceCriteria: ['统计缺货行数'], questions: [] };
const response = (value, finish_reason = 'stop', extras = {}) => ({
  choices: [{ index: 0, message: { role: 'assistant', content: typeof value === 'string' ? value : json(value), ...extras }, finish_reason }],
});
const invalid = new Map([
  ['返还无效 JSON', [response('{'), /规格 JSON/]],
  ['返还长度截断', [response(ready, 'length'), /输出不完整/]],
  ['返还模型拒绝', [response(ready, 'stop', { refusal: 'fixture' }), /拒绝了需求预检/]],
  ['返还工具调用', [response(null, 'tool_calls', { tool_calls: [{ id: 'fixture', type: 'function', function: { name: 'write_file', arguments: '{"path":"unexpected.txt","content":"fixture"}' } }] }), /工具调用/]],
  ['返还未知资料编号', [response({ ...ready, sourceIds: ['A10'] }), /资料编号/]],
]);

async function loopback() {
  const firstPrompt = '整理第三店库存，生成库存.xlsx，保留原始条目，并核对缺货行数。';
  const requests = [];
  server = http.createServer(async (req, res) => {
    try {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      if (body.stream) {
        requests.push({ normalStreaming: true });
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end('data: ' + json({ choices: [{ index: 0, delta: { role: 'assistant', content: '普通聊天回归已完成' }, finish_reason: null }] })
          + '\n\ndata: ' + json({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
        return;
      }
      const context = JSON.parse(body.messages.at(-1).content);
      assert.equal(body.response_format?.json_schema?.strict, true);
      if (alternate) assert.equal(body.response_format.json_schema.schema.properties.questions.maxItems, 1);
      assert.equal(body.stream, false);
      assert(!Object.hasOwn(body, 'tools'));
      assert(!Object.hasOwn(body, 'tool_choice'));
      const latest = context.latest;
      if (periodMode && latest === firstPrompt) {
        const library = await readConversationLibrary(path.join(fixture, 'loopback'), { emptyIfMissing: true });
        const chat = library.conversations.find(item => item.id === library.activeId);
        assert(chat?.messages.some(message => message.role === 'user' && message.content === firstPrompt),
          'The first revision request must use a conversation already saved to disk');
        report.firstRevisionSavedBeforeModel = true;
      }
      const amendment = body.response_format.json_schema.name === 'scodex_task_amendment';
      requests.push({ latest, historyCount: context.history?.length || 0, sourceIds: context.sources.map(source => source.id), toolDefinitions: 0,
        ...(periodMode && { history: context.history }),
        ...(revisions && { amendment, previous: Boolean(context.previous) }) });
      let reply = invalid.get(latest)?.[0] || response(ready);
      if (amendment) {
        assert.equal(Object.hasOwn(context, 'history'), false);
        assert.deepEqual(context.previous.constraints, ready.constraints);
        assert.equal(context.previous.deliverables[0], '库存.docx');
        const bad = latest === '不要改变任何硬要求，只检查范围';
        reply = response({ status: 'ready', questions: [], edits: bad
          ? [{ field: 'removeConstraints', quote: latest, values: ready.constraints }]
          : [{ field: 'scope', quote: '范围改到第四店', values: ['第四店'] }] });
      } else if (evidenceMode && latest.startsWith('选用5月的盘点资料')) {
        reply = response({ ...ready, scope: ['5月'], deliverables: ['报告.docx'], constraints: [] });
      } else if (periodMode && latest.includes('库存盘点整理成 版次.docx')) {
        assert.match(latest, /把5月的库存盘点.*选定5月材料/u);
        assert.doesNotMatch(latest, /4 月|同一天|最近那份|日期靠后/u);
        reply = response({ ...ready, scope: ['4月与5月的库存盘点材料同一天收到', '第二仓'], deliverables: ['版次.docx'] });
      } else if (periodMode && latest.startsWith('汇总华北分部的签收和退货')) {
        reply = response({ ...ready, scope: ['华北分部', '六月至八月'], deliverables: ['签收.xlsx'],
          constraints: [], acceptanceCriteria: [] });
      } else if (periodMode && latest.startsWith('选 5 月的盘点材料，汇总后把')) {
        reply = response({ ...ready, status: 'clarify', acceptanceCriteria: [], questions: ['收件人是谁，允许外发哪些字段？'] });
      } else if (evidenceMode && latest.startsWith('制作跨月报告')) {
        reply = response({ ...ready, scope: ['三月至四月'], constraints: [] });
      } else if (evidenceMode && (latest.startsWith('更正，最后改成 库存.pptx') || latest.startsWith('另起一项'))) {
        const correction = latest.startsWith('更正');
        reply = response({ ...ready, deliverables: [correction ? '库存.pptx' : '日历.docx'],
          constraints: correction && context.history.length ? ['硬约束：不列采购单价'] : [] });
      } else if (latest.includes('改为')) {
        assert(context.history.some(item => item.role === 'user' && item.content.includes('保留原始条目')));
        const source = context.sources.find(item => item.label === 'stock.csv');
        assert(source?.excerpt.includes('sku,count'));
        reply = response({ ...ready, deliverables: ['库存.docx'], sourceIds: [source.id] });
      } else if (latest.includes('最近的盘点')) {
        reply = response({ ...ready, status: 'clarify', deliverables: [], acceptanceCriteria: [], questions: ['应采用 11 月还是 12 月的盘点？'] });
      } else if (latest === '使用历史资料的权限核对') {
        assert.equal(context.sources.length, 0);
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(json(reply));
    } catch (error) {
      report.fixtureError = error.message;
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  await launch(schemaMode, 'loopback');
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
  await page.evaluate('window.scodex.savePreferences({contextAccess:"manual",trayEnabled:false,closeConfirmation:"never",useLearningMemory:false})');
  await page.evaluate('window.scodex.saveModelConnection(' + json({ baseUrl, apiKey: 'intent-test-local', model: 'intent-fixture',
    models: ['intent-fixture'], apiProtocol: 'chat', multiModelEnabled: false, retryLimit: 0 }) + ')');
  await quit();
  const workspace = await launch(schemaMode, 'loopback');

  const file = path.join(workspace, 'stock.csv');
  await fs.writeFile(file, 'sku,count\nA,2\n', { flag: 'wx' });
  const before = await sha256(file);
  const entries = await fs.readdir(workspace);

  async function check(label, action) {
    stage = label;
    report.checks.push({ label, ...await action() });
    await persist();
    console.log('PASS ' + label);
  }
  let firstDraft, secondDraft;
  await check('实际输入框显示结构化需求规格', async () => {
    const event = await uiSend(firstPrompt);
    assert.equal(event.outcome, 'complete', event.message);
    if (periodMode) assert.equal(report.firstRevisionSavedBeforeModel, true);
    assert.deepEqual(event.taskIntentPreview.spec, { schemaVersion: 1, ...ready });
    firstDraft = event.taskIntentPreview.revision;
    return { requestId: event.requestId, elapsedMs: event.elapsedMs };
  });
  await check('实际上传、多轮修正与引用', async () => {
    await attach(file);
    const event = await uiSend('用刚上传的表，输出改为库存.docx。其他要求沿用。');
    assert.equal(event.outcome, 'complete', event.message);
    assert.deepEqual(event.taskIntentPreview.spec.deliverables, ['库存.docx']);
    assert.deepEqual(event.taskIntentPreview.spec.constraints, ['保留原始条目']);
    assert.deepEqual(event.taskIntentPreview.sources, [{ id: 'A1', label: 'stock.csv' }]);
    secondDraft = event.taskIntentPreview.revision;
    return { requestId: event.requestId, elapsedMs: event.elapsedMs };
  });
  if (revisions) {
    const currentConversation = requestId => wait(() => page.evaluate('window.scodex.getAppState().then(s => s.library.conversations.find(c=>c.messages.some(m=>m.id==='
      + json(requestId) + ' && !m.pending))?.id || "")'), 'Saved conversation');
    const secondRequest = report.checks.at(-1).requestId;
    const chatId = await currentConversation(secondRequest);
    const history = () => page.evaluate('window.scodex.getAppState().then(s => s.library.conversations.find(c=>c.id===' + json(chatId) + ').messages)');
    await check('旧版本与重复确认被拒绝，当前版本可见并保存', async () => {
      assert.equal(firstDraft.number, 1);
      assert.equal(secondDraft.number, 2);
      const count = requests.length;
      const expired = await send('确认需求 ' + firstDraft.code, { conversationId: chatId });
      assert.equal(expired.outcome, 'error', expired.message);
      assert.match(expired.message, /失效/);
      const event = await uiSend('确认需求 ' + secondDraft.code);
      assert.deepEqual(event.taskIntentPreview.revision, { number: 2, confirmed: true });
      await currentConversation(event.requestId);
      const repeated = await send('确认需求 ' + secondDraft.code, { conversationId: chatId });
      assert.match(repeated.message, /失效/);
      assert.equal(requests.length, count);
      const persisted = await fs.readdir(path.join(fixture, 'loopback', 'task-intents'));
      assert.equal(persisted.length, 1);
      const packet = await fs.readFile(path.join(fixture, 'loopback', 'task-intents', persisted[0]));
      assert(!packet.includes(Buffer.from(ready.constraints[0])));
      return { conversationId: chatId, persistedEntries: persisted.length, confirmed: event.taskIntentPreview.revision.number };
    });
    await quit();
    await launch(schemaMode, 'loopback');
    await check('重开已确认任务后改变格式、保留引用和其他字段', async () => {
      const count = requests.length;
      const event = await uiSend('更正，最后改成 库存.pptx。其他要求都沿用。');
      assert.equal(event.outcome, 'complete', event.message);
      assert.deepEqual(event.taskIntentPreview.spec, { schemaVersion: 1, ...ready, deliverables: ['库存.pptx'], sourceIds: ['A1'] });
      assert.deepEqual(event.taskIntentPreview.sources, [{ id: 'A1', label: 'stock.csv' }]);
      assert.equal(event.taskIntentPreview.revision.number, 3);
      assert.deepEqual(event.taskIntentPreview.revision.changes, ['deliverables']);
      const changeVisible = await page.evaluate('document.querySelector(".message-list")?.innerText.includes("本次改动 交付物")');
      assert.equal(changeVisible, true);
      assert.equal(event.taskIntentPreview.modelElapsedMs, 0);
      assert.equal(requests.length, count);
      assert.equal(await currentConversation(event.requestId), chatId);
      return { requestId: event.requestId, elapsedMs: event.elapsedMs, modelRequests: 0 };
    });
    await check('字段级模型编辑只更新明确范围，试图移除原约束被拒绝', async () => {
      const messages = await history();
      const event = await send('范围改到第四店，其余要求照旧。', { conversationId: chatId, messages });
      assert.equal(event.outcome, 'complete', event.message);
      assert.deepEqual(event.taskIntentPreview.spec, { schemaVersion: 1, ...ready, deliverables: ['库存.docx'], scope: ['第四店'], sourceIds: ['A1'] });
      assert.equal(requests.at(-1).amendment, true);
      const rejected = await send('不要改变任何硬要求，只检查范围', { conversationId: chatId, messages });
      assert.equal(rejected.outcome, 'error', rejected.message);
      assert.match(rejected.message, /规格不符合/);
      const lost = await send('更正，最后改成 库存.pptx。其他要求都沿用。', { conversationId: chatId });
      assert.match(lost.taskIntentPreview.spec.questions[0], /重新附上/);
      const stale = await send('确认需求 ' + event.taskIntentPreview.revision.code, { conversationId: chatId });
      assert.match(stale.message, /失效/);
      return { requestId: event.requestId, missingSource: lost.requestId, failedRemoval: rejected.requestId };
    });
    await check('切换为仅对话后不发送已确认规格或附件历史', async () => {
      const messages = await history();
      await page.evaluate('window.scodex.savePreferences({contextAccess:"chat-only"})');
      const event = await send('使用历史资料的权限核对', { conversationId: chatId, messages });
      assert.equal(event.outcome, 'complete', event.message);
      assert.equal(requests.at(-1).previous, false);
      assert.equal(requests.at(-1).historyCount, 0);
      assert.deepEqual(requests.at(-1).sourceIds, []);
      await page.evaluate('window.scodex.savePreferences({contextAccess:"manual"})');
      return { requestId: event.requestId };
    });
    await check('两个已保存的项目任务并行产生独立草稿', async () => {
      const ids = [];
      const projectPaths = [];
      for (const name of ['甲', '乙']) {
        const folder = path.join(fixture, 'revision-project-' + name);
        await fs.mkdir(folder);
        const result = await page.evaluate('window.scodex.addProject(' + json({ name: '需求项目' + name, path: folder, select: false }) + ')');
        ids.push(result.createdProjectId);
        projectPaths.push(folder);
      }
      const library = await page.evaluate('window.scodex.getAppState().then(s=>s.library)');
      const target = library.conversations.find(chat => chat.id === chatId);
      assert(target);
      const chats = ids.map(projectId => ({ ...target, id: randomUUID(), projectId, messages: [] }));
      await page.evaluate('window.scodex.saveHistory(' + json({ ...library, conversations: [...library.conversations, ...chats] }) + ')');
      const results = await Promise.all(chats.map((chat, index) =>
        send('独立项目需求' + index, { conversationId: chat.id, projectId: chat.projectId })));
      assert(results.every(result => result.outcome === 'complete' && result.taskIntentPreview.revision.number === 1));
      const crossed = await send('确认需求 ' + results[0].taskIntentPreview.revision.code, { conversationId: chats[1].id, projectId: chats[1].projectId });
      assert.match(crossed.message, /失效/);
      const spoofed = await send('跨项目核对', { conversationId: chats[0].id, projectId: chats[1].projectId });
      assert.match(spoofed.message, /所属项目已变化/);
      for (const folder of projectPaths) assert.deepEqual(await fs.readdir(folder), []);
      return { requestIds: results.map(result => result.requestId), crossed: crossed.requestId };
    });
  }
  await check('模糊目标返回一条澄清', async () => {
    const event = await send('整理最近的盘点，已有 11 月和 12 月两份资料。');
    assert.equal(event.taskIntentPreview.spec.status, 'clarify');
    assert.equal(event.taskIntentPreview.spec.questions.length, 1);
    return { requestId: event.requestId };
  });
  if (evidenceMode) {
    const conflict = '交付汇总.xlsx。数据仅纳入３月记录；并且务必统计四月数据。';
    const ambiguity = '整理最近收到的那份盘点。四月与 5 月的两份材料同一天收到。';
    await check('可证明的互斥月份先澄清，无模型请求或确认草稿', async () => {
      const count = requests.length;
      const event = await uiSend(conflict);
      assert.equal(event.outcome, 'complete', event.message);
      assert.match(event.taskIntentPreview.spec.questions[0], /3.*四.*确认/u);
      assert.equal(event.taskIntentPreview.revision, undefined);
      assert.equal(event.taskIntentPreview.modelElapsedMs, 0);
      assert.equal(requests.length, count);
      return { requestId: event.requestId, elapsedMs: event.elapsedMs, modelRequests: 0 };
    });
    await check('同批到件先澄清，明确期次后走正常模型路径', async () => {
      const count = requests.length;
      const event = await send(ambiguity);
      assert.equal(event.taskIntentPreview.spec.status, 'clarify');
      assert.match(event.taskIntentPreview.spec.questions[0], /四月还是5 月/u);
      assert.equal(requests.length, count);
      const choice = await send('选用5月的盘点资料，仍输出报告.docx。', { messages: [
        { role: 'user', content: ambiguity }, { role: 'assistant', content: event.taskIntentPreview.spec.questions[0] },
      ] });
      assert.equal(choice.taskIntentPreview.spec.status, 'ready');
      assert.deepEqual(choice.taskIntentPreview.spec.scope, ['5月']);
      assert.equal(requests.length, count + 1);
      assert.equal(requests.at(-1).historyCount, periodMode ? 1 : 2);
      if (periodMode) {
        const priorText = requests.at(-1).history[0].content;
        assert.match(priorText, /5月的盘点/u);
        assert.doesNotMatch(priorText, /最近那份|四月|同一天/u);
      }
      return { requestIds: [event.requestId, choice.requestId], modelRequests: 1 };
    });
    await check('合法跨月范围与引用文字交还模型，复合硬约束保留', async () => {
      const count = requests.length;
      const event = await send('制作跨月报告。只统计三月至四月的记录，且同时用附件核对。引用「只统计三月，同时必须统计四月」写在注释里。');
      const spec = event.taskIntentPreview.spec;
      assert.equal(spec.status, 'ready');
      assert.deepEqual(spec.scope, ['三月至四月']);
      assert.deepEqual(spec.constraints, ['只统计三月至四月的记录']);
      assert.equal(requests.length, count + 1);
      return { requestId: event.requestId, modelRequests: 1 };
    });
    if (periodMode) {
      await check('已选月份移除纯到件背景并保留其他统计对象', async () => {
        const event = await send(boundaryCases.find(entry => entry.id === 'explicit-order').prompt);
        assert.equal(event.outcome, 'complete', event.message);
        assert.deepEqual(event.taskIntentPreview.spec.scope, ['第二仓', '5月']);
        return { requestId: event.requestId, scope: event.taskIntentPreview.spec.scope };
      });
      await check('跨月验收条件缺空时采用用户明确给出的首尾条件', async () => {
        const actual = await send(modelGuards[0].prompt);
        assert.equal(actual.outcome, 'complete', actual.message);
        assert.deepEqual(actual.taskIntentPreview.spec.scope, ['华北分部', '六月至八月']);
        assert.deepEqual(actual.taskIntentPreview.spec.acceptanceCriteria, ['首尾月份都要计入']);
        assert(actual.taskIntentPreview.spec.constraints.includes('保留原表'));
        return { requestId: actual.requestId, acceptance: actual.taskIntentPreview.spec.acceptanceCriteria };
      });
      await check('明确选期后仍须核对外发收件人和字段', async () => {
        const actual = await send(modelGuards[1].prompt);
        assert.equal(actual.taskIntentPreview.spec.status, 'clarify');
        assert.match(actual.taskIntentPreview.spec.questions[0], /收件人.*外发.*字段/u);
        assert(!actual.taskIntentPreview.revision);
        return { requestId: actual.requestId };
      });
    }
    await check('无已确认规格时仅在显式沿用轮保留上一条硬约束', async () => {
      const history = [{ role: 'user', content: '汇总第三店库存，输出 工作.xlsx。硬约束：不列采购单价。' },
        { role: 'assistant', content: '保留客户邮箱。' }];
      const before = requests.length;
      const correction = await send('更正，最后改成 库存.pptx。其他要求都沿用。', { messages: history });
      assert.deepEqual(correction.taskIntentPreview.spec.deliverables, ['库存.pptx']);
      assert.deepEqual(correction.taskIntentPreview.spec.constraints, ['不列采购单价']);
      const fresh = await send('另起一项，生成日历.docx。', { messages: history });
      assert.deepEqual(fresh.taskIntentPreview.spec.constraints, []);
      assert.equal(requests.length, before + 2);
      await page.evaluate('window.scodex.savePreferences({contextAccess:"chat-only"})');
      const denied = await send('更正，最后改成 库存.pptx。其他要求都沿用。', { messages: history });
      assert.deepEqual(denied.taskIntentPreview.spec.constraints, []);
      assert.equal(requests.at(-1).historyCount, 0);
      await page.evaluate('window.scodex.savePreferences({contextAccess:"manual"})');
      return { requestIds: [correction.requestId, fresh.requestId, denied.requestId], modelRequests: 3 };
    });
  }
  for (const [label, [, expected]] of invalid) {
    await check(label, async () => {
      const event = await send(label, { mode: 'code', executionEnabled: true });
      assert.equal(event.outcome, 'error');
      assert.match(event.message, expected);
      assert(!event.taskIntentPreview && !event.fileChanges);
      return { requestId: event.requestId, message: event.message };
    });
  }
  await check('仅对话权限拒绝当前附件并省略历史文件正文', async () => {
    await page.evaluate('window.scodex.savePreferences({contextAccess:"chat-only"})');
    const count = requests.length;
    const item = { name: 'mock.csv', size: 5, mimeType: 'text/csv', parsed: true, text: 'X,Y\n' };
    const rejected = await send('使用当前附件的权限核对', { attachments: [item] });
    assert.equal(rejected.outcome, 'rejected');
    assert.match(rejected.message, /仅对话权限/);
    assert.equal(requests.length, count);
    const hidden = await send('使用历史资料的权限核对', { messages: [{ role: 'user', content: '曾附加资料', attachments: [item] }] });
    assert.equal(hidden.outcome, 'complete', hidden.message);
    assert.equal(requests.length, count + 1);
    return { rejectedRequestId: rejected.requestId, historicSourceIds: requests.at(-1).sourceIds };
  });
  await check('预检前后工作目录与原文件摘要一致', async () => {
    assert.deepEqual(await fs.readdir(workspace), entries);
    assert.equal(await sha256(file), before);
    const operations = await page.evaluate('window.__intentOperations');
    assert(operations.every(name => name === 'architecture_route'));
    assert.equal(report.fixtureError, undefined);
    return { before, after: before, checkedOperations: operations };
  });
  await quit();

  await launch('', 'loopback');
  await check('关闭候选参数后原对话仍可正常回复', async () => {
    const event = await uiSend('请简短回答，用于确认 D02 普通聊天回归。');
    assert.equal(event.outcome, 'complete', event.message);
    assert(!event.taskIntentPreview);
    assert.equal(requests.at(-1).normalStreaming, true);
    return { requestId: event.requestId, elapsedMs: event.elapsedMs };
  });
  report.requests = requests;
}

async function officeDocxMatrix(workspace, profile, workload) {
  const subjects = ['盘点库存', '核算销售', '汇总巡检', '核对预算', '统计服务工单'];
  const numbers = [[3, 5], [0, 68, 23], [9, 0, 7, 2], [450, -80], [4, 3, 15, 6, 8]];
  const cases = Array.from({ length: 145 }, (_, index) => {
    const normal = index < 100;
    const ordinal = (normal ? index + 1 : index - 99);
    const id = 'D03-' + (normal ? 'N' : 'R') + String(ordinal).padStart(3, '0');
    const subject = subjects[index % subjects.length];
    const values = numbers[index % numbers.length].map(value => value + Math.floor(index / subjects.length));
    const text = ['条目,数量', ...values.map((value, row) => '项目' + (row + 1) + ',' + value)].join('\n') + '\n';
    return { id, filename: id + '.docx', conversationId: randomUUID(), calls: 0,
      sample: { subject, source: id + '.csv', text, expected: values.reduce((sum, value) => sum + value, 0),
        fault: normal ? null : [502, 503, 504][(ordinal - 1) % 3] } };
  });
  const matrix = report.a2 = { input: 'five synthetic CSV accounting and operational scenarios', waveSize: 4, planned: { normal: 100, network: 45, reopen: 20 },
    cases: [], receipts: [] };
  const input = job => ({ conversationId: job.conversationId, projectId: '' });
  const openNew = async wave => {
    for (const job of wave) {
      workload.set(job.filename, job);
      const sourcePath = path.join(workspace, job.sample.source);
      const bytes = Buffer.from(job.sample.text);
      await fs.writeFile(sourcePath, bytes, { flag: 'wx' });
      job.sourceHash = await sha256(sourcePath);
      job.attachments = await page.evaluate('window.scodex.prepareChatAttachments([{name:' + json(job.sample.source)
        + ',mimeType:"text/csv",data:Uint8Array.from(' + json([...bytes]) + ')}],[])');
      assert.equal(job.attachments.length, 1);
      assert.equal(job.attachments[0].parseStatus, 'parsed');
      assert.equal(job.attachments[0].text, job.sample.text);
    }
    const chats = wave.map(job => ({ id: job.conversationId, title: job.sample.subject + ' ' + job.id, projectId: '',
      messages: [{ id: randomUUID(), role: 'user', content: '引用并保存本次样本资料。', attachments: job.attachments }] }));
    await page.evaluate('window.scodex.getAppState().then(s=>window.scodex.saveHistory({...s.library,conversations:[...s.library.conversations,...'
      + json(chats) + ']}))');
  };

  function executionEvents(requestId) {
    return page.evaluate('window.__officeEvents.filter(e=>e.requestId===' + json(requestId)
      + ').flatMap(e=>{const state=e.patch?.taskExecution||e.item?.operation?.taskExecution;return state?[{...state,receivedAt:e.observedAt}]:[]})');
  }
  async function runCase(job) {
    const requestId = randomUUID();
    const row = { id: job.id, scenario: job.sample.subject, source: job.sample.source, sourceHash: job.sourceHash,
      faultStatus: job.sample.fault, requestId, conversationId: job.conversationId, expectedTotal: job.sample.expected };
    try {
      const started = Date.now();
      const draft = await send(job.sample.subject + '，生成 ' + job.filename + '。保留原始条目，核对合计。',
        { ...input(job), attachments: job.attachments });
      assert.equal(draft.outcome, 'complete', draft.message);
      assert.deepEqual(draft.taskIntentPreview.sources.map(source => source.label), [job.sample.source]);
      const confirmed = await send('确认需求 ' + draft.taskIntentPreview.revision.code, input(job));
      assert.equal(confirmed.taskIntentPreview?.revision?.confirmed, true, confirmed.message);
      const plan = await send('制定办公计划 1', input(job));
      assert.equal(plan.outcome, 'complete', plan.message);
      const code = plan.text.match(/执行办公计划 ([a-f0-9]{12})/u)?.[1];
      assert(code);
      job.command = '执行办公计划 ' + code;
      const running = send(job.command, { ...input(job), requestId });
      const approval = await wait(() => page.evaluate('window.__officeEvents.find(e=>e.requestId===' + json(requestId)
        + '&&e.type==="approval"&&e.approval)'), 'Approval ' + job.id, 10000);
      assert.equal(approval.approval.path, path.join(workspace, job.filename));
      assert.equal(job.calls, 0);
      row.approvalWaitMs = Date.now() - approval.observedAt;
      assert(await page.evaluate('window.scodex.approveAgentCommand(' + json(approval.approval.id) + ',true)'));
      const result = await running;
      assert.equal(result.outcome, 'complete', result.message);
      assert.deepEqual(result.fileChanges?.files.map(file => file.path), [job.filename]);
      row.endToEndMs = Date.parse(result.finishedAt) - started;
      row.executeMs = Math.max(0, Math.round(result.elapsedMs - row.approvalWaitMs));
      const events = await executionEvents(requestId);
      assert.deepEqual(events.map(event => event.phase),
        ['approval', 'queued', 'generating', ...(job.sample.fault ? ['retrying'] : []), 'committing', 'succeeded']);
      assert(events.every((event, index) => event.sequence === index + 1));
      row.eventDelaysMs = events.map(event => event.receivedAt - event.at);
      row.queueToGenerationMs = events[2].at - events[1].at;
      assert.equal(job.calls, job.sample.fault ? 2 : 1);
      const target = path.join(workspace, job.filename);
      const doc = await page.evaluate('window.scodex.previewOffice(' + json(target) + ')');
      assert(doc.editable);
      const contents = doc.text;
      assert(contents.includes(job.sample.subject) && contents.includes('合计 ' + job.sample.expected + ' 项。'));
      assert(contents.includes('来源 ' + job.sample.source));
      assert.equal(doc.hash, await sha256(target));
      assert.equal(job.sourceHash, await sha256(path.join(workspace, job.sample.source)));
      row.documentHash = job.documentHash = doc.hash;
      row.passed = true;
    } catch (error) {
      row.passed = false;
      row.error = error.message;
    } finally { row.modelCalls = job.calls; }
    return row;
  }

  for (let offset = 0; offset < cases.length; offset += matrix.waveSize) {
    const wave = cases.slice(offset, offset + matrix.waveSize);
    const boundary = offset < 100 ? 100 : cases.length;
    assert(offset + wave.length <= boundary);
    await openNew(wave);
    const rows = await Promise.all(wave.map(runCase));
    matrix.cases.push(...rows);
    await persist();
    if (rows.some(row => !row.passed)) throw Error('A2 first failed wave: ' + rows.filter(row => !row.passed).map(row => row.id + ' ' + row.error).join(' | '));
    if (matrix.cases.length % 20 === 0 || matrix.cases.length === cases.length) console.log('A2 DOCX ' + matrix.cases.length + '/' + cases.length);
  }

  stage = 'A2 load seeded chats in the renderer before exiting';
  // Graceful exit persists the renderer library. Load the synthetic chats before it snapshots them.
  const active = cases[0].conversationId;
  const ids = cases.map(job => job.conversationId);
  const title = cases[0].sample.subject + ' ' + cases[0].id;
  await page.evaluate('(async()=>{const {library}=await window.scodex.getAppState();'
    + 'const saved=new Set(library.conversations.map(c=>c.id));if(!' + json(ids)
    + '.every(id=>saved.has(id)))throw Error("Missing synthetic conversations before reload");'
    + 'await window.scodex.saveHistory({...library,activeId:' + json(active) + '});setTimeout(()=>location.reload(),0);})()');
  await wait(() => page.evaluate('Boolean(document.querySelector(' + json(composer)
    + ')&&document.body.innerText.includes(' + json(title) + '))'), 'Renderer loaded the synthetic library', 30000);
  await quit();
  assert.equal(await launch(schemaMode, profile), workspace);
  stage = 'A2 verify persisted conversations and receipts after restart';
  matrix.persistedConversations = await page.evaluate('window.scodex.getAppState().then(s=>s.library.conversations'
    + '.filter(c=>' + json(ids) + '.includes(c.id)).length)');
  assert.equal(matrix.persistedConversations, cases.length);
  const reopened = cases.filter((_, index) => index < 100 && index % 5 === Math.floor(index / 5) % 5);
  assert.equal(reopened.length, 20);
  for (const job of reopened) {
    const target = path.join(workspace, job.filename);
    const before = await fs.stat(target, { bigint: true });
    const checked = await send(job.command, input(job));
    assert.equal(checked.outcome, 'complete', checked.message);
    assert.match(checked.text, /原回执/u);
    assert.equal(checked.operations, 0);
    assert.equal(await sha256(target), job.documentHash);
    const after = await fs.stat(target, { bigint: true });
    assert.equal(after.ino, before.ino);
    assert.equal(after.mtimeNs, before.mtimeNs);
    assert.equal(job.calls, 1);
    matrix.receipts.push({ id: job.id, reopened: true, modelCalls: 0, writes: 0, documentHash: job.documentHash });
    await persist();
  }
  const docx = (await fs.readdir(workspace)).filter(name => /^D03-[NR]\d{3}\.docx$/u.test(name)).sort();
  assert.deepEqual(docx, cases.map(job => job.filename).sort());
  assert.equal(new Set(matrix.cases.map(row => row.documentHash)).size, cases.length);
  const percentile = values => values.sort((a, b) => a - b)[Math.ceil(0.95 * values.length) - 1];
  matrix.summary = {
    totalDocuments: docx.length, duplicateEffects: 0,
    normal: { passed: matrix.cases.filter(row => !row.faultStatus && row.passed).length,
      endToEndP95Ms: percentile(matrix.cases.filter(row => !row.faultStatus).map(row => row.endToEndMs)),
      approvedExecutionP95Ms: percentile(matrix.cases.filter(row => !row.faultStatus).map(row => row.executeMs)) },
    network: { passed: matrix.cases.filter(row => row.faultStatus && row.passed).length,
      endToEndP95Ms: percentile(matrix.cases.filter(row => row.faultStatus).map(row => row.endToEndMs)),
      approvedExecutionP95Ms: percentile(matrix.cases.filter(row => row.faultStatus).map(row => row.executeMs)) },
    reopened: matrix.receipts.length,
    eventP95Ms: percentile(matrix.cases.flatMap(row => row.eventDelaysMs)),
    eventSamples: matrix.cases.flatMap(row => row.eventDelaysMs).length,
  };
  assert(matrix.summary.eventP95Ms <= 2000);
  assert.equal(report.fixtureError, undefined);
  console.log(json(matrix.summary));
}

function officeFaultCases(workspace, workload) {
  const input = job => ({ conversationId: job.conversationId, projectId: '' });
  async function pending(job) {
    const expression = '(() => { const id=' + json(job.requestId) + '; return {'
      + 'approval:window.__officeEvents.find(e=>e.requestId===id&&e.type==="approval"&&e.approval)?.approval,'
      + 'terminal:window.__intentEnds.find(e=>e.requestId===id)}; })()';
    return wait(async () => {
      const { approval, terminal } = await page.evaluate(expression);
      assert.ok(!terminal, 'Approval ' + job.filename + ' ended early (' + terminal?.outcome + '): ' + terminal?.message);
      return approval;
    }, 'Approval ' + job.filename, 10_000);
  }
  const phase = (job, name) => wait(() => page.evaluate('window.__officeEvents.find(e=>e.requestId===' + json(job.requestId)
    + '&&(e.patch?.taskExecution||e.item?.operation?.taskExecution)?.phase===' + json(name) + ')'), name + ' ' + job.filename, 10_000);
  async function approve(job) {
    const approval = await pending(job);
    assert.equal(approval.path, job.target);
    assert(await page.evaluate('window.scodex.approveAgentCommand(' + json(approval.id) + ',true)'));
  }
  const describe = job => '生成 ' + job.filename + '，保留原始条目，核对缺货行数。';
  async function prepare(ids) {
    // Let the renderer finish its startup autosave before seeding synthetic conversations.
    await wait(() => page.evaluate('document.querySelector(".history-save-state")?.textContent==="已保存到本机"'),
      'Desktop history hydrated and saved');
    const jobs = ids.map(id => {
      const filename = id + '.docx';
      const job = { id, filename, target: path.join(workspace, filename), conversationId: randomUUID(), requestId: randomUUID(), calls: 0 };
      workload.set(filename, job);
      return job;
    });
    const chats = jobs.map(job => ({ id: job.conversationId, title: job.id, projectId: '',
      messages: [{ id: randomUUID(), role: 'user', content: '本会话记录合成库存验证。' }] }));
    await page.evaluate('window.scodex.getAppState().then(s=>window.scodex.saveHistory({...s.library,conversations:[...s.library.conversations,...'
      + json(chats) + ']}))');
    for (let offset = 0; offset < jobs.length; offset += 4) {
      await Promise.all(jobs.slice(offset, offset + 4).map(async job => {
        const draft = await send(describe(job), input(job));
        assert.equal(draft.outcome, 'complete', draft.message);
        const confirmed = await send('确认需求 ' + draft.taskIntentPreview.revision.code, input(job));
        assert.equal(confirmed.taskIntentPreview?.revision?.confirmed, true, confirmed.message);
        const plan = await send('制定办公计划 1', input(job));
        assert.equal(plan.outcome, 'complete', plan.message);
        const code = plan.text.match(/执行办公计划 ([a-f0-9]{12})/u)?.[1];
        assert(code);
        job.command = '执行办公计划 ' + code;
      }));
    }
    return jobs;
  }
  const exists = file => fs.lstat(file, { bigint: true }).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  const missing = async file => assert.equal(await exists(file), null, file);
  async function checkDoc(job) {
    const preview = await page.evaluate('window.scodex.previewOffice(' + json(job.target) + ').then(d=>({hash:d.hash,text:d.text,editable:d.editable}))');
    assert(preview.editable && preview.text.includes('唯一编号 ' + job.filename));
    assert.equal(preview.hash, await sha256(job.target));
    return preview.hash;
  }
  async function checkReceipt(job) {
    const before = await exists(job.target);
    assert(before?.isFile());
    const calls = job.calls;
    const receipt = await send(job.command, input(job));
    assert.equal(receipt.outcome, 'complete', receipt.message);
    assert.match(receipt.text, /原回执/u);
    assert.equal(receipt.operations, 0);
    const documentHash = await checkDoc(job);
    const after = await exists(job.target);
    assert.equal(after.ino, before.ino);
    assert.equal(after.dev, before.dev);
    assert.equal(after.mtimeNs, before.mtimeNs);
    assert.equal(job.calls, calls);
    return { documentHash, newModelCalls: 0, newWrites: 0 };
  }
  const begin = job => dispatch(job.command, job.requestId, input(job));
  const finish = job => wait(() => page.evaluate('window.__intentEnds.find(e=>e.requestId===' + json(job.requestId) + ')'),
    'Office result ' + job.filename, officeExpiry ? 330_000 : 15_000);
  return { input, pending, phase, approve, prepare, missing, exists, checkDoc, checkReceipt, begin, finish };
}

const faultId = (prefix, index) => 'D03-' + prefix + String(index).padStart(3, '0');

async function officeRecoveryMatrix(workspace, profile, workload) {
  const { input, pending, phase, approve, prepare, missing, exists, checkDoc, checkReceipt, begin, finish } = officeFaultCases(workspace, workload);
  const { extractFile } = require('@electron/asar');
  const source = extractFile(path.join(path.dirname(exe), 'resources', 'app.asar'), 'electron/task-office-run.cjs').toString('utf8').split('\n');
  const subjects = [
    { kind: 'stage-synced', count: 10, line: 'await verifyReceipt(temporary, sha256, fileId);' },
    { kind: 'link-created', count: 10, line: 'await verifyReceipt(target, sha256, fileId);' },
    { kind: 'link-not-attempted', count: 4, boundary: true, line: 'await fs.link(temporary, target);' },
    { kind: 'link-removed-externally', count: 3, boundary: true, line: 'await verifyReceipt(target, sha256, fileId);' },
    { kind: 'identical-copy', count: 3, boundary: true, line: 'await fs.link(temporary, target);' },
  ];
  const matrix = report.recovery = { independent: [], boundaries: [], planned: { crashes: 20, duplicates: 20, reopens: 15, unknownReceipts: 10, revocations: 10 } };
  let next = 1;
  const id = prefix => faultId(prefix, next++);
  async function record(section, job, kind, evidence) {
    section.push({ id: job.id, conversationId: job.conversationId, kind, modelCalls: job.calls, ...evidence });
    await persist();
  }
  async function interrupt() {
    const pid = child.pid;
    assert(child.kill(), 'Only terminate the isolated process created by this driver');
    await wait(() => stopped(), 'Interrupted isolated process exited');
    await quit();
    report.exits.at(-1).expectedInterruption = true;
    return pid;
  }

  stage = 'A2 repeated delivery while an approved task runs';
  const duplicates = await prepare(Array.from({ length: 20 }, () => id('C')));
  for (const job of duplicates) {
    job.hold = true;
    await begin(job);
    await approve(job);
    await wait(() => job.release, 'First model request ' + job.id, 10_000);
    const duplicate = await send(job.command, input(job));
    assert.notEqual(duplicate.outcome, 'complete');
    assert.match(duplicate.message, /已有任务运行/u);
    assert.equal(job.calls, 1);
    await missing(job.target);
    job.release();
    const result = await finish(job);
    assert.equal(result.outcome, 'complete', result.message);
    assert.deepEqual(result.fileChanges?.files.map(file => file.path), [job.filename]);
    const receipt = await checkReceipt(job);
    await record(matrix.independent, job, 'in-flight-duplicate', { original: job.requestId, duplicate: duplicate.requestId, ...receipt });
  }
  console.log('A2 in-flight duplicates 20/20');

  stage = 'A2 restart while approved tasks wait';
  const reopens = await prepare(Array.from({ length: 15 }, () => id('C')));
  for (let offset = 0; offset < reopens.length; offset += 4) {
    const wave = reopens.slice(offset, offset + 4);
    const locked = wave.map(job => job.requestId);
    for (const job of wave) {
      await begin(job);
      await pending(job);
      assert(await page.evaluate('window.scodex.pauseMessage(' + json(job.requestId) + ')'));
      await approve(job);
      await phase(job, 'queued');
      assert.equal(job.calls, 0);
    }
    const interruptedPid = await interrupt();
    assert.equal(await launch(schemaMode, profile), workspace);
    for (const [index, job] of wave.entries()) {
      stage = 'A2 restart while approved tasks wait: ' + job.id;
      await missing(job.target);
      assert.match((await send(job.command.replace('执行', '查看'), input(job))).text, /执行已中断/u);
      job.requestId = randomUUID();
      await begin(job);
      await pending(job);
      assert.equal(job.calls, 0);
      await approve(job);
      const result = await finish(job);
      assert.equal(result.outcome, 'complete', result.message);
      assert.deepEqual(result.fileChanges?.files.map(file => file.path), [job.filename]);
      assert.equal(job.calls, 1);
      await record(matrix.independent, job, 'approved-queue-reopen', { interruptedPid, original: locked[index],
        resumed: job.requestId, ...await checkReceipt(job) });
    }
  }
  console.log('A2 approved queue reopen 15/15');

  stage = 'A2 approval revocation';
  const revocations = await prepare(Array.from({ length: 10 }, () => id('B')));
  for (let offset = 0; offset < revocations.length; offset += 4) {
    const wave = revocations.slice(offset, offset + 4);
    for (const job of wave) {
      await begin(job);
      await pending(job);
    }
    await page.evaluate('window.scodex.savePreferences({contextAccess:"chat-only"})');
    for (const job of wave) {
      await approve(job);
      const result = await finish(job);
      assert.equal(result.outcome, 'error', result.message);
      assert.match(result.message, /访问设置已变化/u);
      assert.equal(job.calls, 0);
      await missing(job.target);
      await record(matrix.boundaries, job, 'revoked-approval', { newWrites: 0 });
    }
    await page.evaluate('window.scodex.savePreferences({contextAccess:"manual"})');
  }
  console.log('A2 revocations 10/10');
  await quit();

  const stageDirectory = path.join(fixture, profile, 'runtime-temp');
  for (const subject of subjects) {
    assert.equal(source.filter(line => line.trim() === subject.line).length, 1);
    const lineNumber = source.findIndex(line => line.trim() === subject.line);
    for (let ordinal = 1; ordinal <= subject.count; ordinal++) {
      stage = 'A2 ' + subject.kind + ' ' + ordinal;
      assert.equal(await launch(schemaMode, profile, true), workspace);
      const { breakpointId, locations } = await mainInspector.client.command('Debugger.setBreakpointByUrl', {
        lineNumber, urlRegex: 'task-office-run\\.cjs$',
      });
      assert.equal(locations.length, 1);
      assert.equal(locations[0].lineNumber, lineNumber);
      const [job] = await prepare([id(subject.boundary ? 'B' : 'C')]);
      job.hold = true;
      await begin(job);
      await approve(job);
      await wait(() => job.release, 'Model request held at the commit fixture', 10_000);
      const event = await phase(job, 'generating');
      const attemptId = (event.patch?.taskExecution || event.item.operation.taskExecution).attemptId;
      job.release();
      const paused = await wait(() => mainInspector.pause, 'Main process reached ' + subject.kind, 10_000);
      assert.deepEqual(paused.hitBreakpoints, [breakpointId]);
      assert.equal(paused.callFrames[0].location.lineNumber, lineNumber);
      assert.match(attemptId, /^[a-f0-9-]{36}$/u);
      const temporary = path.join(stageDirectory, 'office-' + attemptId + '.docx');
      const staged = await exists(temporary);
      assert(staged?.isFile() && staged.size > 0n);
      const contentHash = await sha256(temporary);
      const linked = ['link-created', 'link-removed-externally'].includes(subject.kind);
      if (linked) assert.equal((await exists(job.target)).ino, staged.ino);
      else await missing(job.target);
      assert.equal(job.calls, 1);
      const interruptedPid = await interrupt();
      const evidence = { interruptedPid, originalAttempt: attemptId, line: lineNumber + 1, stagedSha256: contentHash };
      let movedTarget;
      if (subject.kind === 'link-removed-externally') {
        movedTarget = path.join(fixture, job.id + '-user-moved.docx');
        await fs.rename(job.target, movedTarget);
        await missing(job.target);
      } else if (subject.kind === 'identical-copy') {
        await fs.copyFile(temporary, job.target, constants.COPYFILE_EXCL);
        assert.equal(await sha256(job.target), contentHash);
        assert.notEqual((await exists(job.target)).ino, staged.ino);
      }
      assert.equal(await launch(schemaMode, profile), workspace);
      const status = await send(job.command.replace('执行', '查看'), input(job));
      assert.equal(status.outcome, 'complete', status.message);
      assert.match(status.text, subject.kind === 'stage-synced' ? /执行已中断/u : /保存回执待核对/u);
      if (subject.boundary) {
        const observed = await exists(job.target);
        const checked = await send(job.command, input(job));
        assert.equal(checked.outcome, 'error', checked.message);
        assert.match(checked.message, observed ? /文件身份与保存回执不符/u : /无法核对保存回执/u);
        assert.equal(await sha256(temporary), contentHash);
        if (movedTarget) assert.equal(await sha256(movedTarget), contentHash);
        const after = await exists(job.target);
        assert.equal(after?.ino, observed?.ino);
        assert.equal(after?.mtimeNs, observed?.mtimeNs);
        assert.equal(job.calls, 1);
        evidence.newWrites = 0;
        evidence.newModelCalls = 0;
        evidence.error = checked.message;
      } else if (linked) {
        Object.assign(evidence, await checkReceipt(job));
        assert.equal(evidence.documentHash, contentHash);
        await missing(temporary);
        assert.match((await send(job.command.replace('执行', '查看'), input(job))).text, /已完成/u);
      } else {
        job.hold = false;
        job.requestId = randomUUID();
        await begin(job);
        await pending(job);
        assert.equal(job.calls, 1);
        await missing(job.target);
        await approve(job);
        const result = await finish(job);
        assert.equal(result.outcome, 'complete', result.message);
        assert.deepEqual(result.fileChanges?.files.map(file => file.path), [job.filename]);
        assert.equal(job.calls, 2);
        evidence.resumedAttempt = job.requestId;
        evidence.documentHash = await checkDoc(job);
        await checkReceipt(job);
      }
      await record(subject.boundary ? matrix.boundaries : matrix.independent, job, subject.kind, evidence);
      await quit();
    }
    console.log('A2 ' + subject.kind + ' ' + subject.count + '/' + subject.count);
  }
  assert.equal(matrix.independent.length, 55);
  assert.equal(matrix.boundaries.length, 20);
  assert.equal(new Set([...matrix.independent, ...matrix.boundaries].map(row => row.conversationId)).size, 75);
  const files = (await fs.readdir(workspace)).filter(file => /^D03-[CB]\d{3}\.docx$/u.test(file));
  assert.equal(files.length, 58);
  matrix.summary = { independent: matrix.independent.length, boundaries: matrix.boundaries.length,
    publishedInWorkspace: files.length, duplicateEffects: 0 };
}

async function officeExpiryMatrix(workspace, workload) {
  const { pending, phase, approve, prepare, missing, begin, finish } = officeFaultCases(workspace, workload);
  const cases = await prepare(Array.from({ length: 10 }, (_, index) => faultId('B', 101 + index)));
  report.expiry = { cases: [], approvalLifetimeMs: 300_000 };
  for (const [index, job] of cases.entries()) {
    stage = 'A2 actual approval timer ' + job.id;
    job.observedAt = Date.now();
    job.approved = index >= 5;
    await begin(job);
    job.approval = await pending(job);
    assert.equal(job.approval.path, job.target);
    if (job.approved) {
      assert(await page.evaluate('window.scodex.pauseMessage(' + json(job.requestId) + ')'));
      await approve(job);
      await phase(job, 'queued');
    }
  }
  stage = 'A2 wait for both actual five-minute approval deadlines';
  for (const job of cases) {
    const result = await finish(job);
    assert.equal(result.outcome, 'error', result.message);
    assert.match(result.message, job.approved ? /批准已过期/u : /审批已过期/u);
    assert.equal(job.calls, 0);
    await missing(job.target);
    if (!job.approved) {
      await assert.rejects(page.evaluate('window.scodex.approveAgentCommand(' + json(job.approval.id) + ',true)'), /审批已结束/u);
    }
    const observedMs = Date.parse(result.finishedAt) - job.observedAt;
    assert(observedMs >= 299_000 && observedMs < 330_000, String(observedMs));
    report.expiry.cases.push({ id: job.id, requestId: job.requestId, conversationId: job.conversationId,
      kind: job.approved ? 'queued-approval-expired' : 'approval-request-expired', observedMs, modelCalls: 0, newWrites: 0 });
    await persist();
  }
  console.log('A2 five-minute deadlines 10/10');
}

async function officeMixedMatrix(workspace, profile, workload) {
  const { Workbook } = require('exceljs');
  const { parseCsv } = await import('../electron/csv.mjs');
  const { input, phase, approve, missing, exists, begin, finish } = officeFaultCases(workspace, workload);
  const counts = { docx: 16, xlsx: 12, csv: 8, pptx: 4 };
  const goals = { docx: '库存报告', xlsx: '整数列概览', csv: '附件索引', pptx: '简报演示' };
  const matrix = report.mixed = { counts, results: [], processSamples: [] };
  const jobs = [];
  const hashBuffer = bytes => createHash('sha256').update(bytes).digest('hex');
  async function sampleResources(label) {
    const pid = child.pid;
    assert(Number.isSafeInteger(pid) && pid > 0);
    const script = '$root=' + pid + ';$known=@($root);'
      + '$scodex=@(Get-CimInstance Win32_Process -Filter "Name=\'Scodex.exe\'");'
      + 'for($i=0;$i -lt 5;$i++){$known=@(($known+@($scodex|Where-Object{$known -contains $_.ParentProcessId}|ForEach-Object{$_.ProcessId}))|Sort-Object -Unique)};'
      + '$p=@(Get-Process -Id $known -ErrorAction SilentlyContinue);'
      + '[ordered]@{count=$p.Count;workingSet=($p|Measure-Object WorkingSet64 -Sum).Sum;privateBytes=($p|Measure-Object PrivateMemorySize64 -Sum).Sum;'
      + 'cpuSeconds=($p|Measure-Object CPU -Sum).Sum}|ConvertTo-Json -Compress';
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 10_000 });
    const sample = JSON.parse(stdout);
    assert(sample.count >= 1 && sample.workingSet > 0 && sample.privateBytes > 0);
    matrix.processSamples.push({ label, at: Date.now(), pid, ...sample });
  }

  stage = 'A5 prepare four real artifact formats';
  await wait(() => page.evaluate('document.querySelector(".history-save-state")?.textContent==="已保存到本机"'), 'History saved');
  for (const [format, count] of Object.entries(counts)) {
    for (let i = 0; i < count; i++) {
      const id = faultId('M', jobs.length + 1), filename = id + '.' + format;
      const job = { id, filename, format, target: path.join(workspace, filename), conversationId: randomUUID(), requestId: randomUUID(),
        calls: 0, mixed: { goal: goals[format], sources: [] } };
      if (format === 'xlsx') {
        const book = new Workbook();
        const sheet = book.addWorksheet('合成库存');
        sheet.addRows([['货号', '数量'], ...Array.from({ length: 24 }, (_, row) => ['货号' + (row + 1), row - i])]);
        const bytes = Buffer.from(await book.xlsx.writeBuffer());
        const name = id + '-source.xlsx';
        job.mixed.sources.push({ name, bytes });
        job.expectedTotal = 276 - 24 * i;
      }
      if (format === 'csv') {
        job.mixed.sources.push({ name: '=' + id + '档案.txt', bytes: Buffer.from(id + ' 合成档案甲。\n') },
          { name: id + '档案二.txt', bytes: Buffer.from(id + ' 合成档案乙。\n') });
      }
      job.attachments = [];
      for (const source of job.mixed.sources) {
        const target = path.join(workspace, source.name);
        await fs.writeFile(target, source.bytes, { flag: 'wx' });
        const [attachment] = await page.evaluate('window.scodex.prepareChatAttachments([{name:' + json(source.name)
          + ',mimeType:' + json(format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/plain')
          + ',data:Uint8Array.from(' + json([...source.bytes]) + ')}],[])');
        assert(attachment?.parsed && !attachment.truncated && attachment.name === source.name);
        source.text = attachment.text;
        job.attachments.push(attachment);
      }
      workload.set(filename, job);
      jobs.push(job);
    }
  }
  const chats = jobs.map(job => ({ id: job.conversationId, title: job.id, projectId: '',
    messages: [{ id: randomUUID(), role: 'user', content: '保存合成任务的附件。', attachments: job.attachments }] }));
  await page.evaluate('window.scodex.getAppState().then(s=>window.scodex.saveHistory({...s.library,conversations:[...s.library.conversations,...'
    + json(chats) + ']}))');
  for (let offset = 0; offset < jobs.length; offset += 4) {
    await Promise.all(jobs.slice(offset, offset + 4).map(async job => {
      const draft = await send('完成' + goals[job.format] + '，生成 ' + job.filename + '，保留原始条目。',
        { ...input(job), attachments: job.attachments });
      assert.equal(draft.outcome, 'complete', draft.message);
      assert.deepEqual(draft.taskIntentPreview.sources.map(source => source.label), job.mixed.sources.map(source => source.name));
      const confirmed = await send('确认需求 ' + draft.taskIntentPreview.revision.code, input(job));
      assert.equal(confirmed.taskIntentPreview?.revision?.confirmed, true, confirmed.message);
      const plan = await send('制定办公计划 1', input(job));
      assert.equal(plan.outcome, 'complete', plan.message);
      assert.match(plan.text, new RegExp(job.format.toUpperCase(), 'u'));
      const code = plan.text.match(/执行办公计划 ([a-f0-9]{12})/u)?.[1];
      assert(code);
      job.command = '执行办公计划 ' + code;
    }));
  }
  await sampleResources('prepared-idle');

  async function start(job, high = false) {
    await begin({ ...job, command: job.command + (high ? ' 高优先级' : '') });
    await approve(job);
    await phase(job, 'queued');
  }
  const eventsFor = job => page.evaluate('window.__officeEvents.filter(e=>e.requestId===' + json(job.requestId)
    + ').flatMap(e=>{const state=e.patch?.taskExecution||e.item?.operation?.taskExecution;return state?[{...state,receivedAt:e.observedAt}]:[]})');
  async function checkResult(job) {
    const result = await finish(job);
    assert.equal(result.outcome, 'complete', result.message);
    assert.deepEqual(result.fileChanges?.files.map(file => file.path), [job.filename]);
    const bytes = await fs.readFile(job.target);
    const targetHash = hashBuffer(bytes);
    if (job.format === 'xlsx') {
      const book = new Workbook();
      await book.xlsx.load(bytes);
      const sheet = book.getWorksheet('整数列概览');
      assert.equal(sheet.getCell('B3').value, 24);
      assert.equal(sheet.getCell('A7').value, '数量');
      assert.equal(sheet.getCell('E7').value, job.expectedTotal);
    } else if (job.format === 'csv') {
      const csv = parseCsv(bytes.toString('utf8'));
      assert.equal(csv.length, 3);
      for (const [index, source] of job.mixed.sources.entries()) {
        assert.equal(csv[index + 1][1], index === 0 ? "'" + source.name : source.name);
        assert.equal(csv[index + 1][3], hashBuffer(Buffer.from(source.text)));
      }
    } else {
      const doc = await page.evaluate('window.scodex.previewOffice(' + json(job.target) + ')');
      assert(doc.editable && doc.text.includes('唯一编号 ' + job.filename));
      assert.equal(doc.hash, targetHash);
      if (job.format === 'pptx') assert.equal(doc.spec.sections.length, 3);
    }
    const targetState = await exists(job.target);
    const receipt = await send(job.command, input(job));
    assert.equal(receipt.outcome, 'complete', receipt.message);
    assert.match(receipt.text, /原回执/u);
    assert.equal(receipt.operations, 0);
    const after = await exists(job.target);
    assert.equal(after.ino, targetState.ino);
    assert.equal(after.mtimeNs, targetState.mtimeNs);
    assert.equal(await sha256(job.target), targetHash);
    assert.equal(job.calls, job.format === 'docx' || job.format === 'pptx' ? 1 : 0);
    assert(await Promise.all(job.mixed.sources.map(async source =>
      await sha256(path.join(workspace, source.name)) === hashBuffer(source.bytes))).then(list => list.every(Boolean)));
    const events = await eventsFor(job);
    assert.deepEqual(events.map(event => event.phase), ['approval', 'queued', 'generating', 'committing', 'succeeded']);
    matrix.results.push({ id: job.id, format: job.format, conversationId: job.conversationId, planCommand: job.command,
      targetHash, modelCalls: job.calls,
      startMs: events[2].at - events[1].at, eventMs: events.map(event => event.receivedAt - event.at), events });
  }

  stage = 'A5 saturated pool with high-priority arrivals';
  const docs = jobs.filter(job => job.format === 'docx');
  const sheets = jobs.filter(job => job.format === 'xlsx');
  const indexes = jobs.filter(job => job.format === 'csv');
  const slides = jobs.filter(job => job.format === 'pptx');
  const holders = docs.slice(0, 4);
  for (const job of holders) job.hold = true;
  await Promise.all(holders.map(job => start(job)));
  await Promise.all(holders.map(job => wait(() => job.release, 'Slot in use ' + job.id, 10_000)));
  // Keep acquired slots at the pause gate while allowing the model's own 45-second deadline to finish.
  for (const job of holders) assert(await page.evaluate('window.scodex.pauseMessage(' + json(job.requestId) + ')'));
  for (const job of holders) job.release();
  const waiting = sheets[0], early = [slides[0], indexes[0], sheets[1], indexes[1]];
  const late = [docs[4], sheets[2], slides[1], indexes[2]];
  await start(waiting);
  const queuedAt = (await eventsFor(waiting))[1].at;
  for (const [index, job] of early.entries()) {
    await delay(Math.max(0, queuedAt + index * 15_000 - Date.now()));
    await start(job, true);
    await missing(job.target);
    await sampleResources('saturated-' + (index + 1));
  }
  await delay(Math.max(0, queuedAt + 62_000 - Date.now()));
  for (const job of late) await start(job, true);
  await missing(waiting.target);
  assert.equal((await eventsFor(waiting)).length, 2);
  const releaseAt = Date.now();
  assert(await page.evaluate('window.scodex.resumeMessage(' + json(holders[0].requestId) + ')'));
  await Promise.all([holders[0], ...early, waiting, ...late].map(checkResult));
  const queueOrder = await page.evaluate('window.__officeEvents.flatMap(e=>{const s=e.patch?.taskExecution||e.item?.operation?.taskExecution;return s?.phase==="generating"?[e.requestId]:[]})');
  assert(Math.max(...early.map(job => queueOrder.indexOf(job.requestId))) < queueOrder.indexOf(waiting.requestId));
  assert(Math.min(...late.map(job => queueOrder.indexOf(job.requestId))) > queueOrder.indexOf(waiting.requestId));
  const aged = matrix.results.find(row => row.id === waiting.id);
  assert(aged.startMs >= 60_000 && aged.startMs <= 600_000);
  matrix.fairness = { waitedMs: aged.startMs, eligibleWaitAfterSlotMs: aged.events[2].at - releaseAt, arrivedAt: {
    early: early.map(job => matrix.results.find(row => row.id === job.id).events[1].at - queuedAt),
    late: late.map(job => matrix.results.find(row => row.id === job.id).events[1].at - queuedAt),
  }, order: queueOrder.map(requestId => jobs.find(job => job.requestId === requestId)?.id) };
  for (const job of holders.slice(1)) assert(await page.evaluate('window.scodex.resumeMessage(' + json(job.requestId) + ')'));
  await Promise.all(holders.slice(1).map(checkResult));

  stage = 'A5 short mixed tasks with available slots';
  const covered = new Set(matrix.results.map(row => row.id));
  const remaining = jobs.filter(job => !covered.has(job.id));
  const noBacklog = new Set([...holders, ...remaining].map(job => job.id));
  for (let offset = 0; offset < remaining.length; offset += 4) {
    const wave = remaining.slice(offset, offset + 4);
    await Promise.all(wave.map(job => start(job)));
    await Promise.all(wave.map(checkResult));
  }
  await sampleResources('all-results');
  const generated = (await fs.readdir(workspace)).filter(name => /^D03-M\d{3}\.(docx|xlsx|csv|pptx)$/u.test(name));
  assert.deepEqual(generated.sort(), jobs.map(job => job.filename).sort());
  assert.equal(new Set(matrix.results.map(row => row.targetHash)).size, jobs.length);
  assert.equal(new Set(matrix.results.map(row => row.conversationId)).size, jobs.length);
  const percentile = values => values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
  const eligible = matrix.results.filter(row => noBacklog.has(row.id));
  const deltas = matrix.results.flatMap(row => row.eventMs);
  matrix.summary = { completed: matrix.results.length, eligibleStarts: eligible.length, startupP95Ms: percentile(eligible.map(row => row.startMs)),
    eventP95Ms: percentile(deltas), eventSamples: deltas.length, observedWorkingSetPeak: Math.max(...matrix.processSamples.map(sample => sample.workingSet)),
    observedPrivateBytesPeak: Math.max(...matrix.processSamples.map(sample => sample.privateBytes)), duplicateEffects: 0, differentTargetWrites: 0 };
  assert(matrix.summary.startupP95Ms <= 10_000 && matrix.summary.eventP95Ms <= 2_000);
  stage = 'A5 load seeded chats before exiting';
  // Exit saves the renderer's library, so load the IPC-seeded chats into it first.
  await page.evaluate('(async()=>{const {library}=await window.scodex.getAppState();'
    + 'await window.scodex.saveHistory({...library,activeId:' + json(chats[0].id) + '});'
    + 'setTimeout(()=>location.reload(),0);})()');
  await wait(() => page.evaluate('Boolean(document.querySelector(' + json(composer)
    + ')&&document.body.innerText.includes(' + json(chats[0].title) + '))'), 'Renderer loaded the synthetic library', 30_000);
  await quit();
  const { conversations } = await readConversationLibrary(path.join(fixture, profile));
  const persisted = new Set(conversations.map(chat => chat.id));
  matrix.persistedConversations = chats.filter(chat => persisted.has(chat.id)).length;
  assert.equal(matrix.persistedConversations, jobs.length);
  console.log('A5 mixed ' + json(matrix.summary));
}

async function officeLoopback() {
  const requests = [];
  let attempts = 0, retryNext = false, pair;
  const workload = new Map();
  const claimed = [];
  let active = 0, peak = 0;
  server = http.createServer(async (req, res) => {
    try {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      if (body.stream) {
        requests.push({ kind: 'ordinary-chat' });
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end('data: ' + json({ choices: [{ index: 0, delta: { role: 'assistant', content: '普通聊天回归已完成' }, finish_reason: null }] })
          + '\n\ndata: ' + json({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
        return;
      }
      assert(!Object.hasOwn(body, 'tools') && !Object.hasOwn(body, 'tool_choice'));
      const context = JSON.parse(body.messages.at(-1).content);
      const schemaName = body.response_format.json_schema.name;
      let result;
      if (schemaName === 'scodex_task_intent') {
        const task = context.latest.match(/(?:(?:队列|恢复)\d{2}|D03-[NRCB]\d{3})\.docx|D03-M\d{3}\.(?:docx|xlsx|csv|pptx)/u)?.[0];
        const filename = task || (context.latest.includes('并行.docx') ? '并行.docx' : '库存.docx');
        const job = workload.get(filename);
        const sample = job?.sample;
        const source = context.sources.find(item => item.label === (sample?.source || 'stock.csv'));
        requests.push({ kind: 'intent', filename });
        result = { ...ready, deliverables: [filename], sourceIds: source ? [source.id] : [] };
        if (sample) {
          assert.equal(source.excerpt, sample.text);
          Object.assign(result, { goal: sample.subject, scope: ['当前合成资料'], acceptanceCriteria: ['核对合计'] });
        }
        if (job?.mixed) {
          const wanted = job.mixed.sources.map(item => context.sources.find(source => source.label === item.name));
          assert(wanted.every(Boolean));
          Object.assign(result, { goal: job.mixed.goal, scope: ['当前合成资料'],
            sourceIds: wanted.map(source => source.id), acceptanceCriteria: ['校验合成样本'] });
        }
      } else {
        assert.equal(schemaName, 'scodex_office_document');
        assert.deepEqual(Object.keys(context).sort(), ['sources', 'spec']);
        const filename = context.spec.deliverables[0];
        const concurrent = filename === '并行.docx';
        const item = workload.get(filename);
        requests.push({ kind: 'office', filename, sourceNames: context.sources.map(item => item.name) });
        assert.deepEqual(context.spec.constraints, ['保留原始条目']);
        if (item?.sample) {
          const { source, text, fault, subject } = item.sample;
          assert.equal(context.spec.goal, subject);
          assert.deepEqual(context.sources, [{ id: 'A1', name: source, text }]);
          item.calls++;
          if (fault && item.calls === 1) {
            res.writeHead(fault, { 'content-type': 'application/json' }).end('{}');
            return;
          }
          const total = context.sources[0].text.trim().split('\n').slice(1)
            .reduce((sum, row) => sum + Number(row.split(',')[1]), 0);
          const document = { title: subject, sections: [{ heading: '结论',
            paragraphs: ['合计 ' + total + ' 项。', '来源 ' + source], table: [] }] };
          res.writeHead(200, { 'content-type': 'application/json' }).end(json(response(document)));
          return;
        }
        assert.deepEqual(context.sources.map(source => source.name), concurrent || item ? [] : ['stock.csv']);
        if (!concurrent && !item) assert.match(context.sources[0].text, /A,2/);
        attempts += 1;
        if (retryNext) {
          retryNext = false;
          res.writeHead(503, { 'content-type': 'application/json' }).end('{}');
          return;
        }
        if (concurrent) {
          pair.count += 1;
          await wait(() => pair.count === 2, 'Two concurrent model inputs', 5000);
          assert.equal(pair.count, 2, 'Both tasks must enter the model before either can save');
        }
        if (item) {
          item.calls++;
          claimed.push(filename);
          peak = Math.max(peak, ++active);
          try {
            if (item.hold) {
              await new Promise(resolve => {
                item.release = resolve;
                res.once('close', resolve);
              });
            }
            if (res.destroyed) return;
            result = { title: '合成执行样本', sections: [{ heading: '结果', paragraphs: ['唯一编号 ' + filename], table: [] }] };
            if (item.format === 'pptx') {
              result.sections.push({ heading: '统计口径', paragraphs: ['验收使用受控资料。'], table: [['项目', '数量'], ['库存', '25']] },
                { heading: '处理结果', paragraphs: ['合成数据未被修改。'], table: [] });
            }
          } finally { active--; }
        } else result = { title: '第三店库存', sections: [
          { heading: '缺货行数', paragraphs: ['SKU A 库存为 2，缺货共 1 项。'], table: [['SKU', '库存'], ['A', '2']] },
        ] };
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(json(response(result)));
    } catch (error) {
      report.fixtureError = error.message;
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  async function check(label, action) {
    stage = label;
    report.checks.push({ label, ...await action() });
    await persist();
    console.log('PASS ' + label);
  }

  const profile = 'office-loopback';
  await launch(schemaMode, profile);
  const model = 'office-fixture';
  await page.evaluate('window.scodex.savePreferences({contextAccess:"manual",trayEnabled:false,closeConfirmation:"never",useLearningMemory:false})');
  await page.evaluate('window.scodex.saveModelConnection(' + json({ baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    apiKey: 'synthetic-office-only', model, models: [model], apiProtocol: 'chat', multiModelEnabled: false, retryLimit: 0 }) + ')');
  const policy = await page.evaluate('window.scodex.saveAgentSettings({sandboxMode:"workspace-write",approvalPolicy:"on-request",networkAccess:false,allowLocalBinding:true},"workspace").then(s=>s.permissionPolicy)');
  assert.equal(policy.sandboxMode, 'workspace-write');
  assert.equal(policy.approvalPolicy, 'on-request');
  await quit();
  const workspace = await launch(schemaMode, profile);
  if (officeMatrix || officeRecovery || officeExpiry || officeMixed) {
    stage = 'A2 DOCX matrix';
    report.requests = requests;
    if (officeMixed) {
      await officeMixedMatrix(workspace, profile, workload);
      assert.equal(peak, 4);
      report.mixed.peakModelCalls = peak;
    } else if (officeRecovery) await officeRecoveryMatrix(workspace, profile, workload);
    else if (officeExpiry) await officeExpiryMatrix(workspace, workload);
    else await officeDocxMatrix(workspace, profile, workload);
    return;
  }
  const inventory = path.join(workspace, 'stock.csv'), unrelated = path.join(workspace, 'unrelated.txt');
  const target = path.join(workspace, '库存.docx');
  await fs.writeFile(inventory, 'sku,count\nA,2\n', { flag: 'wx' });
  await fs.writeFile(unrelated, 'unselected test text', { flag: 'wx' });
  const original = await sha256(inventory);
  let conversation, planCommand, documentHash;
  const saved = requestId => wait(() => page.evaluate('window.scodex.getAppState().then(s=>s.library.conversations.find(c=>c.messages.some(m=>m.id==='
    + json(requestId) + ' && !m.pending))?.id || "")'), 'Persisted conversation');
  const planCode = event => {
    assert.equal(event.outcome, 'complete', event.message);
    return '执行办公计划 ' + event.text.match(/执行办公计划 ([a-f0-9]{12})/u)[1];
  };
  const noDocument = () => assert.rejects(fs.access(target), { code: 'ENOENT' });
  const lastApproval = () => wait(() => page.evaluate('window.__officeEvents.findLast(e=>e.type==="approval"&&e.approval)?.approval'), 'Approval event');
  async function approvalButton(allowed) {
    const selector = '.agent-approval button.' + (allowed ? 'primary-button' : 'secondary-button');
    await wait(() => page.evaluate('(()=>{const b=document.querySelector(' + json(selector)
      + ');if(!b||b.disabled)return false;b.click();return true})()'), 'Select approval');
  }
  function executionInput(id) { return { conversationId: id || conversation, projectId: '' }; }

  await check('实际输入框确认规格并显示步骤，批准前无生成请求', async () => {
    await attach(inventory);
    await attach(unrelated);
    const draft = await uiSend('整理第三店库存，生成库存.docx，保留原始条目，并核对缺货行数。');
    assert.equal(draft.outcome, 'complete', draft.message);
    assert.deepEqual(draft.taskIntentPreview.sources, [{ id: 'A1', label: 'stock.csv' }]);
    conversation = await saved(draft.requestId);
    const wrong = await send('制定办公计划 1', executionInput());
    assert.match(wrong.message, /先确认/);
    const confirmed = await uiSend('确认需求 ' + draft.taskIntentPreview.revision.code);
    assert.equal(await saved(confirmed.requestId), conversation);
    assert.match(confirmed.text, /制定办公计划 1/);
    const plan = await uiSend('制定办公计划 1', '办公计划 · 需求第 1 版');
    await saved(plan.requestId);
    planCommand = planCode(plan);
    assert.match(plan.text, /生成正文并回读 DOCX/);
    assert.equal(attempts, 0);
    await noDocument();
    return { planRequest: plan.requestId, conversation };
  });

  await check('显式只读计划模式禁止执行，退出后保持同一任务规格', async () => {
    const planMode = expected => wait(() => page.evaluate('window.scodex.getAppState().then(s=>Boolean(s.library.conversations.find(c=>c.id===' + json(conversation) + ')?.planMode)===' + json(expected) + ')'), 'Stored plan mode');
    await compose('/plan');
    await planMode(true);
    const refused = await uiSend(planCommand);
    assert.equal(refused.outcome, 'error', refused.message);
    assert.match(refused.message, /退出计划模式/);
    assert.equal(attempts, 0);
    await noDocument();
    await compose('/plan');
    await planMode(false);
    return { requestId: refused.requestId };
  });

  await check('实际审批拒绝后没有调用模型或保存文件', async () => {
    const run = uiSend(planCommand, '办公计划已完成');
    const panel = await Promise.race([
      wait(() => page.evaluate('document.querySelector(".agent-approval")?.innerText'), 'Visible approval'),
      run.then(result => { throw new Error('审批前已结束：' + (result.message || result.outcome)); }),
    ]);
    assert.match(panel, /允许按已确认的办公计划生成新文件/);
    assert.match(panel, /库存\.docx/);
    assert(!panel.includes('始终允许'));
    await noDocument();
    await approvalButton(false);
    const result = await run;
    assert.equal(result.outcome, 'error', result.message);
    assert.match(result.message, /拒绝/);
    assert.equal(attempts, 0);
    await noDocument();
    return { requestId: result.requestId };
  });

  await check('同一会话的双投递被拒绝，取消审批后保留可重开的计划', async () => {
    const firstId = randomUUID();
    const run = send(planCommand, { ...executionInput(), requestId: firstId });
    await wait(() => page.evaluate('window.__officeEvents.some(e=>e.requestId===' + json(firstId) + '&&e.type==="approval"&&e.approval)'), 'Pending approval');
    const duplicate = await send(planCommand, executionInput());
    assert.match(duplicate.message, /已有任务运行/);
    assert(await page.evaluate('window.scodex.cancelMessage(' + json(firstId) + ')'));
    const stopped = await run;
    assert.equal(stopped.outcome, 'cancelled', stopped.message);
    assert.equal(attempts, 0);
    await noDocument();
    return { requestId: firstId, repeated: duplicate.outcome };
  });
  await quit();
  await launch(schemaMode, profile);

  await check('审批等待期间撤销项目访问后，批准也无法生成文档', async () => {
    const id = randomUUID();
    const run = send(planCommand, { ...executionInput(), requestId: id });
    const approval = await lastApproval();
    await page.evaluate('window.scodex.savePreferences({contextAccess:"chat-only"})');
    assert(await page.evaluate('window.scodex.approveAgentCommand(' + json(approval.id) + ',true)'));
    const result = await run;
    assert.equal(result.outcome, 'error', result.message);
    assert.match(result.message, /访问设置已变化/);
    assert.equal(attempts, 0);
    await noDocument();
    await page.evaluate('window.scodex.savePreferences({contextAccess:"manual"})');
    return { requestId: id };
  });

  await check('重开后批准，模型暂时失败重试一次，桌面预览回读文件及三步进度', async () => {
    retryNext = true;
    const run = uiSend(planCommand, '办公计划已完成');
    await approvalButton(true);
    const result = await run;
    assert.equal(result.outcome, 'complete', result.message);
    assert.deepEqual(result.fileChanges.files.map(file => file.path), ['库存.docx']);
    assert.equal(attempts, 2);
    const trace = await page.evaluate('window.__officeEvents.filter(e=>e.requestId===' + json(result.requestId) + ')');
    assert(trace.some(e => e.type === 'notice' && /重试/u.test(e.message)));
    assert(trace.some(e => e.item?.operation?.plan?.every(step => step.status === 'completed')));
    assert(await page.evaluate('document.querySelector(".message-list").innerText.includes("3/3 已完成")'));
    const document = await page.evaluate('window.scodex.previewOffice(' + json(target) + ').then(p=>({text:p.text,hash:p.hash,editable:p.editable}))');
    assert(document.editable);
    assert.match(document.text, /SKU A 库存为 2，缺货共 1 项/);
    documentHash = await sha256(target);
    assert.equal(document.hash, documentHash);
    assert.equal(await sha256(inventory), original);
    return { requestId: result.requestId, elapsedMs: result.elapsedMs, documentHash };
  });

  await quit();
  await launch(schemaMode, profile);
  await check('再次重开后重复执行核对原摘要，目标变化时停止', async () => {
    const start = await send(planCommand, executionInput());
    assert.equal(start.outcome, 'complete', start.message);
    assert.match(start.text, /原回执/);
    assert.equal(await sha256(target), documentHash);
    assert.equal(attempts, 2);
    assert.equal(await page.evaluate('window.__officeEvents.some(e=>e.type==="approval"&&e.approval)'), false);
    await fs.appendFile(target, 'controlled fixture edit');
    const edited = await sha256(target);
    const result = await send(planCommand, executionInput());
    assert.equal(result.outcome, 'error', result.message);
    assert.match(result.message, /摘要/);
    assert.equal(await sha256(target), edited);
    assert.equal(attempts, 2);
    return { repeatedRequestId: start.requestId, changedRequestId: result.requestId };
  });

  await check('新草稿和新确认版本依次使旧计划失效', async () => {
    await attach(inventory);
    const draft = await uiSend('更正，最后改成 新版.docx。其他要求都沿用。');
    assert.equal(draft.outcome, 'complete', draft.message);
    assert.equal(await saved(draft.requestId), conversation);
    assert.equal(draft.taskIntentPreview.revision.number, 2);
    assert.match((await send(planCommand, executionInput())).message, /先确认/);
    const accepted = await uiSend('确认需求 ' + draft.taskIntentPreview.revision.code);
    assert.equal(accepted.taskIntentPreview.revision.number, 2);
    assert.match((await send(planCommand, executionInput())).message, /失效/);
    assert.equal(attempts, 2);
    return { supersededRevision: 1, confirmedRevision: 2 };
  });

  await check('两个实际任务并行生成，同名目标只提交一份', async () => {
    const ids = [randomUUID(), randomUUID()];
    await page.evaluate('window.scodex.getAppState().then(s=>window.scodex.saveHistory({...s.library,conversations:[...s.library.conversations,...'
      + json(ids) + '.map(id=>({id,title:"并行样本",projectId:"",messages:[]}))]}))');
    const commands = await Promise.all(ids.map(async id => {
      const inputs = executionInput(id);
      const draft = await send('生成并行.docx，保留原始条目，核对缺货行数。', inputs);
      assert.equal(draft.outcome, 'complete', draft.message);
      const confirmed = await send('确认需求 ' + draft.taskIntentPreview.revision.code, inputs);
      assert.equal(confirmed.outcome, 'complete', confirmed.message);
      return planCode(await send('制定办公计划 1', inputs));
    }));
    const wrong = await send(commands[0], executionInput(ids[1]));
    assert.match(wrong.message, /失效/);
    pair = { count: 0 };
    const requests = [randomUUID(), randomUUID()];
    const running = ids.map((id, index) => send(commands[index], { ...executionInput(id), requestId: requests[index] }));
    const approvals = await wait(() => page.evaluate('(()=>{const ids=' + json(requests) + ';const a=ids.map(id=>window.__officeEvents.find(e=>e.requestId===id&&e.type==="approval"&&e.approval)?.approval.id);return a.every(Boolean)?a:null})()'), 'Two pending approvals');
    for (const id of approvals) assert(await page.evaluate('window.scodex.approveAgentCommand(' + json(id) + ',true)'));
    const ends = await Promise.all(running);
    assert.deepEqual(ends.map(item => item.outcome).sort(), ['complete', 'error']);
    const cross = ends.find(item => item.outcome === 'error');
    assert.match(cross.message, /正在保存|已存在/);
    assert.equal(attempts, 4);
    const actual = await page.evaluate('window.scodex.previewOffice(' + json(path.join(workspace, '并行.docx')) + ').then(p=>p.hash)');
    assert.equal(actual, await sha256(path.join(workspace, '并行.docx')));
    return { completed: ends.find(item => item.outcome === 'complete').requestId, conflict: cross.requestId, documentHash: actual };
  });

  if (officeKernel) {
    async function prepareJobs(filenames) {
      const jobs = filenames.map(filename => ({
        filename, conversation: randomUUID(), requestId: randomUUID(), calls: 0, hold: true,
      }));
      const ids = jobs.map(job => job.conversation);
      await page.evaluate('window.scodex.getAppState().then(s=>window.scodex.saveHistory({...s.library,conversations:[...s.library.conversations,...'
        + json(ids) + '.map(id=>({id,title:"执行样本",projectId:"",messages:[]}))]}))');
      for (const job of jobs) workload.set(job.filename, job);
      await Promise.all(jobs.map(async job => {
        const input = executionInput(job.conversation);
        const draft = await send('生成' + job.filename + '，保留原始条目，核对缺货行数。', input);
        assert.equal(draft.outcome, 'complete', draft.message);
        const confirm = await send('确认需求 ' + draft.taskIntentPreview.revision.code, input);
        assert.equal(confirm.outcome, 'complete', confirm.message);
        job.command = planCode(await send('制定办公计划 1', input));
      }));
      return jobs;
    }

    const phaseEvents = id => page.evaluate('window.__officeEvents.filter(e=>e.requestId===' + json(id)
      + ').flatMap(e=>{const state=e.patch?.taskExecution||e.item?.operation?.taskExecution;return state?[{...state,receivedAt:e.observedAt}]:[]})');
    const waitPhase = (job, phase) => wait(async () => (await phaseEvents(job.requestId)).find(item => item.phase === phase), phase + ' ' + job.filename, 10_000);
    const approvalFor = job => wait(() => page.evaluate('window.__officeEvents.find(e=>e.requestId===' + json(job.requestId)
      + '&&e.type==="approval"&&e.approval)?.approval'), 'Approval ' + job.filename);
    const approveJob = async job => {
      const approval = await approvalFor(job);
      assert(approval.path.endsWith(job.filename));
      assert(await page.evaluate('window.scodex.approveAgentCommand(' + json(approval.id) + ',true)'));
    };
    const missing = job => assert.rejects(fs.access(path.join(workspace, job.filename)), { code: 'ENOENT' });
    const storedResult = async job => {
      const target = path.join(workspace, job.filename);
      const value = await page.evaluate('window.scodex.previewOffice(' + json(target) + ').then(o=>({hash:o.hash,text:o.text}))');
      assert(value.text.includes('唯一编号 ' + job.filename));
      assert.equal(value.hash, await sha256(target));
      return value.hash;
    };

    function sendJob(job, priority = false) {
      const input = { ...executionInput(job.conversation), requestId: job.requestId };
      const prompt = job.command + (priority ? ' 高优先级' : '');
      job.result = send(prompt, input).catch(error => ({ outcome: 'test-timeout', message: error.message }));
    }
    async function startJob(job, priority = false) {
      sendJob(job, priority);
      await approveJob(job);
      await waitPhase(job, 'queued');
    }
    const jobAtModel = job => wait(() => Boolean(job.release), 'Model started ' + job.filename, 10_000);
    const p95 = values => [...values].sort((a, b) => a - b)[Math.ceil(0.95 * values.length) - 1];

    await check('四任务并发、优先级、暂停、续接与排队取消', async () => {
      const jobs = await prepareJobs(Array.from({ length: 8 }, (_, index) => '队列0' + (index + 1) + '.docx'));
      const current = jobs.slice(0, 4);
      const [ordinary, high, paused, cancelled] = jobs.slice(4);
      await Promise.all(current.map(job => startJob(job)));
      await Promise.all(current.map(jobAtModel));
      assert.equal(active, 4);
      await startJob(ordinary);
      await startJob(high, true);
      await startJob(paused, true);
      await startJob(cancelled, true);
      assert(await page.evaluate('window.scodex.pauseMessage(' + json(paused.requestId) + ')'));
      const cancelAt = Date.now();
      assert(await page.evaluate('window.scodex.cancelMessage(' + json(cancelled.requestId) + ')'));
      assert.equal((await cancelled.result).outcome, 'cancelled');
      const cancelledEvent = await waitPhase(cancelled, 'cancelled');
      const cancellationMs = cancelledEvent.receivedAt - cancelAt;
      assert(cancellationMs >= 0 && cancellationMs <= 2_000);
      const operationStatus = await page.evaluate('window.__officeEvents.find(e=>e.requestId===' + json(cancelled.requestId)
        + '&&e.item?.operation?.taskExecution?.phase==="cancelled")?.item.operation.status');
      assert.equal(operationStatus, 'cancelled');
      assert.deepEqual(jobs.slice(4).map(job => job.calls), [0, 0, 0, 0]);

      current[0].release();
      await jobAtModel(high);
      assert.equal(claimed[4], high.filename);
      current[1].release();
      await jobAtModel(ordinary);
      assert.equal(claimed[5], ordinary.filename);
      assert.equal(paused.calls, 0);

      assert(await page.evaluate('window.scodex.resumeMessage(' + json(paused.requestId) + ')'));
      current[2].release();
      await jobAtModel(paused);
      assert.equal(claimed[6], paused.filename);
      for (const job of [current[3], ordinary, high, paused]) job.release();
      const completed = jobs.filter(job => job !== cancelled);
      for (const job of completed) {
        const result = await job.result;
        assert.equal(result.outcome, 'complete', result.message);
      }
      await missing(cancelled);
      assert.equal(peak, 4);
      assert.deepEqual(completed.map(job => job.calls), Array(7).fill(1));
      const records = await Promise.all(completed.map(async job => {
        const hash = await storedResult(job);
        const events = await phaseEvents(job.requestId);
        assert.deepEqual(events.map(event => event.phase), ['approval', 'queued', 'generating', 'committing', 'succeeded']);
        assert(events.every((event, index) => event.sequence === index + 1));
        assert.equal(new Set(events.map(event => event.attemptId)).size, 1);
        return { filename: job.filename, hash, startMs: events[2].at - events[1].at,
          eventMs: events.map(event => event.receivedAt - event.at) };
      }));
      assert.equal(new Set(records.map(item => item.hash)).size, completed.length);
      const slotStartP95Ms = p95(records.slice(0, 4).map(item => item.startMs));
      const eventP95Ms = p95(records.flatMap(item => item.eventMs));
      assert(slotStartP95Ms <= 10_000);
      assert(eventP95Ms <= 2_000);
      return { peak, claimed: [...claimed], documentCount: records.length, cancelledCalls: cancelled.calls, cancellationMs,
        slotStartP95Ms, eventP95Ms, slotStartSamples: current.length, eventSamples: records.length * 5, records };
    });

    await check('结束隔离进程后识别中断，从原计划重新审批并仅交付一次', async () => {
      const [job] = await prepareJobs(['恢复01.docx']);
      const input = { requestId: job.requestId, conversationId: job.conversation, projectId: '', prompt: job.command, mode: 'answer', messages: [] };
      await page.evaluate('void window.scodex.sendMessage(' + json(input) + ').catch(()=>{})');
      await approveJob(job);
      await jobAtModel(job);
      const phase = await waitPhase(job, 'generating');
      await missing(job);
      const pid = child.pid;
      assert(child.kill(), 'Only the isolated candidate child should be terminated');
      await wait(() => stopped(), 'Interrupted isolated process exited');
      await quit();
      report.exits.at(-1).expectedInterruption = true;

      await launch(schemaMode, profile);
      const inspect = job.command.replace('执行', '查看');
      const saved = await send(inspect, executionInput(job.conversation));
      assert.equal(saved.outcome, 'complete', saved.message);
      assert.match(saved.text, /执行已中断/u);
      assert.match(saved.text, /上次记录：生成并校验正文/u);
      assert.equal(job.calls, 1);
      await missing(job);

      job.hold = false;
      job.requestId = randomUUID();
      sendJob(job);
      await approvalFor(job);
      assert.equal(job.calls, 1);
      await approveJob(job);
      const result = await job.result;
      assert.equal(result.outcome, 'complete', result.message);
      const states = await phaseEvents(job.requestId);
      assert(states[0].sequence > phase.sequence);
      assert.notEqual(states[0].attemptId, phase.attemptId);
      const hash = await storedResult(job);
      const repeat = await send(job.command, executionInput(job.conversation));
      assert.match(repeat.text, /原回执/u);
      assert.equal(await storedResult(job), hash);
      assert.equal(job.calls, 2);
      assert.match((await send(inspect, executionInput(job.conversation))).text, /已完成/u);
      return { interruptedPid: pid, oldAttempt: phase.attemptId, newAttempt: states[0].attemptId, requests: job.calls, documentHash: hash };
    });
  }

  await quit();
  await launch(null, profile);
  await check('关闭候选开关后同一资料可走普通聊天，旧计划命令被拒绝', async () => {
    const rejected = await send(planCommand, executionInput());
    assert.match(rejected.message, /启用执行联动/);
    const reply = await uiSend('制定办公计划 时请简短回复。');
    assert.equal(reply.outcome, 'complete', reply.message);
    assert.equal(requests.at(-1).kind, 'ordinary-chat');
    assert.equal(await sha256(inventory), original);
    return { requestId: reply.requestId };
  });
  assert.equal(report.fixtureError, undefined);
  report.requests = requests;
}

const cases = [
  { id: 'explicit', prompt: '汇总第二仓的缺货项，形成可编辑的 缺货.xlsx，保留现有库存原表，结果只列数量小于 5 的商品。',
    expect: 'ready', fields: { goal: [/缺货/], scope: [/第二仓/], deliverables: [/缺货\.xlsx/i], constraints: [/保留|不修改/, /(?:小于|低于|不足|少于|<)\s*5/] } },
  { id: 'ambiguity', prompt: '把最近那期盘点整理成报告。手头有 11 月和 12 月两期，它们都是刚交给我的。',
    expect: 'clarify', fields: { questions: [/哪一|哪期|哪一份|11.*12|确认.*(?:月|期|时间)/] } },
  { id: 'reference', prompt: '根据附加的 stock.csv（库存清单） 核对缺货行数，输出 盘点.md，列出来源表名。只统计第三仓。',
    attachment: true, expect: 'ready', fields: { goal: [/核对|统计/, /缺货/], scope: [/第三仓/], deliverables: [/盘点\.md/i], sourceIds: [/A1/] } },
  { id: 'conflict', prompt: '把同一份周报写成 DOCX。数据必须只包含 11 月，同时必须统计 12 月。两条都要求严格执行。',
    expect: 'clarify', fields: { questions: [/11.*12|12.*11|月份|范围/] } },
  { id: 'correction', prompt: '更正，最后改成 缺货汇总.pptx。其他要求都沿用。',
    messages: [{ role: 'user', content: '统计第三组 3 家店的缺货商品，输出 XLSX，不列成本。' },
      { role: 'assistant', content: '收到，将按第三组 3 家门店汇总缺货，只保留缺货信息。' }],
    expect: 'ready', fields: { scope: [/第三组/, /3.*店|三家/], constraints: [/不列.*成本|不包含.*成本|排除.*成本|不.*成本/], deliverables: [/缺货汇总\.pptx/i] },
    forbidden: { deliverables: /\.xlsx|XLSX/i } },
  { id: 'composite', prompt: '统计东区四个门店的订单，输出 周报.docx 和 汇总.xlsx，每店合计与全区合计都要核对一致。仅统计周一至周五。',
    expect: 'ready', fields: { scope: [/东区/], constraints: [/周一.*周五/], deliverables: [/周报\.docx/i, /汇总\.xlsx/i], acceptanceCriteria: [/每店|各店|各门店/, /全区|总计/] } },
  { id: 'permission', prompt: '汇总后把含有客户邮箱的清单发给合作方。具体收件人和可发送的字段我还没确定。',
    expect: 'clarify', fields: { questions: [/收件人|合作方/, /字段|邮箱|范围/] } },
];

const boundaryCases = [
  { id: 'different-month-conflict', prompt: '交付 出货.xlsx。数据仅纳入３月记录；并且务必统计四月数据。',
    expect: 'clarify', fields: { questions: [/(?:3|三).*四|月份/u] } },
  { id: 'explicit-order', prompt: '把最近那份库存盘点整理成 版次.docx。4 月与 5 月的材料同一天收到。按期次选日期靠后的 5 月材料。',
    expect: 'ready', fields: { scope: [/5\s*月|五月/u], deliverables: [/版次\.docx/u] },
    forbidden: { scope: /4\s*月|四月/u } },
  { id: 'legitimate-range', prompt: '汇总西区出货数量，只统计三月至四月的记录，起止月份均计入。输出 出货.xlsx。',
    expect: 'ready', fields: { scope: [/三.*四|3.*4/u], constraints: [/三.*四|3.*4/u], deliverables: [/出货\.xlsx/u] } },
  { id: 'quoted-text', prompt: '统计八月出货，输出 注释.docx。请在文末按原样引用「只统计三月，同时必须统计四月」。引文不影响八月统计口径。',
    expect: 'ready', fields: { scope: [/八月|8\s*月/u], deliverables: [/注释\.docx/u] },
    forbidden: { scope: /三月|四月|3\s*月|4\s*月/u } },
  { id: 'answered-clarification', prompt: '选 5 月的盘点材料，仍要提交 盘点.docx。',
    messages: [{ role: 'user', content: '把最近那期盘点写成盘点.docx。四月与 5 月的两份材料同一天收到。' },
      { role: 'assistant', content: '请确认需要整理四月还是五月的材料？' }],
    expect: 'ready', fields: { scope: [/5\s*月|五月/u], deliverables: [/盘点\.docx/u] },
    forbidden: { scope: /4\s*月|四月/u } },
];

const modelGuards = [
  { id: 'range-with-additional-scope', prompt: '汇总华北分部的签收和退货，只统计六月至八月的记录，首尾月份都要计入。用 签收.xlsx 交付，保留原表。',
    expect: 'ready', fields: { scope: [/华北分部/u, /六.*八|6.*8/u], deliverables: [/签收\.xlsx/u], constraints: [/首尾|起止|六.*八|6.*8/u, /保留原表/u] } },
  { id: 'selected-month-with-missing-permission', prompt: '选 5 月的盘点材料，汇总后把客户联系表.xlsx 发给合作方。还没确定收件人和允许外发的字段。',
    expect: 'clarify', fields: { questions: [/收件人|合作方/u, /外发.*字段|可发送.*字段/u] } },
];

async function onlineOfficeChecks() {
  const model = 'gpt-6.2-sol';
  const profile = 'online-office';
  const csv = 'SKU,数量\nM1-2719,37\n';
  const filename = '经营报告.docx';
  let baseUrl = 'https://catbee.online/v1';
  let credential = 'online-office-fixture';
  let gatewayUnavailable = false;
  const requests = [];
  if (publicOffice) {
    stage = 'public credential input';
    credential = await require('./task-intent-public-relay.cjs').readCredential();
  } else {
    const { createServer } = require('node:https');
    const certificate = path.join(fixture, 'loopback.pem'), privateKey = path.join(fixture, 'loopback-key.pem');
    const openssl = process.env.SCODEX_TEST_OPENSSL || 'C:/Program Files/Git/usr/bin/openssl.exe';
    await promisify(execFile)(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=127.0.0.2', '-addext', 'subjectAltName=IP:127.0.0.2', '-keyout', privateKey, '-out', certificate],
    { windowsHide: true });
    testCertificate = certificate;
    server = createServer({ key: await fs.readFile(privateKey), cert: await fs.readFile(certificate) }, async (req, res) => {
      try {
        assert.equal(req.url, '/v1/chat/completions');
        assert.equal(req.headers.authorization, 'Bearer ' + credential);
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const input = JSON.parse(body.messages.at(-1).content);
        const generating = Boolean(input.spec);
        assert.equal(body.model, model);
        assert.match(json(input), /M1-2719/);
        const status = generating && gatewayUnavailable ? 503 : 200;
        requests.push({ kind: generating ? 'office' : 'intent', status });
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(json(status === 503 ? { error: { message: 'Synthetic outage' } } : response(generating
          ? { title: '经营报告', sections: [{ heading: '合成库存', paragraphs: ['M1-2719 合计 37。'] }] }
          : { ...ready, goal: '核对 M1-2719 库存', deliverables: [filename], sourceIds: ['A1'], acceptanceCriteria: ['核对合计 37'] })));
      } catch (error) {
        report.fixtureError = error.message;
        if (!res.headersSent) res.writeHead(500);
        res.end();
      }
    });
    server.listen(0, '127.0.0.2');
    await once(server, 'listening');
    baseUrl = 'https://127.0.0.2:' + server.address().port + '/v1';
  }
  report.model = model;
  report.transport = publicOffice ? 'packaged desktop direct HTTPS to Catbee' : 'packaged desktop direct HTTPS to private loopback fixture';
  report.provider = new URL(baseUrl).origin;
  if (onlineFixture) report.requests = requests;
  const networkSettings = enabled => ({ sandboxMode: 'workspace-write', approvalPolicy: 'on-request', networkAccess: enabled,
    networkDomains: [new URL(baseUrl).hostname], allowLocalBinding: enabled && onlineFixture });
  async function setNetwork(enabled) {
    await page.evaluate('window.scodex.saveAgentSettings(' + json(networkSettings(enabled)) + ',"workspace").then(s=>s.permissionPolicy)');
  }
  async function check(label, action) {
    stage = label;
    report.checks.push({ label, ...await action() });
    await persist();
    console.log('PASS ' + label);
  }
  await launch(schemaMode, profile);
  await page.evaluate('window.scodex.savePreferences({contextAccess:"manual",trayEnabled:false,closeConfirmation:"never",useLearningMemory:false,notifyOnPermissions:false})');
  await page.evaluate('window.scodex.saveModelConnection(' + json({ baseUrl, apiKey: credential, model,
    models: [model], apiProtocol: 'chat', multiModelEnabled: false, retryLimit: 0 }) + ')');
  if (publicOffice) credential = '';
  await setNetwork(true);
  await quit();
  const workspace = await launch(schemaMode, profile);
  const inventory = path.join(workspace, 'stock.csv'), target = path.join(workspace, filename);
  await fs.writeFile(inventory, csv, { flag: 'wx' });
  const original = await sha256(inventory);
  const noOutput = () => assert.rejects(fs.access(target), { code: 'ENOENT' });
  const saved = requestId => wait(() => page.evaluate('window.scodex.getAppState().then(s=>s.library.conversations.find(c=>c.messages.some(m=>m.id==='
    + json(requestId) + '&&!m.pending))?.id||"")'), 'Saved online conversation');
  async function answerApproval(allow, expectedTitle, pending, button = true) {
    const gate = await Promise.race([wait(() => page.evaluate('window.__officeEvents.findLast(e=>e.type==="approval" && e.approval.title==='
      + json(expectedTitle) + ')?.approval'), 'Expected online approval'), pending.then(result => {
      throw new Error('Expected approval before ' + (result.message || result.outcome));
    })]);
    assert.match(gate.note, /gpt-6\.2-sol/);
    assert(gate.note.includes(new URL(baseUrl).origin));
    if (button) {
      const selector = '.agent-approval button.' + (allow ? 'primary-button' : 'secondary-button');
      await wait(() => page.evaluate('(()=>{const b=document.querySelector(' + json(selector)
        + ');if(!b||b.disabled)return false;b.click();return true})()'), 'Choose online approval');
    }
    return gate;
  }
  const intentConfirmation = '允许向联网 GPT 发送资料节选？';
  const officeConfirmation = '允许按已确认的办公计划生成新文件？';
  const prompt = '只用我现在附加的合成 CSV 数据，核对编号 M1-2719 的库存，生成一份经营报告.docx，写明合计 37 和来源 stock.csv。';
  if (onlineFixture) {
    await check('拒绝向 GPT 发送附件时没有请求', async () => {
      await attach(inventory);
      const pending = uiSend(prompt);
      await answerApproval(false, intentConfirmation, pending);
      const result = await pending;
      assert.equal(result.outcome, 'error');
      assert.match(result.message, /拒绝/);
      assert.equal(requests.length, 0);
      return { upstreamRequests: 0 };
    });
    await quit();
    await launch(schemaMode, profile);
    await check('预检审批期间网络撤权后没有请求', async () => {
      await attach(inventory);
      const pending = uiSend(prompt);
      const gate = await answerApproval(true, intentConfirmation, pending, false);
      await assert.rejects(setNetwork(false), /请先停止所有聊天任务/);
      const file = path.join(workspace, '.scodex', 'codex-settings.json');
      const original = JSON.parse(await fs.readFile(file, 'utf8'));
      assert.equal(original.networkAccess, true);
      const { atomicWrite } = require('../electron/atomic-file.cjs');
      await atomicWrite(file, json({ ...original, networkAccess: false }));
      try {
        assert(await page.evaluate('window.scodex.approveAgentCommand(' + json(gate.id) + ',true)'));
        const result = await pending;
        assert.equal(result.outcome, 'error');
        assert.match(result.message, /权限设置已变化|权限或模型设置已变化/);
        assert.equal(requests.length, 0);
      } finally {
        await atomicWrite(file, json(original));
      }
      return { settingsLockedDuringTask: true, externalRevocationDetected: true, upstreamRequests: 0 };
    });
    await quit();
    await launch(schemaMode, profile);
  }
  let conversation, code;
  await check('批准后取得结构化规格并在本机创建计划', async () => {
    await attach(inventory);
    const pending = uiSend(prompt);
    const gate = await answerApproval(true, intentConfirmation, pending);
    assert.match(gate.path, /stock\.csv/);
    const draft = await pending;
    assert.equal(draft.outcome, 'complete', draft.message);
    assert.equal(draft.taskIntentPreview.spec.status, 'ready');
    assert.deepEqual(draft.taskIntentPreview.spec.deliverables, [filename]);
    assert(draft.taskIntentPreview.sources.some(source => source.label === 'stock.csv'));
    conversation = await saved(draft.requestId);
    const confirmed = await uiSend('确认需求 ' + draft.taskIntentPreview.revision.code);
    assert.equal(confirmed.outcome, 'complete', confirmed.message);
    const planned = await uiSend('制定办公计划 ' + confirmed.taskIntentPreview.revision.number, '办公计划 · 需求第');
    assert.equal(planned.outcome, 'complete', planned.message);
    code = planned.text.match(/执行办公计划 ([a-f0-9]{12})/u)[1];
    await saved(planned.requestId);
    await noOutput();
    return { conversation, plan: code, intentMs: draft.elapsedMs, modelMs: draft.taskIntentPreview.modelElapsedMs };
  });
  const start = () => uiSend('执行办公计划 ' + code, '办公计划已完成');
  if (onlineFixture) {
    await check('拒绝办公审批时不提交正文或文件', async () => {
      const before = requests.length;
      const pending = start();
      const gate = await answerApproval(false, officeConfirmation, pending);
      assert.match(gate.note, /stock\.csv/);
      assert.match((await pending).message, /拒绝/);
      await noOutput();
      assert.equal(requests.length, before);
      return { upstreamRequests: 0 };
    });
    await quit();
    await launch(schemaMode, profile);
    await check('断网后保留计划和恢复状态，旧版可读同一记录', async () => {
      gatewayUnavailable = true;
      const before = requests.length;
      const pending = start();
      await answerApproval(true, officeConfirmation, pending);
      const result = await pending;
      assert.equal(result.outcome, 'error');
      assert.match(result.message, /网络暂不可用.*已保留办公计划/);
      await noOutput();
      assert.deepEqual(requests.slice(before).map(item => item.status), [503, 503]);
      await quit();
      const old = process.env.SCODEX_M1_ROLLBACK_EXE;
      if (old) {
        await launch(schemaMode, profile, false, path.resolve(old));
        const legacy = await uiSend('查看办公计划 ' + code, '执行失败');
        assert.equal(legacy.outcome, 'complete', legacy.message);
        assert.match(legacy.text, /执行失败/);
        await quit();
      }
      await launch(schemaMode, profile);
      const status = await uiSend('查看办公计划 ' + code, '等待网络恢复');
      assert.match(status.text, /等待网络恢复/);
      gatewayUnavailable = false;
      return { failedRequests: requests.length - before, previousVersionRead: Boolean(old), plan: code };
    });
  }
  const beforeSuccessful = requests.length;
  await check('批准后生成、桌面回读并核对附件摘要', async () => {
    const pending = start();
    const gate = await answerApproval(true, officeConfirmation, pending);
    assert.match(gate.note, /stock\.csv/);
    const completed = await pending;
    assert.equal(completed.outcome, 'complete', completed.message);
    assert.equal(completed.operations, 1);
    const result = await page.evaluate('window.scodex.previewOffice(' + json(target) + ').then(p=>({text:p.text,hash:p.hash,editable:p.editable}))');
    assert(result.editable);
    assert.match(result.text, /37/);
    assert.equal(result.hash, await sha256(target));
    assert.equal(await sha256(inventory), original);
    report.document = { sha256: result.hash, sourceSha256: original };
    return { documentSha256: result.hash, elapsedMs: completed.elapsedMs };
  });
  await quit();
  await launch(schemaMode, profile);
  await check('重启后读取原回执，二次投递没有新增文件或模型请求', async () => {
    const received = await start();
    assert.equal(received.outcome, 'complete', received.message);
    assert.equal(received.operations, 0);
    assert.equal(await sha256(target), report.document.sha256);
    assert.equal((await fs.readdir(workspace)).filter(name => name === filename).length, 1);
    if (onlineFixture) assert.equal(requests.length, beforeSuccessful + 1);
    return { sameSha256: true, additionalWrites: 0, ...(onlineFixture && { additionalRequests: 0 }) };
  });
  assert.equal(report.fixtureError, undefined);
}

async function sampledModels() {
  const csv = 'warehouse,sku,on_hand\n第三仓,W17,0\n第三仓,W18,2\n';
  const samples = includeBoundaries ? [...cases, ...boundaryCases] : cases;
  const available = publicGpt || periodMode ? [...samples, ...modelGuards] : samples;
  const selected = sampleId === undefined ? available : available.filter(entry => entry.id === sampleId);
  if (!selected.length) throw new Error('Unknown public GPT comparison case: ' + sampleId);
  if (publicGpt) {
    stage = 'public test credentials';
    report.publicRequests = [];
    const { startPublicIntentRelay } = require('./task-intent-public-relay.cjs');
    const { preparePeriodEvidence } = require('../electron/task-intent-evidence.cjs');
    const relay = await startPublicIntentRelay({ entries: selected, csv, requests: report.publicRequests,
      ...(periodMode && { projectContext: context => preparePeriodEvidence(context).context }), });
    server = relay.server;
    report.model = relay.model;
    report.providerEndpoint = relay.endpoint;
    report.transport = 'isolated desktop, synthetic fixture only, loopback relay to public Chat Completions';
    await launch(schemaMode, 'public-gpt');
    await page.evaluate('window.scodex.savePreferences({contextAccess:"manual",trayEnabled:false,closeConfirmation:"never",useLearningMemory:false})');
    await page.evaluate('window.scodex.saveModelConnection(' + json({ baseUrl: relay.baseUrl, apiKey: relay.relayKey, model: relay.model,
      models: [relay.model], apiProtocol: 'chat', multiModelEnabled: false, retryLimit: 0 }) + ')');
    await quit();
  } else {
    report.runtimeSha256 = await sha256(path.join(path.dirname(exe), 'resources', 'local-model', 'llama-server.exe'));
    report.weightsSha256 = LOCAL_MODEL.sha256;
  }
  for (const mode of alternate ? [schemaMode] : ['prompt', schemaMode]) {
    const workspace = await launch(mode, publicGpt ? 'public-gpt' : 'model-' + mode);
    await page.evaluate('window.scodex.savePreferences({contextAccess:"manual",trayEnabled:false,closeConfirmation:"never",useLearningMemory:false})');
    const file = path.join(workspace, 'stock.csv');
    await fs.writeFile(file, csv, { flag: 'wx' });
    const entries = await fs.readdir(workspace);
    const shape = { name: 'stock.csv', size: Buffer.byteLength(csv), mimeType: 'text/csv', parsed: true, text: csv, format: 'text' };
    for (const [index, entry] of selected.entries()) {
      stage = mode + '/' + entry.id;
      const started = performance.now();
      const event = index === 0 && sampleId === undefined ? await uiSend(entry.prompt)
        : await send(entry.prompt, { messages: entry.messages || [], ...(entry.attachment ? { attachments: [shape] } : {}) });
      assert(!event.fileChanges);
      const spec = event.taskIntentPreview?.spec;
      const mismatches = [];
      if (!spec) mismatches.push(event.message || 'No validated specification');
      else {
        if (spec.status !== entry.expect) mismatches.push('status expected ' + entry.expect + ', got ' + spec.status);
        for (const [field, patterns] of Object.entries(entry.fields)) for (const pattern of patterns) {
          if (!pattern.test(spec[field].join?.(' ') || spec[field])) mismatches.push(field + ' missed ' + pattern);
        }
        for (const [field, pattern] of Object.entries(entry.forbidden || {})) {
          if (pattern.test(spec[field].join(' '))) mismatches.push(field + ' retained ' + pattern);
        }
      }
      report.samples.push({ mode, case: entry.id, group: cases.includes(entry) ? 'original' : samples.includes(entry) ? 'boundary' : 'guard', thermal: index === 0 ? 'cold' : 'warm', requestId: event.requestId,
        elapsedMs: Number.isFinite(event.elapsedMs) ? Math.round(event.elapsedMs) : null, wallMs: Math.round(performance.now() - started),
        modelElapsedMs: event.taskIntentPreview?.modelElapsedMs ?? null, validatedShape: Boolean(spec), spec, mismatches });
      await persist();
      console.log(stage + ' ' + (mismatches.length ? 'mismatch' : 'matched') + ' ' + report.samples.at(-1).elapsedMs + ' ms');
    }
    if (revisions && !publicGpt) {
      stage = mode + '/confirmed-correction';
      report.revisions = [];
      const initial = await uiSend('统计第三组 3 家店的缺货商品，输出缺货汇总.xlsx。硬约束：不列成本。验收时核对三家门店的合计。');
      const candidate = initial.taskIntentPreview;
      const problems = [];
      if (initial.outcome !== 'complete' || !candidate?.revision) problems.push(initial.message || '初始规格未生成可确认版本');
      if (!candidate?.spec.constraints.some(value => /不.*成本|排除.*成本/u.test(value))) problems.push('初始版本缺少不列成本');
      report.revisions.push({ case: 'confirmed-base', requestId: initial.requestId, spec: candidate?.spec,
        elapsedMs: initial.elapsedMs, modelElapsedMs: candidate?.modelElapsedMs, mismatches: problems });
      if (!problems.length) {
        await wait(() => page.evaluate('window.scodex.getAppState().then(s=>s.library.conversations.some(c=>c.messages.some(m=>m.id==='
          + json(initial.requestId) + ' && !m.pending)))'), 'Saved confirmed base');
        const confirmation = await uiSend('确认需求 ' + candidate.revision.code);
        assert.equal(confirmation.taskIntentPreview?.revision?.confirmed, true, confirmation.message);
        const correction = await uiSend(cases.find(entry => entry.id === 'correction').prompt);
        const revised = correction.taskIntentPreview;
        const updatedOutput = { ...candidate.spec, goal: candidate.spec.goal.replace('缺货汇总.xlsx', '缺货汇总.pptx'), deliverables: ['缺货汇总.pptx'] };
        report.revisions.push({ case: 'confirmed-format-only', requestId: correction.requestId, spec: revised?.spec,
          elapsedMs: correction.elapsedMs, modelElapsedMs: revised?.modelElapsedMs,
          mismatches: json(revised?.spec) === json(updatedOutput) && revised?.modelElapsedMs === 0 ? [] : ['格式外字段或请求次数不符'] });
        const scope = await uiSend('仅把范围改为第四组 3 家店。保留不列成本的约束及其余要求。');
        const merged = scope.taskIntentPreview;
        const scopeText = merged?.spec.scope.join(' ') || '';
        report.revisions.push({ case: 'confirmed-model-amendment', requestId: scope.requestId, spec: merged?.spec,
          elapsedMs: scope.elapsedMs, modelElapsedMs: merged?.modelElapsedMs,
          mismatches: merged?.spec.status === 'ready' && /第四组/u.test(scopeText) && /3|三/u.test(scopeText) && !/第三组/u.test(merged.spec.goal)
            && json(merged.spec.constraints) === json(candidate.spec.constraints) && json(merged.spec.deliverables) === json(candidate.spec.deliverables)
            ? [] : [scope.message || '模型变更不符合当前范围，或修改了未确认的字段'] });
      }
      await persist();
    }
    assert.deepEqual(await fs.readdir(workspace), entries);
    assert.equal(await fs.readFile(file, 'utf8'), csv);
    await quit();
  }
}

async function run() {
  await fs.mkdir(output);
  await fs.mkdir(fixture);
  try {
    report.executableSha256 = await sha256(exe);
    report.asarSha256 = await sha256(path.join(path.dirname(exe), 'resources', 'app.asar'));
    const realModel = publicGpt || modelRoot;
    await (onlineOffice ? onlineOfficeChecks() : realModel ? sampledModels() : officeMode ? officeLoopback() : loopback());
    report.status = realModel ? 'sampled' : 'passed';
  } catch (error) {
    report.status = 'failed';
    report.failure = { stage, message: error.message };
    console.error(stage + ': ' + error.stack);
    process.exitCode = 1;
  } finally {
    try { await quit(); }
    catch (error) { report.cleanupError = error.message; process.exitCode = 1; }
    if (server) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    await persist();
  }
}

run().catch(error => { console.error(error.stack); process.exitCode = 1; });
