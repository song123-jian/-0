// Packaged Electron, renderer, IPC, disk and history are real. Only model output is a loopback fixture.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const { crc32, deflateSync } = require('node:zlib');
const os = require('node:os');
const path = require('node:path');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');

const [exeArg, outputArg, version] = process.argv.slice(2);
if (!exeArg || !outputArg || !version) throw Error('Usage: node tests/delivery-ui.cjs EXE OUTPUT_DIR VERSION [--preview-only]');
const exe = path.resolve(exeArg), out = path.resolve(outputArg), q = JSON.stringify;
const composer = 'textarea[aria-label="输入工作内容"]', sendButton = '[aria-label="发送消息"]';
const picker = '.composer-execution-options > summary', detail = '.task-result-detail';
const primary = 'fixture-main', specialist = 'fixture-code', chatId = 'delivery-fixture';
const lead = '我会先写入指定文件，再读回核对正文。', marker = '真实文件核对通过。';
const files = { old: '上一轮说明.md', main: '本轮交付.md', stop: '续接核对.md' };
const headings = ['方案交付', '实施总结', '程序验收', '未完成', '验证结果', '实施下一步计划'];
const prompts = { old: '请创建并回读项目文件 上一轮说明.md。',
  main: '请修改项目文件并保存为 本轮交付.md，写完后回读。',
  stop: '请修改项目文件并保存为 续接核对.md，写入后逐项验证。',
  fail: '请修改项目文件 fail-fixture.md 并回读。',
  plain: '简单回答 2 加 2 等于几？', image: '请描述这张图片的主色。' };
const report = { exe, version, environment: { platform: os.platform(), windows: os.release(), node: process.version },
  model: 'controlled loopback', copy: 'actual copy button payload observed with an in-renderer clipboard sink', checks: [], exits: [] };
let fixture, home, profile, work, app, control, ws, port, server, modelError, stderr = '', resumed = false;
const requests = [];

