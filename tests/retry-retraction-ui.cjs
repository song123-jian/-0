// Actual Electron UI/IPC/history. Model responses use a gated loopback fixture.
const fs = require('node:fs/promises'), path = require('node:path'), crypto = require('node:crypto');
const http = require('node:http'), assert = require('node:assert/strict'), { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const root = path.resolve(__dirname, '..');
const output = path.resolve(process.env.SCODEX_RETRACTION_OUTPUT || path.join(root, 'release/retry-network-1.3.70/retraction-ui'));
const exe = process.env.SCODEX_RETRACTION_EXE || 'E:/GDP/Scodex/App/Scodex工作台.exe';
const fixture = path.join(output, 'fixture'), profile = path.join(fixture, 'profile'), home = path.join(fixture, 'home');
const json = JSON.stringify, report = { status: 'running', executable: exe, checks: [], requests: [], dialogs: [], limitations: ['Real application/UI/IPC/persistence; only model HTTP and credentials are loopback fixtures.'] };
let app, server, page, socket, detached, detachedSocket, response, stage = 'setup';
async function attach(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  ws.addEventListener('message', ({ data }) => { const event = JSON.parse(data); if (event.method === 'Page.javascriptDialogOpening') report.dialogs.push(event.params.message); });
  const client = connect(ws); await client.command('Page.enable'); return { ws, client };
}
async function click(surface, selector) {
  await wait(() => surface.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e||e.disabled)return false;e.click();return true})()`), 'Clickable ' + selector);
}
async function input(text) {
  await page.evaluate(`(()=>{const e=document.querySelector('[aria-label="输入工作内容"]');if(!e)throw Error('Composer missing');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${json(text)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
}
function answer(res, text) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end('data: ' + json({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
}
async function saved(id) { const lib = JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8')); return lib.conversations.find(c => c.id === id); }
function seed(id) {
  const now = new Date().toISOString();
  return { id, title: id, createdAt: now, updatedAt: now, mode: 'answer', modelMode: 'main', model: 'retry-model', messages: [
    { id: id + '-before-user', role: 'user', content: '更早的问题', model: 'retry-model' },
    { id: id + '-before-answer', role: 'assistant', content: '更早的答案' },
    { id: id + '-user', role: 'user', content: 'RETRY:' + id, model: 'retry-model', executionEnabled: false },
    { id: id + '-answer', role: 'assistant', content: '旧的失败答复', error: 'fetch failed', operations: [{ id: 'read', name: 'read_file', title: '读取文件', status: 'succeeded', detail: '已读取' }] },
    { id: id + '-later-user', role: 'user', content: '不应保留的后续问题', model: 'retry-model' },
    { id: id + '-later-answer', role: 'assistant', content: '不应保留的后续答案' },
  ] };
}
async function scenario(id, useDetached, selector) {
  stage = id; response = null;
  await click(page, '[data-chat-id=' + json(id) + ']');
  let surface = page;
  if (useDetached) {
    await page.evaluate('window.scodex.openWorkspaceWindow("chat",' + json(id) + ')');
    const target = await wait(async () => (await fetch('http://127.0.0.1:' + report.port + '/json/list').then(r => r.json())).find(t => t.url.includes('workspaceWindow=chat')), 'Detached window');
    ({ ws: detachedSocket, client: detached } = await attach(target)); surface = detached;
    await wait(() => surface.evaluate('Boolean(document.querySelector("[data-message-id]"))'), 'Detached messages');
  }
  await click(surface, selector.replaceAll('$id', id));
  await wait(() => response, 'New model request');
  const latest = report.requests.at(-1);
  assert.equal(latest.prompt, 'RETRY:' + id, 'Retry must reuse the original request rather than append continuation text');
  const visible = await page.evaluate('[...document.querySelectorAll("[data-message-id]")].map(e=>e.dataset.messageId)');
  for (const suffix of ['-user', '-answer', '-later-user', '-later-answer']) assert.ok(!visible.includes(id + suffix), 'Old messages must be retracted before a new answer');
  assert.ok(visible.includes(id + '-before-answer'), 'Earlier answer must remain');
  assert.equal(latest.containsRetracted, false, 'Retracted answer must not be sent as model history');
  answer(response, '重试后的新答案'); response = null;
  await wait(async () => { const c = await saved(id); return c.messages.at(-1)?.content === '重试后的新答案' && !c.messages.at(-1).pending; }, 'Retraction and new answer persisted');
  const c = await saved(id); assert.equal(c.messages.length, 4); assert.equal(report.dialogs.length, 0);
  report.checks.push({ name: id, status: 'passed', evidence: { oldMessagesRemovedBeforeReply: true, earlierMessagesRetained: true, persistedMessages: 4, noConfirmation: true } });
}
async function main() {
  await fs.mkdir(profile, { recursive: true }); await fs.mkdir(home, { recursive: true });
  await fs.writeFile(path.join(profile, 'settings.json'), json({ projects: [], activeProjectId: '', preferences: { contextAccess: 'chat-only', closeConfirmation: 'never', closeToTray: false } }));
  await fs.writeFile(path.join(profile, 'conversations.json'), json({ version: 2, activeId: 'main-user', conversations: ['main-user', 'main-answer', 'detached-answer'].map(seed) }));
  await fs.writeFile(path.join(home, 'codex-settings.json'), json({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, networkDomains: ['*'] }));
  server = http.createServer(async (req, res) => {
    let text = ''; for await (const part of req) text += part;
    const body = JSON.parse(text), prompt = body.messages.findLast(m => m.role === 'user')?.content;
    const hasSteering = json(body.messages).includes('STREAM:GUIDE');
    report.requests.push({ prompt, hasSteering, containsRetracted: json(body.messages).includes('旧的失败答复') || json(body.messages).includes('不应保留的后续') });
    if (hasSteering) answer(res, '已按运行中补充继续处理'); else response = res;
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  report.port = await freePort();
  app = spawn(exe, ['--remote-debugging-port=' + report.port, '--user-data-dir=' + profile, '--disable-gpu'], { windowsHide: true, stdio: 'ignore', env: { ...process.env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') } });
  const target = await wait(async () => (await fetch('http://127.0.0.1:' + report.port + '/json/list').then(r => r.json())).find(t => t.type === 'page' && t.url.startsWith('file:')), 'Actual EXE ready', 45000);
  ({ ws: socket, client: page } = await attach(target));
  await wait(() => page.evaluate('Boolean(document.querySelector("[data-message-id]"))'), 'History rendered');
  const state = await page.evaluate('window.scodex.getAppState()'); report.version = state.version; assert.equal(path.resolve(state.userDataPath), profile);
  await page.evaluate('window.scodex.saveModelConnection(' + json({ baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', model: 'retry-model', models: ['retry-model'], apiKey: 'retry-loopback-fixture', advisorEnabled: false, retryLimit: 0 }) + ')');
  await page.evaluate('window.dispatchEvent(new Event("focus"))');
  // Saving settings refreshes AppState through the real settings panel on restart.
  await page.evaluate('window.scodex.quitApp()'); await wait(() => app.exitCode !== null, 'Configuration restart'); socket.close();
  app = spawn(exe, ['--remote-debugging-port=' + report.port, '--user-data-dir=' + profile, '--disable-gpu'], { windowsHide: true, stdio: 'ignore', env: { ...process.env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') } });
  const next = await wait(async () => (await fetch('http://127.0.0.1:' + report.port + '/json/list').then(r => r.json())).find(t => t.type === 'page' && t.url.startsWith('file:')), 'Restarted EXE ready', 45000);
  ({ ws: socket, client: page } = await attach(next)); await wait(() => page.evaluate('Boolean(document.querySelector("[data-message-id]"))'), 'History ready');
  await scenario('main-user', false, '[data-message-id="$id-user"] [aria-label="重试此消息"]');
  await scenario('main-answer', false, '[data-message-id="$id-answer"] .retry-message');
  await scenario('detached-answer', true, '[data-message-id="$id-answer"] .retry-message');
  stage = 'branch-and-reply';
  await click(page, '[data-chat-id="main-user"]');
  const source = await saved('main-user'), sourceAnswer = source.messages.at(-1), beforeFork = report.requests.length;
  await click(page, '[data-message-id=' + json(sourceAnswer.id) + '] [aria-label="从此回答分支到新聊天"]');
  const branch = await wait(async () => { const state = await page.evaluate('window.scodex.getAppState()'); return state.library.conversations.find(chat => chat.id === state.library.activeId && chat.parentId === source.id); }, 'New branch active');
  assert.equal(branch.messages.length, source.messages.length);
  assert.equal(branch.messages.at(-1).content, sourceAnswer.content);
  assert.notEqual(branch.messages.at(-1).id, sourceAnswer.id);
  assert.ok(branch.messages.every(message => !message.pending && !message.fileChanges));
  assert.equal(report.requests.length, beforeFork);
  await wait(async () => Boolean(await saved(branch.id)), 'Branch persisted');
  report.checks.push({ name: 'branch-at-answer', status: 'passed', evidence: { parentId: source.id, prefixLength: branch.messages.length, noModelRequest: true, noOperationReplay: true } });

  const replyTarget = branch.messages.at(-1), beforeReply = report.requests.length;
  await click(page, '[data-message-id=' + json(replyTarget.id) + '] [aria-label="回复此消息"]');
  await wait(() => page.evaluate('window.scodex.getAppState().then(state=>state.library.conversations.find(chat=>chat.id===state.library.activeId)?.replyTo?.messageId===' + json(replyTarget.id) + ')'), 'Reply target selected');
  await input('回复目标验收'); await click(page, '[aria-label="发送消息"]');
  await wait(() => report.requests.length === beforeReply + 1 && response, 'Reply model request');
  assert.match(report.requests.at(-1).prompt, new RegExp('ID ' + replyTarget.id));
  assert.match(report.requests.at(-1).prompt, /重试后的新答案/);
  answer(response, '回复后的答案'); response = null;
  await wait(async () => (await saved(branch.id))?.messages.at(-1)?.content === '回复后的答案', 'Reply persisted');
  const replied = await saved(branch.id);
  assert.equal(replied.messages.at(-2).replyTo.messageId, replyTarget.id);
  assert.equal(replied.replyTo, undefined);
  report.checks.push({ name: 'reply-to-message', status: 'passed', evidence: { targetId: replyTarget.id, modelSawTarget: true, persisted: true } });

  stage = 'send-during-run';
  const beforeSteering = report.requests.length;
  await input('STREAM:START'); await click(page, '[aria-label="发送消息"]');
  await wait(() => report.requests.length === beforeSteering + 1 && response, 'Running model request');
  const held = response;
  await input('STREAM:GUIDE'); await click(page, '[aria-label="提交引导但不中断模型运行"]');
  await wait(() => page.evaluate('Boolean(document.querySelector(".steering-message-status[data-state=queued]"))'), 'Running supplement visible');
  assert.equal(report.requests.length, beforeSteering + 1);
  answer(held, '初始回答'); response = null;
  await wait(() => report.requests.length === beforeSteering + 2 && report.requests.at(-1).hasSteering, 'Steered model request');
  await wait(async () => (await saved(branch.id))?.messages.at(-1)?.content?.includes('已按运行中补充继续处理'), 'Steered answer persisted');
  const steered = await saved(branch.id);
  assert.equal(steered.messages.find(message => message.content === 'STREAM:GUIDE')?.steering?.status, 'accepted');
  assert.equal(steered.messages.at(-1).cancelled, undefined);
  report.checks.push({ name: 'send-during-run', status: 'passed', evidence: { originalRequestKeptRunning: true, supplementAccepted: true, modelSawSupplement: true } });
  report.status = 'passed';
}
main().catch(error => { report.status = 'failed'; report.failedStage = stage; report.error = error.message; process.exitCode = 1; }).finally(async () => {
  response?.destroy();
  try { if (app?.exitCode === null && page) { await page.evaluate('window.scodex.quitApp()'); await wait(() => app.exitCode !== null, 'Normal exit', 30000); } report.processExited = app?.exitCode !== null; } catch (e) { report.shutdownError = e.message; process.exitCode = 1; }
  detachedSocket?.close(); socket?.close(); server?.closeAllConnections(); if (server) await new Promise(resolve => server.close(resolve));
  if (report.processExited && path.dirname(fixture) === output) { await fs.rm(fixture, { recursive: true, force: true }); report.cleanup = 'passed'; }
  await fs.writeFile(path.join(output, 'retry-retraction-ui.json'), json(report, null, 2)); console.log(json(report));
});
