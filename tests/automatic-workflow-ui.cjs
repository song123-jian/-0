// Real packaged Electron, renderer, IPC, encrypted undo records and project files.
// Only model HTTP responses and credentials use a controlled loopback service.
const fs = require('node:fs/promises'), path = require('node:path'), crypto = require('node:crypto');
const http = require('node:http'), assert = require('node:assert/strict'), { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const root = path.resolve(__dirname, '..'), version = require('../package.json').version;
const output = path.resolve(process.env.SCODEX_AUTOMATIC_OUTPUT || path.join(root, 'release/automatic-workflow-1.3.68/candidate-ui'));
const executable = path.resolve(process.env.SCODEX_AUTOMATIC_EXE || path.join(root, 'release/automatic-workflow-1.3.68/candidate-r2/win-unpacked/Scodex工作台.exe'));
const scope = process.env.SCODEX_AUTOMATIC_SCOPE || 'all';
const fixture = path.join(process.env.SystemRoot || 'C:\\Windows', 'Temp', 'scodex-automatic-ui-' + crypto.randomUUID());
const profile = path.join(fixture, 'profile'), home = path.join(fixture, 'home'), workspace = path.join(fixture, 'project');
const json = JSON.stringify, promptSelector = '[aria-label="输入工作内容"]';
const report = { status: 'running', version, executable, scope, checks: [], requests: [], dialogs: [], fixture,
  limitations: ['Model HTTP responses and credentials are loopback fixtures; real EXE/UI/IPC/disk/persistence are exercised. No claim of public model output quality or complete Codex equivalence.'] };
let child, page, socket, detached, detachedSocket, server, base, stage = 'setup', latestChatId, failSummary = false;
let summaryCalls = 0;
const iterations = new Map();
async function persist() { await fs.writeFile(path.join(output, 'automatic-workflow-ui.json'), json(report, null, 2) + '\n'); }
async function check(name, fn) {
  if (scope === 'finalize' && name !== 'finalize-after-project-switch') return;
  stage = name; const evidence = await fn(); report.checks.push({ name, status: 'passed', evidence }); await persist(); console.log('PASS ' + name);
}
async function state() { return page.evaluate('window.scodex.getAppState()'); }
async function chat() {
  const id = await page.evaluate('document.querySelector("[data-chat-id][aria-current=true]")?.dataset.chatId');
  if (id) return saved(id);
  const s = await state(); return s.library.conversations.find(chat => chat.id === s.library.activeId);
}
async function saved(id) { return JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8')).conversations.find(chat => chat.id === id); }
async function click(selector, surface = page) {
  await wait(() => surface.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e||e.disabled||!e.getBoundingClientRect().width)return false;e.scrollIntoView({block:'nearest'});e.click();return true})()`), 'Clickable ' + selector);
}
async function fill(text) {
  await page.evaluate(`(()=>{const e=document.querySelector(${json(promptSelector)});Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${json(text)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
}
async function events() { return page.evaluate('window.__automaticEvents'); }
async function settled(start) {
  const event = await wait(async () => (await events()).slice(start).find(e => ['complete', 'error', 'cancelled'].includes(e.type)), 'Terminal request', 45000);
  assert.equal(event.type, 'complete', json(event));
  await wait(() => page.evaluate('!document.querySelector("[aria-label=停止生成]")'), 'Request settled');
  if (report.fixtureError) throw Error(report.fixtureError);
  const id = await page.evaluate('document.querySelector("[data-chat-id][aria-current=true]")?.dataset.chatId');
  return wait(async () => {
    const c = await saved(id), last = c.messages.at(-1);
    return last?.id === event.requestId && !last.pending && last.content ? c : false;
  }, 'Completed request persisted');
}
async function send(text) { const n = (await events()).length; await fill(text); await click('[aria-label="发送消息"]'); return settled(n); }
async function attach(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  const client = connect(ws);
  ws.addEventListener('message', ({ data }) => { const e = JSON.parse(data); if (e.method === 'Page.javascriptDialogOpening') {
    report.dialogs.push(e.params.message); client.command('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
  } });
  await client.command('Page.enable');
  return { ws, client };
}
async function launch() {
  const port = await freePort(); report.debugPort = port;
  child = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--disable-gpu'], {
    cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore', env: { ...process.env, SCODEX_HOME: home,
      SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents'),
      APPDATA: path.join(fixture, 'appdata'), LOCALAPPDATA: path.join(fixture, 'localappdata') } });
  const target = await wait(async () => {
    if (child.exitCode !== null) throw Error('EXE exited: ' + child.exitCode);
    return (await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json())).find(t => t.type === 'page' && t.url.startsWith('file:') && !t.url.includes('workspaceWindow='));
  }, 'Actual EXE startup', 45000);
  ({ ws: socket, client: page } = await attach(target));
  await wait(() => page.evaluate('Boolean(document.querySelector(".composer-model-mode"))'), 'Renderer ready');
  const s = await state(); assert.equal(s.version, version); assert.equal(path.resolve(s.userDataPath), profile);
  await page.evaluate('window.__automaticEvents=[];window.scodex.onChatEvent(e=>window.__automaticEvents.push(e))');
  return { version: s.version, userDataPath: s.userDataPath, workspaceRoot: s.workspaceRoot };
}
async function quit() {
  if (child?.exitCode === null) { await page.evaluate('window.scodex.quitApp()'); await wait(() => Promise.resolve(child.exitCode !== null), 'Normal app exit', 30000); }
  detachedSocket?.close(); socket?.close(); page = socket = detached = detachedSocket = null;
}
function respond(res, content, call) {
  const delta = call ? { tool_calls: [{ index: 0, id: 'automatic-' + crypto.randomUUID(), type: 'function', function: { name: call.name, arguments: json(call.args) } }] } : { content };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end('data: ' + json({ choices: [{ delta, finish_reason: call ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
}
async function model(req, res) {
  try {
    let text = ''; for await (const part of req) text += part;
    const body = JSON.parse(text), system = body.messages[0]?.content || '';
    assert.equal(req.headers.authorization, 'Bearer automatic-loopback-fixture');
    if (system.includes('你负责为同一任务生成紧凑的交接摘要')) {
      summaryCalls++;
      report.requests.push({ kind: 'summary', model: body.model });
      if (failSummary) { res.writeHead(503); res.end('{"error":{"message":"Controlled summary failure"}}'); return; }
      return respond(res, '历史目标和用户约束已核对；保留路径 D:/project/main.js 与错误 E123；后续读取最新源码并验证，公网尚未验证。');
    }
    const at = body.messages.findLastIndex(m => m.role === 'user' && typeof m.content === 'string' && m.content.startsWith('AUTO:'));
    const task = body.messages[at]?.content, tools = body.messages.slice(at + 1).filter(m => m.role === 'tool').map(m => JSON.parse(m.content));
    if (!tools.length) iterations.set(task, (iterations.get(task) || 0) + 1);
    const iteration = iterations.get(task), call = (name, args) => respond(res, '', { name, args });
    const discovery = body.messages.find(m => typeof m.content === 'string' && m.content.startsWith('当前项目源码识别资料'));
    report.requests.push({ kind: 'task', task, iteration, tools: body.tools?.length || 0, resultCount: tools.length,
      hasProjectSource: Boolean(discovery), hasSummary: json(body.messages).includes('此前对话的压缩摘要') });
    assert.ok(system.includes('先结合当前需求')); assert.ok(system.includes('上下文摘要自动'));
    if (task === 'AUTO: source') {
      assert.ok(discovery.content.includes('frontend/src/main.jsx')); assert.ok(discovery.content.includes('react'));
      assert.ok(!discovery.content.includes('DO-NOT-SHARE'));
      if (!tools.length) return call('read_file', { path: 'frontend/src/main.jsx' });
      assert.ok(tools[0].ok); assert.ok(tools[0].content.includes('源码入口'));
      return respond(res, '已识别并读取 frontend/src/main.jsx 项目源码入口，后续按当前需求实施并核验。');
    }
    if (task === 'AUTO: readonly') {
      assert.equal(body.tools?.length || 0, 0); assert.ok(!discovery);
      return respond(res, '原请求保持对话模式，没有执行项目工具。');
    }
    if (['AUTO: first', 'AUTO: second', 'AUTO: conflict', 'AUTO: detached', 'AUTO: regenerate'].includes(task)) {
      assert.ok((body.tools?.length || 0) > 0, 'Original tool access must remain enabled');
      const file = task.includes('conflict') ? 'conflict.txt' : task.includes('detached') ? 'detached.txt' : task.includes('regenerate') ? 'regenerate.txt' : 'task.txt';
      if (task === 'AUTO: first' && iteration > 1 && !tools.length) assert.equal(await fs.readFile(path.join(workspace, file), 'utf8'), 'baseline\n');
      if (['AUTO: detached', 'AUTO: regenerate'].includes(task) && iteration > 1 && !tools.length) assert.equal(await fs.readFile(path.join(workspace, file), 'utf8'), 'baseline\n');
      if (!tools.length) return call('read_file', { path: file });
      if (tools.length === 1) return call('write_file', { path: file, expected_hash: tools[0].hash, content: task + ':' + iteration + '\n' });
      assert.ok(tools[1].ok); return respond(res, task + ' 文件已完成真实修改。');
    }
    return respond(res, '已按自动摘要接续当前需求，完整记录保留。');
  } catch (error) { report.fixtureError = error.stack; if (!res.headersSent) res.writeHead(500); res.end(); }
}
async function setup() {
  await fs.mkdir(output, { recursive: true });
  for (const dir of [profile, home, workspace, path.join(workspace, 'frontend/src'), path.join(fixture, 'appdata'), path.join(fixture, 'localappdata')]) await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(workspace, 'frontend/package.json'), json({ name: 'automatic-source', dependencies: { react: '19' } }));
  await fs.writeFile(path.join(workspace, 'frontend/src/main.jsx'), '// 源码入口\nexport default function App() { return null; }\n');
  await fs.writeFile(path.join(workspace, '.env'), 'DO-NOT-SHARE');
  for (const file of ['task.txt', 'conflict.txt', 'detached.txt', 'regenerate.txt']) await fs.writeFile(path.join(workspace, file), 'baseline\n');
  const now = new Date().toISOString();
  const chats = ['primary', 'detached', 'regenerate', 'auto', 'fail', 'readonly'].map(kind => ({ id: kind, title: kind + '工作流验收', projectId: 'automatic-project', createdAt: now, updatedAt: now, mode: 'code', modelMode: 'main',
    messages: ['auto', 'fail'].includes(kind) ? Array.from({ length: 8 }, (_, index) => ({ id: kind + '-' + index, role: index % 2 ? 'assistant' : 'user', executionEnabled: true,
      content: '历史目标、用户约束与已确认资料。'.repeat(400) + '\n路径 D:/project/main.js；错误 E123。' })) : [] }));
  chats.find(chat => chat.id === 'readonly').messages = [{ id: 'readonly-user', role: 'user', content: 'AUTO: readonly', executionEnabled: false }, { id: 'readonly-answer', role: 'assistant', content: '已有对话答复。' }];
  await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: workspace, projects: [{ id: 'automatic-project', name: '自动工作流隔离项目', path: workspace }], activeProjectId: 'automatic-project', preferences: { contextAccess: 'full', trayEnabled: false, closeConfirmation: 'never', browserPanelOpen: false } }));
  await fs.writeFile(path.join(profile, 'conversations.json'), json({ version: 2, activeId: 'primary', conversations: chats }));
  await fs.writeFile(path.join(home, 'codex-settings.json'), json({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, networkDomains: ['*'], workspaceDependencies: false }));
  server = http.createServer(model); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); base = 'http://127.0.0.1:' + server.address().port;
}
async function switchChat(id) { await click('[data-chat-id=' + json(id) + ']'); await wait(async () => (await chat()).id === id, 'Chat selected'); }
async function run() {
  try {
    await setup(); await launch();
    await page.evaluate('window.scodex.saveModelConnection(' + json({ name: '自动工作流本机验收', baseUrl: base + '/v1', model: 'automatic-model', models: ['automatic-model'], apiKey: 'automatic-loopback-fixture', contextWindowTokens: 0, retryLimit: 0, toolProtocol: 'native', advisorEnabled: false, subagentEnabled: false }) + ')');
    await quit(); await launch();
    if (['all', 'formal'].includes(scope)) await check('project-source-is-discovered-and-read-through-real-tools', async () => {
      const c = await send('AUTO: source'); latestChatId = c.id;
      assert.ok(c.messages.at(-1).operations.some(o => o.name === '识别项目源码'));
      return { source: 'frontend/src/main.jsx', sourceRead: true, credentialsExcluded: true };
    });
    if (scope === 'all') {
      await check('retry-automatically-restores-overlapping-answers-and-tool-access', async () => {
        await send('AUTO: first'); await send('AUTO: second');
        const c = await chat(), first = c.messages.find(m => m.role === 'user' && m.content === 'AUTO: first');
        const records = c.messages.filter(m => m.fileChanges).map(m => m.fileChanges.id);
        const n = (await events()).length;
        await click('[data-message-id=' + json(first.id) + '] [aria-label="重试此消息"]'); await settled(n);
        assert.equal(await fs.readFile(path.join(workspace, 'task.txt'), 'utf8'), 'AUTO: first:2\n');
        for (const id of records) assert.equal((await page.evaluate('window.scodex.taskChangeDetails(' + json(id) + ',' + json(c.id) + ')')).undone, true);
        assert.equal(report.dialogs.length, 0); assert.ok(!(await chat()).messages.some(m => m.content === 'AUTO: second'));
        return { automaticallyUndoneAnswers: records.length, restoredBaselineBeforeRetry: true, noConfirmation: true, realToolsEnabled: true };
      });
      await check('conflicting-user-edit-preserves-files-and-original-conversation', async () => {
        const c = await send('AUTO: conflict'), before = c.messages.map(m => m.id), count = report.requests.length;
        await fs.writeFile(path.join(workspace, 'conflict.txt'), 'later user edit\n');
        const user = c.messages.findLast(m => m.role === 'user');
        await click('[data-message-id=' + json(user.id) + '] [aria-label="重试此消息"]');
        await wait(() => page.evaluate('document.body.innerText.includes("文件已被后续修改")'), 'Visible conflict notice');
        assert.equal(await fs.readFile(path.join(workspace, 'conflict.txt'), 'utf8'), 'later user edit\n');
        assert.deepEqual((await chat()).messages.map(m => m.id), before); assert.equal(report.requests.length, count);
        return { userEditRetained: true, messagesRetained: true, noNewModelRequest: true };
      });
      await check('detached-chat-retry-uses-identical-automatic-rollback', async () => {
        await switchChat('detached'); const c = await send('AUTO: detached');
        await page.evaluate('window.scodex.openWorkspaceWindow("chat",' + json(c.id) + ')');
        const target = await wait(async () => (await fetch(`http://127.0.0.1:${report.debugPort}/json/list`).then(r => r.json())).find(t => t.type === 'page' && t.url.includes('workspaceWindow=chat')), 'Detached window ready');
        ({ ws: detachedSocket, client: detached } = await attach(target));
        const user = c.messages.findLast(m => m.role === 'user'), n = (await events()).length;
        await click('[data-message-id=' + json(user.id) + '] [aria-label="重试此消息"]', detached); await settled(n);
        assert.equal(await fs.readFile(path.join(workspace, 'detached.txt'), 'utf8'), 'AUTO: detached:2\n');
        assert.equal(report.dialogs.length, 0); return { detachedWindow: true, baselineRestored: true, noConfirmation: true };
      });
    }
    if (['all', 'remaining'].includes(scope)) {
      await check('regeneration-rolls-back-before-new-version-and-marks-old-record-undone', async () => {
        await switchChat('regenerate'); const c = await send('AUTO: regenerate'), answer = c.messages.at(-1), n = (await events()).length;
        await click('[data-message-id=' + json(answer.id) + '] [aria-label="重新生成此回答"]');
        await wait(() => page.evaluate('Boolean(document.querySelector(".message-revision-dialog[open]"))'), 'Revision dialog');
        assert.equal(await page.evaluate('document.querySelector(".message-revision-execution input").checked'), true);
        await click('.message-revision-buttons button.primary-button'); await settled(n);
        assert.equal(await fs.readFile(path.join(workspace, 'regenerate.txt'), 'utf8'), 'AUTO: regenerate:2\n');
        const originalRecord = (await chat()).revisions[0].messages.at(-1).fileChanges;
        assert.equal(originalRecord.id, answer.fileChanges.id);
        assert.equal((await page.evaluate('window.scodex.taskChangeDetails(' + json(originalRecord.id) + ',' + json(c.id) + ')')).undone, true);
        return { baselineRestoredBeforeRegeneration: true, originalHistoryRetained: true, snapshotStateUpdated: true };
      });
    }
    await check('unknown-capacity-compacts-automatically-without-manual-control', async () => {
      await switchChat('auto'); const original = (await chat()).messages;
      await send('AUTO: automatic-context');
      await wait(async () => (await saved('auto')).messages.at(-1)?.contextCheckpoint, 'Automatic checkpoint persisted');
      const c = await saved('auto'); assert.deepEqual(c.messages.slice(0, original.length), original);
      assert.ok(summaryCalls > 0); assert.ok(c.messages.at(-1).contextCheckpoint.summary.includes('E123'));
      assert.equal(await page.evaluate('document.querySelectorAll(".conversation-context button").length'), 0);
      assert.ok(report.requests.at(-1).hasSummary);
      return { providerCapacityConfigured: false, automaticSummaryCalls: summaryCalls, fullHistoryRetained: true, manualButtonCount: 0 };
    });
    await check('restart-restores-automatic-summary-and-keeps-current-input', async () => {
      const before = (await saved('auto')).messages.at(-1).contextCheckpoint;
      await quit(); await launch(); await switchChat('auto');
      assert.deepEqual((await chat()).messages.findLast(m => m.contextCheckpoint).contextCheckpoint, before);
      await send('AUTO: after-restart'); assert.ok(report.requests.at(-1).hasSummary);
      // Previously protected large recent turns can now be compacted. Once
      // those have moved into the summary, short followups must not recompact.
      const calls = summaryCalls; await send('AUTO: after-restart-stable');
      assert.equal(summaryCalls, calls); assert.ok(report.requests.at(-1).hasSummary);
      return { checkpointRestored: true, newlyHistoricalTurnsCompacted: true, unnecessarySummaryRequests: 0, currentRequest: report.requests.at(-1).task };
    });
    if (scope !== 'formal') await check('failed-automatic-summary-preserves-history-and-finishes-task-honestly', async () => {
      await switchChat('fail'); const original = (await chat()).messages; failSummary = true;
      await send('AUTO: summary-failure'); failSummary = false;
      assert.deepEqual((await chat()).messages.slice(0, original.length), original);
      assert.ok((await events()).some(e => e.type === 'context-compaction-failed'));
      return { historyRetained: true, failureEventVisible: true, finalTaskCompleted: true };
    });
    await check('persisted-conversation-only-retry-keeps-tools-disabled', async () => {
      await switchChat('readonly'); const n = (await events()).length;
      await click('[data-message-id="readonly-user"] [aria-label="重试此消息"]'); await settled(n);
      assert.equal((await chat()).messages.find(m => m.role === 'user').executionEnabled, false);
      assert.equal(report.requests.at(-1).tools, 0);
      return { originalExecutionEnabled: false, persistedExecutionEnabled: false, retryToolCount: 0 };
    });
    if (scope === 'formal') await check('adding-a-folder-persists-project-and-reads-its-nested-source', async () => {
      const added = path.join(fixture, 'added-project');
      await fs.mkdir(path.join(added, 'frontend/src'), { recursive: true });
      await fs.writeFile(path.join(added, 'frontend/package.json'), json({ name: 'added-folder-source', dependencies: { react: '19' } }));
      await fs.writeFile(path.join(added, 'frontend/src/main.jsx'), '// 新添加项目的源码入口\nexport default function App() { return null; }\n');
      const result = await page.evaluate('window.scodex.addProject(' + json({ path: added, name: '新增文件夹验收' }) + ').then(s=>({id:s.activeProjectId,root:s.workspaceRoot}))');
      assert.equal(path.resolve(result.root), added);
      await page.evaluate('location.reload()');
      await wait(() => page.evaluate('Boolean(document.querySelector(".composer-model-mode"))'), 'Added project renderer ready');
      await page.evaluate('window.__automaticEvents=[];window.scodex.onChatEvent(e=>window.__automaticEvents.push(e))');
      await click('[aria-label="新聊天"]');
      const c = await send('AUTO: source');
      assert.equal(c.projectId, result.id); assert.ok(c.messages.at(-1).content.includes('frontend/src/main.jsx'));
      return { addedFolder: true, projectPersistedAcrossReload: true, newChatUsesAddedProject: true, nestedSourceActuallyRead: true };
    });
    if (scope === 'finalize') await check('finalize-after-project-switch', async () => {
      // Reproduce only the ending state; previously passed feature scenarios
      // and model requests are deliberately not repeated in this mode.
      const added = path.join(fixture, 'finalize-project'); await fs.mkdir(added);
      await page.evaluate('window.scodex.addProject(' + json({ path: added, name: '升级验收项目' }) + ')');
      await page.evaluate('location.reload()');
      await wait(() => page.evaluate('Boolean(document.querySelector(".composer-model-mode"))'), 'Final renderer ready');
      await click('[aria-label="新聊天"]');
      assert.equal(await page.evaluate('Boolean(document.querySelector("[data-chat-id=auto]"))'), false);
      return { originalProjectChatHidden: true, currentProjectReady: true, modelRequests: report.requests.length };
    });
    // A newly added project filters the previous project's chats from the UI.
    // Keep the active project instead of waiting for a hidden sidebar item.
    stage = 'final-screenshot';
    if (!['formal', 'finalize'].includes(scope)) await switchChat('auto');
    const shot = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    report.screenshot = path.join(output, 'automatic-workflow.png'); await fs.writeFile(report.screenshot, Buffer.from(shot.data, 'base64'));
    report.viewport = await page.evaluate('({width:innerWidth,height:innerHeight})'); report.status = 'passed';
  } catch (error) {
    report.status = 'failed'; report.failedStage = stage; report.error = error.stack; process.exitCode = 1; console.error(error);
    if (page) report.failureUI = await page.evaluate('document.body.innerText.slice(-6500)').catch(() => null);
  } finally {
    try { await quit(); report.processExited = true; } catch (error) { report.status = 'failed'; report.exitError = error.message; process.exitCode = 1; }
    server?.closeAllConnections(); if (server) await new Promise(resolve => server.close(resolve));
    if (report.processExited) {
      assert.equal(path.dirname(fixture).toLowerCase(), path.join(process.env.SystemRoot || 'C:\\Windows', 'Temp').toLowerCase());
      try { await fs.rm(fixture, { recursive: true }); report.cleanup = 'passed'; }
      catch (error) { report.cleanup = 'retained'; report.cleanupError = error.message; }
    }
    report.completedAt = new Date().toISOString(); await persist(); console.log(json({ status: report.status, checks: report.checks.length, failedStage: report.failedStage, cleanup: report.cleanup }));
  }
}
run();
