const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { once } = require('node:events');
const { createHash, randomUUID } = require('node:crypto');
const { createReadStream, existsSync } = require('node:fs');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');
const { hasAppServer } = require('./app-server-ui-process.cjs');
const liveControlsScope = process.env.SCODEX_INTERACTION_SCOPE === 'app-server-controls';

const [executable, reportPath] = process.argv.slice(2).map(item => path.resolve(item));
const standaloneDistribution = existsSync(path.join(path.dirname(executable), 'scodex-offline-files.json'));
const version = require('../package.json').version;
const report = { executable, version, status: '未测试', checks: [], requests: [] };
const json = JSON.stringify;
const key = randomUUID();
const rotation = new Map([['chat-interaction-fixture', key], ...['running', 'paused', 'stopped'].map(state => [`switch-${state}`, randomUUID()])]);
const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const runPowerShell = command => promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, timeout: 5000 });
const calculators = async () => JSON.parse((await runPowerShell('ConvertTo-Json -InputObject @(Get-Process -Name CalculatorApp,Calculator -ErrorAction SilentlyContinue | Select-Object Id,ProcessName) -Compress')).stdout);
const heldSwitch = new Map();
const switchFile = 'switch-proof.cjs';
const switchBody = 'module.exports = value => value + 1;\n';
const note = 'changed requirement verified\n';
const obsolete = '过期草稿，不应保留';
const planStep = '运行本机命令记录一次副作用';
const opening = '收到第一条补充。先记录运行步骤，再执行可验证的本机操作。';
const verifyCommand = process.platform === 'win32' ? './verify.ps1' : 'node verify.cjs';
const closeout = '**已完成**\n- 按补充要求写入 result.txt，未写入越界文件。\n\n**验证结果**\n- 已回读 result.txt；本机命令退出码 0，仅执行一次。\n\n**未完成或未测试**\n- 未验证公网模型。';
const planPartial = '已核对文件，接下来只整理规划。';
const planFinal = '规划已经整理，未修改项目文件。';
const chartTitle = '验收图表';
let fixture, profile, workspace, home, app, socket, page, server, nextAction;
let initialClosed = false, stopClosed = false, planClosed = false;
const errors = [];
const uniqueWrite = (target, value) => fs.writeFile(target, value, { flag: 'wx' });
const writeJson = (target, value) => uniqueWrite(target, json(value));
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: json(args) } });
const resultOf = (messages, id) => JSON.parse(messages.find(item => item.tool_call_id === id).content);
const sse = (res, delta, done) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write('data: ' + json({ choices: [{ delta }] }) + '\n\n');
  if (done) res.end('data: [DONE]\n\n');
};
const send = (res, content, calls) => sse(res, { content, ...(calls ? { tool_calls: calls.map((item, index) => ({ ...item, index })) } : {}) }, true);

