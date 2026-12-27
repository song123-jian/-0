// Exercise the Electron app. Only the model endpoint uses a loopback fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const { readOffice } = require('../electron/office-artifacts.cjs');
const scope = process.env.SCODEX_WORKFLOW_SCOPE || 'full';
const editorSettings = scope === 'editor-settings';
const contextIndicator = scope === 'context-indicator';
const composerLayout = scope === 'composer-layout' || contextIndicator;
const planOffice = scope === 'plan-office';
const source = process.env.SCODEX_WORKFLOW_SOURCE === '1';
const root = path.resolve(__dirname, '..'), version = process.env.SCODEX_WORKFLOW_VERSION || require('../package.json').version;
if (!['full', 'remaining', 'final', 'layout', 'storage', 'recovery', 'editor-settings', 'follow-up', 'composer-layout', 'context-indicator', 'plan-office'].includes(scope)) throw Error('Unknown workflow verification scope');
const executable = path.resolve(process.env.SCODEX_WORKFLOW_EXE || (source ? require('electron') : path.join(root, `release/Scodex-Workbench-${version}/win-unpacked/Scodex工作台.exe`)));
const output = path.resolve(process.env.SCODEX_WORKFLOW_OUTPUT || path.join(root, `release/workflow-session-${version}/candidate-ui`));
const tempRoot = os.tmpdir();
const fixture = path.join(tempRoot, 'scodex-workflow-' + crypto.randomUUID());
const profile = path.join(fixture, 'profile'), home = path.join(fixture, 'home'), workspace = path.join(fixture, 'project');
const secondWorkspace = path.join(fixture, 'second-project');
const json = JSON.stringify, promptSelector = '[aria-label="输入工作内容"]';
const report = { status: editorSettings ? '未测试' : 'running', version, scope, source, executable, fixture, checks: [], requests: [], limitations: ['The model service and credentials use a loopback fixture. Actual Electron renderer, IPC, persistence and file operations are used. Public services and native file dialogs are not covered.'] };
if (!editorSettings) report.limitations.push('Restart deliberately terminates only the test-owned process after checking persisted state.');
const holds = new Map(), heldOnce = new Set(), queueRetryFailures = new Set(), queueCancellationHolds = new Set(); let app, socket, page, server, config, stage = 'setup';
const exited = () => Boolean(app && (app.exitCode !== null || app.signalCode !== null));
async function persist() { await fs.writeFile(path.join(output, 'conversation-workflow-ui.json'), json(report, null, 2) + '\n'); }
async function check(name, fn) { stage = name; const evidence = await fn(); report.checks.push({ name, status: editorSettings ? '成功' : 'passed', evidence }); if (!editorSettings) await persist(); console.log('PASS ' + name); }
async function click(selector) { await wait(() => page.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e||e.disabled)return false;e.click();return true})()`), 'Clickable ' + selector); }
const button = label => click(`[aria-label="${label}"]`);
async function input(text, selector = promptSelector) { await page.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e)throw Error('Missing input');e.focus();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${json(text)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`); }
async function textButton(selector, text) { await wait(() => page.evaluate(`(()=>{const e=[...document.querySelectorAll(${json(selector)})].find(e=>e.textContent.includes(${json(text)}));if(!e||e.disabled)return false;e.click();return true})()`), 'Text button ' + text); }
async function select(selector, value) { await page.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e||e.disabled)throw Error('Selection disabled');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,${json(value)});e.dispatchEvent(new Event('change',{bubbles:true}));})()`); await wait(() => page.evaluate(`document.querySelector(${json(selector)})?.value===${json(value)}`), 'Selected ' + value); }
async function switchChat(id) { await click(`[data-chat-id="${id}"]`); await wait(() => page.evaluate(`document.querySelector('[data-chat-id="${id}"]')?.getAttribute('aria-current')==='true'`), 'Active chat ' + id); }
async function saved(id) { return JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8')).conversations.find(chat => chat.id === id); }
async function settled() { await wait(() => page.evaluate('Boolean(document.querySelector("[aria-label=发送消息]"))'), 'Task completion', 45000); }
async function submit(text) { await input(text); await button('发送消息'); }
async function enqueue(text) { await input(text); await button('加入待发送队列'); await wait(() => page.evaluate(`document.querySelector(${json(promptSelector)})?.value===''`), 'Queue captures input'); }
async function waitHold(token) { await wait(() => Promise.resolve(holds.has(token)), 'Held request ' + token); }
function finishModel(res, message) {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
  const delta = { ...(message.content ? { content: message.content } : {}), ...(message.tool_calls ? { tool_calls: message.tool_calls.map((item, index) => ({ index, ...item })) } : {}) };
  res.end('data: ' + json({ choices: [{ delta }] }) + '\n\ndata: ' + json({ choices: [{ delta: {}, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
}
function tool(name, args) { return { tool_calls: [{ id: 'call_' + crypto.randomBytes(6).toString('hex'), type: 'function', function: { name, arguments: json(args) } }] }; }
function release(token, failure = false) { const res = holds.get(token); assert.ok(res, token); holds.delete(token); if (failure) { res.writeHead(401, { 'content-type': 'application/json' }); res.end(json({ error: { message: 'Controlled workflow failure' } })); } else finishModel(res, { content: '已完成 ' + token }); }
async function pauseForAnswer(token) {
  const res = holds.get(token);
  assert.ok(res, token);
  holds.delete(token);
  finishModel(res, tool('request_user_input', { questions: [{
    id: 'continue', header: '测试任务', question: '何时继续核对？',
    options: [{ label: '现在继续', description: '继续当前任务' }, { label: '稍后继续', description: '等待更多说明' }],
  }] }));
  await wait(() => page.evaluate('Boolean(document.querySelector("form.input-question"))'), 'Model is waiting for an answer');
}
const skipQuestion = () => textButton('.input-question-actions button', '跳过提问');
async function launch(expectedWorkspace = workspace) {
  const port = await freePort();
  app = spawn(executable, [...(source ? [root] : []), '--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--disable-gpu'], { cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore', env: { ...process.env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') } });
  const target = await wait(async () => { if (exited()) throw Error('Electron exited'); return (await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json())).find(item => item.type === 'page' && item.url.startsWith(source ? 'http://127.0.0.1:4178' : 'file:')); }, 'Electron startup', 45000);
  socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); }); page = connect(socket);
  await wait(() => page.evaluate(`Boolean(document.querySelector(${json(promptSelector)}))`), 'Renderer ready');
  const identity = await page.evaluate('window.scodex.getAppState().then(s=>({version:s.version,userDataPath:s.userDataPath,workspaceRoot:s.workspaceRoot}))');
  assert.equal(identity.version, version); assert.equal(path.resolve(identity.userDataPath), profile); assert.equal(path.resolve(identity.workspaceRoot), expectedWorkspace);
  await page.evaluate('window.__workflowNotices=[];new MutationObserver(()=>{const t=document.querySelector(".toast")?.innerText;if(t&&window.__workflowNotices.at(-1)!==t)window.__workflowNotices.push(t)}).observe(document.body,{subtree:true,childList:true,characterData:true})');
  return identity;
}
async function quit() { if (page && app && !exited()) await page.evaluate('window.scodex.quitApp()'); if (app) await wait(() => Promise.resolve(exited()), 'Program exit', 20000); socket?.close(); page = socket = null; }
async function interruptTestProcess() {
  assert.ok(app?.pid && !exited());
  const pid = app.pid; app.kill(); await wait(() => Promise.resolve(exited()), 'Test process terminated', 15000);
  socket?.close(); page = socket = null; report.interruptedTestPid = pid;
}
async function setup() {
  await fs.mkdir(output, { recursive: !editorSettings }); for (const dir of [profile, home, workspace, ...(editorSettings ? [secondWorkspace] : [])]) await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(home, 'codex-settings.json'), json({ sandboxMode: 'danger-full-access', approvalPolicy: planOffice ? 'on-request' : 'never', networkAccess: true, networkDomains: ['127.0.0.1'], workspaceDependencies: false, availableReasoningEfforts: composerLayout ? ['low', 'max'] : ['low'], defaultReasoningEffort: composerLayout ? 'max' : 'low' }));
  const projects = [{ id: 'workflow-project', path: workspace, name: '工作流验收' }];
  if (editorSettings) projects.push({ id: 'workflow-project-two', path: secondWorkspace, name: '第二项目' });
  await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: workspace, projects, activeProjectId: 'workflow-project', preferences: { contextAccess: 'manual', browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'never',
    ...(editorSettings || composerLayout ? { showContextWindowUsage: true } : {}), ...(scope === 'layout' ? { fontSize: 20 } : {}) } }));
  const now = new Date().toISOString();
  const chats = ['queue-chat', 'other-chat', 'plan-chat', 'scope-chat'].map(id => ({ id, projectId: 'workflow-project', title: id, createdAt: now, updatedAt: now, mode: 'answer', draft: '', messages: [], ...(id === 'scope-chat' ? { queuedMessages: [{ id: 'scope-queue', text: '不应跨项目发送', model: 'workflow-main', modelMode: 'main', mode: 'answer', scopeProjectId: 'another-project', workspaceRoot: workspace, createdAt: now }] } : {}) }));
  if (planOffice) {
    await fs.writeFile(path.join(workspace, '盘点资料.md'), '复核编号 ZX-317，仓库实点 37 件。\n', { flag: 'wx' });
    for (const variant of ['WRITE', 'DENY', 'EXISTS', 'STOP']) {
      chats.push({ id: 'docx-' + variant, projectId: 'workflow-project', title: 'DOCX ' + variant, createdAt: now, updatedAt: now, mode: 'answer', draft: '', messages: [] });
    }
  }
  if (editorSettings) chats.push({ id: 'editor-second-chat', projectId: 'workflow-project-two', title: '第二项目上下文', createdAt: now, updatedAt: now, mode: 'answer', draft: '', messages: [
    { id: 'second-user', role: 'user', content: '第二项目历史', createdAt: now },
    { id: 'second-reply', role: 'assistant', content: '第二项目已有内容', createdAt: now, contextUsage: { sentTokens: 1200, capacityTokens: 64000 }, contextCheckpoint: { throughId: 'second-user', sourceHash: 'a'.repeat(64), summary: '第二项目已有摘要', createdAt: now } },
  ] });
  if (composerLayout) {
    const prior = { id: 'historical-usage', role: 'assistant', content: '已完成上一轮核对。', createdAt: now,
      contextUsage: { sentTokens: 28800, capacityTokens: 64000 } };
    const priorUser = { id: 'prior-user', role: 'user', content: '上一轮输入', createdAt: now };
    chats.find(chat => chat.id === 'other-chat').messages = [priorUser, prior];
    const queueChat = chats.find(chat => chat.id === 'queue-chat');
    queueChat.reasoningEffort = 'max';
    queueChat.messages = [priorUser, { ...prior, contextCheckpoint: { throughId: priorUser.id,
      sourceHash: 'a'.repeat(64), summary: '上一轮已有摘要', createdAt: now } }];
  }
  await fs.writeFile(path.join(profile, 'conversations.json'), json({ version: 2, activeId: 'queue-chat', conversations: chats }));
  server = http.createServer(async (req, res) => {
    try {
      let raw = ''; for await (const part of req) raw += part;
      const body = JSON.parse(raw), latest = body.messages.findLastIndex(item => item.role === 'user'), prompt = String(body.messages[latest]?.content || '');
      const results = body.messages.slice(latest + 1).filter(item => item.role === 'tool').map(item => JSON.parse(item.content));
      const names = (body.tools || []).map(item => item.function.name);
      report.requests.push({ prompt, model: body.model, tools: names, history: body.messages.slice(0, latest).filter(item => ['user', 'assistant'].includes(item.role)).map(item => ({ role: item.role, content: item.content })) });
      if (req.headers.authorization !== 'Bearer workflow-fixture') throw Error('Wrong fixture credential');
      if (planOffice) return officeModel(res, { body, prompt, results, names });
      if (prompt.includes('HOLD:')) { const token = prompt.match(/HOLD:[A-Z]+/)[0]; if (!heldOnce.has(token)) { heldOnce.add(token); holds.set(token, res); res.on('close', () => { if (holds.get(token) === res) holds.delete(token); }); return; } }
      if (prompt === '派发后错误恢复' && !queueRetryFailures.has(prompt)) { queueRetryFailures.add(prompt); res.writeHead(401, { 'content-type': 'application/json' }); res.end(json({ error: { message: 'Controlled queued dispatch failure' } })); return; }
      if (prompt === '派发后取消恢复' && !queueCancellationHolds.has(prompt)) { queueCancellationHolds.add(prompt); holds.set('QUEUE-CANCEL-ITEM', res); res.on('close', () => { if (holds.get('QUEUE-CANCEL-ITEM') === res) holds.delete('QUEUE-CANCEL-ITEM'); }); return; }
      if (prompt === '先规划写入验收文件') { assert.equal(names.includes('write_file'), false); assert.equal(names.includes('run_command'), false); finishModel(res, { content: '计划：检查当前项目，然后写入 plan-result.txt，回读核对“计划执行成功”，最后交付。' }); return; }
      if (prompt.startsWith('按上面的计划执行') || prompt.includes('\n按上面的计划执行')) {
        assert.ok(names.includes('write_file')); assert.equal(body.model, 'workflow-two');
        finishModel(res, results.length === 0 ? tool('write_file', { path: 'plan-result.txt', content: '计划执行成功\n', expected_hash: 'new' }) : results.length === 1 ? tool('read_file', { path: 'plan-result.txt' }) : { content: '已按计划写入并回读，计划执行成功。' }); return;
      }
      finishModel(res, { content: '已收到：' + prompt });
    } catch (error) { report.fixtureError = error.stack; if (!res.headersSent) res.writeHead(500); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const base = 'http://127.0.0.1:' + server.address().port + '/v1';
  config = { name: '工作流会话隔离验收', baseUrl: base, apiKey: 'workflow-fixture', model: 'workflow-main', models: ['workflow-main'], subagentBaseUrl: base, subagentApiKey: 'workflow-fixture', subagentModel: 'workflow-two', subagentModels: ['workflow-two'], advisorBaseUrl: base, advisorApiKey: 'workflow-fixture', advisorModel: 'workflow-three', advisorModels: ['workflow-three'], advisorEnabled: false, toolProtocol: 'native', retryLimit: 0, ...(composerLayout && { model: 'gpt-6.2-sol', models: ['gpt-6.2-sol'], contextWindowTokens: 272000 }) };
  if (composerLayout) await fs.writeFile(path.join(profile, 'model-capabilities.json'), json({
    [json([base, config.model])]: { supported: true, efforts: ['low', 'max'], complete: true, source: 'metadata' },
  }), { flag: 'wx' });
}

const officeCalls = [];
function officeModel(res, { body, prompt, results, names }) {
  const variant = json(body.messages).match(/\[DOCX-(WRITE|DENY|EXISTS|STOP)\]/u)?.[1];
  assert.ok(variant, prompt);
  const file = '盘点-' + variant + '.docx';
  if (['DENY', 'EXISTS'].includes(variant) && prompt.startsWith('当前用户要求实际实施')) {
    return finishModel(res, { content: '写入未完成，原文件未改变。' });
  }
  const resuming = /从已停止的位置继续|接续同一任务的中断点/u.test(prompt);
  if (!prompt.includes('按上面的计划执行') && !resuming) {
    assert.equal(names.includes('artifact_write'), false, 'Plan must be read-only');
    assert.match(json(body.messages), /ZX-317/u, 'The model receives the actual attached source');
    return finishModel(res, { content: `计划：\n1. 核对盘点资料。\n2. 写入 ${file}。\n3. 回读正文和路径。` });
  }
  const callOffice = (name, args) => {
    assert.ok(names.includes(name), name + ' is available to the confirmed office plan');
    officeCalls.push({ variant, name });
    return finishModel(res, tool(name, { path: file, ...args }));
  };
  if (resuming) {
    if (!results.some(result => /ZX-317/u.test(json(result)))) return callOffice('artifact_read');
    return finishModel(res, { content: '已继续核对既有盘点文档。' });
  }
  if (!results.length) return callOffice('artifact_write', { expected_hash: 'new', spec: { title: '仓库盘点', sections: [{ heading: '复核', paragraphs: ['复核编号 ZX-317，仓库实点 37 件。'] }] } });
  if (['DENY', 'EXISTS'].includes(variant)) {
    assert.equal(results[0].ok, false);
    return finishModel(res, { content: '写入未完成，原文件未改变。' });
  }
  assert.equal(results[0].ok, true);
  if (results.length === 1) return callOffice('artifact_read');
  assert.match(json(results.at(-1)), /ZX-317/u);
  if (variant === 'STOP') {
    holds.set('DOCX-STOP', res);
    res.on('close', () => holds.delete('DOCX-STOP'));
    return;
  }
  return finishModel(res, { content: `已保存并核对 ${file}。` });
}

async function checkOfficePlan() {
  const sourceFile = path.join(workspace, '盘点资料.md');
  const planSelector = '[aria-label="按此计划执行"]';
  const makePlan = async variant => {
    await switchChat('docx-' + variant);
    await button('添加工具和上下文'); await textButton('.composer-menu-item', '计划模式');
    const { root: dom } = await page.command('DOM.getDocument');
    const { nodeId } = await page.command('DOM.querySelector', { nodeId: dom.nodeId, selector: '[aria-label="选择聊天附件"]' });
    await page.command('DOM.setFileInputFiles', { nodeId, files: [sourceFile] });
    await wait(() => page.evaluate('document.querySelector(".composer-attachment-list")?.textContent.includes("盘点资料.md")'), 'Source attached');
    const file = '盘点-' + variant + '.docx';
    await submit(`先规划根据附件生成办公文档 ${file} [DOCX-${variant}]`); await settled();
    const review = await wait(() => page.evaluate('document.querySelector(".plan-review")?.innerText'), 'Read-only plan and source summary');
    for (const value of [workspace, '盘点资料.md']) assert.ok(review.includes(value), review);
    assert.ok(!review.includes(file), review);
    return path.join(workspace, file);
  };
  const approve = async (file, allowed) => {
    await wait(() => page.evaluate('document.querySelector(".agent-approval .agent-operation-path")?.textContent.trim()')
      .then(value => value === file), 'Approval displays the destination');
    if (allowed) await click('.agent-approval-actions .primary-button');
    else await textButton('.agent-approval-actions button', '拒绝');
  };
  const absent = file => assert.rejects(fs.access(file), { code: 'ENOENT' });
  const verify = async file => {
    const bytes = await fs.readFile(file);
    assert.match((await readOffice(bytes, file)).text, /ZX-317.*37 件/u);
    return crypto.createHash('sha256').update(bytes).digest('hex');
  };
  const preview = async file => {
    await button('查看任务结果');
    await click('[aria-label="任务产物"] button[title="' + path.basename(file) + '"]');
    await textButton('[aria-label="产物预览"] .task-result-actions button', '预览文档');
    const html = await wait(() => page.evaluate('document.querySelector(".document-preview-dialog[open] iframe")?.srcdoc'), 'Document preview');
    assert.match(html, /ZX-317.*37 件/u);
    await button('关闭文档预览');
  };
  await check('attached source to confirmed DOCX, double click and reopen', async () => {
    const file = await makePlan('WRITE'); await absent(file);
    await page.evaluate('(() => {const e = document.querySelector(' + json(planSelector) + '); e.click(); e.click();})()');
    await approve(file, true); await settled();
    await wait(async () => (await saved('docx-WRITE'))?.messages.at(-1)?.content?.includes('已保存并核对'), 'Verified document persisted');
    const sha256 = await verify(file);
    await preview(file); await quit(); await launch(); await switchChat('docx-WRITE'); await preview(file);
    assert.equal(await verify(file), sha256);
    assert.equal(officeCalls.filter(call => call.variant === 'WRITE' && call.name === 'artifact_write').length, 1);
    return { path: file, sha256 };
  });
  await check('denied DOCX approval leaves the target untouched', async () => {
    const file = await makePlan('DENY');
    await click(planSelector); await approve(file, false); await settled(); await absent(file);
  });
  await check('new-only DOCX write preserves an existing target', async () => {
    const file = await makePlan('EXISTS');
    await fs.writeFile(file, '已有文件', { flag: 'wx' });
    await click(planSelector); await settled();
    await wait(async () => (await saved('docx-EXISTS'))?.messages.at(-1)?.content?.includes('写入未完成'), 'Conflict persisted');
    assert.equal(await fs.readFile(file, 'utf8'), '已有文件');
  });
  await check('stopped verified DOCX resumes without rewriting it', async () => {
    const file = await makePlan('STOP');
    await click(planSelector); await approve(file, true); await waitHold('DOCX-STOP');
    const sha256 = await verify(file);
    await button('停止生成'); await settled();
    await wait(async () => (await saved('docx-STOP'))?.messages.at(-1)?.cancelled, 'Stopped run persisted');
    await quit(); await launch(); await switchChat('docx-STOP');
    await button('接续已停止的任务'); await settled();
    await wait(async () => (await saved('docx-STOP'))?.messages.at(-1)?.content?.includes('已继续核对'), 'Resumed result persisted');
    assert.equal(await verify(file), sha256);
    assert.equal(officeCalls.filter(call => call.variant === 'STOP' && call.name === 'artifact_write').length, 1);
  });
  report.officeCalls = officeCalls;
}
async function checkEditorSettings() {
  const followUp = '[aria-label="跟进处理方式"]';
  const usageToggle = '[aria-label="显示上下文窗口使用情况"]';
  const general = () => textButton('.settings-category', '常规');
  const preferences = async () => JSON.parse(await fs.readFile(path.join(profile, 'settings.json'), 'utf8')).preferences;
  const usage = () => page.evaluate('document.querySelector(".conversation-context > summary")?.getAttribute("aria-label")');
  const openSettings = async () => { await button('设置'); await general(); };
  const closeSettings = () => click('.app-shell > .activity-rail [aria-label="主页"]');
  const enter = async (text, modifiers) => {
    await input(text);
    const event = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, modifiers };
    await page.command('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' });
    await page.command('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
  };

  await check('context-usage-toggle-applies-on-existing-project-and-is-saved', async () => {
    await submit('检查第一个项目的真实上下文用量'); await settled();
    await wait(async () => (await usage())?.startsWith('对话上下文 · ') && (await saved('queue-chat'))?.messages.some(msg => msg.contextUsage), 'Context estimate shown and saved');
    await openSettings();
    assert.equal(await page.evaluate(`document.querySelector(${json(usageToggle)})?.getAttribute('aria-checked')`), 'true');
    await click(usageToggle);
    await select('[aria-label="发送快捷键"]', 'enter');
    await select(followUp, 'queue');
    await wait(async () => { const p = await preferences(); return p.showContextWindowUsage === false && p.followUpMode === 'queue' && p.sendShortcut === 'enter'; }, 'Editor preferences persist');
    await closeSettings();
    await wait(async () => !await usage(), 'Usage hidden when no saved summary exists');
    assert.ok((await saved('queue-chat')).messages.some(msg => msg.contextUsage));
  });

  await check('keyboard-routes-live-follow-up-to-queue-or-steering', async () => {
    await page.command('Emulation.setFocusEmulationEnabled', { enabled: true });
    await submit('HOLD:STEER'); await waitHold('HOLD:STEER'); await pauseForAnswer('HOLD:STEER');
    const queued = '后续动作留在第一个项目', steering = '本轮临时切换为引导';
    await enter(queued, 0);
    await wait(async () => (await saved('queue-chat'))?.queuedMessages?.some(item => item.text === queued), 'Plain Enter queues');
    assert.ok(!report.requests.some(item => item.prompt === queued));
    await enter(steering, 2);
    await wait(() => page.evaluate('Boolean(document.querySelector(".steering-message-status[data-state=queued]"))'), 'Ctrl Enter steers');
    assert.deepEqual((await saved('queue-chat'))?.queuedMessages?.map(item => item.text), [queued]);
    await skipQuestion();
    await wait(() => Promise.resolve(report.requests.some(item => item.prompt === queued && json(item.history).includes(steering))), 'Queue dispatch includes the accepted steering');
    await settled();
    await wait(async () => (await saved('queue-chat'))?.messages.find(msg => msg.content === steering)?.steering?.status === 'accepted', 'Steering saved as accepted');
  });

  await check('second-project-and-restart-preserve-settings-without-hiding-summary', async () => {
    const project = '[data-project-id="workflow-project-two"]';
    await click(project);
    await wait(() => page.evaluate('window.scodex.getAppState().then(s=>s.activeProjectId === "workflow-project-two")'), 'Second project switched');
    await switchChat('editor-second-chat');
    await quit(); await launch(secondWorkspace);
    assert.ok((await usage())?.startsWith('对话上下文 · '));
    await click('.conversation-context > summary');
    assert.match(await page.evaluate('document.querySelector(".context-history-summary > summary")?.innerText'), /已保存历史摘要/);
    assert.equal(await page.evaluate('document.querySelector(".context-estimate")'), null);
    assert.equal((await preferences()).followUpMode, 'queue');
    assert.ok(!(await saved('editor-second-chat')).messages.some(msg => msg.content === '后续动作留在第一个项目'));
    await openSettings();
    assert.equal(await page.evaluate(`document.querySelector(${json(followUp)})?.value`), 'queue');
    await click(usageToggle);
    await select(followUp, 'steer');
    await wait(async () => { const p = await preferences(); return p.showContextWindowUsage === true && p.followUpMode === 'steer'; }, 'Updated second project preferences read back');
    await closeSettings();
    await wait(async () => (await usage())?.includes('2%'), 'Second project capacity percent restored');
  });

  await check('second-project-honors-steering-as-the-default-follow-up', async () => {
    await page.command('Emulation.setFocusEmulationEnabled', { enabled: true });
    await submit('HOLD:STEERSECOND'); await waitHold('HOLD:STEERSECOND'); await pauseForAnswer('HOLD:STEERSECOND');
    await enter('第二项目当前轮次的引导', 0);
    await wait(() => page.evaluate('Boolean(document.querySelector(".steering-message-status[data-state=queued]"))'), 'Plain Enter now steers');
    assert.equal((await saved('editor-second-chat'))?.queuedMessages?.length ?? 0, 0);
    await skipQuestion();
    await settled();
  });
}

async function checkComposerLayout() {
  const setViewport = width => page.command('Emulation.setDeviceMetricsOverride', { width, height: 780, deviceScaleFactor: 1, mobile: false });
  const measure = () => page.evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
    const box = document.querySelector('.composer-box').getBoundingClientRect();
    const context = document.querySelector('.conversation-context summary');
    const controls = [...document.querySelectorAll('.composer-toolbar :is(button, select, summary)')].map(element => {
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return { label: element.getAttribute('aria-label'), ...rect.toJSON(), centerY: rect.y + rect.height / 2,
        reachable: element.contains(hit) };
    });
    resolve({ width: innerWidth, viewportHeight: innerHeight, box: box.toJSON(), controls,
      context: context && { text: context.innerText.trim(), ...context.getBoundingClientRect().toJSON() } });
  })))`);
  const assertLayout = (geometry, labels, singleRow) => {
    const actions = labels.map(label => geometry.controls.find(control => control.label === label));
    assert.ok(actions.every(Boolean), json(geometry));
    assert.ok(geometry.controls.every(control => control.reachable && control.width > 0 && control.height > 0 &&
      control.left >= geometry.box.left && control.right <= geometry.box.right + 1 && control.bottom <= geometry.viewportHeight), json(geometry));
    const centers = (singleRow ? geometry.controls : actions).map(control => control.centerY);
    assert.ok(Math.max(...centers) - Math.min(...centers) <= 2, json(geometry));
  };
  const running = ['让所选模型接续当前任务', '暂停任务', '加入待发送队列', '提交运行中补充', '停止生成'];

  await setViewport(1080);
  const screenshotWidth = 1080 + Math.round(676 - (await measure()).box.width);
  await setViewport(screenshotWidth);
  if (!contextIndicator) await check('composer-actions-share-a-row-at-reference-width', async () => {
    const idle = await measure();
    assert.ok(idle.controls.some(control => control.label === '回答深度'), json(idle));
    assert.ok(Math.abs(idle.box.width - 676) <= 2, json(idle));
    assertLayout(idle, ['发送消息'], true);
    await submit('HOLD:COMPOSER'); await waitHold('HOLD:COMPOSER');
    await input('w');
    const live = await measure();
    report.composerGeometry = { idle, live };
    const shot = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const clip = { x: Math.floor(live.box.left) - 4, y: Math.floor(live.box.top) - 30,
      width: Math.ceil(live.box.width) + 8, height: Math.ceil(live.box.height) + 34 };
    const crop = await page.command('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } });
    await fs.writeFile(path.join(output, 'composer-running.png'), Buffer.from(shot.data, 'base64'), { flag: 'wx' });
    await fs.writeFile(path.join(output, 'composer-detail.png'), Buffer.from(crop.data, 'base64'), { flag: 'wx' });
    assertLayout(live, running, true);
    await button('暂停任务');
    await wait(() => page.evaluate('Boolean(document.querySelector(".composer-toolbar [aria-label=恢复任务]"))'), 'Paused run is resumable');
    const paused = await measure();
    assertLayout(paused, running.map(label => label === '暂停任务' ? '恢复任务' : label), true);
    await button('恢复任务');
    await wait(() => page.evaluate('Boolean(document.querySelector(".composer-toolbar [aria-label=暂停任务]"))'), 'Run resumed');
    await button('停止生成'); await settled();
    assert.equal(await page.evaluate(`document.querySelector(${json(promptSelector)}).value`), 'w');
    return { idle, live, paused, draftRetained: true };
  });

  await check('context-percentage-is-above-the-composer-and-opens-by-keyboard', async () => {
    await switchChat('other-chat');
    const historical = await measure();
    assert.equal(historical.context?.text, '45%');
    assert.ok(historical.context.bottom <= historical.box.top, json(historical));
    assert.ok(historical.context.right <= historical.box.right + 1 && historical.box.right - historical.context.right <= 16, json(historical));
    await page.command('Emulation.setFocusEmulationEnabled', { enabled: true });
    await page.evaluate('document.querySelector(".conversation-context summary").focus()');
    const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
    await page.command('Input.dispatchKeyEvent', { ...enter, type: 'keyDown', text: '\r', unmodifiedText: '\r' });
    await page.command('Input.dispatchKeyEvent', { ...enter, type: 'keyUp' });
    assert.match(await page.evaluate('document.querySelector(".conversation-context[open] .context-estimate")?.innerText'), /28,800\s*\/\s*64,000 tokens/);
    assert.equal(await page.evaluate('document.querySelector(".context-budget-track")?.getAttribute("aria-valuenow")'), '45');
    assert.equal(await page.evaluate('document.activeElement?.matches(".conversation-context summary")'), true);
    await click('.conversation-context summary');
    await switchChat('queue-chat');
    const requestCount = report.requests.length;
    await submit('请只说明本轮的上下文用量。'); await settled();
    assert.equal(report.requests.length, requestCount + 1);
    const liveUsage = await measure();
    assert.match(liveUsage.context?.text, /^\d+%$/);
    assert.notEqual(liveUsage.context?.text, historical.context.text);
    return { historical, liveUsage, keyboard: true };
  });

  if (!contextIndicator) await check('narrow-and-wide-composer-keeps-run-actions-together-with-large-text', async () => {
    await page.evaluate('window.scodex.savePreferences({fontSize:20})');
    await quit(); await launch();
    await submit('HOLD:NARROWCOMPOSER'); await waitHold('HOLD:NARROWCOMPOSER');
    await input('可编辑的补充');
    const layouts = [];
    for (const width of [600, 1080, 1280]) {
      await setViewport(width);
      const geometry = await measure();
      assertLayout(geometry, running, width === 1280);
      layouts.push(geometry);
    }
    await button('停止生成'); await settled();
    return layouts;
  });
}

