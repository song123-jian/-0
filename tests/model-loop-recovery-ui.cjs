// Actual EXE, UI, IPC and files; external model HTTP is replaced by a loopback fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');
const { CRITERIA } = require('../electron/model-review.cjs');
const root = path.resolve(__dirname, '..'), json = JSON.stringify;
const output = path.resolve(process.env.SCODEX_LOOP_OUTPUT || path.join(root, 'release/loop-recovery-1.3.75/candidate-ui'));
const executable = path.resolve(process.env.SCODEX_LOOP_EXE || path.join(root, 'release/loop-recovery-1.3.75/candidate/win-unpacked/Scodex工作台.exe'));
const minimal = process.env.SCODEX_LOOP_SCOPE === 'formal';
const retryOnly = ['retry', 'regenerate'].includes(process.env.SCODEX_LOOP_SCOPE);
const fixture = path.join(output, 'fixture'), profile = path.join(fixture, 'profile'), home = path.join(fixture, 'home'), workspace = path.join(fixture, 'project');
const report = { version: require('../package.json').version, executable, status: '未测试', checks: [], requests: [], limitations: ['实际EXE/UI/IPC/加密配置/磁盘与PowerShell；模型HTTP由本机fixture替代，不证明公网模型语义质量。'] };
const keys = Object.fromEntries(MODEL_MODES.map(mode => [mode.id, crypto.randomUUID()]));
const tasks = new Map(), held = new Map();
let app, socket, page, server, endpoint, config;
const scores = n => Object.fromEntries(Object.keys(CRITERIA).map(key => [key, n]));
const call = (name, args) => ({ id: 'call_' + crypto.randomUUID(), type: 'function', function: { name, arguments: json(args) } });
const tool = (name, args) => ({ tool_calls: [call(name, args)] });
function respond(res, message, compatible) {
  if (compatible) message = { content: json(message.tool_calls ? { type: 'tool', name: message.tool_calls[0].function.name, arguments: JSON.parse(message.tool_calls[0].function.arguments) } : { type: 'final', content: message.content }) };
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(json({ choices: [{ message: { role: 'assistant', ...message } }] }));
}
const original = task => '本人原始方案：在' + task.file + '实现verified = true并回读核验。';
const read = index => tool('read_file', { path: index % 2 ? 'source/ui/main_window_quotes.py' : './source/ui/main_window_quotes.py', start_line: 100, max_lines: 20 });
async function model(req, res) {
  let raw = ''; for await (const chunk of req) raw += chunk;
  const mode = req.url.split('/')[1], role = MODEL_MODES.find(item => item.id === mode)?.role;
  assert.ok(role); assert.equal(req.headers.authorization, 'Bearer ' + keys[mode]);
  const body = JSON.parse(raw), system = body.messages.filter(item => item.role === 'system').map(item => item.content).join('\n');
  assert.equal(body.model, mode + '-fixture');
  const allText = body.messages.map(item => typeof item.content === 'string' ? item.content : '').join('\n');
  const task = tasks.get(allText.match(/\[循环验收:([\w-]+)\]/)?.[1]); assert.ok(task, 'Task marker retained');
  const results = body.messages.filter(item => item.role === 'tool').map(item => JSON.parse(item.content));
  const compatible = system.includes('每次回复只能是一个完整 JSON');
  if (compatible) for (const item of body.messages.filter(item => item.role === 'user' && item.content.startsWith('本机工具实际结果'))) results.push(JSON.parse(item.content.slice(item.content.indexOf('\n') + 1)));
  const stage = system.includes('平等、独立处理同一任务') ? 'candidate' : system.includes('的独立方案评分者') ? 'scoring' : system.includes('只复审自己原始方案') ? 'review' : 'writer';
  report.requests.push({ task: task.name, mode, stage, results: results.length, protocol: compatible ? 'json' : 'native' });
  const send = message => respond(res, message, compatible);
  if (task.kind === 'retry' && mode === task.mode) {
    res.writeHead(503, { 'content-type': 'application/json' }); res.end(json({ error: { message: 'Controlled initial request error' } })); return;
  }
  if (task.kind === 'retry') assert.equal(mode, task.next);
  if (task.kind === 'regenerate') {
    assert.equal(mode, task.regenerated ? task.next : task.mode);
    if (results.length === 0) return send(tool('read_file', { path: task.file }));
    if (results.length === 1) return send(tool('write_file', { path: task.file, expected_hash: results[0].hash || 'new', content: 'export const executor = ' + json(mode) + ';\n' }));
    return send({ content: mode + '已实施并回读。' });
  }
  if (stage === 'candidate') {
    assert.ok(!(body.tools || []).some(item => ['write_file', 'edit_file', 'run_command', 'task_send'].includes(item.function.name)));
    return send(results.length ? { content: original(task) } : read(1));
  }
  if (stage === 'scoring') {
    assert.equal(body.tools?.length || 0, 0);
    const candidates = JSON.parse(body.messages.at(-1).content.match(/<proposal-data>\n([\s\S]*)\n<\/proposal-data>/)[1]);
    return send({ content: json({ evaluations: candidates.filter(item => item.id !== role).map(item => ({ proposalId: item.id, scores: scores(item.id === 'mode4' ? 10 : item.id === 'mode5' ? 8 : 9), critique: '文件' + task.file + '及实际回读验证可定位。' })) }) });
  }
  if (stage === 'review') {
    assert.equal(role, 'mode4'); const data = JSON.parse(body.messages.at(-1).content);
    assert.deepEqual(data.ownCandidates.map(item => item.id), ['mode4']);
    assert.deepEqual(data.files.map(item => item.path), [task.file]);
    assert.equal(data.files[0].afterHash, crypto.createHash('sha256').update(await fs.readFile(path.join(workspace, task.file))).digest('hex'));
    task.reviews = (task.reviews || 0) + 1;
    return send({ content: json({ scores: scores(10), summary: '本人方案与实际文件一致', findings: [] }) });
  }
  assert.ok(!(body.tools || []).some(item => item.function.name === 'request_model_assistance'), 'Explicit selection cannot be silently replaced by auto handoff');
  if (task.kind === 'independent-switch' && results.length === 0) {
    assert.equal(mode, task.mode);
    held.set(task.name, () => send(tool('register_implementation_plan', { fragments: [{ id: task.name, owner: 'mode4', source: original(task), title: '实现和回读', files: [task.file] }] })));
    return;
  }
  if (task.kind === 'independent-switch') {
    assert.equal(mode, task.next);
    assert.match(system, /当前用户选择的唯一实施者是模型5/);
    assert.doesNotMatch(system, /用户选定的模型6作为唯一实施者/);
    if (results.length === 1) return send(tool('write_file', { path: task.file, expected_hash: 'new', content: 'export const verified = true;\n' }));
    if (results.length === 2) return send(tool('read_file', { path: task.file }));
    assert.ok(results.every(item => item.ok === true));
    return send({ content: '所选模型5已实施并回读，等待原负责人复审。' });
  }
  if (task.kind === 'manual-loop' && mode === task.mode && results.length === 5 && !task.released) {
    held.set(task.name, () => { task.released = true; send(read(6)); }); return;
  }
  if (task.kind === 'cancel' && results.length === 6) { held.set(task.name, () => { if (!res.destroyed) send({ content: '不应提交完成' }); }); return; }
  if (task.kind === 'pause' && results.length === 5 && !task.released) { held.set(task.name, () => { task.released = true; send(read(6)); }); return; }
  if (task.kind === 'replay') {
    if (results.length === 0 || results.length === 7) return send(tool('run_command', { command: "Add-Content -LiteralPath 'side-effect.txt' -Value 'once'; Write-Output 'actual-success'" }));
    if (results.length <= 6) return send(read(results.length));
    assert.equal(results.at(-1).loop_replay_blocked, true);
    return send({ content: '重复成功命令已拦截，真实结果保留。' });
  }
  if (task.kind === 'batch') {
    if (!results.length) return send({ tool_calls: [...Array.from({ length: 8 }, () => call('read_file', { path: 'source/ui/main_window_quotes.py', start_line: 100, max_lines: 20 })), call('write_file', { path: 'must-not-exist.js', content: 'unsafe', expected_hash: 'new' })] });
    assert.equal(results.length, 9); assert.ok(results.slice(6).every(item => item.interrupted_for_loop === true));
    return send({ content: '循环批次已中断，未执行后续写入。' });
  }
  if (task.kind === 'stop') return send(read(results.length));
  if (task.kind === 'long' && results.length < 20) return send(tool('read_file', { path: 'source/ui/main_window_quotes.py', start_line: 1 + results.length * 20, max_lines: 20 }));
  if (task.kind === 'ab' && results.length < 6) return send(tool('read_file', { path: results.length % 2 ? 'seed-b.txt' : 'seed-a.txt' }));
  if (['recover', 'manual-loop', 'cancel', 'pause'].includes(task.kind) && results.length < 6) return send(read(results.length));
  assert.equal(mode, task.next || task.mode);
  const ready = task.kind === 'long' ? 20 : ['recover', 'manual-loop', 'ab', 'pause'].includes(task.kind) ? 6 : 0;
  if (results.length === ready) return send(tool('write_file', { path: task.file, expected_hash: 'new', content: 'export const verified = true;\n' }));
  assert.equal(results.at(-1).ok, true);
  return send({ content: '所选模式已实施，实际文件 verified = true。' });
}
async function click(selector) { await wait(() => page.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e||e.disabled)return false;e.click();return true})()`), 'Click ' + selector); }
async function value(selector, text) {
  await page.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e||e.disabled)throw Error('Input unavailable');const p=e instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLTextAreaElement.prototype;Object.getOwnPropertyDescriptor(p,'value').set.call(e,${json(text)});e.dispatchEvent(new Event(e instanceof HTMLSelectElement?'change':'input',{bubbles:true}));})()`);
}
async function reload() { const origin = await page.evaluate('performance.timeOrigin'); await page.command('Page.reload'); await wait(() => page.evaluate(`performance.timeOrigin!==${origin}&&Boolean(document.querySelector('.composer-model-mode'))`), 'Reload'); }
async function check(name, action) { const evidence = await action(); report.checks.push({ name, status: '成功', evidence }); console.log('PASS ' + name); }
async function execute(name, kind = 'normal', mode = 'mode6', next = '') {
  const task = { name, kind, mode, next, file: name + '.js' }; tasks.set(name, task);
  await click('[aria-label="主页"]'); await click('.reference-new-chat');
  await wait(() => page.evaluate('!document.querySelector(".message-list")'), 'New chat');
  await value('.composer-model-mode', mode);
  await value('[aria-label="输入工作内容"]', '[循环验收:' + name + ']请实施代码修改并验证实际结果。');
  await click('[aria-label="发送消息"]');
  if (next || ['pause', 'cancel'].includes(kind)) {
    await wait(() => held.has(name), 'Controlled response boundary');
    if (next) { await value('.composer-model-mode', next); await wait(() => page.evaluate('document.querySelector(".composer-model-mode")?.dataset.pendingMode===' + json(next)), 'Switch queued'); }
    if (kind === 'pause') {
      await click('[aria-label="暂停任务"]'); held.get(name)();
      await wait(() => page.evaluate('Boolean(document.querySelector("[aria-label=恢复任务]"))'), 'Paused');
      await new Promise(resolve => setTimeout(resolve, 200));
      assert.equal(report.requests.filter(item => item.task === name).length, 6);
      await click('[aria-label="恢复任务"]');
    } else if (kind === 'cancel') { await click('[aria-label="停止生成"]'); held.get(name)(); }
    else held.get(name)();
    held.delete(name);
  }
  const state = await wait(() => page.evaluate(`(()=>{const p=document.querySelector('.message-list .message-progress'),s=p?.dataset.state;return ['complete','failed','cancelled'].includes(s)?{state:s,error:document.querySelector('.message-error')?.innerText,recoveries:document.querySelectorAll('[data-operation-name=model_loop_recovery]').length,stops:document.querySelectorAll('[data-operation-name=model_loop_stopped]').length}:null})()`), 'Finished ' + name, 60000);
  assert.equal(state.state, kind === 'stop' ? 'failed' : kind === 'cancel' ? 'cancelled' : 'complete', json(state));
  const requests = report.requests.filter(item => item.task === name);
  if (kind === 'stop') { assert.equal(state.recoveries, 2); assert.equal(state.stops, 1); assert.match(state.error, /恢复2次/); assert.equal(requests.length, 18); }
  else if (['recover', 'manual-loop', 'ab', 'pause', 'replay', 'batch', 'cancel'].includes(kind)) assert.equal(state.recoveries, 1);
  else assert.equal(state.recoveries, 0);
  if (!['stop', 'cancel', 'batch', 'replay'].includes(kind)) assert.match(await fs.readFile(path.join(workspace, task.file), 'utf8'), /verified = true/);
  if (kind === 'batch') assert.equal(await fs.stat(path.join(workspace, 'must-not-exist.js')).catch(() => null), null);
  if (kind === 'replay') assert.equal((await fs.readFile(path.join(workspace, 'side-effect.txt'), 'utf8')).trim().split(/\r?\n/).length, 1);
  if (kind === 'independent-switch') assert.equal(task.reviews, 1);
  return { ...state, requests: requests.length, routes: [...new Set(requests.filter(item => item.stage === 'writer').map(item => item.mode))], reviews: task.reviews || 0 };
}
async function retrySelection(kind) {
  const name = 'current-selection-' + kind, task = { name, kind, mode: 'subagent', next: 'mode6', file: name + '.js' }; tasks.set(name, task);
  await click('[aria-label="主页"]'); await click('.reference-new-chat');
  await wait(() => page.evaluate('!document.querySelector(".message-list")'), 'New retry chat');
  await value('.composer-model-mode', task.mode); await value('[aria-label="输入工作内容"]', '[循环验收:' + name + ']请实施代码修改。'); await click('[aria-label="发送消息"]');
  await wait(() => page.evaluate('document.querySelector(".message-progress")?.dataset.state===' + json(kind === 'retry' ? 'failed' : 'complete')), 'Initial response');
  await value('.composer-model-mode', task.next); task.regenerated = true;
  await click(kind === 'retry' ? '.retry-message' : '[aria-label="重新生成此回答"]');
  if (kind === 'regenerate') await click('.message-revision-dialog .primary-button');
  await wait(() => report.requests.some(item => item.task === name && item.mode === task.next), 'Current selection used for revision');
  await wait(() => page.evaluate('document.querySelector(".message-progress")?.dataset.state==="complete"'), 'Revision complete');
  const text = await fs.readFile(path.join(workspace, task.file), 'utf8');
  assert.match(text, kind === 'retry' ? /verified = true/ : /mode6/);
  const chat = await wait(async () => {
    const chats = JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8')).conversations;
    const saved = chats.find(item => item.messages.some(message => message.content?.includes('[循环验收:' + name + ']')));
    return saved?.messages.at(-1)?.modelMode === task.next ? saved : null;
  }, 'Revision persistence');
  assert.equal(chat.messages.at(-1).modelMode, task.next);
  if (kind === 'regenerate') assert.ok(chat.revisions?.some(version => version.messages.some(message => message.modelMode === task.mode)), 'Original conversation version preserved');
  return { originalMode: task.mode, currentMode: task.next, actualFile: true, routes: report.requests.filter(item => item.task === name).map(item => item.mode) };
}
async function main() {
  try {
    await fs.mkdir(path.join(workspace, 'source/ui'), { recursive: true }); await fs.mkdir(profile, { recursive: true }); await fs.mkdir(home, { recursive: true });
    await fs.writeFile(path.join(workspace, 'source/ui/main_window_quotes.py'), Array.from({ length: 500 }, (_, i) => '# actual source line ' + i).join('\n'));
    for (const name of ['a', 'b']) await fs.writeFile(path.join(workspace, 'seed-' + name + '.txt'), 'actual ' + name);
    await fs.writeFile(path.join(workspace, 'package.json'), json({ type: 'module' }));
    await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: workspace, projects: [{ id: 'loop-project', name: '循环恢复验收', path: workspace }], activeProjectId: 'loop-project', preferences: { contextAccess: 'full', browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'never', fontSize: 16 } }));
    await fs.writeFile(path.join(home, 'codex-settings.json'), json({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, networkDomains: ['*'], workspaceDependencies: false }));
    server = http.createServer((req, res) => model(req, res).catch(error => { console.error('Fixture:', error.message); if (!res.headersSent) res.writeHead(500); res.end('{}'); }));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); endpoint = 'http://127.0.0.1:' + server.address().port;
    const port = await freePort();
    app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--scodex-profile=' + profile, '--disable-gpu'], { cwd: path.dirname(executable), windowsHide: true, env: { ...process.env, SCODEX_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
    app.stdout.resume(); app.stderr.resume();
    const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(res => res.json())).find(item => item.type === 'page' && item.url.includes('index.html')), 'Actual EXE');
    socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); }); page = connect(socket);
    await wait(() => page.evaluate('Boolean(window.scodex&&document.querySelector(".app-shell"))'), 'App ready');
    assert.equal(await page.evaluate('window.scodex.getAppState().then(s=>s.version)'), report.version);
    report.exeSha256 = crypto.createHash('sha256').update(await fs.readFile(executable)).digest('hex');
    report.asarSha256 = crypto.createHash('sha256').update(await fs.readFile(path.join(path.dirname(executable), 'resources/app.asar'))).digest('hex');
    config = { name: '六模式循环验收', toolProtocol: 'native', retryLimit: 0, advisorEnabled: false, autoHandoffEnabled: true, modelCapabilityLevels: Object.fromEntries(MODEL_MODES.map((mode, i) => [mode.id, i < 3 ? 1 : 3])) };
    for (const mode of MODEL_MODES) {
      config[modeField(mode.id, 'baseUrl')] = endpoint + '/' + mode.id + '/v1';
      config[modeField(mode.id, 'models')] = [mode.id + '-fixture']; config[modeField(mode.id, 'model')] = mode.id + '-fixture';
      config[modeField(mode.id, 'independentEnabled')] = false;
      config[mode.id === 'main' ? 'apiKey' : mode.id + 'ApiKey'] = keys[mode.id];
    }
    await page.evaluate('window.scodex.saveModelConnection(' + json(config) + ')'); await reload();
    if (retryOnly) {
      if (process.env.SCODEX_LOOP_SCOPE !== 'regenerate') await check('手动重试采用当前选择，替换旧消息实施通道', () => retrySelection('retry'));
      await check('重新生成采用当前选择并实际更新文件', () => retrySelection('regenerate'));
    } else {
    for (const mode of minimal ? [MODEL_MODES[3]] : MODEL_MODES) await check(mode.label + '选择即实施，不受自动接力配置覆盖', () => execute('route-' + mode.id, 'normal', mode.id));
    await check('截图同类重复读取自动中断，同模式恢复后实际写入', () => execute('same-read', 'recover'));
    if (!minimal) {
      await check('A/B短周期循环自动恢复', () => execute('ab-cycle', 'ab', 'advisor'));
      await check('正常长任务分页20次不误拦', () => execute('long-pages', 'long'));
      await check('恢复不重复已成功命令，真实副作用只有一次', () => execute('replay-command', 'replay'));
      await check('循环批次中断，剩余读写未执行且结果成对', () => execute('batch', 'batch'));
      await check('暂停优先于待恢复动作，恢复后接续', () => execute('pause', 'pause'));
      await check('用户停止优先于自动恢复，无后续文件写入', () => execute('cancel', 'cancel'));
      await check('运行中手动改选模型5，循环恢复由新模式接续', () => execute('manual-loop', 'manual-loop', 'mode6', 'mode5'));
    }
    await check('连续循环最多恢复两次，明确停止并保留结果', () => execute('bounded-stop', 'stop'));
    if (!minimal) {
      config.mode6ToolProtocol = 'json';
      await page.evaluate('window.scodex.saveModelConnection(' + json(config) + ')'); await reload();
      await check('通用JSON通道具有相同自动恢复能力', () => execute('json-recover', 'recover'));
      config.mode6ToolProtocol = 'native';
    }
    for (const mode of MODEL_MODES) config[modeField(mode.id, 'independentEnabled')] = true;
    await page.evaluate('window.scodex.saveModelConnection(' + json(config) + ')'); await reload();
    await check('独立流程切换实施者后提示与通道一致，仍仅原负责人复审', () => execute('independent-switch', 'independent-switch', 'mode6', 'mode5'));
    }
    const capture = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    await fs.writeFile(path.join(output, 'final-ui.png'), Buffer.from(capture.data, 'base64'));
    report.screenshot = path.join(output, 'final-ui.png'); report.status = '成功';
  } finally {
    for (const release of held.values()) release();
    if (page && app?.exitCode === null) { await page.evaluate('window.scodex.quitApp()').catch(() => {}); await wait(() => app.exitCode !== null, 'Actual EXE exited'); }
    socket?.close(); server?.closeAllConnections(); if (server?.listening) await new Promise(resolve => server.close(resolve));
    report.processExited = !app || app.exitCode !== null;
    if (report.status === '成功') { await fs.rm(fixture, { recursive: true }); report.cleanup = { fixture, status: '成功' }; }
    report.finishedAt = new Date().toISOString(); await fs.writeFile(path.join(output, 'actual-ui.json'), json(report, null, 2) + '\n');
  }
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