async function respond(req, res) {
  if (req.url === '/v1/models') {
    const model = [...rotation].find(([, token]) => req.headers.authorization === 'Bearer ' + token)?.[0];
    assert.ok(model, 'Model discovery must use the new draft credential');
    report.requests.push({ stage: 'discover', model });
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(json({ data: [{ id: model }] }));
  }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const { messages, model, tools } = JSON.parse(raw);
  if (!standaloneDistribution) {
    assert.equal(await hasAppServer(app.pid), true, 'Every model request must use the bundled App Server');
    report.appServerRequests = (report.appServerRequests || 0) + 1;
  }
  const users = messages.filter(item => item.role === 'user').map(item => String(item.content));
  const toolsReturned = messages.filter(item => item.role === 'tool').map(item => item.tool_call_id);
  const switching = users.find(item => item.includes('INTERACTION_110_RUNNING') || item.includes('INTERACTION_110_PAUSE'));
  if (switching) {
    assert.ok(rotation.has(model) && req.headers.authorization === 'Bearer ' + rotation.get(model), 'Execution used an unexpected model or credential');
    const stage = switching.includes('INTERACTION_110_RUNNING') ? 'running-switch' : 'pause-stop-switch';
    report.requests.push({ stage, model, toolsReturned });
    if (stage === 'running-switch' && model === 'switch-running') return send(res, '运行中换接已验证。');
    if (stage === 'pause-stop-switch') {
      if (!toolsReturned.length) {
        assert.equal(model, 'switch-running');
        return send(res, '已定位验证文件，开始写入。', [call('switch-write', 'write_file', { path: switchFile, expected_hash: 'new', content: switchBody })]);
      }
      assert.ok(resultOf(messages, 'switch-write').ok, 'Completed write must remain paired in the resumed request');
      if (model === 'switch-stopped') {
        if (!toolsReturned.includes('switch-verify')) return send(res, '保留原文件，运行验证。', [call('switch-verify', 'run_command', { command: 'node verify-switch.cjs', cwd: '.', timeout_ms: 10000 })]);
        assert.equal(resultOf(messages, 'switch-verify').exitCode, 0);
        return send(res, '停止后原位接续，文件与命令已验证。');
      }
    }
    heldSwitch.set(model, res);
    sse(res, { content: '等待连接换接。' }, false);
    return;
  }
  assert.ok(req.headers.authorization === 'Bearer ' + key, 'Legacy interaction must keep its original fixture credential');
  assert.equal(model, 'chat-interaction-fixture');
  if (users.some(item => item.includes('fixture-folder-only'))) {
    assert.ok(users.some(item => item.includes('请查看附加资料。')));
    assert.ok(users.some(item => item.includes('目录清单') && item.includes('list-only.txt')));
    assert.ok(!users.some(item => item.includes('DO_NOT_SEND_FILE_BODY')));
    report.requests.push({ stage: 'folder-only' });
    return send(res, '已收到目录清单，未收到文件正文。');
  }
  if (users.some(item => item.includes('INTERACTION_104_ERROR'))) {
    report.requests.push({ stage: 'error' });
    res.writeHead(503); res.end('{}'); return;
  }
  if (users.some(item => item.includes('INTERACTION_104_STOP'))) {
    report.requests.push({ stage: 'stop' });
    res.on('close', () => { stopClosed = true; });
    sse(res, { content: '停止前实际收到的内容' }, false); return;
  }
  if (users.some(item => item.includes('INTERACTION_105_PLAN'))) {
    const names = tools.map(item => item.function.name);
    assert.match(messages[0].content, /当前为规划模式/);
    assert.ok(names.includes('read_file'));
    assert.ok(!names.some(name => ['write_file', 'edit_file', 'run_command'].includes(name)));
    const round = report.requests.filter(item => item.stage === 'plan').length;
    report.requests.push({ stage: 'plan', round, toolsReturned });
    if (round === 0) return send(res, '先读取现有文件。', [call('plan-read', 'read_file', { path: 'result.txt' })]);
    assert.match(resultOf(messages, 'plan-read').content, /changed requirement verified/);
    if (round === 1) {
      res.on('close', () => { planClosed = true; });
      sse(res, { content: planPartial }, false); return;
    }
    assert.equal(round, 2);
    assert.ok(messages.some(item => item.role === 'assistant' && item.content === planPartial));
    return send(res, planFinal);
  }
  if (users.some(item => item.includes('INTERACTION_105_CHART'))) {
    assert.ok(tools.some(item => item.function.name === 'visualize_render'));
    report.requests.push({ stage: 'chart', toolsReturned });
    if (!toolsReturned.length) return send(res, null, [call('chart-result', 'visualize_render', {
      title: chartTitle, html: '<h2>Fixture chart</h2><meter min="0" max="100" value="70">70</meter>',
    })]);
    assert.equal(resultOf(messages, 'chart-result').ok, true);
    return send(res, '图表展示了本机测试数据。');
  }
  assert.ok(users.some(item => item.includes('INTERACTION_104_MAIN')));
  assert.ok(tools.some(item => item.function.name === 'write_file'));
  assert.match(messages[0].content, /关键阶段.*进展/);
  assert.match(messages[0].content, /验证结果、未完成或未测试/);
  const amber = users.filter(item => item.includes('AMEND_104_ALPHA')).length;
  const beta = users.filter(item => item.includes('AMEND_104_BETA')).length;
  assert.ok(amber <= 1 && beta <= 1);
  report.requests.push({ stage: 'main', amber, beta, toolsReturned, at: Date.now() });
  if (!amber) {
    assert.deepEqual(toolsReturned, []);
    res.on('close', () => { initialClosed = true; });
    sse(res, { content: obsolete }, false); return;
  }
  if (!toolsReturned.length) {
    return send(res, opening, [call('planned', 'update_plan', { steps: [{ text: planStep, status: 'in_progress' }] })]);
  }
  if (!beta) {
    assert.deepEqual(toolsReturned, ['planned']);
    nextAction = () => send(res, null, [call('command-once', 'run_command', { command: verifyCommand, timeout_ms: 60000 }),
      call('obsolete-write', 'write_file', { path: 'obsolete.txt', content: 'must not be executed', expected_hash: 'new' })]);
    return;
  }
  assert.equal(resultOf(messages, 'command-once').exitCode, 0);
  assert.equal(resultOf(messages, 'obsolete-write').skipped_for_steering, true);
  if (!toolsReturned.includes('write-once')) return send(res, '命令已正常结束。按第二条补充改写目标，并回读确认。', [call('write-once', 'write_file', { path: 'result.txt', content: note, expected_hash: 'new' })]);
  assert.equal(resultOf(messages, 'write-once').ok, true);
  if (!toolsReturned.includes('readback')) return send(res, null, [call('readback', 'read_file', { path: 'result.txt' })]);
  assert.match(resultOf(messages, 'readback').content, /changed requirement verified/);
  return send(res, closeout);
}

