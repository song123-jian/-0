// Exercises the packaged application, its actual tools and history. Only the model is a loopback fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const root = path.resolve(__dirname, '..');
const version = require('../package.json').version;
const output = path.resolve(process.env.SCODEX_ACTIVITY_OUTPUT || path.join(root, 'release', 'candidate-ui'));
const executable = process.env.SCODEX_ACTIVITY_EXE || path.join(root, 'release/win-unpacked/Scodex工作台.exe');
const fixture = path.join(output, 'fixture-' + crypto.randomUUID());
const profile = path.join(fixture, 'profile');
const isolatedHome = path.join(fixture, 'home');
const agents = path.join(fixture, 'agents');
const composer = '[aria-label="输入工作内容"]';
const sendButton = '[aria-label="发送消息"]';
const stopButton = '[aria-label="停止生成"]';
const json = JSON.stringify;
const report = { status: 'running', version, executable, fixture, checks: [], limitation: 'Actual packaged Electron with an isolated profile and a loopback model fixture.' };
let app, page, socket, server, workspace, finishReply, port, requests = 0;
const css = id => '[data-message-id=' + json(id) + ']';
const state = () => page.evaluate('window.scodex.getAppState()');
const chat = async () => { const { library } = await state(); return library.conversations.find(item => item.id === library.activeId); };
const count = async () => (await chat())?.messages.length || 0;
const order = id => page.evaluate(`[...document.querySelectorAll(${json(css(id) + ' .assistant-transcript > :is(.assistant-message-content,[data-operation-name="run_command"],[data-operation-name="read_file"])')})].map(node=>node.dataset.operationName||node.innerText)`);
const latestId = selector => wait(() => page.evaluate(`document.querySelector(${json('.assistant-message:last-child ' + selector)})?.closest('[data-message-id]').dataset.messageId`), 'Latest assistant state');

