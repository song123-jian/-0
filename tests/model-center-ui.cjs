// Desktop acceptance with isolated storage and a loopback model service.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');
const { prepareDeviceProfile } = require('../electron/device-profile.cjs');
const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');
const { EXECUTION_FIELDS, RELIABILITY_DEFAULTS } = require('../electron/model-execution-policy.cjs');

const [exe, version, evidence] = process.argv.slice(2);
const devSource = exe === '--source-dev';
const fromSource = devSource || exe === '--source';
const entryLayoutOnly = process.argv.includes('--entry-layout-only');
const proxyRecoveryOnly = process.argv.includes('--proxy-recovery-only');
const cardOnly = process.argv.includes('--card-only');
const cardBaseline = process.argv.includes('--card-baseline');
const artifactOnly = process.argv.includes('--role-artifact-only');
const rolesOnly = artifactOnly || process.argv.includes('--roles-only');
const executable = fromSource ? require('electron') : path.resolve(exe);
const output = path.resolve(evidence);
const modes = MODEL_MODES.map(({ id }) => id);
const modelIds = modes.map((_, index) => 'qa-model-' + (index + 1));
const protocols = ['chat', 'responses', 'anthropic', 'chat', 'responses', 'anthropic'];
const syntheticKeys = { primary: 'fixture-account-a', secondary: 'fixture-account-b', rotated: 'fixture-account-b-next' };
const reply = '你好，候选程序已收到回环响应。';
const failedPrompt = '这条合成消息用于触发模型鉴权失败。';
const holdPrompt = '这条合成消息用于验证运行中选模。';
const partialText = '这是服务已返回的正文片段。';
const optionalText = '参与模型提供了一条只读建议。';
const durableText = '用于验证授权前不发出的历史资料。';
const roleArtifactName = 'role-artifact.txt';
const roleArtifactText = '角色协作写入验收\n';
const roleArtifactPrompt = '请写入验收文件 ' + roleArtifactName + '，内容为“角色协作写入验收”。';
const pendingTests = new Set();
const catalogGate = { pending: null };
const requests = [];
const proxyAttempts = { allowed: 0, blocked: 0 };
const report = { executable, version, platform: process.platform, os: os.release(), arch: process.arch,
  execution: devSource ? 'source-vite-dev' : fromSource ? 'source-vite-preview' : 'packaged',
  scope: proxyRecoveryOnly ? 'proxy-recovery' : entryLayoutOnly ? 'composer-dialog-layout' : artifactOnly ? 'role-artifact' : rolesOnly ? 'role-collaboration' : 'navigation-and-model-center',
  modelService: '127.0.0.1 fixture', checks: [], requests, proxyAttempts };
let application;
let socket;
let page;
let preview;
let origin;
let launcher;

const render = (fn, ...args) => page.evaluate('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')');
async function click(selector, text) {
  await wait(() => render((selector, text) => {
    const button = [...document.querySelectorAll(selector)].find(node => node.getClientRects().length
      && !node.matches(':disabled') && (text == null || node.textContent.trim() === text));
    if (!button) return false;
    button.click();
    return true;
  }, selector, text), 'Click ' + (text || selector));
}

async function setControl(scope, label, value) {
  assert.ok(await render((scope, label, value) => {
    const container = document.querySelector(scope);
    const control = label ? [...container.querySelectorAll('label')].find(node =>
      node.firstChild?.textContent.trim() === label)?.control || [...container.querySelectorAll('label')].find(node =>
      node.firstChild?.textContent.trim() === label)?.querySelector('input, select') : container;
    if (!control || control.matches(':disabled')) return false;
    const select = control instanceof HTMLSelectElement;
    const prototype = select ? HTMLSelectElement.prototype : control instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(control, value);
    control.dispatchEvent(new Event(select ? 'change' : 'input', { bubbles: true }));
    return true;
  }, scope, label, value), 'Control ' + (label || scope));
  await render(() => new Promise(resolve => requestAnimationFrame(() => resolve(true))));
}

const valueOf = selector => render(selector => document.querySelector(selector)?.value, selector);
const textOf = selector => render(selector => document.querySelector(selector)?.textContent?.trim() || '', selector);
const button = (text, scope = '.mc') => click(scope + ' button', text);
const advancedPage = async name => {
  const current = await render(() => document.querySelector('.mc')?.dataset.page);
  if (current === name) return;
  if (!await render(() => document.querySelector('.mc-more-trigger')?.ariaExpanded === 'true')) await button('更多设置');
  await button(name, '.mc-more');
};
const clickText = async (scope, text) => {
  const selector = await render((scope, text) => {
    const node = [...document.querySelectorAll(scope + ' button')].find(item => item.textContent.trim() === text && item.getClientRects().length && !item.disabled);
    if (!node) throw Error('Visible button not found: ' + text);
    node.dataset.testPointer = 'yes';
    node.scrollIntoView({ block: 'nearest' });
    return '[data-test-pointer="yes"]';
  }, scope, text);
  await pointer(selector);
  await render(selector => document.querySelector(selector)?.removeAttribute('data-test-pointer'), selector);
};
const setup = '.mc-setup';
const chooseDefault = async id => {
  await pointer('.mc-default-model .mc-line > button');
  await pointer('.mc-default-model [data-default="' + id + '"]');
  await feedback('新聊天默认模型已更新');
  await wait(() => focused('.mc-default-model .mc-line > button'), 'Focus returns to default button after selecting ' + id);
};
const category = name => click('.settings-category', name);
const modelRow = id => '.mc-item[data-model="' + id + '"]';
const serviceRow = id => '.mc-item[data-service="' + id + '"]';
const useModelPage = id => click(modelRow(id) + ' .mc-expand');
const useService = id => click(serviceRow(id) + ' .mc-expand');
const activeService = () => render(() => document.querySelector('.mc-setup[data-service]')?.dataset.service);
const feedback = async text => {
  try { await wait(async () => {
    const feedbackText = await textOf('.mc-feedback');
    return feedbackText.includes(text) && !feedbackText.includes('…');
  }, 'Feedback: ' + text); }
  catch (error) {
    const actual = await render(() => ({
      feedback: document.querySelector('.mc-feedback')?.innerText || '',
      page: document.querySelector('.mc')?.dataset.page || '',
      body: document.body.innerText.slice(-900),
    }));
    throw Error(error.message + ' Actual UI: ' + JSON.stringify(actual));
  }
};
const save = async () => { await button('保存配置'); await feedback('已保存配置'); };
const state = () => page.evaluate('window.scodex.getModelConnection()');
const check = (name, detail) => {
  report.checks.push({ name, detail, passed: true });
  console.log('PASS ' + name);
};
async function openSettings() {
  if (!await render(() => Boolean(document.querySelector('.settings-category')))) await click('[aria-label="设置"]');
  await category('模型与连接');
  await wait(() => render(() => Boolean(document.querySelector('.mc-default-model'))), 'Model settings opened');
}

async function prepareSource(temporary) {
  const root = path.resolve(__dirname, '..');
  const outDir = path.join(temporary, 'renderer');
  launcher = path.join(temporary, 'launcher');
  await fs.mkdir(launcher);
  const { build, createServer, preview: serve } = await import('vite');
  const bind = { host: '127.0.0.1', port: 0, strictPort: true };
  if (devSource) {
    preview = await createServer({ root, cacheDir: path.join(temporary, 'vite-cache'), server: bind, optimizeDeps: { force: true } });
    await preview.listen();
    await preview.warmupRequest('/src/workbench.jsx');
    await preview.waitForRequestsIdle();
  } else {
    await build({ root, build: { outDir, emptyOutDir: false } });
    preview = await serve({ root, preview: bind, build: { outDir } });
    report.rendererAssets = (await fs.readdir(path.join(outDir, 'assets'))).sort();
  }
  origin = 'http://127.0.0.1:' + preview.httpServer.address().port + '/';
  await fs.writeFile(path.join(launcher, 'package.json'), JSON.stringify({
    name: 'scodex-model-center-test', version: require('../package.json').version, main: 'start.cjs',
  }), { flag: 'wx' });
  await fs.writeFile(path.join(launcher, 'start.cjs'), `
    const { BrowserWindow, clipboard } = require('electron');
    ${cardOnly ? `// Keep the system clipboard untouched during fixture acceptance.
    clipboard.writeText = value => require('node:fs').writeFileSync(${JSON.stringify(path.join(output, 'clipboard-receipt.json'))},
      JSON.stringify({ fixtureMatched: ${JSON.stringify(Object.values(syntheticKeys))}.includes(value), copied: true }));` : ''}
    const load = BrowserWindow.prototype.loadURL;
    BrowserWindow.prototype.loadURL = function (url, ...args) {
      return load.call(this, url === 'http://127.0.0.1:4178' ? ${JSON.stringify(origin)} : url, ...args);
    };
    require(${JSON.stringify(path.join(root, 'electron', 'main.cjs'))});
  `, { flag: 'wx' });
  report.electron = require('electron/package.json').version;
}

async function start(profile, executableContext) {
  const port = await freePort();
  const args = [...(launcher ? [launcher] : []), '--remote-debugging-port=' + port, '--user-data-dir=' + profile,
    '--scodex-profile=' + profile, '--scodex-home=' + executableContext, '--disable-gpu', '--disable-background-networking'];
  const env = { ...process.env, APPDATA: path.join(path.dirname(profile), 'appdata'), LOCALAPPDATA: path.join(path.dirname(profile), 'localappdata'),
      CODEX_HOME: executableContext, SCODEX_HOME: executableContext, SCODEX_REFERENCE_HOME: path.join(executableContext, 'reference'),
      SCODEX_REFERENCE_AGENTS_HOME: path.join(executableContext, 'agents') };
  for (const key of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'CATBEE_API_KEY', 'SCODEX_LIVE_API_KEY']) delete env[key];
  application = spawn(executable, args, { cwd: path.dirname(profile), windowsHide: true, stdio: 'ignore', env });
  const target = await wait(async () => {
    if (application.exitCode !== null) throw Error('Candidate process exited: ' + application.exitCode);
    const items = await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json());
    return items.find(item => item.type === 'page' && item.url.startsWith(origin || 'file:') && !item.url.includes('workspaceWindow='));
  }, 'Candidate renderer', 55_000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  page = connect(socket);
  await wait(() => render(() => Boolean(window.scodex && document.querySelector('.reference-new-chat:not(:disabled)'))), 'Workbench ready');
  const identity = await page.evaluate('window.scodex.getAppState().then(({ version, userDataPath }) => ({ version, userDataPath }))');
  assert.equal(identity.version, version);
  assert.equal(path.resolve(identity.userDataPath), profile);
  await page.command('Page.bringToFront');
  await page.command('Emulation.setFocusEmulationEnabled', { enabled: true });
}

const search = '.brand-row button[aria-label="搜索工具与聊天"]';
const menu = '.command-palette[open]';
async function openCommands() {
  if (!await isOpen(true)) await key('P', 80, 10);
  await wait(() => isOpen(true), 'Command search opens');
}
async function command(id, query) {
  await openCommands();
  await setControl(menu + ' input[role="combobox"]', null, query);
  await pointer('#command-tool-' + id.replaceAll(':', '\\:'));
  await wait(() => isOpen(false), 'Command search closes');
}
async function backToChat() {
  if (await render(() => Boolean(document.querySelector('.settings-return')))) {
    await click('.settings-return');
    return;
  }
  if (await render(() => Boolean(document.querySelector('.task-chat-view')))) return;
  await command('assistant', '项目工作台');
}
const isOpen = (open) => render((selector, open) => Boolean(document.querySelector(selector)) === open, menu, open);
async function pointer(selector) {
  const point = await wait(() => render(async selector => {
    const node = document.querySelector(selector);
    if (!node || node.matches(':disabled') || !node.getClientRects().length) return false;
    node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const center = () => {
      const rect = node.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    };
    const initial = center();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const point = center();
    if (!node.isConnected || node.matches(':disabled') || Math.hypot(point.x - initial.x, point.y - initial.y) > 1
      || !node.contains(document.elementFromPoint(point.x, point.y))) return false;
    window.__modelCenterPointer = { clicked: false, dispose: observe };
    function observe(event) {
      if (event.isTrusted) window.__modelCenterPointer.clicked = node.contains(event.target);
    }
    document.addEventListener('click', observe, true);
    return point;
  }, selector), 'Stable pointer target: ' + selector);
  try {
    for (const type of ['mousePressed', 'mouseReleased']) await page.command('Input.dispatchMouseEvent',
      { type, ...point, button: 'left', clickCount: 1 });
    assert.equal(await render(() => window.__modelCenterPointer?.clicked), true, 'Trusted click reached ' + selector);
  } finally {
    await render(() => {
      document.removeEventListener('click', window.__modelCenterPointer?.dispose, true);
      delete window.__modelCenterPointer;
    });
  }
}
async function key(key, keyCode, modifiers = 0) {
  for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent',
    { type, key, code: key, windowsVirtualKeyCode: keyCode, modifiers,
      ...(type === 'keyDown' && key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) });
}
const focused = selector => render(selector => document.activeElement?.matches(selector), selector);

