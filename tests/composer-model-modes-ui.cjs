// Exercise the packaged app and its real UI/IPC/storage; only the model HTTP service is local.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const root = path.resolve(__dirname, '..');
const version = process.env.SCODEX_MODES_VERSION || '1.3.58';
const scope = process.env.SCODEX_MODES_SCOPE || 'full';
if (!['full', 'shared-history-layout', 'same-address-layout', 'same-address-controls', 'shortcut-smoke', 'draft-optimization', 'draft-optimization-latency', 'draft-optimization-working', 'six-context'].includes(scope)) throw Error('Unknown mode UI scope');
const sixContext = scope === 'six-context';
const longHistoryMarker = 'SIX_ROUTE_RAW_HISTORY';
const compactedMarker = 'SIX_ROUTE_COMPACTED';
const longPrompt = '继续六路长历史验收 ';
const measureDraft = scope === 'draft-optimization-latency';
const workingDraft = scope === 'draft-optimization-working';
const sameAddress = scope === 'same-address-layout' || scope === 'same-address-controls';
const shortcut = process.env.SCODEX_MODES_SHORTCUT ? path.resolve(process.env.SCODEX_MODES_SHORTCUT) : '';
const executable = path.resolve(process.env.SCODEX_MODES_EXE || path.join(root, `release/Scodex-Workbench-${version}/win-unpacked/Scodex工作台.exe`));
const output = path.resolve(process.env.SCODEX_MODES_OUTPUT || path.join(root, `release/composer-controls-${version}/ui`));
const tempRoot = path.resolve(process.env.SystemRoot || 'C:\\Windows', 'Temp');
const fixture = path.join(tempRoot, 'scodex-chat-modes-' + crypto.randomUUID());
const profile = path.join(fixture, 'profile'), home = path.join(fixture, 'home'), workspace = path.join(fixture, 'project');
const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');
const { readModelContext, resolveStandaloneModelContext, reachedAutoCompaction } = require('../electron/app-server-model-context.cjs');
const { estimateTokens } = require('../electron/context-compression.cjs');
const { historyHash } = require('../electron/context-compaction.cjs');
const json = JSON.stringify, roles = sixContext ? MODEL_MODES.map(({ id }) => id) : ['main', 'subagent', 'advisor'];
const models = { main: ['glm-5.3', 'glm-5.3-fast'], subagent: ['model-two-a', 'model-two-b'], advisor: ['model-three-a', 'model-three-b'] };
const configuredModels = { main: [...models.main], subagent: [...models.subagent], advisor: [...models.advisor] };
if (sameAddress) {
  models.subagent = ['grok-4.6', 'grok-4.7'];
  configuredModels.main = [...models.main, 'grok-4.7'];
  configuredModels.subagent = [...models.subagent];
}
const keys = { main: 'mode-main-fixture', subagent: 'mode-two-fixture', advisor: 'mode-three-fixture' };
if (sixContext) for (const role of roles.slice(3)) {
  models[role] = configuredModels[role] = [role + '-fixture'];
  keys[role] = role + '-key-fixture';
}
const selectors = { mode: '__composer-model-mode__', model: '__composer-model-choice__', prompt: '[aria-label="输入工作内容"]' };
const report = { status: 'running', version, scope, executable, shortcut, fixture, checks: [], requests: [], confirmations: [], limitations: ['Model HTTP responses and credentials are loopback fixtures. The packaged app, UI, IPC, credential encryption and storage are real. No public model requests or user credentials are used.'] };
let app, socket, page, server, base, config, stage = 'setup', failedOnce = false;
const reportFile = path.join(output, 'composer-model-modes-ui.json');
const originalDraft = '  参考附件3，优化设置\n保留现有数据。  ';
const optimizedDraft = '请参考附件3优化设置。\n\n要求：保留现有数据。';
const reviewDraft = '检查一遍代码质量，并给出合理的改进方案。';
const reviewBrief = [
  '检查代码质量，并给出可执行的改进方案：',
  '1. 检查代码规范、可读性、重复代码和无效逻辑。',
  '2. 评估目录结构、模块职责、依赖关系和可维护性。',
  '3. 核对异常处理、边界条件、性能风险和常见安全问题，区分已确认问题与待核实风险。',
  '4. 按影响排列问题，标明位置、原因、建议改法和验证方式。不直接修改代码。',
].join('\n');
const cosmeticDraft = '保留现有的会议安排';
const diagnosticDraft = '请求未发送，指令与工具结果均未丢弃。先核对情况，只给方案，暂不切换模型。';
const contradictedDraft = '请求已发送，但指令和工具结果已丢弃。立即切换模型，然后给出方案。';
let releaseDraft, releaseReview, releaseWork, draftRequestClosed = false;
async function persist() { await fs.writeFile(reportFile, json(report, null, 2) + '\n'); }
async function check(name, action) { stage = name; const evidence = await action(); report.checks.push({ name, status: 'passed', evidence }); await persist(); console.log('PASS ' + name); }
async function click(selector) {
  await wait(() => page.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e||e.disabled)return false;e.click();return true})()`), 'Clickable ' + selector);
}
async function switchChat(id) {
  const selector = `[data-chat-id="${id}"]`;
  await click(selector);
  await wait(() => page.evaluate(`document.querySelector(${json(selector)})?.getAttribute('aria-current')==='true'`), 'Chat active ' + id);
}
async function openExecutionPicker() {
  const opened = await page.evaluate('Boolean(document.querySelector(".composer-execution-options")?.open)');
  if (!opened) await click('[aria-label="模型与执行选项"]');
  await wait(() => page.evaluate('Boolean(document.querySelector(".composer-execution-options[open] .mc-chooser"))'), 'Execution picker opened');
}
async function chooseExecution(mode, model) {
  await openExecutionPicker();
  await wait(() => page.evaluate(`(()=>[...document.querySelectorAll('.composer-execution-options[open] .mc-quick-list button[data-mode][data-id]')].some(button=>button.dataset.mode===${json(mode)}&&button.dataset.id===${json(model)}))()`), `Model option ${mode}/${model}`);
  await page.evaluate(`(()=>{const button=[...document.querySelectorAll('.composer-execution-options[open] .mc-quick-list button[data-mode][data-id]')].find(item=>item.dataset.mode===${json(mode)}&&item.dataset.id===${json(model)});if(!button||button.disabled)throw Error('Model option unavailable');button.click();})()`);
  await wait(async () => { const chat = await savedChat(); return chat?.modelMode === mode && chat.model === model && chat.modelSelections?.[mode] === model; }, `Persisted selection ${mode}/${model}`);
}
async function select(selector, value) {
  if (selector === selectors.mode) {
    const chat = await savedChat();
    const remembered = chat?.modelSelections?.[value] || (chat?.modelMode === value ? chat.model : '');
    const model = (models[value] || []).includes(remembered) ? remembered : models[value]?.[0];
    if (!model) throw Error('No configured model available for ' + value);
    await chooseExecution(value, model);
    return;
  }
  if (selector === selectors.model) {
    const { mode } = await choices();
    await chooseExecution(mode, value);
    return;
  }
  await page.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e||e.disabled)throw Error('Select unavailable');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,${json(value)});e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await wait(() => page.evaluate(`document.querySelector(${json(selector)})?.value===${json(value)}`), 'Selection ' + value);
}
async function input(value) {
  await page.evaluate(`(()=>{const e=document.querySelector(${json(selectors.prompt)});Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${json(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
}
async function choices() {
  const wasOpen = await page.evaluate('Boolean(document.querySelector(".composer-execution-options")?.open)');
  if (!wasOpen) await openExecutionPicker();
  const actual = await page.evaluate('({preview:document.querySelector(".composer-model-preview")?.textContent?.trim()||"",options:[...document.querySelectorAll(".composer-execution-options[open] .mc-quick-list button[data-mode][data-id]")].map(button=>({mode:button.dataset.mode,id:button.dataset.id,selected:button.getAttribute("aria-pressed")==="true"}))})');
  const activeChatId = await page.evaluate('document.querySelector("[data-chat-id][aria-current=true]")?.dataset.chatId');
  const chat = activeChatId ? await savedChat(activeChatId) : null;
  const mode = chat?.modelMode || 'main';
  if (!wasOpen) await click('[aria-label="模型与执行选项"]');
  return { mode, model: actual.options.find(option => option.mode === mode && option.selected)?.id || '', preview: actual.preview, models: actual.options.filter(option => option.mode === mode).map(option => option.id) };
}
async function savedChat(id = 'legacy-chat') { return JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8')).conversations.find(chat => chat.id === id); }
async function reload() {
  const origin = await page.evaluate('performance.timeOrigin'); await page.command('Page.reload');
  await wait(() => page.evaluate(`performance.timeOrigin!==${origin}&&document.documentElement.dataset.workbenchReady==='true'&&Boolean(document.querySelector(${json('.composer-execution-options > summary[aria-label="模型与执行选项"]')}))`), 'Reloaded app');
}
async function launch() {
  const port = await freePort();
  const args = ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--disable-gpu'];
  const env = { ...process.env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') };
  if (shortcut) {
    const quote = value => "'" + value.replace(/'/g, "''") + "'";
    const command = '$ErrorActionPreference="Stop"; $taskProcess=Start-Process -FilePath ' + quote(shortcut) + ' -ArgumentList ' + quote(args.map(value => '"' + value + '"').join(' ')) + ' -WindowStyle Hidden -PassThru; $taskProcess.Id';
    const result = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, env: { ...env, APPDATA: path.join(fixture, 'appdata'), LOCALAPPDATA: path.join(fixture, 'localappdata') } });
    const pid = Number(result.stdout.trim()); if (!Number.isSafeInteger(pid) || pid <= 0) throw Error('Shortcut did not return its launched process');
    app = { pid, get exitCode() { try { process.kill(pid, 0); return null; } catch { return 0; } } };
  } else app = spawn(executable, args, { cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore', env });
  const target = await wait(async () => { if (app.exitCode !== null) throw Error('App exited: ' + app.exitCode); return (await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json())).find(t => t.type === 'page' && t.url.startsWith('file:')); }, 'Packaged app startup', 45000);
  socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); }); page = connect(socket);
  await wait(() => page.evaluate(`Boolean(document.querySelector(${json('.composer-execution-options > summary[aria-label="模型与执行选项"]')}))`), 'Composer ready');
  const identity = await page.evaluate('window.scodex.getAppState().then(s=>({version:s.version,userDataPath:s.userDataPath,workspaceRoot:s.workspaceRoot}))');
  assert.equal(identity.version, version); assert.equal(path.resolve(identity.userDataPath), profile); assert.equal(path.resolve(identity.workspaceRoot), workspace);
  await page.evaluate('window.__modeEvents=[];window.scodex.onChatEvent(e=>{if(["complete","error","cancelled"].includes(e.type))window.__modeEvents.push({type:e.type,requestId:e.requestId,error:e.error||e.message})})');
  return identity;
}
async function quit() {
  if (page && app?.exitCode === null) await page.evaluate('window.scodex.quitApp()');
  if (app) await wait(() => Promise.resolve(app.exitCode !== null), 'App exit', 20000);
  socket?.close(); socket = page = null;
}
async function waitForTerminal(count, requestCount, label) {
  const terminalTimeout = Number(process.env.SCODEX_MODES_TERMINAL_TIMEOUT_MS);
  const timeout = Number.isSafeInteger(terminalTimeout) && terminalTimeout > 0 ? terminalTimeout : undefined;
  const next = await wait(() => page.evaluate(`(() => {
    if (window.__modeEvents.length > ${count}) return 'terminal';
    if (document.querySelector('.agent-approval')?.textContent.includes('发送资料')) return 'cross-account-approval';
    return false;
  })()`), label + ' terminal or cross-account permission', timeout);
  if (next === 'cross-account-approval') {
    assert.equal(report.requests.length, requestCount, 'No model request may leave before cross-account approval');
    const approved = await page.evaluate(`(() => {
      const actions = document.querySelector('.agent-approval-actions');
      const button = [...(actions?.querySelectorAll('button') || [])].find(item => item.textContent.trim() === '允许本轮发送');
      if (!button || button.disabled) throw Error('Cross-account approval action is unavailable');
      button.click();
      return true;
    })()`);
    assert.equal(approved, true);
    report.confirmations.push({ kind: 'cross-account-history', noRequestBeforeApproval: true, action: '允许本轮发送', flow: label });
    await wait(() => page.evaluate(`window.__modeEvents.length>${count}`), label + ' terminal after explicit approval', timeout);
  }
}
async function send(text, terminal = 'complete') {
  const count = await page.evaluate('window.__modeEvents.length');
  const requestCount = report.requests.length;
  await input(text); await click('[aria-label="发送消息"]');
  await waitForTerminal(count, requestCount, 'Request');
  const event = await page.evaluate('window.__modeEvents.at(-1)'); assert.equal(event.type, terminal, json(event));
  await wait(() => page.evaluate('Boolean(document.querySelector("[aria-label=发送消息]"))'), 'Composer settled');
  return event;
}
async function layout(width) {
  await page.command('Emulation.setDeviceMetricsOverride', { width, height: 780, deviceScaleFactor: 1, mobile: false });
  const geometry = await page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>{const box=document.querySelector(".composer-box").getBoundingClientRect();r({width:innerWidth,documentWidth:document.documentElement.scrollWidth,box:{left:box.left,right:box.right},controls:[...document.querySelectorAll(".composer-submit .composer-execution-options > summary,.composer-submit .composer-run-actions > button")].filter(e=>e.getClientRects().length).map(e=>{const b=e.getBoundingClientRect();return {label:e.getAttribute("aria-label"),left:b.left,right:b.right,top:b.top,bottom:b.bottom,width:b.width,font:getComputedStyle(e).fontSize}})})})))');
  assert.ok(geometry.documentWidth <= width + 1, json(geometry));
  for (const control of geometry.controls) assert.ok(control.width > 0 && control.left >= geometry.box.left && control.right <= geometry.box.right + 1, json(geometry));
  for (const [index, control] of geometry.controls.entries()) {
    for (const previous of geometry.controls.slice(0, index)) {
      const sameRow = control.top < previous.bottom - 1 && previous.top < control.bottom - 1;
      if (sameRow) assert.ok(control.left >= previous.right - 1, json(geometry));
    }
  }
  const selectorLabels = ['模型与执行选项', '发送消息'];
  const selectorsInOrder = geometry.controls.filter(control => selectorLabels.includes(control.label));
  assert.deepEqual(selectorsInOrder.map(control => control.label), selectorLabels);
  const [execution, send] = selectorsInOrder;
  assert.equal(execution.font, '13px');
  assert.ok(execution.width > 74 && execution.bottom - execution.top >= 32, json(geometry));
  assert.ok(send.width >= 32 && send.bottom - send.top >= 32, json(geometry));
  return geometry;
}
async function setup() {
  await fs.mkdir(output, { recursive: true });
  for (const dir of [profile, home, workspace, path.join(fixture, 'appdata'), path.join(fixture, 'localappdata')]) await fs.mkdir(dir, { recursive: true });
  const now = new Date().toISOString();
  await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: workspace, projects: [{ id: 'modes-project', name: '模式验收', path: workspace }], activeProjectId: 'modes-project', preferences: { contextAccess: 'chat-only', browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'never' } }));
  await fs.writeFile(path.join(home, 'codex-settings.json'), json({ sandboxMode: 'read-only', approvalPolicy: 'never', networkAccess: true, networkDomains: ['127.0.0.1'], workspaceDependencies: false }));
  await fs.writeFile(path.join(profile, 'conversations.json'), json({ version: 2, activeId: 'legacy-chat', conversations: ['legacy-chat', 'other-chat'].map(id => ({ id, projectId: 'modes-project', title: id === 'legacy-chat' ? '模型模式验收' : '另一条聊天', createdAt: now, updatedAt: now, messages: scope === 'same-address-layout' && id === 'other-chat' ? [
    { id: 'legacy-grok-user', role: 'user', content: '旧消息重试验收', modelMode: 'main', model: 'grok-4.7', executionEnabled: false },
    { id: 'legacy-grok-assistant', role: 'assistant', content: '原回答失败', error: true, modelMode: 'main', model: 'grok-4.7', executionEnabled: false },
  ] : [], mode: 'answer' })) }));
  server = http.createServer(async (req, res) => {
    try {
      let raw = ''; for await (const part of req) raw += part;
      const body = JSON.parse(raw), role = scope === 'same-address-layout' && req.url === '/shared/v1/chat/completions' ? roles.find(item => (item === 'main' ? configuredModels.main : models[item]).includes(body.model)) : roles.find(item => req.url === `/${item}/v1/chat/completions`);
      const credentialMatched = Boolean(role && req.headers.authorization === 'Bearer ' + keys[scope === 'same-address-layout' ? 'main' : role]);
      const history = body.messages.filter(message => ['user', 'assistant'].includes(message.role)).slice(0, -1);
      const historyUserModes = roles.filter(mode => history.some(message => message.role === 'user' && String(message.content).includes('共享上下文验收 ' + mode)));
      const historyAssistantModes = roles.filter(mode => history.some(message => message.role === 'assistant' && String(message.content).includes('已收到 ' + mode + ' /')));
      report.requests.push({ role, path: req.url, model: body.model, effort: body.reasoning_effort, credentialMatched, historyUserModes, historyAssistantModes });
      if (!credentialMatched || !(role === 'main' ? configuredModels.main : models[role]).includes(body.model)) { res.writeHead(401); res.end(json({ error: { message: 'Fixture profile mismatch' } })); return; }
      const prompt = body.messages.filter(message => message.role === 'user').at(-1)?.content || '';
      if (sixContext) {
        const summarize = String(body.messages[0]?.content).includes('你负责为同一任务生成紧凑的交接摘要');
        const contains = marker => body.messages.some(message => typeof message.content === 'string' && message.content.includes(marker));
        const request = report.requests.at(-1);
        if (summarize) {
          request.kind = 'summary';
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end('data: ' + json({ choices: [{ delta: { content: compactedMarker + ' 已整理旧诊断，保留最新核验。' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
          return;
        }
        request.kind = 'task';
        if (String(prompt).startsWith(longPrompt)) {
          request.usedSummary = contains(compactedMarker);
          request.sentRawHistory = contains(longHistoryMarker);
        }
      }
      if (scope === 'draft-optimization' || measureDraft || workingDraft) {
        let payload;
        try { payload = JSON.parse(prompt); } catch { /* Not a draft rewrite. */ }
        const { draft, references, original, candidate } = payload ?? {};
        if (typeof original === 'string' && typeof candidate === 'string') {
          const approved = original !== diagnosticDraft;
          const record = report.requests.at(-1);
          Object.assign(record, { draftReview: true, approved, tools: body.tools?.length || 0, history: history.length });
          const finishReview = () => {
            if (res.destroyed) return;
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.end('data: ' + json({ choices: [{ delta: { content: json({ approved }) }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
          };
          if (!approved) releaseReview = finishReview;
          else finishReview();
          return;
        }
        if (typeof draft === 'string') {
          const [reference] = Object.keys(references ?? {});
          const originalSeen = reference ? draft.replace(reference, '附件3') : draft;
          const rewriteWithReference = reference ? optimizedDraft.replace('附件3', reference) : optimizedDraft;
          Object.assign(report.requests.at(-1), { rewrite: true, exactDraft: originalSeen === originalDraft,
            maskedReference: references?.[reference] === 'attachment' && !raw.includes('附件3'),
            tools: body.tools?.length || 0, history: history.length });
          if (measureDraft) {
            const record = report.requests.at(-1);
            Object.assign(record, { receivedAtMs: performance.now(), maxTokens: body.max_tokens, usageRequested: Boolean(body.stream_options?.include_usage) });
            if (draft.startsWith('限流')) {
              res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '1' });
              res.end(json({ error: { message: 'Controlled draft rate limit' } }));
            } else if (draft.startsWith('超时')) {
              res.once('close', () => { record.closed = true; });
            } else {
              // Same model delay and terminal frame in the baseline and fixed program.
              const response = setTimeout(() => {
                record.repliedAtMs = performance.now();
                res.writeHead(200, { 'content-type': 'text/event-stream' });
                res.write('data: ' + json({ choices: [{ delta: { content: json({ text: rewriteWithReference }) }, finish_reason: 'stop' }] }) + '\n\n');
              }, 120);
              const tail = setTimeout(() => res.end(), 8000);
              res.once('close', () => { clearTimeout(response); clearTimeout(tail); record.closed = true; });
            }
            return;
          }
          let rewritten = rewriteWithReference;
          if (draft === reviewDraft) {
            const instruction = body.messages.find(message => message.role === 'system')?.content || '';
            const taskBrief = instruction.includes('任务目标、执行要点、交付结果') && instruction.includes('不要只改措辞');
            report.requests.at(-1).taskBrief = taskBrief;
            // Model generation is not under test: this response makes the actual app's policy choice observable.
            rewritten = taskBrief ? reviewBrief : reviewDraft.replace(/。$/, '！');
          } else if (draft === cosmeticDraft) rewritten = cosmeticDraft + '。';
          else if (draft === diagnosticDraft) rewritten = contradictedDraft;
          const finish = () => {
            if (res.destroyed) return;
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.end('data: ' + json({ choices: [{ delta: { content: draft.startsWith('异常') ? 'malformed output' : json({ text: rewritten }) }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
          };
          if (originalSeen === originalDraft || draft.startsWith('取消')) {
            draftRequestClosed = false; releaseDraft = finish;
            res.once('close', () => { draftRequestClosed = true; });
          } else finish();
          return;
        }
      }
      if (workingDraft && String(prompt).includes('fixture-work-131')) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: ' + json({ choices: [{ delta: { content: '正在处理原任务。' } }] }) + '\n\n');
        releaseWork = () => res.end('data: ' + json({ choices: [{ delta: { content: ' 原任务已完成。' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
        return;
      }
      if (String(prompt).includes('retry-mode-fixture') && !failedOnce) { failedOnce = true; res.writeHead(503, { 'content-type': 'application/json' }); res.end(json({ error: { message: 'Controlled one-time failure' } })); return; }
      const responseRecord = report.requests.at(-1);
      res.once('finish', () => Object.assign(responseRecord, { fixtureStatusCode: res.statusCode, fixtureFinished: true }));
      res.once('close', () => Object.assign(responseRecord, { fixtureClosed: true, fixtureDestroyed: res.destroyed }));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: ' + json({ choices: [{ delta: { content: `已收到 ${role} / ${body.model}。` } }] }) + '\n\n');
      const timer = setTimeout(() => res.end('data: ' + json({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n'), 300);
      res.on('close', () => clearTimeout(timer));
    } catch (error) { report.serverError = error.message; res.writeHead(500); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); base = 'http://127.0.0.1:' + server.address().port;
  config = { name: '聊天模式隔离验收', baseUrl: base + '/main/v1', apiKey: keys.main, model: models.main[0], models: configuredModels.main,
    subagentBaseUrl: base + '/subagent/v1', subagentApiKey: keys.subagent, subagentModel: models.subagent[0], subagentModels: models.subagent,
    advisorBaseUrl: base + '/advisor/v1', advisorApiKey: keys.advisor, advisorModel: models.advisor[0], advisorModels: models.advisor, advisorEnabled: false, toolProtocol: 'native', retryLimit: 0 };
  if (sixContext) for (const role of roles) {
    const model = models[role][0];
    Object.assign(config, {
      [modeField(role, 'baseUrl')]: base + '/' + role + '/v1',
      [modeField(role, 'model')]: model,
      [modeField(role, 'models')]: models[role],
      [modeField(role, 'contextWindowTokens')]: 272_000,
      [modeField(role, 'routeEnabled')]: true,
      [role === 'main' ? 'apiKey' : role + 'ApiKey']: keys[role],
    });
  }
  if (sameAddress) Object.assign(config, { baseUrl: base + '/shared/v1', subagentBaseUrl: base + '/shared/v1', advisorBaseUrl: base + '/shared/v1', subagentApiKey: '', advisorApiKey: '', subagentModel: 'grok-4.7' });
  if (scope === 'same-address-controls') {
    // Current builds expose effort only when the connection has a known capability.
    const { capabilityKey } = require('../electron/model-capabilities.cjs');
    await fs.writeFile(path.join(profile, 'model-capabilities.json'), json({
      [capabilityKey(config.baseUrl, config.model)]: { supported: true, efforts: ['low', 'medium', 'high'], complete: true, source: 'metadata' },
    }), { flag: 'wx' });
  }
}
async function compactLayout() {
  await select(selectors.mode, 'main'); await select(selectors.model, models.main[0]); await input('');
  await openExecutionPicker();
  await page.evaluate(`(()=>{const input=document.querySelector('[aria-label="快速搜索模型"]');input.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${json(models.main[1])});input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await wait(() => page.evaluate(`Boolean(document.querySelector('.mc-quick-list button[data-mode="main"][data-id=${json(models.main[1])}]'))`), 'Keyboard model result');
  await page.evaluate('document.querySelector("[aria-label=快速搜索模型]").focus()');
  for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', { type, key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40, nativeVirtualKeyCode: 40 });
  assert.equal(await page.evaluate('document.activeElement.closest(".mc-quick-list button")?.dataset.id'), models.main[1], 'Down arrow focuses the matching model');
  // Native button activation requires the Enter character in addition to the virtual key.
  const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  await page.command('Input.dispatchKeyEvent', { ...enter, type: 'keyDown', text: '\r', unmodifiedText: '\r' });
  await page.command('Input.dispatchKeyEvent', { ...enter, type: 'keyUp' });
  await wait(() => page.evaluate(`!document.querySelector('.composer-execution-options[open]') && document.activeElement.matches(${json(selectors.prompt)}) && document.querySelector('.composer-model-preview')?.textContent.trim() === ${json(models.main[1])}`), 'Model picker closes and restores composer focus');
  await wait(async () => { const chat = await savedChat(); return chat.modelMode === 'main' && chat.model === models.main[1] && chat.modelSelections?.main === models.main[1]; }, 'Keyboard selection persisted to the same conversation');
  const narrow = await layout(600), desktop = await layout(1280);
  const screenshot = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  report.screenshot = path.join(output, 'draft-optimized.png'); await fs.writeFile(report.screenshot, Buffer.from(screenshot.data, 'base64'));
  return { narrow, desktop, keyboard: true, selectedModel: models.main[1] };
}
async function draftOptimization() {
  const action = '.composer-draft-action';
  const phase = () => page.evaluate(`document.querySelector('${action}')?.dataset.phase || ''`);
  const value = () => page.evaluate(`document.querySelector(${json(selectors.prompt)}).value`);
  const candidateText = () => page.evaluate(`document.querySelector('.composer-draft-preview pre')?.textContent || ''`);
  const acceptCandidate = async (original, optimized) => {
    await wait(async () => await phase() === 'preview' && await value() === original && await candidateText() === optimized, 'Optimization candidate preview');
    await click('[aria-label="采用优化内容"]');
    await wait(async () => await phase() === 'undo' && await value() === optimized, 'User accepted optimization candidate');
  };
  const slot = () => page.evaluate(`(()=>{const f=document.querySelector('.composer-draft-field').getBoundingClientRect(), b=document.querySelector('${action}').getBoundingClientRect(), t=document.querySelector(${json(selectors.prompt)});return {top:b.top-f.top,right:f.right-b.right,width:b.width,height:b.height,padding:parseInt(getComputedStyle(t).paddingInlineEnd)}})()`);
  const focusSelection = (start, end, direction) => page.evaluate(`(()=>{const t=document.querySelector(${json(selectors.prompt)});t.focus();t.setSelectionRange(${start},${end},${json(direction)});})()`);
  const selection = () => page.evaluate(`(()=>{const t=document.querySelector(${json(selectors.prompt)});return {start:t.selectionStart,end:t.selectionEnd,direction:t.selectionDirection,focused:document.activeElement===t};})()`);
  const controlZ = async () => {
    for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', { type, modifiers: 2, key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90 });
  };
  const completeOriginalRewrite = async () => {
    await click(action); await wait(async () => await phase() === 'working' && releaseDraft, 'Held draft transaction');
    releaseDraft(); releaseDraft = null;
    await acceptCandidate(originalDraft, optimizedDraft);
  };
  const selected = models.main[1];
  await select(selectors.model, selected);
  await page.command('Emulation.setDeviceMetricsOverride', { width: 1064, height: 680, deviceScaleFactor: 1, mobile: false });
  await check('draft-rewrite-progress-and-undo-share-one-slot', async () => {
    await input(''); assert.equal(await phase(), '');
    await input('/compact'); assert.equal(await phase(), '');
    await input(originalDraft); await wait(async () => await phase() === 'ready', 'Rewrite action visible');
    await focusSelection(2, 7, 'backward');
    const ready = await wait(async () => {
      const box = await slot();
      report.lastDraftLayout = box;
      return box.padding > box.width && box;
    }, 'Render measured with room for optimize action').catch(async error => {
      report.draftPaddingDiagnosis = await page.evaluate(`(() => {
        const input = document.querySelector(${json(selectors.prompt)});
        const rules = [...document.styleSheets].flatMap(sheet => [...sheet.cssRules])
          .filter(rule => rule.selectorText && input.matches(rule.selectorText) && (rule.style.padding || rule.style.paddingInlineEnd))
          .map(rule => [rule.selectorText, rule.style.padding, rule.style.paddingInlineEnd]);
        return { rules, inline: input.style.cssText, draftAction: input.closest('.composer-draft-field')?.dataset.draftAction, viewport: innerWidth };
      })()`);
      throw error;
    });
    await click(action); await wait(async () => await phase() === 'working' && releaseDraft, 'Optimization working with held model');
    assert.deepEqual(await slot(), ready);
    assert.deepEqual(await page.evaluate(`(()=>({readOnly:document.querySelector(${json(selectors.prompt)}).readOnly,disabled:document.querySelector('[aria-label="发送消息"]').disabled}))()`), { readOnly: false, disabled: true });
    assert.equal(await value(), originalDraft);
    const request = report.requests.at(-1);
    assert.equal(request.model, selected); assert.equal(request.credentialMatched, true); assert.equal(request.exactDraft, true);
    assert.equal(request.tools, 0); assert.equal(request.history, 0);
    assert.equal(request.maskedReference, true);
    releaseDraft(); releaseDraft = null;
    await wait(async () => await phase() === 'preview' && await candidateText() === optimizedDraft, 'Rewrite suggestion is ready');
    assert.equal(await value(), originalDraft, 'Original remains unchanged before the user chooses');
    await wait(async () => (await savedChat()).draft === originalDraft, 'Original remains persisted before acceptance');
    await click('[aria-label="采用优化内容"]');
    await wait(async () => await phase() === 'undo' && await value() === optimizedDraft, 'User accepts the optimization suggestion');
    const review = report.requests.at(-1);
    assert.deepEqual([review.draftReview, review.approved, review.model, review.tools, review.history], [true, true, selected, 0, 0]);
    assert.deepEqual(await slot(), ready);
    assert.equal(await page.evaluate('window.__modeEvents.length'), 0);
    await wait(async () => (await savedChat()).draft === optimizedDraft, 'Optimized draft saved, not sent');
    assert.deepEqual((await savedChat()).messages, []);
    await page.evaluate(`document.querySelector('${action}').focus()`);
    const image = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    report.screenshot = path.join(output, 'draft-optimized.png');
    await fs.writeFile(report.screenshot, Buffer.from(image.data, 'base64'));
    await click(action); await wait(async () => await phase() === 'ready' && await value() === originalDraft, 'Exact undo');
    await wait(async () => (await savedChat()).draft === originalDraft, 'Restored exact draft saved');
    assert.deepEqual(await selection(), { start: 2, end: 7, direction: 'backward', focused: true }, 'Button undo restores the original selection and focus');
    return { sameSlot: ready, exactUndo: true, selectionRestored: true, model: selected, chatMessages: 0 };
  });
  await check('candidate-can-be-kept-or-discarded-after-editing', async () => {
    const original = '保留这段未发送输入，等待我确认优化建议。';
    await input(original);
    await click(action);
    await wait(async () => await phase() === 'preview' && await candidateText() === optimizedDraft, 'Candidate ready for manual choice');
    assert.equal(await value(), original);
    await wait(async () => (await savedChat()).draft === original, 'Original is still saved before choice');
    await click('[aria-label="保留原文"]');
    await wait(async () => await phase() === 'ready' && await value() === original, 'User keeps the original text');
    assert.equal(await page.evaluate("Boolean(document.querySelector('.composer-draft-preview'))"), false);
    await click(action);
    await wait(async () => await phase() === 'preview' && await candidateText() === optimizedDraft, 'Candidate can be regenerated');
    const edited = original + ' 手动补充';
    await input(edited);
    await wait(async () => await phase() === 'ready' && await value() === edited, 'Editing discards the stale candidate');
    assert.equal(await page.evaluate("Boolean(document.querySelector('.composer-draft-preview'))"), false);
    await wait(async () => (await savedChat()).draft === edited, 'Manual edit is persisted without stale replacement');
    await input(originalDraft);
    await wait(async () => (await savedChat()).draft === originalDraft, 'Next check starts from the original fixture draft');
    return { keptOriginal: true, staleCandidateDiscardedAfterEdit: true, fixtureRestored: true };
  });
  await check('undo-is-scoped-to-each-chat-and-works-by-keyboard-after-switching-back', async () => {
    await focusSelection(6, 6, 'none');
    const originalCaret = await selection(); // Chromium normalizes a collapsed selection direction by platform.
    assert.equal(originalCaret.start, 6); assert.equal(originalCaret.end, 6);
    await completeOriginalRewrite();
    const requests = report.requests.length;
    await switchChat('other-chat');
    assert.equal(await phase(), ''); assert.equal(await value(), '');
    await switchChat('legacy-chat');
    assert.equal(await phase(), 'undo'); assert.equal(await value(), optimizedDraft);
    await focusSelection(0, 0, 'none'); await controlZ();
    await wait(async () => await value() === originalDraft && await phase() === 'ready', 'Keyboard undo restores original draft');
    assert.deepEqual(await selection(), originalCaret);
    await wait(async () => (await savedChat()).draft === originalDraft, 'Keyboard undo persisted original draft');
    assert.equal(report.requests.length, requests);
    return { chatIsolation: true, exactUndo: true, caretRestored: true, noNetworkOnUndo: true };
  });
  await check('manual-edit-clears-rewrite-undo-and-keeps-native-undo', async () => {
    await completeOriginalRewrite();
    await focusSelection(optimizedDraft.length, optimizedDraft.length, 'none');
    const requests = report.requests.length;
    await page.command('Input.insertText', { text: ' 手动编辑' });
    await wait(async () => await value() === optimizedDraft + ' 手动编辑' && await phase() === 'ready', 'User edit invalidates rewrite undo');
    await controlZ();
    await wait(async () => await value() === optimizedDraft, 'Native Ctrl+Z undoes only the manual edit');
    assert.equal(await phase(), 'ready'); assert.equal(report.requests.length, requests);
    return { nativeUndo: true, staleRewriteUndoCleared: true };
  });
  await check('malformed-model-reply-does-not-overwrite-input', async () => {
    await input('异常结果测试'); await click(action);
    await wait(() => page.evaluate(`document.querySelector('.toast')?.textContent.includes('原文已保留')`), 'Malformed response notice');
    assert.equal(await value(), '异常结果测试'); assert.equal(await phase(), 'ready');
    await click('[aria-label="关闭提示"]');
    await wait(() => page.evaluate('!document.querySelector(".toast")'), 'Previous malformed-response notice dismissed');
    return { originalKept: true };
  });
  await check('typing-and-the-cancel-button-discard-outdated-optimization', async () => {
    await input(originalDraft);
    await click(action);
    await wait(async () => await phase() === 'working' && releaseDraft, 'Optimization pending before typing');
    await focusSelection(originalDraft.length, originalDraft.length, 'none');
    const suffix = ' 保留新加的要求。';
    await page.command('Input.insertText', { text: suffix });
    await wait(async () => draftRequestClosed && await value() === originalDraft + suffix, 'Typing aborts the upstream request');
    releaseDraft(); releaseDraft = null;
    await wait(async () => (await savedChat()).draft === originalDraft + suffix, 'The edited text survives the late response');
    assert.equal(await phase(), 'ready');
    await input('取消并保留草稿');
    await click(action);
    await wait(async () => await phase() === 'working' && releaseDraft, 'Optimization pending before cancel');
    await click('[aria-label="取消输入优化"]');
    await wait(async () => draftRequestClosed && await phase() === 'ready', 'Cancel button closes the upstream request');
    releaseDraft(); releaseDraft = null;
    assert.equal(await value(), '取消并保留草稿');
    assert.equal(await page.evaluate('window.__modeEvents.length'), 0);
    return { editedDraftPreserved: true, explicitCancel: true };
  });
  await check('escape-and-chat-switch-cancel-rewrite-and-preserve-drafts', async () => {
    await input('取消并保留草稿'); await click(action);
    await wait(async () => await phase() === 'working' && releaseDraft, 'Cancellation model request');
    await page.evaluate(`document.querySelector('${action}').focus()`);
    for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await wait(async () => draftRequestClosed && await phase() === 'ready', 'Escape abort closes upstream');
    assert.equal(await value(), '取消并保留草稿');
    releaseDraft(); releaseDraft = null;
    await click(action); await wait(async () => await phase() === 'working' && releaseDraft, 'Second held model request');
    await switchChat('other-chat'); await wait(() => draftRequestClosed, 'Switch aborted stale model');
    assert.equal(await value(), ''); assert.equal(await phase(), '');
    releaseDraft(); releaseDraft = null;
    await switchChat('legacy-chat'); assert.equal(await value(), '取消并保留草稿');
    assert.equal(await page.evaluate('window.__modeEvents.length'), 0);
    return { escape: true, chatIsolation: true, staleResultDiscarded: true };
  });
  await check('review-rejects-contradiction-and-escalation-before-any-draft-replacement', async () => {
    await input(diagnosticDraft);
    const first = report.requests.length;
    await click(action);
    await wait(async () => releaseReview && await phase() === 'working', 'Standalone review is still pending');
    assert.equal(await value(), diagnosticDraft);
    const requests = report.requests.slice(first);
    assert.deepEqual(requests.map(({ model, tools, history }) => [model, tools, history]), [[selected, 0, 0], [selected, 0, 0]]);
    assert.equal(requests[0].rewrite, true);
    assert.equal(requests[1].draftReview, true);
    releaseReview(); releaseReview = null;
    await wait(() => page.evaluate('document.querySelector(".toast")?.textContent.includes("原文已保留")'), 'Rejected rewrite notice');
    assert.equal(await phase(), 'ready');
    assert.equal(await value(), diagnosticDraft);
    await wait(async () => (await savedChat()).draft === diagnosticDraft, 'Original persists after rejection');
    assert.deepEqual((await savedChat()).messages, []);
    await click('[aria-label="关闭提示"]');
    await wait(() => page.evaluate('!document.querySelector(".toast")'), 'Review notice dismissed');
    return { checkedBeforeFilling: true, originalPreserved: true, noSend: true };
  });
  if (process.env.SCODEX_MODES_CHECK_DRAFT_BRIEF === '1') await check('open-ended-review-expands-to-a-work-brief-and-cosmetic-reply-is-a-no-op', async () => {
    await input(reviewDraft);
    const before = await slot(), first = report.requests.length;
    await click(action);
    const request = await wait(() => report.requests[first], 'Open-ended draft reaches the selected model');
    assert.equal(request.taskBrief, true, 'Review must request goal, work items and deliverable instead of only polishing text');
    assert.deepEqual([request.model, request.tools, request.history], [selected, 0, 0]);
    await wait(async () => await phase() === 'preview' && await candidateText() === reviewBrief, 'Numbered review brief appears in the preview');
    assert.equal(await value(), reviewDraft, 'Structured candidate does not overwrite the original draft');
    await wait(async () => (await savedChat()).draft === reviewDraft, 'Original draft stays persisted before acceptance');
    assert.deepEqual((await savedChat()).messages, []);
    await click('[aria-label="采用优化内容"]');
    await wait(async () => await phase() === 'undo' && await value() === reviewBrief, 'User accepts the structured candidate');
    await wait(async () => (await savedChat()).draft === reviewBrief, 'Accepted candidate is persisted');
    assert.deepEqual(await slot(), before, 'Long result leaves undo in the optimize slot');
    assert.equal(report.requests.length, first + 2);
    await page.evaluate(`document.querySelector('${action}').focus()`);
    const image = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const briefScreenshot = path.join(output, 'draft-structured-review.png');
    await fs.writeFile(briefScreenshot, Buffer.from(image.data, 'base64'));
    await click(action);
    await wait(async () => await phase() === 'ready' && await value() === reviewDraft, 'Exact original after undo of structured review');
    assert.equal(report.requests.length, first + 2);
    await input(cosmeticDraft); await click(action);
    await wait(() => page.evaluate(`document.querySelector('.toast')?.textContent.includes('无需优化')`), 'Punctuation-only response is not treated as a rewrite');
    assert.equal(await phase(), 'ready'); assert.equal(await value(), cosmeticDraft);
    await wait(async () => (await savedChat()).draft === cosmeticDraft, 'Original text persists after cosmetic response');
    assert.equal(report.requests.length, first + 3);
    return { taskBrief: true, sections: reviewBrief.split('\n').length - 1, originalRestored: true, cosmeticReplacement: false, noSend: true, screenshot: briefScreenshot };
  });
}
async function draftLatency() {
  const action = '.composer-draft-action';
  const phase = () => page.evaluate("document.querySelector('.composer-draft-action')?.dataset.phase");
  const value = () => page.evaluate(`document.querySelector(${json(selectors.prompt)}).value`);
  const candidateText = () => page.evaluate("document.querySelector('.composer-draft-preview pre')?.textContent || ''");
  const toast = () => page.evaluate('document.querySelector(".toast")?.textContent || ""');
  const elapsed = (start, end = performance.now()) => Math.round(end - start);
  await select(selectors.mode, 'main');
  await select(selectors.model, models.main[1]);
  await check('draft-latency-samples', async () => {
    const samples = [];
    for (let index = 1; index <= 5; index++) {
      const draft = '测速草稿 ' + index + '：参考附件3，优化设置并保留现有数据。';
      await input(draft);
      await wait(async () => await phase() === 'ready', 'Draft timing ready');
      const before = report.requests.length, start = performance.now();
      await click(action);
      await wait(async () => await phase() === 'preview' && await candidateText() === optimizedDraft, 'Timed optimization candidate');
      const candidateReady = performance.now();
      assert.equal(await value(), draft, 'Timed candidate preserves original text');
      await click('[aria-label="采用优化内容"]');
      await wait(async () => await phase() === 'undo' && await value() === optimizedDraft, 'Timed candidate acceptance');
      const applied = performance.now();
      const sent = report.requests.slice(before), received = sent[0];
      await wait(() => received?.closed, 'Finished reply closed without waiting for gateway tail');
      assert.equal(sent.length, 2); assert.equal(sent[1].draftReview, true);
      assert.equal(received.model, models.main[1]);
      assert.deepEqual([received.rewrite, received.tools, received.history], [true, 0, 0]);
      samples.push({ index, clickToRequestMs: elapsed(start, received.receivedAtMs), fixtureDelayMs: elapsed(received.receivedAtMs, received.repliedAtMs), replyToCandidateMs: elapsed(received.repliedAtMs, candidateReady), candidateToAcceptanceMs: elapsed(candidateReady, applied), clickToCandidateMs: elapsed(start, candidateReady), maxTokens: received.maxTokens, usageRequested: received.usageRequested });
      await click(action); await wait(async () => await value() === draft, 'Undo timed rewrite');
    }
    assert.equal(await page.evaluate('window.__modeEvents.length'), 0);
    assert.deepEqual((await savedChat()).messages, []);
    return samples;
  });
  await check('draft-rate-limit-preserves-text-without-retry', async () => {
    const draft = '限流草稿，保留原文'; await input(draft);
    const before = report.requests.length, start = performance.now(); await click(action);
    await wait(async () => report.requests.length > before && await phase() === 'ready', 'Rate limit settled', 50_000);
    const outcome = report.rateLimit = { attempts: report.requests.length - before, elapsedMs: elapsed(start), hint: await toast() };
    assert.equal(await value(), draft); assert.equal(outcome.attempts, 1); assert.match(outcome.hint, /429|限流|请求过于频繁/);
    return outcome;
  });
  await check('draft-short-output-budget-and-no-usage-tail', async () => {
    const samples = report.checks.find(check => check.name === 'draft-latency-samples').evidence;
    assert.ok(samples.every(sample => sample.maxTokens > 0 && sample.maxTokens <= 1024 && !sample.usageRequested), json(samples));
    return { minTokens: Math.min(...samples.map(sample => sample.maxTokens)), maxTokens: Math.max(...samples.map(sample => sample.maxTokens)) };
  });
  if (process.env.SCODEX_MODES_CHECK_DRAFT_TIMEOUT === '1') await check('draft-timeout-aborts-open-request', async () => {
    const draft = '超时草稿，保留原文'; await input(draft);
    const before = report.requests.length, start = performance.now(); await click(action);
    await wait(async () => report.requests.length > before && await phase() === 'ready', 'Timeout settles', 55_000);
    const request = report.requests[before]; await wait(() => request?.closed, 'Timeout closes upstream');
    assert.equal(await value(), draft); assert.match(await toast(), /超时/); assert.equal(report.requests.length - before, 1);
    assert.equal(await page.evaluate('window.__modeEvents.length'), 0);
    return { elapsedMs: elapsed(start), upstreamClosed: true, originalPreserved: true };
  });
}
async function optimizeWhileWorking() {
  const action = '.composer-draft-action', stop = '[aria-label="停止生成"]';
  const value = () => page.evaluate(`document.querySelector(${json(selectors.prompt)}).value`);
  const candidateText = () => page.evaluate(`document.querySelector('.composer-draft-preview pre')?.textContent || ''`);
  const acceptCandidate = async () => {
    await wait(async () => await page.evaluate(`document.querySelector('${action}')?.dataset.phase`) === 'preview'
      && await value() === originalDraft && await candidateText() === optimizedDraft, 'Candidate is shown without changing the next draft');
    await click('[aria-label="采用优化内容"]');
    await wait(async () => await value() === optimizedDraft, 'User accepts the next-draft candidate');
  };
  const running = () => page.evaluate(`Boolean(document.querySelector(${json(stop)}))`);
  await check('working-task-and-next-draft-are-independent', async () => {
    const before = report.requests.length;
    await input('请简短回复：运行中草稿验收 fixture-work-131');
    await click('[aria-label="发送消息"]');
    await wait(async () => releaseWork && await running(), 'Original task streaming', 7000);
    await input(originalDraft);
    await wait(() => page.evaluate(`document.querySelector('${action}')?.getAttribute('aria-disabled') === 'false'`), 'Optimization enabled while task works', 2500);
    await click(action);
    await wait(() => releaseDraft, 'Independent draft request');
    assert.equal(await running(), true);
    assert.equal(await value(), originalDraft);
    assert.equal(report.requests.length - before, 2);
    const rewrite = report.requests.at(-1);
    assert.equal(rewrite.rewrite && rewrite.exactDraft && rewrite.credentialMatched, true);
    assert.deepEqual([rewrite.tools,rewrite.history], [0,0]);
    releaseDraft(); releaseDraft = null;
    await acceptCandidate();
    assert.equal(await running(), true);
    await click(`${action}[data-phase="undo"]`);
    await wait(async () => await value() === originalDraft, 'Undo during original task');
    assert.equal(await running(), true);
    await click(action); await wait(() => releaseDraft, 'Rewrite again before finishing');
    releaseWork(); releaseWork = null;
    await wait(async () => !(await running()), 'Original task completes while rewrite is still pending');
    releaseDraft(); releaseDraft = null;
    await acceptCandidate();
    const events = await page.evaluate('window.__modeEvents');
    assert.deepEqual(events.map(e=>e.type), ['complete']);
    const chat = await wait(async () => {const c=await savedChat();return c.draft===optimizedDraft && c.messages.some(m=>m.role==='assistant' && m.content.includes('原任务已完成')) && c;},'Independent draft and completed reply persist');
    assert.equal(chat.messages.filter(m=>m.role==='user' && m.content.includes(originalDraft)).length,0);
    assert.equal(report.requests.length - before, 5);
    assert.equal(report.requests.slice(before).filter(request => request.draftReview).length, 2);
    return { originalCompleted: true, rewriteRequests: 2, reviewRequests: 2, undoWhileRunning: true, draftAfterFinish: true, savedNotSent: true };
  });
}
async function checkSixContexts() {
  const budget = { capacity: 272_000, usable: 258_400, threshold: 244_800, scope: 'total' };
  const cycleScope = historyHash(['modes-project', await fs.realpath(workspace), 'chat-only']);
  await quit();
  const file = path.join(profile, 'conversations.json');
  const library = JSON.parse(await fs.readFile(file, 'utf8'));
  const oldOutput = longHistoryMarker + '\n' + Array.from({ length: 1750 }, (_, index) =>
    'ERROR E921 D:/fixture/row-' + index + '.log ' + ('old repeated diagnostic sequence ' + index + ' ').repeat(16)).join('\n');
  const now = new Date().toISOString();
  for (const role of roles) {
    const id = 'long-' + role;
    library.conversations.push({ id, title: '长历史 ' + role, projectId: 'modes-project', createdAt: now, updatedAt: now, mode: 'answer',
      messages: [{ id: 'old-request', role: 'user', content: '先保存旧诊断。' }, { id: 'old-output', role: 'assistant', content: oldOutput },
        { id: 'recent-request', role: 'user', content: '核对最新要求。' }, { id: 'recent-answer', role: 'assistant', content: '已保留最新要求。',
          contextCycle: { scope: historyHash([cycleScope, id]), pendingTokens: String(budget.threshold - estimateTokens(longPrompt + role)) } }] });
  }
  await fs.writeFile(file, json(library));
  await launch();
  await switchChat('legacy-chat');
  const persisted = JSON.parse(await fs.readFile(path.join(profile, 'model-connection.json'), 'utf8')).config;
  const settings = await page.evaluate('window.scodex.getModelConnection()');
  const slots = [];
  for (const role of roles) {
    const field = modeField(role, 'contextWindowTokens');
    assert.equal(persisted[field], budget.capacity);
    assert.equal(settings[field], budget.capacity);
    const connection = { model: models[role][0], contextWindowTokens: settings[field] };
    const policy = resolveStandaloneModelContext(connection, await readModelContext(null, connection));
    assert.deepEqual(policy, budget);
    assert.equal(reachedAutoCompaction(policy, budget.threshold - 1), false);
    assert.equal(reachedAutoCompaction(policy, budget.threshold), true);
    await select(selectors.mode, role);
    await send('请简短回复：你好，' + role);
    const request = report.requests.at(-1);
    assert.equal(request.role, role);
    assert.equal(request.model, connection.model);
    assert.equal(request.credentialMatched, true);
    slots.push(role);
  }
  assert.deepEqual(report.requests.map(item => item.role), roles);
  const compactedSlots = [];
  for (const role of roles) {
    const id = 'long-' + role;
    await switchChat(id);
    await select(selectors.mode, role);
    const start = report.requests.length;
    const completed = await send(longPrompt + role);
    const calls = report.requests.slice(start);
    assert.deepEqual(calls.map(call => call.kind), ['summary', 'task']);
    assert.ok(calls.every(call => call.role === role && call.credentialMatched));
    assert.deepEqual([calls.at(-1).kind, calls.at(-1).usedSummary, calls.at(-1).sentRawHistory], ['task', true, false]);
    const saved = await wait(async () => {
      const chat = await savedChat(id);
      return chat.messages.at(-1)?.contextCheckpoint && chat;
    }, 'Compacted reply and checkpoint saved');
    assert.equal(saved.messages[1].content, oldOutput);
    const assistant = saved.messages.at(-1);
    assert.equal(assistant.id, completed.requestId);
    const resets = assistant.operations.filter(op => op.name === 'context_compaction' && op.status === 'succeeded');
    assert.equal(resets.length, 1);
    assert.match(resets[0].detail, /起始 0，峰值 244800，下一周期余量 0 tokens/);
    assert.equal(new Date(resets[0].endedAt).toISOString(), resets[0].endedAt);
    const summaryVisible = await page.evaluate(`Array.from(document.querySelectorAll('[data-operation-name="context_compaction"] > summary')).some(e=>e.textContent.includes('自动压缩'))`);
    assert.ok(summaryVisible);
    compactedSlots.push({ role, summaries: calls.length - 1, originalHistoryPreserved: true, summaryUsed: true, resetAt: resets[0].endedAt });
  }
  return { restarted: true, slots, compactedSlots, budget, belowThreshold: false, atThreshold: true, loopbackRequests: report.requests.length };
}
async function main() {
  try {
    await setup(); await check('packaged-program-and-isolated-profile', launch);
    await page.evaluate('window.scodex.saveModelConnection(' + json(config) + ')'); await reload();
    await page.evaluate('window.__modeEvents=[];window.scodex.onChatEvent(e=>{if(["complete","error","cancelled"].includes(e.type))window.__modeEvents.push({type:e.type,requestId:e.requestId,error:e.error||e.message})})');
    if (sixContext) {
      await check('all-six-context-windows-survive-restart-and-route-to-their-own-services', checkSixContexts);
      report.status = 'passed';
      return;
    }
    if (workingDraft) { await optimizeWhileWorking(); report.status = 'passed'; return; }
    if (measureDraft) { await draftLatency(); report.status = 'passed'; return; }
    if (scope === 'draft-optimization') { await draftOptimization(); report.status = 'passed'; return; }
    if (scope === 'shortcut-smoke') {
      assert.ok(shortcut, 'A real shortcut is required for shortcut-smoke');
      await check('shortcut-starts-complete-runtime-and-sends-from-ui', async () => {
        await send('请简短回复：快捷入口验收');
        assert.equal(report.requests.at(-1).role, 'main'); assert.equal(report.requests.at(-1).credentialMatched, true);
        return { shortcut, launchedPid: app.pid, model: report.requests.at(-1).model, responseCompleted: true };
      });
      report.status = 'passed'; return;
    }
    if (sameAddress) {
      await check('same-address-mode-lists-stay-separate-after-save-and-restart', async () => {
        for (let round = 0; round < 2; round++) {
          const saved = await page.evaluate('window.scodex.getModelConnection()');
          assert.deepEqual(saved.models, configuredModels.main); assert.deepEqual(saved.subagentModels, configuredModels.subagent);
          for (const role of roles) { await select(selectors.mode, role); assert.deepEqual((await choices()).models, role === 'main' ? models.main : models[role]); }
          await wait(async () => (await savedChat()).modelMode === 'advisor', 'Saved selected mode before restart');
          if (round === 0) { await quit(); await launch(); }
        }
        return { sameAddress: true, grokRetainedInSavedMainConfig: true, grokHiddenFromModeOne: true, grokAvailableInModeTwo: true, processRestarted: true };
      });
      if (scope === 'same-address-controls') {
        await check('larger-reordered-controls-keyboard-and-narrow-window', compactLayout);
        report.status = 'passed'; return;
      }
      await check('retry-uses-current-selection-instead-of-hidden-original-model', async () => {
        await switchChat('other-chat');
        assert.ok(!(await choices()).models.includes('grok-4.7'));
        const before = report.requests.length;
        await click('[data-message-id="legacy-grok-user"] [aria-label="重试此消息"]');
        await wait(() => report.requests.length === before + 1, 'Original Grok retry request');
        await wait(() => page.evaluate('window.__modeEvents.some(event=>event.type==="complete")'), 'Original Grok retry completed');
        assert.equal(report.requests.at(-1).role, 'main'); assert.equal(report.requests.at(-1).model, models.main[0]);
        assert.equal(report.requests.at(-1).credentialMatched, true);
        return { pickerHidesGrok: true, currentMode: 'main', currentModel: models.main[0], retryCompleted: true };
      });
      await switchChat('legacy-chat');
      await check('same-address-modes-share-one-chat-and-context', async () => {
        for (const [index, role] of roles.entries()) {
          await select(selectors.mode, role); await select(selectors.model, models[role][0]);
          await send('请简短回复：共享上下文验收 ' + role);
          const request = report.requests.at(-1);
          assert.equal(request.role, role); assert.equal(request.credentialMatched, true);
          assert.deepEqual(request.historyUserModes, roles.slice(0, index)); assert.deepEqual(request.historyAssistantModes, roles.slice(0, index));
          await wait(async () => (await savedChat()).messages.length === (index + 1) * 2, 'Shared messages saved');
          assert.equal(await page.evaluate('document.querySelector("[data-chat-id][aria-current=true]").dataset.chatId'), 'legacy-chat');
        }
        return { chat: 'legacy-chat', sharedMessages: 6, roles, fullHistoryRetained: true };
      });
      await check('larger-reordered-controls-keyboard-and-narrow-window', compactLayout);
      report.status = 'passed'; return;
    }
    if (scope === 'shared-history-layout') {
      await check('three-modes-share-one-chat-and-all-previous-context', async () => {
        for (const [index, role] of roles.entries()) {
          const previousIds = (await savedChat()).messages.map(message => message.id);
          await select(selectors.mode, role);
          await wait(async () => (await savedChat()).modelMode === role, 'Mode saved before continuing');
          assert.deepEqual((await savedChat()).messages.map(message => message.id), previousIds);
          assert.equal(await page.evaluate('document.querySelector("[data-chat-id][aria-current=true]").dataset.chatId'), 'legacy-chat');
          await send('请简短回复：共享上下文验收 ' + role);
          const request = report.requests.at(-1);
          assert.equal(request.role, role); assert.equal(request.credentialMatched, true);
          assert.deepEqual(request.historyUserModes, roles.slice(0, index));
          assert.deepEqual(request.historyAssistantModes, roles.slice(0, index));
          await wait(async () => (await savedChat()).messages.length === (index + 1) * 2, 'Shared messages persisted');
        }
        return { conversationId: 'legacy-chat', sharedMessages: (await savedChat()).messages.length, routes: roles, previousUserAndAssistantContext: true, switchingPreservesMessages: true };
      });
      await check('mode-three-with-list-but-no-default-is-explicitly-unconfigured', async () => {
        await select(selectors.mode, 'advisor');
        await wait(async () => (await savedChat()).modelMode === 'advisor', 'Advisor mode saved before boundary reload');
        await page.evaluate('window.scodex.saveModelConnection(' + json({ ...config, advisorBaseUrl: config.baseUrl, advisorApiKey: '', advisorModel: '', advisorModels: config.models }) + ')'); await reload();
        const settings = await page.evaluate('window.scodex.getModelConnection()'); assert.equal(settings.hasAdvisorCredential, true); assert.ok(settings.advisorModels.length);
        assert.equal((await choices()).mode, 'advisor'); assert.equal((await choices()).model, '');
        await openExecutionPicker();
        assert.equal(await page.evaluate('[...document.querySelectorAll(".mc-quick-list button[data-mode=advisor]")].length'), 0);
        await click('[aria-label="模型与执行选项"]');
        const before = report.requests.length; await input('请简短回复：没有默认模型'); await click('[aria-label="发送消息"]');
        await wait(() => page.evaluate('Boolean(document.querySelector(".model-connection-dialog[open]")?.querySelector(".mc-setup")?.getAttribute("aria-label") === "修复连接")'), 'Unconfigured mode opened the connection repair dialog');
        assert.equal(report.requests.length, before, 'An unconfigured mode must not send a request to another service');
        await click('[aria-label="关闭模型与连接"]');
        await wait(() => page.evaluate('!document.querySelector(".model-connection-dialog[open]")'), 'Connection repair dialog closed');
        await select(selectors.mode, 'main'); await wait(async () => (await savedChat()).modelMode === 'main', 'Restore mode saved');
        await page.evaluate('window.scodex.saveModelConnection(' + json(config) + ')'); await reload();
        return { listAndCredentialPresent: true, unavailableModeOmittedFromPicker: true, refusedWithoutRequest: true, restored: true };
      });
      await check('compact-layout-keyboard-and-narrow-window', compactLayout);
      report.status = 'passed'; return;
    }
    const connectionHash = crypto.createHash('sha256').update(await fs.readFile(path.join(profile, 'model-connection.json'))).digest('hex');
    await check('legacy-chat-default-and-three-service-routing', async () => {
      assert.equal((await choices()).mode, 'main');
      for (const role of roles) {
        await select(selectors.mode, role); assert.deepEqual((await choices()).models, models[role]);
        await select(selectors.model, models[role][1]);
        await send('请简短回复：模式路由验收 ' + role);
        assert.equal(report.requests.at(-1).role, role); assert.equal(report.requests.at(-1).model, models[role][1]); assert.equal(report.requests.at(-1).credentialMatched, true);
      }
      assert.equal((await page.evaluate('window.scodex.getModelConnection()')).advisorEnabled, false);
      assert.equal(crypto.createHash('sha256').update(await fs.readFile(path.join(profile, 'model-connection.json'))).digest('hex'), connectionHash);
      return { roles: 3, credentialsMatched: true, collaborationRemainsDisabled: true, connectionFileUnchanged: true };
    });
    await check('per-chat-selections-and-current-mode-retry', async () => {
      await select(selectors.mode, 'subagent'); assert.equal((await choices()).model, models.subagent[1]);
      await send('请简短回复：retry-mode-fixture', 'error');
      await select(selectors.mode, 'advisor');
      const count = await page.evaluate('window.__modeEvents.length'); const requestCount = report.requests.length; await click('.retry-message');
      await waitForTerminal(count, requestCount, 'Retried request'); assert.equal(await page.evaluate('window.__modeEvents.at(-1).type'), 'complete');
      assert.equal(report.requests.at(-1).role, 'advisor'); assert.equal(report.requests.at(-1).model, models.advisor[1]);
      assert.equal((await choices()).mode, 'advisor');
      const chat = await wait(async () => {
        const saved = await savedChat();
        const user = saved.messages.at(-2), assistant = saved.messages.at(-1);
        return user?.content?.includes('retry-mode-fixture') && user.modelMode === 'advisor'
          && assistant?.modelMode === 'advisor' && assistant.content && !assistant.error ? saved : false;
      }, 'Retried message persisted');
      await switchChat('other-chat'); assert.equal((await choices()).mode, 'main');
      await switchChat('legacy-chat'); assert.equal((await choices()).mode, 'advisor');
      assert.equal(chat.messages.at(-2).modelMode, 'advisor'); assert.equal(chat.messages.at(-1).modelMode, 'advisor');
      return { retryRole: 'advisor', currentChatMode: 'advisor', currentSelectionUsed: true, independentChats: true };
    });
    await check('process-restart-keeps-mode-and-each-model-selection', async () => {
      await quit(); await launch(); assert.equal((await choices()).mode, 'advisor'); assert.equal((await choices()).model, models.advisor[1]);
      for (const role of roles) { await select(selectors.mode, role); assert.equal((await choices()).model, models[role][1]); }
      return { restarted: true, restoredModes: 3, restoredModels: 3 };
    });
    await check('unconfigured-current-mode-is-blocked-without-sending-to-another-service', async () => {
      await select(selectors.mode, 'advisor');
      await wait(async () => (await savedChat()).modelMode === 'advisor', 'Advisor mode saved before connection change');
      await page.evaluate('window.scodex.saveModelConnection(' + json({ ...config, advisorModel: '', advisorModels: [], advisorRouteEnabled: true }) + ')'); await reload();
      const loadedConnection = await wait(async () => {
        const connection = await page.evaluate('window.scodex.getModelConnection()');
        return connection?.advisorRouteEnabled === true && connection?.advisorModel === '' && connection?.advisorModels?.length === 0 ? connection : false;
      }, 'Unconfigured advisor connection loaded');

      const unconfigured = await wait(async () => {
        const current = await choices();
        return current.mode === 'advisor' && current.model === '' && current.preview === '选择模型' && current.models.length === 0 ? current : false;
      }, 'Unconfigured advisor mode rendered');
      assert.equal(unconfigured.mode, 'advisor'); assert.equal(unconfigured.model, '');
      await openExecutionPicker();
      assert.equal(await page.evaluate('[...document.querySelectorAll(".mc-quick-list button[data-mode=advisor]")].length'), 0);
      await click('[aria-label="模型与执行选项"]');
      const before = report.requests.length; await input('请简短回复：未配置模式'); await click('[aria-label="发送消息"]');
      await wait(() => page.evaluate('Boolean(document.querySelector(".model-connection-dialog[open]")?.querySelector(".mc-setup")?.getAttribute("aria-label") === "修复连接")'), 'Unconfigured mode opened the connection repair dialog');
      assert.equal(report.requests.length, before, 'An unconfigured mode must not send a request to another service');
      await click('[aria-label="关闭模型与连接"]');
      await wait(() => page.evaluate('!document.querySelector(".model-connection-dialog[open]")'), 'Connection repair dialog closed');
      await select(selectors.mode, 'main');
      await wait(async () => (await savedChat()).modelMode === 'main', 'Mode saved before reload');
      await page.evaluate('window.scodex.saveModelConnection(' + json(config) + ')'); await reload();
      return { unavailableModeOmittedFromPicker: true, refusedWithoutRequest: true, restored: true };
    });
    await check('compact-layout-keyboard-and-narrow-window', compactLayout);
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed'; report.failedStage = stage; report.error = error.stack; console.error(error); process.exitCode = 1;
    if (page) report.failureState = await page.evaluate('({modelPreview:document.querySelector(".composer-model-preview")?.textContent,executionPickerOpen:document.querySelector(".composer-execution-options")?.open,activeChat:document.querySelector("[data-chat-id][aria-current=true]")?.dataset.chatId,toast:document.querySelector(".toast")?.textContent||"",textareaValues:[...document.querySelectorAll("textarea")].map(e=>({label:e.getAttribute("aria-label"),value:e.value})),events:window.__modeEvents,bodyText:document.body.innerText.slice(-3000)})').catch(() => null);
    try { const chat = await savedChat(); report.failureState.savedChat = { modelMode: chat?.modelMode, model: chat?.model, messages: (chat?.messages || []).map(({ role, content, error, modelMode, model }) => ({ role, content: String(content || "").slice(0, 500), error, modelMode, model })) }; } catch {}
  }
  finally {
    try { await quit(); report.processExited = true; } catch (error) { report.exitError = error.message; report.status = 'failed'; process.exitCode = 1; }
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    if (report.processExited) {
      assert.equal(path.dirname(path.resolve(fixture)).toLowerCase(), tempRoot.toLowerCase());
      try { await fs.rm(fixture, { recursive: true }); report.cleanup = 'passed'; } catch (error) { report.cleanup = 'failed'; report.cleanupError = error.message; }
    }
    report.completedAt = new Date().toISOString(); await persist(); console.log(json({ status: report.status, checks: report.checks.length, failedStage: report.failedStage, cleanup: report.cleanup, report: reportFile }));
  }
}
main();
