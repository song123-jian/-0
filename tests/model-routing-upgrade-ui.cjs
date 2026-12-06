const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { once } = require('node:events');
const { randomUUID, createHash } = require('node:crypto');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');
const { CRITERIA } = require('../electron/model-review.cjs');
const cliArgs = process.argv.slice(2);
const probePreview = cliArgs.includes('--app-server-probes');
const teamPreview = cliArgs.includes('--app-server-team');
assert.ok(!(probePreview && teamPreview));
const [executable, output, nativeReady] = cliArgs.filter(arg => !['--app-server-probes', '--app-server-team'].includes(arg)).map(value => path.resolve(value));
const version = require('../package.json').version;
const json = JSON.stringify;
const scores = n => Object.fromEntries(Object.keys(CRITERIA).map(key => [key, n]));
const content = 'export const verified = true;\n';
const correctedContent = content + '// Owner correction.\n';
const keys = Object.fromEntries(MODEL_MODES.map(mode => [mode.id, randomUUID()]));
const records = [], checks = [], errors = [];
const appServerProbes = new Set();
const appServerStages = new Set();
let app, socket, page, server, fixture, profile, workspace, home;
const fileFor = scenario => 'upgrade-' + scenario.toLowerCase() + '.js';
const candidate = (id, scenario, revised = false) => `${id} ${revised ? 'revised' : 'initial'} proposal: write ${fileFor(scenario)}, then node --check; preserve scope and existing data.`;
const sha = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex').toUpperCase();
const write = (file, value) => fs.writeFile(file, json(value, null, 2) + '\n', { flag: 'wx' });
function action(name, args) { return { tool_calls: [{ id: 'call_' + randomUUID(), type: 'function', function: { name, arguments: json(args) } }] }; }

async function activeAppServer() {
  const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const { stdout } = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    `Get-CimInstance Win32_Process -Filter "ParentProcessId=${app.pid} AND Name = 'codex.exe'" | Select-Object -ExpandProperty ExecutablePath`], { windowsHide: true, timeout: 5000 });
  return stdout.split(/\r?\n/u).some(line => line.trim().toLowerCase() === path.resolve(__dirname, '../../bin/codex.exe').toLowerCase());
}