async function testWorkbenchNavigation() {
  const direct = await render(() => [...document.querySelectorAll('.reference-new-chat, .sidebar-feature-link, .rail-settings-entry')]
    .map(button => button.textContent.trim()));
  assert.deepEqual(direct, ['新聊天', '定时任务', '插件', '设置']);
  assert.equal(await render(() => Boolean(document.querySelector('.activity-more'))), false);
  await pointer(search);
  await wait(() => isOpen(true), 'Command search opens by pointer');
  const entries = await render(selector => [...document.querySelectorAll(selector + ' [role="option"]')].map(node => node.id), menu);
  for (const id of ['assistant','recent','tasks','team','desktop','files','git','tables','images','plugins','skills','tools','browser','reveal-project']) {
    assert.ok(entries.includes('command-tool-' + id), 'Professional entry preserved ' + id);
  }
  assert.equal(await focused(menu + ' input[role="combobox"]'), true);
  await key('Escape', 27);
  await wait(() => isOpen(false), 'Escape dismisses command search');
  assert.equal(await focused(search), true);
  await openCommands();
  await setControl(menu + ' input[role="combobox"]', null, '团队任务');
  await key('Enter', 13);
  await wait(() => render(() => Boolean(document.querySelector('.team-panel'))), 'Team view via keyboard');
  assert.equal(await isOpen(false), true);
  await command('files', '文件与代码');
  await wait(async () => (await textOf('.breadcrumb strong')) === '文件与代码', 'Files view via pointer');
  await pointer('.app-menu-bar button[aria-label="后退"]');
  await wait(() => render(() => document.querySelector('.app-shell').dataset.workbenchView === 'team'), 'History restores Team');
  await pointer('.app-menu-bar button[aria-label="前进"]');
  await wait(() => render(() => document.querySelector('.app-shell').dataset.workbenchView === 'files'), 'History restores Files');
  await openCommands();
  for (const type of ['mousePressed','mouseReleased']) await page.command('Input.dispatchMouseEvent', { type, x: 2, y: 2, button: 'left', clickCount: 1 });
  await wait(() => isOpen(false), 'Outside pointer dismisses command search');
  await backToChat();
  await wait(() => render(() => Boolean(document.querySelector('.task-chat-view'))), 'Chat view restored');
  check('主导航直达、工具搜索、键盘焦点和前进后退', { direct, entries, escapeRestoredFocus: true, pointerOutsideDismissed: true });
}

async function quit() {
  if (page && application.exitCode === null) {
    await page.evaluate('window.scodex.quitApp()').catch(() => {});
    await wait(() => application.exitCode !== null || application.signalCode !== null, 'Candidate exit', 25_000);
    assert.equal(application.exitCode, 0);
  }
  socket?.close();
  socket = page = null;
}

function sendJson(response, value, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(value));
}

async function fixtureRequest(request, response) {
  const key = request.headers['x-api-key'] || request.headers.authorization?.replace(/^Bearer /, '');
  const account = Object.keys(syntheticKeys).find(name => syntheticKeys[name] === key) || 'rejected';
  const auth = request.headers['x-api-key'] ? 'x-api-key' : 'Bearer';
  const entry = { path: request.url, method: request.method, account, auth, viaProxy: request.headers['x-scodex-proxy-hit'] === '1' };
  requests.push(entry);
  if (request.method === 'HEAD') { response.writeHead(200); return response.end(); }
  if (account === 'rejected') {
    request.resume();
    return sendJson(response, { error: { message: 'Fixture rejected credential.' } }, 401);
  }
  if (request.method === 'GET') {
    if (catalogGate.pending) await catalogGate.pending;
    if (request.url.includes('/manual/')) return sendJson(response, { error: { message: 'Fixture has no model directory.' } }, 404);
    return sendJson(response, { data: [...modelIds, 'catalog-' + account].map(id => ({ id })) });
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  entry.model = body.model;
  const serialized = JSON.stringify(body);
  const currentText = JSON.stringify((body.messages || body.input)?.filter?.(item => item.role === 'user').at(-1) || '');
  const payloadText = (body.messages || body.input)?.at(-1)?.content;
  const scopeText = typeof payloadText === 'string' ? payloadText : payloadText?.[0]?.text;
  let quickInput;
  try { const value = JSON.parse(scopeText); if (value && typeof value.question === 'string') quickInput = value; } catch {}
  if (quickInput) {
    entry.quick = true;
    entry.scope = Object.keys(quickInput);
    entry.hasTools = Boolean(body.tools?.length);
    entry.outputBudget = body.max_tokens || body.max_output_tokens;
    entry.historyWasSent = serialized.includes(durableText);
    entry.usedPrimaryAnswer = typeof quickInput.answer === 'string' && quickInput.answer.includes(reply);
    if (quickInput.version) {
      entry.roleVersion = quickInput.version;
      entry.artifactVersion = quickInput.artifactVersion;
      if (Number.isInteger(quickInput.changedFiles)) {
        entry.changedFiles = quickInput.changedFiles;
        entry.answerPresent = typeof quickInput.answer === 'string' && Boolean(quickInput.answer.trim());
      }
      entry.hasExcerpts = Boolean(quickInput.excerpts?.length);
      entry.inputWasRedacted = !serialized.includes('sk-fixture_credential_marker');
    }
    if (quickInput.question.includes('协作回环拒绝')) {
      entry.status = 503;
      return sendJson(response, { error: { message: 'Fixture rejected optional lane.' } }, 503);
    }
    if (quickInput.question.includes('协作回环停止') || quickInput.question.includes('协作六档延迟复核')) {
      entry.delayed = true;
      const timer = setTimeout(() => { entry.timedOut = true; response.destroy(); }, 18000);
      response.once('close', () => { clearTimeout(timer); entry.cancelled = !entry.timedOut && !response.writableFinished; });
      return;
    }
  }
  if (!quickInput && currentText.includes('协作重开接续') && !requests.some(item => item.resumeFirst)) {
    entry.resumeFirst = true;
    entry.delayed = true;
    response.once('close', () => { entry.cancelled = !response.writableFinished; });
    return;
  }
  const failure = /回环故障 (401|404|429|502|503)/.exec(currentText);
  if (failure) {
    entry.status = Number(failure[1]);
    if (entry.status === 429) response.setHeader('Retry-After', '17');
    return sendJson(response, { error: { message: 'Model gateway fixture returned ' + failure[1] } }, entry.status);
  }
  if (currentText.includes('回环流中断')) {
    entry.partial = true;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    return response.end('data: ' + JSON.stringify({ choices: [{ delta: { content: partialText } }] }) + '\n\n');
  }
  if (serialized.includes(failedPrompt) && !serialized.includes(holdPrompt)) {
    return sendJson(response, { error: { message: 'Fixture authorization failed.' } }, 401);
  }
  if (serialized.includes(holdPrompt) && body.model === modelIds[3]) {
    entry.delayed = true;
    const timer = setTimeout(() => { entry.timedOut = true; response.destroy(); }, 15000);
    response.once('close', () => {
      clearTimeout(timer);
      entry.cancelled = !entry.timedOut && !response.writableFinished;
      pendingTests.delete(response);
    });
    pendingTests.add(response);
    return;
  }
  if (request.url.includes('/manual/') && request.method === 'POST') entry.manual = true;
  entry.hasImage = JSON.stringify(body.messages || body.input || []).includes('image_url');
  const usage = { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 };
  if (!quickInput && currentText.includes(roleArtifactPrompt)) {
    const toolResult = body.messages?.find(message => message.role === 'tool' && message.tool_call_id === 'call-role-artifact');
    entry.artifactPrimary = true;
    entry.artifactToolReturned = Boolean(toolResult);
    if (!toolResult) {
      assert.ok(body.tools?.some(item => item.function?.name === 'write_file'), 'Primary writer must have the project write tool');
      const call = { index: 0, id: 'call-role-artifact', type: 'function', function: { name: 'write_file',
        arguments: JSON.stringify({ path: roleArtifactName, content: roleArtifactText, expected_hash: 'new' }) } };
      if (!body.stream) return sendJson(response, { choices: [{ message: { role: 'assistant', tool_calls: [call] }, finish_reason: 'tool_calls' }], usage });
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [call] } }] }) +
        '\n\ndata: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage }) + '\n\ndata: [DONE]\n\n');
    }
  }
  const probe = body.tools?.find(item => item.function?.name === 'connection_probe');
  if (probe && body.tool_choice !== 'none' && !body.messages?.some(message => message.role === 'tool')) {
    const call = { index: 0, id: 'call-fixture', type: 'function', function: { name: 'connection_probe', arguments: '{}' } };
    if (body.stream) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [call] } }] }) +
        '\n\ndata: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage }) + '\n\ndata: [DONE]\n\n');
    }
    return sendJson(response, { choices: [{ message: { role: 'assistant', tool_calls: [call] }, finish_reason: 'tool_calls' }], usage });
  }
  const hasImage = JSON.stringify(body.messages || body.input || []).includes('image_url');
  const responseText = quickInput ? quickInput.version && quickInput.answer ? JSON.stringify({ verdict: 'pass', summary: optionalText }) : optionalText
    : hasImage ? '红色' : reply;
  if (request.url.endsWith('/responses')) {
    return sendJson(response, { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: responseText }] }],
      usage: { input_tokens: 12, output_tokens: 7, total_tokens: 19 } });
  }
  if (request.url.endsWith('/messages')) {
    return sendJson(response, { type: 'message', stop_reason: 'end_turn', content: [{ type: 'text', text: responseText }],
      usage: { input_tokens: 12, output_tokens: 7 } });
  }
  if (body.stream) {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    return response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: responseText } }] }) +
      '\n\ndata: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage }) + '\n\ndata: [DONE]\n\n');
  }
  sendJson(response, { choices: [{ message: { role: 'assistant', content: responseText }, finish_reason: 'stop' }], usage });
}

async function testCatalogAndSlots(baseUrl, proxyUrl, blockedProxyUrl) {
  assert.equal(await render(() => document.querySelectorAll('.mc-item[data-model]').length), 0);
  assert.equal(await render(() => document.querySelectorAll('.mc-head nav').length), 0);
  await pointer('.mc-add');
  const primary = await wait(activeService, 'Opened primary connection editor');
  await setControl(setup, '服务地址', baseUrl);
  await setControl(setup, 'API 密钥', syntheticKeys.primary);
  await clickText(setup, '获取模型');
  await feedback('已获取 7 个模型');
  await pointer(setup + ' [data-choice="' + modelIds[0] + '"]');
  await clickText(setup, '试发并使用');
  await feedback('对话试发通过');
  assert.deepEqual(requests.slice(0, 2).map(item => [item.method, item.account]), [['GET', 'primary'], ['POST', 'primary']]);
  assert.equal((await state()).directory.bindings.main, primary);
  assert.match(await textOf('.mc-default-model'), /对话已试发.*工具待验证/);
  check('空白配置从管理页四次指针操作完成并创建默认模型', {
    clicks: ['添加连接', '获取模型', modelIds[0], '试发并使用'], account: 'primary',
  });

  await button('添加连接');
  const secondary = await activeService();
  assert.notEqual(primary, secondary);
  await click(setup + ' summary');
  await setControl(setup, '服务名称', '验收账号 B');
  await setControl(setup, '服务地址', baseUrl);
  await setControl(setup, 'API 密钥', 'fixture-rejected');
  await setControl(setup, 'API 协议', 'responses');
  await button('获取模型');
  await feedback('HTTP 401');
  assert.equal(await valueOf(setup + ' input[type="password"]'), 'fixture-rejected');
  assert.equal((await state()).serviceRevisions[secondary], undefined);
  await setControl(setup, 'API 密钥', syntheticKeys.secondary);
  await setControl(setup, '独立代理', blockedProxyUrl);
  const directRequestsBeforeProxyFailure = requests.length;
  const blockedProxyAttemptsBefore = proxyAttempts.blocked;
  await button('获取模型');
  await feedback('HTTP 502');
  assert.ok(proxyAttempts.blocked > blockedProxyAttemptsBefore);
  assert.equal(requests.length, directRequestsBeforeProxyFailure, 'An explicit proxy failure must not reach the model directly');
  assert.equal(await valueOf(setup + ' input[type="password"]'), syntheticKeys.secondary);
  await setControl(setup, '独立代理', proxyUrl);
  await button('检查网络');
  await feedback('仅检查网络');
  assert.equal(requests.at(-1).method, 'HEAD');
  assert.equal(requests.at(-1).viaProxy, true);
  await button('获取模型');
  await feedback('已获取 7 个模型');
  assert.equal(requests.at(-1).account, 'secondary');
  assert.equal(requests.at(-1).viaProxy, true);
  assert.equal(await render(() => document.querySelectorAll('.mc-catalog [data-choice]').length), 7);
  await pointer(setup + ' [data-choice="' + modelIds[1] + '"]');
  await button('试发并使用');
  await feedback('对话试发通过');
  assert.equal(requests.at(-1).path, '/v1/responses');
  assert.equal(requests.at(-1).viaProxy, true);
  check('第二账号、独立代理、目录与请求失败隔离', { models: 7, account: 'secondary', viaProxy: true, failedProxyDidNotBypass: true });

  await button('配置其他模型');
  for (const [index, id] of modes.entries()) {
    await useModelPage(id);
    const row = modelRow(id);
    const toggle = row + ' [role="switch"]';
    if (!await render(selector => document.querySelector(selector).checked, toggle)) await click(toggle);
    const options = await render(scope => [...document.querySelectorAll(scope + ' select')].map(select =>
      [...select.options].map(option => option.value)), row);
    assert.ok(options.some(values => values.length === 2 && [primary, secondary].every(key => values.includes(key))));
    assert.ok(options.some(values => values.join(',') === 'chat,responses,anthropic'));
    await setControl(row, '服务连接', index % 2 ? secondary : primary);
    await setControl(row, '模型 ID', modelIds[index]);
    await setControl(row, 'API 协议', protocols[index]);
  }
  await save();
  const connection = await state();
  for (const [index, id] of modes.entries()) {
    assert.equal(connection.directory.bindings[id], index % 2 ? secondary : primary);
    assert.equal(connection[modeField(id, 'apiProtocol')], protocols[index]);
    assert.equal(connection[modeField(id, 'model')], modelIds[index]);
    assert.equal(connection[modeField(id, 'routeEnabled')], true);
  }
  check('六组模型可选三种协议及独立账号', { models: 6, protocols: [...new Set(protocols)], endpointCount: 1, accountCount: 2 });
  await click('.mc-filters summary');
  const modelCount = () => render(() => document.querySelectorAll('.mc-item[data-model]').length);
  await setControl('.mc select[aria-label="服务筛选"]', null, secondary);
  await wait(() => modelCount().then(count => count === 3), 'Filter by service');
  await setControl('.mc input[aria-label="搜索模型"]', null, modelIds[1]);
  await wait(() => modelCount().then(count => count === 1), 'Search within service filter');
  await setControl('.mc select[aria-label="能力筛选"]', null, 'tools');
  await wait(async () => (await textOf('.mc')).includes('没有匹配的模型'), 'Empty capability filter');
  await button('清除筛选');
  await wait(() => modelCount().then(count => count === 6), 'Clear all model filters');
  assert.deepEqual(await render(() => ({ search: document.querySelector('[aria-label="搜索模型"]').value,
    service: document.querySelector('[aria-label="服务筛选"]').value, capability: document.querySelector('[aria-label="能力筛选"]').value })),
    { search: '', service: 'all', capability: 'all' });
  check('服务、关键词与能力筛选可组合，清除动作重置全部条件', { filteredByService: 3, filteredBySearch: 1, restoredModels: 6 });
  await click('.mc-filters summary');
  await useModelPage('mode6');
  await button('添加连接');
  assert.equal(await valueOf(setup + ' > label select'), '');
  await setControl(setup, '服务地址', baseUrl);
  await setControl(setup, 'API 密钥', syntheticKeys.primary);
  await setControl(setup, '模型 ID', 'unassigned-model');
  assert.equal(await render(() => document.querySelector('.mc-setup-footer button').disabled), true);
  await button('取消');
  assert.deepEqual((await state()).directory, connection.directory);
  check('六个位置已满且未指定替换位置时无法提交', { originalBindingsPreserved: true });
  return { primary, secondary };
}