function finalText(key) {
  const file = files[key];
  const long = '以实际文件和验收证据核对交付范围。缺少证据时说明尚未覆盖的条件。'.repeat(5);
  const bodies = ['已保存成品。\n\n- [' + file.replace('.md', '') + '](' + file + ')',
    '已按要求写入并回读。' + (key === 'main' ? long : ''), '不适用，本轮修改限于 Markdown 文件。', '无。', marker, '暂无。'];
  return headings.map((name, i) => '## ' + (i + 1) + '. ' + name + '\n\n' + bodies[i]).join('\n\n')
    + '\n\n**交付使用。**\n\n使用 Skill：无';
}
const plain = content => typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter(part => part.type === 'text').map(part => part.text).join('\n') : '';
function stream(res, content, tool) {
  const delta = { ...(content && { content }), ...(tool && { tool_calls: [{ index: 0, id: 'fixture_' + randomUUID().replaceAll('-', ''),
    type: 'function', function: { name: tool[0], arguments: q(tool[1]) } }] }) };
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
  res.end('data: ' + q({ choices: [{ delta }] }) + '\n\n' + 'data: '
    + q({ choices: [{ delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
}
async function model(req, res) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  assert.equal(req.url, '/v1/chat/completions');
  assert.equal(req.headers.authorization, 'Bearer delivery-fixture');
  const { model, messages, tools } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (messages.some(m => plain(m.content) === '只回复图片的主色，红、绿或蓝。')) {
    requests.push({ task: 'probe', model });
    return stream(res, '红色');
  }
  const taskOf = m => m?.role === 'user' && Object.keys(prompts).find(k => plain(m.content).includes(prompts[k]));
  const index = messages.findLastIndex(taskOf);
  assert.ok(index >= 0, 'Unexpected fixture prompt');
  const task = taskOf(messages[index]);
  const returns = messages.slice(index + 1).filter(m => m.role === 'tool').map(m => JSON.parse(m.content));
  const entry = { task, model, returned: returns.length, ...(task === 'stop' && resumed && { resumed }),
    images: Array.isArray(messages[index].content) ? messages[index].content.filter(p => p.type === 'image_url').length : 0 };
  requests.push(entry);
  if (task === 'plain') return stream(res, '4。');
  if (task === 'image') return stream(res, '红色。');
  if (task === 'fail') {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    return res.end(q({ error: { message: 'fixture-auth-failure' } }));
  }
  const write = ['write_file', { path: files[task], expected_hash: 'new', content: '# ' + files[task] + '\n\n' + marker + '\n' }];
  const read = ['read_file', { path: files[task] }];
  assert.ok(returns.every(result => result.ok !== false && !result.error), q(returns.filter(result => result.ok === false || result.error)));
  if (task === 'stop' && returns.length && !resumed) return;
  const turnTools = task === 'stop' && resumed ? (requests.filter(r => r.resumed).length === 1 ? read : null) : [write, read][returns.length];
  if (turnTools) {
    assert.ok(tools?.some(tool => tool.function.name === turnTools[0]), 'Missing ' + turnTools[0]);
    return stream(res, turnTools[0] === 'write_file' ? lead + '\n\n' : '', turnTools);
  }
  assert.ok(messages.some(m => m.role === 'system' && /1\. 方案交付|以下六个 Markdown/u.test(plain(m.content))));
  return stream(res, finalText(task));
}

const val = (code, cdp = control) => cdp.evaluate(code);
const visible = (s, cdp = control) => val('Boolean(document.querySelector(' + q(s) + ')?.checkVisibility())', cdp);
const text = (s, cdp = control) => val('document.querySelector(' + q(s) + ')?.innerText || ""', cdp);
const state = () => val('window.scodex.getAppState()');
const last = async () => (await state()).library.conversations.find(c => c.id === chatId)?.messages.at(-1);
const scope = message => '[data-message-id=' + q(message.id) + ']';
const statusText = message => text(scope(message) + ' .delivery-status');

async function click(s, label = '', cdp = control) {
  const pos = await wait(() => val('(() => { const label = ' + q(label) + '; const el = [...document.querySelectorAll(' + q(s)
    + ')].find(e => e.checkVisibility() && !e.disabled && (!label || e.textContent.trim() === label)); if (!el) return null; '
    + 'el.scrollIntoView({block:"nearest",inline:"nearest"}); const r=el.getBoundingClientRect(); const x=r.left+r.width/2,y=r.top+r.height/2; '
    + 'return el.contains(document.elementFromPoint(x,y)) ? {x,y} : null; })()', cdp), 'Clickable ' + (label || s), 10_000);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.command('Input.dispatchMouseEvent', { type, ...pos, button: 'left', clickCount: 1 });
}
async function key(key, code, cdp = control) {
  const params = { key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, ...(key === 'Enter' && { text: '\r' }) };
  for (const type of ['keyDown', 'keyUp']) await cdp.command('Input.dispatchKeyEvent', { type, ...params });
}
const focus = (selector, cdp = control) => val('document.querySelector(' + q(selector) + ').focus()', cdp);
async function fill(value) {
  await focus(composer);
  await control.command('Input.insertText', { text: value });
  await wait(() => val('document.querySelector(' + q(composer) + ').value === ' + q(value)), 'Composer text entered');
}
async function begin(value) { await fill(value); await click(sendButton); }
async function settled(expect, after = '') {
  return wait(async () => {
    if (modelError) throw modelError;
    const m = await last();
    return m?.role === 'assistant' && !m.pending && m.id !== after &&
      (expect === 'failed' ? m.error : expect === 'stopped' ? m.cancelled : m.content?.includes(expect))
      && (!['failed', 'stopped', '1. 方案交付'].includes(expect) || m.delivery) ? m : null;
  }, 'Persisted ' + expect, 22_000);
}
async function check(label, fn) {
  report.current = label;
  report.checks.push({ label, status: 'passed', evidence: await fn() });
  console.log('PASS ' + label);
}

async function viewport(width, height, deviceScaleFactor = 1) {
  await control.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false });
  await wait(() => val('innerWidth === ' + width), 'Viewport ' + width);
}
function pages() { return fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(1500) }).then(r => r.json()); }
async function bind(page) {
  const connection = new WebSocket(page.webSocketDebuggerUrl);
  await once(connection, 'open');
  const cdp = connect(connection);
  connection.addEventListener('message', ({ data }) => {
    const e = JSON.parse(data);
    if (e.method === 'Page.javascriptDialogOpening') cdp.command('Page.handleJavaScriptDialog', {
      accept: e.params.message.startsWith('撤销本次任务的文件修改？')
    }).catch(() => {});
    if (e.method === 'Runtime.exceptionThrown') {
      (report.rendererErrors ||= []).push(e.params.exceptionDetails.exception?.description?.slice(0, 800) || e.params.exceptionDetails.text);
    }
  });
  await cdp.command('Page.enable');
  await cdp.command('Runtime.enable');
  return { cdp, connection };
}
async function launch(isolated) {
  port = await freePort();
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    !/(?:^CODEX_|^SCODEX_|^OPENAI_|^ANTHROPIC_|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|ACCESS_KEY|PRIVATE_KEY)/i.test(k)));
  if (isolated) Object.assign(env, { SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'),
    SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'rules') });
  const args = ['--remote-debugging-port=' + port, '--disable-gpu', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'];
  if (isolated) args.push('--user-data-dir=' + profile, '--scodex-home=' + home);
  stderr = '';
  app = spawn(exe, args, { cwd: path.dirname(exe), env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  app.stderr.on('data', data => { stderr = (stderr + data).slice(-2600); });
  const page = await wait(async () => {
    if (app.exitCode !== null) throw Error(stderr);
    return (await pages()).find(p => p.type === 'page' && p.url.startsWith('file:') && !p.url.includes('?'));
  }, 'Packaged Electron page', 26_000);
  const bound = await bind(page);
  control = bound.cdp; ws = bound.connection;
  await wait(() => visible(composer), 'Main composer');
  await viewport(1420, 960);
}
async function quit() {
  if (!app) return;
  if (app.exitCode === null && app.signalCode === null) {
    if (control) await val('window.scodex.quitApp()').catch(() => {});
    else app.kill();
    await wait(() => app.exitCode !== null || app.signalCode !== null, 'Exit acceptance instance', 12_000);
  }
  report.exits.push({ code: app.exitCode, signal: app.signalCode });
  ws?.close(); app = control = ws = null;
}
async function reload() {
  const before = await val('performance.timeOrigin');
  await control.command('Page.reload');
  await wait(async () => await val('performance.timeOrigin') !== before && await visible(composer), 'Reloaded app');
}
async function setup() {
  fixture = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'scodex-delivery-ui-'));
  home = path.join(fixture, 'home'); profile = path.join(fixture, 'profile'); work = path.join(fixture, 'project');
  for (const dir of [home, profile, work, path.join(fixture, 'reference'), path.join(fixture, 'rules')]) await fs.mkdir(dir);
  const project = { id: 'delivery-project', name: '交付验收项目', path: work };
  await fs.writeFile(path.join(home, 'codex-settings.json'), q({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', allowLocalBinding: true, workspaceDependencies: false }));
  await fs.writeFile(path.join(profile, 'settings.json'), q({ workspaceRoot: work, activeProjectId: project.id, projects: [project],
    preferences: { contextAccess: 'full', browserPanelOpen: false, closeConfirmation: 'never', trayEnabled: false, plainTextEditor: true,
      appearancePreset: 'chatgpt', themeMode: 'light', reduceMotion: 'reduce', notifyOnComplete: false, notifyOnIssues: false, notifyOnQuestions: false }
  }));
  const now = new Date().toISOString();
  await fs.writeFile(path.join(profile, 'conversations.json'), q({ version: 2, activeId: chatId, conversations: [
    { id: chatId, title: '自动选路交付验收', projectId: project.id, mode: 'answer', createdAt: now, updatedAt: now, messages: [] }
  ] }));
  server = http.createServer((req, res) => model(req, res).catch(error => { modelError ||= error; if (!res.headersSent) res.writeHead(500); res.end(); }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
}

async function previewOnly() {
  await launch(false);
  await check('独立入口使用旁侧资料并隔离凭据', async () => {
    const app = await state();
    assert.equal(app.version, version);
    assert.equal(app.userDataPath, path.join(path.dirname(path.dirname(exe)), 'preview-data'));
    assert.equal(app.hasCredential, false);
    assert.equal(app.preferences.appearancePreset, 'chatgpt');
    assert.equal(app.preferences.themeMode, 'system');
    await click('[aria-label="新聊天"]');
    await wait(() => val('document.activeElement === document.querySelector(' + q(composer) + ')'), 'New chat focus');
    return { userDataPath: app.userDataPath, clean: true };
  });
}

async function full() {
  await setup();
  await launch(true);
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
  await check('隔离资料、候选版本和实际连接载入', async () => {
    const app = await state();
    assert.equal(app.version, version);
    assert.equal(app.userDataPath, profile);
    assert.equal(app.workspaceRoot, work);
    const saved = await val('window.scodex.saveModelConnection(' + q({
      name: '交付回环验收', baseUrl, model: primary, models: [primary, specialist], toolProtocol: 'native', retryLimit: 0,
      architectureRoutingEnabled: true, mode4Model: specialist, mode4Models: [specialist], mode4BaseUrl: baseUrl,
      mode4CredentialMode: 'main', mode4RouteEnabled: true, mode4ToolProtocol: 'native', subagentRouteEnabled: false,
      apiKey: 'delivery-fixture', modelArchitectures: { mode4: { type: 'decoder-only', model: specialist, baseUrl } }
    }) + ')');
    assert.equal(saved.hasMode4Credential, true);
    await reload();
    await wait(() => text('.composer-model-preview').then(value => value === '自动'), 'Automatic model preview loaded');
    assert.equal(await text('.composer-model-preview'), '自动');
    return { dataIsolation: true, version };
  });

  await check('手动固定模型，普通回答保留原样', async () => {
    await focus(picker);
    await key('Enter', 13);
    await wait(() => val('document.querySelector(".composer-execution-options")?.open'), 'Picker opened by keyboard');
    await click('.mc-quick-list button[data-mode="main"][data-id="' + primary + '"]');
    assert.equal(await text('.composer-model-preview'), primary);
    await begin(prompts.plain);
    const answer = await settled('4。');
    assert.equal(answer.delivery, undefined);
    assert.equal(requests.at(-1).model, primary);
    assert.equal(await visible(scope(answer) + ' .delivery-report'), false);
    return { model: requests.at(-1).model, answer: answer.content };
  });

  let earlier, delivery;
  await check('自动入口、路线预览与真实写入回读', async () => {
    await click(picker);
    await click('.mc-execution-more > summary');
    await wait(() => visible('.composer-architecture'), 'Advanced route');
    await focus('[aria-label="自动选路"]');
    await wait(() => val('document.activeElement?.matches(".mc-auto-choice")'), 'Automatic choice focused');
    await key('Enter', 13);
    await wait(async () => (await text('.composer-model-preview')) === '自动', 'Automatic choice');
    await begin(prompts.old);
    earlier = await settled('1. 方案交付');
    assert.equal(earlier.delivery?.status, 'ready', q(earlier.delivery));
    assert.equal(earlier.delivery.artifacts[0].path, files.old);
    await fill(prompts.main);
    await click(picker);
    await wait(async () => (await text('.mc-turn-preview')).includes(specialist), 'Code route forecast');
    await key('Escape', 27);
    await click(sendButton);
    delivery = await settled('1. 方案交付', earlier.id);
    assert.deepEqual(requests.filter(r => r.task === 'main').map(r => r.model), [specialist, specialist, specialist]);
    assert.equal(delivery.turnExecution.route.automatic, true);
    assert.equal(delivery.delivery?.status, 'ready', q(delivery.delivery));
    assert.deepEqual(delivery.delivery.artifacts.map(f => f.path), [files.main]);
    assert.ok(delivery.finalContentOffset > 0);
    assert.ok((await fs.readFile(path.join(work, files.main), 'utf8')).includes(marker));
    return { earlier: files.old, current: files.main, route: delivery.turnExecution.route.model, evidence: delivery.delivery.checks };
  });
  const own = scope(delivery), process = own + ' .assistant-activity', copy = own + ' [aria-label="复制回答"]';
  const clipboardSink = 'Object.defineProperty(navigator.clipboard,"writeText",{configurable:true,value:async value=>{window.__copyPayload=value}})';
  await check('用时默认折叠，六段正文和复制按最终边界', async () => {
    assert.equal(await val('document.querySelector(' + q(process) + ').open'), false);
    assert.match(await text(process + ' > summary'), /^用时 (?:\d+h )?(?:\d+m )?\d+s$/u);
    assert.equal((await text(own)).includes(lead), false);
    assert.deepEqual(await val('[...document.querySelectorAll(' + q(own + ' .delivery-report-section h3') + ')].map(e=>e.textContent)'),
      headings.map((name, i) => (i + 1) + '. ' + name));
    assert.equal(await val('document.querySelectorAll(' + q(own + ' .delivery-artifact-link') + ').length'), 1);
    await focus(process + ' > summary');
    await key('Enter', 13);
    await wait(async () => (await text(process)).includes(lead), 'Keyboard disclosure');
    await click(process + ' .turn-execution > summary');
    assert.match(await text(process + ' .turn-execution dl'), /fixture-code.*Chat Completions/su);
    await click(process + ' > summary');
    assert.equal((await text(own)).includes(lead), false);
    await val(clipboardSink);
    await focus(copy);
    await key('Enter', 13);
    assert.equal(await wait(() => val('window.__copyPayload'), 'Final copy payload'), finalText('main'));
    return { headings: 6, actualElapsedMs: delivery.elapsedMs, finalCopy: true };
  });

  await check('真实产物预览及本轮和全部范围切换', async () => {
    await click(own + ' .delivery-artifact-link');
    await wait(async () => (await text(detail)).includes(marker), 'Actual file preview');
    await click(detail + ' .task-result-back');
    const list = '.task-results [aria-label="任务产物"]';
    assert.ok((await text(list)).includes(files.main));
    assert.ok(!(await text(list)).includes(files.old));
    await click('.task-results-scope button', '全部结果');
    await wait(async () => (await text(list)).includes(files.old), 'Whole conversation results');
    await click('.task-results-scope button', '本轮交付');
    assert.ok(!(await text(list)).includes(files.old));
    return { file: files.main, earlierExcluded: true };
  });

  await check('重启保持历史，独立窗口可复制及打开本轮产物', async () => {
    await quit();
    assert.equal(report.exits.at(-1).code, 0);
    await launch(true);
    const message = await wait(async () => { const m = await last(); return m?.id === delivery.id && m.delivery && m; }, 'Reloaded saved delivery');
    assert.equal(message.id, delivery.id);
    assert.equal(message.delivery.status, 'ready');
    assert.equal(message.finalContentOffset, delivery.finalContentOffset);
    assert.equal(await val('document.querySelector(' + q(process) + ').open'), false);
    await val('window.scodex.openWorkspaceWindow("chat",' + q(chatId) + ',"mini")');
    const page = await wait(async () => (await pages()).find(p => p.url.includes('workspaceWindow=chat')), 'Separate chat window');
    const child = await bind(page);
    try {
      await wait(() => visible(own + ' .delivery-report-section h3', child.cdp), 'Separate report');
      await val(clipboardSink, child.cdp);
      await focus(copy, child.cdp);
      await key('Enter', 13, child.cdp);
      assert.equal(await wait(() => val('window.__copyPayload', child.cdp), 'Separate copy'), finalText('main'));
      await click(own + ' .delivery-artifact-link', '', child.cdp);
      await wait(async () => (await text(detail)).includes(marker), 'Separate window preview');
      await child.cdp.command('Page.close').catch(() => {});
      if ((await pages()).some(target => target.id === page.id)) {
        await control.command('Target.closeTarget', { targetId: page.id });
        await wait(async () => !(await pages()).some(target => target.id === page.id), 'Separate chat window closed');
      }
    } finally { child.connection.close(); }
    return { reopen: true, detachedCopy: true, detachedPreview: true };
  });

  await check('侧栏折叠与展开时长中文和发送控件均可用', async () => {
    await val('window.scodex.savePreferences({themeMode:"dark",browserPanelOpen:false})');
    await reload();
    await wait(() => val('document.querySelector(".app-shell").dataset.theme === "dark"'), 'Dark palette');
    assert.equal((await state()).preferences.railCollapsed, false);
    await click('.app-menu-navigation button[aria-label="收起侧栏"]');
    await wait(() => val('document.querySelector(".app-shell").classList.contains("rail-collapsed")'), 'Sidebar collapsed for narrow layout');
    const matrix = [[360,640,1],[390,720,1.25],[430,720,1],[431,720,1.25],[432,608,1.25],
      [600,800,1.5],[680,800,2],[681,800,1.25],[700,800,1],[701,800,1.5],[850,800,1],[851,800,1.25],
      [1000,800,1.5],[1001,800,1],[1100,800,1.25],[1101,800,1],[1250,800,1],[1251,800,1.25],[1320,800,1],[1420,960,1]];
    const readLayout = async (width, height, density) => {
      await viewport(width, height, density);
      return await val('(() => { const report=document.querySelector(' + q(own + ' .delivery-report') + ');'
        + 'const page=document.documentElement, shell=document.querySelector(".app-shell"), main=document.querySelector(".main-panel");'
        + 'const composer=document.querySelector(".composer-area"),send=document.querySelector("[aria-label=\\"发送消息\\"]");'
        + 'const cr=composer.getBoundingClientRect(),sr=send.getBoundingClientRect();const ancestors=[];for(let e=report;e&&ancestors.length<9;e=e.parentElement){'
        + 'const r=e.getBoundingClientRect(),s=getComputedStyle(e);ancestors.push({tag:e.tagName,className:typeof e.className==="string"?e.className:"",x:r.x,right:r.right,width:r.width,client:e.clientWidth,scroll:e.scrollWidth,'
        + 'display:s.display,minWidth:s.minWidth,widthStyle:s.width,flex:s.flex,grid:s.gridTemplateColumns,position:s.position});}'
        + 'const leaks=[...document.querySelectorAll("body *")].map(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return {tag:e.tagName,className:typeof e.className==="string"?e.className:"",x:r.x,right:r.right,width:r.width,client:e.clientWidth,scroll:e.scrollWidth,minWidth:s.minWidth,widthStyle:s.width,position:s.position}})'
        + '.filter(e=>e.right>innerWidth+1||e.x< -1||e.scroll>e.client+2).sort((a,b)=>b.right-a.right).slice(0,18);return {width:innerWidth,height:innerHeight,density:devicePixelRatio,ancestors,leaks,'
        + 'pageScroll:page.scrollWidth,pageClient:page.clientWidth,shellScroll:shell.scrollWidth,shellClient:shell.clientWidth,'
        + 'mainRight:main.getBoundingClientRect().right,reportScroll:report.scrollWidth,reportClient:report.clientWidth,'
        + 'composerTop:cr.top,composerBottom:cr.bottom,sendVisible:send.checkVisibility(),sendLeft:sr.left,sendRight:sr.right,'
        + 'link:getComputedStyle(report).getPropertyValue("--delivery-link").trim(),headings:report.querySelectorAll("h3").length}; })()');
    };
    const verifyLayout = (layout, width, height, linkColor = '#83bdff') => {
      assert.equal(layout.headings, 6, q(layout));
      assert.ok(layout.pageScroll <= layout.pageClient + 1, q(layout));
      assert.ok(layout.shellScroll <= layout.shellClient + 1, q(layout));
      assert.ok(layout.reportScroll <= layout.reportClient + 1, q(layout));
      assert.ok(layout.mainRight <= width + 1, q(layout));
      assert.ok(layout.composerTop >= 0 && layout.composerBottom <= height + 1, q(layout));
      assert.ok(layout.sendVisible && layout.sendLeft >= 0 && layout.sendRight <= width + 1, q(layout));
      assert.equal(layout.link, linkColor);
    };
    const samples = [];
    for (const [width, height, density] of matrix) {
      const layout = await readLayout(width,height,density);
      verifyLayout(layout,width,height);
      samples.push({width,height,density,sidebarCollapsed:true,overflow:false,sendVisible:layout.sendVisible});
    }
    await viewport(390,720,1.25);
    await control.command('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    const touch = await val('(()=>{const e=document.querySelector(' + q(picker) + ');const r=e.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2}})()');
    await control.command('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{...touch,id:1,radiusX:1,radiusY:1,force:1}] });
    await control.command('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await wait(() => val('document.querySelector(".composer-execution-options")?.open === true'), 'Touch opens model controls');
    await key('Escape',27);
    await wait(() => val('document.querySelector(".composer-execution-options")?.open === false'), 'Keyboard closes model controls');
    await control.command('Emulation.setTouchEmulationEnabled', { enabled: false });
    const expanded = [];
    await click('.app-menu-navigation button[aria-label="展开侧栏"]');
    await wait(() => val('!document.querySelector(".app-shell").classList.contains("rail-collapsed")'), 'Sidebar restored');
    const narrowExpanded = [[360,640,1],[390,720,1.25],[430,720,1],[431,720,1.25],[432,720,1]];
    for (const [width,height,density] of [...narrowExpanded,[681,800,1.25],[850,800,1],[851,800,1.25],[1000,800,1.5],[1100,800,1],[1250,800,1.25],[1420,960,1]]) {
      const layout=await readLayout(width,height,density);
      verifyLayout(layout,width,height);
      expanded.push({width,height,density,theme:'dark',sidebarCollapsed:false,overflow:false,sendVisible:layout.sendVisible});
    }
    await viewport(360,640);
    const contextToggle = '.composer-status-row .conversation-context > summary';
    await focus(contextToggle);
    await key('Enter', 13);
    const contextLayout = await wait(() => val(`(() => {
      const panel = document.querySelector('.conversation-context[open] .context-summary');
      if (!panel?.checkVisibility()) return null;
      const { left, right, top, bottom } = panel.getBoundingClientRect();
      return { left, right, top, bottom, hasUsage: Boolean(panel.querySelector('.context-estimate')) };
    })()`), 'Context details opened by keyboard');
    assert.ok(contextLayout.left >= 0 && contextLayout.right <= 360
      && contextLayout.top >= 0 && contextLayout.bottom <= 640 && contextLayout.hasUsage, q(contextLayout));
    await key('Enter', 13);
    await wait(() => val('!document.querySelector(".conversation-context[open]")'), 'Context details closed by keyboard');
    await val('window.scodex.savePreferences({themeMode:"light"})');
    await reload();
    await wait(() => val('document.querySelector(".app-shell").dataset.theme === "light"'), 'Light palette');
    for (const [width,height,density] of narrowExpanded) {
      const layout = await readLayout(width,height,density);
      verifyLayout(layout,width,height,'#15568f');
      expanded.push({width,height,density,theme:'light',sidebarCollapsed:false,overflow:false,sendVisible:layout.sendVisible});
    }
    await viewport(1420,960);
    await val('document.querySelector(' + q(own) + ').scrollIntoView({block:"start"})');
    const frame = await control.command('Page.captureScreenshot', { format: 'png', fromSurface: true });
    await fs.writeFile(path.join(out, 'delivery.png'), Buffer.from(frame.data, 'base64'), { flag: 'wx' });
    return { viewports: samples, expandedSidebarViewports: expanded, themes: ['dark','light'], sidebarCollapsedForNarrow: true,
      sidebarRestored: true, touchModelControls: true, keyboardEscape: true, contextPopover: contextLayout };
  });

  await check('文件变化拒绝旧预览，撤销同步更新报告', async () => {
    const filename = path.join(work, files.main);
    await fs.appendFile(filename, '后续修改');
    await click(own + ' .delivery-artifact-link');
    await wait(async () => (await text(detail)).includes('交付文件已变化'), 'Changed file');
    await wait(async () => (await statusText(delivery)).includes('待验收'), 'Changed file status');
    await click(scope(earlier) + ' .assistant-activity > summary');
    await click(scope(earlier) + ' .task-changes-actions .text-tool', '撤销');
    await wait(async () => (await statusText(earlier)).includes('尚未完成交付'), 'Undone status');
    await assert.rejects(fs.access(path.join(work, files.old)), { code: 'ENOENT' });
    assert.equal(await visible(scope(earlier) + ' .delivery-artifact-link'), false);
    return { outdatedPreviewBlocked: true, removed: files.old };
  });

  await check('经诊断的图片模型按预览实际收到图片', async () => {
    const config = (await state()).connection;
    await val('window.scodex.testModelConnection(' + q({ ...config, modelChannel: 'mode4', checkVision: true }) + ')');
    assert.equal((await state()).connection.visionModels.mode4, specialist);
    await reload();
    const file = path.join(fixture, 'sample.png');
    function chunk(tag, data) {
      const payload = Buffer.concat([Buffer.from(tag), data]);
      const length = Buffer.alloc(4), sum = Buffer.alloc(4);
      length.writeUInt32BE(data.length); sum.writeUInt32BE(crc32(payload));
      return Buffer.concat([length, payload, sum]);
    }
    const header = Buffer.alloc(13); header.writeUInt32BE(24); header.writeUInt32BE(24, 4); header[8] = 8; header[9] = 2;
    const pixels = Buffer.alloc(24 * 73);
    for (let row = 0; row < 24; row++) for (let col = 0; col < 24; col++) pixels[1 + row * 73 + col * 3] = 255;
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
    await fs.writeFile(file, png);
    assert.deepEqual(await val('createImageBitmap(new Blob([Uint8Array.from(atob(' + q(png.toString('base64')) + '),c=>c.charCodeAt(0))],{type:"image/png"})).then(m=>[m.width,m.height])'), [24, 24]);
    const dom = await control.command('DOM.getDocument');
    const input = await control.command('DOM.querySelector', { nodeId: dom.root.nodeId, selector: '[aria-label="选择聊天图片"]' });
    assert.ok(input.nodeId);
    await control.command('DOM.setFileInputFiles', { nodeId: input.nodeId, files: [file] });
    await wait(() => visible('[aria-label="待发送图片"]'), 'Image prepared by the composer');
    await fill(prompts.image);
    await click(picker);
    await wait(async () => (await text('.mc-turn-preview')).includes('已验证图片识别'), 'Vision forecast');
    await key('Escape', 27);
    await click(sendButton);
    const answer = await settled('红色。', delivery.id);
    assert.equal(answer.turnExecution.route.reason, 'vision-verified');
    assert.equal(answer.delivery, undefined);
    assert.equal(requests.at(-1).model, specialist);
    assert.equal(requests.at(-1).images, 1);
    return { route: answer.turnExecution.route.reason, outboundImages: 1 };
  });

  await check('停止保留已写文件，续接使用原路线及证据', async () => {
    await begin(prompts.stop);
    await wait(() => requests.filter(r => r.task === 'stop').length >= 2, 'Second model call after writing');
    const filename = path.join(work, files.stop);
    const before = await fs.stat(filename);
    await click('[aria-label="停止生成"]');
    const halted = await settled('stopped');
    assert.equal(halted.delivery.status, 'incomplete');
    assert.ok(await visible('[aria-label="接续已停止的任务"]'));
    await click(picker);
    await click('.mc-quick-list button[data-mode="main"][data-id="' + primary + '"]');
    resumed = true;
    await click('[aria-label="接续已停止的任务"]');
    const m = await settled('1. 方案交付');
    assert.equal(m.id, halted.id);
    assert.equal(m.model, specialist);
    assert.equal(m.delivery.status, 'ready', q(m.delivery));
    assert.equal(m.operations.filter(e => e.name === 'write_file' && e.status === 'succeeded').length, 1);
    assert.equal((await fs.stat(filename)).mtimeMs, before.mtimeMs);
    return { stopped: halted.delivery.status, resumed: m.delivery.status, route: m.model, writtenOnce: true };
  });

  await check('连接失败仍可重试且无虚假交付', async () => {
    const before = await last();
    await begin(prompts.fail);
    const m = await settled('failed', before.id);
    assert.ok(await visible(scope(m) + ' .message-error'));
    assert.ok(await visible(scope(m) + ' [aria-label="重试"]'));
    assert.equal(m.delivery.status, 'incomplete');
    assert.equal(m.delivery.artifacts.length, 0);
    return { state: m.delivery.status, artifacts: 0 };
  });
}

async function main() {
  await fs.mkdir(out);
  const hash = async f => createHash('sha256').update(await fs.readFile(f)).digest('hex');
  report.hashes = { exe: await hash(exe), asar: await hash(path.join(path.dirname(exe), 'resources/app.asar')) };
  try {
    if (process.argv.includes('--preview-only')) await previewOnly(); else await full();
    await quit();
    assert.equal(report.exits.at(-1).code, 0);
    assert.equal(report.rendererErrors?.length || 0, 0, q(report.rendererErrors));
    report.status = 'passed';
    delete report.current;
  } catch (e) {
    report.status = 'failed';
    report.error = String(modelError?.stack || e.stack || e);
    report.stderr = stderr;
    if (control) {
      report.lastView = await val('document.querySelector(".main-panel")?.innerText.slice(-4000)').catch(() => '');
      report.ui = await val('(() => {const picker=document.querySelector(".composer-execution-options"); return {active:document.activeElement?.outerHTML?.slice(0,180), picker:picker?.open, outer:picker?.outerHTML?.slice(0,450), stack:document.querySelector(".message-list")?.innerText.slice(-900)};})()').catch(() => null);
    }
    throw modelError || e;
  } finally {
    report.requests = requests;
    await quit().catch(e => { report.quitError = e.message; app?.kill(); });
    if (server) { server.close(); server.closeAllConnections(); }
    if (fixture) {
      const resolved = await fs.realpath(fixture);
      assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
      assert.match(path.basename(resolved), /^scodex-delivery-ui-[a-z0-9]+$/iu);
      try { await fs.rm(resolved, { recursive: true, force: true }); report.fixtureRemoved = true; }
      catch (e) { report.fixtureRemoved = false; report.fixturePath = resolved; report.cleanupError = e.message; }
    }
    await fs.writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  }
}
main().catch(e => { console.error(e.stack || e); process.exitCode = 1; });
