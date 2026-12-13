const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const root = path.resolve(__dirname, '..');
const version = require('../package.json').version;
const executable = path.resolve(process.env.SCODEX_DESKTOP_WORKBENCH_EXE || path.join(root, 'release/codex-plan-goal-1.3.200/candidate/win-unpacked/Scodex工作台.exe'));
const output = path.resolve(process.env.SCODEX_DESKTOP_WORKBENCH_OUTPUT || path.join(root, 'release/codex-plan-goal-1.3.200/candidate-ui'));
const temporary = path.join(os.tmpdir(), 'scodex-desktop-workbench-' + crypto.randomUUID());
const profile = path.join(temporary, 'profile');
const workspace = path.join(temporary, 'workspace');
const home = path.join(temporary, 'codex-home');
const reference = path.join(temporary, 'reference');
const agents = path.join(temporary, 'agents');
const json = JSON.stringify;
const report = {
  status: 'running', version, executable, temporary, checks: [],
  environment: { platform: process.platform, release: os.release(), node: process.version },
};

let app;
let page;
let socket;
let server;
let releaseModel;
let requestSeen;
let requestSeenResolve;

function record(name, evidence) {
  report.checks.push({ name, status: 'passed', evidence });
  console.log('PASS ' + name);
}

function readRequest(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => resolve(raw));
    req.on('error', reject);
  });
}