async function testRoutes() {
  const initial = (await state()).directory.defaultMode;
  const chosen = 'mode5';
  const chosenName = modelIds[modes.indexOf(chosen)];
  await chooseDefault(chosen);
  assert.equal(await textOf('.mc-default-model small'), chosenName);
  assert.equal((await state()).directory.routes.current, chosen);
  assert.equal(await render(() => Boolean(document.querySelector('.mc-default-model [data-default]'))), false);
  await pointer('.mc-default-model .mc-line > button');
  await key('Escape', 27);
  assert.equal((await state()).directory.routes.current, chosen);
  assert.equal(await focused('.mc-default-model .mc-line > button'), true);
  await chooseDefault(initial);
  await advancedPage('选路与协作');
  await click('.mc-more-content .mc-line [role="switch"]');
  await button('放弃修改');
  await feedback('已恢复到保存的配置');
  assert.equal((await state()).architectureRoutingEnabled, false);
  await click('.mc-more-content .mc-line [role="switch"]');
  const prompt = '.mc input[placeholder^="例如，翻译"]';
  async function preview(promptText, routeText, model) {
    await setControl(prompt, null, promptText);
    try {
      await wait(async () => (await textOf('.mc-section [role="status"]')).includes('→ ' + routeText + ' → ' + model), 'Preview ' + routeText);
    } catch (error) {
      report.routePreview = await render(() => ({
        text: document.querySelector('.mc-section [role="status"]')?.textContent,
        automatic: document.querySelector('.mc-more-content .mc-line [role="switch"]')?.checked,
        purposes: [...document.querySelectorAll('.mc-more-content select[aria-label]')].map(select => ({ label: select.ariaLabel, value: select.value })),
      }));
      const connection = await state();
      report.routePreview.saved = { architectureRoutingEnabled: connection.architectureRoutingEnabled,
        routes: connection.directory.routes, bindings: connection.directory.bindings,
        services: connection.directory.services.map(({ id, proxyUrl }) => ({ id, proxyUrl })),
        credentials: modes.map(id => ({ id, available: connection[modeField(id, 'hasApiKey')] })) };
      console.error(report.routePreview);
      throw error;
    }
  }
  await preview('你好', '默认', modelIds[0]);
  const routes = [
    ['通用对话与办公', 'subagent', '你好', modelIds[1]],
    ['代码与工具', 'mode4', '编写 Python 脚本', modelIds[3]],
    ['翻译与摘要', 'advisor', '翻译：Hello world', modelIds[2]],
  ];
  for (const [label, id, task, model] of routes) {
    await setControl('.mc select[aria-label="' + label + '"]', null, id);
    await preview(task, label, model);
  }
  await save();
  const { directory } = await state();
  assert.equal(directory.defaultMode, 'main');
  assert.deepEqual(directory.routes, { current: 'main', 'app-server': 'subagent', 'decoder-only': 'mode4', 'encoder-decoder': 'advisor' });
  check('两次指针更换默认、恢复焦点、放弃草稿及四种用途保存', {
    clicks: 2, focusRestored: true, unsavedChangeDiscarded: true, changedDefaultSaved: chosen, routes: directory.routes,
  });
}

async function testRotation(baseUrl, primary, secondary) {
  await useService(secondary);
  const before = await state();
  await setControl(setup, 'API 密钥', 'fixture-rejected');
  await button('试发并保存');
  await feedback('HTTP 401');
  assert.equal((await state()).revision, before.revision);
  assert.equal((await state()).serviceRevisions[secondary], before.serviceRevisions[secondary]);
  await setControl(setup, 'API 密钥', syntheticKeys.rotated);
  const beforeDouble = requests.length;
  await render(() => {
    const submit = document.querySelector('.mc-setup-footer button');
    submit.click();
    submit.click();
  });
  await feedback('对话试发通过');
  assert.equal(requests.length - beforeDouble, 1);
  const { serviceRevisions } = await state();
  assert.equal(serviceRevisions[primary], before.serviceRevisions[primary]);
  assert.notEqual(serviceRevisions[secondary], before.serviceRevisions[secondary]);
  await useService(secondary);
  await setControl(setup, '服务地址', baseUrl + '/another-path');
  const count = requests.length;
  await button('获取模型');
  await feedback('密钥');
  assert.equal(requests.length, count);
  await button('取消');
  assert.equal((await state()).directory.services.find(item => item.id === secondary).baseUrl, baseUrl);
  check('失败不保存，重复点击只试发一次，换钥隔离，改址不发送旧密钥', { isolatedRotation: true, duplicateRequests: 0, wrongAddressRequests: 0 });
}

