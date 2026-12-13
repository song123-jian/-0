const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');

const root = path.resolve(__dirname, '..');
const version = require('../package.json').version;
const executable = path.resolve(process.argv[2] || path.join(root, 'release/codex-plan-goal-1.3.203-final-20261213/candidate-r1/win-unpacked/Scodex工作台.exe'));
const output = path.resolve(process.argv[3] || path.join(root, 'release/codex-plan-goal-1.3.203-final-20261213/candidate-r1/recovery-ui'));
const temporary = path.join(os.tmpdir(), 'scodex-desktop-recovery-' + randomUUID());
const profile = path.join(temporary, 'profile');
const workspace = path.join(temporary, 'workspace');
const home = path.join(temporary, 'codex-home');
const reference = path.join(temporary, 'reference');
const agents = path.join(temporary, 'agents');
const json = JSON.stringify;
const prompt = '请完成一次断线恢复验收并保留任务状态。';
const partial = '断线前已收到的部分正文。';
let app;
let page;
let socket;
let server;
let pendingResponse;
let requestSeen;
let requestSeenResolve;

function readRequest(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function click(selector) {
  await wait(() => page.evaluate(`(() => { const element = document.querySelector(${json(selector)}); if (!element || element.disabled) return false; element.click(); return true; })()`), 'Click ' + selector);
}

async function launch() {
  const port = await freePort();
  app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--disable-gpu', '--no-proxy-server'], {
    cwd: path.dirname(executable), windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'],
    env: { ...process.env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: reference, SCODEX_REFERENCE_AGENTS_HOME: agents, NO_PROXY: '127.0.0.1' },
  });
  const target = await wait(async () => {
    const targets = await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json());
    return targets.find(item => item.type === 'page' && item.url.startsWith('file:') && !item.url.endsWith('/desktop-control.html'));
  }, 'Recovery workbench page', 60000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, 'open');
  page = connect(socket);
  await wait(() => page.evaluate('Boolean(window.scodex && document.querySelector("[aria-label=输入工作内容]"))'), 'Recovery renderer ready', 60000);
}

async function main() {
  await fs.mkdir(output, { recursive: true });
  await fs.mkdir(temporary, { recursive: true });
  for (const directory of [profile, workspace, home, reference, agents]) await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(profile, 'settings.json'), json({
    workspaceRoot: workspace,
    activeProjectId: 'recovery-project',
    projects: [{ id: 'recovery-project', name: '断线恢复验收', path: workspace }],
    preferences: { contextAccess: 'full', trayEnabled: false, closeConfirmation: 'never' },
  }), { flag: 'wx' });

  requestSeen = new Promise(resolve => { requestSeenResolve = resolve; });
  server = http.createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(json({ data: [{ id: 'desktop-recovery-fixture' }] }));
      return;
    }
    const body = JSON.parse(await readRequest(req));
    assert.ok(body.messages.some(message => message.role === 'user' && String(message.content).includes(prompt)));
    requestSeenResolve?.();
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
    res.write('data: ' + json({ choices: [{ delta: { content: partial } }] }) + '\n\n');
    pendingResponse = res;
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  await launch();
  assert.equal(await page.evaluate('window.scodex.getAppState().then(state => state.version)'), version);
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1';
  await page.evaluate('window.scodex.saveModelConnection(' + json({
    name: '电脑端断线恢复回环验收', baseUrl: endpoint, model: 'desktop-recovery-fixture', models: ['desktop-recovery-fixture'],
    apiKey: 'desktop-recovery-fixture-key', toolProtocol: 'native', retryLimit: 0,
  }) + ')');
  await page.command('Page.reload');
  await wait(() => page.evaluate('Boolean(window.scodex && document.querySelector("[aria-label=输入工作内容]"))'), 'Reload recovery connection');
  await page.evaluate('window.__recoveryUiErrors=[]; window.addEventListener("error", event => window.__recoveryUiErrors.push(String(event.message || "error"))); window.addEventListener("unhandledrejection", event => window.__recoveryUiErrors.push(String(event.reason || "rejection")));');
  await page.evaluate(`(() => { const element = document.querySelector('[aria-label="输入工作内容"]'); const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; setter.call(element, ${json(prompt)}); element.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await click('[aria-label="发送消息"]');
  await requestSeen;
  await wait(() => page.evaluate(`document.querySelector('.assistant-message')?.innerText.includes(${json(partial)})`), 'Partial response visible');
  pendingResponse.destroy();
  const conversationPath = path.join(profile, 'conversations.json');
  const interrupted = await wait(async () => {
    const library = JSON.parse(await fs.readFile(conversationPath, 'utf8'));
    const message = library.conversations[0]?.messages?.at(-1);
    return message?.finishedAt && message.resumable ? message : null;
  }, 'Saved resumable conversation', 30000);
  await click('[aria-label="电脑工作台"]');
  await wait(() => page.evaluate('Boolean(document.querySelector(".desktop-workbench-panel"))'), 'Recovery workbench visible');
  const overview = await page.evaluate(`(() => {
    const panel = document.querySelector('.desktop-workbench-panel');
    const conditions = [...panel.querySelectorAll('.desktop-runtime-condition')].map(item => ({ label: item.children[0]?.textContent, value: item.children[1]?.textContent, detail: item.children[2]?.textContent }));
    const cards = [...panel.querySelectorAll('.desktop-recovery-card')].map(item => item.innerText);
    return {
      network: conditions.find(item => item.label === '网络与恢复'),
      recoveryCards: cards,
      screenId: panel.getAttribute('data-screen-id'),
      recoveryScreen: panel.querySelector('[data-screen-id="desktop.workbench.recovery"]')?.getAttribute('data-screen-id'),
      rendererErrors: window.__recoveryUiErrors,
    };
  })()`);
  assert.equal(overview.screenId, 'desktop.workbench');
  assert.equal(overview.recoveryScreen, 'desktop.workbench.recovery');
  assert.ok(['需重试', '等待恢复'].includes(overview.network.value), 'Network condition exposes recovery state');
  assert.ok(overview.network.detail.includes('1 项任务保留'), 'Recovery count is visible');
  assert.equal(overview.recoveryCards.length, 1);
  assert.match(overview.recoveryCards[0], /断线恢复验收|模型响应中断|打开聊天继续/);
  assert.deepEqual(overview.rendererErrors, []);
  await click('.desktop-recovery-card');
  await wait(() => page.evaluate('Boolean(document.querySelector("[aria-label=接续已停止的任务]"))'), 'Continue action visible');
  const screenshot = await page.command('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(path.join(output, 'desktop-workbench-recovery.png'), Buffer.from(screenshot.data, 'base64'));
  const report = { status: 'passed', version, executable, interrupted: { resumable: interrupted.resumable, finishedAt: interrupted.finishedAt }, overview, screenshot: path.join(output, 'desktop-workbench-recovery.png') };
  await fs.writeFile(path.join(output, 'desktop-workbench-recovery-ui-verification.json'), json(report, null, 2) + '\n');
  console.log('PASS computer workbench exposes network recovery state and continuation');
}

async function cleanup() {
  pendingResponse?.destroy();
  if (app && app.exitCode === null) {
    await page?.evaluate('window.scodex.quitApp()').catch(() => {});
    await wait(() => app.exitCode !== null, 'Quit recovery workbench', 12000).catch(() => app.kill());
  }
  socket?.close();
  if (server) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  await fs.rm(temporary, { recursive: true, force: true });
}

(async () => {
  try {
    await main();
  } finally {
    await cleanup();
  }
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
