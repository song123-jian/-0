const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const { hasAppServer } = require('./app-server-ui-process.cjs');
const { hashFile, identifyPackagedElectron } = require('./packaged-electron-evidence.cjs');
// The formal desktop program currently exposes Scodex's in-process App Server
// through the chat IPC path. Keep an opt-in process assertion for the separate
// bundled CLI preview without requiring that preview from the formal route.
const requireBundledAppServer = process.env.SCODEX_TEST_REQUIRE_BUNDLED_APP_SERVER === '1';

const [, , exeArg, reportArg, expectedVersion] = process.argv;
assert.ok(exeArg && reportArg, 'Expected formal executable and report path');
const executable = path.resolve(exeArg);
const version = expectedVersion || require('../package.json').version;
const key = randomUUID();
const json = JSON.stringify;
const now = new Date().toISOString();
const cases = ['main', 'detached', 'typed'].map(kind => ({
  kind,
  windowKind: kind === 'detached' ? 'detached' : 'main',
  id: 'resume-' + kind,
  file: 'resume-' + kind + '.txt',
  title: '接续验收 ' + kind,
  prompt: `请运行命令给 resume-${kind}.txt 追加一行，并完成剩余修改和核验。`,
  draft: `接续时保留的草稿 ${kind}`,
  partial: `已完成第一次写入（${kind}）。`,
  final: `已完成剩余修改和核验（${kind}）。`,
  requests: [],
}));
const permissionHandoff = {
  windowKind: 'main', id: 'resume-permission-handoff', file: 'permission-handoff.txt', title: '权限切换后继续验收',
  prompt: '电脑端程序增加颜色切换功能，并保留报价字段单独复制。',
  opening: '已恢复原实施任务，正在执行隔离验证。', final: '隔离实施已完成，并回读确认。', requests: [], permissionHandoff: true,
};
const permissionHandoffChat = {
  id: permissionHandoff.id, title: permissionHandoff.title, projectId: 'resume', createdAt: now, updatedAt: now,
  messages: [
    { id: permissionHandoff.id + '-user', role: 'user', createdAt: now, content: permissionHandoff.prompt, mode: 'answer', executionEnabled: false, contextName: '', modelMode: 'main', skillName: '' },
    { id: permissionHandoff.id + '-assistant', role: 'assistant', createdAt: now,
      content: '当前工作台处于只读问答模式。切到允许修改项目的模式后，发送「继续」，即可接着处理。', mode: 'answer', executionEnabled: false, contextName: '', modelMode: 'main', skillName: '' },
  ],
};
const checks = [], errors = [], sockets = [], runtimes = [];
let executableSha256;
const launch = { child: null, page: null, port: null };
let fixture, profile, server, pendingHandoffResponse, failureSnapshot, runtimeEngine = '', succeeded = false;
const writeJson = (file, value) => fs.writeFile(file, json(value, null, 2) + '\n', { flag: 'wx' });
const composer = kind => `[aria-label="${kind === 'detached' ? '独立窗口' : ''}输入工作内容"]`;
const controls = (kind, name) => `[aria-label="${kind === 'detached' ? '独立窗口' : ''}${name}"]`;
const continuation = '[aria-label="接续已停止的任务"]';
const originalFile = 'original\n';
const exactFile = originalFile + '执行一次\n';
const numberedRead = '1: original\n2: 执行一次\n3: ';
const finalFile = exactFile + 'remaining verified\n';
const numberedFinalRead = '1: original\n2: 执行一次\n3: remaining verified\n4: ';