async function testAdvanced(profile) {
  if (!await render(selector => document.querySelector(selector)?.getAttribute('aria-expanded') === 'true', modelRow('main') + ' .mc-expand')) {
    await useModelPage('main');
  }
  await click(modelRow('main') + ' .mc-parameters > summary');
  await setControl(modelRow('main'), '上下文窗口', '131072');
  await save();
  assert.equal((await state()).contextWindowTokens, 131072);
  const downloads = path.join(profile, 'downloads');
  await page.command('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  await advancedPage('请求与配置');
  await click('.mc summary', '配置管理');
  await button('导出配置');
  const file = path.join(downloads, 'Scodex-models.json');
  const contents = await wait(() => fs.readFile(file, 'utf8'), 'Configuration export');
  const parsed = JSON.parse(contents);
  assert.equal(parsed.format, 'scodex-models-v1');
  assert.equal(parsed.settings.contextWindowTokens, 131072);
  assert.doesNotMatch(contents, /apiKey|serviceRevisions|serviceKeys|fixture-account/);
  parsed.settings.contextWindowTokens = 196608;
  const imported = path.join(downloads, 'import.json');
  await fs.writeFile(imported, JSON.stringify(parsed), { flag: 'wx' });
  const { root: { nodeId } } = await page.command('DOM.getDocument');
  const { nodeId: inputId } = await page.command('DOM.querySelector', { nodeId, selector: '.mc input[type="file"]' });
  assert.ok(inputId);
  await page.command('DOM.setFileInputFiles', { nodeId: inputId, files: [imported] });
  await feedback('已载入草稿');
  await save();
  const result = await state();
  assert.equal(result.contextWindowTokens, 196608);
  assert.equal(Object.keys(result.serviceRevisions).length, 2);
  check('高级参数可脱敏导出和导入保存', { contextWindowTokens: 196608, secretsExported: false });
  await setControl(modelRow('main'), '模型别名', '冲突时不得覆盖其他配置');
  await page.evaluate('window.scodex.getModelConnection().then(value => window.scodex.saveModelConnection({ ...value, reportUsage: true }))');
  await button('保存配置');
  await feedback('重新载入');
  assert.equal((await state()).directory.preferences.main.alias, '');
  await button('重新载入');
  await feedback('已恢复到保存的配置');
  assert.equal((await state()).reportUsage, true);
  assert.equal(await render(() => document.querySelector('.mc-more-content [role="switch"]').checked), true);
  check('并行保存冲突提示重载，保留另一份设置', { newerRevisionLoaded: true, staleOverwrite: false });
  const reliabilityScope = '.mc-reliability';
  assert.equal(await textOf(reliabilityScope + ' h3'), '连接与可靠性');
  const reliabilitySections = await render(() => [...document.querySelectorAll('.mc-reliability .mc-section h4')].map(node => node.textContent.trim()));
  assert.deepEqual(reliabilitySections, ['重试与超时设置', '超时配置', '任务恢复', '子任务调度', '备用线路与熔断']);
  assert.match(await textOf(reliabilityScope), /全局在线请求/);
  assert.match(await textOf(reliabilityScope), /结果未知的请求不自动重发/);
  const initialFailover = (await state()).directory.failover;
  assert.deepEqual([initialFailover.failureThreshold, initialFailover.errorRateThreshold, initialFailover.errorRateWindow,
    initialFailover.minimumSamples, initialFailover.cooldownSec, initialFailover.probeSuccesses], [9, 0.6, 20, 10, 60, 3]);
  check('备用线路熔断默认值可回读', { failureThreshold: 9, errorRateThreshold: 0.6, errorRateWindow: 20, minimumSamples: 10, probeSuccesses: 3 });

  await render(() => {
    const switches = [...document.querySelectorAll('.mc-reliability input[role="switch"]')];
    switches[0].click();
    switches[1].click();
    return switches.length;
  });
  await wait(() => render(() => {
    const switches = [...document.querySelectorAll('.mc-reliability input[role="switch"]')];
    return switches.length === 2 && !switches[0].checked && switches[1].checked;
  }), 'Reliability switch settings');
  await save();
  const toggledReliability = await state();
  assert.equal(toggledReliability.autoReconnect, false);
  assert.equal(toggledReliability.failoverEnabled, true);
  check('自动重连和备用线路开关保存回读', { autoReconnect: false, failoverEnabled: true });

  await setControl(reliabilityScope, '错误率阈值（%）', '75');
  await setControl(reliabilityScope, '错误率统计窗口（请求数）', '30');
  await setControl(reliabilityScope, '最小请求数', '24');
  await setControl(reliabilityScope, '恢复成功阈值', '2');
  await save();
  const configuredFailover = (await state()).directory.failover;
  assert.deepEqual([configuredFailover.errorRateThreshold, configuredFailover.errorRateWindow,
    configuredFailover.minimumSamples, configuredFailover.probeSuccesses], [0.75, 30, 24, 2]);
  check('备用线路错误率与恢复参数保存回读', { errorRateThreshold: 0.75, errorRateWindow: 30, minimumSamples: 24, probeSuccesses: 2 });

  await setControl(reliabilityScope, '最大自动重连次数', '11');
  const invalidRetry = await render(() => ({
    invalid: document.querySelector('.mc-reliability [aria-label="最大自动重连次数"]')?.getAttribute('aria-invalid'),
    alert: document.querySelector('.mc-reliability [role="alert"]')?.textContent || '',
  }));
  assert.equal(invalidRetry.invalid, 'true');
  assert.match(invalidRetry.alert, /retryLimit.*0—10/);
  await button('恢复此项推荐值', reliabilityScope);
  assert.equal(await valueOf('.mc-reliability [aria-label="最大自动重连次数"]'), '9');

  await setControl(reliabilityScope, '首次重连等待（秒）', '5');
  await setControl(reliabilityScope, '最大重连等待（秒）', '4');
  const invalidDelay = await textOf(reliabilityScope + ' [role="alert"]');
  assert.match(invalidDelay, /最大重连等待不能小于首次重连等待/);

  await button('恢复可靠性推荐值', reliabilityScope);
  await save();
  const restoredReliability = await state();
  const recommendedReliability = { ...RELIABILITY_DEFAULTS,
    ...Object.fromEntries(Object.entries(EXECUTION_FIELDS).map(([key, field]) => [key, field.default])) };
  for (const [key, value] of Object.entries(recommendedReliability)) {
    assert.equal(restoredReliability[key], value, 'Recommended reliability setting: ' + key);
  }
  assert.deepEqual([restoredReliability.directory.failover.enabled, restoredReliability.directory.failover.failureThreshold,
    restoredReliability.directory.failover.errorRateThreshold, restoredReliability.directory.failover.errorRateWindow,
    restoredReliability.directory.failover.minimumSamples, restoredReliability.directory.failover.cooldownSec,
    restoredReliability.directory.failover.probeSuccesses], [false, 9, 0.6, 20, 10, 60, 3]);
  check('可靠性分组、无效反馈及全部推荐值恢复保存回读', { settingCount: Object.keys(recommendedReliability).length });

  await setControl(reliabilityScope, '最大自动重连次数', '3');
  await setControl(reliabilityScope, '重连间隔策略', 'fixed');
  await setControl(reliabilityScope, '首次重连等待（秒）', '2');
  await setControl(reliabilityScope, '最大重连等待（秒）', '10');
  await save();
  const savedReliability = await state();
  const expectedReliability = { retryLimit: 3, autoReconnect: true, failoverEnabled: false,
    reconnectStrategy: 'fixed', reconnectInitialDelaySec: 2, reconnectMaxDelaySec: 10 };
  for (const [key, value] of Object.entries(expectedReliability)) {
    assert.equal(savedReliability[key], value, 'Saved reliability setting: ' + key);
  }
  check('可靠性单项修改保存并回读', { settingCount: Object.keys(expectedReliability).length });
}

const opener = 'summary[aria-label="模型与执行选项"]';
const chooser = '.composer-execution-options[open] .mc-chooser';
const composerInput = '[aria-label="输入工作内容"]';
const pick = async (mode, model) => {
  await pointer(opener);
  await pointer(chooser + ' [data-mode="' + mode + '"][data-id="' + model + '"]');
  await wait(() => focused(composerInput), 'Composer focus restored');
  assert.equal(await render(() => document.querySelector('.composer-execution-options').open), false);
  assert.match(await textOf(opener), new RegExp(model));
};
const automaticDefault = async model => {
  assert.equal(await textOf('.composer-model-preview'), '自动');
  await pointer(opener);
  assert.equal(await render(() => document.querySelector('.mc-auto-choice').ariaPressed), 'true');
  await pointer(chooser + ' .mc-execution-more > summary');
  await setControl(chooser + ' [aria-label="执行路线"]', null, 'configured');
  await key('Escape', 27);
  assert.match(await textOf(opener), new RegExp(model), 'Automatic fallback retains the new chat default');
};
async function testChat(secondary, workspace) {
  await click('[aria-label="新聊天"]');
  await wait(() => textOf(opener), 'Chat composer');
  await automaticDefault(modelIds[0]);
  await page.command('Emulation.setFocusEmulationEnabled', { enabled: true });
  await pick('mode4', modelIds[3]);
  await submitChat('请回复一句问候');
  assert.ok(requests.some(item => item.method === 'POST' && item.model === modelIds[3] && item.account === 'rotated'));
  await render(selector => document.querySelector(selector).focus(), opener);
  await key('Enter', 13);
  await wait(() => textOf(chooser), 'Open model chooser by keyboard');
  await setControl(chooser + ' [aria-label="快速搜索模型"]', null, modelIds[3]);
  await render(selector => document.querySelector(selector).focus(), chooser + ' input[type="search"]');
  await key('Escape', 27);
  assert.equal(await focused(opener), true);
  assert.equal(await render(() => document.querySelector('.composer-execution-options').open), false);
  await key('Enter', 13);
  await wait(() => render(() => Boolean(document.querySelector('.composer-execution-options[open] [data-mode="mode4"]'))), 'Quick list reopened');
  assert.equal(await valueOf(chooser + ' input[type="search"]'), '');
  await render(selector => document.querySelector(selector).focus(), chooser + ' input[type="search"]');
  await setControl(chooser + ' input[type="search"]', null, modelIds[3]);
  await key('ArrowDown', 40);
  await wait(() => focused(chooser + ' [data-mode="mode4"]'), 'Search moves to configured model');
  await key('Enter', 13);
  await wait(() => focused(composerInput), 'Keyboard model selection returns focus');
  check('当前聊天两次指针切换，收起并恢复输入，键盘搜索可选择和退出', { clicks: 2, model: modelIds[3], account: 'rotated' });

  await setControl(composerInput, null, failedPrompt);
  await click('[aria-label="发送消息"]');
  const repair = '.message-error .repair-connection:not(.continue-message)';
  await wait(() => textOf(repair), 'Failed chat offers a repair button', 20000);
  const draft = '草稿继续保留，连接修复后不自动发送';
  await setControl(composerInput, null, draft);
  const attachment = path.join(workspace, '修复连接验收.txt');
  await fs.writeFile(attachment, 'This is a synthetic attachment.', { flag: 'wx' });
  const { root: { nodeId } } = await page.command('DOM.getDocument');
  const { nodeId: fileInput } = await page.command('DOM.querySelector', { nodeId, selector: '[aria-label="选择聊天附件"]' });
  await page.command('DOM.setFileInputFiles', { nodeId: fileInput, files: [attachment] });
  const readyAttachment = '.composer-attachment-list .chat-file-card:not(.composer-pending-attachment)';
  const attachmentCard = await wait(async () => {
    const card = await textOf(readyAttachment);
    return card.includes('修复连接验收.txt') && card.includes('正文已解析') && card;
  }, 'Attachment fully parsed');
  const before = await state();
  const count = requests.length;
  await pointer(repair);
  assert.equal(await activeService(), secondary);
  assert.match(await textOf('.mc-setup-title'), /验收账号 B/);
  assert.equal(await valueOf(setup + ' input[placeholder^="从列表选择"]'), modelIds[3]);
  await wait(() => focused(setup + ' input[type="password"]'), 'Authentication error focuses API key');
  await clickText(setup, '试发并返回聊天');
  await wait(() => focused(composerInput), 'Return after repair');
  assert.equal(await valueOf(composerInput), draft);
  assert.equal(await textOf(readyAttachment), attachmentCard);
  assert.equal(requests.length, count + 1);
  assert.equal(requests.at(-1).model, modelIds[3]);
  assert.equal(requests.at(-1).account, 'rotated');
  assert.equal((await state()).serviceRevisions[secondary], before.serviceRevisions[secondary]);
  assert.ok(await textOf(repair));
  check('从失败消息一次直达，试发后返回原草稿和附件，只发送一次测试', { clicksToRepair: 1, sameAccount: true, sameModel: true, draftAndAttachmentKept: true, resent: false });

  await click('[aria-label="移除附件 修复连接验收.txt"]');
  await setControl(composerInput, null, '');
  await click('[aria-label="新聊天"]');
  await pick('mode4', modelIds[3]);
  await setControl(composerInput, null, holdPrompt);
  await click('[aria-label="发送消息"]');
  await wait(() => requests.at(-1)?.delayed, 'Started a held reply', 15000);
  const held = requests.at(-1);
  const afterHold = requests.length;
  assert.equal(pendingTests.size, 1);
  await pick('subagent', modelIds[1]);
  assert.equal(await render(() => Boolean(document.querySelector('.mc-chooser').dataset.pendingMode)), false);
  assert.equal(requests.length, afterHold);
  assert.equal(pendingTests.size, 1);
  const switchButton = '[aria-label="让所选模型接续当前任务"]';
  await pointer(switchButton);
  const handoff = await wait(() => requests.slice(afterHold).find(item => item.model === modelIds[1]), 'Reconnected executor reaches destination', 12000);
  assert.equal(handoff.path, '/v1/responses');
  assert.equal(handoff.account, 'rotated');
  await wait(() => render(() => !document.querySelector('[aria-label="停止生成"]')), 'Handoff finish');
  await wait(() => pendingTests.size === 0, 'Previous running request released');
  assert.equal(held.cancelled, true, 'Handoff must release the previous request before the fixture timeout');
  assert.ok((await textOf('.message-list')).includes(reply));
  check('运行中选模不接续，单独操作才发出接续指令', { clicksToSelect: 2, noAutomaticSwitch: true, separateHandoff: true, previousRequestCancelled: held.cancelled });

  await openSettings();
  await chooseDefault('mode5');
  await backToChat();
  assert.match(await textOf(opener), new RegExp(modelIds[1]));
  await click('[aria-label="新聊天"]');
  await automaticDefault(modelIds[4]);
  const pendingDraft = '未发送的草稿保留原来选择的模型';
  await setControl(composerInput, null, pendingDraft);
  await pointer(opener);
  assert.equal(await valueOf(chooser + ' input[type="search"]'), '');
  await pointer('.mc-chooser button[aria-label="模型与连接"]');
  await chooseDefault('main');
  await pointer('[aria-label="关闭模型与连接"]');
  await wait(() => focused(composerInput), 'Unsent draft keeps focus');
  assert.equal(await valueOf(composerInput), pendingDraft);
  assert.match(await textOf(opener), new RegExp(modelIds[4]));
  await setControl(composerInput, null, '');
  check('更换默认后现有聊天保持所选模型，新聊天使用新默认', { existing: modelIds[1], newChat: modelIds[4] });
}

async function submitChat(prompt) {
  await setControl('[aria-label="输入工作内容"]', null, prompt);
  await click('[aria-label="发送消息"]');
  await wait(async () => (await textOf('.message-list')).includes(reply), 'Loopback chat reply', 45_000);
  await wait(() => render(() => !document.querySelector('[aria-label="停止生成"]')), 'Chat completion', 45_000);
}

async function testRoutedChats() {
  const general = '.mc select[aria-label="通用对话与办公"]';
  await openSettings();
  await advancedPage('选路与协作');
  await setControl(general, null, '');
  await save();
  const cases = [
    ['默认', '你好，请回复一句问候。', 0, '/v1/chat/completions', 'primary'],
    ['通用对话与办公', '你好，请回复另一句问候。', 1, '/v1/responses', 'rotated'],
    ['代码与工具', '编写 Python 脚本示例，直接在聊天中展示。', 3, '/v1/chat/completions', 'rotated'],
    ['翻译与摘要', '翻译：Hello world', 2, '/v1/messages', 'primary'],
  ];
  const evidence = [];
  for (const [name, prompt, index, path, account] of cases) {
    if (index === 1) {
      await openSettings();
      await advancedPage('选路与协作');
      await setControl(general, null, 'subagent');
      await save();
    }
    if (await render(() => Boolean(document.querySelector('.settings-category')))) await backToChat();
    await click('[aria-label="新聊天"]');
    const first = requests.length;
    await setControl('[aria-label="输入工作内容"]', null, prompt);
    await pointer('.composer-execution-options > summary');
    await wait(async () => (await textOf('.mc-turn-preview')).includes(modelIds[index]), 'Local turn preview');
    assert.equal(requests.length, first, 'Turn preview must not contact a model');
    await key('Escape', 27);
    await sendTurn(prompt);
    await wait(async () => {
      if ((await textOf('.agent-approval')).includes('发送资料')) {
        assert.equal(requests.length, first);
        await clickText('.agent-approval-actions', '允许本轮发送');
      }
      return (await textOf('.message-list')).includes(reply);
    }, 'Routed loopback reply: ' + name, 20000);
    await wait(() => render(() => !document.querySelector('[aria-label="停止生成"]')), 'Routed turn finished');
    const actual = requests.slice(first).filter(item => item.method === 'POST');
    assert.ok(actual.length, name);
    for (const item of actual) {
      assert.equal(item.model, modelIds[index], name);
      assert.equal(item.path, path, name);
      assert.equal(item.account, account, name);
      assert.equal(item.viaProxy, account === 'rotated', name + ' per-service proxy');
    }
    await revealLastActivity();
    await pointer('.assistant-message:last-child .turn-execution summary');
    const execution = await textOf('.assistant-message:last-child .turn-execution');
    assert.ok(execution.includes(modelIds[index]) && execution.includes('总耗时') && execution.includes('已完成'), execution);
    evidence.push({ purpose: name, model: modelIds[index], path, account, calls: actual.length, localPreview: true, execution });
  }
  check('四种用途的聊天请求抵达相应服务账号和协议', evidence);
}


async function updateSandboxConnection(change) {
  const preceding = await render(() => performance.timeOrigin);
  const saved = await render(async change => {
    const current = await window.scodex.getModelConnection();
    return window.scodex.saveModelConnection({ ...current, ...change,
      directory: { ...current.directory,
        ...(change.preferences && { preferences: { ...current.directory.preferences, ...change.preferences } }),
        ...(change.proxyService && { services: current.directory.services.map(item => item.id === change.proxyService.id ? { ...item, proxyUrl: change.proxyService.url } : item) }) } });
  }, change);
  await page.command('Page.reload');
  await wait(() => render(previous => performance.timeOrigin !== previous && Boolean(document.querySelector('.reference-new-chat:not(:disabled)')), preceding), 'Isolated settings refreshed');
  return saved;
}
const lastReply = '.message-list .assistant-message:last-child';
const lastDetails = lastReply + ' .turn-execution';
async function revealLastActivity() {
  const summary = lastReply + ' .assistant-activity:not([open]) > summary';
  if (await render(selector => Boolean(document.querySelector(selector)), summary)) await pointer(summary);
  const allRecords = lastReply + ' .transcript-process[open] [data-process-action="all"]';
  if (await render(selector => Boolean(document.querySelector(selector)), allRecords)) await pointer(allRecords);
}
async function settleDetails(label) {
  await wait(() => render(() => !document.querySelector('[aria-label="停止生成"]')), 'Turn finished before inspecting details', 20000);
  await revealLastActivity();
  await wait(async () => (await textOf(lastDetails + ' summary')).includes(label)
    && await render(() => !document.querySelector('[aria-label="停止生成"]')), 'Turn completed: ' + label, 20000);
  await click(lastDetails + ':not([open]) > summary');
  return textOf(lastDetails);
}
async function newManualMain() {
  await click('[aria-label="新聊天"]');
  await pick('main', modelIds[0]);
}
async function sendTurn(text) {
  await setControl(composerInput, null, text);
  await click('[aria-label="发送消息"]');
}
async function testProxyRecovery(accounts, blockedProxyUrl, workingProxyUrl) {
  await updateSandboxConnection({ retryLimit: 0, proxyService: { id: accounts.secondary, url: blockedProxyUrl } });
  await click('[aria-label="新聊天"]');
  await pick('mode4', modelIds[3]);
  const before = requests.length, blocked = proxyAttempts.blocked;
  await sendTurn('验证代理返回无来源标记的 HTTP 502。');
  const unknown = await settleDetails('未完成');
  assert.match(unknown, /送达或完成状态未知.*HTTP 502/u);
  assert.equal(requests.length, before);
  assert.ok(proxyAttempts.blocked > blocked);
  const repair = lastReply + ' .repair-connection:not(.continue-message)';
  assert.equal(await render(selector => Boolean(document.querySelector(selector)), repair), false);
  assert.match(await textOf(lastReply + ' .message-error'), /继续原任务/u);
  check('经过代理的普通 502 保持结果未知，只提供续接，未绕开代理', { reachedModel: false });

  const refusedPort = await freePort();
  await updateSandboxConnection({ proxyService: { id: accounts.secondary, url: 'http://127.0.0.1:' + refusedPort } });
  await click('[aria-label="新聊天"]');
  await pick('mode4', modelIds[3]);
  await sendTurn('验证发送前无法与独立代理建立连接。');
  const known = await settleDetails('未完成');
  assert.match(known, /独立代理.*确认未发出/u);
  assert.equal(requests.length, before);
  await click(repair);
  assert.equal(await activeService(), accounts.secondary);
  await click('[aria-label="关闭模型与连接"]');
  await updateSandboxConnection({ proxyService: { id: accounts.secondary, url: workingProxyUrl } });
  check('确认未发出的代理连接失败可修复原账号，未绕开代理', { reachedModel: false, correctService: true });
}

async function testTurnExecution(accounts, profile, executableContext, blockedProxyUrl, proxyUrl) {
  await updateSandboxConnection({ preferences: { main: { inputRate: 1000, outputRate: 2000 } } });
  await newManualMain();
  const ordinary = requests.length;
  await sendTurn(durableText);
  const firstDetails = await settleDetails('已完成');
  assert.match(firstDetails, /主请求 1 次.*输入 12.*输出 7.*¥0.0260/s);
  assert.equal(requests.length - ordinary, 1);
  const turn = await render(async () => (await window.scodex.getModelUsage()).records[0]);
  assert.ok(Math.abs(turn.estimatedCost - 0.026) < 1e-10);
  await clickText(lastDetails, '查看本轮用量');
  await wait(async () => (await textOf('.mc-more-content')).includes('本轮调用') && (await textOf('.mc-more-content')).includes('估算 ¥0.0260'), 'Opens this turn usage');
  await click('[aria-label="关闭模型与连接"]');
  await updateSandboxConnection({ preferences: { main: { inputRate: 0, outputRate: 0 } } });
  const matches = await render(id => window.scodex.getModelUsage(id), turn.turnId);
  assert.equal(matches.requests, 1);
  assert.equal(matches.records[0].callId, turn.callId);
  assert.equal(matches.records[0].estimatedCost, turn.estimatedCost);
  check('普通发送一次，回复直达本轮用量，后来修改价格不改写历史', { additionalClicks: 0, mainCalls: 1, usage: 19, sameCallId: true, pricePreserved: true });

  await pick('mode4', modelIds[3]);
  const beforeShare = requests.length;
  await sendTurn('验证换到另一账号前的资料确认。');
  await wait(async () => (await textOf('.agent-approval')).includes('发送资料'), 'Cross-account consent');
  assert.equal(requests.length, beforeShare);
  await clickText('.agent-approval-actions', '拒绝');
  await settleDetails('未完成');
  assert.equal(requests.length, beforeShare);
  await sendTurn('只在允许后向另一账号发送历史。');
  await wait(async () => (await textOf('.agent-approval')).includes('发送资料'), 'Second cross-account consent');
  assert.equal(requests.length, beforeShare);
  await clickText('.agent-approval-actions', '允许本轮发送');
  await settleDetails('已完成');
  assert.equal(requests.length, beforeShare + 1);
  assert.equal(requests.at(-1).account, 'rotated');
  check('跨账号历史需明确授权，拒绝零出站，允许只发送一次', { noRequestBeforeApproval: true, refusedRequests: 0, approvedRequests: 1 });

  // These assertions isolate error presentation and prove no replay for each response.
  // The five-reconnect policy has separate coverage in model-recovery-policy.test.mjs.
  await updateSandboxConnection({ retryLimit: 0 });
  const failures = [];
  for (const [code, label] of [[401, '服务授权'], [404, '接口或模型未找到'], [429, '配额或限流'], [502, '送达或完成状态未知'], [503, '送达或完成状态未知']]) {
    await newManualMain();
    const start = requests.length;
    await sendTurn('回环故障 ' + code);
    const details = await settleDetails('未完成');
    assert.ok(details.includes(label) && details.includes('HTTP ' + code), details);
    if (code === 429) assert.match(details, /建议等待 17 秒/);
    assert.equal(requests.length, start + 1);
    assert.equal(requests.at(-1).status, code);
    failures.push(code);
  }
  await newManualMain();
  const startPartial = requests.length;
  await sendTurn('回环流中断');
  const failed = await settleDetails('未完成');
  assert.match(failed, /响应流中断/);
  assert.match(failed, /响应未完成/);
  assert.match(failed, /已收响应头/);
  assert.match(await textOf(lastReply), new RegExp(partialText));
  assert.equal(requests.length, startPartial + 1);
  check('401、404、429、502、503 及中断流均不自动重发，保留已收正文', { failures, attemptsPerCase: 1, keptPartial: true });

  await testProxyRecovery(accounts, blockedProxyUrl, proxyUrl);

  const lastCollaboration = lastDetails + ' [aria-label="只读协作结果"]';
  await page.command('Emulation.setDeviceMetricsOverride', { width: 560, height: 660, deviceScaleFactor: 1.25, mobile: false });
  await newManualMain();
  await pointer(opener);
  const quickLayout = await wait(() => render(() => {
    const pane = document.querySelector('.composer-execution-options[open] .mc-chooser');
    const quick = pane?.querySelector('.mc-quick-collaboration');
    return quick && { client: pane.clientWidth, scroll: pane.scrollWidth, scale: devicePixelRatio,
      targetAccessible: [...quick.querySelectorAll('button')].every(item => !item.disabled) };
  }), 'Narrow collaboration picker');
  assert.ok(Math.abs(quickLayout.scale - 1.25) < 1e-6, 'Device scale factor is 1.25 within Chromium float precision');
  assert.ok(quickLayout.targetAccessible && quickLayout.scroll <= quickLayout.client + 1);
  await key('Escape', 27);
  await page.command('Emulation.clearDeviceMetricsOverride');
  check('窄窗口的两项协作按钮可达且没有横向溢出', quickLayout);
  async function chooseQuick(label) {
    await pointer(opener);
    await wait(async () => (await textOf('.composer-execution-options[open] .mc-quick-collaboration')).includes(label), 'Opened read-only collaboration');
    await clickText('.mc-quick-collaboration', label);
    await wait(async () => (await textOf('.mc-quick-collaboration')).includes('额外 1 次'), 'Exact collaboration budget');
    await key('Escape', 27);
  }
  await newManualMain();
  await sendTurn(durableText);
  await settleDetails('已完成');
  for (const [kind, prompt, label] of [['加复核', '协作回环复核', '已完成'], ['并行对比', '协作回环对比', '已完成'], ['并行对比', '协作回环拒绝', '未完成'], ['加复核', '协作回环停止', '已停止']]) {
    await chooseQuick(kind);
    const beforeCase = requests.length;
    await sendTurn(prompt);
    if (label === '已停止') {
      await wait(() => requests.slice(beforeCase).find(row => row.quick && row.delayed), 'Optional lane reached loopback');
      assert.match(await textOf(lastReply), new RegExp(reply));
      await settleDetails('已完成');
      await clickText(lastDetails, '停止辅助角色');
    }
    if (label !== '已停止') await settleDetails('已完成');
    await wait(async () => (await textOf(lastCollaboration)).includes(label), 'Late collaboration status');
    const details = await textOf(lastDetails);
    const branch = await textOf(lastCollaboration);
    assert.ok(branch.includes(label), branch);
    assert.match(await textOf(lastReply), new RegExp(reply));
    if (label === '已完成') assert.match(branch, new RegExp(optionalText));
    assert.match(details, /主请求 1 次.*协作 1 次/s);
    const exchanges = requests.slice(beforeCase);
    assert.equal(exchanges.length, 2);
    const participant = exchanges.find(row => row.quick);
    assert.equal(participant.hasTools, false);
    assert.equal(participant.outputBudget, 512);
    assert.equal(participant.historyWasSent, false);
    assert.deepEqual(participant.scope, kind === '加复核' ? ['question', 'answer'] : ['question']);
    assert.equal(participant.usedPrimaryAnswer, kind === '加复核');
    if (label === '已停止') await wait(() => participant.cancelled, 'Optional request cancelled');
  }
  await chooseQuick('加复核');
  await pointer(opener);
  await wait(async () => (await textOf('.composer-execution-options[open] .mc-quick-collaboration')).includes('取消协作'), 'Reopened collaboration draft');
  await clickText('.mc-quick-collaboration', '取消协作');
  await key('Escape', 27);
  const noCollab = requests.length;
  await sendTurn('取消预选后的单模型消息。');
  await settleDetails('已完成');
  assert.equal(requests.length, noCollab + 1);
  assert.equal(await textOf(lastCollaboration), '');
  check('可选协作只读，额外至多一次，失败或停止仍保留主回复', { review: true, compare: true, optionalFailure: true, cancelRunning: true, cancelDraft: true, callsPerEnabledTurn: 2 });

  await quit();
  await start(profile, executableContext);
  const reopened = await render(id => window.scodex.getModelUsage(id), turn.turnId);
  assert.equal(reopened.requests, 1);
  assert.equal(reopened.records[0].callId, turn.callId);
  assert.equal(reopened.records[0].estimatedCost, matches.records[0].estimatedCost);
  const refreshed = await settleDetails('已完成');
  assert.match(refreshed, /主请求 1 次/);
  check('重开保留本轮执行、调用标识与历史价格', { callIdPreserved: true, historyPreserved: true });

  await updateSandboxConnection({ contextWindowTokens: 4096 });
  await newManualMain();
  const beforeOverrun = requests.length;
  await sendTurn('界面回环测试，保留的本轮输入。'.repeat(2200));
  const protectedDetails = await settleDetails('未完成');
  assert.match(protectedDetails, /超过窗口，未发送主请求/);
  assert.equal(requests.length, beforeOverrun);
  check('当前输入超过容量时停止在本地，主请求和账目均未创建', { networkRequests: 0, localBudgetVisible: true });
}

async function testRoleCollaboration(accounts, profile, executableContext, workspace) {
  const picker = '.composer-execution-options[open] .mc-chat-roles[open]';
  const chooser = '[aria-label="协作模型数量"]';
  const roleResult = lastDetails + ' [aria-label="角色协作结果"]';
  const confirm = 'dialog.mc-role-confirm[open]';
  const openRoles = async () => {
    if (!await render(() => Boolean(document.querySelector('.composer-execution-options[open]')))) await pointer(opener);
    if (!await render(() => Boolean(document.querySelector('.mc-chat-roles[open]')))) await pointer('.mc-chat-roles > summary');
    await wait(() => render(selector => Boolean(document.querySelector(selector)), picker + ' ' + chooser), 'Composer role selector');
  };
  const tier = async value => {
    await openRoles();
    if (value === 1 && await valueOf(picker + ' ' + chooser) === '1') await setControl(picker + ' ' + chooser, null, '2');
    await setControl(picker + ' ' + chooser, null, String(value));
  };
  const closePicker = () => key('Escape', 27);
  const confirmRoles = async () => {
    const shown = await wait(() => textOf(confirm), 'Role send confirmation');
    assert.match(shown, /额外请求上限/);
    await clickText(confirm, '确认协作并发送');
    return shown;
  };
  const settleRoles = async (status = '已完成') => {
    await settleDetails(status);
    await wait(async () => (await textOf(roleResult)).includes('调用预算已用') && !await render(selector =>
      Boolean(document.querySelector(selector + ' [data-status="running"], ' + selector + ' [data-status="planned"]')), roleResult), 'All role records settle', 18000);
    return textOf(roleResult);
  };

  await backToChat();
  if (artifactOnly) {
    await newManualMain();
    await tier(5);
    await click(picker + ' [aria-label="必需结果复核"]');
    await click(picker + ' [aria-label="必需反例复核"]');
    await closePicker();
    const before = requests.length;
    await sendTurn(roleArtifactPrompt);
    await confirmRoles();
    assert.doesNotMatch(await settleRoles(), /待验收/);
    const contents = await fs.readFile(path.join(workspace, roleArtifactName));
    assert.equal(contents.toString('utf8'), roleArtifactText);
    const fileHash = createHash('sha256').update(contents).digest('hex');
    const artifactVersion = createHash('sha256').update(JSON.stringify([[roleArtifactName, fileHash]])).digest('hex');
    const wire = requests.slice(before);
    const writer = wire.filter(row => row.artifactPrimary);
    assert.equal(writer.length, 2);
    const primaryCalls = wire.filter(row => !row.roleVersion);
    assert.ok(primaryCalls.every(row => row.model === modelIds[0]));
    assert.equal(writer[0].artifactToolReturned, false);
    assert.equal(writer[1].artifactToolReturned, true);
    const reviews = wire.filter(row => Number.isInteger(row.changedFiles));
    assert.equal(reviews.length, 2);
    assert.equal(reviews[0].roleVersion, reviews[1].roleVersion);
    for (const review of reviews) {
      assert.equal(review.changedFiles, 1);
      assert.equal(review.artifactVersion, artifactVersion);
      assert.equal(review.answerPresent, true);
      assert.equal(review.hasTools, false);
    }
    check('主控独立写入隔离项目，两位只读复核收到相同的实际文件指纹', { fileCount: 1, fileHash, artifactVersion, primaryCalls: primaryCalls.length, reviewCalls: reviews.length });
    return;
  }
  const tiers = [];
  for (let n = 1; n <= 6; n++) {
    await newManualMain();
    await tier(n);
    if (n === 6) {
      await page.command('Emulation.setDeviceMetricsOverride', { width: 560, height: 660, deviceScaleFactor: 1.25, mobile: false });
      const layout = await render(() => {
        const panel = document.querySelector('.mc-chooser');
        return { client: panel.clientWidth, scroll: panel.scrollWidth, scale: devicePixelRatio };
      });
      assert.ok(Math.abs(layout.scale - 1.25) < 1e-6, 'Device scale factor is 1.25 within Chromium float precision');
      assert.ok(layout.scroll <= layout.client + 1, JSON.stringify(layout));
      const shot = await page.command('Page.captureScreenshot', { format: 'png' });
      await fs.writeFile(path.join(output, 'roles-composer.png'), Buffer.from(shot.data, 'base64'), { flag: 'wx' });
      check('窄窗口 125% 角色面板可用且没有横向溢出', layout);
      await page.command('Emulation.clearDeviceMetricsOverride');
      await setControl(picker, '主控模型', 'mode4');
      assert.match(await textOf(opener), new RegExp(modelIds[3]));
      await click(picker + ' [aria-label="必需结果复核"]');
      await click(picker + ' [aria-label="必需反例复核"]');
    }
    await closePicker();
    const before = requests.length;
    await sendTurn('协作档位 ' + n + '，回答一个合成问题。');
    if (n >= 4) {
      const shown = await wait(() => textOf(confirm), 'High-tier confirmation');
      assert.equal(requests.length, before, 'High-tier cannot dispatch before confirmation');
      const expected = n === 6 ? modelIds[3] : modelIds[0];
      assert.ok(shown.includes(expected));
      await confirmRoles();
    }
    const detail = await settleRoles();
    assert.match(detail, new RegExp(n + ' 模型'));
    assert.ok(!detail.includes('待验收'));
    const wire = requests.slice(before);
    assert.equal(wire.length, n, JSON.stringify(wire));
    assert.equal(wire.filter(item => item.roleVersion).length, n - 1);
    assert.equal(wire.find(item => !item.roleVersion).model, n === 6 ? modelIds[3] : modelIds[0]);
    for (const call of wire.filter(item => item.roleVersion)) {
      assert.equal(call.hasTools, false);
      assert.equal(call.outputBudget, 512);
      assert.equal(call.historyWasSent, false);
    }
    if (n === 6) {
      assert.equal(new Set(wire.map(item => item.model)).size, 6);
      const reviews = wire.filter(item => item.usedPrimaryAnswer);
      assert.equal(reviews.length, 2);
      assert.equal(reviews[0].roleVersion, reviews[1].roleVersion);
      assert.equal(reviews[0].artifactVersion, reviews[1].artifactVersion);
    }
    tiers.push({ tier: n, totalCalls: wire.length, primary: wire.find(item => !item.roleVersion).model, reviewed: wire.filter(item => item.usedPrimaryAnswer).length });
  }
  check('六档主流程按所选主控和辅助角色发出 1 至 6 次请求，复核共用版本', tiers);

  await newManualMain();
  await tier(2);
  await setControl(picker + ' select[aria-label="结果复核模型"]', null, 'subagent');
  await closePicker();
  const cancelledBefore = requests.length;
  await sendTurn('协作跨账号取消，草稿应保留。');
  assert.match(await wait(() => textOf(confirm), 'Cross-account preview'), /验收账号 B.*其他账号/s);
  await clickText(confirm, '返回修改');
  assert.equal(requests.length, cancelledBefore);
  assert.match(await valueOf(composerInput), /草稿应保留/);
  await click('[aria-label="发送消息"]');
  await confirmRoles();
  await settleRoles();
  const allowed = requests.slice(cancelledBefore);
  assert.equal(allowed.find(item => item.roleVersion).account, 'secondary');
  assert.equal(allowed.find(item => item.roleVersion).viaProxy, true);
  check('跨账号预览可撤销且零请求，确认后走原账号和独立代理', { beforeConfirm: 0, afterConfirm: allowed.length });

  await newManualMain();
  const file = path.join(workspace, '角色取证.txt');
  await fs.writeFile(file, '合成取证材料\nsk-fixture_credential_marker', { flag: 'wx' });
  const { root: { nodeId } } = await page.command('DOM.getDocument');
  const { nodeId: fileInput } = await page.command('DOM.querySelector', { nodeId, selector: '[aria-label="选择聊天附件"]' });
  await page.command('DOM.setFileInputFiles', { nodeId: fileInput, files: [file] });
  await wait(async () => (await textOf('.composer-attachment-list .chat-file-card')).includes('正文已解析'), 'Role attachment ready');
  await tier(3);
  await setControl(picker + ' select[aria-label="结果复核模型"]', null, 'subagent');
  await click(picker + ' .mc-role-check input');
  await click(picker + ' [aria-label="必需事实取证"]');
  await closePicker();
  const evidenceBefore = requests.length;
  await sendTurn('从这份合成资料提取一条事实。');
  assert.match(await confirmRoles(), /角色取证\.txt/);
  await settleRoles();
  const evidenceCalls = requests.slice(evidenceBefore).filter(item => item.roleVersion);
  assert.equal(evidenceCalls.length, 2);
  assert.equal(evidenceCalls.find(item => !item.usedPrimaryAnswer).hasExcerpts, true);
  assert.ok(evidenceCalls.find(item => !item.usedPrimaryAnswer).inputWasRedacted);
  assert.equal(evidenceCalls.find(item => item.usedPrimaryAnswer).hasExcerpts, false);
  check('文字附件摘录仅发给获选取证角色并脱敏，复核接收同轮回复节选', { recipients: evidenceCalls.map(({ model, hasExcerpts }) => ({ model, hasExcerpts })) });

  await newManualMain();
  await tier('auto');
  await closePicker();
  const autoBefore = requests.length;
  await sendTurn('验证自动协作预算');
  await settleRoles();
  const automatic = requests.slice(autoBefore);
  assert.equal(automatic.length, 3);
  assert.ok(automatic.every(item => item.account === 'primary'));
  check('自动档上限两个辅助请求，同账号内自动配对', { calls: automatic.length });

  await newManualMain();
  await tier(3);
  for (const label of ['结果复核', '事实取证']) {
    await click(picker + ' [aria-label="必需' + label + '"]');
    await setControl(picker + ' select[aria-label="' + label + '模型"]', null, 'advisor');
  }
  await closePicker();
  const duplicateBefore = requests.length;
  await sendTurn('重复模型应保留待验收。');
  const missing = await settleRoles();
  assert.match(missing, /其他参与者是同一模型/);
  assert.match(await textOf(lastDetails + ' summary'), /待验收/);
  assert.equal(requests.length - duplicateBefore, 2);
  check('手动重复模型保留失败原因和待验收，单个实际模型不吃两份预算', { calls: 2 });

  await newManualMain();
  await tier(2);
  await closePicker();
  const waitBefore = requests.length;
  await sendTurn('协作六档延迟复核');
  const pending = await wait(() => requests.slice(waitBefore).find(item => item.roleVersion && item.delayed), 'Delayed review request');
  await settleDetails('已完成');
  assert.match(await textOf(lastDetails + ' summary'), /辅助角色仍在运行/);
  await clickText(lastDetails, '停止辅助角色');
  await wait(() => pending.cancelled || pending.timedOut, 'Review request closed at loopback');
  assert.equal(pending.cancelled, true, 'Review request must close before the fixture timeout');
  await wait(async () => (await textOf(roleResult)).includes('已停止'), 'Cancelled auxiliary record');
  assert.match(await textOf(lastReply), new RegExp(reply));
  check('主回复先完成，可在原消息停止仍在等待的可选复核', { responsePreserved: true, cancelled: true });

  await newManualMain();
  await tier(2);
  await setControl(picker, '主控模型', 'mode4');
  await closePicker();
  const switchBefore = requests.length;
  await sendTurn(holdPrompt);
  const original = await wait(() => requests.slice(switchBefore).find(item => item.delayed), 'Initial selected primary starts');
  await pick('subagent', modelIds[1]);
  assert.equal(requests.length - switchBefore, 1);
  await pointer('[aria-label="让所选模型接续当前任务"]');
  const switched = await settleRoles();
  await wait(() => original.cancelled, 'Previous primary aborted');
  assert.match(switched, /主控已更换/);
  assert.equal(requests.slice(switchBefore).filter(item => item.roleVersion).length, 0);
  assert.equal(requests.at(-1).model, modelIds[1]);
  check('切换聊天选模先保留当前执行，点击接续才换主控并停止原辅助分配', { oldCancelled: true, newModel: requests.at(-1).model });

  await newManualMain();
  await tier(3);
  await click(picker + ' [aria-label="必需事实取证"]');
  await closePicker();
  const resumeBefore = requests.length;
  await sendTurn('协作重开接续，同一个问题');
  const first = await wait(() => requests.slice(resumeBefore).find(item => item.resumeFirst), 'Primary begins after required evidence');
  await click('[aria-label="停止生成"]');
  await wait(() => first.cancelled, 'Primary abort reaches loopback');
  await settleRoles('已停止');
  assert.equal(requests.slice(resumeBefore).filter(item => item.roleVersion).length, 1);
  await render(() => new Promise(resolve => setTimeout(resolve, 850)));
  await quit();
  await start(profile, executableContext);
  const continueButton = '[aria-label="接续已停止的任务"]';
  await click(continueButton);
  const ended = await settleRoles();
  assert.match(ended, /事实取证.*已完成/s);
  const resumeWire = requests.slice(resumeBefore);
  assert.equal(resumeWire.filter(item => item.roleVersion && !item.usedPrimaryAnswer).length, 1, JSON.stringify(resumeWire));
  assert.equal(resumeWire.filter(item => item.roleVersion && item.usedPrimaryAnswer).length, 1, JSON.stringify(resumeWire));
  check('取消后退出重开，沿用已完成取证，只执行剩余主请求和复核', { beforeCalls: 2, afterCalls: resumeWire.length - 2 });

  await openSettings();
  await advancedPage('选路与协作');
  const defaults = '.mc-role-defaults';
  const revision = (await state()).revision;
  await setControl(defaults + ' ' + chooser, null, '2');
  await clickText(defaults, '保存协作默认');
  await feedback('已保存全局协作默认');
  await setControl(defaults, '保存范围', 'project');
  await setControl(defaults + ' ' + chooser, null, '3');
  await clickText(defaults, '保存协作默认');
  await feedback('已保存当前项目的协作默认');
  await quit();
  await start(profile, executableContext);
  const saved = await state();
  assert.equal(saved.revision, revision);
  assert.equal(saved.roleProfiles.global.count, 2);
  assert.equal(saved.roleProfiles.projects['model-fixture'].count, 3);
  await newManualMain();
  await openRoles();
  assert.equal(await valueOf(picker + ' ' + chooser), '3');
  await setControl(picker + ' ' + chooser, null, '1');
  await closePicker();
  const fallback = requests.length;
  await sendTurn('项目预设只覆盖这一轮');
  await settleRoles();
  assert.equal(requests.length - fallback, 1);
  await openRoles();
  assert.equal(await valueOf(picker + ' ' + chooser), '3');
  await closePicker();
  assert.equal(saved.directory.bindings.main, accounts.primary);
  check('全局和项目默认可保存并重开，手动单轮覆盖只消费一次，连接版本保持', { global: 2, project: 3, connectionRevision: revision });
}

async function seedRoleConnections(baseUrl, proxyUrl) {
  const accounts = { primary: 'svc-fixture-a', secondary: 'svc-fixture-b' };
  const before = await state();
  const config = { ...before, name: '验收账号 A', baseUrl, addresses: [baseUrl], directory: { ...before.directory, defaultMode: 'main',
    routes: { current: 'main' }, imageService: '', services: Object.entries(accounts).map(([name, id]) => ({
      id, name: name === 'primary' ? '验收账号 A' : '验收账号 B', baseUrl, proxyUrl: name === 'secondary' ? proxyUrl : '', models: modelIds,
    })), bindings: Object.fromEntries(modes.map((mode, i) => [mode, i % 2 ? accounts.secondary : accounts.primary])) },
    serviceKeys: { [accounts.primary]: syntheticKeys.primary, [accounts.secondary]: syntheticKeys.secondary },
  };
  for (const [i, id] of modes.entries()) {
    Object.assign(config, { [modeField(id, 'model')]: modelIds[i], [modeField(id, 'models')]: modelIds,
      [modeField(id, 'apiProtocol')]: protocols[i], [modeField(id, 'baseUrl')]: baseUrl, [modeField(id, 'routeEnabled')]: true });
  }
  const saved = await render(async (config, accounts) => {
    const title = (input, modelChannel) => window.scodex.testModelConnection({ ...input, modelChannel, verifyForSave: true });
    const a = await title(config, 'main'), b = await title(config, 'subagent');
    return window.scodex.saveModelConnection({ ...config, serviceVerificationTokens: { [accounts.primary]: a.verificationToken, [accounts.secondary]: b.verificationToken } });
  }, config, accounts);
  assert.deepEqual(saved.directory.bindings, config.directory.bindings);
  assert.equal(requests.length, 2);
  const timeOrigin = await render(() => performance.timeOrigin);
  await page.command('Page.reload');
  await wait(() => render(value => performance.timeOrigin !== value && Boolean(document.querySelector('.reference-new-chat:not(:disabled)')), timeOrigin), 'Fixture model settings loaded');
  await page.command('Emulation.setFocusEmulationEnabled', { enabled: true });
  return accounts;
}

async function keyPress(key, keyCode, text = '') {
  const event = { key, code: key, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
  await page.command('Input.dispatchKeyEvent', { ...event, type: 'keyDown', text, unmodifiedText: text });
  await page.command('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
}

async function testDiagnosticsAndLayout(primary, secondary) {
  await openSettings();
  await advancedPage('用量与诊断');
  await setControl('.mc', '检测模型', 'mode4');
  await button('快速检测');
  await feedback('检测通过 1 / 1');
  assert.equal(requests.at(-1).account, 'rotated');
  assert.equal(requests.at(-1).viaProxy, true);
  await button('完整检测');
  await feedback('检测通过 4 / 4');
  const retryDiagnostic = label => render(label => {
    const row = [...document.querySelectorAll('.mc-more-content[aria-label="用量与诊断"] > .mc-line')]
      .find(item => item.querySelector(':scope > span')?.firstChild?.textContent?.trim() === label);
    const retry = row?.querySelector(':scope > button');
    if (!retry || retry.matches(':disabled')) return false;
    retry.click();
    return true;
  }, label);
  const beforeCompactRetest = requests.length;
  assert.equal(await retryDiagnostic('上下文压缩'), true);
  await feedback('检测通过 1 / 1');
  assert.ok(requests.length > beforeCompactRetest);
  assert.equal(requests.at(-1).account, 'rotated');
  assert.equal(requests.at(-1).viaProxy, true);
  const beforeVisionRetest = requests.length;
  assert.equal(await retryDiagnostic('图片识别'), true);
  await feedback('检测通过 1 / 1');
  assert.ok(requests.length > beforeVisionRetest);
  assert.equal(requests.at(-1).hasImage, true);
  assert.equal(requests.at(-1).account, 'rotated');
  assert.equal(requests.at(-1).viaProxy, true);
  const diagnosticLabels = await render(() => [...document.querySelectorAll('.mc-more-content[aria-label="用量与诊断"] > .mc-line')]
    .map(item => item.querySelector(':scope > span')?.firstChild?.textContent?.trim()).filter(Boolean));
  for (const label of ['对话', '工具调用', '上下文压缩', '图片识别']) assert.ok(diagnosticLabels.includes(label), label + ' remains after a single check');
  check('压缩与图片单项重测发出代理请求并保留其他检查结果', {
    account: 'rotated', proxy: true, singleRetests: ['上下文压缩', '图片识别'], preservedChecks: diagnosticLabels,
  });
  const beforeChatBenchmark = requests.length;
  await button('测速 3 次');
  await wait(async () => (await textOf('.mc')).includes('3/3 次成功'), 'Three-sample model speed test');
  const chatBenchmarkRequests = requests.slice(beforeChatBenchmark);
  assert.equal(chatBenchmarkRequests.length, 3);
  assert.ok(chatBenchmarkRequests.every(item => item.account === 'rotated' && item.viaProxy));
  const beforeProtocolBenchmark = requests.length;
  await button('对比协议');
  await wait(async () => (await textOf('.mc')).includes('3/3 次成功'), 'Protocol comparison');
  const protocolBenchmarkRequests = requests.slice(beforeProtocolBenchmark);
  assert.equal(protocolBenchmarkRequests.length, 6);
  assert.deepEqual(protocolBenchmarkRequests.map(item => item.path.endsWith('/responses') ? 'responses' : 'chat'),
    ['chat', 'responses', 'responses', 'chat', 'chat', 'responses']);
  assert.ok(protocolBenchmarkRequests.every(item => item.account === 'rotated' && item.viaProxy));
  check('聊天测速和协议对比使用当前账号及独立代理', {
    chatSamples: chatBenchmarkRequests.length, protocolRequests: protocolBenchmarkRequests.map(item => item.path),
    account: 'rotated', proxy: true,
  });
  await useModelPage('mode4');
  const capabilityText = await textOf(modelRow('mode4') + ' .mc-section[aria-label="模型能力状态"]');
  assert.match(capabilityText, /推理参数/);
  assert.match(capabilityText, /工具调用 · 已验证/);
  assert.match(capabilityText, /图片理解 · 已验证/);
  if (!await render(() => document.querySelector('.mc-filters').open)) await click('.mc-filters summary');
  assert.match(capabilityText, /上下文压缩 · 已验证 · .+/);
  const filters = ['tools', 'vision', 'compaction'];
  const beforeFilters = requests.length;
  for (const filter of filters) {
    await setControl('.mc select[aria-label="能力筛选"]', null, filter);
    const visible = await render(() => [...document.querySelectorAll('.mc-item[data-model]')].map(row => row.dataset.model));
    assert.deepEqual(visible, ['mode4'], 'Filter confirmed ' + filter + ' models');
  }
  assert.equal(requests.length, beforeFilters);
  check('工具、图片和压缩筛选与详情一致，切换筛选不发请求', { filters, matched: 'mode4', extraRequests: 0 });
  await wait(() => render(() => [...document.querySelectorAll('.mc-metrics')].some(item => item.innerText.includes('输入 token'))), 'Local model usage');
  await setControl('.mc [aria-label="用量模型"]', null, modelIds[3]);
  assert.match(await textOf('.mc'), /输出 token/);
  await setControl('.mc [aria-label="用量服务"]', null, secondary);
  const today = await render(() => { const date = new Date(); return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-'); });
  const tomorrow = await render(() => { const date = new Date(); date.setDate(date.getDate() + 1); return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-'); });
  await setControl('.mc [aria-label="统计时间"]', null, 'custom');
  await setControl('.mc [aria-label="开始日期"]', null, tomorrow);
  await setControl('.mc [aria-label="结束日期"]', null, today);
  assert.match(await textOf('.mc'), /开始日期不能晚于结束日期/);
  await setControl('.mc [aria-label="开始日期"]', null, today);
  await wait(async () => (await textOf('.mc')).includes('成功率'), 'Custom date and service usage');
  check('能力状态随完整检测更新，用量支持日期和服务筛选', { account: 'rotated', secondary, usageModel: modelIds[3], customDate: today, invalidRangeReported: true });
  assert.match(await textOf(serviceRow(secondary)), /独立代理/);
  const light = await render(() => ({
    theme: document.querySelector('.reference-shell').dataset.theme,
    color: getComputedStyle(document.querySelector('.mc-default-model')).backgroundColor,
  }));
  assert.equal(light.theme, 'light');
  await category('外观');
  await click('[aria-label="深色"]');
  await category('模型与连接');
  await advancedPage('选路与协作');
  await page.command('Emulation.setDeviceMetricsOverride', { width: 960, height: 700, deviceScaleFactor: 1.25, mobile: false });
  await page.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  // The theme attribute can update before the media overrides and color transitions settle.
  await wait(() => render(lightColor => {
    const header = document.querySelector('.mc-default-model');
    return header?.closest('.reference-shell')?.dataset.theme === 'dark'
      && matchMedia('(prefers-reduced-motion: reduce)').matches
      && getComputedStyle(header).backgroundColor !== lightColor
      && !header.getAnimations({ subtree: true }).some(item => item instanceof CSSTransition && item.playState === 'running');
  }, light.color), 'Dark model header rendered with reduced motion');
  const layout = await render(() => {
    const panel = document.querySelector('.mc');
    const header = panel.querySelector('.mc-default-model');
    const active = getComputedStyle(header.querySelector('button'));
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    const paint = color => {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    };
    const luminance = () => {
      const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)]
        .map(channel => channel / 255)
        .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    paint(getComputedStyle(header).backgroundColor);
    paint(active.backgroundColor);
    const background = luminance();
    paint(active.color);
    const foreground = luminance();
    const contrast = (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05);
    return { theme: panel.closest('.reference-shell').dataset.theme,
      width: innerWidth, scale: devicePixelRatio, headerClient: header.clientWidth, headerScroll: header.scrollWidth,
      panelClient: panel.clientWidth, panelScroll: panel.scrollWidth, color: getComputedStyle(header).backgroundColor,
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches, contrast: Number(contrast.toFixed(2)) };
  });
  assert.equal(layout.theme, 'dark');
  assert.notEqual(layout.color, light.color);
  assert.equal(layout.width, 960);
  assert.ok(Math.abs(layout.scale - 1.25) < 1e-6, 'Device scale factor is 1.25 within Chromium float precision');
  assert.ok(layout.reducedMotion);
  assert.ok(layout.contrast >= 4.5, 'Default button text contrast: ' + layout.contrast);
  assert.ok(layout.panelScroll <= layout.panelClient + 2 && layout.headerScroll <= layout.headerClient + 2);
  const screenshot = await page.command('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(path.join(output, 'routing-dark.png'), Buffer.from(screenshot.data, 'base64'), { flag: 'wx' });
  check('深色、窄视口和减少动效下路由页面可用', layout);
  await page.command('Emulation.setDeviceMetricsOverride', { width: 650, height: 420, deviceScaleFactor: 1.25, mobile: false });
  await backToChat();
  await openCommands();
  await render(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
  const menuLayout = await render(selector => {
    const el = document.querySelector(selector), box = el.getBoundingClientRect(), list = el.querySelector('.command-list');
    return { viewport: [innerWidth, innerHeight], menu: [box.left, box.top, box.right, box.bottom],
      client: [list.clientWidth, list.clientHeight], scroll: [list.scrollWidth, list.scrollHeight],
      options: [...el.querySelectorAll('[role="option"]')].map(option => option.id),
      theme: document.querySelector('.reference-shell').dataset.theme,
      color: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor };
  }, menu);
  report.lastMenuLayout = menuLayout;
  assert.equal(menuLayout.theme, 'dark');
  assert.deepEqual(menuLayout.viewport, [650, 420]);
  assert.ok(menuLayout.menu[0] >= 0 && menuLayout.menu[1] >= 0 && menuLayout.menu[2] <= 650 && menuLayout.menu[3] <= 420);
  assert.ok(menuLayout.scroll[0] <= menuLayout.client[0] + 1 && menuLayout.scroll[1] > menuLayout.client[1]);
  const { TOOL_CATALOG } = await import('../src/lib/tool-catalog.js');
  assert.deepEqual(menuLayout.options.sort(), TOOL_CATALOG.map(tool => 'command-tool-' + tool.id).sort(), 'Every registered tool has one command search entry');
  await key('ArrowUp', 38);
  await wait(() => render(selector => {
    const el = document.querySelector(selector), options = [...el.querySelectorAll('[role="option"]')], last = options.at(-1);
    const list = el.querySelector('.command-list').getBoundingClientRect(), box = last.getBoundingClientRect();
    return el.querySelector('input').getAttribute('aria-activedescendant') === last.id && box.top >= list.top - 1 && box.bottom <= list.bottom + 1;
  }, menu), 'Last search result reachable by keyboard');
  await key('Escape', 27);
  await wait(() => isOpen(false), 'Command search closes after narrow-view keyboard traversal');
  check('深色短窗口的工具搜索可滚动且末项键盘可达', menuLayout);
}

async function testComposerDialogLayout(baseUrl) {
  const dialog = '.model-connection-dialog[open]';
  const summary = dialog + ' .mc-default-model';
  const alias = '用于检查中文模型别名在窄窗口中的换行表现'.repeat(3);
  await click('.reference-new-chat');
  await setControl(composerInput, null, '添加连接时保留这段草稿');
  await pointer(opener);
  await pointer('.mc-add-shortcut');
  await wait(() => textOf(setup), 'Chat opens direct onboarding');
  const address = baseUrl.replace('/v1', '/manual/v1');
  await setControl(setup, '服务地址', address);
  await setControl(setup, 'API 密钥', syntheticKeys.primary);
  await clickText(setup, '获取模型');
  await feedback('HTTP 404');
  assert.equal(await valueOf(setup + ' input[type=url]'), address);
  assert.equal(await valueOf(setup + ' input[type=password]'), syntheticKeys.primary);
  const manual = 'manual-model-fixture';
  await setControl(setup, '模型 ID', manual);
  // Observe the actual close, before a late animation frame could hide a lost keystroke.
  await render((selector, input) => {
    const modal = document.querySelector(selector);
    const field = document.querySelector(input);
    const watch = new MutationObserver(() => {
      if (modal.isConnected) return;
      watch.disconnect();
      field.dataset.focusOnDismiss = String(document.activeElement === field);
    });
    watch.observe(modal.parentElement, { childList: true });
  }, dialog, composerInput);
  await clickText(setup, '试发并使用');
  await wait(() => render(selector => !document.querySelector(selector), dialog), 'Manual connection dialog closes');
  const focusOnDismiss = await render(input => {
    const field = document.querySelector(input);
    const result = field.dataset.focusOnDismiss;
    delete field.dataset.focusOnDismiss;
    return result;
  }, composerInput);
  assert.equal(focusOnDismiss, 'true', 'Composer must be ready for typing when the dialog closes');
  assert.equal(await focused(composerInput), true);
  assert.equal(await valueOf(composerInput), '添加连接时保留这段草稿');
  await page.command('Input.insertText', { text: '，继续输入' });
  assert.equal(await valueOf(composerInput), '添加连接时保留这段草稿，继续输入');
  assert.match(await textOf(opener), new RegExp(manual));
  assert.equal((await state()).model, manual);
  assert.equal(requests.at(-1).manual, true);
  assert.equal(requests.at(-1).model, manual);
  assert.equal(requests.length, 2);
  check('聊天新增连接直达，目录失败可手填并带模型回原输入框', { sameDraft: true, focusedOnDismiss: true, typedWithoutClick: true, catalogFailed: true, manualModel: manual, networkRequests: 2 });

  const before = await state();
  await pointer(opener);
  await pointer('.mc-chooser button[aria-label="模型与连接"]');
  await wait(() => textOf(summary + ' small'), 'Models in the composer dialog');
  const id = before.directory.defaultMode;
  await useModelPage(id);
  await setControl(modelRow(id), '模型别名', alias);
  await page.command('Emulation.setDeviceMetricsOverride', { width: 520, height: 620, deviceScaleFactor: 1.25, mobile: false });
  const layout = await render(selector => {
    const section = document.querySelector(selector), body = section.closest('.model-dialog-body');
    const text = section.querySelector('small'), range = document.createRange();
    range.selectNodeContents(text);
    const textBox = text.getBoundingClientRect();
    const lines = [...range.getClientRects()];
    return { viewport: [innerWidth, innerHeight], scale: devicePixelRatio, alias: text.textContent,
      lines: lines.length, textInside: lines.every(line => line.left >= textBox.left - 1 && line.right <= textBox.right + 1),
      client: body.clientWidth, scroll: body.scrollWidth, clientHeight: body.clientHeight, scrollHeight: body.scrollHeight,
      theme: document.querySelector('.reference-shell').dataset.theme };
  }, summary);
  assert.deepEqual(layout.viewport, [520, 620]);
  assert.ok(Math.abs(layout.scale - 1.25) < 1e-6, 'Device scale factor is 1.25 within Chromium float precision');
  assert.equal(layout.theme, 'dark');
  assert.equal(layout.alias, alias);
  assert.ok(layout.lines > 1 && layout.textInside && layout.scroll <= layout.client + 1, JSON.stringify(layout));
  assert.ok(layout.scrollHeight > layout.clientHeight);
  const screenshot = await page.command('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(path.join(output, 'model-dialog-dark.png'), Buffer.from(screenshot.data, 'base64'), { flag: 'wx' });
  await button('放弃修改', dialog);
  await feedback('已恢复到保存的配置');
  await pointer(dialog + ' [aria-label="关闭模型与连接"]');
  await wait(() => focused(composerInput), 'Composer dialog closes and restores focus');
  const after = await state();
  assert.equal(after.revision, before.revision);
  assert.deepEqual(after.directory, before.directory);
  check('窄窗口深色弹窗的长中文别名换行，可滚动且放弃后回到聊天', { ...layout, alias: undefined, aliasLength: alias.length, draftDiscarded: true });
}

async function main() {
  await fs.mkdir(output);
  const tempRoot = await fs.realpath(os.tmpdir());
  const temporary = await fs.mkdtemp(path.join(tempRoot, 'scodex-model-center-ui-'));
  const profile = path.join(temporary, 'profile');
  const executableContext = path.join(temporary, 'isolated');
  const workspace = path.join(temporary, 'project');
  const server = http.createServer((req, res) => fixtureRequest(req, res).catch(error => {
    report.fixtureError = error.message;
    if (!res.headersSent) sendJson(res, { error: 'Fixture response failed.' }, 500);
    else res.end();
  }));
  const proxyServer = http.createServer((request, response) => {
    proxyAttempts.allowed++;
    let target;
    try { target = new URL(request.url, 'http://' + request.headers.host); }
    catch { request.resume(); response.writeHead(400); return response.end(); }
    const expectedOrigin = 'http://127.0.0.1:' + server.address().port;
    if (target.origin !== expectedOrigin) { request.resume(); response.writeHead(403); return response.end(); }
    const upstream = http.request(target, { method: request.method, headers: { ...request.headers, host: target.host, 'x-scodex-proxy-hit': '1' } }, upstreamResponse => {
      response.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
      upstreamResponse.pipe(response);
    });
    // Propagate a real client cancellation to the fixture instead of waiting for its safety timeout.
    let cancelled = false;
    response.once('close', () => {
      if (!response.writableFinished && !upstream.destroyed) {
        cancelled = true;
        upstream.destroy();
      }
    });
    upstream.on('error', error => {
      if (cancelled && error.code === 'ECONNRESET') return;
      report.proxyError = error.message;
      if (!response.headersSent) response.writeHead(502);
      response.end();
    });
    request.pipe(upstream);
  });
  const blockedProxyServer = http.createServer((request, response) => {
    proxyAttempts.blocked++;
    request.resume(); response.writeHead(502); response.end('Fixture proxy rejected request.');
  });
  try {
    for (const dir of [profile, executableContext, workspace]) await fs.mkdir(dir);
    assert.equal(prepareDeviceProfile(profile).isolatedHome, true);
    await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ workspaceRoot: workspace,
      projects: [{ id: 'model-fixture', name: '模型与连接验收', path: workspace }], activeProjectId: 'model-fixture',
      preferences: { closeConfirmation: 'never', themeMode: entryLayoutOnly ? 'dark' : 'light', trayEnabled: false, browserPanelOpen: false,
        dismissedWorkflowGuides: ['create', 'conversation'], notifyOnComplete: false } }), { flag: 'wx' });
    await fs.writeFile(path.join(executableContext, 'codex-settings.json'), JSON.stringify({
      sandboxMode: 'workspace-write', approvalPolicy: 'never', networkAccess: true, networkDomains: ['127.0.0.1'],
      allowLocalBinding: true, workspaceDependencies: false }), { flag: 'wx' });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
    await new Promise(resolve => proxyServer.listen(0, '127.0.0.1', resolve));
    await new Promise(resolve => blockedProxyServer.listen(0, '127.0.0.1', resolve));
    const proxyUrl = 'http://127.0.0.1:' + proxyServer.address().port;
    const blockedProxyUrl = 'http://127.0.0.1:' + blockedProxyServer.address().port;
    if (fromSource) await prepareSource(temporary);
    await start(profile, executableContext);
    if (cardOnly || cardBaseline) {
      const accounts = cardBaseline ? null : await seedRoleConnections(baseUrl, proxyUrl);
      await openSettings();
      await require('./model-card-scenarios.cjs')({ render, page, state, button, click, pointer, setControl, feedback,
        category, openSettings, useModelPage, quit, start, check, requests, proxyAttempts, accounts, baseUrl, proxyUrl,
        blockedProxyUrl, syntheticKeys, modelIds, output, report, profile, executableContext, catalogGate, backToChat,
        clipboardMode: fromSource ? 'fixture' : 'native', baseline: cardBaseline });
      await quit();
      report.status = 'passed';
      return;
    }
    if (proxyRecoveryOnly) {
      const accounts = await seedRoleConnections(baseUrl, proxyUrl);
      await testProxyRecovery(accounts, blockedProxyUrl, proxyUrl);
      await quit();
      report.status = 'passed';
      return;
    }
    if (entryLayoutOnly) {
      await testComposerDialogLayout(baseUrl);
      await quit();
      report.status = 'passed';
      return;
    }
    if (rolesOnly) {
      const accounts = await seedRoleConnections(baseUrl, proxyUrl);
      await testRoleCollaboration(accounts, profile, executableContext, workspace);
      assert.equal(report.proxyError, undefined);
      assert.equal(report.fixtureError, undefined);
      await quit();
      report.status = 'passed';
      return;
    }
    await testWorkbenchNavigation();
    await openSettings();
    const accounts = await testCatalogAndSlots(baseUrl, proxyUrl, blockedProxyUrl);
    await testRoutes();
    await testRotation(baseUrl, accounts.primary, accounts.secondary);
    await testAdvanced(profile);
    const before = await state();
    await quit();
    await start(profile, executableContext);
    const reopened = await state();
    assert.deepEqual(reopened.directory, before.directory);
    assert.deepEqual(reopened.serviceRevisions, before.serviceRevisions);
    assert.equal(reopened.contextWindowTokens, 196608);
    await openSettings();
    assert.equal(await textOf('.mc-default-model small'), modelIds[0]);
    assert.equal(reopened.directory.defaultMode, 'main');
    await backToChat();
    assert.doesNotMatch(await fs.readFile(path.join(profile, 'model-connection.json'), 'utf8'), /fixture-account/);
    check('退出重开后模型、路由、密钥版本和高级参数一致', { cleanExit: true, plaintextKeyOnDisk: false });
    const reliabilityKeys = Object.keys({ ...RELIABILITY_DEFAULTS, ...EXECUTION_FIELDS });
    for (const key of reliabilityKeys) assert.equal(reopened[key], before[key], 'Reliability setting persisted after restart: ' + key);
    check('可靠性参数退出重开后保持一致', { settingCount: reliabilityKeys.length });
    await testChat(accounts.secondary, workspace);
    await testRoutedChats();
    await testDiagnosticsAndLayout(accounts.primary, accounts.secondary);
    await testTurnExecution(accounts, profile, executableContext, blockedProxyUrl, proxyUrl);
    assert.equal(report.proxyError, undefined, 'Unexpected upstream proxy failure');
    assert.equal(report.fixtureError, undefined, 'Unexpected fixture failure');
    await quit();
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed';
    report.failureType = typeof error?.name === 'string' ? error.name : 'Error';
    report.failureCode = typeof error?.code === 'string' && /^[A-Z0-9_]{1,80}$/.test(error.code) ? error.code : undefined;
    report.error = error.stack;
    if (page) {
      report.uiState = await render(() => ({
        active: document.activeElement?.getAttribute('aria-label') || document.activeElement?.className,
        notice: document.querySelector('.mc-feedback')?.innerText,
        composer: document.querySelector('.composer-model-preview')?.innerText,
        pendingMode: document.querySelector('.mc-chooser')?.dataset.pendingMode,
        error: document.querySelector('.message-error')?.innerText,
        consent: document.querySelector('.agent-approval')?.innerText,
        turn: document.querySelector('.assistant-message:last-child .turn-execution')?.innerText,
        running: Boolean(document.querySelector('[aria-label="停止生成"]')),
        page: document.querySelector('.mc')?.dataset.page,
        diagnostics: document.querySelector('.mc-more-content')?.innerText.slice(0, 360),
      })).catch(() => null);
      console.error(report.uiState);
    }
    process.exitCode = 1;
    console.error(error);
  } finally {
    await quit().catch(error => { report.exitError = error.message; });
    for (const current of [server, proxyServer, blockedProxyServer]) current.closeAllConnections();
    await Promise.all([server, proxyServer, blockedProxyServer].map(current => new Promise(resolve => current.close(resolve))));
    await preview?.close();
    report.exitCode = application?.exitCode ?? null;
    if (!application || application.exitCode !== null) {
      const actual = await fs.realpath(temporary);
      if (actual === temporary && path.dirname(actual) === tempRoot) {
        await fs.rm(actual, { recursive: true, force: true }).catch(error => { report.cleanupError = error.code; });
      } else report.cleanupError = 'Temporary path changed';
    } else {
      report.isolatedProfile = profile;
    }
    const safeReport = {
      schema: 'scodex-model-center-ui-report-v1',
      status: report.status ?? 'unknown',
      version: report.version,
      platform: report.platform,
      arch: report.arch,
      execution: report.execution,
      scope: report.scope,
      checks: report.checks.map(({ name, passed, detail }) => ({
        name,
        passed: passed === true,
        ...(Number.isSafeInteger(detail?.settingCount) && detail.settingCount >= 0 ? { settingCount: detail.settingCount } : {}),
      })),
      proxyAttempts: { allowed: proxyAttempts.allowed, blocked: proxyAttempts.blocked },
      fixtureFailed: Boolean(report.fixtureError),
      proxyFailed: Boolean(report.proxyError),
      failureType: report.failureType,
      failureCode: report.failureCode,
      exitCode: report.exitCode,
      applicationExited: !application || application.exitCode !== null,
      cleanupFailed: Boolean(report.cleanupError),
      exitFailed: Boolean(report.exitError),
    };
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(safeReport, null, 2) + '\n', { flag: 'wx' });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
