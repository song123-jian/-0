const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..'), version = process.env.SCODEX_COLLAB_VERSION || '1.3.21';
const output = path.resolve(process.env.SCODEX_COLLAB_OUTPUT || path.join(root, 'release/task-collaboration-20261031/candidate-ui'));
const executable = path.resolve(process.env.SCODEX_COLLAB_EXE || path.join(root, 'release/task-collaboration-20261031/candidate/Scodex-Workbench-1.3.21-x64.exe'));
const resume = process.env.SCODEX_COLLAB_FIXTURE;
const temporary = resume || path.join(os.tmpdir(), 'scodex-collaboration-' + crypto.randomUUID());
const profile = path.join(temporary, 'profile'), home = path.join(temporary, 'scodex'), projectA = path.join(temporary, 'project-A'), projectB = path.join(temporary, 'project-B');
const reportPath = path.join(output, 'task-collaboration-ui-verification.json');
const report = { status: 'running', version, executable, fixtureDirectory: temporary, checks: [], ids: {}, environment: { platform: os.platform(), release: os.release(), node: process.version }, limitations: ['Deterministic loopback model replaces the external model only. Actual Windows EXE, React, IPC, project settings, files and persistence are exercised.', 'CDP renderer input and screenshot do not cover native Windows mouse input or native layers. Background scheduler registration remains blocked by existing Windows permissions.'] };
let child, socket, cdp, server; const children = [], requests = [], streams = new Map();
const json = JSON.stringify;
const pause = ms => new Promise(r => setTimeout(r, ms));
async function wait(fn, label, ms = 25000) { const end = Date.now() + ms; let last; while (Date.now() < end) { try { const r = await fn(); if (r) return r; } catch (e) { last = e; } await pause(100); } throw Error(label + (last ? ': ' + last.message : '')); }
function connect(ws) { let id = 0; const pending = new Map(); ws.addEventListener('message', ({ data }) => { const m = JSON.parse(data), p = pending.get(m.id); if (!p) return; pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(Error(m.error.message)) : p.resolve(m.result); }); return {
  command(method, params = {}) { return new Promise((resolve, reject) => { const n = ++id, timer = setTimeout(() => { pending.delete(n); reject(Error('CDP timeout ' + method)); }, 25000); pending.set(n, { resolve, reject, timer }); ws.send(json({ id: n, method, params })); }); },
  async evaluate(expression) { const r = await this.command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; },
}; }
async function check(name, fn) { if (report.checks.some(c => c.name === name && c.status === 'passed')) return; const evidence = await fn(); report.checks.push({ name, status: 'passed', evidence }); console.log('PASS ' + name); await fs.writeFile(reportPath, json(report, null, 2)); }
const state = () => cdp.evaluate('window.scodex.getAppState()');
const rows = () => cdp.evaluate('[...document.querySelectorAll(".chat-run-row")].map(e=>e.dataset.runChat)');
async function saved(id, predicate = () => true) { return wait(async () => { const c = (await state()).library.conversations.find(c => c.id === id); return c && predicate(c) && c; }, 'Saved chat ' + id); }
async function click(label) { await wait(() => cdp.evaluate(`(()=>{const e=document.querySelector('[aria-label=${json(label)}]');if(!e||e.disabled)return false;e.click();return true})()`), label); }
async function textClick(selector, text) { await wait(() => cdp.evaluate(`(()=>{const e=[...document.querySelectorAll(${json(selector)})].find(e=>e.textContent.trim()===${json(text)});if(!e||e.disabled)return false;e.click();return true})()`), text); }
async function insert(selector, value) { await cdp.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e)throw Error('Missing input');e.focus();Object.getOwnPropertyDescriptor(e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${json(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`); }
async function key(key, code, modifiers = 0) { const p = { key, code, modifiers, windowsVirtualKeyCode: key === 'Escape' ? 27 : key.toUpperCase().charCodeAt(0) }; await cdp.command('Input.dispatchKeyEvent', { ...p, type: 'keyDown' }); await cdp.command('Input.dispatchKeyEvent', { ...p, type: 'keyUp' }); }
async function ready() { await wait(() => cdp.evaluate('Boolean(window.scodex&&document.querySelector("[aria-label=输入工作内容]"))'), 'Renderer ready'); }
async function saveReady() { await wait(() => cdp.evaluate('document.querySelector(".history-save-state")?.textContent==="已保存到本机"'), 'History save'); }
async function project(id) { await wait(() => cdp.evaluate(`(()=>{const e=document.querySelector('.project-item[data-project-id=${json(id)}]');if(!e)return false;e.click();return true})()`), 'Project'); await wait(async () => (await state()).activeProjectId === id, 'Project selection'); await ready(); }
async function chat(id) {
  await saveReady(); const s = await state(), c = s.library.conversations.find(c => c.id === id); assert.ok(c);
  if (c.projectId && c.projectId !== s.activeProjectId) await project(c.projectId);
  const selectors = [
    '.chat-run-row[data-run-chat=' + json(id) + '] .chat-run-open',
    'button[data-project-chat-id=' + json(id) + ']',
    'button[data-chat-id=' + json(id) + ']',
  ].join(', ');
  await wait(() => cdp.evaluate(`(() => {
    const button = [...document.querySelectorAll(${json(selectors)})].find(item => item.getClientRects().length);
    if (!button) return false;
    button.click();
    return true;
  })()`), 'Chat entry ' + id);
  await wait(async () => (await state()).library.activeId === id, 'Chat selection'); await ready();
}
async function create(text) {
  await saveReady();
  const before = await state();
  await click('新聊天');
  await wait(() => cdp.evaluate('Boolean(document.querySelector(".draft-home"))'), 'New chat draft');
  assert.equal((await state()).library.conversations.length, before.library.conversations.length);
  await submit(text);
  return wait(async () => {
    const { library } = await state();
    return library.conversations.find(chat => chat.id === library.activeId && chat.id !== before.library.activeId
      && chat.projectId === before.activeProjectId && chat.messages.some(message => message.role === 'user'
        && message.content === text && message.executionEnabled === true))?.id;
  }, 'New conversation saved in the selected project');
}
async function submit(text) {
  await ready();
  await cdp.evaluate('document.querySelector(\'[aria-label="输入工作内容"]\').focus()');
  await cdp.command('Input.insertText', { text });
  await click('发送消息');
}
const handoffPrompt = tag => '请将验收消息发送到项目 B 的目标任务。' + '\n' + tag;
async function finished(id) { await wait(async () => !(await rows()).includes(id), 'Task completion', 45000); await saveReady(); return saved(id, c => c.messages.at(-1)?.role === 'assistant' && !c.messages.at(-1).pending); }
async function stop(id) { await cdp.evaluate(`document.querySelector('.chat-run-row[data-run-chat=${json(id)}] .chat-run-stop').click()`); await wait(async () => !(await rows()).includes(id), 'Stopped task'); }
async function dialog(target) {
  await click('聊天选项');
  await textClick('.workspace-chat-header-menu button[data-action="chat-tools"]', '工作台工具');
  await textClick('.workspace-submenu[aria-label="工作台工具"] button[data-action="collaborate"]', '任务协作');
  await wait(() => cdp.evaluate('Boolean(document.querySelector(".task-collaboration-dialog[open]"))'), 'Collaboration dialog');
  if (target) await select(target);
}
async function select(id) { await cdp.evaluate(`(()=>{const e=document.querySelector('[aria-label=协作目标任务]');e.value=${json(id)};e.dispatchEvent(new Event('change',{bubbles:true}));})()`); await wait(() => cdp.evaluate(`document.querySelector('.collaboration-preview')?.textContent.includes(${json(id)})`), 'Target preview'); }
async function closeDialog() { await textClick('.task-collaboration-dialog button', '关闭'); await wait(() => cdp.evaluate('!document.querySelector(".task-collaboration-dialog")'), 'Dialog close'); }
async function handoff(text, execute = false) { await insert('[aria-label="任务交接内容"]', text); if (execute) await cdp.evaluate('document.querySelector(".task-collaboration-dialog input[type=checkbox]").click()'); await textClick('.task-collaboration-dialog button', '确认并发送交接'); }
function content(m) { return Array.isArray(m.content) ? m.content.filter(c => c.type === 'text').map(c => c.text).join('\n') : String(m.content || ''); }
function tool(name, args) { return { tool_calls: [{ id: 'call_' + crypto.randomBytes(6).toString('hex'), type: 'function', function: { name, arguments: json(args) } }] }; }
function respond(res, message) { res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' }); const delta = message.tool_calls ? { tool_calls: message.tool_calls.map((c,i) => ({ index: i, ...c })) } : { content: message.content }; res.end('data: ' + json({ choices: [{ delta }] }) + '\n\ndata: ' + json({ choices: [{ delta: {}, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n'); }
function end(tag) { const res = streams.get(tag); assert.ok(res, tag); if (!res.destroyed) res.end('data: ' + json({ choices: [{ delta: { content: '目标中文任务已完成。' } }] }) + '\n\ndata: [DONE]\n\n'); }
async function model(body, res) {
  const n = body.messages.findLastIndex(m => m.role === 'user'), prompt = content(body.messages[n]);
  const tag = /^TEST:[A-Z-]+$/m.exec(prompt)?.[0] || 'unknown';
  const completed = body.messages.slice(n + 1).filter(m => m.role === 'tool').map(m => JSON.parse(m.content)), step = completed.length;
  requests.push({ tag, step, tools: (body.tools || []).map(t => t.function.name), effort: body.reasoning_effort, completed });
  if (['TEST:DEFAULT', 'TEST:MODEL-HANDOFF', 'TEST:HOLD-ONE', 'TEST:HOLD-TWO', 'TEST:HOLD-THREE'].includes(tag)) { streams.set(tag, res); res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' }); res.write('data: ' + json({ choices: [{ delta: { content: '目标正在处理。' } }] }) + '\n\n'); return; }
  if (tag === 'TEST:EXECUTE') { respond(res, step ? { content: '真实目标项目文件：' + completed[0].content } : tool('read_file', { path: 'evidence.txt' })); return; }
  if (tag.startsWith('TEST:MODEL-') && tag !== 'TEST:MODEL-READ') {
    assert.ok(requests.at(-1).tools.includes('task_send'), 'An explicit handoff request must expose task_send.');
    if (!step) respond(res, tool('task_list', { query: '项目 B' }));
    else if (step === 1) respond(res, tool('task_read', { conversation_id: report.ids.target }));
    else if (step === 2) respond(res, tool('task_send', { conversation_id: report.ids.target, expected_stamp: completed[1].stamp, text: tag === 'TEST:MODEL-SEND' ? 'TEST:MODEL-HANDOFF' : tag + '-TARGET' }));
    else if (step === 3 && completed[2].submitted) respond(res, tool('task_wait', { conversation_id: report.ids.target, timeout_ms: 1000 }));
    else respond(res, { content: completed.at(-1).timedOut ? '目标仍在运行，尚未完成。' : '协作操作已核对。' });
    return;
  }
  if (tag === 'TEST:MODEL-READ') { respond(res, step === 0 ? tool('task_read', { conversation_id: report.ids.target }) : step === 1 ? tool('task_wait', { conversation_id: report.ids.target }) : { content: '读取与等待已得到结束结果。' }); return; }
  respond(res, { content: '可引用的中文结果，保留真实换行。\n第二行。' });
}
async function port() { const s = net.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; }
async function launch() {
  const p = await port(); child = spawn(executable, ['--remote-debugging-port=' + p, '--user-data-dir=' + profile, '--disable-gpu', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'], { cwd: output, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(temporary, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(temporary, 'agents') } }); children.push(child); let errors = ''; child.stderr.on('data', d => { errors = (errors + d).slice(-4000); });
  const t = await wait(async () => { if (child.exitCode !== null) throw Error('EXE exited: ' + errors); return (await fetch('http://127.0.0.1:' + p + '/json/list').then(r => r.json())).find(t => t.type === 'page' && t.url.startsWith('file:')); }, 'EXE startup', 45000);
  socket = new WebSocket(t.webSocketDebuggerUrl); await new Promise((resolve,reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); }); cdp = connect(socket); await ready(); await cdp.evaluate('document.title=' + json('Scodex ' + version + ' 协作验收（隔离配置）'));
}
async function quit() { await cdp.evaluate('window.scodex.quitApp()'); await wait(() => child.exitCode !== null, 'EXE quit'); socket.close(); }
async function main() {
  try {
    await fs.mkdir(output, { recursive: true }); report.executableSha256 = crypto.createHash('sha256').update(await fs.readFile(executable)).digest('hex');
    if (resume) { const old = JSON.parse(await fs.readFile(process.env.SCODEX_COLLAB_PRIOR_REPORT || reportPath, 'utf8')); assert.equal(old.fixtureDirectory, temporary); assert.equal(old.executableSha256, report.executableSha256); report.checks = old.checks.filter(c => c.status === 'passed').map(c => ({ ...c, reused: true })); report.ids = old.ids; report.priorFailures = [...(old.priorFailures || []), ...(old.error ? [{ error: old.error, at: old.finishedAt }] : [])]; }
    else { for (const p of [profile, home, projectA, path.join(projectB, '.scodex')]) await fs.mkdir(p, { recursive: true }); await fs.writeFile(path.join(projectA, 'evidence.txt'), '仅属于项目 A'); await fs.writeFile(path.join(projectB, 'evidence.txt'), '仅属于项目 B'); await fs.writeFile(path.join(projectB, 'pending.txt'), '未发送的附件正文'); await fs.writeFile(path.join(home, 'codex-settings.json'), json({ sandboxMode: 'workspace-write', approvalPolicy: 'on-request', networkAccess: true, allowLocalBinding: true, availableReasoningEfforts: ['low'], defaultReasoningEffort: 'low', workspaceDependencies: false })); await fs.writeFile(path.join(projectB, '.scodex/codex-settings.json'), json({ sandboxMode: 'workspace-write', approvalPolicy: 'on-request', networkAccess: true, allowLocalBinding: true, availableReasoningEfforts: ['medium'], defaultReasoningEffort: 'medium', workspaceDependencies: false })); await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: projectA, preferences: { browserPanelOpen: false, trayEnabled: false, fontFamily: 'Microsoft YaHei', fontSize: 16 } })); }
    server = http.createServer(async (req,res) => { try { let b = ''; for await (const d of req) b += d; await model(JSON.parse(b), res); } catch (e) { report.modelFixtureError = e.stack; if (!res.headersSent) res.writeHead(500); res.end(); } }); await new Promise(r => server.listen(0, '127.0.0.1', r));
    const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1';
    if (!resume) {
      const { capabilityKey } = require('../electron/model-capabilities.cjs');
      const model = capabilityKey(endpoint, 'fixture-collaboration');
      await fs.writeFile(path.join(profile, 'model-capabilities.json'), json({
        [model]: { supported: true, efforts: ['low', 'medium'], complete: true, source: 'metadata' }
      }), { flag: 'wx' });
    }
    await launch(); const initial = await state(); assert.equal(initial.version, version);
    await cdp.evaluate(`window.scodex.saveModelConnection({name:'协作协议验收',baseUrl:${json(endpoint)},model:'fixture-collaboration',models:['fixture-collaboration'],toolProtocol:'native',apiKey:'isolated-test-credential',
      multiModelEnabled:true,collaborationMode:'roles',subagentRouteEnabled:true,
      subagentModel:'fixture-collaboration',subagentCredentialMode:'main'}).then(()=>location.reload())`); await ready();
    await check('identity-and-cross-project-fixture', async () => { const a = (await state()).projects.find(p => path.resolve(p.path) === projectA); assert.ok(a); const b = await cdp.evaluate(`window.scodex.addProject({name:'项目 B',path:${json(projectB)}})`); report.ids.projectA = a.id; report.ids.projectB = b.activeProjectId; await cdp.command('Page.reload'); await ready(); report.ids.target = await create('TEST:SEED'); await finished(report.ids.target); await project(a.id); report.ids.source = await create('TEST:SOURCE'); await finished(report.ids.source); return { version, sourceProject: a.id, targetProject: report.ids.projectB, target: report.ids.target, source: report.ids.source }; });
    await chat(report.ids.source);
    await check('view-reference-and-modal-shortcuts', async () => { await dialog(report.ids.target); assert.match(await cdp.evaluate('document.querySelector(".collaboration-preview").innerText'), /可引用的中文结果/); await cdp.evaluate('document.querySelector(".task-collaboration-dialog h2").setAttribute("tabindex","-1");document.querySelector(".task-collaboration-dialog h2").focus()'); await key('n', 'KeyN', 2); await key('p', 'KeyP', 10); assert.equal((await state()).library.activeId, report.ids.source); assert.equal(await cdp.evaluate('Boolean(document.querySelector(".command-palette"))'), false); await textClick('.collaboration-preview button', '引用到当前草稿'); const c = await saved(report.ids.source, c => c.draft?.includes('第二行。')); assert.match(c.draft, /【引用任务/); await insert('[aria-label="输入工作内容"]', ''); await saved(report.ids.source, c => !c.draft); return { referencedTarget: report.ids.target, realNewline: c.draft.includes('\n第二行。'), shortcutsBlocked: true }; });
    await check('default-answer-only-and-live-receipt', async () => { await dialog(report.ids.target); await handoff('TEST:DEFAULT'); await wait(() => cdp.evaluate('Boolean(document.querySelector(".collaboration-receipt"))'), 'Submission receipt'); await wait(() => streams.has('TEST:DEFAULT'), 'Target request'); const r = requests.find(r => r.tag === 'TEST:DEFAULT'); assert.equal(r.effort, 'medium'); assert.deepEqual(r.tools, []); assert.match(await cdp.evaluate('document.querySelector(".collaboration-preview").innerText'), /运行中/); assert.equal((await saved(report.ids.target)).messages.find(message => message.content === 'TEST:SEED').executionEnabled, true); await closeDialog(); end('TEST:DEFAULT'); const c = await finished(report.ids.target); assert.equal(c.messages.at(-2).executionEnabled ?? false, false); assert.match(c.messages.at(-2).content, /来自“/); return { effort: r.effort, tools: r.tools, submittedBeforeComplete: true, executionPreferencePreserved: true }; });
    await check('explicit-target-tools-and-forwarding-protection', async () => { await dialog(report.ids.target); await handoff('TEST:EXECUTE', true); await wait(() => requests.some(r => r.tag === 'TEST:EXECUTE' && r.step === 1), 'Real target file read'); const c = await finished(report.ids.target), r = requests.find(r => r.tag === 'TEST:EXECUTE'); assert.equal(r.effort, 'medium'); assert.ok(r.tools.includes('read_file')); assert.ok(r.tools.includes('task_read')); assert.equal(r.tools.includes('task_send'), false); assert.match(c.messages.at(-1).content, /仅属于项目 B/); assert.equal(c.messages.at(-1).content.includes('仅属于项目 A'), false); await closeDialog(); return { targetProject: projectB, read: 'evidence.txt', receivedToolSend: false, output: c.messages.at(-1).content }; });
    await check('draft-and-background-attachment-protection', async () => { const before = (await saved(report.ids.target)).messages.length; await chat(report.ids.target); await insert('[aria-label="输入工作内容"]', '必须保留的目标草稿'); await saved(report.ids.target, c => c.draft); await chat(report.ids.source); await dialog(report.ids.target); assert.match(await cdp.evaluate('document.querySelector(".task-collaboration-dialog").innerText'), /目标有未发送草稿/); await closeDialog(); await chat(report.ids.target); await insert('[aria-label="输入工作内容"]', ''); await saved(report.ids.target, c => !c.draft); const { root: doc } = await cdp.command('DOM.getDocument'); const { nodeId } = await cdp.command('DOM.querySelector', { nodeId: doc.nodeId, selector: '[aria-label="选择聊天附件"]' }); await cdp.command('DOM.setFileInputFiles', { nodeId, files: [path.join(projectB, 'pending.txt')] }); await wait(() => cdp.evaluate('Boolean(document.querySelector(".composer-attachment-disclosure"))&&!document.querySelector(".attachment-loading")'), 'Pending attachment'); await chat(report.ids.source); await dialog(report.ids.target); await handoff('TEST:ATTACHMENT-BLOCK'); await wait(() => cdp.evaluate('document.querySelector(".task-collaboration-dialog [role=alert]")?.textContent.includes("待发送附件")'), 'Attachment rejection'); assert.equal((await saved(report.ids.target)).messages.length, before); assert.equal(requests.some(r => r.tag === 'TEST:ATTACHMENT-BLOCK'), false); await closeDialog(); await chat(report.ids.target); await cdp.evaluate('document.querySelector(".composer-attachment-disclosure summary").click()'); await click('移除附件 pending.txt'); await chat(report.ids.source); return { draftPreserved: true, pendingAttachmentNotSent: true, messagesBefore: before }; });
    for (const [suffix, decision] of [['REJECT', '拒绝'], ['STALE', '允许本次交接'], ['STOP', null]]) await check('model-approval-' + suffix.toLowerCase(), async () => { const before = (await saved(report.ids.target)).messages.length; await chat(report.ids.source); await submit(handoffPrompt('TEST:MODEL-' + suffix)); await wait(() => cdp.evaluate('document.querySelector(".agent-approval strong")?.textContent==="发送任务交接"'), 'Handoff approval'); const approval = await cdp.evaluate('document.querySelector(".agent-approval").innerText'); assert.match(approval, /项目 B/); if (suffix === 'STALE') { await chat(report.ids.target); await insert('[aria-label="输入工作内容"]', '审批期间的新草稿'); await saved(report.ids.target, c => c.draft); await chat(report.ids.source); } if (decision) await textClick('.agent-approval-actions button', decision); else await stop(report.ids.source); const source = await finished(report.ids.source); assert.equal((await saved(report.ids.target)).messages.length, before); if (suffix === 'STALE') { assert.ok(source.messages.at(-1).operations.some(o => o.status === 'failed' && /已变化/.test(o.output))); await chat(report.ids.target); await insert('[aria-label="输入工作内容"]', ''); await saved(report.ids.target, c => !c.draft); await chat(report.ids.source); } return { targetUnchanged: true, approval: approval.slice(0, 500), cancelled: source.messages.at(-1).cancelled || false }; });
    await check('model-send-bounded-wait-and-independent-target', async () => { await submit(handoffPrompt('TEST:MODEL-SEND')); await wait(() => cdp.evaluate('Boolean(document.querySelector(".agent-approval"))'), 'Send approval'); await textClick('.agent-approval-actions button', '允许本次交接'); const source = await finished(report.ids.source); await wait(() => streams.has('TEST:MODEL-HANDOFF'), 'Independent target'); assert.match(source.messages.at(-1).content, /尚未完成/); assert.ok((await rows()).includes(report.ids.target)); const result = requests.find(r => r.tag === 'TEST:MODEL-SEND' && r.step === 4)?.completed.at(-1); assert.equal(result.timedOut, true); assert.equal(result.settled, false); end('TEST:MODEL-HANDOFF'); await finished(report.ids.target); await submit('TEST:MODEL-READ'); await finished(report.ids.source); const read = requests.find(r => r.tag === 'TEST:MODEL-READ' && r.step === 2)?.completed; assert.equal(read[1].settled, true); assert.equal(read[1].status, 'completed'); return { timedOut: result.timedOut, targetContinuedAfterSource: true, finalStatus: read[1].status }; });
    await check('three-task-cap-and-running-target', async () => { report.ids.holds = []; for (const name of ['ONE', 'TWO', 'THREE']) { const id = await create('TEST:HOLD-' + name); report.ids.holds.push(id); await wait(() => streams.has('TEST:HOLD-' + name), 'Held stream'); } await chat(report.ids.source); await dialog(report.ids.target); assert.match(await cdp.evaluate('document.querySelector(".task-collaboration-dialog").innerText'), /已有3个任务运行/); await select(report.ids.holds[0]); assert.match(await cdp.evaluate('document.querySelector(".task-collaboration-dialog").innerText'), /目标仍在运行/); await closeDialog(); for (const id of report.ids.holds) await stop(id); return { concurrent: 3, busyAndCapBlocked: true }; });
    await check('restart-persistence-and-two-viewports', async () => { await chat(report.ids.source); const before = (await state()).library.conversations.length; await quit(); assert.equal(child.exitCode, 0); await launch(); assert.equal((await state()).version, version); assert.equal((await state()).library.conversations.length, before); assert.equal((await rows()).length, 0); const disk = JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8')); assert.ok(disk.conversations.find(c => c.id === report.ids.target).messages.some(m => m.content.includes('【任务交接】'))); await chat(report.ids.source); await dialog(report.ids.target); const views = []; for (const [width,height] of [[1064,660],[1440,900]]) { await cdp.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }); await cdp.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))'); const geometry = await cdp.evaluate('(()=>{const d=document.querySelector(".task-collaboration-dialog"),r=d.getBoundingClientRect();return {width:innerWidth,height:innerHeight,left:r.left,right:r.right,top:r.top,bottom:r.bottom,clientWidth:d.clientWidth,scrollWidth:d.scrollWidth,font:getComputedStyle(d).fontFamily,modal:d.matches(":modal")}})()'); assert.ok(geometry.left >= 0 && geometry.right <= width && geometry.top >= 0 && geometry.bottom <= height); assert.ok(geometry.scrollWidth <= geometry.clientWidth + 1); assert.equal(geometry.modal, true); views.push(geometry); } const image = await cdp.command('Page.captureScreenshot', { format: 'png' }); await fs.writeFile(path.join(output, 'task-collaboration.png'), Buffer.from(image.data, 'base64')); await closeDialog(); return { storedChats: before, pendingAfterRestart: 0, views, screenshot: 'task-collaboration.png' }; });
    report.status = 'passed';
  } catch (error) { report.status = 'failed'; report.error = error.stack; console.error(error.stack); if (cdp) try { report.failureUI = await cdp.evaluate('({dialog:document.querySelector(".task-collaboration-dialog")?.innerText,main:document.querySelector("main")?.innerText?.slice(-2500),toast:document.querySelector(".toast")?.innerText})'); } catch {} }
  finally { if (cdp && child?.exitCode === null) try { await cdp.evaluate('document.querySelectorAll(".chat-run-stop").forEach(e=>e.click())'); for (const r of streams.values()) if (!r.writableEnded) r.end(); await wait(async () => (await rows()).length === 0, 'Cleanup task stop'); await quit(); } catch (e) { report.cleanupError = e.message; socket?.close(); } for (const r of streams.values()) if (!r.writableEnded) r.end(); if (server) { server.closeAllConnections(); await new Promise(r => server.close(r)); } report.requests = requests; report.ownedChildren = children.map(c => ({ pid: c.pid, exitCode: c.exitCode })); report.finishedAt = new Date().toISOString(); await fs.writeFile(reportPath, json(report, null, 2) + '\n'); console.log(json({ status: report.status, checks: report.checks.length, fixture: temporary, report: reportPath })); if (report.status !== 'passed') process.exitCode = 1; }
}
main();