async function activityFonts(target, id, expected) {
  const measured = await target.evaluate(`(() => {
    const message = document.querySelector(${json(css(id))});
    const font = node => node ? getComputedStyle(node).fontSize : null;
    const prose = font(message.querySelector('.assistant-message-content p'));
    const selectors = ['.message-progress-label', '.message-progress time', '.agent-operation > summary',
      '.agent-operation-title > span', '.agent-operation-title small', '.agent-command-line code',
      '.agent-operation-detail', '.agent-operation-path', '.agent-operation-output', '.agent-exit-code',
      '.agent-diff > .diff-line', '.agent-changes-summary > summary', '.agent-changes-summary li button'];
    const details = Object.fromEntries(selectors.map(selector => [selector,
      [...new Set([...message.querySelectorAll(selector)].map(font))]]));
    return { prose, details };
  })()`);
  assert.equal(measured.prose, `${expected}px`);
  assert.ok(Object.values(measured.details).every(sizes => sizes.length === 1 && sizes[0] === measured.prose), json(measured));
  return measured;
}
async function check(name, fn) {
  report.checks.push({ name, status: 'passed', evidence: await fn() });
  console.log('PASS ' + name);
}
async function click(selector) {
  await wait(() => page.evaluate(`(()=>{const node=document.querySelector(${json(selector)});if(!node||node.disabled)return false;node.click();return true})()`), 'Click ' + selector);
}
async function type(text) {
  await page.evaluate(`(()=>{const node=document.querySelector(${json(composer)});node.focus();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(node,${json(text)});node.dispatchEvent(new Event('input',{bubbles:true}));})()`);
}
async function enter(modifiers = 0) {
  const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers };
  await page.command('Input.dispatchKeyEvent', { ...key, type: 'keyDown', text: '\r' });
  await page.command('Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
}
async function send(prompt) {
  const before = await count();
  await type(prompt);
  await click(sendButton);
  return before;
}
async function done(before) {
  return wait(async () => {
    if (report.serverError) throw Error(report.serverError);
    const conversation = await chat(), message = conversation?.messages.at(-1);
    if (!message || conversation.messages.length <= before || message.role !== 'assistant') return false;
    const status = await page.evaluate(`document.querySelector(${json(css(message.id) + ' .message-progress')})?.dataset.state`);
    if (status === 'failed') throw Error(message.error);
    return status === 'complete' && message.content.trim() ? message : false;
  }, 'Answer and operations persisted', 30000);
}
async function launch() {
  port = await freePort();
  app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--disable-gpu'], {
    cwd: output, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, CATBEE_API_KEY: '', SCODEX_HOME: isolatedHome, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: agents },
  });
  let stderr = '';
  app.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
  const target = await wait(async () => {
    if (app.exitCode !== null) throw Error('EXE exit ' + app.exitCode);
    return (await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json()))
      .find(item => item.type === 'page' && item.url.startsWith('file:') && !item.url.includes('workspaceWindow='));
  }, 'Packaged startup', 30000).catch(error => {
    report.launchStderr = stderr.replace(/local-fixture/g, '[fixture credential]');
    throw error;
  });
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket);
  await wait(() => page.evaluate(`Boolean(window.scodex && document.querySelector(${json(composer)}))`), 'Renderer ready');
  assert.equal((await state()).version, version);
}
async function quit() {
  await page.evaluate('window.scodex.quitApp()');
  await wait(() => app.exitCode !== null, 'Normal exit', 20000);
  assert.equal(app.exitCode, 0);
  socket.close();
}
async function reload() {
  const origin = await page.evaluate('performance.timeOrigin');
  await page.command('Page.reload');
  await wait(() => page.evaluate(`performance.timeOrigin!==${origin} && Boolean(window.scodex && document.querySelector(${json(composer)}))`), 'Renderer reload');
}
function reply(res, content, call) {
  const delta = { ...(content ? { content } : {}) };
  if (call) delta.tool_calls = [{ index: 0, id: crypto.randomUUID(), type: 'function', function: { name: call.name, arguments: json(call.args) } }];
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end('data: ' + json({ choices: [{ delta, finish_reason: call ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
}
async function model(req, res) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  requests++;
  const body = JSON.parse(raw), at = body.messages.findLastIndex(message => message.role === 'user');
  const input = body.messages[at]?.content, prompt = typeof input === 'string' ? input : input?.find(part => part.type === 'text')?.text;
  const results = body.messages.slice(at + 1).filter(message => message.role === 'tool').map(message => JSON.parse(message.content));
  const step = results.length;
  const tool = (name, args, text) => reply(res, text, { name, args });
  if (prompt === '将这些历史资料合并为一份简短完整的接续摘要，只输出摘要。') {
    assert.ok(!body.tools?.length);
    return reply(res, '此前已验收聊天附件、工具和停止状态。');
  }
  if (prompt === '请运行示例命令，图片供参考，核对代码输出。') {
    assert.ok(input.some(part => part.type === 'image_url' && part.image_url.url.startsWith('data:image/jpeg;base64,')));
    assert.ok(!body.tools.some(item => item.function.name.startsWith('skill_')));
    if (!step) return tool('run_command', { command: "Write-Output 'compact-proof'" }, '我先运行一条命令。');
    assert.equal(results[0].ok, true);
    if (step === 1) return tool('read_file', { path: 'readme.txt' }, '命令输出已核对，接着读取样例文件。');
    assert.equal(results[1].ok, true);
    if (step === 2) return tool('write_file', { path: 'font-check.txt', expected_hash: 'new', content: '工具差异字号校验\n' });
    assert.equal(results[2].ok, true);
    finishReply = () => reply(res, '命令和文件检查已完成。');
    return;
  }
  if (prompt === 'ACTIVITY-SKILLS') {
    assert.match(body.messages[0].content, /DEFAULT-ACTIVITY-PRECONDITION/);
    if (!step) return tool('skill_search', { query: 'activity' });
    const found = name => results[0].entries.find(entry => entry.name === name)?.id;
    if (step <= 4) return tool('skill_open', { skill_id: found('activity-' + step) });
    if (step === 5) return tool('skill_open', { skill_id: found('activity-copy') });
    if (step === 6) { assert.equal(results[5].reused, true); return tool('skill_open', { skill_id: found('activity-1') }); }
    if (step === 7) { assert.equal(results[6].reused, true); return tool('skill_open', { skill_id: 'missing-activity-skill' }); }
    assert.equal(results[7].ok, false);
    finishReply = () => reply(res, '五个互补 Skill 已使用。');
    return;
  }
  if (prompt === 'ACTIVITY-STOP 代码') {
    assert.equal(step, 0);
    return tool('run_command', { command: 'Start-Sleep -Seconds 25' }, '开始执行前，先保留这段说明。');
  }
  if (prompt === 'ACTIVITY-APPROVAL 代码') {
    if (!step) return tool('read_file', { path: 'readme.txt' });
    if (step === 1) return tool('run_command', { command: "Write-Output 'approval-proof'" });
    assert.equal(results[1].ok, false);
    return reply(res, '审批已拒绝，命令没有执行。');
  }
  if (prompt === 'ACTIVITY-ERROR') {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(json({ error: { message: 'Fixture authentication failure' } }));
    return;
  }
  throw Error('Unexpected fixture prompt ' + String(prompt));
}
async function setup() {
  for (const dir of [output, profile, isolatedHome, agents, path.join(fixture, 'reference')]) await fs.mkdir(dir, { recursive: true });
  const skills = [['requirement-understanding', '前置需求', 'DEFAULT-ACTIVITY-PRECONDITION'],
    ...[1, 2, 3, 4].map(i => ['activity-' + i, 'activity distinct responsibility ' + i, 'ACTIVITY-GUIDANCE-' + i]),
    ['activity-copy', 'activity copied package', 'ACTIVITY-GUIDANCE-1']];
  for (const [name, description, body] of skills) {
    const dir = path.join(agents, 'skills', name);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n${body}`, { flag: 'wx' });
  }
  await fs.writeFile(path.join(profile, 'settings.json'), json({ projects: [], activeProjectId: '', preferences: {
    contextAccess: 'full', skillsEnabled: false, browserPanelOpen: false, trayEnabled: false, closeToTray: false, closeConfirmation: 'never', fontSize: 16,
  } }), { flag: 'wx' });
  await fs.writeFile(path.join(isolatedHome, 'codex-settings.json'), json({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true,
    networkDomains: ['*'], allowLocalBinding: true, workspaceDependencies: false, availableReasoningEfforts: ['low'], defaultReasoningEffort: 'low' }), { flag: 'wx' });
  server = http.createServer((req, res) => model(req, res).catch(error => { report.serverError = error.stack; if (!res.headersSent) res.writeHead(500); res.end(); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await launch();
  workspace = (await state()).workspaceRoot;
  assert.ok(path.resolve(workspace).startsWith(path.resolve(fixture) + path.sep));
  await fs.writeFile(path.join(workspace, 'readme.txt'), 'real-file-proof\n', { flag: 'wx' });
  await page.evaluate(`window.scodex.saveModelConnection(${json({ name: '聊天验收模型', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', model: 'fixture',
    models: ['fixture'], apiKey: 'local-fixture', retryLimit: 0, toolProtocol: 'native' })})`);
  await reload();
}
async function attachImage() {
  const file = path.join(fixture, '验收样图.png');
  const image = await page.evaluate(`(()=>{const c=document.createElement('canvas');c.width=160;c.height=104;const g=c.getContext('2d');
    g.fillStyle='#e3f1eb';g.fillRect(0,0,160,104);g.fillStyle='#176c5b';g.fillRect(14,16,132,22);g.fillRect(14,48,96,7);g.fillRect(14,65,112,7);g.fillRect(14,82,78,7);
    return c.toDataURL('image/png').split(',')[1]})()`);
  await fs.writeFile(file, Buffer.from(image, 'base64'), { flag: 'wx' });
  const { root: { nodeId: documentId } } = await page.command('DOM.getDocument');
  const { nodeId } = await page.command('DOM.querySelector', { nodeId: documentId, selector: '[aria-label="选择聊天图片"]' });
  await page.command('DOM.setFileInputFiles', { files: [file], nodeId });
  await wait(() => page.evaluate('Boolean(document.querySelector(".composer-image-preview-list img")?.naturalWidth)'), 'Attachment preview');
}

async function main() {
  await setup();
  const before = await count();
  let userId, assistantId, stoppedId, failedId;
  const liveOrder = ['我先运行一条命令。', 'run_command', '命令输出已核对，接着读取样例文件。', 'read_file'];
  const finalOrder = [...liveOrder, '命令和文件检查已完成。'];
  await check('attachment-preview-keyboard-and-alignment', async () => {
    await attachImage();
    await type('请运行示例命令，图片供参考，核对代码输出。');
    await page.evaluate(`document.querySelector(${json(composer)}).setSelectionRange(7,7)`);
    await enter(8); // Shift+Enter inserts a line break.
    assert.match(await page.evaluate(`document.querySelector(${json(composer)}).value`), /\n/);
    await page.evaluate(`document.querySelector(${json(composer)}).dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true}))`);
    assert.equal(requests, 0);
    await type('请运行示例命令，图片供参考，核对代码输出。');
    assert.equal((await state()).preferences.sendShortcut, 'enter');
    await enter();
    await wait(() => finishReply || (report.serverError && Promise.reject(Error(report.serverError))), 'Two tools ran and the final reply is held');
    const layout = await page.evaluate(`(()=>{const user=document.querySelector('.user-message-with-images'),bubble=user.querySelector('.user-message-content'),gallery=user.querySelector('.message-image-gallery');
      return {id:user.dataset.messageId,bubbleRight:bubble.getBoundingClientRect().right,listRight:user.closest('.message-list').getBoundingClientRect().right,
      imageRight:gallery.querySelector('.message-image-list button').getBoundingClientRect().right,
      imageOpen:gallery.open,imageAbove:Boolean(gallery.compareDocumentPosition(bubble)&Node.DOCUMENT_POSITION_FOLLOWING)}})()`);
    userId = layout.id;
    assert.ok(Math.abs(layout.listRight - layout.bubbleRight) < 2);
    assert.ok(Math.abs(layout.imageRight - layout.bubbleRight) <= 2, json(layout));
    assert.equal(layout.imageOpen, true);
    assert.equal(layout.imageAbove, true);
    return layout;
  });
  await check('tool-rows-interleave-and-expand-directly', async () => {
    assistantId = await latestId('.agent-operation.succeeded[data-operation-name="write_file"]');
    assert.deepEqual(await order(assistantId), liveOrder);
    const selector = css(assistantId), command = selector + ' [data-operation-name="run_command"]';
    const layout = await page.evaluate(`[...document.querySelectorAll(${json(selector + ' .agent-operation > summary')})].map(row=>row.getBoundingClientRect().height)`);
    assert.ok(layout.length > 0 && layout.every(height => height > 0 && height <= 30), json(layout));
    await click(command + ' > summary');
    assert.equal(await page.evaluate(`(()=>{const e=document.querySelector(${json(command + ' .agent-operation-output')});return e.getBoundingClientRect().height>0&&e.innerText.includes('compact-proof')})()`), true);
    assert.equal(await page.evaluate(`document.querySelector(${json(selector + ' [data-operation-name="read_file"]')}).open`), false);
    const fonts = await activityFonts(page, assistantId, 14);
    finishReply(); finishReply = null;
    await done(before);
    assert.deepEqual(await order(assistantId), finalOrder);
    assert.equal(await page.evaluate(`document.querySelector(${json(command)}).open`), true);
    await page.evaluate(`document.querySelector(${json(command + ' > summary')}).focus()`);
    await enter();
    await wait(() => page.evaluate(`!document.querySelector(${json(command)}).open`), 'Keyboard collapse');
    return { liveOrder, finalOrder, layout, fonts };
  });
  await page.evaluate('window.scodex.savePreferences({skillsEnabled:true})');
  await reload();
  const skillCount = await send('ACTIVITY-SKILLS');
  await wait(() => finishReply || (report.serverError && Promise.reject(Error(report.serverError))), 'Skills loaded and the final reply is held');
  await check('Skill-rows-and-tool-failure-remain-visible', async () => {
    const id = await latestId('.agent-operation.failed'), selector = css(id);
    const rows = await page.evaluate(`[...document.querySelectorAll(${json(selector + ' .agent-operation > summary')})].filter(e=>e.getBoundingClientRect().height>0).map(e=>e.innerText)`);
    for (const name of ['requirement-understanding', 'activity-1', 'activity-2', 'activity-3', 'activity-4']) assert.ok(rows.some(row => row.includes(name)), name);
    finishReply(); finishReply = null;
    const message = await done(skillCount);
    assert.equal(message.operations.filter(item => item.title === '使用 Skill').length, 5);
    assert.equal(message.operations.filter(item => item.title === '复用 Skill').length, 2);
    await click(selector + ' .agent-operation.failed > summary');
    assert.match(await page.evaluate(`document.querySelector(${json(selector + ' .agent-operation.failed .agent-operation-output')}).innerText`), /skill_search/);
    return { rows, failed: 1 };
  });
  await check('stop-keeps-streamed-text-and-cancels-active-row', async () => {
    await send('ACTIVITY-STOP 代码');
    stoppedId = await latestId('.agent-operation.running[data-operation-name="run_command"]');
    assert.deepEqual(await order(stoppedId), ['开始执行前，先保留这段说明。', 'run_command']);
    const controls = await page.evaluate(`(()=>{const stop=document.querySelector(${json(stopButton)});return {primary:stop===stop.parentElement.lastElementChild,queue:!!document.querySelector('.queue-send-button'),steering:!!document.querySelector('.steering-send-button')}})()`);
    assert.deepEqual(controls, { primary: true, queue: false, steering: false });
    await click(stopButton);
    await wait(() => page.evaluate(`Boolean(document.querySelector(${json(css(stoppedId) + ' .agent-operation.cancelled')}))&&Boolean(document.querySelector(${json(sendButton)}))`), 'Stop settles operation');
    assert.equal((await order(stoppedId))[0], '开始执行前，先保留这段说明。');
    return { textPreserved: true, cancelledOperation: true, sendRestored: true };
  });
  await check('service-failure-is-inline-and-offers-retry', async () => {
    await send('ACTIVITY-ERROR');
    failedId = await latestId('.message-progress[data-state="failed"]');
    const result = await page.evaluate(`(()=>{const e=document.querySelector(${json(css(failedId))});return {error:e.querySelector('.message-error').innerText,canRetry:!e.querySelector('.retry-message').disabled}})()`);
    assert.ok(result.error.trim());
    assert.equal(result.canRetry, true);
    return result;
  });
  await page.evaluate('window.scodex.saveAgentSettings({approvalPolicy:"on-request"},"shared")');
  await check('approval-outside-details-and-denial', async () => {
    const approvalCount = await send('ACTIVITY-APPROVAL 代码');
    await wait(() => page.evaluate('Boolean(document.querySelector(".agent-approval"))'), 'Command approval');
    const ui = await page.evaluate(`(()=>{const e=document.querySelector('.agent-approval');return {visible:e.getBoundingClientRect().height>0,insideDisclosure:!!e.closest('details'),fonts:[...e.querySelectorAll('strong, p, pre, .agent-operation-path, button')].map(node=>getComputedStyle(node).fontSize)}})()`);
    assert.equal(ui.visible, true);
    assert.equal(ui.insideDisclosure, false);
    assert.ok(ui.fonts.length >= 4 && ui.fonts.every(font => font === '14px'), json(ui));
    await click('.agent-approval-actions .secondary-button');
    const message = await done(approvalCount);
    assert.equal(message.operations.filter(item => item.name === 'run_command' && item.status === 'succeeded').length, 0);
    return ui;
  });
  await check('restart-restores-order-attachments-and-outcomes', async () => {
    await quit();
    await launch();
    const conversation = await chat();
    assert.deepEqual(await order(assistantId), finalOrder);
    assert.equal(await page.evaluate(`document.querySelectorAll(${json(css(assistantId) + ' .agent-operation[open]')}).length`), 0);
    await wait(() => page.evaluate(`Boolean(document.querySelector(${json(css(userId) + ' .message-image-gallery img')})?.naturalWidth)`), 'Restored attachment');
    assert.equal(conversation.messages.find(item => item.id === stoppedId).cancelled, true);
    assert.ok(conversation.messages.find(item => item.id === failedId).error);
    assert.ok(conversation.messages.some(item => item.operations?.filter(op => op.title === '使用 Skill').length === 5));
    return { finalOrder, attachmentRestored: true, stoppedRestored: true, errorRestored: true };
  });
  await check('narrow-viewport-and-desktop-screenshot', async () => {
    const sizes = [];
    for (const width of [1080, 390]) {
      await page.command('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: false });
      await wait(() => page.evaluate('innerWidth===' + width), 'Viewport applied');
      const layout = await page.evaluate(`(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,
        rows:[...document.querySelectorAll(${json(css(assistantId) + ' .agent-operation > summary')})].map(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,height:r.height}}),
        composer:document.querySelector('.composer-box').getBoundingClientRect().right,
        overflowing:[...document.querySelectorAll('.task-chat-view, .task-chat-view *')].filter(e=>e.getBoundingClientRect().right>innerWidth+1).slice(0,8).map(e=>({className:String(e.className),right:e.getBoundingClientRect().right}))}))()`);
      sizes.push(layout);
      report.layout = sizes;
      assert.ok(layout.scroll <= width && layout.composer <= width, json(layout));
      assert.ok(layout.rows.length > 0 && layout.rows.every(row => row.height > 0 && row.left >= 0 && row.right <= width), json(layout));
    }
    await page.command('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await click(css(assistantId) + ' [data-operation-name="run_command"] > summary');
    await page.evaluate(`document.querySelector(${json(css(userId))}).scrollIntoView({block:'start'})`);
    const shot = await page.command('Page.captureScreenshot', { format: 'png' });
    const screenshot = path.join(output, 'chat-input-output.png');
    await fs.writeFile(screenshot, Buffer.from(shot.data, 'base64'), { flag: 'wx' });
    return { sizes, screenshot };
  });
  await check('custom-font-persists-in-main-and-detached-chat', async () => {
    await page.evaluate('window.scodex.savePreferences({chatOutputFontSize:20,codeFontSize:12})');
    const { preferences } = JSON.parse(await fs.readFile(path.join(profile, 'settings.json'), 'utf8'));
    assert.equal(preferences.chatOutputFontSize, 20);
    await reload();
    const row = css(assistantId) + ' [data-operation-name="write_file"] > summary';
    await click(row);
    await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    const main = await activityFonts(page, assistantId, 20);
    const bounds = await page.evaluate(`(() => {
      const row = document.querySelector(${json(row)}).getBoundingClientRect();
      return {left:row.left,right:row.right,scroll:document.documentElement.scrollWidth,width:innerWidth};
    })()`);
    assert.equal(bounds.width, 390);
    assert.ok(bounds.left >= 0 && bounds.right <= bounds.width && bounds.scroll <= bounds.width, json(bounds));
    const conversation = await chat();
    await page.evaluate(`window.scodex.openWorkspaceWindow('chat',${json(conversation.id)})`);
    const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(res => res.json()))
      .find(item => item.type === 'page' && item.url.includes('workspaceWindow=chat')), 'Detached chat');
    const childSocket = new WebSocket(target.webSocketDebuggerUrl);
    try {
      await new Promise((resolve, reject) => { childSocket.addEventListener('open', resolve, { once: true }); childSocket.addEventListener('error', reject, { once: true }); });
      const detached = connect(childSocket);
      await wait(() => detached.evaluate(`(() => {const row=document.querySelector(${json(row)});if(!row)return false;row.click();return row.parentElement.open;})()`), 'Detached details expanded');
      return { main, narrow: bounds, detached: await activityFonts(detached, assistantId, 20), savedSize: 20 };
    } finally {
      childSocket.close();
    }
  });
  assert.ok(!report.serverError, report.serverError);
  report.status = 'passed';
}
main().catch(error => { report.status = 'failed'; report.error = error.stack; process.exitCode = 1; console.error(error); }).finally(async () => {
  try {
    if (app?.exitCode === null && page) {
      if (await page.evaluate(`Boolean(document.querySelector(${json(stopButton)}))`)) await click(stopButton);
      await quit();
    } else if (app?.exitCode === null) {
      app.kill();
      await wait(() => app.exitCode !== null || app.signalCode !== null, 'Isolated failed launch exited', 10000);
    }
  } catch (error) { report.shutdownError = error.stack; report.status = 'failed'; process.exitCode = 1; }
  socket?.close();
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  report.exitCode = app?.exitCode;
  report.finishedAt = new Date().toISOString();
  const hash = async file => crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
  report.exeSha256 = await hash(executable);
  report.asarSha256 = await hash(path.join(path.dirname(executable), 'resources', 'app.asar'));
  await fs.writeFile(path.join(output, 'skill-activity-ui.json'), json(report, null, 2), { flag: 'wx' });
  console.log(json({ status: report.status, checks: report.checks.length, output }));
});
