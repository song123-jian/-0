// Desktop acceptance with isolated storage and a loopback model service.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');
const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');

const [exe, version, evidence] = process.argv.slice(2);
const fromSource = exe === '--source';
const entryLayoutOnly = process.argv.includes('--entry-layout-only');
const executable = fromSource ? require('electron') : path.resolve(exe);
const output = path.resolve(evidence);
const modes = MODEL_MODES.map(({ id }) => id);
const modelIds = modes.map((_, index) => 'qa-model-' + (index + 1));
const protocols = ['chat', 'responses', 'anthropic', 'chat', 'responses', 'anthropic'];
const syntheticKeys = { primary: 'fixture-account-a', secondary: 'fixture-account-b', rotated: 'fixture-account-b-next' };
const reply = '你好，候选程序已收到回环响应。';
const requests = [];
const proxyAttempts = { allowed: 0, blocked: 0 };
const report = { executable, version, platform: process.platform, os: os.release(), arch: process.arch,
  execution: fromSource ? 'source-vite-preview' : 'packaged',
  scope: entryLayoutOnly ? 'composer-dialog-layout' : 'navigation-and-model-center',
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
const pageTab = name => button(name, '.mc-head nav');
const category = name => click('.settings-category', name);
const modelRow = id => '.mc-item[data-model="' + id + '"]';
const serviceRow = id => '.mc-item[data-service="' + id + '"]';
const useModelPage = id => click(modelRow(id) + ' .mc-expand');
const useService = id => click(serviceRow(id) + ' .mc-expand');
const activeService = () => render(() => document.querySelector('.mc-item[data-service]:has(.mc-editor)')?.dataset.service);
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
  await wait(() => textOf('.mc-head nav'), 'Model settings opened');
}

async function prepareSource(temporary) {
  const root = path.resolve(__dirname, '..');
  const outDir = path.join(temporary, 'renderer');
  launcher = path.join(temporary, 'launcher');
  await fs.mkdir(launcher);
  const { build, preview: serve } = await import('vite');
  await build({ root, build: { outDir, emptyOutDir: false } });
  preview = await serve({ root, preview: { host: '127.0.0.1', port: 0, strictPort: true }, build: { outDir } });
  origin = 'http://127.0.0.1:' + preview.httpServer.address().port + '/';
  await fs.writeFile(path.join(launcher, 'package.json'), JSON.stringify({
    name: 'scodex-model-center-test', version: require('../package.json').version, main: 'start.cjs',
  }), { flag: 'wx' });
  await fs.writeFile(path.join(launcher, 'start.cjs'), `
    const { BrowserWindow } = require('electron');
    const load = BrowserWindow.prototype.loadURL;
    BrowserWindow.prototype.loadURL = function (url, ...args) {
      return load.call(this, url === 'http://127.0.0.1:4178' ? ${JSON.stringify(origin)} : url, ...args);
    };
    require(${JSON.stringify(path.join(root, 'electron', 'main.cjs'))});
  `, { flag: 'wx' });
  report.rendererAssets = (await fs.readdir(path.join(outDir, 'assets'))).sort();
  report.electron = require('electron/package.json').version;
}

async function start(profile, executableContext) {
  const port = await freePort();
  const args = [...(launcher ? [launcher] : []), '--remote-debugging-port=' + port, '--user-data-dir=' + profile,
    '--scodex-profile=' + profile, '--scodex-home=' + executableContext, '--disable-gpu', '--disable-background-networking'];
  application = spawn(executable, args, { cwd: path.dirname(profile), windowsHide: true, stdio: 'ignore',
    env: { ...process.env, APPDATA: path.join(path.dirname(profile), 'appdata'), LOCALAPPDATA: path.join(path.dirname(profile), 'localappdata'),
      CODEX_HOME: executableContext, SCODEX_HOME: executableContext, SCODEX_REFERENCE_HOME: path.join(executableContext, 'reference'),
      SCODEX_REFERENCE_AGENTS_HOME: path.join(executableContext, 'agents') } });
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
}

