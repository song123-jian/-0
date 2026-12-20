// Exercises generated-Skill settings in the packaged app with an isolated project and synthetic history.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const http = require('node:http');
const execute = promisify(execFile);
const { gunzipSync } = require('node:zlib');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const root = path.resolve(__dirname, '..');
const version = require('../package.json').version;
const executable = path.resolve(process.env.SCODEX_LEARNING_SKILL_UI_EXE || path.join(root, 'release/win-unpacked/Scodex工作台.exe'));
const output = path.resolve(process.env.SCODEX_LEARNING_SKILL_UI_OUTPUT || path.join(root, 'release', 'learning-skill-generation-ui'));
const fixture = path.join(os.tmpdir(), 'scodex-learning-skill-ui-' + require('node:crypto').randomUUID());
const profile = path.join(fixture, 'profile');
const home = path.join(fixture, 'codex-home');
const workspace = path.join(fixture, 'project');
const projectId = 'fixture-project';
const scope = process.env.SCODEX_LEARNING_SKILL_UI_SCOPE || 'full';
assert.ok(['full', 'manual-success', 'idle'].includes(scope), 'Unknown learning UI scope');
const json = JSON.stringify;
const report = { status: 'running', version, executable, fixture, projectId, scope, checks: [], limitations: ['Model content is a synthetic loopback response. Real local-weight inference and external-provider content quality are outside this test.'] };
let app, socket, page, modelServer, stage = 'setup';

