'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const http = require('node:http');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');
const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');
const { ARCHITECTURE_NAMES, TASK_NAMES } = require('../electron/architecture-routing.cjs');

const [, , application, output, fixtureRoot] = process.argv;
assert.ok(application && output && fixtureRoot, 'Usage: node tests/execution-settings-ui.cjs <Scodex.exe> <new report.json> <existing fixture parent>');
const executable = path.resolve(application);
const reportPath = path.resolve(output);
const json = JSON.stringify;
const version = require('../package.json').version;
const answer = '测试回复正文。';
const summary = '独立的可展示摘要。';
const staleText = '待撤回的临时正文。';
const stoppedText = '停止前保留的正文。';
const file = 'one-write.txt';
const write = { command: "Add-Content -LiteralPath 'one-write.txt' -Value 'one'", cwd: '.', timeout_ms: 10000 };
const read = { command: "Get-Content -LiteralPath 'one-write.txt'", cwd: '.', timeout_ms: 10000 };
const outputs = [{ type: 'reasoning', id: 'rs_fixture', summary: [{ type: 'summary_text', text: summary }] },
  { type: 'message', id: 'msg_fixture', role: 'assistant', content: [{ type: 'output_text', text: answer }] }];
const calls = [], closed = [], fixtureErrors = [];
const credential = Object.fromEntries(MODEL_MODES.map(({ id }) => [id, randomUUID()]));
const report = { version, application: executable, checks: [], status: 'failed' };
const priorMatrixPath = process.env.SCODEX_EXECUTION_VERIFIED_MATRIX;
const priorRoutePaths = (process.env.SCODEX_EXECUTION_VERIFIED_ROUTES || '').split(path.delimiter).filter(Boolean);
let scenario = '', finalSwitch = false, windowHandle, socket, page;

function complete(res, model, items = outputs) {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
  if (items === outputs) {
    for (const delta of [summary.slice(0, 4), summary.slice(4)]) {
      res.write('data: ' + json({ type: 'response.reasoning_summary_text.delta', output_index: 0, summary_index: 0, delta }) + '\n\n');
    }
    res.write('data: ' + json({ type: 'response.output_text.delta', delta: answer }) + '\n\n');
  }
  res.end('data: ' + json({ type: 'response.completed', response: { status: 'completed', model, output: items } }) + '\n\n');
}

const toolItem = (name, args, index) => ({ type: 'function_call', name, call_id: 'call_fixture_' + index, arguments: json(args) });

async function serve(req, res) {
  const match = /^\/(\w+)\/v1\/responses$/.exec(req.url);
  assert.ok(match, req.url);
  const mode = match[1];
  assert.ok(req.headers.authorization === 'Bearer ' + credential[mode], 'Configured credential and route disagree');
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  assert.equal(body.model, mode + '-fixture');
  const request = { mode, scenario, verbosity: body.text?.verbosity, summary: body.reasoning?.summary };
  calls.push(request);
  if (scenario.startsWith('route-')) Object.assign(request, { path: req.url, model: body.model, toolCount: body.tools?.length || 0 });
  if (scenario === 'route-error') {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(json({ error: { message: 'ROUTING_FIXTURE_SERVICE_REFUSED' } }));
    return;
  }
  if (scenario === 'route-hold') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + json({ type: 'response.output_text.delta', delta: stoppedText }) + '\n\n');
    res.on('close', () => closed.push('route-hold:' + mode));
    return;
  }
  if (scenario === 'compat' && (request.verbosity || request.summary)) {
    const param = request.verbosity ? 'text.verbosity' : 'reasoning.summary';
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(json({ error: { param, message: 'Unsupported parameter: ' + param } }));
    return;
  }
  if (scenario === 'compat') assert.match(body.instructions, /较完整的解释/);
  if (scenario === 'switch') {
    const results = body.input.filter(item => item.type === 'function_call_output').map(item => JSON.parse(item.output));
    request.resultCount = results.length;
    request.replayProtected = results.some(result => result.loop_replay_blocked);
    assert.ok(body.tools.some(tool => tool.name === 'run_command'));
    if (!results.length) return complete(res, body.model, [toolItem('run_command', write, 1)]);
    assert.equal(results[0].ok, true);
    if (mode === 'mode4' && results.length === 1) return complete(res, body.model, [toolItem('run_command', write, 2)]);
    if (!finalSwitch) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: ' + json({ type: 'response.output_text.delta', delta: staleText }) + '\n\n');
      res.on('close', () => closed.push(mode));
      return;
    }
    if (results.length < 3) return complete(res, body.model, [toolItem('run_command', read, 3)]);
    assert.ok(results.some(result => result.loop_replay_blocked));
  }
  complete(res, body.model);
}

