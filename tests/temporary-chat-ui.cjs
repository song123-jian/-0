const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const roundtrip = process.argv.includes('--roundtrip');
const executable = path.resolve(process.argv[2]);
const output = path.resolve(process.argv[3]);
const relative = path.relative(path.resolve(__dirname, '../release'), output);
assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
const fixture = path.join(output, 'fixture');
const profile = path.join(fixture, 'profile');
const scodexHome = path.join(fixture, 'home');
const projects = ['first', 'second'].map(id => ({ id, name: `项目 ${id}`, path: path.join(fixture, id) }));
const version = require('../package.json').version;
const report = { status: '未测试', executable, version, checks: [], fixture,
  environment: 'Windows x64, packaged Electron workbench, two isolated local projects',
  responseSource: roundtrip ? 'Loopback HTTP model fixture; UI, IPC, streaming and cancellation use the packaged program' : 'No model requests' };
let server;
let child, socket, page, exited;

async function start() {
  const port = await freePort();
  child = spawn(executable, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--disable-gpu'], {
    windowsHide: true, stdio: 'ignore', env: { ...process.env, SCODEX_HOME: scodexHome,
      SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'reference-agents') },
  });
  exited = once(child, 'exit');
  const target = await wait(async () => (await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json()))
    .find(item => item.type === 'page' && item.url.startsWith('file:')), 'Packaged workbench', 45000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  page = connect(socket);
  await wait(() => page.evaluate('Boolean(document.querySelector("[data-project-id=first]"))'), 'Project sidebar rendered');
  assert.equal(await page.evaluate('window.scodex.getAppState().then(state => state.version)'), version);
}

async function stop() {
  if (!child) return;
  const timer = setTimeout(() => child?.kill(), 14000);
  try {
    if (child.exitCode === null && child.signalCode === null && page) await page.evaluate('window.scodex.quitApp()').catch(() => {});
    assert.deepEqual(await exited, [0, null], 'Workbench exits normally');
  } finally { clearTimeout(timer); socket?.close(); child = socket = page = null; }
}