async function model(req, res) {
  const id = req.url.split('/')[1];
  assert.ok(MODEL_MODES.some(mode => mode.id === id));
  assert.equal(req.headers.authorization, 'Bearer ' + keys[id]);
  let raw = ''; for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  assert.equal(body.model, id + '-upgrade');
  const system = body.messages.filter(item => item.role === 'system').map(item => item.content).join('\n');
  const text = body.messages.map(item => typeof item.content === 'string' ? item.content : '').join('\n');
  const names = (body.tools || []).map(item => item.function.name);
  const send = (message, reported = body.model) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(json({ model: reported, choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] })); };
  if (names.includes('connection_probe') || system.includes('这是独立的连接测试')) {
    if (probePreview) {
      assert.equal(body.max_tokens, 256);
      assert.ok(!names.length || names.length === 1 && names[0] === 'connection_probe');
      assert.doesNotMatch(raw, /scodex-routing-upgrade-|run_command|read_file/);
      if (!appServerProbes.has(id)) {
        assert.ok(await activeAppServer(), 'The settings tool probe did not start the bundled App Server');
        appServerProbes.add(id);
      }
      if (id === 'mode5' && names.length) {
        records.push({ id, stage: 'probe', protocol: 'native', returned: false });
        return send({ content: '你好' });
      }
      if (id === 'mode6') {
        records.push({ id, stage: 'probe', protocol: 'native', returned: false });
        res.writeHead(401, { 'content-type': 'application/json' });
        return res.end(json({ error: { message: 'authentication failed' } }));
      }
    }
    const returned = body.messages.findLast(item => item.role === 'tool' || item.role === 'user' && String(item.content).startsWith('本机工具实际结果'));
    if (probePreview && returned) {
      const result = JSON.parse(returned.role === 'tool' ? returned.content : returned.content.slice(returned.content.indexOf('\n') + 1));
      if (id === 'subagent' && records.filter(item => item.id === id).length === 2) {
        assert.equal(result.ok, false);
        assert.match(result.error, /只接受一次/);
      } else assert.deepEqual(result, { ok: true, content: '你好' });
    }
    records.push({ id, stage: 'probe', protocol: names.length ? 'native' : 'json', ...(probePreview ? { returned: Boolean(returned) } : {}) });
    if (id === 'mode4' && names.length) { res.writeHead(400, { 'content-type': 'application/json' }); return res.end(json({ error: { message: 'tools is not supported' } })); }
    if (probePreview && id === 'subagent') {
      assert.deepEqual(names, ['connection_probe']);
      return send(action('connection_probe', {}));
    }
    const done = Boolean(returned);
    return send(names.length ? done ? { content: '你好' } : action('connection_probe', {})
      : { content: json(done ? { type: 'final', content: '你好' } : { type: 'tool', name: 'connection_probe', arguments: {} }) });
  }
  const scenario = text.match(/UPGRADE_(REVIEW_BLOCKED|TAKEOVER|REVISE|SINGLE|BLOCKED|DEFAULT|NO_CANDIDATES|MUTUAL|SELF_ONLY)/)?.[1];
  assert.ok(scenario, 'Unknown scenario');
  const file = fileFor(scenario);
  const stage = system.includes('的独立方案评分者') ? 'score' : system.includes('复审自己原始方案') ? 'review'
    : system.includes('你是原方案负责人，只接手自己登记的文件') ? 'takeover'
    : body.messages.some(item => item.role === 'user' && String(item.content).startsWith('只读修订本人候选')) ? 'revision'
      : system.includes('平等、独立处理同一任务') ? 'candidate' : 'implementation';
  const record = { id, scenario, stage };
  records.push(record);
  if (teamPreview) {
    const key = stage + ':' + id;
    if (!appServerStages.has(key)) {
      assert.ok(await activeAppServer(), 'Expected bundled App Server in ' + key);
      appServerStages.add(key);
    }
  }
  if (stage === 'candidate' || stage === 'revision') {
    assert.ok(['main', 'subagent'].includes(id));
    assert.ok(!['DEFAULT', 'NO_CANDIDATES'].includes(scenario), 'Direct task must not generate candidates');
    if (scenario === 'SELF_ONLY') assert.equal(id, 'main');
    assert.ok(!names.some(name => ['write_file', 'run_command', 'subagent_start'].includes(name)));
    if (stage === 'candidate' && scenario === 'SINGLE' && id === 'subagent') { res.writeHead(524); return res.end('{}'); }
    return send({ content: candidate(id, scenario, stage === 'revision') });
  }
  if (stage === 'score') {
    assert.deepEqual(names, []);
    assert.match(system, /实施前/);
    const proposal = JSON.parse(body.messages.at(-1).content.match(/<proposal-data>\n([\s\S]*)\n<\/proposal-data>/)[1]);
    assert.equal(id, scenario === 'MUTUAL' ? (proposal.id === 'main' ? 'subagent' : 'main') : 'advisor');
    record.proposalId = proposal.id;
    const revised = proposal.text.includes('revised');
    const value = scenario === 'BLOCKED' ? 7 : revised || ['MUTUAL', 'REVIEW_BLOCKED', 'TAKEOVER'].includes(scenario) ? 9 : proposal.id === 'main' ? 7 : 6;
    record.score = value * 10;
    return send({ content: json({ evaluations: [{ proposalId: proposal.id, scores: scores(value), critique: 'Need exact paths, acceptance command and preservation constraints; do not fabricate completed runtime results.' }] }) });
  }
  if (stage === 'review') {
    assert.equal(id, 'main'); assert.deepEqual(names, []);
    const data = JSON.parse(body.messages.at(-1).content);
    assert.equal(data.files[0].afterHash.toUpperCase(), await sha(path.join(workspace, file)));
    assert.deepEqual(data.fragments.map(item => item.owner), ['main']);
    if (scenario === 'REVIEW_BLOCKED') return send({ content: json({ scores: scores(7), summary: 'Not enough evidence for approval.', findings: [] }) });
    if (scenario === 'TAKEOVER' && (await fs.readFile(path.join(workspace, file), 'utf8')) === content) {
      return send({ content: json({ scores: scores(7), summary: 'The owned correction marker is missing.', findings: [
        { issueId: 'owner-marker', fragmentId: 'selected-plan', file, line: 1, severity: 'major', finding: 'Missing marker.', correction: 'Add an owner correction marker.' },
      ] }) });
    }
    return send({ content: json({ scores: scores(9), summary: 'Owned plan, file diff and validation agree.', findings: [] }) });
  }
  if (stage === 'takeover') {
    assert.equal(scenario, 'TAKEOVER');
    assert.equal(id, 'main');
    assert.deepEqual(names.sort(), ['edit_file', 'read_file', 'write_file']);
    const results = body.messages.filter(item => item.role === 'tool').map(item => JSON.parse(item.content));
    const read = target => action('read_file', { path: target });
    if (!results.length) { record.action = 'read-unowned'; return send(read('package.json')); }
    assert.equal(results[0].ok, false);
    assert.match(results[0].error, /登记|归属|片段/);
    if (results.length === 1) { record.action = 'read-owned'; return send(read(file)); }
    assert.ok(results[1].ok);
    if (results.length === 2) {
      record.action = 'edit-owned';
      return send(action('edit_file', { path: file, expected_hash: results[1].hash, old_text: content.trimEnd(), new_text: correctedContent.trimEnd() }));
    }
    assert.ok(results[2].ok);
    if (results.length === 3) { record.action = 'read-correction'; return send(read(file)); }
    assert.equal(results[3].hash.toUpperCase(), await sha(path.join(workspace, file)));
    return send({ content: 'Only my assigned fragment was edited and read back.' });
  }
  const direct = ['DEFAULT', 'NO_CANDIDATES'].includes(scenario);
  assert.equal(id, direct ? 'main' : 'subagent', 'The intended model must own implementation');
  if (['BLOCKED', 'SELF_ONLY'].includes(scenario)) { assert.deepEqual(names, []); return send({ content: '候选未通过独立评判，未写入文件。' }); }
  assert.ok(names.includes('write_file'));
  const steps = body.messages.filter(item => item.role === 'tool').map(item => JSON.parse(item.content));
  assert.ok(steps.every(item => item.ok !== false), 'Tool execution failed: ' + json(steps));
  if (direct) {
    assert.ok(!names.includes('register_implementation_plan'));
    if (scenario === 'DEFAULT') assert.ok(!names.includes('subagent_start'));
    if (!steps.length) { record.action = 'write'; return send(action('write_file', { path: file, expected_hash: 'new', content })); }
    if (steps.length === 1) { record.action = 'verify'; return send(action('run_command', { command: 'node --check ' + file, cwd: '.', timeout_ms: 15000 })); }
    return send({ content: '已写入文件，并通过 node --check。' });
  }
  if (!steps.length) return send(action('register_implementation_plan', { fragments: [{ id: 'selected-plan', owner: 'main', title: 'Adopt main candidate',
    source: candidate('main', scenario, scenario === 'REVISE'), files: [file] }] }));
  if (steps.length === 1) { record.action = 'write'; return send(action('write_file', { path: file, expected_hash: 'new', content, plan_fragment: 'selected-plan' })); }
  if (steps.length === 2) { record.action = 'verify'; return send(action('run_command', { command: 'node --check ' + file, cwd: '.', timeout_ms: 15000, plan_fragment: 'selected-plan' })); }
  return send({ content: '当前任务已实施，文件回读与定向验证完成。' }, 'service-reported-alias');
}

