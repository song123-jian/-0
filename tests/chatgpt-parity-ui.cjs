// Actual Electron pointer, renderer, IPC and disk acceptance with isolated data.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const execute = promisify(execFile);
const q = JSON.stringify;
const root = path.resolve(__dirname, '..');
const [target = '--source', version = require('../package.json').version, outputArg] = process.argv.slice(2);
const output = path.resolve(outputArg || 'release/chatgpt-parity-1.3.224-20261219/source-ui');
const report = { target, version, checks: [], requests: [], environment: { node: process.version, os: os.release() },
  limitations: ['Model responses use a local fixture. Public model reasoning and Windows native DPI or touch are outside this run.'] };
let app, socket, page, preview, server, fixture, profile, home, launcher, origin, workspace, other, personal;
const val = code => page.evaluate(code);
const until = (fn, label, timeout = 12000) => wait(fn, label, timeout);
const visible = selector => val(`Boolean(document.querySelector(${q(selector)})?.checkVisibility({visibilityProperty:true}))`);
const record = (name, detail) => { report.checks.push({ name, status: 'passed', detail }); console.log('PASS ' + name); };
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const historyFile = () => path.join(profile, 'conversations.json');
const library = async () => JSON.parse(await fs.readFile(historyFile(), 'utf8'));
const chat = async id => (await library()).conversations.find(item => item.id === id);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function point(selector) {
  await until(() => visible(selector), 'Visible ' + selector);
  await val(`document.querySelector(${q(selector)}).scrollIntoView({block:'nearest',behavior:'instant'});true`);
  return val(`(()=>{const e=document.querySelector(${q(selector)}),b=e.getBoundingClientRect();return{x:b.x+Math.min(b.width/2,90),y:b.y+b.height/2};})()`);
}
async function move(p, buttons = 0) { await page.command('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p, buttons, button: buttons ? 'left' : 'none' }); }
async function click(selector) {
  if (/置顶 |归档 /u.test(selector)) {
    const row = await val(`(()=>{const e=document.querySelector(${q(selector)})?.closest('.sidebar-conversation-row'),b=e?.getBoundingClientRect();return b&&{x:b.left+30,y:b.top+b.height/2}})()`);
    if (row) await move(row);
  }
  await move(await point(selector));
  const p = await until(() => val(`(()=>{const e=document.querySelector(${q(selector)}),b=e?.getBoundingClientRect();if(!b||e.disabled)return false;const x=b.x+b.width/2,y=b.y+b.height/2;return e.contains(document.elementFromPoint(x,y))&&{x,y}})()`), 'Pointer ' + selector);
  for (const type of ['mousePressed', 'mouseReleased']) await page.command('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
}
async function key(key, code) {
  for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code });
}
async function hover(selector) { await move(await point(selector)); await until(() => visible('.sidebar-hover-card'), 'Hover card'); }
async function drag(from, to, mode = '') {
  const start = await point(from), end = typeof to === 'string' ? await point(to) : to;
  await move(start);
  await page.command('Input.dispatchMouseEvent', { type: 'mousePressed', ...start, button: 'left', clickCount: 1 });
  await move({ x: start.x + 9, y: start.y + 3 }, 1);
  await until(() => visible('.sidebar-drag-preview'), 'Drag title');
  await move(end, 1);
  const state = await val(`({target:document.querySelector('.is-drop-target')?.getAttribute('data-sidebar-drop'),invalid:document.querySelector('.sidebar-drag-preview')?.dataset.invalid,sourceOpacity:getComputedStyle(document.querySelector('.sidebar-conversation-row.is-dragging')).opacity})`);
  if (mode === 'escape') await key('Escape', 27);
  if (mode === 'edge') {
    const rail = await val(`(()=>{const e=document.querySelector('#workbench-sidebar'),b=e.getBoundingClientRect();return{x:b.left+60,y:b.bottom-8,before:e.scrollTop}})()`);
    await move({ x: rail.x, y: rail.y }, 1);
    await until(async () => (await val('document.querySelector("#workbench-sidebar").scrollTop')) > rail.before, 'Edge scroll');
    state.edgeScrolled = true; await key('Escape', 27);
  }
  await page.command('Input.dispatchMouseEvent', { type: 'mouseReleased', ...end, button: 'left', clickCount: 1 });
  await until(async () => !await visible('.sidebar-drag-preview'), 'Drag settled');
  return state;
}
async function chooseProject(id) {
  await click('[data-project-id="' + id + '"]');
  await until(() => val(`window.scodex.getAppState().then(s=>s.activeProjectId===${q(id)})`), 'Project selected');
}
async function launch() {
  const port = await freePort();
  const env = { ...process.env, APPDATA: path.join(fixture, 'appdata'), LOCALAPPDATA: path.join(fixture, 'localappdata'), SCODEX_HOME: home, CODEX_HOME: home,
    SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') };
  for (const name of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'CATBEE_API_KEY', 'SCODEX_LIVE_API_KEY']) delete env[name];
  app = spawn(target === '--source' ? require('electron') : path.resolve(target), [...(launcher ? [launcher] : []), '--remote-debugging-port=' + port,
    '--scodex-profile=' + profile, '--user-data-dir=' + profile, '--scodex-home=' + home, '--disable-gpu', '--disable-background-networking'], { cwd: fixture, env, windowsHide: true, stdio: 'ignore' });
  report.lastPid = app.pid;
  const tab = await until(async () => {
    if (app.exitCode !== null) throw Error('Application exited ' + app.exitCode);
    return (await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json())).find(t => t.type === 'page' && t.url.startsWith(origin || 'file:'));
  }, 'Electron startup', 60000);
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket); await page.command('Emulation.setFocusEmulationEnabled', { enabled: true });
  await until(() => visible('.reference-new-chat:not(:disabled)'), 'Workbench ready', 30000);
  assert.equal(await val('window.scodex.getAppState().then(s=>s.version)'), version);
  await delay(450);
}
async function quit() {
  if (!page || app.exitCode !== null) return;
  await val('window.scodex.quitApp()');
  await until(() => app.exitCode !== null, 'Normal app exit', 25000);
  assert.equal(app.exitCode, 0); socket.close();
}
const answer = ['## 方案交付', '本轮完成隔离资料核对。', '### 当前已核实状态', '| 范围 | 当前实现 | 需要改造 |\n| --- | --- | --- |\n| 合成项目 | 中文资料完整 | 已核对 |',
  '### 目标运行链', '```text', '鼠标操作 → 保存 → 重开核对', '```', '### AGENTS.md 目标规则', '按本轮授权执行。',
  '## 实施总结', '完成应用流程核对。', '## 程序验收', '模型内容由回环提供。', '## 未完成', '公网模型行为待验证。',
  '## 验证结果', '已记录应用层证据。', '## 实施下一步计划', '暂无。', '## 交付状态', '**交付使用（只读方案）** 当前仅供核对。', '使用 Skill：无'].join('\n\n');