async function attach(port) {
  const target = await wait(async () => {
    const targets = await fetch('http://127.0.0.1:' + port + '/json/list').then(res => res.json());
    return targets.find(item => item.type === 'page' && item.url.startsWith('file:') && !item.url.endsWith('/desktop-control.html'));
  }, 'Packaged workbench page', 60000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  return connect(socket);
}

async function setInput(selector, value) {
  const result = await page.evaluate(`(() => {
    const element = document.querySelector(${json(selector)});
    if (!element) return false;
    const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
    setter.call(element, ${json(value)});
    element.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  assert.equal(result, true, 'Input exists: ' + selector);
}

async function click(selector) {
  const result = await page.evaluate(`(() => {
    const element = document.querySelector(${json(selector)});
    if (!element || element.disabled) return false;
    element.click();
    return true;
  })()`);
  assert.equal(result, true, 'Clickable: ' + selector);
}

async function launch() {
  const port = await freePort();
  app = spawn(executable, [
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + profile,
    '--disable-gpu',
    '--no-proxy-server',
  ], {
    cwd: path.dirname(executable),
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...process.env,
      SCODEX_HOME: home,
      SCODEX_REFERENCE_HOME: reference,
      SCODEX_REFERENCE_AGENTS_HOME: agents,
    },
  });
  let stderr = '';
  app.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
  page = await attach(port);
  await wait(() => page.evaluate('Boolean(window.scodex && document.querySelector("[aria-label=输入工作内容]"))'), 'Renderer ready', 60000)
    .catch(error => { throw Error(error.message + (stderr ? '\n' + stderr : '')); });
  return page.evaluate('window.scodex.getAppState().then(state => ({ version: state.version, userDataPath: state.userDataPath, workspaceRoot: state.workspaceRoot }))');
}

async function main() {
  await fs.mkdir(output, { recursive: true });
  for (const directory of [profile, workspace, home, reference, agents]) await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(profile, 'settings.json'), json({
    workspaceRoot: workspace,
    activeProjectId: 'desktop-fixture',
    projects: [{ id: 'desktop-fixture', name: '电脑工作台验收', path: workspace }],
    preferences: { themeMode: 'light', railCollapsed: false, showNavigationPanel: true, trayEnabled: false, closeConfirmation: 'never' },
  }), { flag: 'wx' });

  requestSeen = new Promise(resolve => { requestSeenResolve = resolve; });
  server = http.createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(json({ data: [{ id: 'desktop-workbench-fixture' }] }));
      return;
    }
    const raw = await readRequest(req);
    report.modelRequest = { bytes: Buffer.byteLength(raw), path: req.url };
    requestSeenResolve?.();
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
    res.write('data: ' + json({ choices: [{ delta: { content: '电脑端运行事件验收中。' } }] }) + '\n\n');
    await new Promise(resolve => { releaseModel = resolve; res.on('close', resolve); });
    if (!res.destroyed) res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  const identity = await launch();
  assert.equal(identity.version, version);
  assert.equal(path.resolve(identity.userDataPath), path.resolve(profile));
  assert.equal(path.resolve(identity.workspaceRoot), path.resolve(workspace));
  record('候选程序、版本和隔离资料身份', identity);

  const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1';
  await page.evaluate('window.scodex.saveModelConnection(' + json({
    name: '电脑工作台本机回环验收', baseUrl: endpoint, model: 'desktop-workbench-fixture',
    models: ['desktop-workbench-fixture'], apiKey: 'isolated-test-credential', toolProtocol: 'native', retryLimit: 0,
  }) + ')');
  await page.command('Page.reload');
  await wait(() => page.evaluate('Boolean(window.scodex && document.querySelector("[aria-label=输入工作内容]"))'), 'Connection reload');
  await page.evaluate('window.__desktopEvents=[]; window.scodex.onChatItemEvent(event => window.__desktopEvents.push(event));');
  await page.evaluate('window.__desktopUiErrors=[]; window.addEventListener("error", event => window.__desktopUiErrors.push(String(event.message || event.error || "error"))); window.addEventListener("unhandledrejection", event => window.__desktopUiErrors.push(String(event.reason || "rejection")));');

  await click('[aria-label="电脑工作台"]');
  await wait(() => page.evaluate('Boolean(document.querySelector(".desktop-workbench-panel"))'), 'Computer workbench entry');
  const overview = await page.evaluate(`(() => {
    const text = document.body.innerText;
    const panel = document.querySelector('.desktop-workbench-panel');
    return {
      headings: ['运行状态与事件', '电脑端工具与能力', '电脑端能力与平台参考'].filter(value => text.includes(value)),
      references: ['腾讯 WorkBuddy', 'Claude Cowork', 'OpenAI Codex', 'OpenAI ChatGPT Work'].filter(value => text.includes(value)),
      noExternalConnectionNote: text.includes('不会被标记为已接入'),
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1 || panel.scrollWidth > panel.clientWidth + 1,
      bodyLength: text.length,
    };
  })()`);
  assert.deepEqual(overview.headings, ['运行状态与事件', '电脑端工具与能力', '电脑端能力与平台参考']);
  assert.deepEqual(overview.references, ['腾讯 WorkBuddy', 'Claude Cowork', 'OpenAI Codex', 'OpenAI ChatGPT Work']);
  assert.equal(overview.noExternalConnectionNote, true);
  assert.equal(overview.horizontalOverflow, false);
  record('电脑工作台入口、规划映射和无外部接入标识', overview);

  const quickAccess = await page.evaluate(`(() => {
    const panel = document.querySelector('.desktop-workbench-panel');
    const section = document.querySelector('[data-screen-id="desktop.workbench.quick-access"]');
    const controls = [...panel.querySelectorAll('[data-control-id]')].map(element => element.getAttribute('data-control-id'));
    const screens = [...panel.querySelectorAll('[data-screen-id]')].map(element => element.getAttribute('data-screen-id'));
    return {
      screenId: panel?.getAttribute('data-screen-id'),
      quickLabels: [...section.querySelectorAll('.desktop-quick-access-card')].map(button => button.innerText.split('\\n')[0]),
      conditionLabels: [...section.querySelectorAll('.desktop-runtime-condition')].map(item => item.innerText.split('\\n')[0]),
      conditionValues: [...section.querySelectorAll('.desktop-runtime-condition')].map(item => item.innerText.split('\\n')[1]),
      scenarioLabels: [...panel.querySelectorAll('.desktop-start-card')].map(button => button.innerText.split('\\n')[0]),
      controlCount: controls.length,
      uniqueControlIds: new Set(controls).size === controls.length,
      uniqueScreenIds: new Set(screens).size === screens.length,
      requiredScreens: ['desktop.workbench.start', 'desktop.workbench.runs', 'desktop.workbench.recovery', 'desktop.workbench.tools', 'desktop.workbench.platform-reference'].every(id => screens.includes(id)),
      keyboardReachable: (() => { const first = section.querySelector('.desktop-quick-access-card'); first?.focus(); return document.activeElement === first; })(),
    };
  })()`);
  assert.equal(quickAccess.screenId, 'desktop.workbench');
  assert.deepEqual(quickAccess.quickLabels, ['新建聊天', '最近聊天', '计划任务', '团队任务', '工具与扩展', '设置与权限']);
  assert.deepEqual(quickAccess.conditionLabels, ['项目工作区', '模型连接', '网络与恢复', '本机权限', '后台调度']);
  assert.equal(quickAccess.conditionValues[1], '已配置');
  assert.deepEqual(quickAccess.scenarioLabels, ['日常办公', '数据分析', '资料整理', '演示制作']);
  assert.equal(quickAccess.uniqueControlIds, true);
  assert.equal(quickAccess.uniqueScreenIds, true);
  assert.equal(quickAccess.requiredScreens, true);
  assert.equal(quickAccess.keyboardReachable, true);
  record('电脑端快捷入口、任务起步、运行条件和 Screen/Control ID', quickAccess);

  await click('.desktop-start-card[data-control-id="desktop.start.analysis"]');
  await wait(() => page.evaluate('document.querySelector("[aria-label=输入工作内容]")?.value.includes("数据分析")'), 'Scenario draft');
  const scenarioDraft = await page.evaluate('document.querySelector("[aria-label=输入工作内容]")?.value || ""');
  assert.match(scenarioDraft, /数据分析/);
  record('任务起步场景写入电脑端草稿', { scenarioDraft });
  await click('[aria-label="电脑工作台"]');
  await wait(() => page.evaluate('Boolean(document.querySelector(".desktop-workbench-panel"))'), 'Return from scenario draft');

  const directory = await page.evaluate(`(() => {
    const section = document.querySelector('.desktop-tool-directory-section');
    const cards = [...section.querySelectorAll('.desktop-tool-directory-card')];
    const first = cards[0];
    first?.focus();
    return {
      groups: [...section.querySelectorAll('.desktop-filter-tabs[aria-label="工具目录筛选"] button')].map(button => button.textContent.trim()),
      catalogLabels: ['新建聊天', '文件与代码', '定时任务', '插件', 'SKILL 技能', '模型与连接'].filter(label => section.innerText.includes(label)),
      authorizationVisible: cards.some(card => card.innerText.includes('授权 ·')),
      keyboardReachable: document.activeElement === first,
    };
  })()`);
  assert.deepEqual(directory.groups, ['全部', '对话与项目', '文件与办公', '自动化与扩展', '配置与运行']);
  assert.deepEqual(directory.catalogLabels, ['新建聊天', '文件与代码', '定时任务', '插件', 'SKILL 技能', '模型与连接']);
  assert.equal(directory.authorizationVisible, true);
  assert.equal(directory.keyboardReachable, true);
  record('工具目录规划分组、授权状态和键盘可达性', directory);

  await click('[aria-label="主页"]');
  await setInput('[aria-label="输入工作内容"]', '电脑端运行事件验收');
  await wait(() => page.evaluate('document.querySelector("[aria-label=发送消息]")?.disabled === false'), 'Send ready');
  await click('[aria-label="发送消息"]');
  await requestSeen;
  await click('[aria-label="电脑工作台"]');
  await wait(() => page.evaluate('document.querySelectorAll(".desktop-run-card").length === 1'), 'Live run card');
  const running = await page.evaluate(`(() => {
    const section = document.querySelector('.desktop-run-overview-section');
    return {
      count: section?.querySelector('.desktop-section-count')?.textContent.trim(),
      events: section?.querySelector('.desktop-run-events')?.innerText || '',
      meta: section?.querySelector('.desktop-run-meta')?.innerText || '',
      buttons: [...section.querySelectorAll('.desktop-run-actions button')].map(button => button.textContent.trim()),
    };
  })()`);
  assert.equal(running.count, '1/1');
  assert.ok(running.events.length > 0, 'A live run exposes recent events');
  assert.match(running.meta, /revision/);
  assert.deepEqual(running.buttons, ['暂停', '停止', '固定契约']);
  await click('.desktop-filter-tabs[aria-label="运行状态筛选"] button:nth-child(2)');
  assert.equal(await page.evaluate('document.querySelector(".desktop-filter-tabs[aria-label=\\"运行状态筛选\\"] button:nth-child(2)")?.getAttribute("aria-pressed")'), 'true');
  await setInput('[aria-label="搜索运行状态"]', 'desktop-workbench-fixture');
  await wait(() => page.evaluate('document.querySelector(".desktop-run-overview-section .desktop-section-count")?.textContent.trim() === "1/1"'), 'Run search result');
  record('真实运行卡片、事件摘要、暂停停止和运行筛选', running);

  await setInput('[aria-label="搜索电脑端工具与能力"]', '文件与代码');
  await wait(() => page.evaluate('document.querySelector(".desktop-tool-directory-card")?.innerText.includes("文件与办公")'), 'Tool directory search');
  const tool = await page.evaluate('document.querySelector(".desktop-tool-directory-card")?.innerText');
  assert.match(tool, /文件与办公/);
  await click('.desktop-tool-directory-card');
  await wait(() => page.evaluate('Boolean(document.querySelector(".tool-view.file-view"))'), 'Tool card opens files view');
  assert.equal(await page.evaluate('document.querySelector(".file-view h1")?.textContent.trim()'), '文件与代码');
  record('工具目录关键词筛选和跳转现有文件工作区', { tool, target: '文件与代码' });

  await click('[aria-label="电脑工作台"]');
  await wait(() => page.evaluate('Boolean(document.querySelector(".desktop-workbench-panel"))'), 'Return to workbench');
  await page.command('Emulation.setDeviceMetricsOverride', { width: 840, height: 700, deviceScaleFactor: 1, mobile: false });
  const narrow = await page.evaluate('({ width: innerWidth, horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1, panelOverflow: document.querySelector(".desktop-workbench-panel")?.scrollWidth > document.querySelector(".desktop-workbench-panel")?.clientWidth + 1 })');
  assert.equal(narrow.horizontalOverflow, false);
  assert.equal(narrow.panelOverflow, false);
  await page.command('Emulation.clearDeviceMetricsOverride');
  const rendererErrors = await page.evaluate('window.__desktopUiErrors');
  assert.deepEqual(rendererErrors, []);
  const screenshot = await page.command('Page.captureScreenshot', { format: 'png' });
  const screenshotPath = path.join(output, 'desktop-workbench.png');
  await fs.writeFile(screenshotPath, Buffer.from(screenshot.data, 'base64'));
  record('窄窗口无横向溢出且无 renderer error', { narrow, rendererErrors, screenshot: screenshotPath });

  releaseModel?.();
  await wait(() => page.evaluate('document.querySelectorAll(".desktop-run-card").length === 0'), 'Model completion', 30000);
  await page.evaluate('window.scodex.quitApp()').catch(() => {});
  await wait(() => app.exitCode !== null, 'Packaged workbench exit', 20000);
  report.status = 'passed';
  report.finishedAt = new Date().toISOString();
}

async function cleanup() {
  releaseModel?.();
  if (app && app.exitCode === null) {
    await page?.evaluate('window.scodex.quitApp()').catch(() => {});
    await wait(() => app.exitCode !== null, 'Cleanup workbench exit', 10000).catch(() => app.kill());
  }
  socket?.close();
  if (server) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  try {
    await fs.rm(temporary, { recursive: true, force: true });
    report.temporaryRemoved = true;
  } catch (error) {
    report.temporaryRemoved = false;
    report.cleanupError = error.message;
  }
  await fs.mkdir(output, { recursive: true });
  await fs.writeFile(path.join(output, 'desktop-workbench-ui-verification.json'), json(report, null, 2) + '\n');
}

(async () => {
  try {
    await main();
  } catch (error) {
    report.status = 'failed';
    report.error = error.stack;
    report.events = await page?.evaluate('window.__desktopEvents').catch(() => null);
    report.runSection = await page?.evaluate('document.querySelector(".desktop-run-overview-section")?.innerText').catch(() => null);
    report.uiText = await page?.evaluate('document.body.innerText.slice(-5000)').catch(() => null);
    process.exitCode = 1;
    console.error(error.stack);
  } finally {
    await cleanup();
  }
  console.log('RESULT ' + report.status);
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