const evaluate = expression => page.evaluate(expression);
const until = (expression, label) => wait(() => evaluate(expression), label, 18000);
const assistant = '.message-list .assistant-message';
const input = '[aria-label="输入工作内容"]';
const steering = '[aria-label="提交运行中补充"]';
const stop = '[aria-label="停止生成"]';
const projectId = 'chat-interaction';
const projectButton = '[data-project-id="' + projectId + '"]';
const snapshot = () => evaluate('(()=>{const a=document.querySelector(' + json(assistant) + '); if(!a)return null; const t=a.querySelector(".message-finished-at"), answer=[...a.querySelectorAll(".assistant-message-content")].at(-1);return {id:a.dataset.messageId,time:t?.dateTime,timing:t?.parentElement.innerText,text:a.innerText,complete:t?.parentElement.dataset.state,visible:!!t&&t.getBoundingClientRect().height>0&&getComputedStyle(t.parentElement).opacity==="1",beforeAnswer:!!(t&&answer&&(t.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING))}})()');
async function click(selector) {
  await until('(()=>{const e=document.querySelector(' + json(selector) + ');if(!e||e.disabled)return false;e.click();return true})()', 'Click ' + selector);
}
async function setDraft(text) {
  await evaluate('(()=>{const e=document.querySelector(' + json(input) + ');e.focus();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(e,' + json(text) + ');e.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
}
async function sendInput(text, selector) {
  await setDraft(text);
  await click(selector);
}
async function start() {
  const port = await freePort();
  app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--scodex-profile=' + profile, '--disable-gpu'], {
    cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore', env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'SCODEX_TASK_ENGINE')), SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') },
  });
  const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json())).find(item => item.type === 'page' && item.url.includes('index.html')), 'Formal renderer startup', 30000);
  socket = new WebSocket(target.webSocketDebuggerUrl); await once(socket, 'open'); page = connect(socket);
  await until('Boolean(window.scodex&&document.querySelector(".app-shell"))', 'Formal renderer ready');
  const state = await evaluate('window.scodex.getAppState().then(({version,taskEngine})=>({version,taskEngine}))');
  assert.equal(state.version, version);
  if (standaloneDistribution) assert.equal(state.taskEngine, 'app-server');
  report.taskEngine = state.taskEngine;
}
async function quit() {
  if (!app || app.exitCode !== null) return;
  assert.ok(page, 'Isolated process not yet connected; preserve fixture for diagnostics');
  await evaluate('void window.scodex.quitApp().catch(()=>{})').catch(() => {});
  await wait(() => app.exitCode !== null, 'Formal isolated window quit', 20000);
  socket?.close(); page = null;
}
async function stopActiveTest() {
  if (!page || !app || app.exitCode !== null || !await evaluate('Boolean(document.querySelector(' + json(stop) + '))')) return;
  await click(stop);
  await until('!document.querySelector(' + json(stop) + ')', 'Isolated run is stopped before exit');
}
async function check(name, run) {
  if (liveControlsScope && /^(?:图表先于|工作区切换|目录清单|项目新聊天|从项目新聊天)/u.test(name)) return;
  const evidence = await run();
  report.checks.push({ name, evidence, status: '成功' });
  console.log('PASS ' + name);
}
async function newChat() {
  await click('.reference-new-chat');
  await until('!document.querySelector(".message-list .assistant-message")', 'New chat');
}
async function pressEnter(selector) {
  assert.equal(await evaluate('(()=>{const e=document.querySelector(' + json(selector) + ');e.focus();return document.activeElement===e})()'), true);
  const event = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  await page.command('Input.dispatchKeyEvent', { ...event, type: 'keyDown', text: '\r', unmodifiedText: '\r' });
  await page.command('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
}
async function clickDisclosure(selector) {
  await page.command('Page.bringToFront');
  const point = await evaluate('(()=>{const e=document.querySelector(' + json(selector) + ');e.scrollIntoView({block:"center"});const r=e.getBoundingClientRect();const x=r.left+r.width/2,y=r.top+r.height/2;return e.contains(document.elementFromPoint(x,y))?{x,y}:null})()');
  assert.ok(point, 'Disclosure is visible and can receive a pointer click');
  for (const type of ['mousePressed', 'mouseReleased']) await page.command('Input.dispatchMouseEvent', { ...point, type, button: 'left', clickCount: 1 });
}

async function visibleText(selector, text) {
  return evaluate(`(()=>{
    for (const root of document.querySelectorAll(${json(selector)})) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode());) {
        const i = node.data.indexOf(${json(text)}), e = node.parentElement;
        if (i < 0 || !e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
        const range = new Range();
        range.setStart(node, i); range.setEnd(node, i + ${text.length});
        const rects = [...range.getClientRects()];
        if (rects.length && rects.every(r => {
          if (!r.width || !r.height || r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) return false;
          for (let a = e; a; a = a.parentElement) {
            const b = a.getBoundingClientRect(), s = getComputedStyle(a);
            if (/^(clip|hidden|auto|scroll)$/.test(s.overflowX) && (r.left < b.left - 1 || r.right > b.right + 1)) return false;
            if (/^(clip|hidden|auto|scroll)$/.test(s.overflowY) && (r.top < b.top - 1 || r.bottom > b.bottom + 1)) return false;
          }
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return e.contains(hit);
        })) return true;
      }
    }
    return false;
  })()`);
}

async function capture(suffix) {
  const screenshot = reportPath.replace(/\.json$/i, suffix + '.png');
  const shot = await page.command('Page.captureScreenshot', { format: 'png' });
  await uniqueWrite(screenshot, Buffer.from(shot.data, 'base64'));
  return screenshot;
}

async function run() {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-chat-interaction-'));
  report.fixture = fixture;
  profile = path.join(fixture, 'profile'); workspace = path.join(fixture, 'workspace'); home = path.join(fixture, 'home');
  for (const directory of [profile, workspace, home, path.join(fixture, 'agents'), path.join(fixture, 'reference')]) await fs.mkdir(directory);
  await uniqueWrite(path.join(workspace, 'verify-switch.cjs'), `require('node:assert/strict').equal(require('./${switchFile}')(4), 5);\nrequire('node:fs').writeFileSync('switch-verified.log', '4+1=5\\n', { flag: 'wx' });\n`);
  await writeJson(path.join(profile, 'settings.json'), { workspaceRoot: workspace, projects: [{ id: projectId, name: '聊天交互验收', path: workspace }], activeProjectId: projectId, preferences: { contextAccess: 'full', railCollapsed: false, trayEnabled: false, closeConfirmation: 'never', notifyOnComplete: false } });
  await writeJson(path.join(home, 'codex-settings.json'), { sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, workspaceDependencies: false });
  if (process.platform === 'win32') {
    await uniqueWrite(path.join(workspace, 'verify.ps1'), [
      "Add-Content -LiteralPath command.log -Value ('entered' + [char]10) -NoNewline -Encoding ASCII",
      "[Console]::WriteLine('VERIFY_STARTED')",
      "while (!(Test-Path -LiteralPath release.flag)) { Start-Sleep -Milliseconds 40 }",
      "Add-Content -LiteralPath command.log -Value ('finished' + [char]10) -NoNewline -Encoding ASCII",
      "[Console]::WriteLine('VERIFIED_ONCE')",
    ].join('\n'));
  } else {
    await uniqueWrite(path.join(workspace, 'verify.cjs'), "const fs=require('node:fs');fs.appendFileSync('command.log','entered\\n');console.log('VERIFY_STARTED');const timer=setInterval(()=>{if(fs.existsSync('release.flag')){clearInterval(timer);fs.appendFileSync('command.log','finished\\n');console.log('VERIFIED_ONCE');}},40);");
  }
  server = http.createServer((req, res) => respond(req, res).catch(error => { errors.push(error.message); if (!res.headersSent) res.writeHead(500); res.end('{}'); }));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  await start();
  const config = { name: '聊天交互本机验收', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', model: 'chat-interaction-fixture', models: ['chat-interaction-fixture'], toolProtocol: 'native', apiKey: key, retryLimit: 0 };
  for (const mode of MODEL_MODES) config[modeField(mode.id, 'routeEnabled')] = mode.id === 'main';
  await evaluate('window.scodex.saveModelConnection(' + json(config) + ').then(()=>true)');
  await page.command('Page.reload');
  await until('Boolean(document.querySelector(' + json(input) + '))', 'Composer ready');
  await evaluate('window.__initialProjectDraftNode = document.querySelector(".draft-project-trigger"); true');
  await click(projectButton);
  await until('Boolean(document.querySelector(' + json(projectButton + '[aria-current=true]') + ') && document.querySelector(".draft-project-trigger")?.textContent === "聊天交互验收" && document.querySelector(".draft-project-trigger") !== window.__initialProjectDraftNode)', 'Project draft restored after reselecting empty project');
  const scope = await evaluate('window.scodex.getAppState().then(({activeProjectId,workspaceRoot})=>({activeProjectId,workspaceRoot}))');
  assert.equal(scope.activeProjectId, projectId);
  assert.equal(scope.workspaceRoot.toLowerCase(), workspace.toLowerCase());
  report.projectScopeChecked = true;
  await evaluate(`window.__chatItemTrace = []; window.scodex.onChatItemEvent(e => {
    if (e.type.startsWith('item/') || e.type.startsWith('turn/')) window.__chatItemTrace.push(e);
  }); window.__chatLegacyTrace = []; window.scodex.onChatEvent(e => {
    if (['delta', 'replace-content', 'operation', 'complete', 'cancelled', 'error'].includes(e.type)) window.__chatLegacyTrace.push(e);
  }); true`);
  let id, completed;
  await check('流式补充立即替换旧草稿，继续使用同一答复', async () => {
    await sendInput('INTERACTION_104_MAIN 请实施项目修改，生成结果文件并验收。', '[aria-label="发送消息"]');
    await until('document.querySelector(' + json(assistant) + ')?.innerText.includes(' + json(obsolete) + ')', 'First streamed draft');
    await until('Boolean(document.querySelector(".reference-project-chat[aria-current=true]"))', 'Submitted project chat selected');
    id = (await snapshot()).id;
    const submitted = Date.now();
    await sendInput('AMEND_104_ALPHA 先记录当前步骤并运行本机校验命令。', steering);
    await wait(() => initialClosed && nextAction, 'Old SSE closes before original model response finishes', 8000);
    await until('document.querySelector(".message-progress-step")?.innerText.includes(' + json(planStep) + ')', 'Specific current plan step');
    const state = await snapshot();
    assert.equal(state.id, id);
    assert.doesNotMatch(state.text, new RegExp(obsolete));
    assert.match(state.text, /收到第一条补充/);
    const receiptLagMs = report.requests.find(item => item.amber === 1).at - submitted;
    assert.ok(receiptLagMs >= 0 && receiptLagMs < 8000);
    return { receiptLagMs, initialClosed, id };
  });
  await check('运行中的组自动展示，键盘和鼠标可以展开命令与输出', async () => {
    await page.command('Emulation.setDeviceMetricsOverride', { width: 1064, height: 680, deviceScaleFactor: 1, mobile: false });
    nextAction();
    await wait(() => fs.access(path.join(workspace, 'command.log')).then(() => true), 'Real command has started in the selected test project');
    const command = 'details[data-operation-name="run_command"].running';
    const group = 'details[data-group="steps"]:has(' + command + ')';
    await until(`window.__chatItemTrace.some(e=>e.type==='item/commandExecution/outputDelta' && e.delta.includes('VERIFY_STARTED'))`, 'Real subprocess output before command exits');
    const liveItems = await evaluate(`window.__chatItemTrace.filter(e=>e.requestId===${json(id)})`);
    const liveCommand = liveItems.find(e=>e.type==='item/started'&&e.item.type==='commandExecution');
    assert.ok(liveCommand && liveItems.some(e=>e.itemId===liveCommand.item.id && e.delta?.includes('VERIFY_STARTED')));
    assert.ok(!liveItems.some(e=>e.type==='item/completed' && e.item.id===liveCommand.item.id));
    const paragraph = assistant + ' .assistant-message-content';
    const summary = group + ' > summary';
    const commandSummary = command + ' > summary';
    const detail = command + ' .agent-shell-content code';
    const output = command + ' .agent-operation-output';
    const activity = assistant + ' .message-progress-label';
    const openState = () => evaluate(`(() => {
      const group = document.querySelector(${json(group)});
      const command = group?.querySelector(${json(command)});
      return command ? { group: group.open, command: command.open } : null;
    })()`);
    assert.deepEqual(await wait(openState, 'Live command and group are rendered'), { group: true, command: false });
    await pressEnter(summary);
    assert.deepEqual(await openState(), { group: false, command: false });
    await evaluate(`([...document.querySelectorAll(${json(paragraph)})].find(e=>e.textContent.includes(${json(opening)}))).scrollIntoView({block:'start',behavior:'instant'})`);
    assert.deepEqual(await evaluate('({width:innerWidth,height:innerHeight})'), { width: 1064, height: 680 });
    assert.ok(await visibleText(paragraph, opening), 'Opening prose is visible in the capture viewport');
    assert.match(await evaluate(`document.querySelector(${json(activity)})?.innerText`), /正在运行项目命令/);
    await evaluate(`document.querySelector(${json(summary)}).scrollIntoView({block:'center',behavior:'instant'})`);
    assert.ok(await visibleText(summary, '运行了命令'));
    assert.ok(await visibleText(summary, '进行中'));
    assert.equal(await visibleText(detail, verifyCommand), false);
    const collapsed = await capture('-running-collapsed');
    const requestsBeforeDisclosure = report.requests.length;
    await pressEnter(summary);
    assert.deepEqual(await openState(), { group: true, command: false });
    await clickDisclosure(commandSummary);
    assert.deepEqual(await openState(), { group: true, command: true });
    await evaluate(`document.querySelector(${json(detail)}).scrollIntoView({block:'center',behavior:'instant'})`);
    assert.ok(await visibleText(detail, verifyCommand));
    assert.ok(await visibleText(output, 'VERIFY_STARTED'));
    const expanded = await capture('-running-expanded');
    await clickDisclosure(summary);
    assert.equal((await openState()).group, false);
    assert.equal(await visibleText(detail, verifyCommand), false);
    assert.equal(await fs.readFile(path.join(workspace, 'command.log'), 'utf8'), 'entered\n');
    await assert.rejects(fs.access(path.join(workspace, 'release.flag')), { code: 'ENOENT' });
    assert.equal(await evaluate('Boolean(document.querySelector(".message-finished-at"))'), false);
    assert.equal(report.requests.length, requestsBeforeDisclosure);
    return { viewport: '1064x680', opening, collapsed, expanded, autoExpanded: true, manualCollapse: true, keyboardToggle: true, liveOutput: true, newModelRequests: 0 };
  });
  await check('执行中更正不打断命令，旧批次后续写入未执行', async () => {
    await sendInput('AMEND_104_BETA 保留当前命令；不要写 obsolete.txt，改写 result.txt 并回读。', steering);
    await until('document.querySelectorAll(".steering-message-status[data-state=queued]").length===1', 'Pending while command is running');
    assert.equal(report.requests.some(item => item.beta), false);
    assert.equal(await fs.readFile(path.join(workspace, 'command.log'), 'utf8'), 'entered\n');
    await uniqueWrite(path.join(workspace, 'release.flag'), 'continue');
    await until('document.querySelector(".message-progress[data-state=complete] .message-finished-at")?.dateTime', 'Completion timestamp');
    assert.deepEqual(errors, []);
    const result = await snapshot();
    assert.equal(result.id, id);
    assert.deepEqual(report.requests.map(item => item.toolsReturned), [[], [], ['planned'], ['planned','command-once','obsolete-write'], ['planned','command-once','obsolete-write','write-once'], ['planned','command-once','obsolete-write','write-once','readback']]);
    assert.equal(await fs.readFile(path.join(workspace, 'result.txt'), 'utf8'), note);
    await assert.rejects(fs.access(path.join(workspace, 'obsolete.txt')), { code: 'ENOENT' });
    assert.equal(await fs.readFile(path.join(workspace, 'command.log'), 'utf8'), 'entered\nfinished\n');
    assert.equal(await evaluate('document.querySelectorAll(".steering-message-status[data-state=accepted]").length'), 2);
    return { accepted: 2, oldCallSkipped: true, runCount: 1, writeCount: 1, readBack: true };
  });
  await check('同一轮的正文、命令和文件条目各自开始、更新并结束', async () => {
    const events = await evaluate(`window.__chatItemTrace.filter(e=>e.requestId===${json(id)})`);
    assert.equal(events[0].type, 'turn/started');
    assert.equal(events.at(-1).type, 'turn/completed');
    assert.equal(events.at(-1).outcome, 'complete');
    assert.equal(new Set(events.map(e => e.runId)).size, 1);
    assert.ok(events.every((e, index) => index === 0 || e.sequence > events[index - 1].sequence));
    const starts = new Map(), ends = new Map();
    for (const event of events) {
      if (event.type === 'item/started') {
        assert.ok(!starts.has(event.item.id));
        starts.set(event.item.id, event);
      } else if (event.type === 'item/completed') {
        assert.equal(starts.get(event.item.id)?.item.type, event.item.type);
        assert.ok(!ends.has(event.item.id));
        ends.set(event.item.id, event);
      } else if (event.itemId) assert.ok(starts.has(event.itemId) && !ends.has(event.itemId));
    }
    assert.equal(starts.size, ends.size);
    const command = [...ends.values()].find(e=>e.item.type==='commandExecution' && e.item.operation.detail===verifyCommand);
    const file = [...ends.values()].find(e=>e.item.type==='fileChange' && e.item.operation.detail==='result.txt');
    const answer = [...ends.values()].find(e=>e.item.type==='agentMessage' && e.item.text.includes('验证结果'));
    assert.equal(command?.item.operation.exitCode, 0);
    assert.match(command.item.operation.output, /VERIFY_STARTED[\s\S]*VERIFIED_ONCE/);
    assert.equal(file?.item.operation.status, 'succeeded');
    assert.match(file.item.operation.diff, /changed requirement verified/);
    assert.ok(answer && command.sequence < file.sequence && file.sequence < answer.sequence);
    const legacy = await evaluate(`window.__chatLegacyTrace.filter(e=>e.requestId===${json(id)})`);
    assert.deepEqual(legacy.filter(e=>e.type==='delta').map(e=>e.text), events.filter(e=>e.type==='item/agentMessage/delta').map(e=>e.delta));
    const legacyTerminals = legacy.filter(e=>['complete', 'cancelled', 'error'].includes(e.type));
    assert.deepEqual(legacyTerminals.map(e=>e.type), ['complete']);
    assert.equal(legacyTerminals[0].text, events.at(-1).text);
    const legacyCommand = legacy.filter(e=>e.type==='operation' && e.operation.id===command.item.id);
    assert.ok(legacyCommand.some(e=>e.operation.status==='running' && e.operation.output?.includes('VERIFY_STARTED')));
    assert.deepEqual(legacyCommand.at(-1).operation, command.item.operation);
    return { items: starts.size, agentMessage: true, stdoutBeforeExit: true, exitCode: 0, fileDiff: true, singleTerminal: true, legacyProjection: true };
  });
  await check('收尾分区和时间常显，窄窗无正文横向溢出', async () => {
    await evaluate('document.activeElement?.blur()');
    completed = await snapshot();
    assert.ok(completed.visible && completed.beforeAnswer && Number.isFinite(Date.parse(completed.time)));
    assert.match(completed.timing, /用时.*完成于.*\d{2}:\d{2}:\d{2}/s);
    assert.match(completed.text, /已完成[\s\S]*验证结果[\s\S]*未完成或未测试/);
    await page.command('Emulation.setDeviceMetricsOverride', { width: 1064, height: 680, deviceScaleFactor: 1, mobile: false });
    const metrics = await evaluate('(()=>{const a=document.querySelector(' + json(assistant) + ');return {width:innerWidth,height:innerHeight,clipped:a.scrollWidth>a.clientWidth+1||[...a.querySelectorAll(".assistant-message-content,.message-progress")].some(e=>e.scrollWidth>e.clientWidth+1)}})()');
    assert.deepEqual(metrics, { width: 1064, height: 680, clipped: false });
    await evaluate('document.querySelector(".message-finished-at").scrollIntoView({block:"start",behavior:"instant"})');
    const screenshot = await capture('');
    return { ...metrics, timestamp: completed.time, timing: completed.timing, screenshot };
  });
  await check('完全退出重开后完成时间、耗时及两条补充仍在', async () => {
    const count = report.requests.length;
    await quit(); await start();
    await until('document.querySelector(".message-progress[data-state=complete] .message-finished-at")?.dateTime', 'Persisted terminal time');
    const result = await snapshot();
    assert.equal(result.id, completed.id); assert.equal(result.time, completed.time); assert.equal(result.timing, completed.timing);
    assert.equal(await evaluate('document.querySelectorAll(".steering-message-status[data-state=accepted]").length'), 2);
    assert.equal(report.requests.length, count);
    return { unchangedTime: result.time, newModelRequests: 0 };
  });
  if (process.env.SCODEX_INTERACTION_SCOPE === 'activity') return;
  await check('失败和主动停止显示结束时间，不标成完成', async () => {
    await newChat();
    await sendInput('INTERACTION_104_ERROR 请解释这个问题。', '[aria-label="发送消息"]');
    await until('document.querySelector(".message-progress[data-state=failed] .message-finished-at")?.dateTime', 'Failed timing');
    assert.match((await snapshot()).timing, /处理失败.*结束于/s);
    await newChat();
    await sendInput('INTERACTION_104_STOP 请解释这个问题。', '[aria-label="发送消息"]');
    await until('document.querySelector(' + json(assistant) + ')?.innerText.includes("停止前实际收到的内容")', 'Stop fixture streaming');
    await click(stop);
    await until('document.querySelector(".message-progress[data-state=cancelled] .message-finished-at")?.dateTime', 'Stopped timing');
    await wait(() => stopClosed, 'Stopped connection closes');
    assert.match((await snapshot()).timing, /已停止.*停止于/s);
    assert.equal(report.requests.filter(item => item.stage === 'stop').length, 1);
    return { failedLabel: '结束于', cancelledLabel: '停止于', stopClosed };
  });
  await check('规划任务原位续跑，保留只读工具与同一条回复', async () => {
    await newChat();
    await click('[aria-label="添加工具和上下文"]');
    await click('button[title="计划模式 · 只读规划"][aria-pressed="false"]');
    await sendInput('INTERACTION_105_PLAN 请修复程序文件。', '[aria-label="发送消息"]');
    await until('document.querySelector(' + json(assistant) + ')?.innerText.includes(' + json(planPartial) + ')', 'Original plan draft visible');
    await click(stop);
    await wait(() => planClosed, 'Original plan response closed');
    await until('Boolean(document.querySelector(".message-progress[data-state=cancelled]"))', 'Planning turn stopped');
    const paused = await snapshot();
    await click('[aria-label="接续已停止的任务"]');
    await until('document.querySelector(".message-progress[data-state=complete]") && document.querySelector(' + json(assistant) + ')?.innerText.includes(' + json(planFinal) + ')', 'Planning continues without restarting');
    const continued = await snapshot();
    assert.equal(continued.id, paused.id);
    assert.ok(continued.text.includes(planPartial));
    assert.equal(await evaluate('document.querySelectorAll(".message-list .user-message").length'), 1);
    assert.equal(await evaluate('document.querySelectorAll(".message-list .assistant-message").length'), 1);
    assert.deepEqual(report.requests.filter(item => item.stage === 'plan').map(item => item.toolsReturned), [[], ['plan-read'], ['plan-read']]);
    assert.equal(await fs.readFile(path.join(workspace, 'result.txt'), 'utf8'), note);
    return { sameReply: true, remainedReadOnly: true, pairedResultRetained: true, sourceUnchanged: true };
  });
  await check('图表先于唯一正文交付，完成后无需展开即可查看', async () => {
    await newChat();
    await sendInput('INTERACTION_105_CHART 请展示示例图表。', '[aria-label="发送消息"]');
    await until('document.querySelector(".message-progress[data-state=complete]") && document.querySelector(".visualization-heading [role=status]")?.textContent === "已加载"', 'Delivered chart visible and loaded');
    const chart = await evaluate('(()=>{const frame=document.querySelector(".visualization-frame");return {visible:frame.getBoundingClientRect().height>0,outsideDisclosure:!frame.closest("details"),title:document.querySelector(".visualization-heading strong").textContent}})()');
    assert.deepEqual(chart, { visible: true, outsideDisclosure: true, title: chartTitle });
    return chart;
  });
  await check('工作区切换返回原聊天，未发送草稿和上下文仍在', async () => {
    const switcher = '.workspace-switch-trigger';
    const switchTo = (name) => click('#workspace-switcher button[title=' + json(name) + ']');
    const scope = () => evaluate('window.scodex.getAppState().then(({activeProjectId,library})=>({project:activeProjectId,chat:library.activeId}))');
    await newChat();
    await fs.mkdir(path.join(workspace, 'fixture-folder-only'));
    await uniqueWrite(path.join(workspace, 'fixture-folder-only', 'list-only.txt'), 'DO_NOT_SEND_FILE_BODY');
    const count = report.requests.length;
    const draft = '仅保存并返回这个草稿';
    await setDraft(draft);
    const initial = await wait(async () => {
      const history = JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8'));
      return history.conversations.find(chat => chat.id === history.activeId && chat.draft === draft);
    }, 'Fresh draft saved before measuring workspace switch');
    await click('[aria-label="添加工具和上下文"]');
    await click('button[title="文件和文件夹"]');
    await click('.composer-files-popover button[title="fixture-folder-only"]');
    await until('document.querySelector(".composer-folder-path")?.textContent.endsWith("fixture-folder-only")', 'Requested folder');
    await click('.composer-files-popover button[title^="附加此文件夹"]');
    await until('Boolean(document.querySelector(".composer-attachment-list"))', 'Directory enters draft');
    await click(switcher);
    assert.equal(await evaluate('Boolean(document.querySelector("#workspace-switcher button[aria-current=true]"))'), true);
    await switchTo('普通对话');
    await wait(async () => (await scope()).project === '', 'Projectless scope');
    await until('!document.querySelector(".composer-attachment-list,#workspace-switcher")', 'Workspace switch completes and no directory leaks into projectless draft');
    await click(switcher);
    const name = await evaluate('window.scodex.getAppState().then(s=>s.projects.find(p=>p.id===' + json(projectId) + ').name)');
    await switchTo(name);
    await wait(async () => (await scope()).chat === initial.id, 'Exact project chat restored');
    await until('!document.querySelector("#workspace-switcher")', 'Restored project switch completes');
    assert.equal(await evaluate('document.querySelector(' + json(input) + ').value'), draft);
    assert.ok(await evaluate('document.querySelector(".composer-attachment-list .chat-file-card strong")?.textContent.includes("fixture-folder-only")'));
    assert.equal(report.requests.length, count);
    return { recoveredDraft: true, recoveredAttachment: true, newModelRequests: 0 };
  });
  await check('目录单独发送在本地澄清，明确任务后只核对目录清单', async () => {
    const before = report.requests.length;
    await sendInput('', '[aria-label="发送消息"]');
    await until('[...document.querySelectorAll(".assistant-message")].at(-1)?.innerText.includes("希望我用这些资料完成什么任务")', 'Local attachment clarification');
    assert.equal(report.requests.length, before);
    await sendInput('只读核对文件夹当前层级，只报告有哪些文件名。', '[aria-label="发送消息"]');
    await until('[...document.querySelectorAll(".assistant-message")].at(-1)?.innerText.includes("已收到目录清单，未收到文件正文")', 'Explicit folder request');
    assert.equal(report.requests.filter(item => item.stage === 'folder-only').length, 1);
    assert.equal(await evaluate('Boolean(document.querySelector(".composer-attachment-list"))'), false);
    return { verifiedModelReceivesListing: true, fileBodyNotSent: true };
  });
  await check('项目新聊天展示本项目目录与计算器，目录浏览不发送消息', async () => {
    const before = report.requests.length;
    await newChat();
    assert.match(await evaluate('document.querySelector(".workspace-home h1").textContent'), /聊天交互验收/);
    await page.command('Emulation.setDeviceMetricsOverride', { width: 1064, height: 680, deviceScaleFactor: 1, mobile: false });
    assert.ok(await evaluate(`(()=>{const area=document.querySelector('.workspace-home-actions'),buttons=[...area.querySelectorAll('button')];return buttons.length===2&&area.scrollWidth<=area.clientWidth+1&&buttons.every(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth;});})()`));
    assert.match(await evaluate('document.querySelector(".workspace-home-actions button").textContent'), /项目文件夹/);
    await click('[aria-label="添加工具和上下文"]');
    await click('button[title^="项目文件夹 ·"]');
    await until('Boolean(document.querySelector(".composer-folder-path"))', 'Project folder starts at project root');
    assert.equal(await evaluate('document.querySelector(".composer-folder-path").textContent.trim()'), workspace);
    assert.equal(report.requests.length, before);
    await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await page.command('Emulation.clearDeviceMetricsOverride');
    return { projectFolder: true, calculatorEntry: true, viewport: '1064x680', modelRequests: 0 };
  });

  async function saveReplacement(model) {
    await click('.composer-submit [aria-label="模型与连接"]');
    await until('Boolean(document.querySelector(".model-connection-dialog[open] #model-api-key"))', 'Connection dialog opened');
    await evaluate(`(()=>{const e=document.querySelector('#model-api-key');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${json(rotation.get(model))});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await click('.model-connection-dialog .model-actions .model-small-button');
    await until(`document.querySelector('.model-connection-dialog #model-default')?.value===${json(model)}`, 'Discovered model selected');
    await click('.model-connection-dialog .model-save-button');
    await wait(async () => (await evaluate('window.scodex.getModelConnection()')).model === model, 'Replacement saved');
    await until('document.querySelector(".model-connection-dialog #model-api-key")?.value === ""', 'Saved secret cleared from editor');
    const stored = await fs.readFile(path.join(profile, 'model-connection.json'), 'utf8');
    assert.ok(!stored.includes(rotation.get(model)), 'Replacement credential must not persist in plaintext');
    await click('[aria-label="关闭模型与连接"]');
    await until(`document.querySelector('.composer-model-button')?.value===${json(model)}`, 'Composer sees new saved model');
  }
  await check('运行中获取新模型、保存新密钥并接续同一答复', async () => {
    if (liveControlsScope) await newChat();
    await sendInput('INTERACTION_110_RUNNING 请解释切换结果。', '[aria-label="发送消息"]');
    const prior = await wait(() => heldSwitch.get('chat-interaction-fixture'), 'Old service streaming');
    const initial = await snapshot();
    await saveReplacement('switch-running');
    assert.equal(report.requests.filter(item => item.stage === 'running-switch').length, 1, 'Saving alone must not restart the task');
    await click('[aria-label="让所选模型接续当前任务"]');
    await until('document.querySelector(".executor-switch-status")?.textContent.includes("switch-running")', 'New model queued');
    prior.end('data: [DONE]\n\n');
    await until('document.querySelector(".message-progress[data-state=complete]") && document.querySelector(".assistant-message")?.innerText.includes("运行中换接已验证")', 'New model actually completes');
    assert.equal((await snapshot()).id, initial.id);
    return { sameReply: true, newCredentialUsed: true, requests: 2 };
  });
  await check('暂停时可保存和排队，恢复后保持已写结果', async () => {
    await newChat();
    await sendInput('INTERACTION_110_PAUSE 请修改项目文件并验证。', '[aria-label="发送消息"]');
    const prior = await wait(() => heldSwitch.get('switch-running'), 'Write complete and original executor streaming');
    await click('[aria-label="暂停任务"]');
    await until('Boolean(document.querySelector("[aria-label=恢复任务]"))', 'Paused');
    await saveReplacement('switch-paused');
    await click('[aria-label="让所选模型接续当前任务"]');
    await until('document.querySelector(".executor-switch-status")?.textContent.includes("恢复后接续：switch-paused")', 'Queued without unpausing');
    prior.end('data: [DONE]\n\n');
    assert.ok(!heldSwitch.has('switch-paused'), 'No request to replacement may start while paused');
    await click('[aria-label="恢复任务"]');
    await wait(() => heldSwitch.get('switch-paused'), 'Replacement request started after resume');
    return { queuedWhilePaused: true, retainedToolResult: true };
  });
  await check('停止后保存新模型并从原位置继续，实际命令验证和重开持久化', async () => {
    const initial = await snapshot();
    await click(stop);
    await until('Boolean(document.querySelector(".message-progress[data-state=cancelled]"))', 'Execution stopped');
    await saveReplacement('switch-stopped');
    await click('[aria-label="接续已停止的任务"]');
    await until('document.querySelector(".message-progress[data-state=complete]") && document.querySelector(".assistant-message")?.innerText.includes("停止后原位接续")', 'Stopped execution resumed and verified');
    assert.equal((await snapshot()).id, initial.id);
    assert.equal(await fs.readFile(path.join(workspace, switchFile), 'utf8'), switchBody);
    assert.equal(await fs.readFile(path.join(workspace, 'switch-verified.log'), 'utf8'), '4+1=5\n');
    assert.equal(report.requests.filter(item => item.stage === 'pause-stop-switch' && !item.toolsReturned.length).length, 1);
    assert.deepEqual(report.requests.filter(item => item.model === 'switch-stopped' && item.stage === 'pause-stop-switch').map(item => item.toolsReturned), [['switch-write'], ['switch-write', 'switch-verify']]);
    await quit(); await start();
    await until('document.querySelector(".composer-model-button")?.value === "switch-stopped"', 'Replacement remains selected on restart');
    return { sameReply: true, writes: 1, verifiedCommands: 1, durableModel: true };
  });
  await check('从项目新聊天实际打开 Windows 计算器，不发起模型请求', async () => {
    const before = await calculators();
    assert.equal(before.length, 0, 'Close Calculator normally before verifying a new launch');
    const requests = report.requests.length;
    await newChat();
    await clickDisclosure('.workspace-home button[aria-label=打开计算器]');
    const opened = await wait(async () => (await calculators())[0], 'Windows Calculator started', 12000);
    assert.equal(report.requests.length, requests);
    const { stdout } = await runPowerShell(`$p=Get-Process -Id ${Number(opened.Id)} -ErrorAction SilentlyContinue; if ($p -and $p.ProcessName -in 'CalculatorApp','Calculator') { $p.CloseMainWindow() }`);
    return { launchedProcess: opened.ProcessName, closeRequested: stdout.trim() === 'True', modelRequests: 0 };
  });
}

async function main() {
  try {
    const hash = createHash('sha256');
    for await (const bytes of createReadStream(path.join(path.dirname(executable), 'resources/app.asar'))) hash.update(bytes);
    report.asarSha256 = hash.digest('hex').toUpperCase();
    await run(); report.status = '成功';
  }
  catch (error) { report.status = '未测试（已执行，尚未通过验收）'; report.error = error.stack; console.error(error); process.exitCode = 1; }
  finally {
    try {
      if (report.status !== '成功') await stopActiveTest();
      await quit();
      if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
      if (fixture && report.status === '成功') {
        const temp = await fs.realpath(os.tmpdir()); const target = await fs.realpath(fixture);
        assert.equal(path.dirname(target).toLowerCase(), temp.toLowerCase());
        assert.ok(path.basename(target).startsWith('scodex-chat-interaction-'));
        await fs.rm(target, { recursive: true }); report.fixtureRemoved = true;
      }
    } catch (error) { report.status = '未测试（已执行，尚未通过验收）'; report.cleanupError = error.message; console.error(error); process.exitCode = 1; server?.closeAllConnections(); server?.close(); }
    report.errors = errors;
    await writeJson(reportPath, report);
    console.log('RESULT ' + report.status);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