async function click(selector, label = '') {
  await wait(() => page.evaluate('(()=>{const e=[...document.querySelectorAll(' + json(selector) + ')].find(x=>x.getBoundingClientRect().width&&(!'
    + json(label) + '||x.textContent.trim()===' + json(label) + '));if(!e||e.disabled)return false;e.click();return true})()'), label || selector);
}

async function choose(selector, value) {
  const openedOptions = !await page.evaluate('document.querySelector(' + json(selector) + ')?.checkVisibility()');
  if (openedOptions) await click('.composer-execution-options > summary');
  await wait(() => page.evaluate('(()=>{const e=document.querySelector(' + json(selector) + ');if(!e||e.disabled)return false;'
    + 'const p=e instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLTextAreaElement.prototype;Object.getOwnPropertyDescriptor(p,"value").set.call(e,'
    + json(value) + ');e.dispatchEvent(new Event(e instanceof HTMLSelectElement?"change":"input",{bubbles:true}));return true;})()'), selector);
  if (openedOptions) await click('.composer-execution-options > summary');
}

const modelControl = '[aria-label="选择执行模型"]';
const routeControl = '[aria-label="执行路线"]';

async function openSettings() {
  await click('[aria-label="设置"]');
  await click('.settings-category', '配置');
}

async function preferences(verbosity, reasoningSummary) {
  await openSettings();
  await choose('[aria-label="输出详细程度"]', verbosity);
  await wait(() => page.evaluate('window.scodex.getAppState().then(s=>s.agentSettings.outputDetail===' + json(verbosity) + ')'), 'Saved output detail');
  await choose('[aria-label="推理摘要"]', reasoningSummary);
  await wait(() => page.evaluate('window.scodex.getAppState().then(s=>s.agentSettings.reasoningSummary===' + json(reasoningSummary) + ')'), 'Saved reasoning summary');
  await click('[aria-label="主页"]');
}

async function startChat(mode, route) {
  await click('.reference-new-chat');
  await choose(modelControl, mode);
  await choose(routeControl, route);
}

async function send(text) {
  const offset = await page.evaluate('window.__events.length');
  await choose('[aria-label="输入工作内容"]', text);
  await click('[aria-label="发送消息"]');
  return offset;
}

async function finished(offset, outcome = 'complete') {
  const end = await wait(() => page.evaluate('window.__events.slice(' + offset + ').find(event=>event.type==="turn/completed")'), 'Completed turn');
  assert.equal(end.outcome, outcome, end.message);
  if (outcome === 'complete') {
    assert.ok(end.text.includes(answer), end.text);
    assert.ok(!end.text.includes(summary) && !end.text.includes(staleText));
  }
  return end;
}

async function start(profile, home, fixture) {
  const port = await freePort();
  windowHandle = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--scodex-profile=' + profile, '--disable-gpu'], {
    env: { ...process.env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'),
      SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') },
    cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore',
  });
  const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(res => res.json()))
    .find(item => item.type === 'page' && item.url.includes('index.html')), 'Packaged renderer');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, 'open');
  page = connect(socket);
  await ready();
}

async function ready() {
  await wait(() => page.evaluate('Boolean(window.scodex && document.querySelector(".reference-new-chat"))'), 'Workbench ready');
  assert.equal(await page.evaluate('window.scodex.getAppState().then(s=>s.version)'), version);
  await page.evaluate('window.__events=[];window.scodex.onChatItemEvent(event=>window.__events.push(event));true');
}

