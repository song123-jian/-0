const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { connect, wait } = require('./agent-workflow-ui.cjs');
const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');

const exe = path.normalize(process.argv[2] || '.');
assert.equal(process.platform, 'win32');
assert.ok(path.isAbsolute(exe) && /[\\/]candidate-r\d+[\\/]win-unpacked[\\/][^\\/]+\.exe$/i.test(exe), 'Use an isolated packaged candidate');
const version = require('../package.json').version;
const includeSystem = process.argv.includes('--system');
const includePrompt = process.argv.includes('--prompt-execution');
const includeStart = process.argv.includes('--session-start');
assert.ok([includeSystem, includePrompt, includeStart].filter(Boolean).length < 2);
const report = { executable: exe, version, environment: `${os.platform()} ${os.release()} ${os.arch()}`, checks: [] };
const json = JSON.stringify;
const section = '[aria-label="已配置的钩子"]';
const refresh = '[aria-label="重新加载钩子"]';
const toggle = '[role="switch"][aria-label="允许使用已安装的插件"]';
let app, page, socket, fixture, profile, projects, modelServer;

async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, json(value));
}
const hook = command => ({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } });
async function sha(file) {
  const hash = createHash('sha256');
  for await (const block of createReadStream(file)) hash.update(block);
  return hash.digest('hex');
}
const one = sel => `document.querySelector(${json(sel)})`;
const exited = () => app.exitCode !== null || app.signalCode !== null;
async function click(sel, text) {
  const target = text ? `[...document.querySelectorAll(${json(sel)})].find(e=>e.textContent.trim()===${json(text)})` : one(sel);
  const point = await wait(() => page.evaluate(`(()=>{const e=${target}; if(!e?.getClientRects().length || e.disabled) return false;
    e.scrollIntoView({block:'center',behavior:'instant'}); const r=e.getBoundingClientRect(), x=r.x+r.width/2, y=r.y+r.height/2;
    return e.contains(document.elementFromPoint(x,y)) ? {x,y} : false;})()`), text || sel);
  for (const type of ['mousePressed', 'mouseReleased']) await page.command('Input.dispatchMouseEvent', { ...point, type, button: 'left', clickCount: 1 });
}
async function launch() {
  const portFile = path.join(profile, 'DevToolsActivePort');
  await fs.rm(portFile, { force: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(OPENAI|CODEX|SCODEX|CHATGPT|PORTABLE_EXECUTABLE)_|KEY|TOKEN|COOKIE|SECRET|PASSWORD|AUTH|PROXY/i.test(key)));
  app = spawn(exe, ['--user-data-dir=' + profile, '--remote-debugging-port=0', '--disable-gpu'], {
    windowsHide: true, stdio: 'ignore', env: { ...env, SCODEX_HOME: path.join(fixture, 'home'), SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'),
      SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents'), ProgramData: path.join(fixture, 'ProgramData'),
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1' },
  });
  await new Promise((resolve, reject) => { app.once('spawn', resolve); app.once('error', reject); });
  const port = await wait(async () => Number((await fs.readFile(portFile, 'utf8')).split(/\r?\n/, 1)[0]), 'Candidate DevTools port', 45000);
  const target = await wait(async () => (await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json())).find(t => t.type === 'page' && t.url.startsWith('file:')), 'Packaged workbench');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket);
  await wait(() => page.evaluate('document.querySelectorAll("[data-project-id]").length === 2'), 'Two isolated projects');
  assert.equal(await page.evaluate('window.scodex.getAppState().then(s=>s.version)'), version);
}
async function stop() {
  try {
    if (app?.pid && !exited()) {
      if (page) await page.evaluate('window.scodex.quitApp()').catch(() => {});
      try { await wait(exited, 'Candidate exit', 9000); }
      catch (error) { app.kill(); await wait(exited, 'Candidate stopped', 6000); throw error; }
    }
  } finally { socket?.close(); page = null; socket = null; }
}
async function openHooks() {
  await click('.settings-activity');
  await click('.settings-category', '钩子');
}
async function selectProject(id) {
  await click('[aria-label="主页"]');
  await click(`[data-project-id=${json(id)}]`);
  await wait(() => page.evaluate(`window.scodex.getAppState().then(s=>s.workspaceRoot===${json(projects.find(p => p.id === id).path)})`), id + ' active');
}
async function rows(expected, system = includeSystem ? ['system JSON', 'system TOML', 'managed policy'] : []) {
  const results = await wait(() => page.evaluate(`(()=>{const e=${one(section)}; if(!e || e.getAttribute('aria-busy')!=='false') return false;
    return Array.from(e.querySelectorAll('.settings-row'),r=>({command:r.querySelector('pre')?.textContent, source:r.querySelector('p')?.textContent}));})()`), 'Hooks loaded');
  assert.deepEqual(results.map(r => r.command).sort(), [...expected, ...system].sort());
  return results;
}
async function setPlugins(enabled) {
  await click('.settings-category', '常规');
  await click(toggle);
  await wait(() => page.evaluate(`${one(toggle)}?.getAttribute('aria-checked')===${json(String(enabled))}`), 'Plugin toggle UI');
  await wait(async () => JSON.parse(await fs.readFile(path.join(profile, 'settings.json'), 'utf8')).preferences.pluginsEnabled === enabled, 'Plugin toggle saved to disk');
  await click('.settings-category', '钩子');
}
function pass(scenario, evidence) {
  report.checks.push({ scenario, status: '成功', evidence });
  console.log('PASS ' + scenario);
}