async function click(css, text = '') {
  await wait(() => page.evaluate(`(()=>{const e=[...document.querySelectorAll(${json(css)})].find(e=>e.getBoundingClientRect().width&&(!${json(text)}||e.textContent.trim()===${json(text)}));if(!e||e.disabled)return false;e.click();return true})()`), text || css);
}
async function value(css, val) {
  await page.evaluate(`(()=>{const e=document.querySelector(${json(css)});if(!e)throw Error('Missing field');const p=e instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLTextAreaElement.prototype;Object.getOwnPropertyDescriptor(p,'value').set.call(e,${json(val)});e.dispatchEvent(new Event(e instanceof HTMLSelectElement?'change':'input',{bubbles:true}));})()`);
}
async function start() {
  const port = await freePort();
  app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--scodex-profile=' + profile, '--disable-gpu'], {
    cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore', env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'SCODEX_TASK_ENGINE')),
      SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') },
  });
  const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json())).find(t => t.type === 'page' && t.url.includes('index.html')), 'Formal EXE startup', 40000);
  socket = new WebSocket(target.webSocketDebuggerUrl); await once(socket, 'open'); page = connect(socket);
  await wait(() => page.evaluate('Boolean(window.scodex&&document.querySelector(".app-shell"))'), 'Renderer ready');
  assert.equal(await page.evaluate('window.scodex.getAppState().then(s=>s.version)'), version);
  await page.evaluate(`document.title=${json('Scodex ' + version + ' 模型路由验收')}`);
}
async function close() {
  if (!app || app.exitCode !== null) return;
  await page.evaluate('void window.scodex.quitApp().catch(()=>{})').catch(() => {});
  await wait(() => app.exitCode !== null, 'Formal test window quit', 20000);
  socket?.close(); page = null;
}
async function check(name, run) { const evidence = await run(); checks.push({ name, status: '成功', evidence }); console.log('PASS ' + name); }
async function settings() { await click('[aria-label="设置"]'); await click('.settings-category', '模型与连接'); await wait(() => page.evaluate('Boolean(document.querySelector(".model-config-tabs"))'), 'Model settings'); }
async function save() { await click('.model-form-footer .model-save-button'); await wait(() => page.evaluate('!document.querySelector(".model-form-footer .model-save-button")||document.querySelector(".model-form-footer .model-save-button").disabled'), 'Save complete'); }
const toggle = '.model-routing-toggle input';
const routeSettings = async () => { await settings(); await click('.model-config-tabs [role=tab]', '路由管控'); };
const preview = () => page.evaluate('document.querySelector(".model-routing-preview").innerText');
async function execute(scenario) {
  const unownedPath = path.join(workspace, 'package.json');
  const untouched = scenario === 'TAKEOVER' ? await fs.readFile(unownedPath) : null;
  await click('[aria-label="主页"]'); await click('.reference-new-chat');
  await wait(() => page.evaluate('!document.querySelector(".message-list")'), 'New chat');
  await value('.composer-model-mode', 'main');
  const before = records.length;
  await value('[aria-label="输入工作内容"]', `UPGRADE_${scenario} 请实施代码修改：新建 ${fileFor(scenario)}，写入 verified=true，并使用 node --check 验证。`);
  await click('[aria-label="发送消息"]');
  const completed = await wait(() => page.evaluate(`(()=>{const state=document.querySelector('.message-list .message-progress')?.dataset.state;return ['complete','failed','cancelled'].includes(state)?{state,error:document.querySelector('.message-error')?.innerText||''}:null})()`), scenario, 65000);
  const reviewBlocked = scenario === 'REVIEW_BLOCKED';
  assert.equal(completed.state, reviewBlocked ? 'failed' : 'complete', errors[0] || completed.error);
  if (reviewBlocked) assert.match(completed.error, /未达到门槛/);
  assert.deepEqual(errors, []);
  const routed = records.slice(before);
  if (reviewBlocked) {
    assert.equal(await fs.readFile(path.join(workspace, fileFor(scenario)), 'utf8'), content);
    assert.equal(routed.filter(item => item.action === 'write').length, 1);
    assert.equal(routed.filter(item => item.action === 'verify').length, 1);
    assert.equal(routed.filter(item => item.stage === 'review').length, 1);
    assert.equal(routed.at(-1).stage, 'review');
    return { state: completed.state, reviewed: true, writePreserved: true, requests: routed };
  }
  const direct = ['DEFAULT', 'NO_CANDIDATES'].includes(scenario);
  if (!['BLOCKED', 'SELF_ONLY'].includes(scenario)) {
    assert.equal(await fs.readFile(path.join(workspace, fileFor(scenario)), 'utf8'), scenario === 'TAKEOVER' ? correctedContent : content);
    assert.equal(routed.filter(item => item.action === 'write').length, 1);
    assert.equal(routed.filter(item => item.action === 'verify').length, 1);
    assert.ok(routed.filter(item => item.stage === 'implementation').every(item => item.id === (direct ? 'main' : 'subagent')));
  } else await assert.rejects(fs.access(path.join(workspace, fileFor(scenario))), { code: 'ENOENT' });
  await page.evaluate(`(()=>{for(const e of document.querySelectorAll('.agent-activity-group,.agent-operation-group'))e.open=true;const e=document.querySelector('[data-operation-name="candidate_scores"]');if(e)e.open=true;})()`);
  const visible = await page.evaluate(`({scores:document.querySelector('.candidate-scores')?.innerText,notice:document.querySelector('.model-quality-notice')?.innerText,model:document.querySelector('.message-list .assistant-message')?.innerText})`);
  if (scenario === 'REVISE') { assert.match(visible.scores, /修订前 70\/100/); assert.match(visible.scores, /修订前 60\/100/); assert.equal(routed.filter(item => item.stage === 'revision').length, 2); assert.match(visible.notice, /模型质量提醒/); }
  if (scenario === 'TAKEOVER') {
    assert.deepEqual(routed.filter(item => item.stage === 'takeover' && item.action).map(item => item.action), ['read-unowned', 'read-owned', 'edit-owned', 'read-correction']);
    assert.equal(routed.filter(item => item.stage === 'review').length, 3);
    assert.equal(routed.at(-1).stage, 'review');
    assert.deepEqual(await fs.readFile(unownedPath), untouched);
  }
  if (scenario === 'SINGLE') { assert.match(visible.scores, /单路直达/); assert.equal(routed.filter(item => item.stage === 'score').length, 0); }
  if (scenario === 'BLOCKED') { assert.match(visible.scores, /70\/100 · 未达标/); assert.ok(routed.filter(item => item.stage === 'implementation').length); }
  if (direct) { assert.ok(routed.every(item => item.stage === 'implementation')); assert.equal(visible.scores, undefined); }
  if (scenario === 'MUTUAL') {
    assert.deepEqual(routed.filter(item => item.stage === 'candidate').map(item => item.id).sort(), ['main', 'subagent']);
    assert.deepEqual(routed.filter(item => item.stage === 'score').map(item => [item.id, item.proposalId]).sort(), [['main', 'explorer'], ['subagent', 'main']]);
  }
  if (scenario === 'SELF_ONLY') {
    assert.deepEqual(routed.map(item => [item.stage, item.id]), [['candidate', 'main'], ['implementation', 'subagent']]);
    assert.match(visible.scores, /没有与该候选不同的评判路由/);
  }
  return { routed, visible };
}