async function main() {
  try {
    await setup(); await check('packaged-exe-and-isolated-profile', launch);
    await page.evaluate('window.scodex.saveModelConnection(' + json(config) + ')'); await quit(); await launch();
    if (planOffice) {
      await checkOfficePlan();
      if (report.fixtureError) throw Error(report.fixtureError);
      report.status = 'passed';
      return;
    }
    if (editorSettings) {
      await checkEditorSettings();
      const hash = async file => crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
      report.executableSha256 = await hash(executable);
      report.asarSha256 = await hash(path.join(path.dirname(executable), 'resources/app.asar'));
      if (report.fixtureError) throw Error(report.fixtureError);
      report.status = '成功';
      return;
    }
    if (composerLayout) {
      await checkComposerLayout();
      report.status = 'passed';
      return;
    }
    if (['full', 'follow-up'].includes(scope)) {
    await check('queue-edit-sort-remove-fifo-background-and-draft', async () => {
      await submit('HOLD:FIFO'); await waitHold('HOLD:FIFO');
      await enqueue('队列第一条'); await enqueue('队列第二条'); await enqueue('待移除消息');
      const placed = await page.evaluate(`(() => {
        const queue = document.querySelector('.message-list .conversation-queue');
        const scroll = queue?.closest('.conversation-scroll');
        const latest = queue?.querySelector('li:last-child');
        return { row: latest?.querySelector('.conversation-queue-text')?.innerText.trim(), onScreen: Boolean(latest && latest.getBoundingClientRect().top < scroll.getBoundingClientRect().bottom) };
      })()`);
      assert.equal(placed.row, '待移除消息', 'Queued input should be visible inside the chat timeline');
      assert.equal(placed.onScreen, true);
      assert.equal(await page.evaluate(`document.activeElement?.matches(${json(promptSelector)})`), true);
      assert.equal(report.requests.some(item => item.prompt === '队列第一条'), false);
      await button('编辑待发送消息 1'); await input('队列第一条已修改', '[aria-label="编辑待发送消息"]');
      assert.equal(await page.evaluate('document.querySelector("[aria-label=继续发送队列]").disabled'), true);
      await button('保存待发送消息');
      await button('下移待发送消息 1'); await button('移除待发送消息 3');
      assert.deepEqual(await page.evaluate('[...document.querySelectorAll(".conversation-queue-text")].map(e=>e.textContent)'), ['队列第二条', '队列第一条已修改']);
      assert.ok(await page.evaluate('document.querySelector("[aria-label=继续发送队列]")!==null'));
      await button('继续发送队列'); await input('后续草稿必须保留');
      await switchChat('other-chat'); assert.equal(await page.evaluate('document.querySelector(".conversation-queue")'), null);
      await submit('独立聊天验收'); await settled(); release('HOLD:FIFO');
      await wait(async () => { const chat = await saved('queue-chat'); return chat?.messages.length === 6 && !chat.queuedMessages?.length && !chat.messages.at(-1).cancelled; }, 'Background queue finished');
      const chat = await saved('queue-chat'), other = await saved('other-chat');
      assert.deepEqual(chat.messages.filter(item => item.role === 'user').map(item => item.content), ['HOLD:FIFO', '队列第二条', '队列第一条已修改']);
      assert.equal(chat.draft, '后续草稿必须保留'); assert.equal(other.messages.length, 2);
      for (const request of report.requests.filter(item => item.prompt.startsWith('队列'))) assert.equal(json(request.history).includes('独立聊天验收'), false);
      assert.equal(json(report.requests.find(item => item.prompt === '独立聊天验收').history).includes('HOLD:FIFO'), false);
      await switchChat('queue-chat'); assert.equal(await page.evaluate(`document.querySelector(${json(promptSelector)}).value`), chat.draft); await input('');
      return { order: chat.messages.filter(item => item.role === 'user').map(item => item.content), draftRetained: true, backgroundCompleted: true, chatsIsolated: true };
    });
    await check('stop-pauses-pending-message-until-manual-resume', async () => {
      await submit('HOLD:STOP'); await waitHold('HOLD:STOP'); await enqueue('停止后待发送');
      await button('停止生成'); await settled(); const before = report.requests.length;
      await wait(async () => (await saved('queue-chat'))?.queuePaused === true, 'Stopped queue persisted');
      assert.equal(report.requests.length, before); assert.equal((await saved('queue-chat')).queuedMessages.length, 1);
      await button('继续发送队列'); await settled(); await wait(async () => !(await saved('queue-chat')).queuedMessages?.length, 'Manual queue consumed');
      assert.equal(report.requests.filter(item => item.prompt === '停止后待发送').length, 1);
      return { cancelled: true, pendingRetained: true, resumedOnce: true };
    });
    await check('model-failure-pauses-pending-message', async () => {
      await submit('HOLD:ERROR'); await waitHold('HOLD:ERROR'); await enqueue('错误后待发送'); release('HOLD:ERROR', true); await settled();
      await wait(async () => (await saved('queue-chat'))?.messages.at(-1).error, 'Failure persisted');
      assert.equal(report.requests.filter(item => item.prompt === '错误后待发送').length, 0);
      assert.equal((await saved('queue-chat')).queuedMessages.length, 1);
      await button('继续发送队列'); await settled(); await wait(async () => !(await saved('queue-chat')).queuedMessages?.length, 'Error queue resumed');
      return { errorVisible: true, pendingRetained: true, manualResume: true };
    });
    }
    if (['full', 'recovery', 'follow-up'].includes(scope)) {
    await check('dispatched-queue-error-restores-item', async () => {
      await submit('HOLD:QUEUEERROR'); await waitHold('HOLD:QUEUEERROR'); await enqueue('派发后错误恢复'); release('HOLD:QUEUEERROR');
      await wait(() => report.requests.some(item => item.prompt === '派发后错误恢复'), 'Queued item dispatched after completion');
      await wait(async () => { const chat = await saved('queue-chat'); return chat?.queuedMessages?.[0]?.text === '派发后错误恢复' && chat.messages.at(-1)?.error; }, 'Failed dispatched item restored');
      assert.equal(report.requests.filter(item => item.prompt === '派发后错误恢复').length, 1);
      assert.equal(await page.evaluate('document.querySelector(".message-list .conversation-queue-text")?.textContent'), '派发后错误恢复');
      assert.equal(await page.evaluate('[...document.querySelectorAll(".user-message-content")].filter(e => e.textContent === "派发后错误恢复").length'), 0);
      await button('继续发送队列'); await settled();
      await wait(async () => { const chat = await saved('queue-chat'); return !chat.queuedMessages?.length && chat.messages.at(-1)?.content?.includes('派发后错误恢复'); }, 'Restored error item resumed');
      assert.equal(report.requests.filter(item => item.prompt === '派发后错误恢复').length, 2);
      assert.equal(await page.evaluate('[...document.querySelectorAll(".user-message-content")].filter(e => e.textContent === "派发后错误恢复").length'), 1);
      assert.match(await page.evaluate('document.querySelector(".message-list .assistant-message:last-child").innerText'), /已收到：派发后错误恢复/);
      return { dispatched: true, errorRestoredToHead: true, manualResume: true, retriedOnce: true };
    });
    await check('dispatched-queue-cancel-restores-item', async () => {
      await submit('HOLD:QUEUECANCEL'); await waitHold('HOLD:QUEUECANCEL'); await enqueue('派发后取消恢复'); release('HOLD:QUEUECANCEL');
      await waitHold('QUEUE-CANCEL-ITEM'); await button('停止生成'); await settled();
      await wait(async () => { const chat = await saved('queue-chat'); return chat?.queuedMessages?.[0]?.text === '派发后取消恢复' && chat.messages.at(-1)?.cancelled; }, 'Cancelled dispatched item restored');
      await button('继续发送队列'); await settled();
      await wait(async () => { const chat = await saved('queue-chat'); return !chat.queuedMessages?.length && chat.messages.at(-1)?.content?.includes('派发后取消恢复'); }, 'Restored cancelled item resumed');
      assert.equal(report.requests.filter(item => item.prompt === '派发后取消恢复').length, 2);
      return { dispatched: true, cancelled: true, cancelRestoredToHead: true, manualResume: true };
    });
    }
    if (scope === 'full' || scope === 'remaining') {
    await check('restart-keeps-paused-queue-and-fork-excludes-it', async () => {
      if (scope === 'remaining') { await submit('重开前保留的已完成回答'); await settled(); }
      await submit('HOLD:RESTART'); await waitHold('HOLD:RESTART'); await enqueue('重开后待发送'); await input('重开保留草稿');
      await wait(async () => (await saved('queue-chat'))?.queuedMessages?.length === 1 && (await saved('queue-chat')).draft === '重开保留草稿', 'Queue durable before restart');
      await interruptTestProcess(); const before = report.requests.length; await launch();
      assert.equal(report.requests.length, before); await settled();
      assert.equal((await saved('queue-chat')).queuePaused, true); assert.ok(await page.evaluate('Boolean(document.querySelector("[aria-label=继续发送队列]"))'));
      await click('[aria-label="从此回答分支到新聊天"]');
      const forkId = await wait(() => page.evaluate('document.querySelector("[data-chat-id][aria-current=true]")?.dataset.chatId!=="queue-chat"&&document.querySelector("[data-chat-id][aria-current=true]")?.dataset.chatId'), 'Fork active');
      await wait(async () => Boolean(await saved(forkId)), 'Fork persisted');
      assert.equal((await saved(forkId)).queuedMessages, undefined); assert.equal((await saved('queue-chat')).queuedMessages.length, 1);
      await switchChat('queue-chat'); await button('继续发送队列'); await settled();
      await wait(async () => !(await saved('queue-chat')).queuedMessages?.length, 'Reopened queue resumed');
      assert.equal((await saved('queue-chat')).draft, '重开保留草稿'); await input('');
      return { processRestarted: true, noAutomaticRequest: true, forkId, sourcePendingRetained: true, manualResume: true, draftRetained: true };
    });
    await check('project-scope-change-refuses-queued-execution', async () => {
      await switchChat('scope-chat'); const before = report.requests.length; await button('继续发送队列');
      await wait(() => page.evaluate('document.body.innerText.includes("工作项目已变化")'), 'Project mismatch notice');
      assert.equal(report.requests.length, before); assert.equal((await saved('scope-chat')).queuedMessages.length, 1);
      return { wrongProjectRefused: true, messageRetained: true, requestsAdded: 0 };
    });
    }
    if (['full', 'remaining', 'final', 'follow-up'].includes(scope)) {
    await check('existing-live-steering-and-new-queue-share-history', async () => {
      await switchChat('other-chat'); await submit('HOLD:STEER'); await waitHold('HOLD:STEER'); await enqueue('引导后排队消息');
      await pauseForAnswer('HOLD:STEER');
      const before = report.requests.length;
      await input('运行中补充验收'); await button('提交运行中补充');
      await wait(() => page.evaluate('Boolean(document.querySelector(".steering-message-status[data-state=queued]"))'), 'Steering queued while the model waits');
      assert.equal(report.requests.length, before);
      const placement = await page.evaluate(`(() => {
        const bubble = document.querySelector('.steering-message-status[data-state=queued]')?.closest('.user-message');
        const viewport = bubble?.closest('.conversation-scroll')?.getBoundingClientRect();
        const body = bubble?.querySelector('.user-message-content');
        const bounds = body?.getBoundingClientRect();
        return body && { text: body.innerText, top: bounds.top, bottom: bounds.bottom, viewportTop: viewport.top, viewportBottom: viewport.bottom };
      })()`);
      report.steeringPlacement = placement;
      assert.equal(placement?.text, '运行中补充验收');
      assert.ok(placement.top >= placement.viewportTop - 1 && placement.bottom <= placement.viewportBottom + 1, json(placement));
      if (scope === 'follow-up') {
        const capture = await page.command('Page.captureScreenshot', { format: 'png', fromSurface: true });
        await fs.writeFile(path.join(output, 'queued-and-steering.png'), Buffer.from(capture.data, 'base64'), { flag: 'wx' });
      }
      await skipQuestion();
      await wait(async () => (await saved('other-chat'))?.messages.at(-1)?.content.includes('引导后排队消息'), 'Queue after live steering');
      const request = report.requests.find(item => item.prompt === '引导后排队消息');
      assert.ok(json(request.history).includes('运行中补充验收'));
      assert.equal((await saved('other-chat')).messages.find(item => item.steering)?.steering.status, 'accepted'); await settled();
      assert.equal(await page.evaluate('document.querySelector(".steering-message-status[data-state=accepted]")?.innerText'), '运行中补充 · 模型已接收');
      assert.ok(await page.evaluate('[...document.querySelectorAll(".assistant-message")].some(e => e.innerText.includes("已收到：") && e.innerText.includes("运行中补充验收"))'));
      return { steeringPreserved: true, steeringVisible: true, modelRepliedToSteering: true, queuedRoundUsesSteeredHistory: true };
    });
    }
    if (scope === 'follow-up') await check('unused-steering-becomes-one-queued-message', async () => {
      await submit('HOLD:STEERSTOP'); await waitHold('HOLD:STEERSTOP'); await pauseForAnswer('HOLD:STEERSTOP');
      const text = '这条内容要保留在待发送队列。';
      await input(text); await button('提交运行中补充');
      await wait(() => page.evaluate('Boolean(document.querySelector(".steering-message-status[data-state=queued]"))'), 'Supplement ready before cancellation');
      await button('停止生成'); await settled();
      await wait(async () => (await saved('other-chat')).queuedMessages?.[0]?.text === text, 'Supplement moved to the persisted queue');
      await wait(() => page.evaluate('document.querySelector(".message-list .conversation-queue-text")?.textContent'), 'Rescheduled supplement appears in the timeline');
      const pending = await page.evaluate(`(() => ({
        present: document.querySelector('.message-list .conversation-queue-text')?.textContent,
        duplicate: [...document.querySelectorAll('.user-message-content')].some(e => e.textContent === ${json(text)}),
        status: document.querySelector('.conversation-queue-heading [role=status]')?.textContent
      }))()`);
      assert.deepEqual(pending, { present: text, duplicate: false, status: '已暂停' });
      const before = report.requests.length;
      await button('继续发送队列'); await settled();
      await wait(async () => (await saved('other-chat')).messages.at(-1)?.content?.includes(text), 'Model replied after resuming the supplement');
      assert.equal(report.requests.length, before + 1);
      assert.equal(await page.evaluate(`[...document.querySelectorAll('.user-message-content')].filter(e => e.textContent === ${json(text)}).length`), 1);
      return { pausedQueue: true, noDuplicate: true, repliedAfterResume: true };
    });
    if (['full', 'remaining', 'final'].includes(scope)) {
    await check('plan-read-only-draft-guard-and-current-model-execution', async () => {
      await switchChat('plan-chat'); await button('添加工具和上下文'); await textButton('.composer-menu-item', '计划模式');
      await submit('先规划写入验收文件'); await settled();
      await wait(async () => (await saved('plan-chat'))?.messages.length === 2, 'Plan saved');
      const originalPlan = (await saved('plan-chat')).messages[1].content;
      assert.equal(await fs.access(path.join(workspace, 'plan-result.txt')).then(() => true, () => false), false);
      const before = report.requests.length;
      await input('不应被覆盖的草稿'); await button('按此计划执行');
      await wait(() => page.evaluate('document.body.innerText.includes("请先处理当前草稿或附件")'), 'Draft guard');
      assert.equal(report.requests.length, before); assert.equal(await page.evaluate(`document.querySelector(${json(promptSelector)}).value`), '不应被覆盖的草稿');
      const contextAccess = async (value) => {
        await button('设置');
        await textButton('.settings-category', '常规');
        await select('[aria-label="本机上下文"]', value);
        await click('.app-shell > .activity-rail [aria-label="主页"]');
        await switchChat('plan-chat');
      };
      await input(''); await contextAccess('chat-only');
      await wait(() => page.evaluate('document.querySelector("[aria-label=按此计划执行]")?.disabled'), 'Plan execution permission guard');
      await contextAccess('manual');
      await select('[aria-label="选择执行模型"]', 'subagent'); await button('按此计划执行'); await settled();
      await wait(async () => (await saved('plan-chat'))?.messages.length === 4 && (await saved('plan-chat')).messages.at(-1).content.includes('已按计划'), 'Execution persisted');
      const chat = await saved('plan-chat');
      assert.equal(chat.messages[1].content, originalPlan); assert.equal(chat.messages[2].mode, 'code'); assert.equal(chat.messages[2].modelMode, 'subagent');
      assert.equal(await fs.readFile(path.join(workspace, 'plan-result.txt'), 'utf8'), '计划执行成功\n');
      const succeeded = chat.messages[3].operations.filter(item => item.status === 'succeeded').map(item => item.name);
      assert.ok(succeeded.includes('confirm_implementation'));
      assert.deepEqual(succeeded.filter(name => /^(?:read|write|edit)_file|^run_command$/.test(name)), ['write_file', 'read_file']);
      assert.equal(await page.evaluate('Boolean(document.querySelector("[aria-label=按此计划执行]"))'), false);
      report.planFileSha256 = crypto.createHash('sha256').update(await fs.readFile(path.join(workspace, 'plan-result.txt'))).digest('hex');
      return { planReadOnly: true, draftGuard: true, permissionGuard: true, sameChat: chat.id, selectedModel: chat.messages[2].model, planRetained: true, actualWriteAndRead: true };
    });
    }
    if (!['storage', 'recovery'].includes(scope)) {
    await check('queue-layout-narrow-desktop-large-font-and-keyboard', async () => {
      await switchChat('plan-chat');
      await submit('HOLD:LAYOUT'); await waitHold('HOLD:LAYOUT');
      await enqueue('需要保留的后续工作：' + '核对当前项目和已有结果'.repeat(16)); await enqueue('第二项工作等待手动继续。');
      await button('暂停发送队列'); release('HOLD:LAYOUT'); await settled();
      if (scope !== 'layout') await page.evaluate('window.scodex.savePreferences({fontSize:20})');
      await wait(async () => (await saved('plan-chat'))?.queuedMessages?.length === 2, 'Layout queue persisted');
      await quit(); await launch();
      const layouts = [];
      for (const [width, height] of [[600, 780], [1064, 660], [1080, 700], [1280, 780]]) {
        await page.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        const geometry = await page.evaluate(`(async () => {
          const paint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          await paint();
          const queue = document.querySelector('.conversation-queue');
          const scroll = queue.closest('.conversation-scroll');
          const composer = document.querySelector('.composer-area');
          const bounds = element => element.getBoundingClientRect().toJSON();
          const name = element => element.getAttribute('aria-label') || element.textContent.trim();
          const queueButtons = [...queue.querySelectorAll('button')];
          const composerControls = [...composer.querySelectorAll('.composer-submit :is(select, button)')];
          const reachable = [];
          for (const button of queueButtons) {
            button.scrollIntoView({ block: 'center', inline: 'nearest' });
            await paint();
            const rect = bounds(button);
            const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
            reachable.push({ name: name(button), reachable: button.contains(hit),
              hit: hit?.closest('button')?.getAttribute('aria-label') || hit?.tagName, ...rect });
          }
          scroll.scrollTop = scroll.scrollHeight;
          await paint();
          return { viewport: innerWidth, queue: bounds(queue), scroll: bounds(scroll), composer: bounds(composer),
            font: parseFloat(getComputedStyle(queue).fontSize), pageWidth: document.documentElement.scrollWidth,
            scrollOverflow: scroll.scrollWidth > scroll.clientWidth, reachable,
            controls: [...queueButtons, ...composerControls].map(control => ({ name: name(control), ...bounds(control) })),
          };
        })()`);
        layouts.push(geometry);
        report.layoutMetrics = layouts;
        assert.ok(geometry.queue.width > 0 && geometry.queue.height > 0);
        assert.equal(geometry.viewport, width);
        assert.ok(geometry.pageWidth <= width && !geometry.scrollOverflow, json(geometry));
        assert.ok(geometry.font >= 17, json(geometry));
        assert.ok(geometry.scroll.bottom <= geometry.composer.top + 1, json(geometry));
        assert.ok(geometry.queue.right <= geometry.scroll.right && geometry.queue.bottom <= geometry.scroll.bottom + 1, json(geometry));
        for (const control of geometry.reachable) assert.equal(control.reachable, true, json(control));
        for (const control of geometry.controls) assert.ok(control.width > 0 && control.height > 0 && control.x >= 0 && control.right <= width + 1 && control.bottom <= height, json(control));
        for (const [index, control] of geometry.controls.entries()) for (const other of geometry.controls.slice(index + 1)) assert.ok(Math.min(control.right, other.right) - Math.max(control.x, other.x) <= 1 || Math.min(control.bottom, other.bottom) - Math.max(control.y, other.y) <= 1, 'Controls overlap: ' + json([control, other]));
      }
      await persist();
      await button('编辑待发送消息 1'); await input('键盘保存后的消息', '[aria-label="编辑待发送消息"]');
      await page.evaluate('document.querySelector("[aria-label=保存待发送消息]").focus()');
      report.keyboardFocus = await page.evaluate('({label:document.activeElement?.getAttribute("aria-label"),disabled:document.activeElement?.disabled,value:document.querySelector("[aria-label=编辑待发送消息]")?.value})'); await persist();
      assert.equal(report.keyboardFocus.label, '保存待发送消息'); assert.equal(report.keyboardFocus.disabled, false);
      await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', unmodifiedText: '\r', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
      await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
      await wait(() => page.evaluate('document.querySelector(".conversation-queue-text")?.textContent==="键盘保存后的消息"'), 'Keyboard saves queue edit');
      const shot = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); report.screenshot = path.join(output, 'conversation-workflow-final.png'); await fs.writeFile(report.screenshot, Buffer.from(shot.data, 'base64'));
      return { layouts, keyboardSave: true, screenshot: report.screenshot };
    });
    }
    if (scope === 'storage') await check('queued-history-save-with-preference-update-and-reopen', async () => {
      await switchChat('plan-chat'); await submit('HOLD:STORAGE'); await waitHold('HOLD:STORAGE');
      const first = '需要保留的后续工作：' + '核对当前项目和已有结果'.repeat(16);
      await enqueue(first); await enqueue('第二项工作等待手动继续。');
      await button('暂停发送队列'); release('HOLD:STORAGE'); await settled();
      await page.evaluate('window.scodex.savePreferences({fontSize:20})');
      await wait(async () => (await saved('plan-chat'))?.queuedMessages?.length === 2, 'Queued messages saved with preference update');
      const notices = await page.evaluate('window.__workflowNotices'); assert.equal(notices.some(text => /保存.*失败|写入.*失败|EPERM|EBUSY|ENOENT/i.test(text)), false, json(notices));
      await quit(); const before = report.requests.length; await launch();
      assert.equal(report.requests.length, before); assert.equal((await saved('plan-chat')).queuePaused, true);
      await button('继续发送队列'); await settled();
      await wait(async () => { const chat = await saved('plan-chat'); return !chat.queuedMessages?.length && chat.messages.length === 6 && !chat.messages.at(-1).cancelled; }, 'Queue resumes after preference update');
      assert.deepEqual((await saved('plan-chat')).messages.filter(item => item.role === 'user').map(item => item.content), ['HOLD:STORAGE', first, '第二项工作等待手动继续。']);
      return { preferenceSaved: true, queuedMessagesPersisted: 2, processRestarted: true, noAutomaticRequest: true, resumedInOrder: true, notices };
    });
    if (scope === 'full' || scope === 'recovery') await check('queue-capacity-reserves-active-item-and-persists-recovery', async () => {
      await switchChat('other-chat'); await submit('HOLD:CAPSTART'); await waitHold('HOLD:CAPSTART');
      await enqueue('HOLD:CAPACTIVE'); release('HOLD:CAPSTART'); await waitHold('HOLD:CAPACTIVE');
      const pending = Array.from({ length: 19 }, (_, index) => '容量待发送-' + (index + 1));
      for (const text of pending) await enqueue(text);
      await input('满额时保留的草稿'); await button('加入待发送队列');
      await wait(() => page.evaluate('document.querySelector(".toast")?.innerText.includes("20 条")'), 'Active queue item reserves recovery capacity');
      assert.equal(await page.evaluate(`document.querySelector(${json(promptSelector)}).value`), '满额时保留的草稿');
      assert.equal(await page.evaluate('document.querySelectorAll(".conversation-queue-text").length'), 19);
      release('HOLD:CAPACTIVE', true); await settled();
      const expected = ['HOLD:CAPACTIVE', ...pending];
      await wait(async () => { const chat = await saved('other-chat'); return chat.queuePaused && chat.queuedMessages?.length === 20 && Boolean(chat.messages.at(-1)?.error); }, 'All twenty queue items restored and saved');
      assert.deepEqual((await saved('other-chat')).queuedMessages.map(item => item.text), expected);
      const before = report.requests.length; await quit(); await launch(); await switchChat('other-chat');
      const reopened = await saved('other-chat');
      assert.equal(report.requests.length, before); assert.equal(reopened.queuePaused, true);
      assert.equal(reopened.draft, '满额时保留的草稿');
      assert.deepEqual(reopened.queuedMessages.map(item => item.text), expected);
      await page.command('Emulation.setDeviceMetricsOverride', { width: 1280, height: 780, deviceScaleFactor: 1, mobile: false });
      const shot = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      report.screenshot = path.join(output, 'queue-recovery-final.png'); await fs.writeFile(report.screenshot, Buffer.from(shot.data, 'base64'));
      return { overCapacityRefused: true, draftRetained: true, recovered: 20, tailRetained: true, restartedPaused: true, requestsAddedOnRestart: 0 };
    });
    if (report.fixtureError) throw Error(report.fixtureError);
    report.status = 'passed';
  } catch (error) {
    report.status = editorSettings ? '未测试' : 'failed'; process.exitCode = 1; console.error(stage, error);
    if (!editorSettings) {
      report.failedStage = stage; report.error = error.stack;
      if (page) report.failureState = await page.evaluate('({text:document.body.innerText.slice(-7000),active:document.querySelector("[data-chat-id][aria-current=true]")?.dataset.chatId,notices:window.__workflowNotices,focus:document.activeElement?.outerHTML})').catch(() => null);
      report.failureLibrary = await fs.readFile(path.join(profile, 'conversations.json'), 'utf8').then(JSON.parse).catch(() => null);
    }
  } finally {
    try {
      if (page && app && !exited()) {
        await page.evaluate('document.querySelector("[aria-label=停止生成]")?.click()');
        for (const [token, res] of holds) { holds.delete(token); if (!res.destroyed) finishModel(res, { content: '测试结束 ' + token }); }
        await settled();
      }
      await quit(); report.processExited = true;
    } catch (error) { report.status = editorSettings ? '未测试' : 'failed'; if (!editorSettings) report.exitError = error.message; process.exitCode = 1; if (app && !exited()) { await interruptTestProcess(); report.processExited = true; report.cleanupForced = true; } else if (exited()) report.processExited = true; }
    server?.closeAllConnections(); if (server) await new Promise(resolve => server.close(resolve));
    if (report.processExited) {
      const [actualFixture, actualTempRoot] = await Promise.all([fs.realpath(fixture), fs.realpath(tempRoot)]);
      assert.equal(path.dirname(actualFixture).toLowerCase(), actualTempRoot.toLowerCase());
      try { await fs.rm(actualFixture, { recursive: true }); report.cleanup = editorSettings ? '成功' : 'passed'; } catch (error) { report.cleanup = editorSettings ? '未测试' : 'failed'; if (!editorSettings) report.cleanupError = error.message; }
    }
    report.completedAt = new Date().toISOString();
    if (!editorSettings || report.status === '成功') await persist();
    console.log(json({ status: report.status, checks: report.checks, failedStage: report.failedStage, cleanup: report.cleanup }));
  }
}
main();