const mockModel = 'isolated-prompt-hook';
const stopped = '[aria-label="停止生成"]';
const inputBox = '[aria-label="输入工作内容"]';
const trustRecord = () => path.join(profile, 'trusted-prompt-hooks.json');
const row = (scope, event = 'UserPromptSubmit', group = 0) => `[data-hook-id=${json(`${scope}:hooks.json:${event}:${group}:0`)}]`;
const hookButton = (scope, trusted, ...match) => `${row(scope, ...match)} [aria-label=${json(trusted ? '撤销信任' : '信任此钩子')}]`;
const fixtureReply = '本机钩子验收回执';

function promptConfig(marker, user = false) {
  const command = [
    '$event = [Console]::In.ReadToEnd() | ConvertFrom-Json',
    `$record = Join-Path (Get-Location) '${marker}.jsonl'`,
    '$event | Add-Member -NotePropertyName test_pid -NotePropertyValue $PID',
    '[IO.File]::AppendAllText($record, ($event | ConvertTo-Json -Compress) + "`n", [Text.UTF8Encoding]::new($false))',
    ...(!user ? [
      'if ($event.prompt -like "*BLOCK_JSON*") { [Console]::WriteLine(\'{"decision":"block","reason":"JSON 阻止验收"}\'); exit 0 }',
      'if ($event.prompt -like "*STOP_JSON*") { [Console]::WriteLine(\'{"continue":false,"stopReason":"停止验收"}\'); exit 0 }',
      'if ($event.prompt -like "*BLOCK_STDERR*") { [Console]::Error.WriteLine("stderr 阻止验收"); exit 2 }',
      'if ($event.prompt -like "*CANCEL_HOOK*") { Start-Sleep -Seconds 45 }',
      `[Console]::WriteLine('{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"${marker} 当前轮资料"}}')`,
    ] : [
      'if ($event.prompt -like "*CONTEXT_LIMIT*") { [Console]::Write(("x" * 24000)); exit 0 }',
      `[Console]::WriteLine('${marker} 用户资料')`,
    ]),
  ].join('\n');
  return { hooks: { UserPromptSubmit: [{ matcher: 'intentionally-not-matched', hooks: [{ type: 'command', commandWindows: command, timeout: 55 }] }] } };
}

