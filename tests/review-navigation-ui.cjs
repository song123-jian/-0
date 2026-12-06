// Real packaged EXE, renderer, IPC, DPAPI, PowerShell and files. Model HTTP is a loopback fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');
const { CRITERIA } = require('../electron/model-review.cjs');
const root = path.resolve(__dirname, '..'), json = JSON.stringify;
const output = path.resolve(process.env.SCODEX_REVIEW_OUTPUT || path.join(root, 'release/review-navigation-1.3.73/candidate-ui'));
const executable = path.resolve(process.env.SCODEX_REVIEW_EXE || path.join(root, 'release/review-navigation-1.3.73/candidate/win-unpacked/Scodex工作台.exe'));
const minimal = process.env.SCODEX_REVIEW_SCOPE === 'formal';
const boundaryOnly = process.env.SCODEX_REVIEW_SCOPE === 'boundary';
const adaptive = process.env.SCODEX_REVIEW_SCOPE === 'adaptive';
const recoveryOnly = process.env.SCODEX_REVIEW_SCOPE === 'recovery';
const continuationOnly = process.env.SCODEX_REVIEW_SCOPE === 'continuation';
const writeContinuationOnly = process.env.SCODEX_REVIEW_SCOPE === 'write-continuation';
const writeContinuationChat = 'write-continuation-chat';
const reuse = new Set((process.env.SCODEX_REVIEW_REUSE || '').split(',').filter(Boolean));
const reusedChecks = new Map();
let previousAsar;
const report = { version: process.env.SCODEX_REVIEW_VERSION || require('../package.json').version, executable, status: '未测试', checks: [], limitations: ['实际EXE/界面/IPC/加密保存/命令/磁盘；模型服务由本机HTTP替代，未验证公网模型语义质量。'] };
let app, socket, page, server, endpoint, fixture, profile, home, workspace;
const keys = Object.fromEntries(MODEL_MODES.map(mode => [mode.id, crypto.randomUUID()]));
const requestCounts = {}, reviewCounts = {}, taskState = new Map();
const candidateRequests = {};
let continuationWriters = 0;
const scores = n => Object.fromEntries(Object.keys(CRITERIA).map(key => [key, n]));
const tasks = new Map();
function taskInfo(name, owner = 'mode4', writer = 'mode6', kind = 'normal') {
  const value = { name, owner, writer, kind, file: name + '.js', fragment: 'adopted-' + name };
  tasks.set(name, value); return value;
}
function candidate(task, role) { return role + '原始方案：在' + task.file + '实现ok=1并执行语法验证。'; }
function tool(name, args) { return { tool_calls: [{ id: 'call_' + crypto.randomUUID(), type: 'function', function: { name, arguments: json(args) } }] }; }
function reply(res, message) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(json({ choices: [{ message: { role: 'assistant', ...message } }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })); }
function extractTask(body) {
  const texts = body.messages.map(item => typeof item.content === 'string' ? item.content : '').join('\n');
  const name = texts.match(/\[六模验收:([\w-]+)\]/)?.[1];
  return tasks.get(name);
}
async function model(req, res) {
  const mode = req.url.split('/')[1], role = MODEL_MODES.find(item => item.id === mode)?.role;
  assert.ok(role); assert.equal(req.headers.authorization, 'Bearer ' + keys[mode]);
  if (req.method === 'GET' && req.url.endsWith('/models')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(json({ data: [{ id: mode + '-fixture' }] })); return; }
  let raw = ''; for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw), system = body.messages.filter(item => item.role === 'system').map(item => item.content).join('\n');
  assert.equal(body.model, mode + '-fixture');
  const task = extractTask(body), last = body.messages.at(-1);
  const parsedTools = body.messages.filter(item => item.role === 'tool').map(item => JSON.parse(item.content));
  if (system.includes('紧凑的交接摘要')) return reply(res, { content: '原任务：请实施 continuation.js 并验证。已完成候选评分，正在接续原任务。第二次中断前仍在处理原任务。' });
  const names = (body.tools || []).map(item => item.function.name);
  const stage = system.includes('平等、独立处理同一任务') ? 'candidate' : system.includes('的独立方案评分者') ? 'scoring' : system.includes('复审自己原始方案') ? 'review' : system.includes('你是原方案负责人') ? 'takeover' : task ? 'writer' : 'probe';
  requestCounts[stage] = (requestCounts[stage] || 0) + 1;
  if (stage === 'candidate') candidateRequests[role] = (candidateRequests[role] || 0) + 1;
  if (stage === 'probe') return reply(res, { content: '你好' });
  assert.ok(task, 'Task marker must survive model routing');
  if (stage === 'candidate') {
    assert.ok(!names.some(name => ['write_file', 'run_command', 'register_implementation_plan'].includes(name)));
    assert.ok(!system.includes('回答详细程度：'), 'Candidate prompts should omit final-answer style preferences');
    if (task.kind === 'recovery') {
      if (role === 'explorer') { res.writeHead(404, { 'content-type': 'application/json' }); res.end(json({ error: { message: 'Model is not supported by this account' } })); return; }
      if (['mode4', 'mode6'].includes(role) && !parsedTools.length) return reply(res, tool('read_file', { path: 'AGENTS - 副本.md' }));
      return reply(res, { content: candidate(task, role) });
    }
    if (task.kind === 'recovery-retry') return reply(res, { content: candidate(task, role) });
    if (['continuation', 'write-continuation'].includes(task.kind) && !['main', 'mode4'].includes(role)) { res.writeHead(503); res.end('{}'); return; }
    if (task.kind === 'single' && role !== 'main' || task.kind === 'two' && !['main', 'mode4'].includes(role)
      || task.kind === 'selected-unavailable' && role === task.writer) { res.writeHead(503); res.end('{}'); return; }
    if (!parsedTools.length) return reply(res, tool('read_file', { path: 'seed.txt' }));
    assert.equal(parsedTools[0].ok, true);
    return reply(res, { content: candidate(task, role) });
  }
  if (stage === 'scoring') {
    assert.equal(names.length, 0);
    if (task.kind === 'recovery') {
      assert.match(last.content, /附件事实：第七章要求实际程序验收/);
      return reply(res, { content: json({ evaluations: [{ proposalId: role, scores: scores(6), critique: '附件依据仍需进一步核对' }] }) });
    }
    if (task.kind === 'missing-score' && role === 'mode6') return reply(res, { content: '{}' });
    const proposal = JSON.parse(last.content.match(/<proposal-data>\n([\s\S]*)\n<\/proposal-data>/)[1]);
    assert.notEqual(proposal.id, role);
    return reply(res, { content: json({ evaluations: [{ proposalId: proposal.id, scores: scores(proposal.id === task.owner ? 10 : proposal.id === (task.owner === 'mode6' ? 'mode5' : 'mode6') ? 8 : 9), critique: '具体文件与验证步骤：' + task.file }] }) });
  }
  if (task.kind === 'recovery') {
    assert.equal(role, 'main'); assert.equal(names.length, 0);
    return reply(res, { content: '本轮候选均未达实施门槛；已给出只读诊断，没有修改文件。' });
  }
  if (task.kind === 'recovery-retry') {
    assert.equal(role, task.writer);
    return reply(res, { content: '切换模式后已在同一聊天回复，没有修改文件。' });
  }
  if (task.kind === 'readonly') {
    assert.equal(role, 'main');
    assert.ok(!names.some(name => ['write_file', 'edit_file', 'run_command', 'register_implementation_plan'].includes(name)));
    assert.match(system, /回答详细程度：最终回复简洁/);
    assert.match(system, /推理摘要：给出简洁的结论依据/);
    return reply(res, { content: '这是只读问题的直接答复。' });
  }
  if (task.kind === 'continuation' && stage === 'writer') {
    assert.equal(role, 'main');
    if (!parsedTools.length) continuationWriters++;
    if (continuationWriters <= 2) {
      assert.equal(parsedTools.length, 0);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write('data: ' + json({ choices: [{ delta: { content: continuationWriters === 1 ? '已完成候选评分，正在接续原任务。' : '第二次中断前仍在处理原任务。' }, finish_reason: null }] }) + '\n\n');
      return;
    }
    const history = body.messages.map(item => typeof item.content === 'string' ? item.content : '').join('\n');
    assert.match(history, /已完成候选评分，正在接续原任务/);
    assert.match(history, /第二次中断前仍在处理原任务/);
    assert.match(history, /请实施 continuation\.js/);
    if (!parsedTools.length) return reply(res, tool('register_implementation_plan', { fragments: [{ id: task.fragment, owner: 'main', title: '接续原任务并实施', source: candidate(task, 'main'), files: [task.file] }] }));
    if (parsedTools.length === 1) {
      assert.equal(parsedTools[0].ok, true);
      return reply(res, tool('write_file', { path: task.file, expected_hash: 'new', content: 'export const ok = 1;\n' }));
    }
    if (parsedTools.length === 2) {
      assert.equal(parsedTools[1].ok, true);
      return reply(res, tool('run_command', { command: 'node --check ' + task.file, cwd: '.', timeout_ms: 15000, plan_fragment: task.fragment }));
    }
    assert.equal(parsedTools.length, 3);
    assert.equal(parsedTools[2].ok, true);
    assert.equal(parsedTools[2].exitCode, 0);
    return reply(res, { content: '已接上原任务，写入目标文件并通过语法验证；没有重跑已通过的候选评分。' });
  }
  if (task.kind === 'write-continuation' && stage === 'writer') {
    assert.equal(role, 'main');
    const toolMessages = body.messages.filter(item => item.role === 'tool');
    if (!task.registrationId) {
      const registration = tool('register_implementation_plan', { fragments: [{ id: task.fragment, owner: 'main',
        title: '实施文件并核对结果', source: candidate(task, 'main'), files: [task.file] }] });
      task.registrationId = registration.tool_calls[0].id;
      return reply(res, registration);
    }
    assert.equal(JSON.parse(toolMessages.find(item => item.tool_call_id === task.registrationId).content).ok, true);
    if (!task.writeId) {
      const command = "[IO.File]::AppendAllText([IO.Path]::GetFullPath('" + task.file
        + "'), 'export const ok = 1;' + [char]10, [Text.UTF8Encoding]::new($false))";
      const write = tool('run_command', { command, cwd: '.', timeout_ms: 10000, plan_fragment: task.fragment });
      task.writeId = write.tool_calls[0].id;
      return reply(res, write);
    }
    const callIndex = body.messages.findIndex(item => item.tool_calls?.some(call => call.id === task.writeId));
    assert.ok(callIndex >= 0, 'The completed command remains in the resumed history');
    const result = body.messages[callIndex + 1];
    assert.equal(result.tool_call_id, task.writeId);
    assert.equal(JSON.parse(result.content).ok, true);
    if (!task.stopped) {
      task.stopped = true;
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write('data: ' + json({ choices: [{ delta: { content: '文件已写入，验证尚未完成。' }, finish_reason: null }] }) + '\n\n');
      if (writeContinuationOnly) setTimeout(() => res.destroy(), 200);
      return;
    }
    if (!task.readId) {
      const read = tool('read_file', { path: task.file });
      task.readId = read.tool_calls[0].id;
      return reply(res, read);
    }
    const read = JSON.parse(toolMessages.find(item => item.tool_call_id === task.readId).content);
    assert.equal(read.ok, true);
    assert.match(read.content, /^(?:1: )?export const ok = 1;$/m);
    return reply(res, { content: '已核对中断前写入的文件。' });
  }
  if (stage === 'review') {
    assert.equal(role, task.owner);
    assert.equal(names.length, 0);
    const data = JSON.parse(last.content);
    assert.deepEqual(data.ownCandidates.map(item => item.id), [task.owner]);
    assert.ok(data.fragments.every(item => item.owner === task.owner));
    assert.deepEqual(data.files.map(item => item.path), [task.file]);
    assert.equal(data.files[0].afterHash, crypto.createHash('sha256').update(await fs.readFile(path.join(workspace, task.file))).digest('hex'));
    reviewCounts[task.name] = (reviewCounts[task.name] || 0) + 1;
    const actual = await fs.readFile(path.join(workspace, task.file), 'utf8');
    const needsFix = task.kind === 'blocked' || !actual.includes('ok = 1');
    return reply(res, { content: json({ scores: scores(needsFix ? 8 : 10), summary: needsFix ? '本人片段缺少ok=1' : '本人片段与原方案及实际验证一致', findings: needsFix ? [{ issueId: 'ok-value', fragmentId: task.fragment, file: task.file, line: 1, severity: 'major', finding: '本人片段ok取值不符合方案', correction: '将ok修正为1' }] : [] }) });
  }
  if (stage === 'takeover') {
    assert.equal(role, task.owner);
    assert.deepEqual(names.sort(), ['edit_file', 'read_file', 'write_file']);
    const data = JSON.parse(body.messages.find(item => item.role === 'user').content);
    assert.ok(data.fragments.every(item => item.owner === task.owner));
    if (!parsedTools.length) return reply(res, tool('read_file', { path: 'foreign.txt' }));
    assert.equal(parsedTools[0].ok, false);
    if (parsedTools.length === 1) return reply(res, tool('read_file', { path: task.file }));
    if (parsedTools.length === 2) return reply(res, tool('edit_file', { path: task.file, expected_hash: parsedTools[1].hash, old_text: 'ok = 0', new_text: 'ok = 1' }));
    assert.equal(parsedTools[2].ok, true);
    return reply(res, { content: '原方案负责人已修正本人文件并回读。' });
  }
  assert.equal(role, task.writer);
  if (task.kind === 'single-writer') assert.ok(!names.includes('task_send') && !names.includes('subagent_start'), 'Independent implementation cannot delegate another writer');
  const state = taskState.get(task.name) || { step: 0, remediation: 0 };
  taskState.set(task.name, state);
  const actions = [
    () => tool('register_implementation_plan', { fragments: [{ id: task.fragment, owner: task.owner, title: '实现ok', source: candidate(task, task.owner), files: [task.file] }] }),
    () => tool('write_file', { path: task.file, expected_hash: 'new', content: 'export const ok = ' + (['normal', 'single-writer', 'single', 'two', 'missing-score'].includes(task.kind) ? '1' : '0') + ';\n' }),
    ...(task.kind === 'single-writer' ? [] : [() => tool('run_command', { command: 'node --check ' + task.file, cwd: '.', timeout_ms: 15000, plan_fragment: task.fragment })]),
  ];
  if (state.step < actions.length) { const action = actions[state.step++]; return reply(res, action()); }
  assert.ok(parsedTools.slice(0, 3).every(item => item.ok === true), json(parsedTools));
  if (task.kind === 'revise' && String(last.content).includes('归属复审发现问题')) { state.remediation = 1; return reply(res, tool('read_file', { path: task.file })); }
  if (state.remediation === 1 && last.role === 'tool') { state.remediation = 2; return reply(res, tool('edit_file', { path: task.file, expected_hash: JSON.parse(last.content).hash, old_text: 'ok = 0', new_text: 'ok = 1' })); }
  if (state.remediation === 2 && last.role === 'tool') { state.remediation = 3; return reply(res, tool('run_command', { command: 'node --check ' + task.file, plan_fragment: task.fragment })); }
  return reply(res, { content: '本轮实际文件处理完成。' });
}
async function click(selector, text) {
  await wait(() => page.evaluate(`(()=>{const e=[...document.querySelectorAll(${json(selector)})].find(e=>e.getBoundingClientRect().width&&${text ? 'e.textContent.trim()===' + json(text) : 'true'});if(!e||e.disabled)return false;e.click();return true})()`), 'UI ' + (text || selector));
}
async function value(selector, text) {
  await page.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e)throw Error('Missing input');const p=e instanceof HTMLSelectElement?HTMLSelectElement.prototype:e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(p,'value').set.call(e,${json(text)});e.dispatchEvent(new Event(e instanceof HTMLSelectElement?'change':'input',{bubbles:true}));})()`);
}
async function reload() { const origin = await page.evaluate('performance.timeOrigin'); await page.command('Page.reload'); await wait(() => page.evaluate(`performance.timeOrigin!==${origin}&&Boolean(document.querySelector('[aria-label=设置]'))`), 'Reload'); }
async function check(name, fn) {
  const previous = reusedChecks.get(name);
  if (previous) { report.checks.push({ ...previous, reused: true }); console.log('REUSE ' + name); return; }
  const evidence = await fn(); report.checks.push({ name, status: '成功', evidence }); console.log('PASS ' + name);
}
async function execute(task, expected = 'complete') {
  await click('[aria-label="主页"]');
  await click('.reference-new-chat');
  await wait(() => page.evaluate('!document.querySelector(".message-list")'), 'Fresh chat');
  await value('.composer-model-mode', MODEL_MODES.find(item => item.role === task.writer).id);
  await value('[aria-label="输入工作内容"]', '[六模验收:' + task.name + ']实施代码修改，完成文件并验证。');
  await click('[aria-label="发送消息"]');
  let approvals = 0;
  const message = await wait(async () => {
    const state = await page.evaluate(`(()=>{const approval=document.querySelector('.message-list .agent-approval');if(approval)return{approval:true,path:approval.querySelector('.agent-operation-path')?.textContent||''};const progress=document.querySelector('.message-list .message-progress');const state=progress?.dataset.state;if(['complete','failed','cancelled'].includes(state))return{state,text:document.querySelector('.message-list').innerText,error:document.querySelector('.message-error')?.innerText};return null})()`);
    if (state?.approval) {
      assert.ok(boundaryOnly, 'Unexpected approval outside the approval scenario');
      if (state.path) assert.equal(path.resolve(workspace, state.path), path.join(workspace, task.file), 'Approval must target the controlled task file');
      await click('.agent-approval-actions .primary-button'); approvals++;
      return null;
    }
    return state;
  }, 'Task ' + task.name, 60000);
  assert.equal(message.state, expected, message.error || message.text);
  return { state: message.state, owner: task.owner, writer: task.writer, reviews: reviewCounts[task.name] || 0, approvals };
}
async function main() {
  try {
    await fs.mkdir(output, { recursive: true });
    if (reuse.size) {
      const previous = JSON.parse(await fs.readFile(path.join(output, 'actual-ui.json'), 'utf8'));
      assert.equal(previous.executable, executable);
      previousAsar = previous.asarSha256;
      const allowed = { settings: '六模式自动协作说明可见', connections: '六路真实连接测试、模型列表和独立凭据路由' };
      for (const key of reuse) {
        if (key === 'completed') {
          for (const result of previous.checks.filter(item => item.status === '成功')) reusedChecks.set(result.name, { ...result, sourceAsarSha256: previous.asarSha256 });
          continue;
        }
        assert.ok(allowed[key], 'Unknown reuse scope');
        const result = previous.checks.find(item => item.name === allowed[key] && item.status === '成功');
        assert.ok(result, 'Missing successful evidence: ' + key);
        reusedChecks.set(result.name, { ...result, sourceAsarSha256: previous.asarSha256 });
      }
    }
    fixture = writeContinuationOnly ? await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'scodex-review-')) : path.join(output, 'fixture');
    report.fixture = fixture;
    profile = path.join(fixture, 'profile'); home = path.join(fixture, 'home'); workspace = path.join(fixture, 'project');
    await fs.mkdir(profile, { recursive: true }); await fs.mkdir(home, { recursive: true }); await fs.mkdir(workspace, { recursive: true });
    await fs.writeFile(path.join(workspace, 'seed.txt'), '真实只读资料\n');
    await fs.writeFile(path.join(workspace, 'foreign.txt'), '不得交给接手模式的其他文件\n');
    await fs.writeFile(path.join(workspace, 'package.json'), json({ type: 'module' }));
    await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: workspace, projects: [{ id: 'review-project', name: '六模式验收', path: workspace }], activeProjectId: 'review-project', preferences: { contextAccess: 'full', browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'never', fontSize: 16 } }));
    if (writeContinuationOnly) {
      const now = new Date().toISOString();
      await fs.writeFile(path.join(profile, 'conversations.json'), json({ version: 2, activeId: writeContinuationChat,
        conversations: [{ id: writeContinuationChat, title: '归属复审验收', projectId: 'review-project', messages: [], createdAt: now, updatedAt: now }],
      }), { flag: 'wx' });
    }
    await fs.writeFile(path.join(home, 'codex-settings.json'), json({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, networkDomains: ['*'], workspaceDependencies: false }));
    server = http.createServer((req, res) => model(req, res).catch(error => { console.error('Fixture assertion:', error.message); if (!res.headersSent) res.writeHead(500); res.end('{}'); }));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); endpoint = 'http://127.0.0.1:' + server.address().port;
    const port = await freePort();
    const env = { ...process.env, SCODEX_HOME: home };
    if (writeContinuationOnly) Object.assign(env, { SCODEX_REFERENCE_HOME: home, SCODEX_REFERENCE_AGENTS_HOME: home, NO_PROXY: '127.0.0.1' });
    app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--scodex-profile=' + profile, '--disable-gpu'], { cwd: path.dirname(executable), windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
    app.stdout.resume(); app.stderr.resume();
    const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(res => res.json())).find(item => item.type === 'page' && item.url.includes('index.html')), 'Actual EXE');
    socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); }); page = connect(socket);
    if (writeContinuationOnly) {
      report.rendererExceptions = [];
      socket.addEventListener('message', ({ data }) => {
        const event = JSON.parse(data);
        if (event.method === 'Runtime.exceptionThrown') report.rendererExceptions.push(event.params.exceptionDetails.exception?.description);
      });
      await page.command('Runtime.enable');
    }
    await wait(() => page.evaluate('Boolean(window.scodex&&document.querySelector(".app-shell"))'), 'App ready');
    const identity = await page.evaluate('window.scodex.getAppState().then(s=>({version:s.version}))'); assert.equal(identity.version, report.version);
    report.exeSha256 = crypto.createHash('sha256').update(await fs.readFile(executable)).digest('hex');
    report.asarSha256 = crypto.createHash('sha256').update(await fs.readFile(path.join(path.dirname(executable), 'resources/app.asar'))).digest('hex');
    if (reuse.has('completed')) assert.equal(report.asarSha256, previousAsar, 'Completed checks require the same actual program');
    const config = { name: '六模式本机验收', baseUrl: endpoint + '/main/v1', model: 'main-fixture', models: ['main-fixture'], toolProtocol: 'native', retryLimit: 0, advisorEnabled: false, multiModelEnabled: true };
    for (const mode of MODEL_MODES) {
      config[modeField(mode.id, 'baseUrl')] = endpoint + '/' + mode.id + '/v1';
      config[modeField(mode.id, 'models')] = [mode.id + '-fixture']; config[modeField(mode.id, 'model')] = mode.id + '-fixture';
      config[modeField(mode.id, 'independentEnabled')] = !writeContinuationOnly || ['main', 'mode4'].includes(mode.role);
      config[mode.id === 'main' ? 'apiKey' : mode.id + 'ApiKey'] = keys[mode.id];
    }
    await page.evaluate('window.scodex.saveModelConnection(' + json(config) + ')'); await reload();
    if (recoveryOnly) {
      await check('真实候选低分后只读答复，并可切换模式再次发送', async () => {
        const task = taskInfo('recovery', 'main', 'main', 'recovery');
        await click('[aria-label="主页"]');
        await click('.reference-new-chat');
        await wait(() => page.evaluate('!document.querySelector(".message-list")'), 'Fresh recovery chat');
        await page.evaluate(`(async()=>{const data=new DataTransfer();data.items.add(new File(['附件事实：第七章要求实际程序验收'],'AGENTS - 副本.md',{type:'text/markdown'}));document.querySelector('[aria-label="输入工作内容"]').dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));})()`);
        await wait(() => page.evaluate('document.querySelector(".composer-attachment-disclosure")?.textContent.includes("AGENTS - 副本.md")'), 'Recovery attachment');
        await value('[aria-label="输入工作内容"]', '[六模验收:recovery] 请按附件要求修改 recovery.js 并验证。');
        await click('[aria-label="发送消息"]');
        await wait(() => page.evaluate('document.querySelector(".message-list .message-progress")?.dataset.state==="complete"'), 'Read-only diagnosis', 60000);
        const first = await page.evaluate(`(()=>({answer:document.querySelector('.assistant-message-content')?.innerText||'',error:document.querySelector('.message-error')?.innerText||'',failed:[...document.querySelectorAll('.agent-operation.failed .agent-operation-title')].map(e=>e.textContent),retry:document.querySelector('.retry-message')?.textContent||''}))()`);
        assert.match(first.answer, /只读诊断/); assert.equal(first.error, '');
        assert.ok(first.failed.some(title => title.includes('模型4 · 读取文件')), json(first));
        assert.ok(first.failed.some(title => title.includes('模型6 · 读取文件')), json(first));
        assert.ok(first.failed.every(title => !title.includes('undefined')));
        assert.equal(await fs.stat(path.join(workspace, task.file)).catch(() => null), null);
        task.kind = 'recovery-retry'; task.writer = 'mode5';
        await value('.composer-model-mode', 'mode5');
        await wait(() => page.evaluate('document.querySelector(".composer-model-mode")?.value==="mode5"'), 'Mode switched');
        await value('[aria-label="输入工作内容"]', '[六模验收:recovery] 请按附件要求重新核对并实施 recovery.js。');
        await click('[aria-label="发送消息"]');
        await wait(() => page.evaluate('[...document.querySelectorAll(".message-list .message-progress")].at(-1)?.dataset.state==="complete"&&document.querySelectorAll(".assistant-message").length===2'), 'Switched retry', 60000);
        const second = await page.evaluate(`(()=>({answer:[...document.querySelectorAll('.assistant-message-content')].at(-1)?.innerText||'',error:[...document.querySelectorAll('.message-error')].at(-1)?.innerText||'',model:[...document.querySelectorAll('.assistant-message-label')].at(-1)?.textContent||''}))()`);
        assert.match(second.answer, /切换模式后已在同一聊天回复/); assert.equal(second.error, '');
        assert.equal(second.model, 'mode5-fixture');
        assert.equal(await fs.stat(path.join(workspace, task.file)).catch(() => null), null);
        return { first, second, scoringRequests: requestCounts.scoring, mode2Failed: true, fileWrites: 0 };
      });
    } else if (continuationOnly || writeContinuationOnly) {
      if (continuationOnly) {
      await check('只读提问直答，详细程度和推理摘要保存并作用于最终请求', async () => {
        taskInfo('readonly', 'main', 'main', 'readonly');
        await click('[aria-label="设置"]');
        await click('.settings-category', '配置');
        await value('[aria-label="输出详细程度"]', 'low');
        await wait(() => page.evaluate('document.querySelector("[aria-label=输出详细程度]")?.value==="low"'), 'Output detail saved');
        await value('[aria-label="推理摘要"]', 'concise');
        await wait(() => page.evaluate('document.querySelector("[aria-label=推理摘要]")?.value==="concise"'), 'Reasoning summary saved');
        await reload();
        await click('[aria-label="设置"]');
        await click('.settings-category', '配置');
        assert.equal(await page.evaluate('document.querySelector("[aria-label=输出详细程度]")?.value'), 'low');
        assert.equal(await page.evaluate('document.querySelector("[aria-label=推理摘要]")?.value'), 'concise');
        await click('[aria-label="主页"]');
        await click('.reference-new-chat');
        await wait(() => page.evaluate('!document.querySelector(".message-list")'), 'Fresh read-only chat');
        await value('[aria-label="输入工作内容"]', '[六模验收:readonly] 请解释 seed.txt 的用途？');
        const before = { candidate: requestCounts.candidate || 0, scoring: requestCounts.scoring || 0 };
        await click('[aria-label="发送消息"]');
        await wait(() => page.evaluate('document.querySelector(".message-list .message-progress")?.dataset.state==="complete"'), 'Read-only answer', 60000);
        assert.match(await page.evaluate('document.querySelector(".assistant-message-content")?.innerText||""'), /只读问题的直接答复/);
        assert.equal(requestCounts.candidate || 0, before.candidate);
        assert.equal(requestCounts.scoring || 0, before.scoring);
        return { bypassedCandidateRequests: true, bypassedScoringRequests: true, outputDetail: 'low', reasoningSummary: 'concise' };
      });
      await check('停止后继续保留部分回答并复用已达标评分', async () => {
        taskInfo('continuation', 'main', 'main', 'continuation');
        await click('.reference-new-chat');
        await wait(() => page.evaluate('!document.querySelector(".message-list")'), 'Fresh continuation chat');
        await value('[aria-label="输入工作内容"]', '[六模验收:continuation] 请实施 continuation.js 并验证。');
        await click('[aria-label="发送消息"]');
        await wait(() => page.evaluate('document.querySelector(".assistant-message-content")?.innerText.includes("已完成候选评分")'), 'Partial answer', 60000);
        const before = { candidate: requestCounts.candidate, scoring: requestCounts.scoring };
        assert.ok(before.candidate >= 2, 'Implementation must reach independent candidates');
        assert.ok(before.scoring >= 2, 'Implementation must score multiple valid candidates');
        await click('[aria-label="停止生成"]');
        await wait(() => page.evaluate('Boolean(document.querySelector(".cancelled-label"))'), 'Stopped answer', 60000);
        assert.match(await page.evaluate('document.querySelector(".assistant-message-content")?.innerText||""'), /已完成候选评分/);
        await click('.continue-message');
        await wait(() => page.evaluate('[...document.querySelectorAll(".assistant-message-content")].at(-1)?.innerText.includes("第二次中断前")'), 'Second partial answer', 60000);
        await click('[aria-label="停止生成"]');
        await wait(() => page.evaluate('document.querySelectorAll(".cancelled-label").length===2'), 'Second stopped answer', 60000);
        await click('.continue-message');
        await wait(() => page.evaluate('document.querySelectorAll(".message-list .message-progress[data-state=complete]").length > 0'), 'Continued answer', 60000);
        const answer = await page.evaluate('[...document.querySelectorAll(".assistant-message-content")].at(-1)?.innerText||""');
        assert.match(answer, /已接上原任务，写入目标文件并通过语法验证/);
        assert.equal(await fs.readFile(path.join(workspace, 'continuation.js'), 'utf8'), 'export const ok = 1;\n');
        assert.equal(requestCounts.candidate, before.candidate);
        assert.equal(requestCounts.scoring, before.scoring);
        assert.equal(continuationWriters, 3);
        return { answer, fileWritten: true, commandExitCode: 0, candidateRequests: before.candidate, scoringRequests: before.scoring, continuationWriters };
      });
      }
      await check('中断前已有文件写入时，继续核对差异并完成原负责人复审', async () => {
        const task = taskInfo('write-continuation', 'main', 'main', 'write-continuation');
        await fs.writeFile(path.join(workspace, task.file), '', { flag: 'wx' });
        const bulk = path.join(workspace, 'unrelated');
        await fs.mkdir(bulk);
        // Keep the real PowerShell command within an intentionally partial project-wide scan.
        for (let index = 0; index <= 6000; index += 100) {
          const end = Math.min(index + 100, 6001);
          await Promise.all(Array.from({ length: end - index }, (_, offset) =>
            fs.writeFile(path.join(bulk, 'entry-' + (index + offset)), '', { flag: 'wx' })));
        }
        if (!writeContinuationOnly) await click('.reference-new-chat');
        await wait(() => page.evaluate('!document.querySelector(".message-list")'), 'Fresh write continuation chat');
        await value('[aria-label="输入工作内容"]', '[六模验收:write-continuation] 请实施 write-continuation.js 并验证。');
        await click('[aria-label="发送消息"]');
        await wait(() => task.stopped, 'Model received the completed write', 60000);
        const written = await fs.readFile(path.join(workspace, task.file), 'utf8');
        assert.equal(written, 'export const ok = 1;\n');
        const before = { candidates: requestCounts.candidate, scores: requestCounts.scoring };
        assert.ok(before.candidates >= 2 && before.scores >= 2);
        report.interruption = { before, bytesWritten: Buffer.byteLength(written), modelReceivedWriteResult: true };
        const savedReply = async () => {
          const saved = JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8'));
          return saved.conversations.find(chat => chat.id === writeContinuationChat)?.messages.at(-1);
        };
        let interrupted;
        if (writeContinuationOnly) {
          interrupted = await wait(async () => {
            const message = await savedReply();
            return message?.role === 'assistant' && message.finishedAt && message;
          }, 'Saved interruption after write');
          assert.match(interrupted.error, /ERR_.*(?:CLOSED|CHUNKED|RESET)|UND_ERR_SOCKET|响应流提前中断/);
          assert.equal(interrupted.resumable, true);
          report.interruption.error = interrupted.error;
        } else {
          await click('[aria-label="停止生成"]');
          await wait(() => page.evaluate('Boolean(document.querySelector(".cancelled-label"))'), 'Stopped after write', 60000);
        }
        await wait(() => page.evaluate('Boolean(document.querySelector(".task-file-changes")?.innerText.includes("记录不完整"))'), 'Partial file coverage displayed');
        await click('.continue-message');
        const state = await wait(() => page.evaluate('[...document.querySelectorAll(".message-list .message-progress")].at(-1)?.dataset.state')
          .then(value => ['complete', 'failed'].includes(value) && value), 'Reviewed continuation', 60000);
        const error = await page.evaluate('document.querySelector(".message-error")?.innerText');
        report.continuation = { state, error, requests: { ...requestCounts } };
        assert.equal(state, 'complete', error);
        const answer = await page.evaluate('[...document.querySelectorAll(".assistant-message-content")].at(-1)?.innerText||""');
        assert.match(answer, /已核对中断前写入的文件/);
        if (interrupted) {
          const finished = await wait(async () => {
            const message = await savedReply();
            return message?.content?.includes(answer) && message.finishedAt && message;
          }, 'Saved continuation after review');
          assert.equal(finished.id, interrupted.id);
        }
        assert.equal(await fs.readFile(path.join(workspace, task.file), 'utf8'), 'export const ok = 1;\n');
        assert.equal(await page.evaluate('document.querySelectorAll(".assistant-message").length'), 1);
        assert.equal(await page.evaluate('Boolean(document.querySelector(".task-file-changes .task-changes-actions button:first-child:disabled"))'), true);
        assert.equal(reviewCounts[task.name], 1);
        assert.deepEqual({ candidates: requestCounts.candidate, scores: requestCounts.scoring }, before);
        return { answer, commandExecutions: 1, reviewCount: reviewCounts[task.name], undoDisabled: true, completedCandidatesReused: true };
      });
    } else if (adaptive) {
      await check('六路默认启用，关闭选择保存且执行时不参与', async () => {
        await click('[aria-label="设置"]');
        await click('.settings-category', '模型与连接');
        await click('[role=tab]', '通用设置');
        const initial = await page.evaluate('[...document.querySelectorAll(".model-independent-row input")].map(e=>e.checked)');
        assert.deepEqual(initial, Array(6).fill(true));
        await click('[aria-label="模型5独立评判"]');
        await click('.model-save-button');
        await wait(() => page.evaluate('window.scodex.getModelConnection().then(c=>c.mode5IndependentEnabled===false)'), 'Disabled mode saved');
        await reload();
        await click('[aria-label="设置"]');
        await click('.settings-category', '模型与连接');
        await click('[role=tab]', '通用设置');
        assert.equal(await page.evaluate('document.querySelector("[aria-label=模型5独立评判]").checked'), false);
        const before = candidateRequests.mode5 || 0;
        const result = await execute(taskInfo('single', 'main', 'main', 'single'));
        assert.equal(requestCounts.scoring || 0, 0);
        assert.equal(candidateRequests.mode5 || 0, before);
        assert.equal(result.approvals, 0);
        assert.match(await fs.readFile(path.join(workspace, 'single.js'), 'utf8'), /ok = 1/);
        const title = await page.evaluate('document.querySelector(".composer-model-mode").title');
        assert.match(title, /负责汇总与实施，无需二次确认/);
        await click('[aria-label="设置"]');
        await click('.settings-category', '模型与连接');
        await click('[role=tab]', '通用设置');
        await click('[aria-label="模型5独立评判"]');
        await click('.model-save-button');
        await wait(() => page.evaluate('window.scodex.getModelConnection().then(c=>c.mode5IndependentEnabled===true)'), 'Enabled mode saved');
        return { ...result, defaultEnabled: 6, mode5ExcludedWhenOff: true, settingRestored: true };
      });
      await check('两路各自评分后保留全部达标候选，所选模式实施、原作者复审', async () => {
        const result = await execute(taskInfo('two', 'main', 'mode4', 'two'));
        assert.equal(requestCounts.scoring, 2);
        assert.equal(result.approvals, 0);
        assert.match(await fs.readFile(path.join(workspace, 'two.js'), 'utf8'), /ok = 1/);
        return result;
      });
      await check('所选模式候选不可用时拒绝由其他模式代写', async () => {
        const result = await execute(taskInfo('selected-unavailable', 'mode4', 'main', 'selected-unavailable'), 'failed');
        assert.equal(await fs.stat(path.join(workspace, 'selected-unavailable.js')).catch(() => null), null);
        return result;
      });
      await check('一名自评分者缺席时继续采用其他有效评分', async () => {
        const result = await execute(taskInfo('missing-score', 'mode4', 'mode6', 'missing-score'));
        assert.match(await fs.readFile(path.join(workspace, 'missing-score.js'), 'utf8'), /ok = 1/);
        return result;
      });
      await check('首次退回所选实施者，二次不达标由原负责人接手本人片段', async () => {
        const result = await execute(taskInfo('owner-takeover', 'mode4', 'mode6', 'takeover'));
        assert.ok(result.reviews >= 3);
        assert.match(await fs.readFile(path.join(workspace, 'owner-takeover.js'), 'utf8'), /ok = 1/);
        return result;
      });
    } else if (boundaryOnly) {
      await check('按请求审批时独立流程仍只有一个实施者，不开放任务转发或子任务写入', async () => {
        await page.evaluate('window.scodex.saveAgentSettings({approvalPolicy:"on-request"})');
        const result = await execute(taskInfo('single-writer', 'mode4', 'mode6', 'single-writer'));
        assert.match(await fs.readFile(path.join(workspace, 'single-writer.js'), 'utf8'), /ok = 1/);
        return { ...result, approvalPolicy: 'on-request', taskSendExposed: false, childWriterExposed: false };
      });
    } else {
    await check('常驻导航入口、页面跳转、更多菜单和导航历史', async () => {
      for (const label of ['主页', '最近', '定时任务', '设置']) { await click('[aria-label="' + label + '"]'); assert.equal(await page.evaluate('document.querySelector(' + json('[aria-label="' + label + '"]') + ').getAttribute("aria-current")'), 'page'); }
      await click('[aria-label="更多"]'); await wait(() => page.evaluate('Boolean(document.querySelector(".activity-menu"))'), 'More menu');
      const tools = await page.evaluate('[...document.querySelectorAll(".activity-menu button")].map(e=>e.textContent)'); assert.ok(tools.length >= 3);
      await click('[aria-label="最近"]'); await click('[aria-label="后退"]');
      await wait(() => page.evaluate('document.querySelector("[aria-label=设置]").getAttribute("aria-current")==="page"'), 'History target');
      assert.equal(await page.evaluate('document.querySelector("[aria-label=设置]").getAttribute("aria-current")'), 'page');
      const project = await page.evaluate('window.scodex.getAppState().then(s=>({id:s.activeProjectId,root:s.workspaceRoot}))');
      assert.equal(project.id, 'review-project'); assert.equal(path.resolve(project.root), workspace);
      return { entries: 5, tools, projectPreserved: true };
    });
    await check('六模式配置与独立评判开关集中可见', async () => {
      await click('.settings-category', '模型与连接');
      await click('[role=tab]', '通用设置');
      const enabled = await page.evaluate('[...document.querySelectorAll(".model-independent-row input")].map(e=>e.checked)');
      assert.deepEqual(enabled, Array(6).fill(true));
      assert.match(await page.evaluate('document.querySelector(".model-config-panel:not([hidden])")?.innerText || ""'), /独立工作与汇总/);
      for (const mode of MODEL_MODES) await click('[role=tab]', mode.label);
      return { modes: 6, switchesEnabled: enabled };
    });
    if (!minimal) await check('六路真实连接测试、模型列表和独立凭据路由', async () => {
      for (const mode of MODEL_MODES) {
        await click('[role=tab]', mode.label);
        await click('[aria-label="测试' + mode.label + '连接"]');
        await wait(() => page.evaluate('[...document.querySelectorAll(".model-config-panel:not([hidden]) [role=status]")].some(e=>e.textContent.includes("连接成功"))'), 'Probe ' + mode.id);
        const models = await page.evaluate('window.scodex.getModelConnection().then(c=>window.scodex.fetchModels({...c,modelChannel:' + json(mode.id) + '}))');
        assert.deepEqual(models.models, [mode.id + '-fixture']);
      }
      return { testedChannels: 6, lists: 6, secretReturned: false };
    });
    if (minimal) {
      await check('正式入口模型6实施、模型4归属复审与真实文件回读', async () => execute(taskInfo('formal-normal')));
    } else {
      for (const [index, mode] of MODEL_MODES.entries()) await check(mode.label + '原方案仅由本人复审，所选实施者唯一写入', async () => execute(taskInfo('owner-' + mode.role, mode.role, MODEL_MODES[(index + 2) % 6].role)));
      await check('首次不符退回唯一实施者整改并重新复审', async () => execute(taskInfo('writer-revise', 'mode4', 'mode6', 'revise')));
      await check('再次不符原负责人串行接手，拒绝读取其他文件并复审最新差异', async () => { const result = await execute(taskInfo('owner-takeover', 'mode4', 'mode6', 'takeover')); assert.ok(result.reviews >= 3); assert.match(await fs.readFile(path.join(workspace, 'owner-takeover.js'), 'utf8'), /ok = 1/); return result; });
      await check('接手后仍不符阻止完成；单路漏评不阻断其他有效评分', async () => {
        await execute(taskInfo('review-blocked', 'mode4', 'mode6', 'blocked'), 'failed');
        await execute(taskInfo('missing-score', 'mode4', 'mode6', 'missing-score'));
        assert.match(await fs.readFile(path.join(workspace, 'missing-score.js'), 'utf8'), /ok = 1/);
        return { blockedAfterTakeover: true, missingScoreWrites: 1 };
      });
    }
    await check('六种执行模式、导航可见性与窄窗口无横向溢出', async () => {
      await click('[aria-label="主页"]');
      const options = await page.evaluate('[...document.querySelectorAll(".composer-model-mode option")].map(e=>e.value)'); assert.deepEqual(options, MODEL_MODES.map(mode => mode.id));
      const views = [];
      for (const width of [1440, 1024, 600]) {
        await page.command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
        await page.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
        const dimensions = await page.evaluate('({width:innerWidth,scroll:document.documentElement.scrollWidth,rail:document.querySelector(".activity-rail").getBoundingClientRect().width,font:getComputedStyle(document.querySelector(".activity-menu")||document.querySelector(".activity-rail")).fontSize})');
        assert.ok(dimensions.rail > 30); assert.ok(dimensions.scroll <= width + 1, json(dimensions)); views.push(dimensions);
      }
      await page.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }); return views;
    });
    }
    const capture = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    await fs.writeFile(path.join(output, 'final-ui.png'), Buffer.from(capture.data, 'base64'));
    report.screenshot = path.join(output, 'final-ui.png'); report.requests = requestCounts; report.reviews = reviewCounts; report.status = '成功';
  } catch (error) {
    report.error = error.message;
    report.requests = requestCounts;
    if (page) report.failure = await page.evaluate(`({
      error: document.querySelector('.message-error')?.innerText,
      state: document.querySelector('.message-list .message-progress')?.dataset.state,
      fileCard: document.querySelector('.task-file-changes')?.innerText,
    })`).catch(() => null);
    throw error;
  } finally {
    if (page && app?.exitCode === null) {
      await page.evaluate('window.scodex.quitApp()').catch(() => {});
      await Promise.race([new Promise(resolve => app.once('exit', resolve)), new Promise(resolve => setTimeout(resolve, 5000))]);
      if (app.exitCode === null) app.kill();
    }
    socket?.close(); server?.closeAllConnections(); if (server?.listening) await new Promise(resolve => server.close(resolve));
    report.finishedAt = new Date().toISOString();
    if (report.status === '成功') { await fs.rm(fixture, { recursive: true }); report.cleanup = { fixture, status: '成功' }; }
    await fs.writeFile(path.join(output, 'actual-ui.json'), json(report, null, 2) + '\n');
  }
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