async function close() {
  if (!windowHandle || windowHandle.exitCode !== null) return;
  try {
    await page?.evaluate('void window.scodex.quitApp().catch(()=>{})').catch(() => {});
    await wait(() => windowHandle.exitCode !== null, 'Test application exit', 15_000);
    assert.equal(windowHandle.exitCode, 0);
  } finally {
    if (windowHandle.exitCode === null) { windowHandle.kill(); await once(windowHandle, 'exit'); }
    socket?.close();
  }
}

async function run() {
  await assert.rejects(fs.access(reportPath), { code: 'ENOENT' });
  const fixture = await fs.mkdtemp(path.join(path.resolve(fixtureRoot), 'scodex-execution-ui-'));
  report.fixture = fixture;
  const [profile, home, workspace] = ['profile', 'home', 'workspace'].map(name => path.join(fixture, name));
  const server = http.createServer((req, res) => serve(req, res).catch(error => {
    fixtureErrors.push(error.message);
    if (res.headersSent) res.destroy(); else { res.writeHead(500); res.end('{}'); }
  }));
  try {
    for (const dir of [profile, home, workspace, path.join(fixture, 'reference'), path.join(fixture, 'agents')]) await fs.mkdir(dir);
    await fs.writeFile(path.join(home, 'codex-settings.json'), json({ workspaceDependencies: false, sandboxMode: 'workspace-write' }), { flag: 'wx' });
    await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: workspace,
      projects: [{ id: 'routes', name: '执行设置验收', path: workspace }], activeProjectId: 'routes',
      preferences: { contextAccess: 'full', closeConfirmation: 'never', trayEnabled: false, browserPanelOpen: false } }), { flag: 'wx' });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    report.exeSha256 = createHash('sha256').update(await fs.readFile(executable)).digest('hex');
    await start(profile, home, fixture);
    const config = { name: '执行设置回环验收', retryLimit: 0, multiModelEnabled: false };
    const types = ['app-server', 'current', 'app-server', 'encoder-decoder', 'decoder-only', 'current'];
    config.modelArchitectures = {};
    for (const [index, { id }] of MODEL_MODES.entries()) {
      const model = id + '-fixture';
      const baseUrl = 'http://127.0.0.1:' + server.address().port + '/' + id + '/v1';
      for (const [name, value] of Object.entries({ model, baseUrl, models: [model], routeEnabled: true, apiProtocol: 'responses', toolProtocol: 'native' })) {
        config[modeField(id, name)] = value;
      }
      config[id === 'main' ? 'apiKey' : id + 'ApiKey'] = credential[id];
      if (types[index] !== 'current') config.modelArchitectures[id] = { type: types[index], model, baseUrl };
    }
    await page.evaluate('window.scodex.saveModelConnection(' + json(config) + ').then(()=>true)');
    const origin = await page.evaluate('performance.timeOrigin');
    await page.command('Page.reload');
    await wait(() => page.evaluate('performance.timeOrigin!==' + origin), 'Reload configured connections');
    await ready();
    await preferences('low', 'concise');
    if (priorMatrixPath) {
      const prior = JSON.parse(await fs.readFile(priorMatrixPath, 'utf8'));
      assert.equal(prior.version, version);
      assert.equal(prior.exeSha256, report.exeSha256);
      assert.deepEqual(prior.fixtureErrors, []);
      const matrix = MODEL_MODES.flatMap(({ id }) => Object.keys(ARCHITECTURE_NAMES).map(route =>
        ({ mode: id, route, verbosity: 'low', summary: 'concise' })));
      assert.deepEqual(prior.checks.slice(0, matrix.length), matrix);
      report.reusedMatrix = { report: path.resolve(priorMatrixPath), checks: matrix.length };
    }
    for (const { id } of priorMatrixPath ? [] : MODEL_MODES) {
      for (const route of Object.keys(ARCHITECTURE_NAMES)) {
        await startChat(id, route);
        scenario = 'matrix';
        const before = calls.length;
        const cursor = await send('说明季节变化。');
        const end = await finished(cursor);
        assert.equal(calls.length, before + 1);
        assert.deepEqual(calls.at(-1), { mode: id, scenario, verbosity: 'low', summary: 'concise' });
        const observed = await page.evaluate('window.__events.slice(' + cursor + ').find(e=>e.type==="executor-changed")');
        assert.equal(observed.architecture, route);
        assert.equal(observed.requestId, end.requestId);
        assert.match(await page.evaluate('document.querySelector(".message-reasoning-summary")?.textContent'), /独立的可展示摘要/);
        report.checks.push({ mode: id, route, verbosity: 'low', summary: 'concise' });
      }
    }
    const priorRoutes = [];
    if (priorRoutePaths.length) report.reusedRoutes = [];
    for (const priorRoutePath of priorRoutePaths) {
      const prior = JSON.parse(await fs.readFile(priorRoutePath, 'utf8'));
      assert.equal(prior.version, version);
      assert.equal(prior.exeSha256, report.exeSha256);
      assert.deepEqual(prior.fixtureErrors, []);
      const reused = { report: path.resolve(priorRoutePath), checks: [] };
      priorRoutes.push({ checks: prior.checks, reused });
      report.reusedRoutes.push(reused);
    }
    const reuseRoute = expected => {
      const comparable = JSON.parse(json(expected));
      const prior = priorRoutes.find(({ checks }) => checks.some(check => isDeepStrictEqual(check, comparable)));
      if (!prior) return false;
      prior.reused.checks.push(comparable);
      return true;
    };
    const expectRoute = async ({ prompt, base = 'main', mode, task, tag, fallback, noTools = false, route = 'auto' }) => {
      scenario = 'route-' + (task || 'manual');
      const expected = { scenario, route, task, model: mode + '-fixture', tag, path: '/' + mode + '/v1/responses', ...(noTools && { toolCount: 0 }) };
      // Reuse only an exact completed assertion record from this candidate.
      if (reuseRoute(expected)) return;
      await startChat(base, route);
      const before = calls.length;
      const cursor = await send(prompt);
      const end = await finished(cursor);
      const events = await page.evaluate('window.__events.slice(' + cursor + ')');
      const executor = events.find(event => event.type === 'executor-changed');
      assert.equal(executor?.requestId, end.requestId);
      assert.equal(executor.model, mode + '-fixture');
      assert.equal(executor.architecture, tag);
      assert.equal(executor.routingTask, task);
      assert.equal(calls.length, before + 1);
      assert.equal(calls.at(-1).path, '/' + mode + '/v1/responses');
      assert.equal(calls.at(-1).model, executor.model);
      if (noTools) assert.equal(calls.at(-1).toolCount, 0);
      const choice = events.find(event => event.type === 'item/completed' && event.item?.operation?.name === 'architecture_route')?.item.operation;
      if (task) {
        assert.equal(choice?.title, '自动选路结果');
        assert.ok(choice.detail.includes(TASK_NAMES[task]) && choice.detail.includes(executor.model));
        if (fallback) assert.ok(choice.detail.includes(fallback), choice.detail);
        await wait(() => page.evaluate('document.body.innerText.includes("自动选路结果")'), 'Routing result rendered');
      } else assert.equal(choice, undefined);
      assert.equal(await page.evaluate('document.querySelector(' + json(routeControl) + ').value'), route);
      assert.equal(await page.evaluate('document.querySelector(' + json(modelControl) + ').value'), base);
      report.checks.push({ scenario, route, task, model: executor.model, tag, path: calls.at(-1).path, ...(noTools && { toolCount: 0 }) });
    };
    await expectRoute({ prompt: '请翻译下面的文字：\n请修复程序，执行修改并更新项目。', mode: 'mode4', task: 'text', tag: 'encoder-decoder', noTools: true });
    await expectRoute({ prompt: '解释这个 JavaScript 函数的行为。', mode: 'mode5', task: 'code', tag: 'decoder-only' });
    await expectRoute({ prompt: '分析这组数据：上月销量 12，本月销量 18。', base: 'mode4', mode: 'main', task: 'office', tag: 'app-server' });
    await expectRoute({ prompt: '说明季节变化。', base: 'mode4', mode: 'main', task: 'general', tag: 'app-server' });
    await expectRoute({ prompt: '请翻译下面的文字：Hello.', mode: 'main', tag: 'app-server', route: 'configured', noTools: true });

    const saveRouteAvailability = async enabled => {
      await page.evaluate('window.scodex.saveModelConnection(' + json({ ...config, mode4RouteEnabled: enabled }) + ').then(()=>true)');
      const origin = await page.evaluate('performance.timeOrigin');
      await page.command('Page.reload');
      await wait(() => page.evaluate('performance.timeOrigin!==' + origin), 'Reload route availability');
      await ready();
    };
    await saveRouteAvailability(false);
    await expectRoute({ prompt: 'Summarize this text: This is a test.', mode: 'main', task: 'text', tag: 'app-server', noTools: true, fallback: '使用通用或默认配置' });
    await saveRouteAvailability(true);

    scenario = 'route-error';
    const expectedError = { scenario, path: '/mode4/v1/responses', outcome: 'error', alternateServiceRequests: 0 };
    if (!reuseRoute(expectedError)) {
      await startChat('main', 'auto');
      const failed = await finished(await send('请翻译下面的文字：A sample service refusal.'), 'error');
      assert.match(failed.message, /ROUTING_FIXTURE_SERVICE_REFUSED|400/);
      assert.deepEqual(calls.filter(item => item.scenario === scenario).map(item => item.path), [expectedError.path]);
      report.checks.push(expectedError);
    }

    await startChat('main', 'auto');
    scenario = 'route-hold';
    let cursor = await send('请翻译下面的文字：Resume the existing stream.');
    await wait(() => page.evaluate('document.querySelector(".executor-switch-status")?.textContent.includes("mode4-fixture")'
      + '&&document.querySelector(".executor-switch-status")?.textContent.includes("自动选路：翻译与摘要")'), 'Live routing result');
    await wait(() => page.evaluate('document.querySelector(".assistant-message")?.innerText.includes(' + json(stoppedText) + ')'), 'First fixture stream delivered');
    const started = await page.evaluate('window.__events.slice(' + cursor + ').find(event=>event.type==="executor-changed")');
    assert.ok(started?.requestId);
    await click('[aria-label="停止生成"]');
    const stopped = await finished(cursor, 'cancelled');
    assert.equal(stopped.requestId, started.requestId);
    await wait(() => closed.includes('route-hold:mode4'), 'Stopped route stream closed');
    await choose(modelControl, 'advisor');
    await choose(routeControl, 'auto');
    await wait(() => page.evaluate('document.querySelector(' + json(modelControl) + ')?.value==="advisor"'), 'New default model selected after stop');
    scenario = 'route-resume';
    const resumed = await finished(await send('继续'));
    assert.equal(resumed.requestId, started.requestId);
    assert.equal(resumed.text.split(stoppedText).length - 1, 1, resumed.text);
    assert.ok(resumed.text.indexOf(stoppedText) < resumed.text.indexOf(answer), resumed.text);
    await wait(() => page.evaluate('Array.from(document.querySelectorAll(".assistant-message"), el=>el.innerText).join("\\n").includes(' + json(answer) + ')'), 'Resumed answer rendered');
    const visible = await page.evaluate('Array.from(document.querySelectorAll(".assistant-message"), el=>el.innerText).join("\\n")');
    assert.equal(visible.split(stoppedText).length - 1, 1, visible);
    assert.deepEqual(calls.filter(item => item.scenario === scenario).map(({ path, model }) => ({ path, model })),
      [{ path: '/mode4/v1/responses', model: 'mode4-fixture' }]);
    report.checks.push({ scenario, path: '/mode4/v1/responses', originalRequestId: started.requestId,
      defaultModeAfterStop: 'advisor', retainedPrefixCount: 1, visibleAnswer: true });

    await preferences('default', 'none');
    await startChat('main', 'app-server');
    scenario = 'defaults';
    cursor = await send('解释雨的形成。');
    await finished(cursor);
    assert.equal(calls.at(-1).verbosity, undefined);
    assert.equal(calls.at(-1).summary, undefined);
    assert.equal(await page.evaluate('Boolean(document.querySelector(".message-reasoning-summary"))'), false);
    report.checks.push('default verbosity and disabled summary');

    await preferences('high', 'detailed');
    await startChat('main', 'app-server');
    scenario = 'compat';
    const beforeFallback = calls.length;
    await finished(await send('解释云的形成。'));
    assert.deepEqual(calls.slice(beforeFallback).map(item => [item.verbosity, item.summary]),
      [['high', 'detailed'], [undefined, 'detailed'], [undefined, undefined]]);
    report.checks.push('independent HTTP rejection and compatibility');

    await openSettings();
    await click('.permission-preset-buttons button', '完全访问');
    await wait(() => page.evaluate('window.scodex.getAppState().then(s=>s.permissionPolicy.sandboxMode==="danger-full-access"&&s.permissionPolicy.approvalPolicy==="never")'), 'Full access saved');
    await click('[aria-label="主页"]');
    await startChat('main', 'app-server');
    scenario = 'switch';
    const switchStart = calls.length;
    cursor = await send('请实施文件修改。运行命令向 one-write.txt 追加一行，再读取核对。');
    await wait(() => calls.slice(switchStart).some(item => item.resultCount === 1), 'First model received real tool result');
    await click('[aria-label="暂停任务"]');
    await choose(modelControl, 'subagent');
    await wait(() => page.evaluate('document.querySelector(' + json(modelControl) + ')?.value==="subagent"'), 'First pending choice saved');
    await choose(modelControl, 'mode4');
    await wait(() => page.evaluate('document.querySelector(' + json(modelControl) + ')?.value==="mode4"'), 'Latest pending choice saved');
    assert.ok(calls.slice(switchStart).every(item => item.mode === 'main'));
    await click('[aria-label="恢复任务"]');
    await wait(() => calls.slice(switchStart).some(item => item.mode === 'mode4' && item.replayProtected), 'Second model received replay protection');
    finalSwitch = true;
    await choose(routeControl, 'encoder-decoder');
    const end = await finished(cursor);
    const sameTurn = await page.evaluate('window.__events.slice(' + cursor + ').filter(e=>e.type==="executor-changed").map(e=>[e.requestId,e.modelMode,e.architecture])');
    assert.deepEqual(sameTurn, [[end.requestId, 'main', 'app-server'], [end.requestId, 'mode4', 'app-server'], [end.requestId, 'mode4', 'encoder-decoder']]);
    assert.deepEqual((await fs.readFile(path.join(workspace, file), 'utf8')).trim().split(/\r?\n/), ['one']);
    assert.ok(closed.includes('main') && closed.includes('mode4'));
    report.checks.push('pause, latest selected executor, in-flight architecture switch, one command side effect');

    await close();
    await start(profile, home, fixture);
    await wait(() => page.evaluate('document.querySelector(' + json(routeControl) + ')?.value==="encoder-decoder"'
      + '&&document.querySelector(' + json(modelControl) + ')?.value==="mode4"'), 'Manual model and route reopen');
    assert.match(await page.evaluate('document.querySelector(".message-reasoning-summary")?.textContent'), /独立的可展示摘要/);
    const state = await page.evaluate('window.scodex.getAppState().then(s=>({detail:s.agentSettings.outputDetail,summary:s.agentSettings.reasoningSummary,sandbox:s.permissionPolicy.sandboxMode}))');
    assert.deepEqual(state, { detail: 'high', summary: 'detailed', sandbox: 'danger-full-access' });
    report.checks.push('persisted output preferences, summary, model, route and permission');
    assert.deepEqual(fixtureErrors, []);
    report.status = 'passed';
  } finally {
    await close();
    server.closeAllConnections();
    server.close();
    report.fixtureErrors = fixtureErrors;
    report.requests = calls;
    await fs.writeFile(reportPath, json(report) + '\n', { flag: 'wx' });
  }
}

run().then(() => process.stdout.write('Execution settings passed: ' + report.checks.length + '\n'))
  .catch(error => { console.error(error); process.exitCode = 1; });
