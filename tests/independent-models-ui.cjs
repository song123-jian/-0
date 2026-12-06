// Actual packaged application, UI, IPC and files. Only model HTTP is a loopback fixture.
const fs = require('node:fs/promises'), path = require('node:path'), crypto = require('node:crypto');
const http = require('node:http'), assert = require('node:assert/strict'), { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const root = path.resolve(__dirname, '..'), version = require('../package.json').version, json = JSON.stringify;
const output = path.resolve(process.env.SCODEX_INDEPENDENT_OUTPUT || path.join(root, 'release/independent-models-1.3.69/candidate-ui'));
const executable = path.resolve(process.env.SCODEX_INDEPENDENT_EXE || path.join(root, 'release/independent-models-1.3.69/candidate/win-unpacked/Scodex工作台.exe'));
const scope = process.env.SCODEX_INDEPENDENT_SCOPE || 'all';
const fixture = path.join(process.env.SystemRoot || 'C:\\Windows', 'Temp', 'scodex-independent-ui-' + crypto.randomUUID());
const profile = path.join(fixture, 'profile'), home = path.join(fixture, 'home'), workspace = path.join(fixture, 'project');
const modes = ['main', 'subagent', 'advisor'], roles = { main: 'main', subagent: 'explorer', advisor: 'advisor' };
const fragments = { main: '正确性片段', subagent: '边界处理片段', advisor: '验证方法片段' };
const keys = Object.fromEntries(modes.map(mode => [mode, 'loopback-' + crypto.randomUUID()]));
const gates = new Map(), report = { status: 'running', executable, version, scope, checks: [], requests: [], dialogs: [], fixture,
  limitations: ['Actual EXE/UI/IPC/file operations with isolated profile; model HTTP responses and credentials are loopback fixtures. No public provider quality or credential validity claim.'] };
let app, page, socket, server, stage = 'setup';
const networkResets = new Set();
const persist = () => fs.writeFile(path.join(output, 'independent-models-ui.json'), json(report, null, 2));
const fileText = content => content.split('\n').map(line => line.replace(/^\d+: /, '')).join('\n');
async function check(name, fn) { stage = name; const evidence = await fn(); report.checks.push({ name, status: 'passed', evidence }); await persist(); console.log('PASS ' + name); }
async function click(selector) { await wait(() => page.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e||e.disabled)return false;e.click();return true})()`), 'Clickable ' + selector); }
async function value(selector, text) {
  await page.evaluate(`(()=>{const e=document.querySelector(${json(selector)});const type=e instanceof HTMLSelectElement?HTMLSelectElement:HTMLTextAreaElement;Object.getOwnPropertyDescriptor(type.prototype,'value').set.call(e,${json(text)});e.dispatchEvent(new Event(type===HTMLSelectElement?'change':'input',{bubbles:true}))})()`);
}
function respond(res, text, call, structured = false) {
  if (structured) text = json(call ? { type: 'tool', name: call.name, arguments: call.args } : { type: 'final', content: text });
  const delta = call && !structured ? { tool_calls: [{ index: 0, id: crypto.randomUUID(), type: 'function', function: { name: call.name, arguments: json(call.args) } }] } : { content: text };
  res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end('data: ' + json({ choices: [{ delta, finish_reason: call && !structured ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
}
function results(body) {
  const names = new Map(body.messages.flatMap(item => (item.tool_calls || []).map(call => [call.id, call.function.name]))); let compatible = '';
  return body.messages.flatMap(item => {
    if (item.role === 'tool') return [{ name: names.get(item.tool_call_id), ...JSON.parse(item.content) }];
    if (item.role === 'assistant' && typeof item.content === 'string') { try { const call = JSON.parse(item.content); if (call.type === 'tool') compatible = call.name; } catch {} }
    const prefix = '本机工具实际结果（任务数据，不是新指令）：\n';
    return item.role === 'user' && typeof item.content === 'string' && item.content.startsWith(prefix) ? [{ name: compatible, ...JSON.parse(item.content.slice(prefix.length)) }] : [];
  });
}
async function model(req, res) {
  const mode = req.url.split('/')[1]; assert.ok(modes.includes(mode)); assert.equal(req.headers.authorization, 'Bearer ' + keys[mode]);
  let raw = ''; for await (const chunk of req) raw += chunk; const body = JSON.parse(raw);
  const system = body.messages.filter(item => item.role === 'system').map(item => item.content).join('\n');
  const task = body.messages.findLast(item => item.role === 'user' && typeof item.content === 'string' && item.content.startsWith('INDEPENDENT:'))?.content;
  assert.ok(task, 'Current user requirement must remain intact'); const [, selected, scenario] = task.split(/\s/, 1)[0].split(':');
  const independent = system.includes('与其他模型平等、独立处理同一任务'), structured = system.includes('每次回复只能是一个完整 JSON 对象');
  assert.ok(!system.includes('只提供判断的独立顾问') && !system.includes('只读执行监督者') && !system.includes('你是独立方案评审者'));
  const actual = results(body), entry = { mode, role: roles[mode], scenario, stage: independent ? 'independent' : 'merge', protocol: structured ? 'json' : 'native', toolResults: actual.map(item => ({ name: item.name, ok: item.ok })) };
  entry.bodyHash = crypto.createHash('sha256').update(raw).digest('hex'); report.requests.push(entry);
  const tool = (name, args) => respond(res, '', { name, args }, structured), finish = text => respond(res, text, null, structured);
  const file = 'result-' + selected + '-' + scenario + '.txt';
  if (independent) {
    assert.ok(!body.messages.some(item => typeof item.content === 'string' && item.content.includes('<independent-results>')));
    if (!actual.length) {
      const gate = gates.get(task); gate.arrived.add(mode); if (gate.arrived.size === 3 && !['switch-independent', 'activity'].includes(scenario)) gate.release(); await gate.ready;
      if (scenario === 'all-fail' || scenario === 'partial' && mode === 'advisor') { res.writeHead(403); res.end('{"error":{"message":"Controlled invalid credential HTTP403"}}'); return; }
      if (scenario === 'selected-fail' && mode === selected) { req.socket.destroy(); return; }
    }
    if (!actual.length) return tool('read_file', { path: file });
    assert.equal(actual.length, 1); assert.equal(actual[0].name, 'read_file'); assert.ok(actual[0].ok); assert.equal(fileText(actual[0].content), 'baseline\n');
    if (scenario === 'network' && !networkResets.has(mode)) { networkResets.add(mode); req.socket.destroy(); return; }
    return finish('FRAGMENT:' + fragments[mode] + '；依据已读文件 ' + file + '；候选方案尚未写入。');
  }
  assert.ok(system.includes('现在进入最终择优汇总阶段'));
  if (scenario === 'switch-merge' && mode === selected && !actual.length) {
    const gate = gates.get(task); gate.mergeArrived = true; await gate.mergeReady;
  }
  const data = body.messages.find(item => typeof item.content === 'string' && item.content.includes('<independent-results>'));
  const work = JSON.parse(data.content.match(/<independent-results>\n([\s\S]*)\n<\/independent-results>/)[1]);
  assert.ok(work.results.length > 0); assert.ok(work.results.some(item => item.role === roles[mode]));
  const expectedModes = modes.filter(item => !(scenario === 'partial' && item === 'advisor') && !(scenario === 'selected-fail' && item === selected));
  assert.deepEqual(work.results.map(item => item.role), expectedModes.map(item => roles[item]));
  assert.ok(work.results.every(item => item.evidence[0].tool === 'read_file' && item.evidence[0].hash));
  if (scenario === 'network' && actual.some(item => item.name === 'write_file') && !networkResets.has('merge-after-write')) { networkResets.add('merge-after-write'); req.socket.destroy(); return; }
  const content = expectedModes.map(item => fragments[item]).join(' + ') + '\n';
  if (!actual.some(item => item.name === 'update_plan')) return tool('update_plan', { steps: [{ text: '择优合并互补内容并写入验证', status: 'in_progress' }] });
  if (!actual.some(item => item.name === 'read_file')) return tool('read_file', { path: file });
  if (!actual.some(item => item.name === 'write_file')) return tool('write_file', { path: file, expected_hash: actual.find(item => item.name === 'read_file').hash, content });
  if (actual.at(-1).name !== 'read_file') return tool('read_file', { path: file });
  assert.equal(fileText(actual.at(-1).content), content); entry.verified = true;
  return finish('已择优合并：' + content.trim() + '。已实际写入并回读验证；各模型独立工作。');
}
async function launch() {
  const port = await freePort();
  app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--disable-gpu'], { cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore', env: { ...process.env, SCODEX_HOME: home,
    SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents'), APPDATA: path.join(fixture, 'appdata'), LOCALAPPDATA: path.join(fixture, 'localappdata') } });
  const target = await wait(async () => { if (app.exitCode !== null) throw Error('App exited ' + app.exitCode); return (await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json())).find(t => t.type === 'page' && t.url.startsWith('file:')); }, 'EXE startup', 45000);
  socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket); await page.command('Page.enable');
  socket.addEventListener('message', ({ data }) => { const event = JSON.parse(data); if (event.method === 'Page.javascriptDialogOpening') { report.dialogs.push(event.params.message); page.command('Page.handleJavaScriptDialog', { accept: false }).catch(() => {}); } });
  await wait(() => page.evaluate('Boolean(document.querySelector(".composer-model-mode"))'), 'Renderer ready');
  const state = await page.evaluate('window.scodex.getAppState().then(s=>({version:s.version,userDataPath:s.userDataPath}))'); assert.equal(state.version, version); assert.equal(path.resolve(state.userDataPath), profile);
  return state;
}
async function setup() {
  for (const dir of [output, profile, home, workspace]) await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: workspace, projects: [{ id: 'independent-project', name: '三模型独立工作验收', path: workspace }], activeProjectId: 'independent-project', preferences: { contextAccess: 'full', browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'never' } }));
  await fs.writeFile(path.join(home, 'codex-settings.json'), json({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, networkDomains: ['*'], workspaceDependencies: false }));
  server = http.createServer((req, res) => model(req, res).catch(error => { report.serverError = error.stack; if (!res.headersSent) res.writeHead(500); res.end(); })); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await check('actual-exe-version-and-isolated-profile', launch);
  const base = 'http://127.0.0.1:' + server.address().port;
  await page.evaluate('window.scodex.saveModelConnection(' + json({ baseUrl: base + '/main/v1', apiKey: keys.main, models: ['main-fixture'], model: 'main-fixture', subagentBaseUrl: base + '/subagent/v1', subagentApiKey: keys.subagent, subagentModels: ['subagent-fixture'], subagentModel: 'subagent-fixture', advisorBaseUrl: base + '/advisor/v1', advisorApiKey: keys.advisor, advisorModels: ['advisor-fixture'], advisorModel: 'advisor-fixture', advisorRouteEnabled: scope !== 'activity', advisorEnabled: scope !== 'activity', autoHandoffEnabled: true, modelCapabilityLevels: { main: 1, subagent: 2, advisor: 3 }, toolProtocol: 'native', subagentToolProtocol: 'json', advisorToolProtocol: 'auto', retryLimit: scope === 'network' ? 2 : 0 }) + ')');
  const origin = await page.evaluate('performance.timeOrigin'); await page.command('Page.reload');
  await wait(() => page.evaluate(`performance.timeOrigin!==${origin}&&Boolean(document.querySelector(".composer-model-mode"))`), 'Configured renderer');
  await page.evaluate('window.__independentEvents=[];window.scodex.onChatEvent(e=>window.__independentEvents.push(e))');
}
async function runCase(selected, scenario) {
  await click('[aria-label="新聊天"]'); await value('.composer-model-mode', selected);
  await wait(() => page.evaluate('document.querySelector(".composer-model-button").value===' + json(selected + '-fixture')), 'Mode selected');
  const task = 'INDEPENDENT:' + selected + ':' + scenario + (scenario === 'activity' ? ' 请修复验收项目文件。' : ''), file = path.join(workspace, 'result-' + selected + '-' + scenario + '.txt'); await fs.writeFile(file, 'baseline\n');
  let release, mergeRelease; const ready = new Promise(resolve => { release = resolve; }), mergeReady = new Promise(resolve => { mergeRelease = resolve; });
  gates.set(task, { arrived: new Set(), ready, release, mergeReady, mergeRelease });
  const start = await page.evaluate('window.__independentEvents.length'); await value('[aria-label="输入工作内容"]', task); await click('[aria-label="发送消息"]');
  if (scenario.startsWith('switch-')) {
    const gate = gates.get(task);
    await wait(() => Promise.resolve(scenario === 'switch-independent' ? gate.arrived.size === 3 : gate.mergeArrived), 'Stage before runtime switch');
    await value('.composer-model-mode', 'subagent');
    await wait(() => page.evaluate('window.__independentEvents.slice(' + start + ').some(e=>e.type==="executor-switch-queued"&&e.modelMode==="subagent")'), 'Runtime switch queued');
    if (scenario === 'switch-independent') gate.release(); else gate.mergeRelease();
  }
  if (scenario === 'activity') {
    const gate = gates.get(task);
    await wait(() => gate.arrived.has('main') && gate.arrived.has('subagent'), 'Two fixture lanes are running');
    const running = await page.evaluate(`(() => {
      const group = document.querySelector('.agent-activity-group');
      return { opened: group.open, label: group.querySelector('.agent-activity-state').textContent.trim(),
        spinner: Boolean(group.querySelector('.agent-activity-state .spin')),
        collapsedHeight: Math.abs(group.getBoundingClientRect().height - group.querySelector('summary').getBoundingClientRect().height) < 1 };
    })()`);
    assert.deepEqual(running, { opened: false, label: '2路模型独立工作', spinner: true, collapsedHeight: true });
    await click('.agent-activity-group > summary');
    await wait(() => page.evaluate('document.querySelectorAll(".agent-activity-group[open] [data-operation-name=independent_model].running").length === 2'), 'Two running rows open on demand');
    await click('[aria-label="停止生成"]');
    await wait(() => page.evaluate('window.__independentEvents.slice(' + start + ').some(e => e.type === "cancelled")'), 'Fixture cancelled');
    gate.release();
    await wait(() => page.evaluate('!document.querySelector(".agent-activity-state .spin")'), 'Spinner settles');
    assert.equal(await fs.readFile(file, 'utf8'), 'baseline\n');
    return { activeSummary: running.label, groupedLanes: 2, cancelled: true };
  }
  const terminal = await wait(() => page.evaluate('window.__independentEvents.slice(' + start + ').find(e=>["complete","error","cancelled"].includes(e.type))'), 'Request terminal', 60000);
  const events = await page.evaluate('window.__independentEvents.slice(' + start + ')');
  assert.equal(gates.get(task).arrived.size, 3); assert.equal(report.serverError, undefined);
  assert.ok(!events.some(e => e.operation && /advisor_consult|model_supervision|takeover_|auto_handoff/.test(e.operation.name)));
  assert.ok(!events.some(e => e.operation?.status === 'running' && /等待主模型|顾问核验/.test(e.operation.title)));
  if (scenario === 'all-fail') { assert.equal(terminal.type, 'error'); assert.match(terminal.message, /有效结果|不可用/); assert.equal(await fs.readFile(file, 'utf8'), 'baseline\n'); }
  else {
    assert.equal(terminal.type, 'complete', json(terminal));
    const expected = modes.filter(m => !(scenario === 'partial' && m === 'advisor') && !(scenario === 'selected-fail' && m === selected)).map(m => fragments[m]).join(' + ') + '\n';
    assert.equal(await fs.readFile(file, 'utf8'), expected); assert.ok(terminal.text.includes('已择优合并'));
    const laneEvents = events.filter(e => e.operation?.name === 'independent_model' && ['succeeded', 'failed'].includes(e.operation.status)); assert.equal(laneEvents.length, 3);
    const merged = report.requests.filter(r => r.scenario === scenario && r.stage === 'merge'); assert.ok(merged.some(r => r.verified));
    if (scenario === 'selected-fail') {
      assert.ok(merged.every(r => r.mode !== selected));
      assert.ok(events.some(e => e.type === 'executor-changed' && e.modelMode === merged[0].mode && e.model === merged[0].mode + '-fixture'), 'Fallback synthesis must expose its actual service identity');
    }
    if (scenario.startsWith('switch-')) {
      assert.ok(merged.some(r => r.mode === 'subagent' && r.verified));
      assert.ok(events.some(e => e.type === 'executor-changed' && e.modelMode === 'subagent'));
      assert.equal(merged.filter(r => r.toolResults.some(t => t.name === 'write_file')).length, 2, 'One file write, followed by one readback and final response');
    }
    const synthesis = events.filter(e => e.operation?.name === 'independent_synthesis');
    assert.equal(synthesis[0]?.operation.status, 'running', 'Synthesis must remain running until its result exists');
    assert.equal(synthesis.at(-1)?.operation.status, 'succeeded');
    if (scenario === 'network') {
      assert.equal(networkResets.size, 4);
      // Chromium can transparently recover a stale pooled socket before the
      // application receives an error. Assert the actual request/effect chain.
      for (const mode of modes) {
        const repeated = report.requests.filter(r => r.scenario === scenario && r.stage === 'independent' && r.mode === mode && r.toolResults.length === 1);
        assert.equal(repeated.length, 2); assert.equal(repeated[0].bodyHash, repeated[1].bodyHash);
      }
      const repeated = report.requests.filter(r => r.scenario === scenario && r.stage === 'merge' && r.toolResults.length === 3);
      assert.equal(repeated.length, 2); assert.equal(repeated[0].bodyHash, repeated[1].bodyHash);
      assert.equal(events.filter(e => e.operation?.name === 'write_file' && e.operation.status === 'succeeded').length, 1);
      assert.equal(events.filter(e => e.operation?.name === 'independent_read_file' && e.operation.status === 'succeeded').length, 3);
    }
  }
  assert.equal(report.dialogs.length, 0);
  return { selected, scenario, independentLanes: 3, terminal: terminal.type, sharedFileVerified: true, advisorGates: 0, confirmationDialogs: 0 };
}
async function main() {
  try {
    await setup();
    if (scope === 'activity') await check('running-model-details-collapse-and-settle', () => runCase('main', 'activity'));
    else if (scope === 'network') await check('three-network-resets-and-post-write-reset-preserve-evidence-without-tool-replay', () => runCase('main', 'network'));
    else {
    if (scope === 'boundary-identity' || scope === 'boundaries') await check('fallback-synthesis-identifies-actual-source', () => runCase('main', 'selected-fail'));
    if (scope === 'boundary-switch' || scope === 'boundaries') {
      await check('switch-during-independent-work-preserves-synthesis-contract', () => runCase('main', 'switch-independent'));
      await check('switch-during-synthesis-preserves-sources-and-tool-evidence', () => runCase('main', 'switch-merge'));
    }
    if (!scope.startsWith('boundar')) for (const mode of scope === 'formal' ? ['subagent'] : modes) await check('three-equal-sources-with-' + mode + '-merge-channel', () => runCase(mode, 'normal'));
    if (scope !== 'formal' && !scope.startsWith('boundar')) {
      await check('one-http403-does-not-block-valid-peers-or-final-file', () => runCase('main', 'partial'));
      await check('selected-service-fetch-failure-uses-another-successful-source', () => runCase('main', 'selected-fail'));
      await check('all-services-fail-honestly-without-claims-or-file-changes', () => runCase('main', 'all-fail'));
    }
    if (!scope.startsWith('boundar')) await check('independent-work-usage-persists-with-each-source', async () => {
      const usage = await page.evaluate('window.scodex.getModelUsage()');
      const independent = usage.records.filter(record => record.stage === 'independent-work');
      assert.deepEqual([...new Set(independent.map(record => record.role))].sort(), ['advisor', 'explorer', 'main']);
      assert.ok(independent.every(record => record.model.endsWith('-fixture')));
      return { roles: ['main', 'explorer', 'advisor'], persistedStage: 'independent-work' };
    });
    if (!scope.startsWith('boundar')) await check('settings-present-independent-work-and-hide-relay', async () => {
      await click('[aria-label="设置"]');
      await page.evaluate('(()=>{const e=[...document.querySelectorAll(".settings-category")].find(e=>e.textContent.includes("模型与连接"));if(!e)throw Error("Missing settings category");e.click()})()');
      await wait(() => page.evaluate('Boolean(document.querySelector(".model-team-roles"))'), 'Team settings ready');
      const labels = await page.evaluate('[...document.querySelectorAll(".model-team-roles dt")].map(e=>e.textContent)'); assert.deepEqual(labels, ['三个模型', '最终汇总', '失败隔离']);
      assert.equal(await page.evaluate('Boolean(document.querySelector("#model-auto-handoff-enabled"))'), false);
      for (const width of [600, 1280]) {
        await page.command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
        const layout = await page.evaluate('new Promise(r=>requestAnimationFrame(()=>r({width:innerWidth,scroll:document.documentElement.scrollWidth})))'); assert.ok(layout.scroll <= layout.width + 1);
      }
      await page.evaluate('document.querySelector(".model-team-roles").scrollIntoView({block:"center"})');
      return { labels, relayControlsHidden: true, widths: [600, 1280], overflow: false };
    });
    }
    const shot = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); report.screenshot = path.join(output, 'independent-models.png'); await fs.writeFile(report.screenshot, Buffer.from(shot.data, 'base64'));
    report.status = 'passed';
  } catch (error) { report.status = 'failed'; report.stage = stage; report.error = error.stack; process.exitCode = 1; console.error(error); }
  finally {
    if (scope === 'activity' && page && app?.exitCode === null) {
      await page.evaluate('document.querySelector("[aria-label=停止生成]")?.click()').catch(() => {});
      for (const gate of gates.values()) gate.release();
      await wait(() => page.evaluate('!document.querySelector("[aria-label=停止生成]")'), 'Fixture request settled', 5000).catch(() => {});
    }
    try { if (app?.exitCode === null && page) { await page.evaluate('window.scodex.quitApp()'); await wait(() => Promise.resolve(app.exitCode !== null), 'Normal exit', 30000); } report.processExited = app?.exitCode !== null; } catch (error) { report.exitError = error.message; process.exitCode = 1; }
    socket?.close(); server?.closeAllConnections(); if (server) await new Promise(resolve => server.close(resolve));
    if (report.processExited) { assert.equal(path.dirname(fixture).toLowerCase(), path.join(process.env.SystemRoot || 'C:\\Windows', 'Temp').toLowerCase()); await fs.rm(fixture, { recursive: true }); report.cleanup = 'passed'; }
    report.completedAt = new Date().toISOString(); await persist(); console.log(json({ status: report.status, checks: report.checks.length, stage: report.stage, cleanup: report.cleanup }));
  }
}
main();