const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
const tempTabs = '[role="tab"][title="临时聊天"]';
const visibleTemp = '.browser-tool-tab-content:not([hidden]) textarea[aria-label="输入临时聊天内容"]';
const visibleSide = '.browser-tool-tab-content:not([hidden]) textarea[aria-label="输入侧边聊天内容"]';
const count = selector => page.evaluate(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
const draft = selector => page.evaluate(`${query(selector)}?.value`);
const check = name => report.checks.push({ name, status: '成功' });
async function click(selector) {
  await wait(() => page.evaluate(`Boolean(${query(selector)})`), selector);
  await page.evaluate(`${query(selector)}.click()`);
}
async function menu(label, action) {
  const find = (selector, text) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find(item => item.textContent.trim() === ${JSON.stringify(text)})`;
  await page.evaluate(`${find('.app-menu-trigger', label)}.click()`);
  const item = find('.app-menu-popover [role="menuitem"] > span', action);
  await wait(() => page.evaluate(`Boolean(${item})`), action);
  await page.evaluate(`${item}.closest('button').click()`);
}
async function type(selector, text) {
  await wait(() => page.evaluate(`Boolean(${query(selector)})`), 'Draft input ready');
  await page.command('Page.bringToFront');
  const focus = await page.evaluate(`(()=>{const input=${query(selector)};input.focus();return {focused:document.activeElement===input,windowFocused:document.hasFocus(),disabled:input.disabled}})()`);
  assert.equal(focus.focused, true, JSON.stringify(focus));
  await page.command('Input.insertText', { text });
  await wait(async () => await draft(selector) === text, 'Temporary draft entered: ' + JSON.stringify(focus), 4000);
}
async function project(id) {
  const selector = `[data-project-id="${id}"]`;
  await click(selector);
  await wait(() => page.evaluate(`${query(selector)}?.getAttribute('aria-current') === 'true'`), `Project ${id} active`);
  await wait(() => page.evaluate(`window.scodex.getAppState().then(state => state.activeProjectId === ${JSON.stringify(id)})`), `Project ${id} persisted`);
}
async function selectTemp(index) {
  await page.evaluate(`document.querySelectorAll(${JSON.stringify(tempTabs)})[${index}].click()`);
  await wait(() => page.evaluate(`Boolean(${query(visibleTemp)})`), 'Temporary tab active');
}
async function assertNoSavedDrafts() {
  const history = await page.evaluate('window.scodex.getAppState().then(state => JSON.stringify(state.library))');
  for (const marker of ['first-temporary-draft', 'second-temporary-draft', 'other-project-draft', 'existing-side-draft']) assert.ok(!history.includes(marker));
}
async function checkMessages() {
  const markers = ['temporary-one-question', 'temporary-one-answer', 'temporary-two-question', 'temporary-two-partial'];
  const requests = [];
  let secondDisconnected = false;
  server = http.createServer(async (req, res) => {
    try {
      let content = '';
      for await (const part of req) content += part;
      const messages = JSON.parse(content).messages;
      const last = messages.findLast(message => message.role === 'user')?.content;
      if (req.method !== 'POST' || !req.url.endsWith('/chat/completions') || ![markers[0], markers[2]].includes(last)) {
        res.writeHead(400).end();
        return;
      }
      requests.push({ last, history: JSON.stringify(messages) });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const first = last === markers[0];
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: first ? markers[1] : markers[3] }, finish_reason: first ? 'stop' : null }] }) + '\n\n');
      if (first) res.end('data: [DONE]\n\n');
      else res.once('close', () => { secondDisconnected = !res.writableEnded; });
    } catch { if (!res.headersSent) res.writeHead(400); res.end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const fixtureConnection = { baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', model: 'temporary-fixture', models: ['temporary-fixture'], apiKey: 'loopback-test-only', advisorEnabled: false, retryLimit: 0 };
  await page.evaluate('window.scodex.saveModelConnection(' + JSON.stringify(fixtureConnection) + ')');
  await stop();
  await start();
  const visible = '.browser-tool-tab-content:not([hidden]) ';
  const showMessage = marker => page.evaluate(`${query(visible + '.side-chat-messages')}?.textContent.includes(${JSON.stringify(marker)})`);
  const sendButton = visible + '[aria-label="发送侧边聊天消息"]';
  async function assertNotSaved() {
    const history = await page.evaluate('window.scodex.getAppState().then(state => JSON.stringify(state.library))');
    const stored = await fs.readFile(path.join(profile, 'conversations.json'), 'utf8').catch(err => {
      if (err.code === 'ENOENT') return '';
      throw err;
    });
    for (const marker of markers) assert.ok(!history.includes(marker) && !stored.includes(marker), 'Temporary messages must not enter the conversation library');
  }

  await menu('文件', '临时聊天');
  await type(visibleTemp, markers[0]);
  await click(sendButton);
  await wait(() => showMessage(markers[1]), 'Completed temporary answer visible');
  await wait(() => page.evaluate(`${query(visibleTemp)}?.disabled === false`), 'Temporary answer finished');
  assert.equal(requests.length, 1);
  await assertNotSaved();
  check('actual-temporary-chat-sends-receives-and-does-not-save-history');

  await project('second');
  await menu('文件', '临时聊天');
  await type(visibleTemp, markers[2]);
  await click(sendButton);
  await wait(() => showMessage(markers[3]), 'Second project streams partial response');
  assert.equal(requests.length, 2);
  assert.ok(!requests[1].history.includes(markers[0]) && !requests[1].history.includes(markers[1]));
  await click('[aria-label="关闭标签 临时聊天"]');
  await wait(() => secondDisconnected, 'Closing temporary tab aborts the open streaming HTTP response');
  assert.equal(await count(tempTabs), 0);
  await menu('文件', '临时聊天');
  await wait(() => page.evaluate(`Boolean(${query(visibleTemp)})`), 'Reopened temporary chat');
  assert.equal(await draft(visibleTemp), '');
  assert.equal(await count(visible + '.side-chat-messages'), 0);
  await project('first');
  await selectTemp(0);
  assert.equal(await showMessage(markers[1]), true);
  await assertNotSaved();
  check('closing-a-streaming-tab-cancels-and-leaves-other-project-intact');

  await stop();
  await start();
  assert.equal(await count(tempTabs), 0);
  await project('second');
  assert.equal(await count(tempTabs), 0);
  await assertNotSaved();
  check('no-temporary-message-or-partial-response-restored-after-restart');
}

async function run() {
  await fs.mkdir(output);
  await fs.mkdir(fixture);
  await Promise.all([profile, scodexHome, ...projects.map(project => project.path)].map(directory => fs.mkdir(directory)));
  const now = new Date().toISOString();
  await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ workspaceRoot: projects[0].path,
    activeProjectId: 'first', projects: projects.map(project => ({ ...project, createdAt: now, updatedAt: now })),
    preferences: { contextAccess: 'chat-only', closeConfirmation: 'never', closeToTray: false } }));
  const sha256 = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
  [report.executableSha256, report.asarSha256] = await Promise.all([
    sha256(executable), sha256(path.join(path.dirname(executable), 'resources/app.asar')),
  ]);
  await start();
  if (roundtrip) {
    await checkMessages();
    await stop();
    report.status = '成功';
    return;
  }
  await menu('视图', '打开侧边聊天');
  await type(visibleSide, 'existing-side-draft');
  await menu('文件', '临时聊天');
  await type(visibleTemp, 'first-temporary-draft');
  await menu('文件', '临时聊天');
  await wait(async () => await count(tempTabs) === 2, 'Two distinct temporary tabs');
  assert.equal(await draft(visibleTemp), '');
  await type(visibleTemp, 'second-temporary-draft');
  await selectTemp(0);
  assert.equal(await draft(visibleTemp), 'first-temporary-draft');
  await menu('视图', '打开侧边聊天');
  await wait(() => page.evaluate(`Boolean(${query(visibleSide)})`), 'Existing side chat selected');
  assert.equal(await draft(visibleSide), 'existing-side-draft');
  check('file-menu-creates-new-temporary-tabs-and-keeps-side-chat');

  await project('second');
  assert.equal(await count(tempTabs), 0);
  assert.equal(await count(visibleTemp), 0);
  await menu('文件', '临时聊天');
  await type(visibleTemp, 'other-project-draft');
  assert.equal(await count(tempTabs), 1);
  await project('first');
  await wait(async () => await count(tempTabs) === 2, 'Project first temporary tabs restored');
  await selectTemp(1);
  assert.equal(await draft(visibleTemp), 'second-temporary-draft');
  await project('second');
  await wait(async () => await count(tempTabs) === 1, 'Project second temporary tab restored');
  await selectTemp(0);
  assert.equal(await draft(visibleTemp), 'other-project-draft');
  check('temporary-drafts-are-isolated-between-projects');

  await click('[aria-label="关闭标签 临时聊天"]');
  await wait(async () => await count(tempTabs) === 0, 'Closed temporary tab removed');
  await menu('文件', '临时聊天');
  await wait(() => page.evaluate(`Boolean(${query(visibleTemp)})`), 'Fresh replacement tab');
  assert.equal(await draft(visibleTemp), '');
  await assertNoSavedDrafts();
  check('closing-discards-the-draft-and-it-does-not-enter-history');

  await stop();
  await start();
  await project('first');
  assert.equal(await count(tempTabs), 0);
  await project('second');
  assert.equal(await count(tempTabs), 0);
  await assertNoSavedDrafts();
  check('temporary-tabs-and-drafts-do-not-survive-restart');
  await stop();
  report.status = '成功';
}

(async () => {
  try { await run(); }
  catch (error) { console.error(error); process.exitCode = 1; }
  finally {
    await stop().catch(error => { console.error(error); report.status = '未测试'; process.exitCode = 1; });
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    if (report.status === '成功') await fs.writeFile(path.join(output, 'actual-ui.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ status: report.status, checks: report.checks }));
  }
})();