async function promptRecords(project, marker) {
  try { return (await fs.readFile(path.join(project.path, marker + '.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line)); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return []; }
}

async function hookState(scope, trusted, ...match) {
  await wait(() => page.evaluate(`(()=>{const s=${one(section)}, b=${one(hookButton(scope, trusted, ...match))}; return s?.getAttribute('aria-busy')==='false' && Boolean(b && !b.disabled);})()`), `${scope} ${match.join(' ')} hook trust ${trusted}`);
}

async function approveHook(scope, ...match) {
  await hookState(scope, false, ...match);
  await click(hookButton(scope, false, ...match));
  await click(`${row(scope, ...match)} button`, '确认信任');
  await hookState(scope, true, ...match);
}

async function beginPrompt(text, planMode = false, chatId = '') {
  await click('[aria-label="主页"]');
  await click(chatId ? `button[data-chat-id=${json(chatId)}]` : '.reference-new-chat');
  if (planMode) {
    await click('button[aria-label="添加工具和上下文"]');
    await click('#composer-tools-popover button[title^="计划模式 · "]');
  }
  await click(inputBox);
  await page.command('Input.insertText', { text });
  await click('[aria-label="发送消息"]');
}

async function completePrompt(expected) {
  await wait(() => page.evaluate(`!${one(stopped)} && document.querySelector('.message-list')?.innerText.includes(${json(expected)})`), 'Visible chat result: ' + expected, 18000);
}

async function prepareHookClient(alpha) {
  await writeJson(path.join(fixture, 'home', 'codex-settings.json'), { sandboxMode: 'danger-full-access', approvalPolicy: 'never', workspaceDependencies: false, webSearch: 'disabled' });
  await writeJson(path.join(profile, 'settings.json'), { workspaceRoot: alpha.path, activeProjectId: alpha.id, projects,
    preferences: { trayEnabled: false, closeConfirmation: 'busy', browserPanelOpen: false, homeSuggestions: false, contextAccess: 'manual', notifyOnComplete: false, skillsEnabled: false, useLearningMemory: false } });
  const requests = [];
  let serverError;
  modelServer = http.createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
      let data = ''; for await (const chunk of req) data += chunk;
      requests.push(JSON.parse(data));
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      res.end('data: ' + json({ choices: [{ delta: { content: fixtureReply } }] }) + '\n\ndata: ' + json({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
    } catch (error) { serverError ||= error; res.end(); }
  });
  await new Promise((resolve, reject) => { modelServer.once('error', reject); modelServer.listen(0, '127.0.0.1', resolve); });
  await launch();
  const connection = { name: '隔离钩子验收', baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`, model: mockModel, models: [mockModel], toolProtocol: 'native', apiKey: 'local-fixture', retryLimit: 0,
    ...(includeStart ? { contextWindowTokens: 131072 } : {}),
    independentPreferenceVersion: 1, ...Object.fromEntries(MODEL_MODES.map(mode => [modeField(mode.id, 'independentEnabled'), mode.id === 'main'])) };
  await page.evaluate(`window.scodex.saveModelConnection(${json(connection)})`);
  await page.command('Page.reload');
  await wait(() => page.evaluate(`Boolean(${one(inputBox)})`), 'Renderer startup');
  return { requests, assertServer() { if (serverError) throw serverError; } };
}

async function verifyPrompt(reference) {
  const [alpha, beta] = projects;
  const userFile = path.join(reference, 'hooks.json');
  const projectFile = p => path.join(p.path, '.codex', 'hooks.json');
  const markers = { user: 'USER_HOOK', alpha: 'ALPHA_HOOK', beta: 'BETA_HOOK', beta2: 'BETA_V2_HOOK', beta3: 'BETA_V3_HOOK' };
  await writeJson(userFile, promptConfig(markers.user, true));
  await writeJson(projectFile(alpha), promptConfig(markers.alpha));
  await writeJson(projectFile(beta), promptConfig(markers.beta));
  const original = await Promise.all([userFile, projectFile(alpha), projectFile(beta)].map(sha));
  const { requests, assertServer } = await prepareHookClient(alpha);

  async function accepted(text, markersExpected = [], beforeWait, planMode = false) {
    const count = requests.length;
    await beginPrompt(text, planMode);
    if (beforeWait) await beforeWait();
    await completePrompt(fixtureReply);
    assertServer();
    const turn = requests.slice(count);
    assert.ok(turn.length > 0 && turn.length <= 2, 'Expected a direct response or one candidate and synthesis');
    for (const { messages } of turn) {
      assert.ok(String(messages.at(-1).content).includes(text), 'Original user prompt stays last');
      const body = messages.filter(m => m.role === 'user' && typeof m.content === 'string').map(m => m.content).join('\n');
      for (const marker of Object.values(markers)) {
        assert.equal(body.includes(marker), markersExpected.includes(marker), marker);
        assert.ok(!String(messages[0].content).includes(marker), 'Hook output must not enter the system role');
      }
    }
    return turn.length;
  }

  await openHooks(); await hookState('用户', false); await hookState('项目', false);
  await click(hookButton('用户', false)); await click(`${row('用户')} button`, '取消');
  await hookState('用户', false);
  const untrustedRequests = await accepted('发送前钩子未确认');
  assert.deepEqual(await promptRecords(alpha, markers.user), []);
  assert.deepEqual(await promptRecords(alpha, markers.alpha), []);
  await assert.rejects(fs.access(trustRecord()), { code: 'ENOENT' });
  pass('钩子可见但未信任时不执行，取消确认不写入', { scope: 'alpha', requests: untrustedRequests, launches: 0 });

  await openHooks(); await approveHook('用户'); await approveHook('项目');
  const trustAlpha = JSON.parse(await fs.readFile(trustRecord(), 'utf8'));
  assert.equal(Object.keys(trustAlpha).length, 2);
  const originalPrompt = '甲项目发送前验收：中文内容';
  await accepted(originalPrompt, [markers.user, markers.alpha]);
  for (const marker of [markers.user, markers.alpha]) {
    const records = await promptRecords(alpha, marker);
    assert.equal(records.length, 1);
    assert.equal(records[0].prompt, originalPrompt);
    assert.equal(records[0].cwd, alpha.path);
    assert.equal(records[0].hook_event_name, 'UserPromptSubmit');
    assert.equal(records[0].permission_mode, 'bypassPermissions');
    assert.equal(records[0].model, mockModel);
    assert.equal(records[0].transcript_path, null);
    assert.ok(records[0].session_id && records[0].turn_id);
  }
  await selectProject('beta'); await openHooks(); await hookState('用户', false); await hookState('项目', false);
  await approveHook('项目');
  await accepted('乙项目发送前验收', [markers.beta]);
  assert.equal((await promptRecords(beta, markers.user)).length, 0);
  assert.equal((await promptRecords(beta, markers.beta)).length, 1);
  assert.equal((await promptRecords(beta, markers.alpha)).length, 0);
  assert.deepEqual(await Promise.all([userFile, projectFile(alpha), projectFile(beta)].map(sha)), original);
  pass('项目隔离、UTF-8 输入、纯文本和结构化输出进入实际请求', { alpha: ['user', 'project'], beta: ['project'], role: 'user', sourcesUnchanged: true });

  await stop(); await launch(); await openHooks(); await hookState('用户', false); await hookState('项目', true);
  await accepted('重启后乙项目发送测试', [markers.beta]);
  await selectProject('alpha'); await openHooks(); await hookState('用户', true); await hookState('项目', true);
  await click(hookButton('用户', true)); await hookState('用户', false);
  assert.equal(Object.keys(JSON.parse(await fs.readFile(trustRecord(), 'utf8'))).length, 2);
  await stop(); await launch(); await openHooks(); await hookState('用户', false); await hookState('项目', true);
  await accepted('重启后甲项目发送：只保留项目钩子', [markers.alpha]);
  assert.equal((await promptRecords(alpha, markers.user)).length, 1);
  pass('两次重启恢复信任及撤销', { restarts: 2, alpha: ['project'], beta: ['project'], userRevoked: true });

  await selectProject('beta'); await openHooks(); await hookState('项目', true);
  await writeJson(projectFile(beta), promptConfig(markers.beta2));
  await accepted('修改后保留旧批准但未执行');
  assert.equal((await promptRecords(beta, markers.beta2)).length, 0);
  await openHooks(); await hookState('项目', false); await click(hookButton('项目', false));
  await writeJson(projectFile(beta), promptConfig(markers.beta3));
  await click(`${row('项目')} button`, '确认信任');
  await wait(() => page.evaluate(`${one(section + ' [role="alert"]')}?.textContent.includes('钩子或配置已变化')`), 'Stale approval rejected');
  await click(refresh); await approveHook('项目');
  await accepted('重新批准后发送', [markers.beta3]);
  assert.equal((await promptRecords(beta, markers.beta3)).length, 1);
  pass('配置改动使批准失效，确认期间再次改动需重新确认', { oldRevisionNoLaunch: true, staleApprovalRejected: true, newRevisionLaunches: 1 });

  for (const [text, reason] of [['BLOCK_JSON', 'JSON 阻止验收'], ['STOP_JSON', '停止验收'], ['BLOCK_STDERR', 'stderr 阻止验收']]) {
    const n = requests.length;
    await beginPrompt('发送阻止测试 ' + text);
    await completePrompt('发送前钩子已阻止发送：' + reason);
    assert.equal(requests.length, n);
  }
  await openHooks(); await approveHook('用户');
  const blocked = requests.length;
  await beginPrompt('发送阻止测试 CONTEXT_LIMIT BLOCK_JSON');
  await completePrompt('发送前钩子已阻止发送：JSON 阻止验收');
  assert.equal(requests.length, blocked);
  assert.equal((await promptRecords(beta, markers.user)).length, 1);
  await openHooks(); await click(hookButton('用户', true)); await hookState('用户', false);
  pass('结构化阻止、停止及退出码 2 均阻止发送', { cases: 4, modelRequests: 0, laterHookStillBlocksWhenContextIsFull: true });

  const previous = (await promptRecords(beta, markers.beta3)).length;
  await accepted('请只读分析这个钩子的用途');
  assert.equal((await promptRecords(beta, markers.beta3)).length, previous);
  await page.evaluate('window.scodex.saveAgentSettings({sandboxMode:"read-only",approvalPolicy:"never",allowLocalBinding:true,networkAccess:false})');
  await accepted('只读权限发送钩子验收');
  assert.equal((await promptRecords(beta, markers.beta3)).length, previous);
  await page.evaluate('window.scodex.saveAgentSettings({sandboxMode:"workspace-write",approvalPolicy:"on-request",allowLocalBinding:true})');
  await accepted('发送时拒绝钩子本次审批', [], () => click('.agent-approval-actions button', '拒绝'));
  assert.equal((await promptRecords(beta, markers.beta3)).length, previous);
  await accepted('发送时允许钩子本次审批', [markers.beta3], () => click('.agent-approval-actions button', '允许本次命令'));
  assert.equal((await promptRecords(beta, markers.beta3)).length, previous + 1);
  assert.equal((await promptRecords(beta, markers.beta3)).at(-1).permission_mode, 'default');
  await page.evaluate('window.scodex.saveAgentSettings({sandboxMode:"danger-full-access",approvalPolicy:"never"})');
  await page.evaluate('window.scodex.savePreferences({contextAccess:"chat-only"})');
  await page.command('Page.reload');
  await wait(() => page.evaluate(`Boolean(${one(inputBox)})`), 'Chat-only renderer');
  await accepted('仅对话也不运行钩子');
  assert.equal((await promptRecords(beta, markers.beta3)).length, previous + 1);
  await page.evaluate('window.scodex.savePreferences({contextAccess:"manual"})');
  await page.command('Page.reload');
  await wait(() => page.evaluate(`Boolean(${one(inputBox)})`), 'Plan renderer');
  await accepted('在计划模式发送前钩子验收', [], undefined, true);
  assert.ok(requests.at(-1).messages[0].content.includes('当前为规划模式'));
  assert.equal((await promptRecords(beta, markers.beta3)).length, previous + 1);
  pass('只读、仅对话、规划和命令审批边界', { skippedModes: 4, deniedLaunches: 0, approvedLaunches: 1 });

  const n = requests.length;
  await beginPrompt('取消发送前钩子 CANCEL_HOOK');
  const running = await wait(async () => (await promptRecords(beta, markers.beta3)).find(r => r.prompt.includes('CANCEL_HOOK')), 'PowerShell hook started');
  await click(stopped);
  await completePrompt('已停止生成');
  assert.equal(requests.length, n);
  assert.throws(() => process.kill(running.test_pid, 0), { code: 'ESRCH' });
  pass('取消实际运行中的 PowerShell 钩子', { shellExited: true, modelRequests: 0 });

  await openHooks(); await hookState('项目', true);
  await page.command('Emulation.setDeviceMetricsOverride', { width: 880, height: 700, deviceScaleFactor: 1, mobile: false });
  const fits = await page.evaluate(`(()=>{const e=${one(section)};return Boolean(${one(hookButton('项目', true))}) &&
    [...e.querySelectorAll('.settings-row, .settings-row-copy, pre')].every(el => el.scrollWidth <= el.clientWidth + 1)})()`);
  assert.equal(fits, true);
  pass('实际钩子信任行在窄窗内完整呈现', { width: 880, height: 700, noHorizontalOverflow: fits });
  report.limitations = ['Model responses come from an isolated loopback server; Windows app, UI, IPC, persistence and PowerShell are actual.'];
  return (await page.command('Page.captureScreenshot', { format: 'png' })).data;

}

async function verifySessionStart(reference) {
  const [alpha, beta] = projects;
  const event = 'SessionStart';
  const markers = { user: 'USER_START', alpha: 'ALPHA_START', resume: 'ALPHA_RESUMED', beta: 'BETA_START', other: 'COMPACT_ONLY', prompt: 'ALPHA_PROMPT' };
  const command = (marker, matcher, block = false) => ({ matcher, hooks: [{ type: 'command', timeout: 15, commandWindows: [
    '$eventData = [Console]::In.ReadToEnd() | ConvertFrom-Json',
    `[IO.File]::AppendAllText((Join-Path $PWD.Path '${marker}.jsonl'), ($eventData | ConvertTo-Json -Compress) + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))`,
    ...(block ? ['if (Test-Path -LiteralPath "block-start.txt") { [Console]::WriteLine(\'{"continue":false,"stopReason":"恢复策略验收"}\'); exit 0 }'] : []),
    `[Console]::WriteLine('{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"${marker} 会话资料"}}')`,
  ].join('\n') }] });
  const userFile = path.join(reference, 'hooks.json');
  const alphaFile = path.join(alpha.path, '.codex', 'hooks.json');
  const betaFile = path.join(beta.path, '.codex', 'hooks.json');
  await writeJson(userFile, { hooks: { SessionStart: [command(markers.user, 'startup')] } });
  await writeJson(alphaFile, { hooks: { ...promptConfig(markers.prompt, true).hooks, SessionStart: [
    command(markers.alpha, '^startup$'), command(markers.resume, 'resume'), command(markers.other, 'compact'),
  ] } });
  await writeJson(betaFile, { hooks: { SessionStart: [command(markers.beta, 'startup|resume', true)] } });
  const sources = [userFile, alphaFile, betaFile];
  const original = await Promise.all(sources.map(sha));
  const { requests, assertServer } = await prepareHookClient(alpha);
  const records = (project, name) => promptRecords(project, markers[name]);
  async function accepted(text, names = [], chatId = '', execute = true) {
    const before = requests.length;
    await beginPrompt(execute ? '发送：' + text : text, false, chatId);
    await wait(() => requests.length > before, 'New candidate model request');
    await completePrompt(fixtureReply);
    assertServer();
    for (const request of requests.slice(before)) {
      const { messages } = request;
      assert.ok(String(messages.at(-1).content).includes(text), `Expected final user input for ${text}; received ${messages.at(-1).role}: ${String(messages.at(-1).content).slice(0, 120)}`);
      const body = messages.filter(m => m.role === 'user').map(m => m.content).join('\n');
      for (const [name, marker] of Object.entries(markers)) {
        assert.equal(body.includes(marker), names.includes(name), `Unexpected marker ${name} in ${text}`);
        assert.ok(messages.filter(m => m.role === 'system').every(m => !m.content.includes(marker)));
      }
      if (names.includes('alpha') && names.includes('prompt')) assert.ok(body.indexOf(markers.alpha) < body.indexOf(markers.prompt));
    }
  }
  async function assertSession(project, marker, sourcesExpected, chatId) {
    const items = await records(project, marker);
    assert.deepEqual(items.map(item => item.source), sourcesExpected);
    for (const item of items) {
      assert.deepEqual(item, { session_id: chatId, transcript_path: null, cwd: project.path, model: mockModel,
        permission_mode: 'bypassPermissions', hook_event_name: 'SessionStart', source: item.source });
    }
  }

  await openHooks();
  await hookState('项目', false, event);
  assert.ok(await page.evaluate(`Boolean(${one(row('项目', event, 2))}) && !${one(hookButton('项目', false, event, 2))}`));
  await accepted('未确认的会话启动验收');
  assert.deepEqual(await records(alpha, 'user'), []);
  assert.deepEqual(await records(alpha, 'alpha'), []);
  await assert.rejects(fs.access(trustRecord()), { code: 'ENOENT' });
  pass('未信任命令不运行，未接通的触发来源仍显示', { launches: 0, unmatchedSourceVisible: true });

  await openHooks();
  await approveHook('用户', event); await approveHook('项目', event); await approveHook('项目', event, 1); await approveHook('项目');
  await accepted('请先只读检查这个会话的钩子来源。', [], '', false);
  const readonlyChat = await wait(() => page.evaluate(`window.scodex.getAppState().then(s=>s.library.conversations.find(c=>c.messages.some(m=>m.role==='user'&&m.content===${json('请先只读检查这个会话的钩子来源。')}))?.id || false)`), 'Read-only chat persisted');
  assert.ok(readonlyChat);
  assert.deepEqual(await records(alpha, 'user'), []);
  assert.deepEqual(await records(alpha, 'alpha'), []);
  assert.deepEqual(await records(alpha, 'prompt'), []);
  await accepted('甲项目会话首次发送验收', ['user', 'alpha', 'prompt'], readonlyChat);
  const alphaChat = readonlyChat;
  await accepted('甲项目同会话第二轮验收', ['user', 'alpha', 'prompt'], alphaChat);
  await accepted('请说明当前会话。', [], alphaChat, false);
  await assertSession(alpha, 'user', ['startup'], alphaChat);
  await assertSession(alpha, 'alpha', ['startup'], alphaChat);
  assert.deepEqual(await records(alpha, 'resume'), []);
  assert.equal((await records(alpha, 'prompt')).length, 2);
  pass('只读开场不执行钩子，后续同聊天仍按 startup 启动并按轮执行发送前钩子', { startup: 1, userStartup: 1, promptSubmissions: 2, readonlyLaunches: 0, role: 'user' });

  await selectProject('beta'); await openHooks();
  await hookState('用户', false, event); await approveHook('项目', event);
  await accepted('乙项目会话首次发送验收', ['beta']);
  const betaChat = (await records(beta, 'beta'))[0].session_id;
  assert.ok(betaChat && betaChat !== alphaChat);
  await assertSession(beta, 'beta', ['startup'], betaChat);
  assert.deepEqual(await records(beta, 'user'), []);
  assert.deepEqual(await records(beta, 'alpha'), []);
  assert.equal(Object.keys(JSON.parse(await fs.readFile(trustRecord(), 'utf8'))).length, 5);
  pass('项目隔离，同时保留用户和项目来源的持久信任', { projects: ['alpha', 'beta'], persistedTrust: 5 });

  await stop(); await launch(); await openHooks();
  await hookState('项目', true, event);
  await accepted('第一次重启后的乙项目会话', ['beta'], betaChat);
  await assertSession(beta, 'beta', ['startup', 'resume'], betaChat);
  await selectProject('alpha'); await openHooks();
  await hookState('用户', true, event); await hookState('项目', true, event, 1);
  await accepted('第一次重启后的甲项目会话', ['resume', 'prompt'], alphaChat);
  await assertSession(alpha, 'resume', ['resume'], alphaChat);
  await openHooks();
  await click(hookButton('项目', true, event, 1)); await hookState('项目', false, event, 1);
  await accepted('撤销后同一会话立即移除资料', ['prompt'], alphaChat);
  await assertSession(alpha, 'resume', ['resume'], alphaChat);
  assert.equal(Object.keys(JSON.parse(await fs.readFile(trustRecord(), 'utf8'))).length, 4);
  await stop(); await launch(); await openHooks(); await hookState('项目', false, event, 1);
  await accepted('第二次重启后的甲项目会话', ['prompt'], alphaChat);
  await assertSession(alpha, 'resume', ['resume'], alphaChat);
  pass('两次重启按 resume 匹配，撤销即时生效并写盘恢复', { restarts: 2, beta: ['startup', 'resume'], resumeRevoked: true });

  await selectProject('beta');
  await fs.writeFile(path.join(beta.path, 'block-start.txt'), 'stop');
  const beforeBlock = requests.length;
  await beginPrompt('乙项目阻止会话发送验收');
  await completePrompt('会话启动钩子已阻止发送：恢复策略验收');
  assert.equal(requests.length, beforeBlock);
  assert.deepEqual((await records(beta, 'beta')).map(item => item.source), ['startup', 'resume', 'startup']);
  assert.deepEqual(await Promise.all(sources.map(sha)), original);
  pass('会话启动明确阻止发送，保持配置原字节', { modelRequests: 0, sourcesUnchanged: true });

  await openHooks(); await hookState('项目', true, event);
  await page.command('Emulation.setDeviceMetricsOverride', { width: 880, height: 700, deviceScaleFactor: 1, mobile: false });
  const fits = await page.evaluate(`(()=>{const r=${one(row('项目', event))}, b=r.querySelector('button').getBoundingClientRect();
    return b.left>=0 && b.right<=innerWidth && r.scrollWidth<=r.clientWidth+1 && [...r.querySelectorAll('pre, .settings-row-copy')].every(e=>e.scrollWidth<=e.clientWidth+1);})()`);
  assert.equal(fits, true);
  pass('会话钩子设置窄窗检查', { width: 880, height: 700, noHorizontalOverflow: fits });
  report.limitations = ['The app, UI, PowerShell and persistence are actual; model responses use a loopback service.'];
  return (await page.command('Page.captureScreenshot', { format: 'png' })).data;
}

async function main() {
  const temp = await fs.realpath(os.tmpdir());
  fixture = await fs.mkdtemp(path.join(temp, 'sdx-hook-settings-'));
  profile = path.join(fixture, 'profile');
  const reference = path.join(fixture, 'reference');
  const systemDir = path.join(fixture, 'ProgramData', 'OpenAI', 'Codex');
  const systemJson = path.join(systemDir, 'hooks.json');
  const managedFile = path.join(systemDir, 'requirements.toml');
  projects = ['alpha', 'beta'].map(id => ({ id, name: id, path: path.join(fixture, includePrompt || includeStart ? id + ' 工程' : id) }));
  const projectHook = p => path.join(p.path, '.codex', 'hooks.json');
  const user = 'user fixture', sharedHook = 'shared plugin fixture', betaHook = 'beta plugin fixture';
  const alphaProject = 'alpha project fixture', betaProject = 'beta project fixture', updated = 'beta refreshed fixture';
  let screenshot;
  try {
    if (includeStart) screenshot = await verifySessionStart(reference);
    else if (includePrompt) screenshot = await verifyPrompt(reference);
    else {
    const tomlHook = marker => `[[hooks.Stop]]\n[[hooks.Stop.hooks]]\ntype = "command"\ncommand = "${marker}"\n`;
    const managedText = tomlHook('managed policy');
    if (includeSystem) {
      await writeJson(systemJson, hook('system JSON'));
      await fs.writeFile(path.join(systemDir, 'config.toml'), tomlHook('system TOML'));
      await fs.writeFile(managedFile, managedText);
    }
    await writeJson(path.join(fixture, 'home', 'codex-settings.json'), { workspaceDependencies: false, webSearch: 'disabled' });
    await writeJson(path.join(profile, 'settings.json'), { workspaceRoot: projects[0].path, activeProjectId: 'alpha', projects,
      preferences: { trayEnabled: false, browserPanelOpen: false, homeSuggestions: false, useLearningMemory: false } });
    await writeJson(path.join(reference, 'hooks.json'), hook(user));
    const shared = path.join(reference, 'plugins', 'cache', 'fixture');
    await writeJson(path.join(shared, 'shared-hook', '1.0.0', 'hooks', 'hooks.json'), hook(sharedHook));
    await writeJson(path.join(shared, 'disabled-hook', '1.0.0', 'hooks', 'hooks.json'), hook('disabled plugin fixture'));
    const config = path.join(reference, 'config.toml'), original = '[plugins."disabled-hook@fixture"]\nenabled = false\n';
    await fs.writeFile(config, original);
    const betaPlugin = path.join(projects[1].path, '.codex', 'plugins', 'cache', 'fixture', 'beta-hook', '1.0.0');
    await writeJson(path.join(betaPlugin, 'plugin.json'), { $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', extensions: { 'com.openai': { hooks: hook(betaHook) } } });
    await writeJson(projectHook(projects[0]), hook(alphaProject));
    await writeJson(projectHook(projects[1]), hook(betaProject));
    await launch(); await openHooks();
    const alpha = await rows([alphaProject, sharedHook, user]);
    assert.match(alpha.find(item => item.command === sharedHook).source, /插件 · shared-hook .*hooks\.json$/u);
    await selectProject('beta'); await openHooks();
    const beta = await rows([betaProject, betaHook, sharedHook, user]);
    assert.match(beta.find(item => item.command === betaHook).source, /插件 · beta-hook .*plugin\.json$/u);
    if (includeSystem) {
      for (const entries of [alpha, beta]) {
        assert.match(entries.find(item => item.command === 'system JSON').source, /^系统默认 · .*ProgramData\\OpenAI\\Codex\\hooks\.json$/u);
        assert.match(entries.find(item => item.command === 'system TOML').source, /^系统默认 · .*ProgramData\\OpenAI\\Codex\\config\.toml$/u);
        assert.match(entries.find(item => item.command === 'managed policy').source, /^系统托管 · .*ProgramData\\OpenAI\\Codex\\requirements\.toml$/u);
      }
    }
    assert.equal(await page.evaluate(`window.scodex.listHooks(${json(projects[0].path)}).then(()=>false,e=>e.message.includes('项目已变化'))`), true);
    pass('两个项目的钩子来源与隔离', { alpha: alpha.length, beta: beta.length, disabledPluginHidden: true, staleProjectRejected: true });
    await writeJson(projectHook(projects[1]), hook(updated));
    await click(refresh);
    await rows([updated, betaHook, sharedHook, user]);
    pass('手动刷新替换旧项目钩子', { project: 'beta', oldRowRemoved: true, newRowVisible: true });
    await setPlugins(false); await rows([updated, user]);
    await stop(); await launch(); await openHooks(); await rows([updated, user]);
    await selectProject('alpha'); await openHooks(); await rows([alphaProject, user]);
    pass('关闭插件后的写盘与重启恢复', { projects: ['alpha', 'beta'], pluginsEnabled: false });
    await setPlugins(true); await rows([alphaProject, sharedHook, user]);
    await stop(); await launch(); await openHooks(); await rows([alphaProject, sharedHook, user]);
    await selectProject('beta'); await openHooks(); await rows([updated, betaHook, sharedHook, user]);
    assert.equal(await fs.readFile(config, 'utf8'), original);
    pass('重新开启后重启，保留单插件停用', { projects: ['alpha', 'beta'], pluginsEnabled: true, individualSettingUnchanged: true });
    if (includeSystem) {
      assert.equal(await fs.readFile(managedFile, 'utf8'), managedText);
      await fs.writeFile(systemJson, '{');
      await click(refresh);
      await rows([updated, betaHook, sharedHook, user], ['system TOML', 'managed policy']);
      assert.equal(await page.evaluate(`${one(section)}.querySelector('[role="status"]')?.textContent`), '系统默认 hooks.json 无法读取或格式无效。');
      await writeJson(systemJson, hook('已更新的系统默认'));
      await click(refresh);
      await rows([updated, betaHook, sharedHook, user], ['已更新的系统默认', 'system TOML', 'managed policy']);
      assert.equal(await page.evaluate(`Boolean(${one(section)}.querySelector('[role="status"]'))`), false);
      assert.equal(await fs.readFile(managedFile, 'utf8'), managedText);
      pass('两个项目共享系统默认和托管来源，坏文件隔离且可刷新恢复', {
        projects: ['alpha', 'beta'], systemSources: 3, persistedAcrossRestarts: true, malformedIsolated: true, requirementsUnchanged: true,
        isolation: 'Child process uses its own ProgramData; no system file or registry value is changed.',
      });
    }
    await page.command('Emulation.setDeviceMetricsOverride', { width: 880, height: 700, deviceScaleFactor: 1, mobile: false });
    const fits = await page.evaluate(`(()=>{const s=${one(section)},button=${one(refresh)}; const b=button.getBoundingClientRect();
      return b.left>=0 && b.right<=innerWidth && b.top>=0 && b.bottom<=innerHeight && !button.disabled &&
        [...s.querySelectorAll('.settings-row-copy, pre')].every(e=>e.scrollWidth<=e.clientWidth+1);})()`);
    assert.equal(fits, true);
    screenshot = (await page.command('Page.captureScreenshot', { format: 'png' })).data;
    pass('窄窗保留来源与刷新按钮', { width: 880, height: 700, noHorizontalOverflow: fits });
    }
  } finally {
    try { await stop(); }
    finally {
      if (modelServer) { modelServer.closeAllConnections(); await new Promise(resolve => modelServer.close(resolve)); }
      if (!app?.pid || exited()) {
        assert.equal(await fs.realpath(fixture), fixture);
        assert.equal(path.dirname(fixture), temp);
        await fs.rm(fixture, { recursive: true });
        report.fixtureCleaned = true;
      }
    }
  }
  report.status = '成功';
  report.hashes = { exe: await sha(exe), asar: await sha(path.join(path.dirname(exe), 'resources', 'app.asar')) };
  const output = await fs.mkdtemp(path.resolve(__dirname, `../release/round-1.3.81/${includeStart ? 'session-start-hook' : includePrompt ? 'prompt-hook' : 'hook-settings'}-ui-`));
  report.screenshot = 'hook-settings-880x700.png';
  await fs.writeFile(path.join(output, report.screenshot), Buffer.from(screenshot, 'base64'), { flag: 'wx' });
  await fs.writeFile(path.join(output, 'actual-ui.json'), json(report, null, 2) + '\n', { flag: 'wx' });
  console.log(path.join(output, 'actual-ui.json'));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