function send(res, message) {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(json({ choices: [{ message: { role: 'assistant', ...message } }] }));
}
function commandFor(test) {
  return `Start-Sleep -Milliseconds 1200; [IO.File]::AppendAllText([IO.Path]::GetFullPath('${test.file}'), '执行一次' + [char]10, [Text.UTF8Encoding]::new($false))`;
}
async function reply(req, res) {
  assert.equal(req.url, '/v1/chat/completions');
  assert.equal(req.headers.authorization, 'Bearer ' + key);
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  const appServerVerified = requireBundledAppServer ? await hasAppServer(launch.child.pid) : runtimeEngine === 'app-server';
  if (requireBundledAppServer) assert.equal(appServerVerified, true, 'Every request must use the bundled App Server');
  else assert.equal(appServerVerified, true, 'Every request must use the configured Scodex App Server');
  const input = json(body.messages);
  assert.equal(body.model, 'resume-fixture');
  const test = [...cases, permissionHandoff].find(item => input.includes(item.prompt));
  assert.ok(test, 'Model received the original user request');
  assert.ok(!input.includes(test.draft), 'Draft must stay in the composer');
  if (test.permissionHandoff) {
    assert.ok(body.messages.some(message => message.role === 'system' && message.content.includes('当前为编程模式')));
    assert.ok(body.tools.some(item => item.function.name === 'run_command'));
  } else assert.ok(!body.messages.some(message => message.role === 'user' && message.content === '继续'));
  const results = body.messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content));
  const order = test.requests.length;
  test.requests.push({ order, toolResults: results.length, keptPartial: input.includes(test.partial), appServerVerified,
    appServerKind: requireBundledAppServer ? 'bundled-process' : 'in-process' });
  const toolCall = { id: 'call_' + randomUUID(), type: 'function', function: {
    name: 'run_command', arguments: json({ command: commandFor(test), cwd: '.', timeout_ms: 10000 }),
  } };
  const call = () => send(res, { tool_calls: [toolCall] });
  if (order === 0) {
    assert.ok(body.tools.some(item => item.function.name === 'run_command'));
    assert.deepEqual(results, []);
    if (test.permissionHandoff) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('data: ' + json({ choices: [{ delta: { content: test.opening }, finish_reason: null }] }) + '\n\n'
        + 'data: ' + json({ choices: [{ delta: { tool_calls: [{ index: 0, ...toolCall }] }, finish_reason: 'tool_calls' }] }) + '\n\n'
        + 'data: [DONE]\n\n');
      return;
    }
    return call();
  }
  if (order === 1) {
    assert.equal(results.at(-1)?.ok, true);
    if (test.permissionHandoff) { pendingHandoffResponse = res; return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + json({ choices: [{ delta: { content: test.partial }, finish_reason: null }] }) + '\n\n');
    await once(res, 'close');
    test.stoppedStream = true;
    return;
  }
  assert.ok(input.includes(test.partial), 'Partial content must be sent as context');
  assert.match(input, /中断点|上次回答已停止/, 'Interrupted answer must be marked as partial');
  if (order === 2) {
    assert.equal(results.length, 1, 'The successful pre-stop tool result must be restored');
    assert.equal(results[0].ok, true);
    return call();
  }
  const tool = (name, args) => send(res, { tool_calls: [{ id: 'call_' + randomUUID(), type: 'function', function: { name, arguments: json(args) } }] });
  if (order === 3) {
    assert.equal(results.at(-1)?.loop_replay_blocked, true);
    assert.equal(results.at(-1)?.cached_result?.completed_in_prior_attempt, true);
    return tool('read_file', { path: test.file });
  }
  if (order === 4) {
    assert.equal(results.at(-1)?.content, numberedRead);
    return tool('write_file', { path: test.file, content: finalFile, expected_hash: results.at(-1).hash });
  }
  if (order === 5) {
    assert.equal(results.at(-1)?.ok, true);
    return tool('read_file', { path: test.file });
  }
  assert.equal(order, 6, 'One continuation only, even with two immediate clicks');
  assert.equal(results.at(-1)?.content, numberedFinalRead);
  return send(res, { content: test.final });
}
async function targets() {
  return fetch('http://127.0.0.1:' + launch.port + '/json/list').then(response => response.json());
}
async function connectPage(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await once(ws, 'open');
  sockets.push(ws);
  return connect(ws);
}
async function start() {
  launch.port = await freePort();
  launch.child = spawn(executable, ['--remote-debugging-port=' + launch.port, '--user-data-dir=' + profile, '--scodex-profile=' + profile, '--disable-gpu'], {
    cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore',
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'SCODEX_TASK_ENGINE')), SCODEX_HOME: path.join(fixture, 'home'), SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') },
  });
  const main = await wait(async () => (await targets()).find(target => target.type === 'page' && target.url.includes('index.html') && !target.url.includes('workspaceWindow=')), 'Formal EXE main renderer');
  launch.page = await connectPage(main);
  await wait(() => launch.page.evaluate('Boolean(window.scodex && document.querySelector(".app-shell"))'), 'Main application ready');
  const state = await launch.page.evaluate('window.scodex.getAppState()');
  assert.equal(state.version, version);
  assert.equal(state.taskEngine, 'app-server');
  runtimeEngine = state.taskEngine;
  const runtime = await identifyPackagedElectron(launch.port, launch.child, executable, profile);
  if (runtimes.length) assert.equal(runtime.asarSha256, runtimes[0].asarSha256, 'Restart must run the same ASAR');
  runtimes.push(runtime);
}
async function close() {
  const { child, page } = launch;
  try {
    if (child && child.exitCode === null && child.signalCode === null && page) {
      await page.evaluate(`(() => {
        document.querySelector('button[aria-label="停止生成"]:not(:disabled)')?.click();
        return true;
      })()`).catch(() => {});
      await wait(() => page.evaluate('!document.querySelector(\'[aria-label="停止生成"]\')'), 'Pending fixture task stopped before quit', 15000).catch(() => {});
      await page.evaluate('void window.scodex.quitApp().catch(()=>{})').catch(() => {});
      await wait(() => child.exitCode !== null || child.signalCode !== null, 'Test profile quit', 15000);
      assert.equal(child.exitCode, 0);
    }
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) throw Error('Test app did not exit normally; fixture preserved: ' + fixture);
    for (const ws of sockets.splice(0)) ws.close();
    launch.child = launch.page = null;
  }
}
async function openDetached(id) {
  const result = await launch.page.evaluate(`window.scodex.openWorkspaceWindow('chat', ${json(id)})`);
  assert.equal(result.opened, true);
  const target = await wait(async () => (await targets()).find(target => target.type === 'page' && target.url.includes('workspaceWindow=chat')), 'Independent renderer');
  const page = await connectPage(target);
  await wait(() => page.evaluate(`Boolean(document.querySelector(${json(composer('detached'))}))`), 'Independent composer');
  return page;
}
async function click(page, selector, double = false) {
  await wait(() => page.evaluate(`(() => {
    const button = document.querySelector(${json(selector)});
    if (!button || button.disabled || !button.getBoundingClientRect().width) return false;
    button.click();
    if (${double}) button.click();
    return true;
  })()`), 'Click ' + selector);
}
async function type(page, selector, text) {
  await wait(() => page.evaluate(`(() => {
    const input = document.querySelector(${json(selector)});
    if (!input || input.disabled) return false;
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${json(text)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`), 'Type in ' + selector);
}
async function saved(id) {
  const { conversations } = JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8'));
  return conversations.find(chat => chat.id === id);
}
async function selectChat(test) {
  const target = '.recent-item[data-chat-id="' + test.id + '"]';
  await click(launch.page, target);
  await wait(() => launch.page.evaluate(`document.querySelector(${json(target)})?.getAttribute('aria-current') === 'true'`), 'Selected chat ' + test.id);
  const scope = await launch.page.evaluate('window.scodex.getAppState().then(s=>({project:s.activeProjectId,workspace:s.workspaceRoot}))');
  assert.equal(scope.project, 'resume');
  assert.equal(path.normalize(scope.workspace), path.join(fixture, 'workspace'));
}
async function showOperation(page, name, status) {
  const scope = '.assistant-message:last-of-type';
  const row = 'details[data-operation-name=' + json(name) + '].' + status;
  const selector = scope + ' ' + row;
  const group = scope + ' details[data-group="steps"]:has(' + row + ')';
  await wait(() => page.evaluate(`Boolean(document.querySelector(${json(selector)}))`), 'Rendered operation ' + name + ' (' + status + ')');
  for (const details of [scope + ' .assistant-activity', group]) {
    const summary = details + ':not([open]) > summary';
    if (await page.evaluate(`Boolean(document.querySelector(${json(summary)})?.checkVisibility())`)) await click(page, summary);
  }
  await wait(() => page.evaluate(`document.querySelector(${json(selector + ' > summary')})?.checkVisibility()`), 'Operation visible ' + name);
  return selector;
}
async function verifyChat(page, test) {
  await showOperation(page, 'run_command', 'deferred');
  const context = await page.evaluate(`(() => ({
    user: [...document.querySelectorAll('.user-message')].filter(node=>!node.hasAttribute('data-resume-command')).map(node=>node.querySelector('.user-message-content')?.innerText || ''),
    assistant: [...document.querySelectorAll('.assistant-message')].map(node=>node.innerText),
    draft: document.querySelector(${json(composer(test.windowKind))})?.value,
  }))()`);
  assert.deepEqual(context.user, [test.prompt]);
  assert.equal(context.assistant.length, 1);
  assert.ok(context.assistant[0].includes(test.partial));
  assert.ok(context.assistant[0].includes(test.final));
  assert.equal(context.draft, test.kind === 'typed' ? '' : test.draft);
  const replayCaptions = await page.evaluate(`Array.from(document.querySelectorAll('.assistant-message details[data-operation-name="run_command"].deferred > summary'), node=>node.textContent.trim())`);
  assert.deepEqual(replayCaptions, ['已拦截重复操作']);
}
async function timingSnapshot(page) {
  return page.evaluate(`(() => {
    const transcript = document.querySelector('.assistant-transcript');
    const progress = transcript?.querySelector('.message-progress');
    const completion = document.querySelector('.assistant-message .answer-time');
    if (!progress && completion) return { count: 1, state: 'complete', atTop: false, text: completion.textContent, time: completion.dateTime };
    return progress ? { count: transcript.querySelectorAll('.message-progress').length, state: progress.dataset.state,
      atTop: transcript.firstElementChild === progress, text: progress.innerText, time: progress.querySelector('time')?.dateTime } : null;
  })()`);
}
async function foldWithPointerAndKeyboard(page) {
  const selector = 'details[data-group="steps"]:has(details[data-operation-name="run_command"].deferred)';
  await wait(() => page.evaluate(`Boolean(document.querySelector(${json(selector)}))`), 'Operation disclosure visible');
  const initial = await page.evaluate(`document.querySelector(${json(selector)}).open`);
  const point = await page.evaluate(`(() => {
    const summary = document.querySelector(${json(selector + ' > summary')});
    summary.scrollIntoView({ block: 'center', behavior: 'instant' });
    const rect = summary.getBoundingClientRect(); return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  })()`);
  for (const type of ['mousePressed', 'mouseReleased']) await page.command('Input.dispatchMouseEvent', { ...point, type, button: 'left', clickCount: 1 });
  await wait(() => page.evaluate(`document.querySelector(${json(selector)}).open !== ${initial}`), 'Pointer toggles operation disclosure');
  await page.evaluate(`document.querySelector(${json(selector + ' > summary')}).focus()`);
  await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await wait(() => page.evaluate(`document.querySelector(${json(selector)}).open === ${initial}`), 'Enter toggles operation disclosure');
}
async function exercise(page, test, workspace) {
  const { windowKind, id, prompt, partial, final, file, draft } = test;
  await type(page, composer(windowKind), prompt);
  await click(page, controls(windowKind, '发送消息'));
  const command = await showOperation(page, 'run_command', 'succeeded');
  assert.match(await page.evaluate(`document.querySelector(${json(command + ' > summary')}).getAttribute('aria-label')`), /^已运行/u);
  await wait(() => page.evaluate(`document.querySelector('.assistant-message')?.innerText.includes(${json(partial)})`), 'Visible partial response');
  assert.equal(await fs.readFile(path.join(workspace, file), 'utf8'), exactFile);
  await type(page, composer(windowKind), draft);
  await click(page, controls(windowKind, '停止生成'));
  await wait(() => test.stoppedStream, 'Partial HTTP stream closed');
  const before = await wait(async () => {
    const chat = await saved(id);
    return chat.draft === draft && chat.messages.at(-1)?.cancelled ? chat : null;
  }, 'Stopped turn and draft persisted');
  const stopped = before.messages.at(-1);
  const stoppedTiming = await timingSnapshot(page);
  assert.deepEqual({ count: stoppedTiming.count, state: stoppedTiming.state, atTop: stoppedTiming.atTop }, { count: 1, state: 'cancelled', atTop: true });
  assert.match(stoppedTiming.text, /停止于/);
  assert.ok(stopped.content.includes(partial));
  assert.equal(stopped.operations.filter(item => item.name === 'run_command' && item.status === 'succeeded').length, 1);
  assert.equal(await page.evaluate("Boolean(document.querySelector('.assistant-message .retry-message') || document.querySelector('[aria-label=\"接续已停止的任务\"]') || [...document.querySelectorAll('.assistant-message button')].some(b=>['重试', '继续'].includes(b.textContent.trim())))"), true);
  const pausedAt = Date.now();
  if (test.kind === 'main') {
    const count = test.requests.length;
    await close(); await start(); page = launch.page;
    await wait(() => page.evaluate(`document.querySelector('.assistant-message')?.innerText.includes(${json(partial)})`), 'Stopped task restored before continuing');
    assert.equal(test.requests.length, count, 'Reopening must not launch the model automatically');
    assert.equal((await timingSnapshot(page)).time, stoppedTiming.time);
  }
  await new Promise(resolve => setTimeout(resolve, 2200));
  const resumedAt = Date.now();
  if (test.kind === 'typed') {
    await type(page, composer(windowKind), '继续');
    await click(page, controls(windowKind, '发送消息'));
  } else await click(page, continuation, true);
  if (test.kind === 'typed') {
    await wait(() => page.evaluate(`[...document.querySelectorAll('.user-message-content')].filter(item => item.innerText.trim() === '继续').length === 1`), 'Typed continue is visible in the conversation');
  }
  const complete = await wait(() => page.evaluate(`(() => {
    const all = [...document.querySelectorAll('.assistant-message .message-progress')];
    if (all.at(-1)?.dataset.state === 'failed') return { state: 'failed', error: document.querySelector('.message-error')?.innerText };
    const answer = document.querySelector('.assistant-message');
    if (!document.querySelector(${json(controls(windowKind, '停止生成'))}) && answer?.innerText.includes(${json(final)})) return { state: 'complete' };
    return null;
  })()`), 'Completed continued response', 40000);
  assert.equal(complete.state, 'complete', errors[0] || complete.error);
  assert.equal(test.requests.length, 7);
  assert.equal(await fs.readFile(path.join(workspace, file), 'utf8'), finalFile);
  await verifyChat(page, test);
  const after = await wait(async () => {
    const chat = await saved(id);
    return chat.messages.at(-1)?.content.includes(final) && !chat.messages.at(-1)?.pending ? chat : null;
  }, 'Continued turn persisted');
  assert.deepEqual(after.messages.map(message => message.role), test.kind === 'typed' ? ['user', 'user', 'assistant'] : ['user', 'assistant']);
  assert.deepEqual(after.messages[0], before.messages[0]);
  if (test.kind === 'typed') {
    const command = after.messages[1];
    assert.equal(command.content, '继续');
    assert.equal(command.resumeCommand, true);
    assert.match(command.id, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
    assert.equal(new Set(after.messages.map(message => message.id)).size, after.messages.length);
  }
  const continuedAnswer = after.messages.at(-1);
  assert.equal(continuedAnswer.id, stopped.id);
  assert.ok(continuedAnswer.content.startsWith(stopped.content));
  assert.ok(continuedAnswer.elapsedMs >= stopped.elapsedMs);
  assert.equal(continuedAnswer.operations.filter(item => item.status === 'deferred' && item.deferredReason === 'duplicate').length, 1);
  assert.ok(continuedAnswer.elapsedMs <= stopped.elapsedMs + Date.now() - resumedAt + 1000, 'Paused time is excluded');
  for (const operation of stopped.operations) assert.deepEqual(continuedAnswer.operations.find(item => item.id === operation.id), operation);
  const settled = await timingSnapshot(page);
  assert.equal(settled?.count, 1);
  assert.equal(settled.state, 'complete');
  assert.equal(settled.time, continuedAnswer.finishedAt);
  await foldWithPointerAndKeyboard(page);
  await click(page, '.task-file-changes .task-changes-view');
  const visibleDiff = await wait(() => page.evaluate(`(() => {
    const diff = document.querySelector('.task-change-diff');
    return diff?.innerText.includes('remaining verified') ? diff.innerText : null;
  })()`), 'Original-to-final diff rendered in the application');
  assert.match(visibleDiff, /remaining verified/);
  assert.doesNotMatch(visibleDiff, /[+]original/);
  assert.match(visibleDiff, /执行一次/);
  checks.push({ name: test.kind, status: '成功', userMessages: test.kind === 'typed' ? 2 : 1, assistantMessages: 1, replyId: stopped.id, modelRequests: test.requests,
    appendCount: 1, remainingWriteCount: 1, draftPreserved: test.kind !== 'typed', typedContinueConsumed: test.kind === 'typed',
    restartWhileStopped: test.kind === 'main', pausedMs: resumedAt - pausedAt, cumulativeActiveMs: after.messages[1].elapsedMs,
    completionTiming: settled, pointerAndKeyboardDisclosure: true, originalToFinalDiff: true, replayCaption: '已拦截重复操作' });
  console.log('PASS ' + test.kind);
}
async function exercisePermissionHandoff(page, workspace) {
  const before = await saved(permissionHandoff.id);
  assert.deepEqual(before.messages.map(message => message.role), ['user', 'assistant']);
  const permissionToggle = '[aria-label="更改权限"]';
  await wait(() => page.evaluate('!document.querySelector(".storage-operation-overlay")'), 'Chat storage settled before permission handoff');
  await click(page, permissionToggle);
  const readOnly = '.permission-options .permission-option:has(strong):first-of-type';
  await click(page, readOnly);
  await wait(() => page.evaluate(`document.querySelector(${json(permissionToggle)})?.title === '只读'`), 'Read-only permission selected');
  const beforeSwitch = permissionHandoff.requests.length;
  await click(page, permissionToggle);
  const permissions = '.permission-option';
  await wait(() => page.evaluate(`(() => {
    const full = [...document.querySelectorAll(${json(permissions)})].find(button => button.querySelector('strong')?.textContent === '完全访问');
    if (!full || full.disabled) return false;
    full.click();
    return true;
  })()`), 'Select full access for the isolated project');
  await wait(() => page.evaluate(`document.querySelector(${json(permissionToggle)})?.title === '完全访问'`), 'Full permission selected');
  assert.equal(permissionHandoff.requests.length, beforeSwitch, 'Changing permission alone must not send a request');
  await type(page, composer('main'), '继续');
  await click(page, controls('main', '发送消息'));
  await showOperation(page, 'run_command', 'succeeded');
  const waiting = await wait(async () => {
    if (!pendingHandoffResponse) return null;
    return page.evaluate(`(() => {
      const latest = [...document.querySelectorAll('.assistant-message')].at(-1);
      const progress = latest?.querySelector('.message-progress');
      return progress && latest.innerText.includes(${json(permissionHandoff.opening)})
        ? { state: progress.dataset.state, text: latest.innerText } : null;
    })()`);
  }, 'Visible implementation text while awaiting final model reply', 40000);
  assert.equal(waiting.state, 'running');
  assert.ok(waiting.text.includes(permissionHandoff.opening));
  assert.equal(permissionHandoff.requests.length, 2);
  assert.equal(await fs.readFile(path.join(workspace, permissionHandoff.file), 'utf8'), exactFile);
  assert.ok(pendingHandoffResponse);
  const response = pendingHandoffResponse;
  pendingHandoffResponse = null;
  send(response, { content: permissionHandoff.final });
  const completed = await wait(() => page.evaluate(`(() => {
    const latest = [...document.querySelectorAll('.assistant-message')].at(-1);
    return !document.querySelector('[aria-label="停止生成"]') && latest?.innerText.includes(${json(permissionHandoff.final)})
      ? { state: 'complete', text: latest.innerText } : null;
  })()`), 'Permission handoff continuation completed', 40000);
  assert.equal(completed.state, 'complete');
  const history = await showOperation(page, 'run_command', 'succeeded');
  assert.ok(await page.evaluate(`document.querySelector(${json(history)})?.closest('.assistant-message').innerText.includes(${json(permissionHandoff.opening)})`));
  const after = await wait(async () => {
    const chat = await saved(permissionHandoff.id);
    return chat.messages.at(-1)?.content.includes(permissionHandoff.final) && !chat.messages.at(-1)?.pending ? chat : null;
  }, 'Permission handoff continuation persisted');
  assert.deepEqual(after.messages.map(message => message.role), ['user', 'assistant', 'user', 'assistant']);
  assert.deepEqual(after.messages.slice(0, 2), before.messages);
  assert.equal(after.messages[2].content, '继续');
  assert.equal(after.messages[2].mode, 'code');
  assert.equal(after.messages[2].executionEnabled, true);
  assert.equal(after.messages[3].operations.filter(operation => operation.name === 'run_command' && operation.status === 'succeeded').length, 1);
  assert.equal(await fs.readFile(path.join(workspace, permissionHandoff.file), 'utf8'), exactFile);
  checks.push({ name: 'permission-handoff', status: '成功', modelRequests: permissionHandoff.requests, permissionChangeRequests: beforeSwitch, visibleProgress: true, appendCount: 1 });
  console.log('PASS permission-handoff');
}
async function main() {
  executableSha256 = await hashFile(executable);
  const tempRoot = await fs.realpath(os.tmpdir());
  fixture = await fs.mkdtemp(path.join(tempRoot, 'scodex-resume-ui-'));
  profile = path.join(fixture, 'profile');
  const workspace = path.join(fixture, 'workspace');
  try {
    for (const dir of [profile, workspace, ...['home', 'reference', 'agents'].map(name => path.join(fixture, name))]) await fs.mkdir(dir);
    for (const test of [...cases, permissionHandoff]) await fs.writeFile(path.join(workspace, test.file), originalFile, { flag: 'wx' });
    await writeJson(path.join(profile, 'settings.json'), { workspaceRoot: workspace, projects: [{ id: 'resume', name: '接续验收', path: workspace }], activeProjectId: 'resume', preferences: { contextAccess: 'full', browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'never', fontSize: 16, notifyOnComplete: false, notifyOnIssues: false, notifyOnPermissions: false, notifyOnQuestions: false } });
    await writeJson(path.join(profile, 'conversations.json'), { version: 2, activeId: cases[0].id,
      conversations: [...cases.map(test => ({ id: test.id, title: test.title, projectId: 'resume', messages: [], createdAt: now, updatedAt: now })), permissionHandoffChat] });
    await writeJson(path.join(fixture, 'home', 'codex-settings.json'), { sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, networkDomains: ['127.0.0.1'], workspaceDependencies: false });
    server = http.createServer((req, res) => reply(req, res).catch(error => { errors.push(error.message); if (!res.headersSent) res.writeHead(500); res.end('{}'); }));
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    await start();
    const config = { name: '接续验收', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', apiKey: key, model: 'resume-fixture', models: ['resume-fixture'], toolProtocol: 'native', retryLimit: 0,
      ...Object.fromEntries(MODEL_MODES.map(mode => [modeField(mode.id, 'routeEnabled'), mode.id === 'main'])) };
    await launch.page.evaluate(`window.scodex.saveModelConnection(${json(config)})`);
    const origin = await launch.page.evaluate('performance.timeOrigin');
    await launch.page.command('Page.reload');
    await wait(() => launch.page.evaluate(`performance.timeOrigin!==${origin} && Boolean(document.querySelector('.app-shell'))`), 'Reload test route');
    await selectChat(cases[0]);
    await exercise(launch.page, cases[0], workspace);
    await exercise(await openDetached(cases[1].id), cases[1], workspace);
    await selectChat(cases[2]);
    await exercise(launch.page, cases[2], workspace);
    assert.deepEqual(errors, []);
    const requestsBeforeAllRestart = cases.reduce((sum, test) => sum + test.requests.length, 0);
    await close(); await start();
    for (const test of [cases[0], cases[2]]) {
      await selectChat(test);
      await wait(() => launch.page.evaluate(`document.querySelector('.assistant-message')?.innerText.includes(${json(test.final)})`), 'Original chat restored after restart');
      await verifyChat(launch.page, test);
    }
    const detached = await openDetached(cases[1].id);
    await verifyChat(detached, cases[1]);
    assert.equal(cases.reduce((sum, test) => sum + test.requests.length, 0), requestsBeforeAllRestart);
    await selectChat(cases[0]);
    await launch.page.command('Emulation.setDeviceMetricsOverride', { width: 1064, height: 680, deviceScaleFactor: 1, mobile: false });
    const clipped = await launch.page.evaluate('[...document.querySelectorAll(".assistant-message-content,.message-progress,.agent-operation-group")].some(e=>e.scrollWidth>e.clientWidth+1)');
    assert.equal(clipped, false);
    const screenshot = await launch.page.command('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.resolve(reportArg).replace(/\.json$/i, '.png'), Buffer.from(screenshot.data, 'base64'), { flag: 'wx' });
    checks.push({ name: 'restart', status: '成功', restoredChats: 3, newRequests: 0, narrowViewport: '1064x680', clipped });
    console.log('PASS restart');
    await close();
    profile = path.join(fixture, 'permission-profile');
    await fs.mkdir(profile);
    await writeJson(path.join(profile, 'settings.json'), { workspaceRoot: path.join(fixture, 'workspace'), projects: [{ id: 'resume', name: '接续验收', path: path.join(fixture, 'workspace') }], activeProjectId: 'resume', preferences: { contextAccess: 'full', browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'never', fontSize: 16, notifyOnComplete: false, notifyOnIssues: false, notifyOnPermissions: false, notifyOnQuestions: false } });
    await writeJson(path.join(profile, 'conversations.json'), { version: 2, activeId: permissionHandoff.id, conversations: [permissionHandoffChat] });
    await start();
    await launch.page.evaluate(`window.scodex.saveModelConnection(${json(config)})`);
    const handoffOrigin = await launch.page.evaluate('performance.timeOrigin');
    await launch.page.command('Page.reload');
    await wait(() => launch.page.evaluate(`performance.timeOrigin!==${handoffOrigin} && Boolean(document.querySelector('.app-shell'))`), 'Reload permission handoff test route');
    await selectChat(permissionHandoff);
    await wait(() => launch.page.evaluate(`Boolean([...document.querySelectorAll('.user-message .user-message-content')].find(node=>node.innerText.includes(${json(permissionHandoff.prompt)})))`), 'Permission handoff chat restored');
    await exercisePermissionHandoff(launch.page, workspace);
    const completedHandoff = await saved(permissionHandoff.id);
    const requestsBeforeRestart = permissionHandoff.requests.length;
    await close();
    await start();
    await wait(() => launch.page.evaluate(`[...document.querySelectorAll('.assistant-message')].at(-1)?.innerText.includes(${json(permissionHandoff.final)})`), 'Permission handoff result restored after restart');
    assert.deepEqual((await saved(permissionHandoff.id)).messages, completedHandoff.messages);
    assert.equal(permissionHandoff.requests.length, requestsBeforeRestart);
    assert.equal(await fs.readFile(path.join(workspace, permissionHandoff.file), 'utf8'), exactFile);
    checks.push({ name: 'permission-handoff-restart', status: '成功', repeatedRequests: 0, appendCount: 1, historyPreserved: true });
    console.log('PASS permission-handoff-restart');
    if (process.env.SCODEX_RESUME_OBSERVE_FILE) {
      const observation = path.resolve(process.env.SCODEX_RESUME_OBSERVE_FILE);
      assert.equal(path.dirname(observation), path.dirname(path.resolve(reportArg)));
      await writeJson(observation, { phase: 'permission-handoff-restarted', executable, port: launch.port });
      await wait(async () => {
        try { await fs.access(observation + '.done'); return true; }
        catch (error) { if (error.code === 'ENOENT') return false; throw error; }
      }, 'Native desktop observation', 300000);
    }
    assert.deepEqual(errors, []);
    succeeded = true;
  } catch (error) {
    errors.push(error.stack || String(error));
    try { failureSnapshot = await launch.page?.evaluate('document.querySelector(".task-chat-view")?.innerText || document.body.innerText'); } catch {}
    throw error;
  } finally {
    try { await close(); } finally {
      if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
      if (launch.child && launch.child.exitCode === null && launch.child.signalCode === null) throw Error('Preserving active test fixture: ' + fixture);
      if (succeeded) {
        const realFixture = await fs.realpath(fixture);
        assert.equal(path.dirname(realFixture).toLowerCase(), tempRoot.toLowerCase());
        assert.ok(path.basename(realFixture).startsWith('scodex-resume-ui-'));
        await fs.rm(realFixture, { recursive: true });
        await assert.rejects(fs.access(realFixture), { code: 'ENOENT' });
      }
    }
  }
  await writeJson(path.resolve(reportArg), { status: '成功', version, executable, executableSha256,
    asarSha256: runtimes[0].asarSha256, runtimes, checks, fixtureRemoved: true, externalModel: 'loopback fixture' });
}
main().catch(async error => {
  console.error(error.stack || error); if (errors.length) console.error(errors);
  process.exitCode = 1;
  try {
    await writeJson(path.resolve(reportArg), { status: '未测试（已执行，尚未通过验收）', version, executable, executableSha256,
      asarSha256: runtimes[0]?.asarSha256, runtimes, checks, fixture, errors, failureSnapshot, error: error.stack || String(error) });
  } catch (reportError) {
    console.error('Could not write test report:', reportError);
  }
});