const more = '.activity-rail button[aria-label="更多"]';
const menu = '#activity-more-menu';
const railButton = label => '.activity-rail button[aria-label=' + JSON.stringify(label) + ']';
const isOpen = (open) => render((selector, open) => Boolean(document.querySelector(selector)) === open, menu, open);
async function pointer(selector) {
  const point = await wait(() => render(selector => {
    const node = document.querySelector(selector);
    if (!node || node.matches(':disabled') || !node.getClientRects().length) return false;
    const rect = node.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    return node.contains(document.elementFromPoint(x, y)) && { x, y };
  }, selector), 'Pointer target: ' + selector);
  for (const type of ['mousePressed', 'mouseReleased']) await page.command('Input.dispatchMouseEvent',
    { type, ...point, button: 'left', clickCount: 1 });
}
async function key(key, keyCode) {
  for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent',
    { type, key, code: key, windowsVirtualKeyCode: keyCode,
      ...(type === 'keyDown' && key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) });
}
const focused = selector => render(selector => document.activeElement?.matches(selector), selector);

async function testWorkbenchNavigation() {
  await pointer(more);
  await wait(() => isOpen(true), 'More opens by pointer');
  const groups = await render(selector => [...document.querySelectorAll(selector + ' [role="group"]')].map(group =>
    [group.getAttribute('aria-label'), [...group.querySelectorAll('button')].map(button => button.textContent.trim())]), menu);
  assert.deepEqual(groups, [
    ['协作', ['团队任务']],
    ['文件与创作', ['文件与代码', '版本控制', '表格', '图片']],
    ['扩展与工具', ['插件', '技能', '工具与操作']],
    ['快捷操作', ['搜索工具与聊天', '标签工作台', '打开项目文件夹']],
  ]);
  const direct = await render(() => [...document.querySelectorAll('.activity-rail .activity-button')]
    .map(button => button.getAttribute('aria-label')));
  assert.deepEqual(direct, ['主页', '最近', '定时任务', '电脑工作台', '更多', '设置']);
  assert.equal(await render(selector => document.querySelector(selector).getAttribute('aria-controls'), more), 'activity-more-menu');
  await key('Tab', 9);
  await wait(() => focused(menu + ' [data-view="team"]:focus-visible'), 'Tab to first grouped entry');
  await key('Escape', 27);
  await wait(() => isOpen(false), 'Escape dismisses More');
  assert.equal(await focused(more), true);
  await key('Enter', 13);
  await wait(() => isOpen(true), 'Enter reopens More');
  await key('Tab', 9);
  await key('Enter', 13);
  await wait(() => render(() => Boolean(document.querySelector('.team-panel'))), 'Team view via keyboard');
  assert.equal(await isOpen(false), true);
  assert.equal(await focused(more), true);
  assert.equal(await textOf('#activity-current-view'), '当前页面：团队任务');
  await pointer(more);
  await wait(() => isOpen(true), 'More shows current page');
  assert.equal(await render(() => document.querySelector('#activity-more-menu button[aria-current="page"]')?.dataset.view), 'team');
  await pointer(menu + ' [data-view="files"]');
  await wait(async () => (await textOf('.breadcrumb strong')) === '文件与代码', 'Files view via pointer');
  await pointer('.app-menu-bar button[aria-label="后退"]');
  await wait(async () => (await textOf('#activity-current-view')) === '当前页面：团队任务', 'History restores Team');
  await pointer('.app-menu-bar button[aria-label="前进"]');
  await wait(async () => (await textOf('#activity-current-view')) === '当前页面：文件与代码', 'History restores Files');
  await pointer(more);
  await pointer('.breadcrumb strong');
  await wait(() => isOpen(false), 'Outside pointer dismisses More');
  assert.equal(await textOf('#activity-current-view'), '当前页面：文件与代码');
  await pointer(railButton('主页'));
  await wait(() => render(selector => document.querySelector(selector)?.getAttribute('aria-current') === 'page', railButton('主页')), 'Home restored');
  check('主导航直达、更多分组、键盘焦点、当前页和前进后退', { direct, groups, escapeRestoredFocus: true, pointerOutsideDismissed: true });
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
    return sendJson(response, { data: [...modelIds, 'catalog-' + account].map(id => ({ id })) });
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  entry.model = body.model;
  entry.hasImage = JSON.stringify(body.messages || body.input || []).includes('image_url');
  const usage = { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 };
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
  const responseText = hasImage ? '红色' : reply;
  if (request.url.endsWith('/responses')) {
    return sendJson(response, { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: reply }] }],
      usage: { input_tokens: 12, output_tokens: 7, total_tokens: 19 } });
  }
  if (request.url.endsWith('/messages')) {
    return sendJson(response, { type: 'message', stop_reason: 'end_turn', content: [{ type: 'text', text: reply }],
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
  assert.equal(await render(() => document.querySelectorAll('[data-model]').length), 6);
  await pageTab('服务连接');
  const primary = await activeService();
  await button('添加连接');
  const secondary = await activeService();
  assert.notEqual(primary, secondary);
  const secondaryRow = serviceRow(secondary);
  await setControl(secondaryRow, '服务名称', '验收账号 B');
  await setControl(secondaryRow, '服务地址', baseUrl);
  await setControl(secondaryRow, 'API 密钥', 'fixture-rejected');
  await button('验证并获取模型', secondaryRow);
  await feedback('HTTP 401');
  assert.equal(await render((scope, key) => document.querySelector(scope + ' input[type="password"]').value === key,
    secondaryRow, 'fixture-rejected'), true);
  await setControl(secondaryRow, 'API 密钥', syntheticKeys.secondary);
  await setControl(secondaryRow, '独立代理', blockedProxyUrl);
  const directRequestsBeforeProxyFailure = requests.length;
  const blockedProxyAttemptsBefore = proxyAttempts.blocked;
  await button('验证并获取模型', secondaryRow);
  await feedback('HTTP 502');
  assert.ok(proxyAttempts.blocked > blockedProxyAttemptsBefore, 'The explicitly configured proxy receives the request');
  assert.equal(requests.length, directRequestsBeforeProxyFailure, 'An explicit proxy failure must not reach the model directly');
  assert.equal(await render((scope, key) => document.querySelector(scope + ' input[type="password"]').value === key,
    secondaryRow, syntheticKeys.secondary), true);
  await setControl(secondaryRow, '独立代理', proxyUrl);
  await button('检查网络', secondaryRow);
  await feedback('独立代理');
  assert.equal(requests.at(-1).method, 'HEAD');
  assert.equal(requests.at(-1).viaProxy, true);
  await button('验证并获取模型', secondaryRow);
  await feedback('已获取 7 个模型');
  assert.equal(requests.at(-1).account, 'secondary');
  assert.equal(requests.at(-1).viaProxy, true);
  assert.match(await textOf(secondaryRow), /可选模型 · 7/);
  check('代理探测、目录验证与失败保密边界', { models: 7, account: 'secondary', viaProxy: true, failedProxyDidNotBypass: true });

  await useService(primary);
  const primaryRow = serviceRow(primary);
  await setControl(primaryRow, '服务名称', '验收账号 A');
  await setControl(primaryRow, '服务地址', baseUrl);
  await setControl(primaryRow, 'API 密钥', syntheticKeys.primary);
  await button('验证并获取模型', primaryRow);
  await feedback('已获取 7 个模型');
  assert.equal(requests.at(-1).account, 'primary');

  await pageTab('模型管理');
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
  return { primary, secondary };
}

async function testRoutes() {
  await pageTab('智能路由');
  const defaultRoute = '.mc select[aria-label="默认模型"]';
  const initial = (await state()).directory.defaultMode;
  const chosen = initial === 'mode5' ? 'subagent' : 'mode5';
  const chosenName = modelIds[modes.indexOf(chosen)];
  assert.equal(await valueOf(defaultRoute), initial);
  await setControl(defaultRoute, null, chosen);
  await pageTab('模型管理');
  assert.equal(await textOf('.mc-default-model small'), chosenName);
  assert.equal(await render(selector => Boolean(document.querySelector(selector)), defaultRoute), false);
  await useModelPage('main');
  assert.equal(await render(() => [...document.querySelectorAll('.mc-editor button')].some(node => node.textContent.trim() === '设为默认')), false);
  assert.equal((await state()).directory.defaultMode, initial);
  await pointer('.mc-default-model button');
  await wait(() => focused(defaultRoute), 'Default model receives focus from the Models page');
  assert.equal(await valueOf(defaultRoute), chosen);
  assert.equal(await render(selector => document.activeElement.matches(selector), defaultRoute), true);
  await button('放弃修改');
  await feedback('已恢复到保存的配置');
  assert.equal(await valueOf(defaultRoute), initial);
  await setControl(defaultRoute, null, chosen);
  await save();
  const savedDefault = (await state()).directory;
  assert.equal(savedDefault.defaultMode, chosen);
  assert.equal(savedDefault.routes.current, chosen);
  await pageTab('模型管理');
  assert.equal(await textOf('.mc-default-model small'), chosenName);
  await button('前往智能路由', '.mc-default-model');
  await setControl(defaultRoute, null, 'main');
  await click('.mc .mc-line [role="switch"]');
  const prompt = '.mc input[placeholder^="例如，翻译"]';
  async function preview(promptText, routeText, model) {
    await setControl(prompt, null, promptText);
    await wait(async () => (await textOf('.mc-section [role="status"]')).includes('→ ' + routeText + ' → ' + model), 'Preview ' + routeText);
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
  check('默认模型单一编辑入口、跳转焦点、丢弃草稿及四种用途保存正确', {
    summaryOnly: true, focusTransferred: true, unsavedChangeDiscarded: true, changedDefaultSaved: chosen, routes: directory.routes,
  });
}

async function testRotation(baseUrl, primary, secondary) {
  await pageTab('服务连接');
  await useService(secondary);
  const row = serviceRow(secondary);
  const previous = (await state()).serviceRevisions;
  await setControl(row, 'API 密钥', 'fixture-rejected');
  await button('验证并获取模型', row);
  await feedback('HTTP 401');
  await button('保存配置');
  await feedback('替换密钥尚未通过当前服务与协议的验证');
  assert.equal((await state()).serviceRevisions[secondary], previous[secondary]);
  await setControl(row, 'API 密钥', syntheticKeys.rotated);
  await button('验证并获取模型', row);
  await feedback('已获取 7 个模型');
  assert.equal(requests.at(-1).account, 'rotated');
  await save();
  const { serviceRevisions } = await state();
  assert.equal(serviceRevisions[primary], previous[primary]);
  assert.notEqual(serviceRevisions[secondary], previous[secondary]);
  await setControl(row, '服务地址', baseUrl + '/another-path');
  const count = requests.length;
  await button('验证并获取模型', row);
  await feedback('密钥');
  assert.equal(requests.length, count);
  await button('放弃修改');
  await feedback('已恢复到保存的配置');
  check('换钥只影响指定账号，改地址时保留凭据边界', { isolatedRotation: true, wrongAddressRequests: 0 });
}

async function testAdvanced(profile) {
  await pageTab('高级设置');
  await setControl('.mc select[aria-label="参数所属模型"]', null, 'main');
  await setControl('.mc', '上下文窗口', '131072');
  await save();
  assert.equal((await state()).contextWindowTokens, 131072);
  const downloads = path.join(profile, 'downloads');
  await page.command('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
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
}

async function testChat() {
  await click('[aria-label="新聊天"]');
  const opener = 'summary[aria-label="模型与执行选项"]';
  await wait(() => textOf(opener), 'Chat composer');
  assert.match(await textOf(opener), new RegExp(modelIds[0]));
  await page.command('Emulation.setFocusEmulationEnabled', { enabled: true });
  assert.ok(await render(selector => { document.querySelector(selector).focus(); return document.activeElement.matches(selector); }, opener));
  await keyPress('Enter', 13, '\r');
  const chooser = '.composer-execution-options[open] .mc-chooser';
  await wait(() => textOf(chooser), 'Open model chooser by keyboard');
  await setControl(chooser + ' [aria-label="快速搜索模型"]', null, modelIds[3]);
  const option = chooser + ' [data-mode="mode4"]';
  await click(option);
  await wait(async () => (await textOf(opener)).includes(modelIds[3]), 'Composer shows selected model');
  if (await textOf(chooser)) {
    await render(selector => document.querySelector(selector)?.focus(), chooser + ' input[type="search"]');
    await keyPress('Escape', 27);
    await wait(async () => !(await textOf(chooser)), 'Close chooser with Escape');
  }
  await submitChat('请回复一句问候');
  assert.ok(requests.some(item => item.method === 'POST' && item.model === modelIds[3] && item.account === 'rotated'));
  check('聊天内键盘打开、搜索切换并发出请求', { model: modelIds[3], account: 'rotated' });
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
  await pageTab('智能路由');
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
      await pageTab('智能路由');
      await setControl(general, null, 'subagent');
      await save();
    }
    if (await render(() => Boolean(document.querySelector('.settings-category')))) await click('[aria-label="主页"]');
    await click('[aria-label="新聊天"]');
    const first = requests.length;
    await submitChat(prompt);
    const actual = requests.slice(first).filter(item => item.method === 'POST');
    assert.ok(actual.length, name);
    for (const item of actual) {
      assert.equal(item.model, modelIds[index], name);
      assert.equal(item.path, path, name);
      assert.equal(item.account, account, name);
      assert.equal(item.viaProxy, account === 'rotated', name + ' per-service proxy');
    }
    evidence.push({ purpose: name, model: modelIds[index], path, account });
  }
  check('四种用途的聊天请求抵达相应服务账号和协议', evidence);
}

async function keyPress(key, keyCode, text = '') {
  const event = { key, code: key, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
  await page.command('Input.dispatchKeyEvent', { ...event, type: 'keyDown', text, unmodifiedText: text });
  await page.command('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
}

async function testDiagnosticsAndLayout(primary, secondary) {
  await openSettings();
  await pageTab('用量与诊断');
  await setControl('.mc', '检测模型', 'mode4');
  await button('快速检测');
  await feedback('检测通过 1 / 1');
  assert.equal(requests.at(-1).account, 'rotated');
  assert.equal(requests.at(-1).viaProxy, true);
  await button('完整检测');
  await feedback('检测通过 4 / 4');
  const retryDiagnostic = label => render(label => {
    const row = [...document.querySelectorAll('.mc[data-page="用量与诊断"] .mc-body > .mc-line')]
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
  const diagnosticLabels = await render(() => [...document.querySelectorAll('.mc[data-page="用量与诊断"] .mc-body > .mc-line')]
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
  await pageTab('模型管理');
  await useModelPage('mode4');
  const capabilityText = await textOf(modelRow('mode4') + ' .mc-section[aria-label="模型能力状态"]');
  assert.match(capabilityText, /推理参数/);
  assert.match(capabilityText, /工具调用 · 已验证/);
  assert.match(capabilityText, /图片理解 · 已验证/);
  await setControl('.mc select[aria-label="能力筛选"]', null, 'tools');
  await wait(() => render(() => document.querySelectorAll('.mc-item[data-model]').length === 1), 'Filter confirmed tool models');
  await pageTab('用量与诊断');
  await wait(async () => (await textOf('.mc-metrics')).includes('输入 token'), 'Local model usage');
  await setControl('.mc [aria-label="用量模型"]', null, modelIds[3]);
  assert.match(await textOf('.mc-metrics'), /输出 token/);
  await setControl('.mc [aria-label="用量服务"]', null, secondary);
  const today = await render(() => { const date = new Date(); return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-'); });
  const tomorrow = await render(() => { const date = new Date(); date.setDate(date.getDate() + 1); return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-'); });
  await setControl('.mc [aria-label="统计时间"]', null, 'custom');
  await setControl('.mc [aria-label="开始日期"]', null, tomorrow);
  await setControl('.mc [aria-label="结束日期"]', null, today);
  assert.match(await textOf('.mc'), /开始日期不能晚于结束日期/);
  await setControl('.mc [aria-label="开始日期"]', null, today);
  await wait(async () => (await textOf('.mc-metrics')).includes('成功率'), 'Custom date and service usage');
  check('能力状态随完整检测更新，用量支持日期和服务筛选', { account: 'rotated', secondary, usageModel: modelIds[3], customDate: today, invalidRangeReported: true });
  await pageTab('服务连接');
  await useService(secondary);
  assert.match(await textOf(serviceRow(secondary)), /独立代理已配置/);
  const light = await render(() => getComputedStyle(document.querySelector('.mc-head')).backgroundColor);
  await category('外观');
  await click('[aria-label="深色"]');
  await category('模型与连接');
  await pageTab('智能路由');
  await wait(() => render(() => document.querySelector('.reference-shell')?.dataset.theme === 'dark'), 'Dark appearance applied');
  await page.command('Emulation.setDeviceMetricsOverride', { width: 960, height: 700, deviceScaleFactor: 1.25, mobile: false });
  await page.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  const layout = await render(() => {
    const panel = document.querySelector('.mc');
    const header = panel.querySelector('.mc-head');
    const active = getComputedStyle(header.querySelector('nav [aria-current="page"]'));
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
    return { width: innerWidth, scale: devicePixelRatio, headerClient: header.clientWidth, headerScroll: header.scrollWidth,
      panelClient: panel.clientWidth, panelScroll: panel.scrollWidth, color: getComputedStyle(header).backgroundColor,
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches, contrast: Number(contrast.toFixed(2)) };
  });
  assert.notEqual(layout.color, light);
  assert.equal(layout.width, 960);
  assert.equal(layout.scale, 1.25);
  assert.ok(layout.reducedMotion);
  assert.ok(layout.contrast >= 4.5, 'Active tab text contrast: ' + layout.contrast);
  assert.ok(layout.panelScroll <= layout.panelClient + 2 && layout.headerScroll <= layout.headerClient + 2);
  const screenshot = await page.command('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(path.join(output, 'routing-dark.png'), Buffer.from(screenshot.data, 'base64'), { flag: 'wx' });
  check('深色、窄视口和减少动效下路由页面可用', layout);
  await page.command('Emulation.setDeviceMetricsOverride', { width: 650, height: 420, deviceScaleFactor: 1.25, mobile: false });
  await pointer(more);
  const menuLayout = await render(selector => {
    const el = document.querySelector(selector), box = el.getBoundingClientRect();
    return { viewport: [innerWidth, innerHeight], menu: [box.left, box.top, box.right, box.bottom],
      client: [el.clientWidth, el.clientHeight], scroll: [el.scrollWidth, el.scrollHeight],
      theme: document.querySelector('.reference-shell').dataset.theme,
      color: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor };
  }, menu);
  assert.equal(menuLayout.theme, 'dark');
  assert.deepEqual(menuLayout.viewport, [650, 420]);
  assert.ok(menuLayout.menu[0] >= 0 && menuLayout.menu[1] >= 0 && menuLayout.menu[2] <= 650 && menuLayout.menu[3] <= 420);
  assert.ok(menuLayout.scroll[0] <= menuLayout.client[0] + 1 && menuLayout.scroll[1] > menuLayout.client[1]);
  for (let i = 0; i < 11; i++) await key('Tab', 9);
  assert.equal(await focused(menu + ' [role="group"]:last-child button:last-child'), true);
  await key('Escape', 27);
  await wait(() => isOpen(false), 'More closes after narrow-view keyboard traversal');
  assert.equal(await focused(more), true);
  check('深色短窗口的更多菜单可滚动且末项键盘可达', menuLayout);
}

async function testComposerDialogLayout() {
  const before = await state();
  const dialog = '.model-connection-dialog[open]';
  const summary = dialog + ' .mc-default-model';
  const select = dialog + ' select[aria-label="默认模型"]';
  const alias = '用于检查中文模型别名在窄窗口中的换行表现'.repeat(3);
  await click('.reference-new-chat');
  await pointer('summary[aria-label="模型与执行选项"]');
  await pointer('.mc-chooser button[aria-label="模型与连接"]');
  await wait(() => textOf(summary + ' small'), 'Models in the composer dialog');
  const id = await render(selector => document.querySelector(selector + ' .mc-item:has(.mc-title em)')?.dataset.model, dialog);
  assert.ok(modes.includes(id), 'The empty profile exposes a default model in the UI');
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
      client: body.clientWidth, scroll: body.scrollWidth, theme: document.querySelector('.reference-shell').dataset.theme };
  }, summary);
  assert.deepEqual(layout.viewport, [520, 620]);
  assert.equal(layout.scale, 1.25);
  assert.equal(layout.theme, 'dark');
  assert.equal(layout.alias, alias);
  assert.ok(layout.lines > 1 && layout.textInside && layout.scroll <= layout.client + 1, JSON.stringify(layout));
  await pointer(summary + ' button');
  await wait(() => focused(select), 'Default selector focused in the composer dialog');
  assert.equal(await valueOf(select), id);
  await button('放弃修改', dialog);
  await feedback('已恢复到保存的配置');
  await pointer(dialog + ' [aria-label="关闭模型与连接"]');
  await wait(() => render(selector => !document.querySelector(selector), dialog), 'Composer dialog closes without unsaved conflict');
  const after = await state();
  assert.equal(after.revision, before.revision);
  assert.deepEqual(after.directory, before.directory);
  check('聊天弹窗的默认模型跳转及长中文别名换行', { ...layout, alias: undefined, aliasLength: alias.length,
    focusTransferred: true, draftDiscarded: true });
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
    upstream.on('error', error => { report.proxyError = error.message; response.writeHead(502); response.end(); });
    request.pipe(upstream);
  });
  const blockedProxyServer = http.createServer((request, response) => {
    proxyAttempts.blocked++;
    request.resume(); response.writeHead(502); response.end('Fixture proxy rejected request.');
  });
  try {
    for (const dir of [profile, executableContext, workspace]) await fs.mkdir(dir);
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
    if (entryLayoutOnly) {
      await testComposerDialogLayout();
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
    await button('前往智能路由', '.mc-default-model');
    assert.equal(await valueOf('.mc select[aria-label="默认模型"]'), reopened.directory.defaultMode);
    await click(railButton('主页'));
    assert.doesNotMatch(await fs.readFile(path.join(profile, 'model-connection.json'), 'utf8'), /fixture-account/);
    check('退出重开后模型、路由、密钥版本和高级参数一致', { cleanExit: true, plaintextKeyOnDisk: false });
    await testChat();
    await testRoutedChats();
    await testDiagnosticsAndLayout(accounts.primary, accounts.secondary);
    await quit();
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed';
    report.error = error.stack;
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
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