async function main() {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-routing-upgrade-ui-'));
  profile = path.join(fixture, 'profile'); workspace = path.join(fixture, 'workspace'); home = path.join(fixture, 'home');
  for (const dir of [profile, workspace, home, path.join(fixture, 'reference'), path.join(fixture, 'agents')]) await fs.mkdir(dir);
  try {
    await write(path.join(workspace, 'package.json'), { type: 'module' });
    await write(path.join(profile, 'settings.json'), { workspaceRoot: workspace, projects: [{ id: 'routing-upgrade', name: '模型路由验收', path: workspace }], activeProjectId: 'routing-upgrade', preferences: { contextAccess: 'full', browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'never', notifyOnComplete: false } });
    await write(path.join(home, 'codex-settings.json'), { sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, workspaceDependencies: false });
    server = http.createServer((req, res) => model(req, res).catch(error => { errors.push(error.stack); if (!res.headersSent) res.writeHead(500); res.end('{}'); }));
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    await start();
    const endpoint = 'http://127.0.0.1:' + server.address().port;
    const config = { name: '模型路由本机验收', retryLimit: 0, sameTaskAttempts: 1, implementationMode: '' };
    for (const mode of MODEL_MODES) {
      for (const [key, val] of Object.entries({ baseUrl: endpoint + '/' + mode.id + '/v1', model: mode.id + '-upgrade', models: [mode.id + '-upgrade'], toolProtocol: mode.id === 'main' ? 'json' : 'native', routeEnabled: ['main', 'subagent', 'advisor'].includes(mode.id), independentEnabled: ['main', 'subagent'].includes(mode.id), judgeEnabled: mode.id === 'advisor' })) config[modeField(mode.id, key)] = val;
      config[mode.id === 'main' ? 'apiKey' : mode.id + 'ApiKey'] = keys[mode.id];
    }
    await page.evaluate('window.scodex.saveModelConnection(' + json(config) + ').then(()=>true)');
    await page.command('Page.reload'); await wait(() => page.evaluate('Boolean(document.querySelector("[aria-label=设置]"))'), 'Seed reload');
    await settings();
    await check('测试连接自动回填原生工具通道并保存', async () => {
      await click('.model-config-tabs [role=tab]', '模型1'); await click('.model-config-panel:not([hidden]) .model-actions button', '验证工具调用');
      await wait(() => page.evaluate('document.querySelector(".model-settings-panel,.model-connection-panel,.model-form")?.innerText.includes("工具调用已验证")||document.body.innerText.includes("已回填通道")'), 'Native probe verified');
      assert.equal(await page.evaluate('document.querySelector("#model-tool-protocol").value'), 'native');
      await save(); return { requests: records.filter(item => item.stage === 'probe') };
    });
    await check('原生拒绝后自动验证JSON工具通道', async () => {
      await click('.model-config-tabs [role=tab]', '模型4'); await click('.model-config-panel:not([hidden]) .model-actions button', '验证工具调用');
      await wait(() => page.evaluate('document.body.innerText.includes("已回填通道")&&document.body.innerText.includes("兼容 JSON")'), 'JSON probe verified');
      await save();
      assert.equal(await page.evaluate('window.scodex.getModelConnection().then(c=>c.mode4ToolProtocol)'), 'json');
      return { requests: records.filter(item => item.id === 'mode4') };
    });
    if (probePreview) {
      await check('原生工具被忽略时只试一次 JSON，拿到实际结果才回填', async () => {
        await click('.model-config-tabs [role=tab]', '模型5'); await click('.model-config-panel:not([hidden]) .model-actions button', '验证工具调用');
        await wait(() => page.evaluate('document.querySelector(".model-config-panel:not([hidden]) .model-field-hint[role=status]")?.textContent.includes("工具调用已验证")'), 'Ignored native tool verified via JSON');
        await save();
        assert.equal(await page.evaluate('window.scodex.getModelConnection().then(c=>c.mode5ToolProtocol)'), 'json');
        return { requests: records.filter(item => item.id === 'mode5') };
      });
      await check('鉴权失败不换通道、不接触项目文件', async () => {
        const baseline = await fs.readdir(workspace);
        await click('.model-config-tabs [role=tab]', '模型6'); await click('.model-config-panel:not([hidden]) .model-actions button', '验证工具调用');
        await wait(() => page.evaluate('document.querySelector(".model-config-panel:not([hidden]) .model-field-hint[role=status]")?.textContent.match(/工具调用未验证.*401/)?.[0]'), 'Authentication failure is visible');
        assert.equal(await page.evaluate('window.scodex.getModelConnection().then(c=>c.mode6ToolProtocol)'), 'native');
        const actual = id => records.filter(item => item.id === id).map(({ protocol, returned }) => [protocol, returned]);
        assert.deepEqual(actual('main'), [['native', false], ['native', true]]);
        assert.deepEqual(actual('mode4'), [['native', false], ['json', false], ['json', true]]);
        assert.deepEqual(actual('mode5'), [['native', false], ['json', false], ['json', true]]);
        assert.deepEqual(actual('mode6'), [['native', false]]);
        assert.deepEqual([...appServerProbes], ['main', 'mode4', 'mode5', 'mode6']);
        assert.deepEqual(await fs.readdir(workspace), baseline);
        assert.equal(await activeAppServer(), false);
        return { receivedToolResults: 3, appServerModels: [...appServerProbes], workspaceUnchanged: true };
      });
      await check('连续探针调用有三轮上限且不算验证通过', async () => {
        await click('.model-config-tabs [role=tab]', '模型2'); await click('.model-config-panel:not([hidden]) .model-actions button', '验证工具调用');
        await wait(() => page.evaluate('document.querySelector(".model-config-panel:not([hidden]) .model-field-hint[role=status]")?.textContent.match(/工具调用未验证.*round limit/)?.[0]'), 'Three-round tool probe limit is visible');
        const requests = records.filter(item => item.id === 'subagent');
        assert.deepEqual(requests.map(({ protocol, returned }) => [protocol, returned]), [['native', false], ['native', true], ['native', true]]);
        assert.ok(appServerProbes.has('subagent'));
        assert.equal(await activeAppServer(), false);
        return { requests, duplicateToolRejected: true };
      });
      assert.deepEqual(errors, []);
      await close();
      await write(output, { status: '成功', version, executable, asarSha256: await sha(path.join(path.dirname(executable), 'resources/app.asar')),
        engine: 'app-server-preview', checks, requests: records, fixture });
      console.log('PASS App Server settings tool probes');
      return;
    }
    await check('默认单模型；实施模型预设可保存', async () => {
      await click('.model-config-tabs [role=tab]', '路由管控'); await value('#model-implementation-mode', 'subagent'); await save();
      assert.equal(await page.evaluate('window.scodex.getModelConnection().then(c=>c.implementationMode)'), 'subagent');
      assert.equal(await page.evaluate(`document.querySelector(${json(toggle)}).checked`), false);
      assert.match(await preview(), /不生成[\s\S]*不评分[\s\S]*跟随聊天选择/);
      return execute('DEFAULT');
    });
    await check('多模型开关与实施模型重开留存', async () => {
      await routeSettings(); await click(toggle); await save();
      await close(); await start(); await settings(); await click('.model-config-tabs [role=tab]', '路由管控');
      assert.equal(await page.evaluate('document.querySelector("#model-implementation-mode").value'), 'subagent');
      assert.equal(await page.evaluate(`document.querySelector(${json(toggle)}).checked`), true);
      assert.match(await preview(), /模型1：模型3；模型2：模型3/);
      return { implementationMode: 'subagent', reopened: true, roles: await preview() };
    });
    await check('60/70分候选修订重评，指定实施者一次写入及复审', () => execute('REVISE'));
    if (teamPreview) {
      await check('同一问题重复出现时原负责人只接手本人片段并重新复审', () => execute('TAKEOVER'));
      await check('归属复审不通过时不提交成功，已写文件仍保留', () => execute('REVIEW_BLOCKED'));
    }
    await settings(); await click('.model-config-tabs [role=tab]', '路由管控'); await click('[aria-label="模型3独立评判"]'); await save();
    await check('没有指定评判时模型1与模型2相互评分', async () => {
      assert.match(await preview(), /模型1：模型2；模型2：模型1/);
      return execute('MUTUAL');
    });
    await check('未指定评判且仅一路候选有效时直接实施', () => execute('SINGLE'));
    await check('实施者不出候选，唯一指定评判不能评自己，保留只读诊断', async () => {
      await routeSettings(); await click('[aria-label="模型2生成候选"]'); await click('[aria-label="模型1独立评判"]'); await save();
      assert.match(await page.evaluate('document.querySelector(".model-routing-warning").innerText'), /模型1的候选没有独立评判/);
      return execute('SELF_ONLY');
    });
    await check('候选全关后重开仍单路执行且没有评分', async () => {
      await routeSettings(); await click('[aria-label="模型1生成候选"]'); await save();
      await close(); await start(); await routeSettings();
      assert.equal(await page.evaluate(`document.querySelector(${json(toggle)}).checked`), true);
      assert.deepEqual(await page.evaluate(`['模型1','模型2'].map(s=>document.querySelector('[aria-label="'+s+'生成候选"]').checked)`), [false, false]);
      assert.match(await preview(), /不生成[\s\S]*不评分/);
      return execute('NO_CANDIDATES');
    });
    await routeSettings(); await click('[aria-label="模型1生成候选"]'); await click('[aria-label="模型2生成候选"]'); await click('[aria-label="模型1独立评判"]');
    await click('[aria-label="模型3独立评判"]'); await save();
    await check('修订后仍70分保持门槛且禁止文件写入', () => execute('BLOCKED'));
    await check('质量提醒与候选评分重开后保留且不发新请求', async () => {
      const before = records.length;
      await close(); await start();
      await wait(() => page.evaluate('Boolean(document.querySelector(".model-quality-notice"))'), 'Persisted quality notice');
      assert.equal(records.length, before);
      return { additionalRequests: 0, notice: await page.evaluate('document.querySelector(".model-quality-notice").innerText') };
    });
    await settings(); await click('.model-config-tabs [role=tab]', '路由管控');
    await check('窄窗布局和实施选择无溢出', async () => {
      await page.command('Emulation.setDeviceMetricsOverride', { width: 1064, height: 680, deviceScaleFactor: 1, mobile: false });
      const result = await page.evaluate('({viewport:innerWidth,overflow:["#model-implementation-mode",".model-routing-preview"].some(s=>{const e=document.querySelector(s);return e.scrollWidth>e.clientWidth+1}),rows:document.querySelectorAll(".model-route-row").length})');
      assert.equal(result.overflow, false); assert.equal(result.rows, 6);
      await page.evaluate(`document.querySelector(${json(toggle)}).focus()`);
      for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
      assert.match(await preview(), /不生成[\s\S]*不评分/);
      for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
      assert.match(await preview(), /模型1：模型3；模型2：模型3/);
      const screenshot = (await page.command('Page.captureScreenshot', { format: 'png' })).data;
      await fs.writeFile(output.replace(/\.json$/, '') + '.png', Buffer.from(screenshot, 'base64'), { flag: 'wx' });
      await page.command('Emulation.clearDeviceMetricsOverride'); return result;
    });
    await page.evaluate(`document.title=${json('Scodex ' + version + ' 模型路由验收')}`);
    if (nativeReady) {
      await write(nativeReady, { title: 'Scodex ' + version + ' 模型路由验收', profile, fixture });
      console.log('READY native acceptance');
      await wait(() => fs.access(nativeReady + '.done').then(() => true, () => false), 'Native interaction', 240000);
    }
  } finally {
    await close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  }
  assert.deepEqual(errors, []);
  await write(output, { status: '成功', version, executable, asarSha256: await sha(path.join(path.dirname(executable), 'resources/app.asar')), checks, requests: records,
    ...(teamPreview ? { engine: 'app-server-preview', appServerStages: [...appServerStages].sort() } : {}),
    limitations: ['Real formal EXE and actual filesystem operations with isolated profile and loopback model. Public model quality not measured.'], fixture });
  console.log('PASS formal model routing acceptance');
}
main().catch(async error => { console.error(error.stack); try { await write(output + '.failed.json', { status: '未测试（已执行，尚未通过验收）', error: error.stack, errors, checks, requests: records }); } catch {} process.exitCode = 1; });
