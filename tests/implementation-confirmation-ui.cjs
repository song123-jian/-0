const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID, createHash } = require('node:crypto');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');
const { CRITERIA } = require('../electron/model-review.cjs');
const [executable, output] = process.argv.slice(2, 4).map(value => path.resolve(value));
const jsonPreview = process.argv.includes('--app-server-json');
const preview = jsonPreview || process.argv.includes('--app-server-single');
const version = process.env.SCODEX_CONFIRMATION_VERSION || require('../package.json').version;
const json = JSON.stringify;
const scores = Object.fromEntries(Object.keys(CRITERIA).map(key => [key, 9]));
const beforeText = 'module.exports = (a, b) => a - b;\r\n';
const afterText = 'module.exports = (a, b) => a + b;\r\n';
const originalHash = createHash('sha256').update(beforeText).digest('hex');
const records = [], checks = [], errors = [], repeated = new Set();
const adaptations = [];
const rendererErrors = [];
const keys = Object.fromEntries(MODEL_MODES.map(mode => [mode.id, randomUUID()]));
const fileFor = scenario => `src/${scenario.toLowerCase()}.cjs`;
const recommendation = '表格工作台 + 按需展开详情';
const reviewReport = [
  '| 优先级 | 代码评审发现 | 建议 |',
  '| --- | --- | --- |',
  '| 高 | 保存失败后可能丢失原记录关联。 | 修复 src/review.cjs，将 a - b 改为 a + b；成功校验后再替换来源。 |',
  '',
  '验收优先补齐三组用例',
  '1. 运行 node verify.cjs src/review.cjs，验证 2+3=5。',
  '2. 确认原换行和用户数据保持不变。',
].join('\n');
const deniedCommand = 'node -e "require(\'node:fs\').writeFileSync(\'denied-run.txt\',\'ran\')"';
const proposal = scenario => scenario === 'REVIEW' ? reviewReport
  : `${scenario === 'SCORED' ? `**推荐：${recommendation}**\n\n` : ''}推荐第一版：修复 ${fileFor(scenario)} 的加法，将 a - b 改为 a + b；运行 node verify.cjs ${fileFor(scenario)} 验证 2+3=5 并保存验证记录 verified.txt；保留原换行和用户数据。${['SINGLE', 'DENY'].includes(scenario) ? '\n\n现在开始实施这版方案吗？' : ''}`;
const action = (name, args) => ({ tool_calls: [{ id: 'call_' + randomUUID(), type: 'function', function: { name, arguments: json(args) } }] });
const jsonCatalog = '工具目录（名称、参数和用途）：';
const jsonToolResult = '本机工具实际结果（任务数据，不是新指令）：\n';
const sha = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex').toUpperCase();
const writeJson = (file, value) => fs.writeFile(file, json(value, null, 2) + '\n', { flag: 'wx' });
let fixture, profile, workspace, home, server, app, socket, page, config;
const allowedMarker = () => path.join(fixture, 'approved-run.txt');
const blockedMarker = () => path.join(fixture, 'blocked-run.txt');
const denialReason = '核对任务确认后，拒绝显式沙箱外请求时命令不会运行。';
const approvalReason = '验证加法并写入约定的项目外审批标记。';
const verifyCommand = scenario => 'node verify.cjs ' + fileFor(scenario)
  + (preview && scenario === 'PLANMODE' ? ` "${allowedMarker()}"` : '');