async function submit(prompt) {
  const before = report.requests.length;
  await click('.composer-box textarea[aria-label="输入工作内容"]');
  await page.command('Input.insertText', { text: prompt });
  await click('[aria-label="发送消息"]');
  await until(() => report.requests.length > before, 'Model received request', 30000);
  await until(async () => !await visible('[aria-label="停止生成"]') && await val(`document.querySelector('.conversation-scroll')?.textContent.includes('当前仅供核对')`), 'Answer complete', 30000);
  await delay(200);
  return report.requests.at(-1);
}
async function run() {
  await fs.mkdir(output, { recursive: true });
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-parity-'));
  profile = path.join(fixture, 'profile'); home = path.join(fixture, 'home'); workspace = path.join(fixture, 'project'); other = path.join(fixture, 'other'); personal = path.join(fixture, 'personal', 'AGENTS.md');
  for (const dir of [profile, home, workspace, other, path.dirname(personal), path.join(fixture, 'appdata'), path.join(fixture, 'localappdata')]) await fs.mkdir(dir);
  await execute('git', ['init', '-b', 'main', workspace], { windowsHide: true });
  const rules = await fs.readFile(path.join(root, 'AGENTS.md'), 'utf8');
  await fs.writeFile(personal, rules); await fs.writeFile(path.join(home, 'AGENTS.md'), rules); await fs.writeFile(path.join(workspace, 'AGENTS.md'), rules);
  await fs.writeFile(path.join(other, 'AGENTS.md'), 'OTHER-PROJECT-RULE：第二项目仅用于隔离验收。\n');
  const now = new Date().toISOString();
  const image = { mimeType: 'image/png', dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jQ1cAAAAASUVORK5CYII=' };
  const sourceMessages = [{ id: 'three-image-user', role: 'user', createdAt: now, content: '同名请求，保留原会话三张图片。', images: ['one', 'two', 'three'].map(name => ({ ...image, name: name + '.png' })) },
    { id: 'three-image-answer', role: 'assistant', createdAt: now, content: answer, finalContentOffset: 0 }];
  const chats = [{ id: 'images-chat', title: '同名请求', projectId: '', messages: sourceMessages }, { id: 'same-title', title: '同名请求', projectId: 'project-a', messages: [] },
    { id: 'quick-chat', title: '快捷操作验收', projectId: '', messages: [] }, ...Array.from({ length: 28 }, (_, i) => ({ id: 'filler-' + i, title: '历史对话 ' + i, projectId: '', messages: [] }))]
    .map(item => ({ createdAt: now, updatedAt: now, mode: 'answer', draft: '', ...item }));
  await fs.writeFile(historyFile(), q({ version: 2, activeId: 'images-chat', conversations: chats }));
  await fs.writeFile(path.join(profile, 'settings.json'), q({ workspaceRoot: workspace, activeProjectId: 'project-a', projects: [
    { id: 'project-a', name: 'Scodex', path: workspace }, { id: 'project-b', name: 'ScodexAPP', path: other }], preferences: { contextAccess: 'full', codexPersonalRulesEnabled: true, codexPersonalRulesFile: personal,
      railCollapsed: false, showNavigationPanel: true, trayEnabled: false, closeConfirmation: 'never', closeToTray: false, browserPanelOpen: false, notifyOnComplete: false, notifyOnQuestions: false, themeMode: 'light', chatSummaryPinned: false } }));
  await fs.writeFile(path.join(home, 'codex-settings.json'), q({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, workspaceDependencies: false }));
  server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(q({ data: [{ id: 'parity-model' }] })); }
      let text = ''; for await (const part of req) text += part;
      const body = JSON.parse(text), system = body.messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
      report.requests.push({ system, model: body.model });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: ' + q({ choices: [{ delta: { content: answer } }] }) + '\n\ndata: [DONE]\n\n');
    } catch (error) { report.serverError = error.stack; res.writeHead(500); res.end('{}'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  if (target === '--source') {
    const { build, preview: serve } = await import('vite');
    const renderer = path.join(fixture, 'renderer');
    await build({ root, build: { outDir: renderer, emptyOutDir: false } });
    preview = await serve({ root, preview: { host: '127.0.0.1', port: 0, strictPort: true }, build: { outDir: renderer } });
    origin = 'http://127.0.0.1:' + preview.httpServer.address().port + '/';
    launcher = path.join(fixture, 'launcher'); await fs.mkdir(launcher);
    await fs.writeFile(path.join(launcher, 'package.json'), q({ name: 'parity-acceptance', version, main: 'start.cjs' }));
    await fs.writeFile(path.join(launcher, 'start.cjs'), `const {BrowserWindow}=require('electron');const load=BrowserWindow.prototype.loadURL;BrowserWindow.prototype.loadURL=function(url,...args){const parsed=new URL(url);if(parsed.origin==='http://127.0.0.1:4178'){const destination=new URL(${q(origin)});destination.search=parsed.search;url=destination.href;}return load.call(this,url,...args);};require(${q(path.join(root, 'electron/main.cjs'))});`);
  }
  await launch();
  const imagesHash = digest(q((await chat('images-chat')).messages));
  await page.command('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  assert.equal(await val(`document.querySelectorAll('[data-message-id="three-image-user"] img').length`), 3);
  record('同名会话按 ID 隔离，原会话显示三图', { id: 'images-chat', differentId: 'same-title', images: 3 });
  await hover('[data-chat-id="images-chat"]');
  assert.match(await val('document.querySelector(".sidebar-hover-card").textContent'), /同名请求/);
  assert.equal(await visible('[aria-label="置顶 同名请求"]'), true);
  await hover('[data-project-id="project-a"]');
  await until(() => val('document.querySelector(".sidebar-hover-card")?.textContent.includes("main")'), 'Actual repository branch');
  record('悬停显示聊天信息、快捷操作及真实项目仓库分支', { preview: await val('document.querySelector(".sidebar-hover-card").innerText') });
  await click('.sidebar-hover-card button'); await until(() => visible('.workspace-action-dialog'), 'Project edit');
  await key('Escape', 27);
  await click('[aria-label="置顶 快捷操作验收"]');
  await until(async () => (await chat('quick-chat')).pinned, 'Pin persisted');
  await click('[aria-label="归档 快捷操作验收"]');
  await until(async () => (await chat('quick-chat')).archivedAt, 'Archive persisted');
  record('置顶与归档经快捷按钮保存到磁盘', { id: 'quick-chat' });
  const moved = await drag('[data-chat-id="images-chat"]', '[data-project-id="project-b"]');
  assert.equal(moved.target, 'project-b'); assert.equal(moved.sourceOpacity, '0.35');
  await until(async () => (await chat('images-chat')).projectId === 'project-b', 'Cross-project persisted');
  assert.equal(digest(q((await chat('images-chat')).messages)), imagesHash);
  record('拖入项目显示源淡化、浮动标题、整组高亮并保存三图', moved);
  await delay(450);
  const sameBefore = digest(await fs.readFile(historyFile())), sameTime = (await fs.stat(historyFile())).mtimeMs;
  await drag('[data-project-chat-id="images-chat"]', '[data-project-id="project-b"]'); await delay(350);
  assert.equal(digest(await fs.readFile(historyFile())), sameBefore); assert.equal((await fs.stat(historyFile())).mtimeMs, sameTime);
  record('相同目标拖放保持文件字节与修改时间', { sha256: sameBefore, mtimeMs: sameTime });
  const cancelled = await drag('[data-project-chat-id="images-chat"]', '[data-project-id="project-a"]', 'escape');
  const invalid = await drag('[data-project-chat-id="images-chat"]', { x: 900, y: 250 });
  assert.equal(invalid.invalid, 'true'); assert.equal((await chat('images-chat')).projectId, 'project-b');
  assert.equal(digest(await fs.readFile(historyFile())), sameBefore);
  record('Escape 与无效落点取消保持原归属及文件内容', { cancelled, invalid });
  const edge = await drag('[data-project-chat-id="images-chat"]', '[data-project-id="project-b"]', 'edge');
  record('侧栏边缘自动滚动并可取消', edge);
  await move({ x: 700, y: 200 });
  const stored = historyFile() + '.retained';
  await fs.rename(historyFile(), stored); await fs.mkdir(historyFile());
  try {
    await drag('[data-project-chat-id="images-chat"]', '[data-project-id="project-a"]');
    await until(() => val('Boolean(document.querySelector(".toast[data-tone=error]"))'), 'Save failure notice');
    assert.equal(await visible('[data-project-chat-id="images-chat"]'), true);
    assert.equal(digest(await fs.readFile(stored)), sameBefore);
  } finally { await fs.rmdir(historyFile()); await fs.rename(stored, historyFile()); }
  assert.equal((await chat('images-chat')).projectId, 'project-b');
  record('真实存储失败保留原会话归属和磁盘内容', { restored: true, sha256: sameBefore });
  await drag('[data-project-chat-id="images-chat"]', '[data-project-id="project-a"]');
  await until(async () => (await chat('images-chat')).projectId === 'project-a', 'Retry saved');
  await drag('[data-project-chat-id="images-chat"]', '.sidebar-recent-group > .rail-section-head');
  await until(async () => !(await chat('images-chat')).projectId, 'Recent ungroup saved');
  await click('[data-chat-id="images-chat"]');
  await until(() => val('document.querySelectorAll("[data-message-id=three-image-user] img").length === 3'), 'Three-image conversation selected');
  assert.equal(digest(q((await chat('images-chat')).messages)), imagesHash);
  record('失败恢复后重试并拖回最近，三图消息和 ID 完整', { id: 'images-chat', messagesSha256: imagesHash });
  await chooseProject('project-a');
  await click('.reference-new-chat');
  const sources = await val('window.scodex.previewEffectiveRules()');
  assert.equal(sources.length, 3); assert.equal(sources.filter(s => !s.sharedBody).length, 1);
  assert.equal(new Set(sources.map(s => s.hash)).size, 1);
  await val(`window.scodex.saveModelConnection({name:'本机规则验收',baseUrl:${q('http://127.0.0.1:' + server.address().port + '/v1')},model:'parity-model',apiKey:'isolated-fixture',models:['parity-model'],toolProtocol:'native'}).then(()=>location.reload())`);
  await until(() => visible('.reference-new-chat:not(:disabled)'), 'Connection loaded');
  await click('.reference-new-chat');
  const first = await submit('规则去重验收');
  assert.equal(first.system.split('# Codex 个人工作规则').length - 1, 1);
  for (let i = 1; i <= 7; i++) assert.ok(first.system.includes('## ' + i + '.'), 'Rule section ' + i);
  record('三来源同文正文加载一次，七节规则进入实际请求', { sources, ruleBodies: 1 });
  await val(`window.scodex.savePreferences({codexPersonalRulesEnabled:false})`);
  assert.equal((await val('window.scodex.previewEffectiveRules()')).some(s => s.scope === 'codex-personal'), false);
  await val(`window.scodex.savePreferences({codexPersonalRulesEnabled:true})`);
  await fs.appendFile(personal, '\nPERSONAL-RELOAD-MARKER：规则变更后重新加载。\n');
  const reloaded = await val('window.scodex.previewEffectiveRules()');
  assert.equal(reloaded.find(s => s.scope === 'codex-personal').sharedBody, false);
  await click('.reference-new-chat');
  assert.ok((await submit('规则变更加载验收')).system.includes('PERSONAL-RELOAD-MARKER'));
  await chooseProject('project-b'); await click('.reference-new-chat');
  assert.ok((await submit('项目切换规则验收')).system.includes('OTHER-PROJECT-RULE'));
  record('个人规则停用、重新启用、文件变更与项目切换实时加载', { reloadedSources: reloaded });
  await chooseProject('project-a'); await click('[data-chat-id="images-chat"]');
  await until(() => visible('[data-message-id="three-image-answer"]'), 'Reference answer selected');
  const presentation = await val(`(()=>{const m=document.querySelector('[data-message-id="three-image-answer"]'),c=m.querySelector('.message-code-block'),t=m.querySelector('table');return{width:m.getBoundingClientRect().width,headings:[...m.querySelectorAll('h2,h3')].map(e=>e.textContent),radius:getComputedStyle(c).borderRadius,tableHeader:getComputedStyle(t.querySelector('th')).backgroundColor,images:[...document.querySelectorAll('[data-message-id="three-image-user"] img')].map(e=>e.getBoundingClientRect().toJSON())}})()`);
  assert.ok(presentation.width <= 736); assert.equal(presentation.radius, '20px'); assert.equal(presentation.tableHeader, 'rgba(0, 0, 0, 0)');
  assert.equal(presentation.headings.filter(s => s === '交付状态').length, 1);
  assert.equal(presentation.headings.some(s => /^\d+[.、]/u.test(s)), false);
  const layouts = [];
  for (const theme of ['light', 'dark']) {
    await val(`window.scodex.savePreferences({themeMode:${q(theme)}}).then(()=>location.reload())`);
    await until(() => visible('.composer-box textarea'), 'Theme reload');
    for (const [width, height, scale] of [[1280,900,1],[900,800,1.25],[600,800,1.5],[360,720,1]]) {
      await page.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
      const layout = await val('({width:innerWidth,height:innerHeight,scroll:document.documentElement.scrollWidth,send:document.querySelector(".send-button").getBoundingClientRect().toJSON()})');
      assert.ok(layout.scroll <= width + 1, 'No document overflow'); assert.ok(layout.send.bottom <= height && layout.send.x >= 0, 'Send reachable');
      layouts.push({ theme, scale, ...layout });
    }
  }
  await page.command('Emulation.clearDeviceMetricsOverride');
  await val(`window.scodex.savePreferences({themeMode:'light'}).then(()=>location.reload())`);
  await until(() => visible('.composer-box textarea'), 'Final theme');
  record('附件三正文、表格、代码与八组主题缩放布局', { presentation, layouts });
  await quit(); await launch();
  assert.equal((await chat('images-chat')).projectId || '', '');
  assert.equal(digest(q((await chat('images-chat')).messages)), imagesHash);
  assert.ok((await val('window.scodex.previewEffectiveRules()')).some(s => s.scope === 'codex-personal'));
  await click('[data-chat-id="images-chat"]');
  await until(() => val('document.querySelectorAll("[data-message-id=three-image-user] img").length === 3'), 'Reopened three-image conversation');
  record('正常退出重开后会话、三图和个人规则保持', { id: 'images-chat', messagesSha256: imagesHash });
  const screenshot = await page.command('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(path.join(output, 'chat.png'), Buffer.from(screenshot.data, 'base64'));
  report.status = 'passed';
}
run().catch(async error => {
  report.status = 'failed'; report.error = error.stack; process.exitCode = 1; console.error(error);
  if (page) report.lastUi = await val('document.body.innerText.slice(-5000)').catch(() => null);
}).finally(async () => {
  await quit().catch(error => { report.exitError = error.message; process.exitCode = 1; });
  socket?.close(); server?.closeAllConnections();
  if (server) await new Promise(resolve => server.close(resolve));
  await preview?.close(); report.exitCode = app?.exitCode; report.fixture = fixture;
  await fs.mkdir(output, { recursive: true });
  await fs.writeFile(path.join(output, 'report.json'), q(report), { flag: 'wx' });
});