async function evaluate(expression) {
  const result = await page.command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result?.value;
}
async function click(selector) {
  await wait(() => evaluate(`(()=>{const element=document.querySelector(${json(selector)});if(!element||element.disabled)return false;element.click();return true})()`), 'Click ' + selector);
}
async function clickText(selector, label) {
  await wait(() => evaluate(`(()=>{const element=[...document.querySelectorAll(${json(selector)})].find(item=>item.textContent.trim()===${json(label)});if(!element||element.disabled)return false;element.click();return true})()`), 'Click ' + label);
}
async function record(name, evidence) {
  report.checks.push({ name, status: 'passed', evidence });
  await persist();
  console.log('PASS ' + name);
}
async function persist() {
  await fs.mkdir(output, { recursive: true });
  await fs.writeFile(path.join(output, 'report.json'), json(report, null, 2) + '\n');
}
async function snapshot() {
  return evaluate(`window.scodex.getLearningSkillGeneration(${json(projectId)})`);
}
async function capture(name) {
  const image = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const file = path.join(output, name);
  await fs.writeFile(file, Buffer.from(image.data, 'base64'));
  return file;
}
async function launch() {
  const port = await freePort();
  const environment = { ...process.env,
    APPDATA: path.join(fixture, 'appdata'), LOCALAPPDATA: path.join(fixture, 'localappdata'),
    SCODEX_HOME: home, CODEX_HOME: home,
    SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'),
    SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents'),
  };
  app = spawn(executable, ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + port,
    '--remote-allow-origins=*', '--scodex-profile=' + profile, '--user-data-dir=' + profile,
    '--scodex-home=' + home, '--disable-gpu', '--disable-background-networking'], {
    cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore', env: environment,
  });
  const target = await wait(async () => {
    if (app.exitCode !== null || app.signalCode !== null) throw Error('Packaged app exited ' + app.exitCode + ' ' + app.signalCode);
    const pages = await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json());
    return pages.find(item => item.type === 'page' && item.url.startsWith('file:'));
  }, 'Packaged app startup', 60000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket);
  await wait(() => evaluate(`Boolean(window.scodex && document.querySelector(${json('button[aria-label="设置"]')}) && document.querySelector(${json('[aria-label="输入工作内容"]')}))`), 'Packaged renderer ready', 30000);
  const identity = await evaluate('window.scodex.getAppState()');
  assert.equal(identity.version, version);
  assert.equal(path.resolve(identity.userDataPath).toLowerCase(), path.resolve(profile).toLowerCase());
  assert.equal(path.resolve(identity.workspaceRoot).toLowerCase(), path.resolve(workspace).toLowerCase());
  report.appIdentity = { version: identity.version, isolatedProfile: true, isolatedProject: true,
    localModelAvailable: identity.localModelAvailable === true };
  return identity;
}
async function closeApp() {
  if (!page || app?.exitCode !== null || app?.signalCode !== null) return;
  await evaluate('window.scodex.quitApp()').catch(() => {});
  await wait(() => Promise.resolve(app.exitCode !== null || app.signalCode !== null), 'Packaged app exit', 25000);
  socket?.close();
}
async function seedSources() {
  const baseline = await evaluate('window.scodex.getAppState().then(state=>state.library)');
  assert.ok(baseline.conversations.some(chat => chat.id === 'checkpoint-chat'));
  assert.ok(baseline.conversations.some(chat => chat.id === 'archive-chat'));
  const now = new Date().toISOString();
  const conversations = baseline.conversations.map(chat => {
    if (chat.id === 'checkpoint-chat') return { ...chat, updatedAt: now, messages: chat.messages.map(message => message.id === 'checkpoint-assistant'
      ? { ...message, contextCheckpoint: { throughId: 'checkpoint-assistant', sourceHash: 'a'.repeat(64),
        summary: '合成压缩摘要来源。先核对项目范围、当前规则和用户约束，按已确认步骤逐项操作，回读实际结果并保存证据，遇到阻塞时保留原始数据。', createdAt: now } } : message) };
    if (chat.id === 'archive-chat') return { ...chat, archivedAt: now, updatedAt: now };
    return chat;
  });
  const saved = await evaluate(`window.scodex.saveHistory(${json({ ...baseline, conversations })})`);
  try {
    return await wait(async () => {
      const state = await snapshot();
      return state.sources.length === 2 ? state : false;
    }, 'Checkpoint and archive sources captured', 10000);
  } catch (error) {
    const state = await snapshot();
    const after = await evaluate('window.scodex.getAppState().then(value=>value.library)');
    const files = await fs.readdir(profile);
    const persistedHistory = [];
    for (const name of files.filter(item => /^conversations\.json(?:\.gz)?$/u.test(item))) {
      const bytes = await fs.readFile(path.join(profile, name));
      const value = JSON.parse((name.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString('utf8'));
      persistedHistory.push({ file: name, chats: value.conversations.map(chat => ({ id: chat.id, archivedAt: chat.archivedAt,
        checkpoints: chat.messages.filter(message => message.contextCheckpoint?.summary).length })) });
    }
    report.captureDiagnostics = {
      saveResult: saved,
      sources: state.sources.map(({ kind, title }) => ({ kind, title })),
      chats: after.conversations.map(chat => ({ id: chat.id, projectId: chat.projectId, archivedAt: chat.archivedAt,
        checkpoints: chat.messages.filter(message => message.contextCheckpoint?.summary).length })),
      persistedHistory,
    };
    throw Error(error.message + ' ' + json(report.captureDiagnostics));
  }
}

const psQuote = (text) => "'" + text.replaceAll("'", "''") + "'";
async function nativeButton(title, button) {
  const script = `$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class ConfigurationNativeDialog { [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam); }'
$deadline=[DateTime]::UtcNow.AddSeconds(15)
do {
  $windows=[Windows.Automation.AutomationElement]::RootElement.FindAll([Windows.Automation.TreeScope]::Children,[Windows.Automation.Condition]::TrueCondition)
  foreach($window in $windows) {
    $process=Get-CimInstance Win32_Process -Filter ('ProcessId = '+$window.Current.ProcessId)
    if(-not $process.CommandLine -or -not $process.CommandLine.Contains(${psQuote(profile)})) { continue }
    $dialogCondition=New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty,${psQuote(title)})
    $dialog=$window.FindFirst([Windows.Automation.TreeScope]::Descendants,$dialogCondition)
    if(-not $dialog -or $dialog.Current.ClassName -ne '#32770') {continue}
    $condition=New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty,${psQuote(button)})
    $target=$dialog.FindFirst([Windows.Automation.TreeScope]::Descendants,$condition)
    if($target) {
      if($target.Current.AutomationId -notmatch '^CommandButton_([0-9]+)$' -or $dialog.Current.NativeWindowHandle -eq 0) { throw 'Unknown native task-dialog control' }
      $buttonId=[int]$Matches[1]
      [ConfigurationNativeDialog]::SendMessage([IntPtr]$dialog.Current.NativeWindowHandle,1126,[IntPtr]$buttonId,[IntPtr]::Zero) | Out-Null
      'Invoked native task-dialog button '+${psQuote(button)}; exit 0
    }
  }
  Start-Sleep -Milliseconds 150
} while([DateTime]::UtcNow -lt $deadline)
throw 'Isolated native dialog or button not found'`;
  try { return await execute('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, timeout: 20000 }); }
  catch (error) { throw new Error('Native dialog: ' + String(error.stderr || error.message).slice(-2500)); }
}
async function openLearningSettings() {
  await click('button[aria-label="设置"]');
  await wait(() => evaluate('Boolean(document.querySelector("[data-settings-id=learning]"))'), 'Learning settings category');
  await click('[data-settings-id="learning"]');
  await wait(() => evaluate('Boolean(document.querySelector(".learning-skill-generation-card"))'), 'Project Skill card');
}
async function manualSuccess() {
  stage = 'manual-online-configuration';
  const requests = [];
  const skill = {
    name: 'release-checklist', name_zh: '发布核对',
    description: '按项目证据核对候选包并记录真实发布结果。',
    when_to_use: '准备构建、安装或发布项目时使用。',
    steps: ['先确认实际入口、版本和构建来源。', '核对候选包的文件清单与关键哈希。',
      '在隔离环境按真实入口走通关键流程。', '记录通过范围、失败证据和补验条件。'],
    boundaries: ['遵循当前项目规则和用户授权。', '不得把计划写成已完成结果，资料保护或回滚条件不足时暂停依赖操作。'],
  };
  modelServer = http.createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST'); assert.equal(req.url, '/v1/chat/completions');
      assert.equal(req.headers.authorization, 'Bearer synthetic-learning-key');
      let raw = ''; for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      assert.equal(body.model, 'learning-fixture-model');
      const payload = JSON.parse(body.messages.find(message => message.role === 'user').content);
      assert.equal(payload.sources.length, 2);
      assert.deepEqual(new Set(payload.sources.map(source => source.kind)), new Set(['checkpoint', 'archive']));
      requests.push({ model: body.model, sourceCount: payload.sources.length, kinds: payload.sources.map(source => source.kind) });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: ' + json({ choices: [{ delta: { content: json(skill) } }] }) + '\n\n');
      res.end('data: ' + json({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
    } catch (error) { report.modelServerError = error.stack; res.writeHead(500); res.end(); }
  });
  await new Promise(resolve => modelServer.listen(0, '127.0.0.1', resolve));
  const config = { name: '合成项目学习验收', baseUrl: 'http://127.0.0.1:' + modelServer.address().port + '/v1',
    apiKey: 'synthetic-learning-key', apiProtocol: 'chat', model: 'learning-fixture-model', models: ['learning-fixture-model'],
    toolProtocol: 'native', retryLimit: 0, contextWindowTokens: 8192 };
  await evaluate('window.scodex.saveModelConnection(' + json(config) + ')');
  await page.command('Page.reload');
  await wait(() => evaluate('Boolean(window.scodex && document.querySelector("button[aria-label=设置]"))'), 'Reloaded connection');
  await openLearningSettings();
  const originalChats = await evaluate('window.scodex.getAppState().then(state=>state.library.conversations.map(chat=>({id:chat.id,messages:chat.messages.map(({id,role,content})=>({id,role,content}))})))');
  const sourceIds = (await snapshot()).sources.map(source => source.id).sort();

  stage = 'manual-online-consent-cancel';
  await clickText('.learning-skill-generation-actions button', '在线模型仅本次生成…');
  await nativeButton('单次在线生成项目 Skill', '取消');
  await wait(() => evaluate('[...document.querySelectorAll(".learning-skill-generation-actions button")].some(button=>button.textContent==="在线模型仅本次生成…"&&!button.disabled)'), 'Cancelled generation unlocked');
  assert.equal(requests.length, 0);
  let state = await snapshot();
  assert.deepEqual(state.sources.map(source => source.id).sort(), sourceIds);
  assert.equal(state.recycle.length, 0); assert.equal(state.generated.length, 0);
  await record('native-online-consent-cancellation-sends-no-request-and-preserves-sources', { requests: 0, sources: sourceIds.length });

  stage = 'manual-online-success';
  await clickText('.learning-skill-generation-actions button', '在线模型仅本次生成…');
  await nativeButton('单次在线生成项目 Skill', '仅本次同意');
  state = await wait(async () => { const current = await snapshot(); return current.generated.length === 1 && current; }, 'Published project Skill', 45000);
  assert.equal(requests.length, 1); assert.equal(state.sources.length, 0); assert.equal(state.recycle.length, 2);
  assert.ok(state.recycle.every(source => source.reason === 'generated' && Date.parse(source.expiresAt) - Date.parse(source.removedAt) === 7 * 86400000));
  assert.deepEqual(state.recycle.map(source => source.id).sort(), sourceIds);
  const generated = state.generated[0];
  const directory = generated.skillId.slice(generated.skillId.lastIndexOf(':') + 1);
  const expectedManifest = path.join(profile, 'learned-skills', projectId, directory, 'SKILL.md');
  const found = (await evaluate('window.scodex.listSkills()')).find(item => path.resolve(item.absolutePath) === expectedManifest);
  assert.ok(found, 'Generated Skill discoverable by real listSkills');
  assert.equal(found.allowImplicitInvocation, false); assert.equal(found.originScope, 'generated-learning');
  assert.equal(path.resolve(found.sourceRoot), path.join(profile, 'learned-skills', projectId));
  const packageRoot = path.dirname(found.absolutePath);
  assert.ok(path.relative(path.join(profile, 'learned-skills', projectId), packageRoot).startsWith('learned-'));
  const manifest = await fs.readFile(path.join(packageRoot, 'SKILL.md'), 'utf8');
  assert.match(manifest, /发布核对/); assert.match(manifest, /按项目证据核对/);
  assert.match(await fs.readFile(path.join(packageRoot, 'agents', 'openai.yaml'), 'utf8'), /allow_implicit_invocation: false/);
  const metadata = JSON.parse(await fs.readFile(path.join(packageRoot, 'learned.json'), 'utf8'));
  assert.deepEqual(metadata.sourceIds, sourceIds); assert.equal(metadata.projectId, projectId);
  assert.deepEqual(await evaluate('window.scodex.getAppState().then(state=>state.library.conversations.map(chat=>({id:chat.id,messages:chat.messages.map(({id,role,content})=>({id,role,content}))})))'), originalChats);
  await wait(() => evaluate('document.querySelector("[aria-label=已生成的项目技能]")?.textContent.includes("发布核对")'), 'Generated Skill shown in settings');
  await record('consented-loopback-generation-publishes-loadable-project-skill-and-recovers-only-consumed-sources', {
    requests, generatedName: generated.name, sourceCount: generated.sourceCount, recoverableSources: state.recycle.length,
    sevenDayRecovery: true, implicitInvocation: false, rawChatsPreserved: true, screenshot: await capture('learning-skill-generated.png'),
  });

  stage = 'generated-skill-restart';
  await closeApp(); await launch(); await openLearningSettings();
  state = await snapshot();
  assert.equal(state.generated[0].skillId, generated.skillId); assert.equal(state.sources.length, 0); assert.equal(state.recycle.length, 2);
  const reopened = (await evaluate('window.scodex.listSkills()')).find(item => item.id === found.id);
  assert.ok(reopened); assert.equal(reopened.allowImplicitInvocation, false);
  await wait(() => evaluate('document.querySelector("[aria-label=已生成的项目技能]")?.textContent.includes("发布核对")'), 'Generated Skill after real restart');
  assert.equal(requests.length, 1);
  await record('generated-project-skill-and-recovery-survive-packaged-app-restart', { skillId: generated.skillId, rawChats: originalChats.length, recoverableSources: 2, implicitInvocation: false });
}

async function main() {
  try {
    await fs.mkdir(output, { recursive: true });
    for (const directory of [profile, home, workspace, path.join(fixture, 'appdata'), path.join(fixture, 'localappdata')]) await fs.mkdir(directory, { recursive: true });
    const now = new Date().toISOString();
    const project = { id: projectId, name: '合成项目', path: workspace };
    await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: workspace, activeProjectId: projectId,
      projects: [project], preferences: { contextAccess: 'chat-only', autoArchiveDays: 0, browserPanelOpen: false,
        trayEnabled: false, closeConfirmation: 'never', skillsEnabled: true } }));
    await fs.writeFile(path.join(profile, 'conversations.json'), json({ version: 2, activeId: 'checkpoint-chat', conversations: [
      { id: 'checkpoint-chat', projectId, title: '合成压缩摘要来源', createdAt: now, updatedAt: now, mode: 'answer', messages: [
        { id: 'checkpoint-assistant', role: 'assistant', content: '合成历史回复。', createdAt: now },
      ] },
      { id: 'archive-chat', projectId, title: '合成归档聊天来源', createdAt: now, updatedAt: now, mode: 'answer', messages: [
        { id: 'archive-user', role: 'user', content: '合成归档需求。保留数据，并在操作后回读。', createdAt: now },
        { id: 'archive-assistant', role: 'assistant', content: '合成历史回复。已完成并核对结果。', createdAt: now },
      ] },
    ] }));
    await fs.writeFile(path.join(home, 'codex-settings.json'), json({ sandboxMode: 'read-only', approvalPolicy: 'never',
      networkAccess: true, networkDomains: ['127.0.0.1'], workspaceDependencies: false }));
    const appState = await launch();
    stage = 'capture-and-settings';
    const captured = await seedSources();
    assert.deepEqual(new Set(captured.sources.map(source => source.kind)), new Set(['checkpoint', 'archive']));
    await record('candidate-app-captures-only-the-new-project-checkpoint-and-archive', {
      sources: captured.sources.map(({ kind, title }) => ({ kind, title })),
      isolatedProject: projectId,
    });

    await click('button[aria-label="设置"]');
    await wait(() => evaluate('Boolean(document.querySelector("[data-settings-id=learning]"))'), 'Learning settings category');
    await click('[data-settings-id="learning"]');
    await wait(() => evaluate('Boolean(document.querySelector(".learning-skill-generation-card"))'), 'Project Skill settings card');
    await wait(() => evaluate('document.querySelector(".learning-skill-count")?.textContent.includes("2 条待整理")'), 'Two sources shown');
    const card = await evaluate(`(()=>{const root=document.querySelector('.learning-skill-generation-card');return {
      text:root?.innerText||'',
      auto:document.querySelector('[role=switch][aria-label="每日空闲时自动生成项目 Skill"]')?.getAttribute('aria-checked'),
      localGenerateDisabled:[...root.querySelectorAll('button')].find(button=>button.textContent.includes('立即用本机模型生成'))?.disabled,
      sourceLabels:[...root.querySelectorAll('.learning-skill-source-list article')].map(item=>item.innerText)
    }})()`);
    assert.match(card.text, /压缩摘要/); assert.match(card.text, /归档聊天/);
    assert.match(card.text, /设备空闲五分钟后检查/);
    assert.equal(card.auto, 'true');
    assert.equal(appState.localModelAvailable, false);
    assert.equal(card.localGenerateDisabled, true);
    assert.match(card.text, /当前未发现随附本机模型/);
    await page.evaluate(`document.querySelector('.learning-skill-generation-card').scrollIntoView({block:'center',behavior:'instant'})`);
    const cardImage = await capture('learning-skill-generation-card.png');
    await record('settings-explain-project-scope-local-model-and-manual-generation', {
      localModelAvailable: false, localGenerateDisabled: true, sourceKinds: ['checkpoint', 'archive'], screenshot: cardImage,
    });

    stage = 'manual-generation-unavailable';
    const blocked = await evaluate(`window.scodex.generateLearningSkill({projectId:${json(projectId)},provider:'local'})
      .then(value=>({status:value.status})).catch(error=>({error:String(error?.message||error)}))`);
    assert.match(blocked.error, /没有找到随附本机模型/);
    assert.equal((await snapshot()).sources.length, 2);
    await record('manual-generation-without-bundled-model-preserves-sources', { error: blocked.error, retainedSources: 2 });

    stage = 'daily-setting';
    await click('[role="switch"][aria-label="每日空闲时自动生成项目 Skill"]');
    await wait(async () => (await snapshot()).auto.enabled === false, 'Daily generation disabled');
    assert.equal(await evaluate(`document.querySelector(${json('[role="switch"][aria-label="每日空闲时自动生成项目 Skill"]')})?.getAttribute('aria-checked')`), 'false');
    await click('[role="switch"][aria-label="每日空闲时自动生成项目 Skill"]');
    await wait(async () => (await snapshot()).auto.enabled === true, 'Daily generation enabled');
    const encrypted = await fs.readFile(path.join(profile, 'learning-skill-generation.json'), 'utf8');
    assert.equal(encrypted.includes('合成压缩摘要来源'), false);
    assert.equal(encrypted.includes('合成归档需求'), false);
    await record('daily-idle-toggle-persists-encrypted-project-setting', { disabledAndReenabled: true, sourcesRemainEncrypted: true });

    stage = 'manual-clear-and-recovery';
    await clickText('.learning-skill-generation-actions button', '预览手动清理');
    await wait(() => evaluate(`Boolean(document.querySelector(${json('[aria-label="手动清理预览"]')}))`), 'Manual clear preview');
    const preview = await evaluate(`(()=>({
      text:document.querySelector('[aria-label="手动清理预览"]')?.innerText||'',
      sourceCount:document.querySelectorAll('.learning-skill-select-list label').length,
      allSelected:[...document.querySelectorAll('.learning-skill-select-list input[type=checkbox]')].every(input=>input.checked)
    }))()`);
    assert.equal(preview.sourceCount, 2); assert.equal(preview.allSelected, true);
    assert.match(preview.text, /不会删除聊天/); assert.match(preview.text, /压缩摘要/); assert.match(preview.text, /归档聊天/);
    const previewImage = await capture('learning-skill-clear-preview.png');
    await page.evaluate(`(()=>{const label=[...document.querySelectorAll('.learning-skill-select-list label')].find(item=>item.textContent.includes('压缩摘要'));
      if(!label)throw Error('Checkpoint source missing from preview');label.querySelector('input[type=checkbox]').click();return true})()`);
    await wait(() => evaluate('document.querySelectorAll(".learning-skill-select-list input[type=checkbox]:checked").length===1'), 'One source selected for clear');
    await clickText('[aria-label="手动清理预览"] .learning-skill-generation-actions button', '移入恢复区');
    await wait(async () => { const state = await snapshot(); return state.sources.length === 1 && state.recycle.length === 1; }, 'Selected source moved to recovery');
    let state = await snapshot();
    assert.equal(state.sources[0].kind, 'checkpoint'); assert.equal(state.recycle[0].kind, 'archive');
    assert.equal(await evaluate(`Boolean(document.querySelector(${json('[aria-label="手动清理预览"]')}))`), false);
    await page.evaluate(`(()=>{const label=[...document.querySelectorAll('[aria-label="七天来源恢复区"] label')].find(item=>item.textContent.includes('合成归档聊天来源'));
      if(!label)throw Error('Archived source missing from recovery');label.querySelector('input[type=checkbox]').click();return true})()`);
    await clickText('[aria-label="七天来源恢复区"] button', '恢复所选');
    await wait(async () => { const next = await snapshot(); return next.sources.length === 2 && next.recycle.length === 0; }, 'Selected source restored');
    state = await snapshot();
    assert.deepEqual(new Set(state.sources.map(source => source.kind)), new Set(['checkpoint', 'archive']));
    await record('manual-clear-preview-selective-recovery-and-restoration-work-in-candidate', {
      previewCount: preview.sourceCount, recoveryCount: 1, restoredSources: state.sources.length, screenshot: previewImage,
    });

    if (scope !== 'manual-success') {
    stage = 'automatic-scheduler-idle-check';
    const initialAutoRun = (await snapshot()).auto.lastRunAt;
    const deadline = Date.now() + 12 * 60_000;
    let nextLog = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const current = await snapshot();
      if (current.auto.lastRunAt && current.auto.lastRunAt !== initialAutoRun) {
        assert.equal(current.sources.length, 2);
        assert.equal(current.recycle.length, 0);
        const run = current.recentRuns.find(item => item.projectId === projectId && item.mode === 'auto');
        assert.ok(run);
        assert.equal(run.status, 'skipped');
        assert.equal(run.provider, 'local');
        await record('packaged-idle-scheduler-runs-and-skips-cleanly-without-local-model', {
          autoEnabled: current.auto.enabled, lastRunAt: current.auto.lastRunAt, status: run.status,
          sourceCountPreserved: current.sources.length, modelAvailable: appState.localModelAvailable,
        });
        break;
      }
      if (Date.now() >= nextLog) {
        console.log('WAIT daily idle scheduler has not reached its next five-minute check');
        nextLog = Date.now() + 60_000;
      }
      await new Promise(resolve => setTimeout(resolve, 10_000));
    }
    if (!report.checks.some(check => check.name === 'packaged-idle-scheduler-runs-and-skips-cleanly-without-local-model')) {
      throw Error('Daily idle scheduler did not record its skipped local-model check within 12 minutes.');
    }
    }
    if (scope !== 'idle') await manualSuccess();
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed'; report.stage = stage; report.error = error.stack; console.error(error);
    if (page) report.failureState = await evaluate(`(()=>({settings:document.querySelector('.settings-detail-heading h1')?.textContent,
      skillCard:document.querySelector('.learning-skill-generation-card')?.innerText,
      preview:document.querySelector('[aria-label="手动清理预览"]')?.innerText,
      activeChat:document.querySelector('[data-chat-id][aria-current=true]')?.dataset.chatId}))()`).catch(() => null);
    process.exitCode = 1;
  } finally {
    if (modelServer) { modelServer.closeAllConnections(); await new Promise(resolve => modelServer.close(resolve)); }
    await closeApp().catch(error => { report.exitError = error.message; report.status = 'failed'; process.exitCode = 1; });
    if (app?.exitCode === null && app?.signalCode === null) report.fixtureCleanup = 'skipped-app-still-running';
    else {
      try { assert.equal(path.resolve(os.tmpdir(), path.relative(os.tmpdir(), fixture)).toLowerCase(), path.resolve(fixture).toLowerCase());
        await fs.rm(fixture, { recursive: true }); report.fixtureCleanup = 'passed'; }
      catch (error) { report.fixtureCleanup = 'failed'; report.fixtureCleanupError = error.message; report.status = 'failed'; process.exitCode = 1; }
    }
    report.completedAt = new Date().toISOString(); await persist(); console.log(json({ status: report.status, checks: report.checks.length, stage, fixtureCleanup: report.fixtureCleanup, report: path.join(output, 'report.json') }));
  }
}
main();