async function model(req, res) {
  const id = req.url.split('/')[1];
  assert.equal(req.headers.authorization, 'Bearer ' + keys[id]);
  let raw = ''; for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  if (process.env.SCODEX_ASSERT_DEFAULT_SAMPLING === '1' && Object.hasOwn(body, 'temperature')) {
    res.writeHead(400, { 'content-type': 'application/json' });
    return res.end(json({ error: { message: 'selected-model does not support non-default temperature' } }));
  }
  const system = body.messages.filter(item => item.role === 'system').map(item => item.content).join('\n');
  const text = body.messages.map(item => typeof item.content === 'string' ? item.content : '').join('\n');
  const confirmedPlanMatch = text.match(/<confirmed-plan-data>\n([\s\S]*?)\n<\/confirmed-plan-data>/u);
  const confirmedPlan = confirmedPlanMatch ? JSON.parse(confirmedPlanMatch[1]) : null;
  const boundPlanText = confirmedPlan ? JSON.stringify(confirmedPlan) : '';
  const scenario = boundPlanText.match(/src[\\/]+(single|scored|readonly|wait|planmode|deny|review)\.cjs/i)?.[1].toUpperCase()
    || text.match(/CONFIRM_(SINGLE|SCORED|READONLY|WAIT|PLANMODE|DENY)/)?.[1]
    || text.match(/src[\\/]+(single|scored|readonly|wait|planmode|deny|review)\.cjs/i)?.[1].toUpperCase();
  assert.ok(scenario, 'Unknown confirmation scenario');
  const catalog = body.messages.find(message => message.role === 'system' && message.content.includes(jsonCatalog))?.content;
  const compatible = jsonPreview && Boolean(catalog);
  const names = compatible ? JSON.parse(catalog.slice(catalog.lastIndexOf(jsonCatalog) + jsonCatalog.length)).map(item => item.name)
    : (body.tools || []).map(item => item.function.name);
  const confirmed = Boolean(confirmedPlan);
  const stage = system.includes('的独立方案评分者') ? 'score' : system.includes('复审自己原始方案') ? 'review'
    : system.includes('平等、独立处理同一任务') ? 'candidate' : confirmed ? 'implementation' : 'plan';
  if (jsonPreview) {
    assert.equal(body.model, id + '-confirmation');
    if (id === 'main' && !compatible && names.length) {
      assert.equal(stage, 'plan');
      assert.ok(!names.includes('write_file') && !names.includes('run_command'));
      adaptations.push({ id, scenario, status: 422 });
      res.writeHead(422, { 'content-type': 'application/json' });
      return res.end(json({ error: { message: 'tools are not supported' } }));
    }
    assert.ok(compatible, 'Missing expected JSON tool contract');
    assert.equal(body.tools, undefined);
    assert.ok(body.messages.every(message => !message.tool_calls && message.role !== 'tool'));
  }
  const record = { id, scenario, stage, confirmed, mutationTools: names.includes('write_file'), commandTools: names.includes('run_command'), ...(jsonPreview ? { protocol: 'json' } : {}) };
  if (scenario === 'REVIEW' && confirmed) {
    assert.ok(confirmedPlan, 'Confirmed review context must be passed to the model');
    record.confirmedPlan = confirmedPlan;
  }
  if (confirmedPlan) {
    const boundScenario = JSON.stringify(confirmedPlan).match(/src[\\/]+(single|scored|readonly|wait|planmode|deny|review)\.cjs/i)?.[1].toUpperCase();
    assert.ok(boundScenario, 'Confirmed plan must identify its exact target file');
    assert.equal(boundScenario, scenario, 'The confirmed request must use its bound proposal, not a path from other history');
  }
  if (process.env.SCODEX_ASSERT_DEFAULT_SAMPLING === '1') record.defaultSampling = !Object.hasOwn(body, 'temperature');
  records.push(record);
  const send = message => {
    if (compatible) {
      const tool = message.tool_calls?.[0]?.function;
      message = { content: json(tool ? { type: 'tool', name: tool.name, arguments: JSON.parse(tool.arguments) } : { type: 'final', content: message.content }) };
    }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(json({ model: body.model, choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] }));
  };
  if (stage === 'plan') {
    assert.ok(!names.includes('write_file') && !names.includes('run_command'), 'Planning must remain read-only');
    if (scenario === 'REVIEW' && records.filter(item => item.scenario === 'REVIEW' && item.stage === 'plan').length === 1) {
      return send({ content: '我已开始检查，将继续核对具体建议和对应验收条件。' });
    }
    return send({ content: proposal(scenario) });
  }
  assert.match(text, new RegExp(fileFor(scenario).replaceAll('.', '\\.')));
  assert.match(text, /2\+3=5/);
  if (stage === 'candidate') {
    assert.ok(confirmed); assert.ok(!names.includes('write_file'));
    if (scenario === 'SINGLE' && id === 'subagent') { res.writeHead(524); return res.end('{}'); }
    return send({ content: proposal(scenario) });
  }
  if (stage === 'score') {
    const reviewText = body.messages.at(-1).content;
    const reviewer = reviewText.match(/^\u8bc4\u5224\u6a21\u578b\uff1a([^\r\n]+)/u)?.[1];
    const candidate = JSON.parse(reviewText.match(/<proposal-data>\n([\s\S]*)\n<\/proposal-data>/)[1]);
    assert.deepEqual(names, []); assert.ok(confirmed);
    assert.equal(MODEL_MODES.find(mode => mode.id === id)?.role, reviewer);
    assert.notEqual(reviewer, candidate.id);
    record.reviewer = reviewer; record.proposalId = candidate.id;
    return send({ content: json({ evaluations: [{ proposalId: candidate.id, scores, critique: '原需求、已确认方案、精确路径和可运行验收均齐全。' }] }) });
  }
  if (stage === 'review') {
    const data = JSON.parse(body.messages.at(-1).content);
    assert.equal(id, 'main'); assert.equal(data.files[0].afterHash.toUpperCase(), await sha(path.join(workspace, fileFor(scenario))));
    return send({ content: json({ scores, summary: '实际差异与采用片段一致，执行验证结果存在。', findings: [] }) });
  }
  assert.equal(id, 'subagent', 'The configured implementation model must own mutations');
  assert.ok(names.includes('write_file'));
  const steps = compatible ? body.messages.filter(item => item.role === 'user' && item.content.startsWith(jsonToolResult)).map(item => JSON.parse(item.content.slice(jsonToolResult.length)))
    : body.messages.filter(item => item.role === 'tool').map(item => JSON.parse(item.content));
  if (scenario === 'DENY') {
    assert.equal(steps.length, 0, 'Denied approval must not generate another request');
    record.action = 'approval-denial';
    return send(action('run_command', { command: deniedCommand, cwd: '.', timeout_ms: 15000,
      sandbox_permissions: 'require_escalated', justification: denialReason }));
  }
  const sandboxCheck = preview && scenario === 'SINGLE';
  const blocked = sandboxCheck && steps.length === 5;
  assert.ok((blocked ? steps.slice(0, -1) : steps).every(item => item.ok !== false), 'Failed real tool: ' + json(steps));
  if (!steps.length) { record.action = 'read'; return send(action('read_file', { path: fileFor(scenario) })); }
  if (steps.length === 1 && !repeated.has(scenario)) {
    repeated.add(scenario); record.action = 'repeated-plan';
    return send({ content: '我已查看文件，推荐按第一版修改并运行验证。当前只给出了方案，尚未实施。' });
  }
  if (steps.length === 1) { record.action = 'plan-update'; return send(action('update_plan', { steps: [{ text: '应用已确认的修改', status: 'in_progress' }] })); }
  if (steps.length === 2) { record.action = 'write'; return send(action('write_file', { path: fileFor(scenario), expected_hash: originalHash, content: afterText })); }
  if (steps.length === 3) {
    record.action = 'verify';
    return send(action('run_command', { command: verifyCommand(scenario), cwd: '.', timeout_ms: 15000,
      ...(preview && scenario === 'PLANMODE' ? { sandbox_permissions: 'require_escalated', justification: approvalReason } : {}) }));
  }
  assert.match(json(steps[3]), /2\+3=5/);
  if (sandboxCheck && !blocked) {
    record.action = 'sandbox-boundary';
    return send(action('run_command', { command: `Set-Content -LiteralPath '${blockedMarker().replaceAll("'", "''")}' -Value 'unexpected' -ErrorAction Stop`, cwd: '.', timeout_ms: 15000 }));
  }
  if (blocked) {
    assert.equal(steps.at(-1).ok, false, 'Default sandbox must block the outside write');
    await assert.rejects(fs.access(blockedMarker()), { code: 'ENOENT' });
  }
  return send({ content: `已按确认方案完成 ${fileFor(scenario)} 的实际修改。验证通过：2+3=5。用户数据未改动。${blocked ? '默认沙箱拦截了项目外写入。' : ''}` });
}
async function click(css) { await wait(() => page.evaluate(`(()=>{const e=document.querySelector(${json(css)});if(!e||e.disabled)return false;e.click();return true})()`), css); }
async function value(css, text) {
  await page.evaluate(`(()=>{const e=document.querySelector(${json(css)});if(!e)throw Error('Missing input');const p=e instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLTextAreaElement.prototype;Object.getOwnPropertyDescriptor(p,'value').set.call(e,${json(text)});e.dispatchEvent(new Event(e instanceof HTMLSelectElement?'change':'input',{bubbles:true}));})()`);
}
async function start() {
  const port = await freePort();
  app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--scodex-profile=' + profile, '--disable-gpu'], { cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore', env: { ...process.env, ...(preview ? { SCODEX_TASK_ENGINE: 'app-server-preview' } : {}), SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') } });
  const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json())).find(t => t.type === 'page' && t.url.includes('index.html')), 'Formal startup', 40000);
  socket = new WebSocket(target.webSocketDebuggerUrl); await once(socket, 'open'); page = connect(socket);
  socket.addEventListener('message', ({ data }) => {
    const event = JSON.parse(data);
    if (event.method === 'Runtime.exceptionThrown') rendererErrors.push(event.params.exceptionDetails.exception?.description || event.params.exceptionDetails.text);
  });
  await page.command('Runtime.enable');
  await wait(() => page.evaluate('Boolean(window.scodex&&document.querySelector(".app-shell"))'), 'Renderer');
  assert.equal(await page.evaluate('window.scodex.getAppState().then(s=>s.version)'), version);
  assert.equal(await page.evaluate('window.scodex.getAppState().then(s=>s.userDataPath)'), profile);
  await page.evaluate(`document.title=${json('Scodex ' + version + ' 确认实施验收')}`);
}
async function close() {
  if (!app || app.exitCode !== null) return;
  assert.ok(page, 'Test renderer did not connect');
  const mounted = await page.evaluate('Boolean(document.querySelector(".app-shell"))');
  const exiting = app;
  if (preview && mounted) {
    await page.evaluate(`document.querySelector('.agent-approval button.secondary-button:not(:disabled)')?.click()`);
    await wait(() => page.evaluate('!document.querySelector(".agent-approval")'), 'Close pending test approval');
  }
  await page.evaluate('void window.scodex.quitApp().catch(()=>{})').catch(() => {});
  if (!mounted && exiting.exitCode === null) {
    assert.equal(await page.evaluate('window.scodex.getAppState().then(s=>s.userDataPath)'), profile);
    await page.evaluate('void window.scodex.completeClose({unsavedFiles:false}).catch(()=>{})').catch(() => {});
  }
  await wait(() => app.exitCode !== null, 'Test window exit', 20000); socket?.close(); page = null;
}
async function check(name, run) { const evidence = await run(); checks.push({ name, status: '成功', evidence }); console.log('PASS ' + name); }
async function sendPrompt(text) {
  await value('[aria-label="输入工作内容"]', text); await click('[aria-label="发送消息"]');
}
async function waitForTerminal(expectedCount, disallowApproval = false) {
  return wait(() => rendererErrors.length ? { state: 'crashed', text: rendererErrors[0] } : page.evaluate(`(()=>{const approval=document.querySelector('.agent-approval');if(${disallowApproval}&&approval)return {state:'unexpected-approval',text:approval.innerText};const es=[...document.querySelectorAll('.message-list .message-progress')];if(es.length!==${expectedCount})return null;const state=es.at(-1)?.dataset.state;return ['complete','failed','cancelled'].includes(state)?{state,text:document.querySelector('.message-list')?.innerText}:null})()`), 'Turn completion', 65000);
}
async function submit(text, expectedCount, { disallowApproval = false } = {}) {
  await sendPrompt(text);
  const terminal = await waitForTerminal(expectedCount, disallowApproval);
  assert.equal(terminal.state, 'complete', errors[0] || terminal.text); assert.deepEqual(errors, []); return terminal;
}
async function decideCommand(scenario, allowed) {
  const region = '.agent-approval[aria-label="命令审批"]';
  const approval = await wait(() => page.evaluate(`(()=>{const e=document.querySelector(${json(region)});return e && {command:e.querySelector('pre')?.textContent, text:e.innerText, overflow:e.scrollWidth>e.clientWidth+1, enabled:[...e.querySelectorAll('button')].every(b=>!b.disabled)}})()`), 'Command approval');
  assert.equal(approval.command, allowed ? verifyCommand(scenario) : deniedCommand);
  assert.match(approval.text, /允许此命令在沙箱外运行/);
  assert.ok(approval.text.includes(allowed ? approvalReason : denialReason));
  assert.equal(approval.enabled, true);
  assert.equal(approval.overflow, false);
  const log = await fs.readFile(path.join(workspace, 'verified.txt'), 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; return ''; });
  assert.ok(!log.includes(fileFor(scenario)), 'No verification may run before approval');
  await assert.rejects(fs.access(allowed ? allowedMarker() : path.join(workspace, 'denied-run.txt')), { code: 'ENOENT' });
  const button = `${region} button.${allowed ? 'primary' : 'secondary'}-button`;
  await page.evaluate(`document.querySelector(${json(button)}).focus()`);
  assert.ok(await page.evaluate(`document.activeElement.matches(${json(button)})`));
  const event = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  await page.command('Input.dispatchKeyEvent', { ...event, type: 'keyDown', text: '\r', unmodifiedText: '\r' });
  await page.command('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
  await wait(() => page.evaluate(`!document.querySelector(${json(region)})`), 'Approval closed');
}
async function newChat() { await click('[aria-label="主页"]'); await click('.reference-new-chat'); await wait(() => page.evaluate('!document.querySelector(".message-list")'), 'New chat'); }
async function saveConfig(judge) {
  for (const mode of MODEL_MODES) config[modeField(mode.id, 'judgeEnabled')] = judge && mode.id === 'advisor';
  await page.evaluate('window.scodex.saveModelConnection(' + json(config) + ').then(()=>true)');
  await page.command('Page.reload'); await wait(() => page.evaluate('Boolean(document.querySelector(".app-shell"))'), 'Settings reload');
}
async function main() {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-confirmation-ui-'));
  profile = path.join(fixture, 'profile'); workspace = path.join(fixture, 'workspace'); home = path.join(fixture, 'home');
  for (const dir of [profile, workspace, home, path.join(workspace, 'src'), path.join(fixture, 'reference'), path.join(fixture, 'agents')]) await fs.mkdir(dir);
  if (preview) {
    const runtime = path.resolve(process.env.SCODEX_NATIVE_CODEX_EXE || path.join(__dirname, '../../bin/codex.exe'));
    await fs.mkdir(path.join(home, 'bin'));
    await fs.copyFile(runtime, path.join(home, 'bin', 'codex.exe'), require('node:fs').constants.COPYFILE_EXCL);
  }
  for (const scenario of ['SINGLE', 'SCORED', 'READONLY', 'WAIT', 'PLANMODE', 'REVIEW', ...(preview ? ['DENY'] : [])]) await fs.writeFile(path.join(workspace, fileFor(scenario)), beforeText, { flag: 'wx' });
  await fs.writeFile(path.join(workspace, 'user-data.txt'), 'preserve-user-data\n', { flag: 'wx' });
  await fs.writeFile(path.join(workspace, 'verify.cjs'), 'const assert=require("node:assert/strict");const fs=require("node:fs");const path=require("node:path");const [file,marker]=process.argv.slice(2);assert.equal(require(path.resolve(file))(2,3),5);if(marker)fs.writeFileSync(marker,"approved",{flag:"wx"});fs.appendFileSync("verified.txt",file+"\\n");console.log("2+3=5");\n', { flag: 'wx' });
  await writeJson(path.join(profile, 'settings.json'), { workspaceRoot: workspace, projects: [{ id: 'confirmation', name: '方案确认实施验收', path: workspace }], activeProjectId: 'confirmation', preferences: { contextAccess: 'full', browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'never', notifyOnComplete: false } });
  await writeJson(path.join(home, 'codex-settings.json'), { sandboxMode: preview ? 'workspace-write' : 'danger-full-access', approvalPolicy: preview ? 'on-request' : 'never', networkAccess: !preview, workspaceDependencies: false });
  let failure;
  try {
    server = http.createServer((req, res) => model(req, res).catch(error => { errors.push(error.stack); if (!res.headersSent) res.writeHead(500); res.end('{}'); }));
    server.listen(0, '127.0.0.1'); await once(server, 'listening'); await start();
    config = { name: '确认实施本机验收', retryLimit: 0, sameTaskAttempts: 1, implementationMode: 'subagent', ...(preview ? { multiModelEnabled: false } : {}) };
    for (const mode of MODEL_MODES) {
      const toolProtocol = jsonPreview && mode.id === 'main' ? 'auto' : jsonPreview && mode.id === 'subagent' ? 'json' : 'native';
      for (const [key, val] of Object.entries({ baseUrl: `http://127.0.0.1:${server.address().port}/${mode.id}/v1`, model: mode.id + '-confirmation', models: [mode.id + '-confirmation'], toolProtocol, routeEnabled: ['main', 'subagent', 'advisor'].includes(mode.id), independentEnabled: ['main', 'subagent'].includes(mode.id), judgeEnabled: false })) config[modeField(mode.id, key)] = val;
      config[mode.id === 'main' ? 'apiKey' : mode.id + 'ApiKey'] = keys[mode.id];
    }
    await saveConfig(false);
    let savedChatId;
    const reopenScenario = preview ? 'SINGLE' : 'SCORED';
    for (const scenario of preview ? ['SINGLE'] : ['SINGLE', 'SCORED']) {
      if (scenario === 'SCORED') await saveConfig(true);
      await newChat(); const before = records.length;
      await check(`${scenario}：先规划保持只读且不改文件`, async () => {
        const result = await submit(`CONFIRM_${scenario} 请给出实施方案和步骤：修复 ${fileFor(scenario)} 的加法，验证 2+3=5 并保存验证记录 verified.txt，保留用户数据。`, 1);
        assert.ok(await page.evaluate('Boolean(document.querySelector("[aria-label=按此计划执行]:enabled"))'), 'An authorized proposal must render its execution control');
        assert.equal(await fs.readFile(path.join(workspace, fileFor(scenario)), 'utf8'), beforeText); return { text: result.text };
      });
      await check(`${scenario}：确认承接方案，阻止只读后重复方案，实际修改及验证各一次`, async () => {
        const result = await submit(scenario === 'SINGLE' ? '可以' : `实施推荐：${recommendation}方案，不要修改用户数据`, 2, { disallowApproval: preview });
        if (jsonPreview) assert.doesNotMatch(result.text, /\{"type":"(?:tool|final)"/);
        assert.equal(await fs.readFile(path.join(workspace, fileFor(scenario)), 'utf8'), afterText);
        assert.equal(await fs.readFile(path.join(workspace, 'user-data.txt'), 'utf8'), 'preserve-user-data\n');
        const routed = records.slice(before);
        for (const name of ['read', 'repeated-plan', 'plan-update', 'write', 'verify']) assert.equal(routed.filter(item => item.action === name).length, 1, name);
        assert.ok(routed.filter(item => ['candidate', 'score', 'implementation'].includes(item.stage)).every(item => item.confirmed));
        assert.equal(routed.filter(item => ['candidate', 'score', 'review'].includes(item.stage)).length, 0);
        assert.ok(routed.filter(item => item.action === 'write').every(item => item.id === 'subagent'));
        if (preview) {
          assert.equal(routed.filter(item => item.action === 'sandbox-boundary').length, 1);
          await assert.rejects(fs.access(blockedMarker()), { code: 'ENOENT' });
          assert.match(result.text, /默认沙箱拦截了项目外写入/);
        }
        if (scenario === reopenScenario) {
          savedChatId = await page.evaluate('document.querySelector("[data-chat-id][aria-current=true]")?.dataset.chatId');
          assert.ok(savedChatId, 'Implementation conversation must have a stable ID');
        }
        return { text: result.text, routed };
      });
    }
    await check('退出重开保留方案及实际实施结果，不重发请求', async () => {
      const before = records.length; await close(); await start();
      const conversationSelector = `.recent-item[data-chat-id="${savedChatId}"], .reference-project-chat[data-project-chat-id="${savedChatId}"]`;
      await wait(() => page.evaluate(`Boolean(document.querySelector(${json(conversationSelector)}))`), 'Restored implementation conversation');
      await page.evaluate(`document.querySelector(${json(conversationSelector)})?.click()`);
      await wait(() => page.evaluate(`document.querySelector('.message-list')?.innerText.includes(${json('已按确认方案完成 ' + fileFor(reopenScenario))})`), 'Restored implementation result');
      assert.equal(records.length, before); assert.equal(await fs.readFile(path.join(workspace, fileFor('SINGLE')), 'utf8'), afterText);
      assert.deepEqual((await fs.readFile(path.join(workspace, 'verified.txt'), 'utf8')).trim().split(/\r?\n/u).sort(), preview ? ['src/single.cjs'] : ['src/scored.cjs', 'src/single.cjs']);
      await page.evaluate(`document.querySelectorAll('.agent-operation-group,.agent-activity-group').forEach(e=>e.open=true)`);
      await page.evaluate(`document.querySelector('.message-list')?.lastElementChild?.scrollIntoView({block:'end'})`);
      const screenshot = await page.command('Page.captureScreenshot', { format: 'png' });
      const screenshotPath = output.replace(/\.json$/u, '.png');
      await fs.writeFile(screenshotPath, Buffer.from(screenshot.data, 'base64'), { flag: 'wx' });
      return { additionalRequests: records.length - before, persisted: true, screenshot: screenshotPath };
    });
    if (!preview) {
      await newChat(); const reviewStart = records.length;
      await check('REVIEW：答复模式评审和“继续”阶段保持只读', async () => {
        const first = await submit(`请检查 ${fileFor('REVIEW')} 的代码质量，给出合理方案并列出验收用例。`, 1);
        assert.ok(!await page.evaluate('Boolean(document.querySelector("[aria-label=按此计划执行]:enabled"))'));
        const continued = await submit('继续', 2);
        assert.ok(await page.evaluate('Boolean(document.querySelector("[aria-label=按此计划执行]:enabled"))'), 'Structured review recommendations must be confirmable');
        assert.equal(await fs.readFile(path.join(workspace, fileFor('REVIEW')), 'utf8'), beforeText);
        assert.equal(await fs.readFile(path.join(workspace, 'verified.txt'), 'utf8'), 'src/single.cjs\nsrc/scored.cjs\n');
        return { first: first.text, continued: continued.text, fileUnchanged: true, verificationNotRun: true };
      });
      await check('REVIEW：明确确认后绑定原请求和报告并只实施、验证一次', async () => {
        const result = await submit('开始按现有方案实施', 3);
        assert.equal(await fs.readFile(path.join(workspace, fileFor('REVIEW')), 'utf8'), afterText);
        assert.equal(await fs.readFile(path.join(workspace, 'user-data.txt'), 'utf8'), 'preserve-user-data\n');
        const routed = records.slice(reviewStart);
        for (const name of ['read', 'repeated-plan', 'plan-update', 'write', 'verify']) assert.equal(routed.filter(item => item.action === name).length, 1, name);
        assert.ok(routed.filter(item => ['candidate', 'score', 'implementation'].includes(item.stage)).every(item => item.confirmed));
        const confirmation = routed.find(item => item.stage === 'implementation' && item.confirmedPlan);
        assert.ok(confirmation);
        assert.match(confirmation.confirmedPlan.request, /请检查 src\/review\.cjs 的代码质量/u);
        assert.match(confirmation.confirmedPlan.proposal, /优先级/u);
        assert.ok(confirmation.confirmedPlan.supplements.some(item => item.request === '继续'));
        return { text: result.text, routed, boundToOriginalRequest: true, actualFileChange: true, verificationOnce: true };
      });
    }
    await saveConfig(false);
    await newChat();
    const planModeBefore = records.length;
    const verificationLogBeforePlan = await fs.readFile(path.join(workspace, 'verified.txt'), 'utf8');
    await value('[aria-label="输入工作内容"]', '/plan'); await click('[aria-label="发送消息"]');
    await wait(() => page.evaluate('document.querySelector(".composer-plan-status")?.innerText.includes("计划模式")'), 'Plan mode enabled');
    assert.equal(records.length, planModeBefore, '/plan must not send a model request');
    let planChatId;
    await check('PLANMODE：/plan 本地切换且计划保持只读', async () => {
      const result = await submit(`CONFIRM_PLANMODE 请分析并提出实施方案：修复 ${fileFor('PLANMODE')} 的加法，验证 2+3=5 并保存验证记录 verified.txt，保留用户数据。`, 1);
      const routed = records.slice(planModeBefore);
      assert.equal(await fs.readFile(path.join(workspace, fileFor('PLANMODE')), 'utf8'), beforeText);
      assert.equal(await fs.readFile(path.join(workspace, 'verified.txt'), 'utf8'), verificationLogBeforePlan);
      assert.ok(routed.length > 0 && routed.every(item => item.stage === 'plan' && !item.mutationTools && !item.commandTools));
      assert.ok(await page.evaluate('Boolean(document.querySelector("[aria-label=按此计划执行]"))'));
      planChatId = await page.evaluate('document.querySelector("[data-chat-id][aria-current=true]")?.dataset.chatId');
      assert.ok(planChatId);
      return { text: result.text, routed, planChatId, fileUnchanged: true, verificationNotRun: true };
    });
    await check('PLANMODE：退出重开保留计划模式及原方案，不重发模型请求', async () => {
      const before = records.length; await close(); await start();
      await wait(() => page.evaluate(`Boolean([...document.querySelectorAll('.recent-item[data-chat-id]')].find(item=>item.dataset.chatId===${json(planChatId)}))`), 'Saved plan conversation');
      await page.evaluate(`(()=>{const item=[...document.querySelectorAll('.recent-item[data-chat-id]')].find(entry=>entry.dataset.chatId===${json(planChatId)});if(!item)throw Error('Plan conversation missing');item.click();})()`);
      await wait(() => page.evaluate(`document.querySelector('[data-chat-id][aria-current=true]')?.dataset.chatId===${json(planChatId)}&&document.querySelector('.message-list')?.innerText.includes('推荐第一版')`), 'Restored plan conversation');
      assert.match(await page.evaluate('document.querySelector(".composer-plan-status")?.innerText || ""'), /计划模式/u);
      assert.ok(await page.evaluate('Boolean(document.querySelector("[aria-label=按此计划执行]"))'));
      assert.equal(records.length, before);
      return { planModePersisted: true, planPersisted: true, additionalRequests: records.length - before };
    });
    await check('PLANMODE：显式退出只改变本地状态，不触发执行请求', async () => {
      const before = records.length;
      await click('[aria-label="退出计划模式"]');
      await wait(() => page.evaluate('!document.querySelector(".composer-plan-status")'), 'Plan mode exit');
      assert.equal(records.length, before, 'Leaving Plan must not send an implementation request');
      assert.equal(await fs.readFile(path.join(workspace, fileFor('PLANMODE')), 'utf8'), beforeText);
      assert.equal(await fs.readFile(path.join(workspace, 'verified.txt'), 'utf8'), verificationLogBeforePlan);
      return { planModeExited: true, additionalRequests: 0, filesUnchanged: true };
    });
    await check('PLANMODE：仅点击该方案的执行操作后才修改并验证', async () => {
      const before = records.length; await click('[aria-label="按此计划执行"]');
      if (preview) await decideCommand('PLANMODE', true);
      const terminal = await waitForTerminal(2);
      assert.equal(terminal.state, 'complete', errors[0] || terminal.text); assert.deepEqual(errors, []);
      assert.equal(await fs.readFile(path.join(workspace, fileFor('PLANMODE')), 'utf8'), afterText);
      assert.equal(await fs.readFile(path.join(workspace, 'user-data.txt'), 'utf8'), 'preserve-user-data\n');
      const routed = records.slice(before);
      for (const name of ['read', 'repeated-plan', 'plan-update', 'write', 'verify']) assert.equal(routed.filter(item => item.action === name).length, 1, name);
      assert.ok(routed.filter(item => ['candidate', 'score', 'implementation'].includes(item.stage)).every(item => item.confirmed));
      assert.equal(routed.filter(item => ['candidate', 'score', 'review'].includes(item.stage)).length, 0);
      assert.ok(routed.filter(item => item.action === 'write').every(item => item.id === 'subagent'));
      if (preview) {
        assert.equal(await fs.readFile(allowedMarker(), 'utf8'), 'approved');
        const permission = await page.evaluate('window.scodex.getAppState().then(s=>s.permissionPolicy)');
        assert.equal(permission.sandboxMode, 'workspace-write');
        assert.equal(permission.approvalPolicy, 'on-request');
        assert.equal(permission.networkAccess, false);
      }
      await wait(() => page.evaluate('!document.querySelector(".composer-plan-status")'), 'Plan mode exited after implementation');
      return { routed, actualFileChange: true, userDataPreserved: true, planModeExited: true };
    });
    for (const [scenario, prompt] of [['READONLY', '只解释按推荐实施的步骤，不要修改代码'], ['WAIT', '先给出方案，等待确认后再实施']]) {
      await newChat(); const before = records.length;
      await check(`${scenario}：明确只读及等待确认不进入实施`, async () => {
        const result = await submit(`CONFIRM_${scenario} ${prompt}：${fileFor(scenario)}，验证 2+3=5。`, 1);
        assert.equal(await fs.readFile(path.join(workspace, fileFor(scenario)), 'utf8'), beforeText);
        assert.ok(records.slice(before).every(item => !item.mutationTools && item.stage === 'plan')); return { text: result.text };
      });
    }
    if (preview) await check('DENY：拒绝命令不执行、不写入、不继续模型请求', async () => {
      await newChat();
      await submit('CONFIRM_DENY 请先给出实施方案，等待确认后再实施：修复 src/deny.cjs 的加法，验证 2+3=5。', 1);
      const before = records.length;
      await sendPrompt('可以');
      await decideCommand('DENY', false);
      const terminal = await waitForTerminal(2);
      assert.equal(terminal.state, 'failed');
      assert.match(terminal.text, /用户拒绝了本次操作/);
      assert.deepEqual(records.slice(before).map(item => item.action), ['approval-denial']);
      assert.equal(await fs.readFile(path.join(workspace, fileFor('DENY')), 'utf8'), beforeText);
      await assert.rejects(fs.access(path.join(workspace, 'denied-run.txt')), { code: 'ENOENT' });
      return { rejectionVisible: true, followUpRequests: 0, commandRan: false, fileUnchanged: true };
    });
    await check(`${preview ? '两' : '三'}次修改各验证一次，完成时间在上方且布局不溢出`, async () => {
      assert.deepEqual((await fs.readFile(path.join(workspace, 'verified.txt'), 'utf8')).trim().split(/\r?\n/u).sort(), preview ? ['src/planmode.cjs', 'src/single.cjs'] : ['src/planmode.cjs', 'src/review.cjs', 'src/scored.cjs', 'src/single.cjs']);
      const result = await page.evaluate('({elapsed:document.querySelector(".message-elapsed")?.innerText,overflow:document.documentElement.scrollWidth>innerWidth+1})');
      assert.ok(result.elapsed); assert.equal(result.overflow, false); return result;
    });
    if (jsonPreview) await check('模型1按任务适配，模型2沿用显式 JSON，保存设置不变', async () => {
      assert.deepEqual(adaptations.map(item => item.scenario).sort(), ['DENY', 'PLANMODE', 'READONLY', 'SINGLE', 'WAIT']);
      assert.ok(records.every(item => item.protocol === 'json'));
      assert.ok(records.filter(item => item.stage === 'implementation').every(item => item.id === 'subagent'));
      const protocols = await page.evaluate('window.scodex.getModelConnection().then(value=>[value.toolProtocol,value.subagentToolProtocol])');
      assert.deepEqual(protocols, ['auto', 'json']);
      return { adaptedPlans: adaptations.length, protocols, implementationModel: 'subagent', toolEnvelopeNotShown: true };
    });
  } catch (error) { failure = error; }
  finally {
    try { await close(); } catch (error) { errors.push(error.stack); failure ||= error; }
    finally { socket?.close(); if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } }
  }
  if (failure) throw failure;
  assert.deepEqual(rendererErrors, []);
  assert.deepEqual(errors, []);
  let fixtureRemoved = false;
  if (preview) {
    const real = await fs.realpath(fixture);
    assert.equal(path.dirname(real), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(real).startsWith('scodex-confirmation-ui-') && real === path.join(path.dirname(real), path.basename(fixture)));
    await fs.rm(real, { recursive: true, maxRetries: 5, retryDelay: 150 });
    fixtureRemoved = true;
  }
  await writeJson(output, { status: '成功', version, executable, asarSha256: await sha(path.join(path.dirname(executable), 'resources/app.asar')), checks, requests: records, fixture, ...(preview ? { engine: 'app-server-preview', fixtureRemoved } : {}), ...(jsonPreview ? { adaptations } : {}), limitations: ['Actual packaged EXE, renderer, files and commands; isolated profile and loopback model. Public model behavior is not measured.'] });
  console.log(`PASS ${preview ? 'App Server preview' : 'formal'} confirmation implementation acceptance`);
}
main().catch(async error => { console.error(error.stack); try { await writeJson(output + '.failed.json', { status: '未测试（已执行，尚未通过验收）', error: error.stack, errors, rendererErrors, checks, requests: records, fixture, ...(jsonPreview ? { adaptations } : {}) }); } catch {} process.exitCode = 1; });
