// Real Electron acceptance. Profiles, projects and the model service are isolated.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');
const q = JSON.stringify;
const [target = '--source', version = require('../package.json').version, outputArg] = process.argv.slice(2);
const root = path.resolve(__dirname, '..');
const output = path.resolve(outputArg || path.join(root, 'release/chatgpt-redesign-1.3.223-20261218/desktop'));
const report = { version, target, checks: [], requests: [], environment: { node: process.version, platform: process.platform, os: os.release() } };
let app, page, mainPage, socket, preview, server, fixture, debugPort;
const childSockets = [];
const val = code => page.evaluate(code);
const visible = selector => val(`Boolean(document.querySelector(${q(selector)})?.checkVisibility({visibilityProperty:true}))`);
const until = (fn, text, timeout = 10000) => wait(fn, text, timeout);
const record = (name, detail) => { report.checks.push({ name, detail, passed: true }); console.log('PASS ' + name); };
async function click(selector) {
  await until(() => visible(selector), 'Visible ' + selector);
  await val(`document.querySelector(${q(selector)}).scrollIntoView({block:'nearest',behavior:'instant'}); true`);
  const hover = await val(`(() => {const r=document.querySelector(${q(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await page.command('Input.dispatchMouseEvent',{type:'mouseMoved',...hover});
  const point = await until(() => val(`(() => {const e=document.querySelector(${q(selector)});if(!e||e.disabled)return false;const b=e.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2;return e.contains(document.elementFromPoint(x,y))&&{x,y};})()`), 'Pointer ' + selector);
  for (const type of ['mousePressed', 'mouseReleased']) await page.command('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
}
async function key(key, code, modifiers = 0) {
  for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code, modifiers,
    ...(key === 'Enter' && type === 'keyDown' ? { text: '\r', unmodifiedText: '\r' } : {}) });
}
async function fill(selector, text) {
  await click(selector);
  await val(`(() => {const e=document.querySelector(${q(selector)});const p=e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(p,'value').set.call(e,${q(text)});e.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);
}
async function select(selector, value) {
  await val(`(() => {const e=document.querySelector(${q(selector)});Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,${q(value)});e.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
}
const input = '.composer-box textarea[aria-label="输入工作内容"]';
async function send(text) { await fill(input, text); await click('[aria-label="发送消息"]'); }
async function questionReady(text) {
  await click('.reference-new-chat');
  await send(text);
  await until(() => visible('.composer-area .input-question'), 'Question above composer', 20000);
}
async function openChild(variant, chatId) {
  await val(`window.scodex.openWorkspaceWindow('chat',${q(chatId)},${q(variant)})`);
  const target = await until(async () => (await fetch('http://127.0.0.1:' + debugPort + '/json/list').then(r => r.json()))
    .find(item => item.type === 'page' && item.url.includes('workspaceWindow=chat') && item.url.includes('compact=1') === (variant === 'mini')), 'Independent chat window');
  const childSocket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve,reject) => { childSocket.addEventListener('open',resolve,{once:true}); childSocket.addEventListener('error',reject,{once:true}); });
  childSockets.push(childSocket);
  return connect(childSocket);
}
const question = { questions: [
  { id: 'colour', header: '配色', question: '你希望使用哪种配色？', options: [{ label: '浅色', description: '明亮的工作区' }, { label: '深色', description: '较暗的工作区' }] },
  { id: 'note', header: '补充', question: '还有什么需要说明？', options: [{ label: '保持简洁', description: '只给出关键内容' }, { label: '展示细节', description: '给出完整的说明' }] },
] };
function respond(res, message) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const delta = message.tool_calls ? { tool_calls: message.tool_calls.map((call, index) => ({ index, ...call })) } : message;
  res.end('data: ' + q({ choices: [{ delta }] }) + '\n\ndata: ' + q({ choices: [{ delta: {}, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
}
async function launch(profile, home, launcher, origin) {
  const port = debugPort = await freePort();
  const env = { ...process.env, APPDATA: path.join(fixture, 'appdata'), LOCALAPPDATA: path.join(fixture, 'localappdata'), SCODEX_HOME: home, CODEX_HOME: home,
    SCODEX_REFERENCE_HOME: path.join(home, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(home, 'agents') };
  for (const name of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'CATBEE_API_KEY', 'SCODEX_LIVE_API_KEY']) delete env[name];
  app = spawn(target === '--source' ? require('electron') : path.resolve(target), [...(launcher ? [launcher] : []), '--remote-debugging-port=' + port,
    '--scodex-profile=' + profile, '--user-data-dir=' + profile, '--scodex-home=' + home, '--disable-gpu', '--disable-background-networking'], { cwd: fixture, env, windowsHide: true, stdio: 'ignore' });
  const tab = await until(async () => {
    if (app.exitCode !== null) throw Error('Electron exited ' + app.exitCode);
    const tabs = await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json());
    return tabs.find(t => t.type === 'page' && t.url.startsWith(origin || 'file:') && !t.url.includes('workspaceWindow='));
  }, 'Electron renderer', 55000);
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket);
  mainPage = page;
  await page.command('Emulation.setFocusEmulationEnabled', { enabled: true });
  await until(() => visible('.reference-new-chat:not(:disabled)'), 'Workbench ready', 30000);
  assert.equal(await val('window.scodex.getAppState().then(s=>s.version)'), version);
}
async function run() {
  await fs.mkdir(output, { recursive: true });
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-redesign-'));
  const profile = path.join(fixture, 'profile'), workspace = path.join(fixture, 'project'), home = path.join(fixture, 'home');
  await Promise.all([profile, workspace, home, path.join(fixture, 'appdata'), path.join(fixture, 'localappdata')].map(p => fs.mkdir(p)));
  const now = new Date().toISOString();
  const chats = Array.from({ length: 17 }, (_, i) => ({ id: 'reference-' + i, projectId: 'reference-project', title: i === 0 ? '参考对话' : '历史对话 ' + i,
    mode: 'answer', createdAt: now, updatedAt: now, draft: '', messages: i ? [] : [{ id: 'source-user', role: 'user', createdAt: now, content: '请检查合成资料',
      attachments: [{ name: '核对资料.txt', size: 8, text: '仅作验收' }] }, { id: 'source-answer', role: 'assistant', createdAt: now, content: '已经完成核对。\n\n```js\nconst result = true;\n```',
      finalContentOffset: 0, operations: [{ id: 'search-reference', name: 'browser_search', status: 'succeeded', contentOffset: 0, detail: '合成搜索' }] }] }));
  await fs.writeFile(path.join(profile, 'settings.json'), q({ workspaceRoot: workspace, activeProjectId: 'reference-project', projects: [{ id: 'reference-project', name: '界面验收项目', path: workspace }],
    preferences: { railCollapsed: false, showNavigationPanel: true, browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'never', notifyOnComplete: false, notifyOnQuestions: false, themeMode: 'light', appearancePreset: 'scodex', chatSummaryPinned: false } }), { flag: 'wx' });
  await fs.writeFile(path.join(profile, 'conversations.json'), q({ version: 2, activeId: chats[0].id, conversations: chats }), { flag: 'wx' });
  await fs.writeFile(path.join(home, 'codex-settings.json'), q({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, workspaceDependencies: false }), { flag: 'wx' });
  server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(q({ data: [{ id: 'reference-model' }] })); }
      let text = ''; for await (const part of req) text += part;
      const body = JSON.parse(text), index = body.messages.findLastIndex(m => m.role === 'user');
      const toolResult = body.messages.slice(index + 1).find(m => m.role === 'tool');
      report.requests.push({ model: body.model, toolResult: toolResult?.content || null });
      if (toolResult) return respond(res, { content: '回答已收到，验收完成。' });
      if (q(body.messages[index]).includes('提问验收')) return respond(res, { tool_calls: [{ id: 'question-' + report.requests.length, type: 'function', function: { name: 'request_user_input', arguments: q(question) } }] });
      if (q(body.messages[index]).includes('停止验收')) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: ' + q({choices:[{delta:{content:'等待停止的正文。'}}]}) + '\n\n');
        return;
      }
      respond(res, { content: '桌面发送与回复验收通过。' });
    } catch (error) { report.serverError = error.stack; res.writeHead(500); res.end('{}'); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  let launcher, origin;
  if (target === '--source') {
    const { build, preview: serve } = await import('vite');
    const renderer = path.join(fixture, 'renderer');
    await build({ root, build: { outDir: renderer, emptyOutDir: false } });
    preview = await serve({ root, preview: { host: '127.0.0.1', port: 0, strictPort: true }, build: { outDir: renderer } });
    origin = 'http://127.0.0.1:' + preview.httpServer.address().port + '/';
    launcher = path.join(fixture, 'launcher'); await fs.mkdir(launcher);
    await fs.writeFile(path.join(launcher, 'package.json'), q({ name: 'redesign-acceptance', version, main: 'start.cjs' }));
    await fs.writeFile(path.join(launcher, 'start.cjs'), `const {BrowserWindow}=require('electron');const load=BrowserWindow.prototype.loadURL;BrowserWindow.prototype.loadURL=function(url,...args){const parsed=new URL(url);if(parsed.origin==='http://127.0.0.1:4178'){const destination=new URL(${q(origin)});destination.search=parsed.search;url=destination.href;}return load.call(this,url,...args);};require(${q(path.join(root, 'electron/main.cjs'))});`);
  }
  await launch(profile, home, launcher, origin);
  const direct = await val(`[...document.querySelectorAll('.reference-new-chat,.sidebar-feature-link,.rail-settings-entry')].map(e=>e.textContent.trim())`);
  assert.deepEqual(direct, ['新聊天', '定时任务', '插件', '设置']);
  assert.equal(await val(`Boolean(document.querySelector('.activity-more,.chat-runs'))`), false);
  assert.equal(await val(`document.querySelectorAll('[aria-label="最近对话"] [data-chat-id]').length`), 17);
  record('侧栏直接入口、逐条状态和完整最近列表', { direct, recentCount: 17 });
  await page.command('Emulation.setDeviceMetricsOverride', {width:650,height:420,deviceScaleFactor:1.25,mobile:false});
  await page.command('Page.bringToFront');
  await page.command('Input.dispatchMouseEvent', {type:'mouseMoved', x:2, y:2});
  await key('P',80,10);
  await until(() => visible('.command-palette[open]'), 'Command palette');
  await until(() => val(`document.activeElement === document.querySelector('.command-search input')`), 'Keyboard command input focused');
  await key('ArrowUp',38);
  await until(async () => {
    const state = await val(`(() => {const list=document.querySelector('.command-list'),options=[...list.querySelectorAll('[role="option"]')],last=options.at(-1);return {active:document.querySelector('.command-search input').getAttribute('aria-activedescendant'),last:last.id,list:list.getBoundingClientRect().toJSON(),box:last.getBoundingClientRect().toJSON(),scroll:list.scrollTop};})()`);
    report.commandTraversal = state;
    return state.active===state.last && state.box.top>=state.list.top-1 && state.box.bottom<=state.list.bottom+1;
  }, 'Keyboard reaches last tool');
  await key('Escape',27);
  await page.command('Emulation.clearDeviceMetricsOverride');
  record('短窗口工具搜索的最后一项键盘可达',report.commandTraversal);
  const bubble = await val(`(() => {const shell=document.querySelector('[data-message-id="source-user"]'); const content=shell.querySelector('.user-message-content'); const outer=getComputedStyle(shell),inner=getComputedStyle(content); return {outer:outer.backgroundColor,inner:inner.backgroundColor,border:inner.borderTopWidth};})()`);
  assert.equal(bubble.outer, 'rgba(0, 0, 0, 0)', 'User message has one bubble surface');
  assert.notEqual(bubble.inner, 'rgba(0, 0, 0, 0)');
  assert.equal(bubble.border, '0px');
  record('用户消息使用单层气泡', bubble);
  await click('[data-message-id="source-answer"] .assistant-activity > summary');
  assert.equal(await visible('[data-message-id="source-answer"] .assistant-activity-body'),true);
  assert.match(await val(`document.querySelector('[data-message-id="source-answer"] code').textContent`),/const result = true/);
  await click('[data-message-id="source-answer"] [aria-label="代码自动换行"]');
  assert.equal(await val(`document.querySelector('[data-message-id="source-answer"] [aria-label="代码自动换行"]').getAttribute('aria-pressed')`),'true');
  await click('[data-message-id="source-user"] [aria-label="回复此消息"]');
  assert.equal(await visible('.composer-reply'),true);
  await click('.composer-reply [aria-label="取消回复"]');
  assert.equal(await visible('.composer-reply'),false);
  record('活动展开、代码换行和消息回复操作',{activity:true,code:true,reply:true});
  await click('.chat-summary-toggle');
  await until(() => visible('.chat-summary-panel'), 'Summary open');
  const dock = await val(`(() => {const a=document.querySelector('.assistant-view').getBoundingClientRect(),b=document.querySelector('.chat-summary-panel').getBoundingClientRect();return {chat:a.toJSON(),summary:b.toJSON(),position:getComputedStyle(document.querySelector('.chat-summary-panel')).position};})()`);
  assert.ok(dock.summary.x >= dock.chat.right - 1, 'Summary occupies its own column');
  await click(input);
  assert.equal(await visible('.chat-summary-panel'), true, 'Dock remains open while editing');
  await click('.chat-summary-panel li button');
  assert.equal(await visible('.chat-summary-panel'), true);
  await click('.chat-summary-close');
  record('摘要停靠、来源定位与输入互不遮挡', dock);
  await page.command('Emulation.setDeviceMetricsOverride', { width: 700, height: 720, deviceScaleFactor: 1, mobile: false });
  await click('.chat-summary-toggle');
  await until(() => val(`document.querySelector('.chat-summary-panel')?.contains(document.activeElement)`), 'Summary drawer focuses inside');
  await click('.chat-summary-panel .chat-summary-heading button');
  await until(() => val(`document.activeElement===document.querySelector('.chat-summary-toggle')`), 'Summary close restores toggle focus');
  await click('.chat-summary-toggle');
  await key('Tab', 9, 8);
  assert.equal(await val(`document.querySelector('.chat-summary-panel').contains(document.activeElement)`), true);
  await key('Escape', 27);
  await until(() => val(`!document.querySelector('.chat-summary-panel')&&document.activeElement===document.querySelector('.chat-summary-toggle')`), 'Summary Escape closes and restores focus');
  await click('.chat-summary-toggle');
  const backdrop = await val(`(() => {const r=document.querySelector('.chat-summary-backdrop').getBoundingClientRect();return {x:r.x+8,y:r.y+r.height/2};})()`);
  for (const type of ['mousePressed', 'mouseReleased']) await page.command('Input.dispatchMouseEvent', { type, ...backdrop, button: 'left', clickCount: 1 });
  await until(() => val(`!document.querySelector('.chat-summary-panel')&&document.activeElement===document.querySelector('.chat-summary-toggle')`), 'Summary backdrop restores focus');
  record('摘要抽屉关闭、键盘焦点限制及返回', { width: 700, escape: true, backdrop: true });
  await click('[aria-label="展开侧栏"]');
  await until(() => val(`document.querySelector('#workbench-sidebar').contains(document.activeElement)`), 'Compact navigation focuses inside');
  await key('Tab', 9, 8);
  assert.equal(await val(`document.querySelector('#workbench-sidebar').contains(document.activeElement)`), true);
  await key('Escape', 27);
  await until(() => val(`document.querySelector('.app-shell').classList.contains('rail-collapsed')&&document.activeElement?.getAttribute('aria-controls')==='workbench-sidebar'`), 'Compact navigation Escape restores focus');
  await click('[aria-label="展开侧栏"]');
  await click('.reference-new-chat');
  await until(() => val(`document.querySelector('.app-shell').classList.contains('rail-collapsed')&&document.activeElement===document.querySelector(${q(input)})`), 'Compact new chat closes navigation and focuses composer');
  await click('[aria-label="展开侧栏"]');
  await click('.compact-navigation-backdrop');
  await until(() => val(`document.querySelector('.app-shell').classList.contains('rail-collapsed')`), 'Compact navigation backdrop closes');
  await page.command('Emulation.clearDeviceMetricsOverride');
  record('窄窗口侧栏关闭、焦点与新聊天', { width: 700, escape: true, backdrop: true, newChat: true });
  await click('.reference-new-chat');
  assert.equal(await val(`Boolean(document.querySelector('.workspace-home-scenes'))`), false);
  const homeLayout = await val(`(() => {const c=document.querySelector('.composer-box').getBoundingClientRect(),t=document.querySelector('.topbar').getBoundingClientRect();return {composer:c.toJSON(),topbar:t.toJSON(),height:innerHeight};})()`);
  assert.ok(homeLayout.composer.bottom > homeLayout.height - 90, 'Empty chat composer stays at bottom');
  assert.equal(await val(`Boolean(document.querySelector('.composer-role-button,.composer-status-row .composer-project-scope'))`), false);
  record('空白首页、底部输入框和精简控件', homeLayout);
  await click('[aria-label="添加工具和上下文"]');
  assert.ok(await visible('.composer-popover'));
  await key('Escape', 27);
  await click('[aria-label="设置"]');
  const groups = await val(`[...document.querySelectorAll('.settings-category-group > p')].map(e=>e.textContent)`);
  assert.deepEqual(groups, ['应用', '数据与隐私', '集成', '编码', '关于']);
  assert.equal(await val(`document.querySelectorAll('.settings-category').length`), 22);
  await click('[data-settings-id="appearance"]');
  assert.equal(await val(`[...document.querySelectorAll('select option')].some(e=>e.textContent.includes('Scodex 默认')||e.textContent.includes('Scodex 标准'))`), false);
  await click('.settings-mode-choice[aria-label="深色"]');
  record('设置五组映射及旧主题入口移除', { groups, categories: 22 });
  await click('[aria-label="返回聊天"]');
  const darkHome = await until(() => val(`(() => {const mark=document.querySelector('.app-shell[data-theme="dark"] .workspace-home-mark'); if (!mark)return null; const style=getComputedStyle(mark);return {background:style.backgroundColor,border:style.borderTopWidth};})()`), 'Dark home mark');
  assert.deepEqual(darkHome, {background:'rgba(0, 0, 0, 0)',border:'0px'}, 'The home mark follows the current surface');
  record('深色首页图标融入当前画布', darkHome);
  await val('window.scodex.saveModelConnection(' + q({ name: '界面回环验收', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', model: 'reference-model', models: ['reference-model'], apiKey: 'fixture-only', toolProtocol: 'native', retryLimit: 0 }) + ')');
  await page.command('Page.reload');
  await until(() => visible(input), 'Reloaded composer');
  await click('.reference-new-chat');
  await send('提问验收，请先提问再继续');
  await until(() => visible('.composer-area .input-question'), 'Question above composer', 20000);
  assert.equal(await val(`document.querySelectorAll('.conversation-scroll .input-question').length`), 0);
  await click('.input-question input[type="radio"]');
  await click('.input-question fieldset:nth-of-type(2) input[type="radio"]');
  await click('[data-chat-id="reference-0"]');
  await click('.reference-project-chat[title*="提问验收"],.recent-item[title*="提问验收"]');
  assert.equal(await val(`document.querySelectorAll('.input-question input:checked').length`), 2, 'Question draft survives chat switch');
  await click('.input-question button[type="submit"]');
  await until(async () => (await val('document.body.innerText')).includes('回答已收到'), 'Question answered');
  assert.equal(await visible('.input-question'), false);
  record('真实提问、切换保留选择及提交后继续', { answer: report.requests.at(-1)?.toolResult });
  await questionReady('自由文本提问验收');
  await click('.input-question fieldset:first-of-type label:last-of-type input');
  await fill('.input-question textarea','无效\0文本');
  await click('.input-question fieldset:nth-of-type(2) input');
  await click('.input-question button[type="submit"]');
  await until(() => visible('.input-question [role="alert"]'),'Invalid answer rejected');
  assert.match(await val(`document.querySelector('.input-question [role="alert"]').textContent`),/文本无效/);
  assert.equal(await val(`document.querySelector('.input-question textarea').value`),'无效\0文本');
  const errorContrast = await val(`(() => {const s=getComputedStyle(document.querySelector('.input-question [role="alert"]'));const lum=color=>{const values=color.match(/[-\\d.]+/g).map(Number);const factor=color.startsWith('color(srgb ')?255:1;return values.slice(0,3).map(x=>{const c=x*factor/255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4;}).reduce((v,c,i)=>v+c*[.2126,.7152,.0722][i],0);};const a=lum(s.color),b=lum(s.backgroundColor);return {foreground:s.color,background:s.backgroundColor,ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};})()`);
  report.errorContrast = errorContrast;
  assert.ok(errorContrast.ratio >= 4.5, 'Question validation error remains readable');
  const freeText = '保留中文自由文本与换行\n再次提交';
  await fill('.input-question textarea',freeText);
  const requestsBeforeAnswer=report.requests.length;
  await val(`document.querySelector('.input-question button[type="submit"]').scrollIntoView({block:'nearest',behavior:'instant'});true`);
  const answerPoint=await until(() => val(`(() => {const e=document.querySelector('.input-question button[type="submit"]'),r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return e.contains(document.elementFromPoint(x,y))&&{x,y};})()`),'Retry submit pointer');
  await page.command('Input.dispatchMouseEvent',{type:'mouseMoved',...answerPoint});
  for(let repeat=0;repeat<2;repeat++) for(const type of ['mousePressed','mouseReleased']) await page.command('Input.dispatchMouseEvent',{type,...answerPoint,button:'left',clickCount:1});
  await until(() => val(`!document.querySelector('.input-question')&&!document.querySelector('[aria-label="停止生成"]')`),'Retry finished');
  assert.equal(report.requests.length-requestsBeforeAnswer,1,'Repeated submission has one continuation');
  assert.ok(report.requests.at(-1).toolResult.includes(freeText.replaceAll('\n','\\n'))||report.requests.at(-1).toolResult.includes(freeText));
  record('自由文本、失败保留输入、重试和重复提交保护',{requests:1,freeText:true,validation:'real IPC rejects NUL'});
  await questionReady('跳过提问验收');
  await click('.input-question button[type="button"]');
  await until(() => val(`!document.querySelector('.input-question')&&!document.querySelector('[aria-label="停止生成"]')`),'Skipped question continues');
  assert.deepEqual(JSON.parse(report.requests.at(-1).toolResult),{answers:{}});
  record('跳过提问后继续',{answer:report.requests.at(-1).toolResult});
  await questionReady('取消提问验收');
  await click('.input-question input');
  await click('[aria-label="停止生成"]');
  await until(() => val(`!document.querySelector('.input-question')&&!document.querySelector('[aria-label="停止生成"]')`),'Cancelled question removed');
  record('取消任务移除待答提问',{cancelled:true});
  await send('普通消息发送验收');
  await until(async () => (await val('document.body.innerText')).includes('桌面发送与回复验收通过'), 'Reply received');
  record('真实 Electron 输入、发送与回环响应', { requests: report.requests.length });
  const mainPage=page;
  const chatId=await val(`document.querySelector('.recent-list [data-chat-id][aria-current="true"]').dataset.chatId`);
  await until(() => val(`window.scodex.getAppState().then(s=>s.library.activeId===${q(chatId)}&&s.library.conversations.find(c=>c.id===${q(chatId)})?.messages.some(m=>m.content.includes('桌面发送与回复验收通过')))`),'Active chat persisted before opening child');
  report.childConversation = chatId;
  for(const variant of ['default','mini']) {
    page=mainPage;
    const child=await openChild(variant,chatId);
    page=child;
    await until(() => visible('[aria-label="独立窗口输入工作内容"]'),'Child composer');
    await fill('[aria-label="独立窗口输入工作内容"]',variant+' 独立窗口提问验收');
    await click('[aria-label="独立窗口发送消息"]');
    await until(() => visible('.detached-composer .input-question'),'Child question');
    await until(() => mainPage.evaluate('Boolean(document.querySelector(".composer-question-dock .input-question"))'),'Main question synchronized');
    await click('.input-question input');
    await click('.input-question fieldset:nth-of-type(2) input');
    await click('.input-question button[type="submit"]');
    await until(() => val(`!document.querySelector('.input-question')&&!document.querySelector('[aria-label="独立窗口停止生成"]')`),'Child answer completed');
    await until(() => mainPage.evaluate('!document.querySelector(".input-question")&&!document.querySelector("[aria-label=停止生成]")'),'Main answer synchronized');
    await fill('[aria-label="独立窗口输入工作内容"]',variant+' 独立窗口停止验收');
    await click('[aria-label="独立窗口发送消息"]');
    await until(() => visible('[aria-label="独立窗口停止生成"]'),'Child running');
    await click('[aria-label="独立窗口停止生成"]');
    await until(() => val(`!document.querySelector('[aria-label="独立窗口停止生成"]')`),'Child stopped');
    await until(() => mainPage.evaluate('!document.querySelector("[aria-label=停止生成]")'),'Main stopped');
    const childLayout=await val(`(() => {const b=document.querySelector('.detached-composer .send-button').getBoundingClientRect();return {width:innerWidth,height:innerHeight,scroll:document.documentElement.scrollWidth,button:b.toJSON()};})()`);
    assert.ok(childLayout.scroll<=childLayout.width+1&&childLayout.button.bottom<=childLayout.height,'Child composer fits');
    record('独立窗口 '+variant+' 提问、发送、停止与主窗口同步',childLayout);
  }
  page=mainPage;
  const layouts = report.layouts = [];
  for (const [width,height] of [[2560,1440],[1920,1080],[1366,768],[1280,720],[600,720],[360,720]]) {
    for (const scale of [1,1.25,1.5]) {
      await page.command('Emulation.setDeviceMetricsOverride', { width: Math.round(width/scale), height: Math.round(height/scale), deviceScaleFactor: scale, mobile: false });
      const layout = await val(`(() => {const e=document.querySelector('.send-button'),r=e.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return {width:innerWidth,height:innerHeight,scroll:document.documentElement.scrollWidth,send:r.toJSON(),hit:e.contains(hit),hitElement:hit?.outerHTML.slice(0,500),ancestors:[e,...Array.from((function*(n){while(n=n.parentElement)yield n;})(e))].map(n=>({tag:n.tagName,classes:n.className,rect:n.getBoundingClientRect().toJSON(),overflow:getComputedStyle(n).overflow,minHeight:getComputedStyle(n).minHeight,position:getComputedStyle(n).position}))};})()`);
      layouts.push({viewport:[width,height],scale,...layout});
      assert.ok(layout.scroll <= layout.width + 1, 'No horizontal overflow ' + q({width,scale}));
      assert.ok(layout.send.bottom <= layout.height && layout.send.x >= 0 && layout.hit, 'Send control reachable ' + q({width,scale}));
    }
  }
  await page.command('Emulation.clearDeviceMetricsOverride');
  record('六种视口和三种渲染缩放', layouts);
  const screenshot = await page.command('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(path.join(output, 'chat.png'), Buffer.from(screenshot.data,'base64'));
  report.status = 'passed';
}
run().catch(async error => {
  report.status = 'failed'; report.error = error.stack; process.exitCode = 1; console.error(error);
  if (page) {
    report.lastUi = await val(`({text:document.body.innerText.slice(-3000),html:document.querySelector('.input-question')?.outerHTML})`).catch(()=>null);
    const screenshot = await page.command('Page.captureScreenshot', { format: 'png' }).catch(()=>null);
    if (screenshot) await fs.writeFile(path.join(output, 'failure.png'), Buffer.from(screenshot.data,'base64'));
  }
}).finally(async () => {
  if (page && app?.exitCode === null) { await mainPage.evaluate('window.scodex.quitApp()').catch(()=>{}); await until(()=>app.exitCode!==null,'Clean app exit',25000).catch(e=>{report.exitError=e.message;}); }
  socket?.close();
  childSockets.forEach(current=>current.close());
  server?.closeAllConnections(); if(server) await new Promise(resolve=>server.close(resolve));
  await preview?.close();
  report.exitCode = app?.exitCode;
  report.fixture = fixture;
  // Keep this isolated fixture until the acceptance report is reviewed.
  await fs.mkdir(output,{recursive:true});
  await fs.writeFile(path.join(output,'report.json'),q(report),{flag:'wx'});
});
