// Actual packaged Electron renderer, IPC, encrypted persistence and disk tools.
// Only model HTTP responses use a loopback fixture.
const fs = require('node:fs/promises'), path = require('node:path'), crypto = require('node:crypto'), http = require('node:http'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const root = path.resolve(__dirname, '..'), version = require('../package.json').version;
const output = path.resolve(process.env.SCODEX_FILE_CHANGES_OUTPUT || path.join(root, 'release/delivery-1.3.35/ui'));
const executable = process.env.SCODEX_FILE_CHANGES_EXE || path.join(root, 'release/win-unpacked/Scodex工作台.exe');
const fixture = process.env.SCODEX_FILE_CHANGES_FIXTURE || path.join(output, 'fixture-' + crypto.randomUUID()), profile = path.join(fixture, 'profile'), home = path.join(fixture, 'home');
const report = { status: 'running', version, executable, fixture, checks: [], limitations: ['Actual Electron and disk tools; model HTTP replies are loopback fixtures. External model/GitHub integrations and excluded/oversized command files are not accepted by this test.'] };
const diffPreferencesOnly = process.env.SCODEX_FILE_CHANGES_SCOPE === 'diff-preferences';
const multiFileOnly = process.env.SCODEX_FILE_CHANGES_SCOPE === 'multi-file';
const movesOnly = process.env.SCODEX_FILE_CHANGES_SCOPE === 'moves';
const moveCrashOnly = process.env.SCODEX_FILE_CHANGES_SCOPE === 'move-crash';
const undoCrashOnly = process.env.SCODEX_FILE_CHANGES_SCOPE === 'undo-crash';
const moveCases = new Map();
const changePrompt = multiFileOnly
  ? '请批量整理当前对话工作区的验收文件。整理 task.txt，创建 created.txt 和 command.txt，并移除测试文件 deleted.txt。'
  : 'TASK-FILES';
const conflictPrompt = multiFileOnly ? '请在当前工作区新增文件 conflict.txt，写入撤销冲突测试内容。' : 'TASK-CONFLICT';
const deleteFolderPrompt = '请批量整理测试文件，删除当前项目内的合成测试目录 nested 及其内容。';
let ownedDiffFixture = false;
let child, server, ws, detachedWs, cdp, workspace, debugPort, mainDebugPort; const json = JSON.stringify;
const state = () => cdp.evaluate('window.scodex.getAppState()');
async function click(selector) { await wait(() => cdp.evaluate('(()=>{const e=document.querySelector(' + json(selector) + ');if(!e||e.disabled)return false;e.click();return true})()'), 'Click ' + selector); }
async function fill(selector, value) { await cdp.evaluate('(()=>{const e=document.querySelector(' + json(selector) + ');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(e,' + json(value) + ');e.dispatchEvent(new Event("input",{bubbles:true}));})()'); }
async function launch({ inspect = false } = {}) {
  const port = debugPort = await freePort();
  mainDebugPort = inspect ? await freePort() : null;
  const args = ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--disable-gpu'];
  if (mainDebugPort) args.push('--inspect=127.0.0.1:' + mainDebugPort);
  child = spawn(executable, args, { cwd: output, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') } });
  let stderr = ''; child.stderr.on('data', value => { stderr = (stderr + value).slice(-4000); });
  const target = await wait(async () => { if (child.exitCode !== null) throw Error('EXE exit ' + child.exitCode + stderr); return (await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json())).find(t => t.type === 'page' && t.url.startsWith('file:') && !t.url.includes('workspaceWindow=')); }, 'Actual EXE startup', 45000);
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); }); cdp = connect(ws);
  ws.addEventListener('message', ({ data }) => { const event = JSON.parse(data); if (event.method === 'Page.javascriptDialogOpening') cdp.command('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); }); await cdp.command('Page.enable');
  await wait(() => cdp.evaluate('Boolean(document.querySelector("[aria-label=输入工作内容]"))'), 'React ready'); const s = await state(); assert.equal(s.version, version); workspace = s.workspaceRoot; report.workspace = workspace;
}
async function stop() { if (child?.exitCode === null && child.signalCode === null) { await cdp.evaluate('window.scodex.quitApp()'); await wait(() => child.exitCode !== null, 'Normal app exit', 30000); } detachedWs?.close(); ws?.close(); }
function reply(response, message) { const delta = message.tool_calls ? { tool_calls: message.tool_calls.map((call, index) => ({ index, ...call })) } : { content: message.content }; response.writeHead(200, { 'content-type': 'text/event-stream' }); response.end('data: ' + json({ choices: [{ delta }] }) + '\n\ndata: ' + json({ choices: [{ delta: {}, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n'); }
function tool(response, name, args, index) { reply(response, { tool_calls: [{ id: 'files-' + index, type: 'function', function: { name, arguments: json(args) } }] }); }
async function submit(text, { expectedError, requireFileChanges = false } = {}) {
  const initial = await state();
  const current = initial.library.conversations.find(chat => chat.id === initial.library.activeId);
  if (!current) await click('[aria-label="新建对话"]');
  const count = current?.messages.length ?? 0;
  await fill('[aria-label=输入工作内容]', text);
  await click('[aria-label=发送消息]');
  return wait(async () => {
    const next = await state();
    const chat = next.library.conversations.find(item => item.id === next.library.activeId);
    const message = chat?.messages.at(-1);
    if (message?.error && chat.messages.length > count) {
      if (!expectedError || !expectedError.test(message.error)) throw Error(message.error);
      return { chat, message };
    }
    return chat?.messages.length > count && message?.role === 'assistant' && !message.pending && message.content.includes('完成')
      && (!requireFileChanges || message.fileChanges?.id)
      ? { chat, message } : false;
  }, 'Task completion ' + text, 60000);
}
async function verifyDiffPreferences(projects) {
  report.limitations = ['Loopback model replies via the normal chat IPC. Task records, file writes, settings UI, independent windows and profile persistence use the actual packaged program. Public model providers, agent activity and GitHub PR display are outside this test.'];
  const settingsFile = path.join(profile, 'settings.json');
  const success = name => report.checks.push({ name, status: 'passed' });
  const persisted = async () => JSON.parse(await fs.readFile(settingsFile, 'utf8')).preferences;
  async function openDiff(page) {
    await wait(() => page.evaluate('Boolean(document.querySelector(".task-changes-view"))'), 'Task change card');
    await page.evaluate('document.querySelector(".task-changes-view[aria-expanded=false]")?.click()');
    await wait(() => page.evaluate('Boolean(document.querySelector(".task-change-diff > .added"))'), 'Real task diff');
  }
  async function inspect(page, project, colors, signs) {
    await wait(async () => {
      const lines = await page.evaluate('([...document.querySelectorAll(".task-change-diff > .diff-line:is(.added,.removed)")].map(line=>{const marker=line.querySelector(".diff-line-marker");return {text:line.innerText,sign:marker?.textContent,visible:marker&&getComputedStyle(marker).display!=="none",color:getComputedStyle(line).backgroundColor!=="rgba(0, 0, 0, 0)"}}))');
      assert.deepEqual(lines, [
        { text: (signs ? '-' : '') + '-原内容 ' + project.id, sign: '-', visible: signs, color: colors },
        { text: (signs ? '+' : '') + '+新内容 ' + project.id, sign: '+', visible: signs, color: colors },
      ]);
      return true;
    }, 'Task diff presentation for ' + project.id, 8500);
  }
  async function openDetached(chat) {
    detachedWs?.close();
    const targets = () => fetch('http://127.0.0.1:' + debugPort + '/json/list').then(r => r.json());
    const existing = new Set((await targets()).map(target => target.id));
    const result = await cdp.evaluate('window.scodex.openWorkspaceWindow("chat",' + json(chat.id) + ')');
    assert.ok(result?.opened);
    const tab = await wait(async () => (await targets()).find(t => t.type === 'page' && t.url.includes('workspaceWindow=chat') && !existing.has(t.id)), 'Independent chat window');
    detachedWs = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { detachedWs.addEventListener('open', resolve, { once: true }); detachedWs.addEventListener('error', reject, { once: true }); });
    const page = connect(detachedWs);
    await openDiff(page);
    return page;
  }
  async function toggle(field, label) {
    if (!await cdp.evaluate('Boolean(document.querySelector(".settings-view"))')) await click('[aria-label="设置"]');
    await wait(() => cdp.evaluate('(()=>{const tab=[...document.querySelectorAll(".settings-category")].find(e=>e.textContent.trim()==="外观");if(!tab)return false;tab.click();return true;})()'), 'Appearance list');
    const selector = '[aria-label=' + json(label) + ']';
    await click(selector);
    await wait(async () => (await persisted())[field] === false && await cdp.evaluate('document.querySelector(' + json(selector) + ')?.getAttribute("aria-checked")==="false"'), 'Saved ' + field);
  }
  async function selectProject(project) {
    if ((await state()).activeProjectId !== project.id) await click('[data-project-id=' + json(project.id) + ']');
    await wait(async () => { const current = await state(); return current.activeProjectId === project.id && current.library.conversations.some(c => c.id === current.library.activeId && c.projectId === project.id); }, 'Project chat for ' + project.id);
    assert.equal((await state()).workspaceRoot, project.path);
  }
  async function createTaskRecord(project) {
    const current = await state();
    const chat = current.library.conversations.find(c => c.id === current.library.activeId);
    assert.equal(chat?.projectId, project.id);
    const prompt = '请修改文件 task.txt。验收项目：' + project.id;
    const request = { requestId: crypto.randomUUID(), conversationId: chat.id, mode: 'code', prompt, messages: [] };
    const result = await cdp.evaluate(`(async()=>{
      const req = ${json(request)};
      let off, timer;
      const terminal = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out waiting for task terminal event')), 12000);
        off = window.scodex.onChatItemEvent(event => {
          if (event.requestId === req.requestId && event.type === 'turn/completed') resolve(event);
        });
      });
      try { const [, result] = await Promise.all([window.scodex.sendMessage(req), terminal]); return result; }
      finally { off(); clearTimeout(timer); }
    })()`);
    assert.equal(result?.outcome, 'complete', result?.message);
    assert.equal(result.fileChanges?.files?.length, 1);
    assert.equal(result.fileChanges.files[0].path, 'task.txt');
    const library = (await state()).library;
    const record = library.conversations.find(c => c.id === chat.id);
    const createdAt = new Date().toISOString();
    record.messages.push({ id: crypto.randomUUID(), role: 'user', content: prompt, createdAt },
      { id: request.requestId, role: 'assistant', content: result.text, fileChanges: result.fileChanges, createdAt });
    await cdp.evaluate('window.scodex.saveHistory(' + json(library) + ')');
    await cdp.command('Page.reload');
    await wait(() => cdp.evaluate('Boolean(document.querySelector(".task-changes-view"))'), 'Saved task card rendered');
    return record;
  }
  const [alpha, beta] = projects;
  await selectProject(alpha);
  const first = await createTaskRecord(alpha);
  assert.equal(await fs.readFile(path.join(alpha.path, 'task.txt'), 'utf8'), '+新内容 ' + alpha.id + '\n');
  assert.equal(await fs.readFile(path.join(beta.path, 'task.txt'), 'utf8'), '-原内容 ' + beta.id + '\n');
  await openDiff(cdp);
  const detachedAlpha = await openDetached(first);
  await inspect(cdp, alpha, true, true);
  await inspect(detachedAlpha, alpha, true, true);
  success('project-alpha-shows-real-task-diff-in-main-and-detached-windows');

  await toggle('diffColors', '颜色差异标记');
  await inspect(detachedAlpha, alpha, false, true);
  await toggle('diffSigns', '加号/减号差异标记');
  await inspect(detachedAlpha, alpha, false, false);
  await click('[aria-label="主页"]');
  await openDiff(cdp);
  await inspect(cdp, alpha, false, false);
  success('detached-window-being-viewed-updates-both-independent-settings-and-source-signs-survive');

  await selectProject(beta);
  const second = await createTaskRecord(beta);
  assert.equal(await fs.readFile(path.join(beta.path, 'task.txt'), 'utf8'), '+新内容 ' + beta.id + '\n');
  assert.equal(await fs.readFile(path.join(alpha.path, 'task.txt'), 'utf8'), '+新内容 ' + alpha.id + '\n');
  await openDiff(cdp);
  await inspect(cdp, beta, false, false);
  success('project-beta-task-diff-is-independent-and-uses-saved-settings');

  await stop();
  await launch();
  assert.equal((await persisted()).diffColors, false);
  assert.equal((await persisted()).diffSigns, false);
  await selectProject(beta);
  if ((await state()).library.activeId !== second.id) await click('[data-chat-id=' + json(second.id) + ']');
  await openDiff(cdp);
  await inspect(cdp, beta, false, false);
  await inspect(await openDetached(second), beta, false, false);
  success('restart-restores-task-diff-presentation-in-main-and-new-detached-window');
  await click('.task-changes-actions button:first-child');
  await wait(() => cdp.evaluate('document.querySelector(".task-changes-heading")?.textContent.includes("已撤销")'), 'Actual task file rollback');
  assert.equal(await fs.readFile(path.join(beta.path, 'task.txt'), 'utf8'), '-原内容 ' + beta.id + '\n');
  assert.equal(await fs.readFile(path.join(alpha.path, 'task.txt'), 'utf8'), '+新内容 ' + alpha.id + '\n');
  success('task rollback restores only the selected project disk file');
  report.status = 'passed';
}

async function verifyMoves() {
  const success = (name, evidence = {}) => report.checks.push({ name, status: 'passed', ...evidence });
  const input = [
    { from: '计划.txt', to: '01-计划.txt', content: Buffer.from('原任务计划\r\n') },
    { from: '素材.bin', to: '归档/02-素材.bin', content: Buffer.from([0x00, 0xff, 0x20]) },
  ];
  const target = file => path.join(workspace, file);
  const present = async (file, expected) => assert.deepEqual(await fs.readFile(target(file)), expected);
  const missing = async file => assert.rejects(fs.lstat(target(file)), { code: 'ENOENT' });
  const verifyRestored = async () => {
    for (const entry of input) { await present(entry.from, entry.content); await missing(entry.to); }
  };
  const paths = input.map(({ from, to }) => ({ from, to }));
  await fs.mkdir(target('归档'));
  for (const { from, content } of input) await fs.writeFile(target(from), content);
  const run = async (prompt, name, moves, { rejectedWrite = false } = {}) => {
    const scenario = { name, moves };
    moveCases.set(prompt, scenario);
    const expectedError = rejectedWrite ? /实施请求没有成功执行/ : undefined;
    const reply = await submit(prompt, { expectedError, requireFileChanges: name === 'move_files' && !rejectedWrite });
    if (rejectedWrite) assert.match(reply.message.error, expectedError);
    assert.equal(scenario.advertised, true, name + ' must be declared by the real app');
    assert.equal(scenario.results?.length, 1);
    const result = scenario.results[0];
    const operation = reply.message.operations.find(item => item.name === name);
    assert.equal(operation?.status, result.ok ? 'succeeded' : 'failed', 'Trace must agree with the returned tool result');
    return { ...reply, result };
  };
  const preview = await run('只预览改名计划.txt并将素材.bin移动到归档目录，请给出清单。',
    'preview_file_moves', paths);
  assert.equal(preview.result.ok, true);
  assert.deepEqual(preview.result.moves.map(({ from, to }) => ({ from, to })), paths);
  for (const [index, entry] of input.entries()) {
    assert.equal(preview.result.moves[index].expected_hash, crypto.createHash('sha256').update(entry.content).digest('hex'));
  }
  await verifyRestored();
  success('preview-displays-moves-without-writing', { moves: paths });
  const plan = preview.result.moves;

  await fs.writeFile(target(input[1].to), '已存在的资料');
  const conflict = await run('请执行刚才预览的移动，即使有人同时创建了目标文件也要保护原文件。', 'move_files', plan,
    { rejectedWrite: true });
  assert.equal(conflict.result.ok, false);
  assert.match(conflict.result.error, /名称已占用/);
  await present(input[1].to, Buffer.from('已存在的资料'));
  for (const entry of input) await present(entry.from, entry.content);
  await missing(input[0].to);
  await fs.unlink(target(input[1].to));
  success('new-target-conflict-prevents-all-changes');

  const outside = await run('只预览将计划.txt移动到项目上一级目录的计划.txt。', 'preview_file_moves',
    [{ from: input[0].from, to: '../计划.txt' }]);
  assert.equal(outside.result.ok, false);
  assert.match(outside.result.error, /相对文件路径/);
  assert.equal(moveCases.get('只预览将计划.txt移动到项目上一级目录的计划.txt。').writeAdvertised, false);
  await verifyRestored();
  success('project-boundary-rejects-move');

  const lock = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$stream = [IO.File]::Open($env:SCODEX_MOVE_LOCK_FILE,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite); try { [Console]::WriteLine('locked'); [void][Console]::ReadLine() } finally { $stream.Dispose() }"],
  { env: { ...process.env, SCODEX_MOVE_LOCK_FILE: target(input[1].from) }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const lockDone = new Promise((resolve, reject) => { lock.once('error', reject); lock.once('exit', resolve); });
  let lockOutput = '';
  lock.stdout.on('data', bytes => { lockOutput += bytes.toString(); });
  lock.stderr.on('data', bytes => { lockOutput += bytes.toString(); });
  try {
    await wait(() => {
      if (lock.exitCode !== null) throw Error('Lock holder exited: ' + lockOutput);
      return /^locked\s*$/m.test(lockOutput);
    }, 'Second source held without delete sharing', 10000);
    const blocked = await run('继续执行原来预览的两项移动，发生失败时恢复本批文件。', 'move_files', plan,
      { rejectedWrite: true });
    assert.equal(blocked.result.ok, false);
    assert.deepEqual(blocked.result.rollback, { complete: true, staged: 2, removed: 1, unresolved: [] });
    await verifyRestored();
    assert.equal(blocked.message.fileChanges, undefined);
    success('sharing-violation-after-first-move-rolls-back-both-files', { rollback: blocked.result.rollback });
  } finally {
    lock.stdin.end();
    assert.equal(await lockDone, 0);
  }

  const moved = await run('占用已经释放，使用原清单重试两项移动并核对实际文件。', 'move_files', plan);
  assert.equal(moved.result.ok, true);
  assert.equal(moved.result.count, input.length);
  for (const entry of input) { await missing(entry.from); await present(entry.to, entry.content); }
  assert.match(moved.message.fileChanges?.id, /^[0-9a-f-]{36}$/i);
  success('retry-commits-both-moves-and-verifies-binary-and-text');

  const selector = '[data-message-id=' + json(moved.message.id) + ']';
  await stop();
  await launch();
  if ((await state()).library.activeId !== moved.chat.id) await click('[data-chat-id=' + json(moved.chat.id) + ']');
  await wait(() => cdp.evaluate('Boolean(document.querySelector(' + json(selector + ' .task-file-changes') + '))'), 'Persisted move trace after restart');
  const details = await cdp.evaluate('window.scodex.taskChangeDetails(' + json(moved.message.fileChanges.id) + ',' + json(moved.chat.id) + ')');
  assert.deepEqual(details.files.map(file => file.path).sort(), paths.flatMap(({ from, to }) => [from, to]).sort());
  assert.equal(details.warning, '');
  await click(selector + ' .task-changes-actions button:first-child');
  await wait(() => cdp.evaluate('document.querySelector(' + json(selector + ' .task-changes-heading') + ')?.textContent.includes("已撤销")'), 'Undo from task result');
  await verifyRestored();
  success('restart-restores-change-record-and-undo-restores-all-sources');
  report.status = 'passed';
}

async function restrictFixtureWorkspace() {
  const directory = path.join(workspace, '.scodex');
  await fs.mkdir(directory, { recursive: true });
  const settings = path.join(directory, 'codex-settings.json');
  await fs.writeFile(settings, json({ sandboxMode: 'read-only' }), { flag: 'wx' });
  return () => fs.unlink(settings);
}

async function verifyMoveCrash() {
  const testCase = process.env.SCODEX_FILE_CHANGES_CRASH_CASE || 'recover';
  assert(['baseline', 'recover', 'changed', 'read-only', 'receipt-gap'].includes(testCase));
  report.crashCase = testCase;
  const items = [
    { from: 'crash-first.txt', to: 'archive/first.txt', bytes: Buffer.from('first synthetic source\r\n') },
    { from: 'crash-second.bin', to: 'archive/second.bin', bytes: Buffer.from([0x00, 0xff, 0x20]) },
  ];
  const inWorkspace = file => path.join(workspace, file);
  const journal = path.join(profile, 'task-file-changes', 'pending-moves');
  const journals = async () => (await fs.readdir(journal).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  })).filter(name => name.endsWith('.bin'));
  const read = file => fs.readFile(inWorkspace(file));
  const missing = file => assert.rejects(fs.lstat(inWorkspace(file)), { code: 'ENOENT' });
  const [first, second] = items;

  await fs.mkdir(inWorkspace('archive'));
  for (const item of items) await fs.writeFile(inWorkspace(item.from), item.bytes, { flag: 'wx' });
  const paths = items.map(({ from, to }) => ({ from, to }));
  const previewPrompt = '只预览将 crash-first.txt 和 crash-second.bin 移入 archive，先检查源和目标。';
  const preview = { name: 'preview_file_moves', moves: paths };
  moveCases.set(previewPrompt, preview);
  const { chat } = await submit(previewPrompt);
  assert.equal(preview.results?.[0]?.ok, true);
  assert.equal((await journals()).length, 0, 'Read-only preview must leave no journal');

  if (testCase === 'receipt-gap') {
    const prompt = '确认移动两项文件并报告结果。';
    const move = { name: 'move_files', moves: preview.results[0].moves, hold: true };
    moveCases.set(prompt, move);
    await fill('[aria-label=输入工作内容]', prompt);
    await click('[aria-label=发送消息]');
    await wait(() => move.results?.length, 'Native move returned while the model reply was held', 30000);
    assert.equal(move.results[0].ok, true, JSON.stringify(move.results[0]));
    for (const item of items) {
      await missing(item.from);
      assert.deepEqual(await read(item.to), item.bytes);
    }
    const receiptDirectory = path.dirname(journal);
    const onDisk = async () => ({
      journalCount: (await journals()).length,
      receiptCount: (await fs.readdir(receiptDirectory)).filter(name => name.endsWith('.bin')).length,
    });
    const beforeExit = await onDisk();
    const killed = child;
    const exited = new Promise(resolve => killed.once('exit', (code, signal) => resolve({ code, signal })));
    assert(killed.kill(), 'Only the child launched with the fixture profile may be terminated');
    const exit = await exited;
    assert(exit.signal || exit.code !== 0);
    ws.close();
    report.checks.push({ name: 'file-moves-returned-before-model-reply', status: 'passed', beforeExit, exit });
    await launch();
    const reopened = await state();
    const recoveredChat = reopened.library.conversations.find(item => item.id === chat.id);
    const receiptMessage = recoveredChat?.messages.find(item => item.fileChanges?.id);
    report.afterRestart = {
      ...await onDisk(),
      startupRecovery: reopened.startupMoveRecovery,
      conversationFound: !!recoveredChat,
      receiptLinked: !!receiptMessage,
      files: await Promise.all(items.map(async ({ from, to, bytes }) => ({
        from, to, sourceIntact: (await read(from).catch(() => null))?.equals(bytes) ?? false,
        targetIntact: (await read(to).catch(() => null))?.equals(bytes) ?? false,
      }))),
    };
    if (receiptMessage) {
      await click('[data-chat-id=' + json(chat.id) + ']');
      const card = '[data-message-id=' + json(receiptMessage.id) + '] .task-file-changes';
      await click(card + ' .task-changes-actions button:first-child');
      await wait(() => cdp.evaluate('document.querySelector(' + json(card + ' .task-changes-heading') + ')?.textContent.includes("已撤销")'), 'Recovered receipt can undo the move');
    } else {
      assert.equal(reopened.startupMoveRecovery?.restored, 1, 'Interrupted move requires rollback or an available undo record');
    }
    for (const item of items) {
      assert.deepEqual(await read(item.from), item.bytes);
      await missing(item.to);
    }
    assert.equal((await journals()).length, 0);
    report.checks.push({ name: 'restart-preserves-reversible-state', status: 'passed' });
    report.status = 'passed';
    return;
  }

  const socket = new WebSocket(await wait(async () => {
    const targets = await fetch('http://127.0.0.1:' + mainDebugPort + '/json/list').then(result => result.json());
    return targets[0]?.webSocketDebuggerUrl;
  }, 'Electron main inspector', 15000));
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const inspector = connect(socket);
  let paused;
  socket.addEventListener('message', ({ data }) => {
    const event = JSON.parse(data);
    if (event.method === 'Debugger.paused') paused = event.params;
  });
  try {
    await inspector.command('Debugger.enable');
    const source = await fs.readFile(path.join(root, 'electron', 'project-file-moves.cjs'), 'utf8');
    const lineNumber = source.split(/\r?\n/).findIndex(line => line.trim() === 'removed++;');
    assert(lineNumber >= 0);
    const breakpoint = await inspector.command('Debugger.setBreakpointByUrl', {
      urlRegex: 'project-file-moves\\.cjs$', lineNumber,
    });
    assert(breakpoint.locations.length > 0, 'Pause must target the packaged move module');
    const prompt = '确认执行刚才的两项文件移动。';
    moveCases.set(prompt, { name: 'move_files', moves: preview.results[0].moves });
    await fill('[aria-label=输入工作内容]', prompt);
    await click('[aria-label=发送消息]');
    const hit = await wait(() => paused, 'Break after the first real source unlink', 30000);
    assert(hit.hitBreakpoints.includes(breakpoint.breakpointId));
    await missing(first.from);
    assert.deepEqual(await read(first.to), first.bytes);
    assert.deepEqual(await read(second.from), second.bytes);
    assert.deepEqual(await read(second.to), second.bytes);
    const pending = await journals();
    assert.equal(pending.length, testCase === 'baseline' ? 0 : 1);
    if (pending.length) {
      const encrypted = await fs.readFile(path.join(journal, pending[0]));
      assert(!encrypted.includes(Buffer.from(first.from)), 'Journal paths must be encrypted');
      assert(!encrypted.includes(first.bytes), 'Journal must not store source content');
    }
    const killed = child;
    const exited = new Promise(resolve => killed.once('exit', (code, signal) => resolve({ code, signal })));
    assert(killed.kill(), 'Only the child launched with the fixture profile may be terminated');
    const exit = await exited;
    assert(exit.signal || exit.code !== 0, 'Expected process interruption, not a normal quit');
    ws.close();
    report.checks.push({ name: 'forced-exit-after-first-source-unlink', status: 'passed', pending: pending.length, exit });
  } finally {
    if (child.exitCode === null && child.signalCode === null && paused) {
      await inspector.command('Debugger.resume').catch(() => {});
    }
    socket.close();
  }

  const restorePermissions = testCase === 'read-only' ? await restrictFixtureWorkspace() : null;
  if (testCase === 'changed') {
    await fs.writeFile(inWorkspace(first.to), 'user update after forced exit');
  }
  await launch();
  if (restorePermissions) assert.equal((await state()).permissionPolicy.sandboxMode, 'read-only');
  async function assertNotice(text) {
    return wait(() => cdp.evaluate('document.querySelector(".toast[role=status]")?.textContent.includes(' + json(text) + ')'), 'Workbench recovery notice', 5000);
  }
  if (testCase === 'recover') {
    assert.deepEqual((await state()).startupMoveRecovery, { restored: 1, blocked: 0 });
    await assertNotice('已恢复 1 批中断的文件移动');
    for (const item of items) {
      assert.deepEqual(await read(item.from), item.bytes);
      await missing(item.to);
    }
    assert.equal((await journals()).length, 0);
    report.checks.push({ name: 'startup-restores-both-original-paths', status: 'passed' });
    await stop();
    await launch();
    for (const item of items) {
      assert.deepEqual(await read(item.from), item.bytes);
      await missing(item.to);
    }
    assert.equal((await journals()).length, 0);
    assert.deepEqual((await state()).startupMoveRecovery, { restored: 0, blocked: 0 });
    report.checks.push({ name: 'second-startup-is-idempotent', status: 'passed' });
  } else {
    await missing(first.from);
    const expected = testCase === 'changed' ? Buffer.from('user update after forced exit') : first.bytes;
    assert.deepEqual(await read(first.to), expected);
    assert.deepEqual(await read(second.from), second.bytes);
    assert.deepEqual(await read(second.to), second.bytes);
    const baseline = testCase === 'baseline';
    assert.equal((await journals()).length, baseline ? 0 : 1);
    if (!baseline) {
      assert.deepEqual((await state()).startupMoveRecovery, { restored: 0, blocked: 1 });
      await assertNotice('有 1 批中断的文件移动待核对');
    }
    const name = baseline ? 'startup-leaves-partial-move'
      : testCase === 'changed' ? 'startup-preserves-later-edit-and-whole-batch' : 'startup-respects-current-read-only-permission';
    report.checks.push({ name, status: baseline ? 'reproduced' : 'passed' });
    if (restorePermissions) {
      await stop();
      await restorePermissions();
      await launch();
      for (const item of items) {
        assert.deepEqual(await read(item.from), item.bytes);
        await missing(item.to);
      }
      assert.equal((await journals()).length, 0);
      assert.deepEqual((await state()).startupMoveRecovery, { restored: 1, blocked: 0 });
      report.checks.push({ name: 'reopening-with-write-permission-resolves-pending-batch', status: 'passed' });
    }
  }
  report.status = testCase === 'baseline' ? 'reproduced' : 'passed';
}

async function verifyUndoCrash() {
  const scenario = process.env.SCODEX_FILE_CHANGES_CRASH_CASE || 'resume';
  assert(['baseline', 'resume', 'prepared', 'changed', 'read-only'].includes(scenario));
  report.crashCase = scenario;
  const files = [
    { from: '原计划.txt', to: 'archive/计划.txt', bytes: Buffer.from('original plan\r\n') },
    { from: '原素材.bin', to: 'archive/素材.bin', bytes: Buffer.from([0, 255, 32]) },
  ];
  const target = file => path.join(workspace, file);
  const read = file => fs.readFile(target(file));
  const missing = file => assert.rejects(fs.lstat(target(file)), { code: 'ENOENT' });
  const temps = async () => (await fs.readdir(workspace)).filter(name => name.includes('.scodex-undo-'));
  const pass = (name, details) => report.checks.push({ name, status: 'passed', ...details });
  await fs.mkdir(target('archive'));
  for (const file of files) await fs.writeFile(target(file.from), file.bytes, { flag: 'wx' });
  const previewPrompt = '请先预览把原计划和原素材移动到 archive。';
  const preview = { name: 'preview_file_moves', moves: files.map(({ from, to }) => ({ from, to })) };
  moveCases.set(previewPrompt, preview);
  await submit(previewPrompt);
  assert.equal(preview.results?.[0]?.ok, true);
  const movePrompt = '请执行这两项移动，完成后核对文件位置。';
  const move = { name: 'move_files', moves: preview.results[0].moves };
  moveCases.set(movePrompt, move);
  const { chat, message } = await submit(movePrompt, { requireFileChanges: true });
  assert.equal(move.results?.[0]?.ok, true);
  const changeId = message.fileChanges.id;
  const card = '[data-message-id=' + json(message.id) + '] .task-file-changes';
  const undoButton = card + ' .task-changes-actions button:first-child';
  const journal = path.join(profile, 'task-file-changes', changeId + '.bin');
  const detail = () => cdp.evaluate('window.scodex.taskChangeDetails(' + json(changeId) + ',' + json(chat.id) + ')');
  const initialRecord = await fs.readFile(journal);
  await missing(files[0].from);
  await missing(files[1].from);
  await stop();
  await launch({ inspect: true });
  await click('[data-chat-id=' + json(chat.id) + ']');
  assert.equal((await detail()).undone, false);

  const socket = new WebSocket(await wait(async () => {
    const targets = await fetch('http://127.0.0.1:' + mainDebugPort + '/json/list').then(result => result.json());
    return targets[0]?.webSocketDebuggerUrl;
  }, 'Electron main inspector', 15000));
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const inspector = connect(socket);
  let paused;
  socket.addEventListener('message', ({ data }) => {
    const event = JSON.parse(data);
    if (event.method === 'Debugger.paused') paused = event.params;
  });
  try {
    await inspector.command('Debugger.enable');
    const source = await fs.readFile(path.join(root, 'electron', 'task-file-changes.cjs'), 'utf8');
    const marker = {
      baseline: 'item.restored = true;',
      prepared: 'const pending = await inspectUndoStep(item, await undoFileState(item.target));',
    }[scenario] || 'const updated = await undoFileState(item.target);';
    const lineNumber = source.split(/\r?\n/).findIndex(line => line.trim() === marker);
    assert(lineNumber >= 0, marker);
    const breakpoint = await inspector.command('Debugger.setBreakpointByUrl', { urlRegex: 'task-file-changes\\.cjs$', lineNumber });
    assert(breakpoint.locations.length > 0, 'Pause must target the packaged undo module');
    await click(undoButton);
    const hit = await wait(() => paused, 'Inspect the first undo step at the selected disk boundary', 30000);
    assert(hit.hitBreakpoints.includes(breakpoint.breakpointId));
    if (scenario === 'prepared') await missing(files[0].from);
    else assert.deepEqual(await read(files[0].from), files[0].bytes);
    await missing(files[1].from);
    for (const file of files) assert.deepEqual(await read(file.to), file.bytes);
    const journalOnDisk = await fs.readFile(journal);
    assert.equal(journalOnDisk.equals(initialRecord), scenario === 'baseline');
    assert(!journalOnDisk.includes(Buffer.from(files[0].from)));
    assert(!journalOnDisk.includes(files[0].bytes));
    const staged = await temps();
    assert.equal(staged.length, scenario === 'baseline' ? 0 : 1);
    const killed = child;
    const exited = new Promise(resolve => killed.once('exit', (code, signal) => resolve({ code, signal })));
    assert(killed.kill(), 'Only the process started with the synthetic profile may be stopped');
    const exit = await exited;
    assert(exit.signal || exit.code !== 0);
    ws.close();
    pass('interrupted-at-the-disk-boundary', { intentPersisted: !journalOnDisk.equals(initialRecord), staged: staged.length, exit });
  } finally {
    if (child.exitCode === null && child.signalCode === null && paused) await inspector.command('Debugger.resume').catch(() => {});
    socket.close();
  }

  const restorePermissions = scenario === 'read-only' ? await restrictFixtureWorkspace() : null;
  if (scenario === 'changed') await fs.writeFile(target(files[0].from), 'external edit after interruption');

  async function reopen() {
    await launch();
    await click('[data-chat-id=' + json(chat.id) + ']');
    await detail();
    await wait(() => cdp.evaluate('Boolean(document.querySelector(' + json(undoButton) + '))'), 'Original undo card restored');
  }
  const heading = () => cdp.evaluate('document.querySelector(' + json(card + ' .task-changes-heading') + ')?.textContent');
  const error = () => cdp.evaluate('document.querySelector(' + json(card + ' [role=alert]') + ')?.textContent');
  await reopen();
  if (restorePermissions) assert.equal((await state()).permissionPolicy.sandboxMode, 'read-only');
  const beforeRetry = await detail();
  assert.equal(beforeRetry.undone, false);
  if (scenario !== 'baseline') {
    assert.equal(beforeRetry.undoPending, true);
    await wait(async () => (await heading())?.includes('继续撤销'), 'Pending undo action is visible');
  }
  if (scenario === 'prepared') await missing(files[0].from);
  await missing(files[1].from);
  for (const file of files) assert.deepEqual(await read(file.to), file.bytes);
  await click(undoButton);
  if (['baseline', 'changed', 'read-only'].includes(scenario)) {
    const expected = scenario === 'read-only' ? /只读|权限/ : /后续修改/;
    const actual = await wait(async () => { const value = await error(); return expected.test(value || '') && value; }, 'Safe refusal after reopening');
    assert.equal((await detail()).undone, false);
    await missing(files[1].from);
    for (const file of files) assert.deepEqual(await read(file.to), file.bytes);
    assert.deepEqual(await read(files[0].from), scenario === 'changed' ? Buffer.from('external edit after interruption') : files[0].bytes);
    if (scenario === 'baseline') {
      report.checks.push({ name: 'legacy-retry-rejected-its-own-restoration', status: 'reproduced', actual });
      report.status = 'reproduced';
      return;
    }
    pass(scenario === 'changed' ? 'retry-preserves-conflicting-user-content' : 'retry-respects-current-read-only-policy', { actual });
    if (scenario === 'changed') { report.status = 'passed'; return; }
    await stop();
    await restorePermissions();
    await reopen();
    await click(undoButton);
  }
  await wait(async () => (await heading())?.includes('已撤销'), 'Remaining undo steps finish');
  const completed = await detail();
  assert.equal(completed.undone, true);
  assert.equal(completed.undoPending, false);
  for (const file of files) {
    assert.deepEqual(await read(file.from), file.bytes);
    await missing(file.to);
  }
  assert.deepEqual(await temps(), []);
  pass('retry-completes-with-original-bytes-and-no-staging-files');
  await stop();
  await reopen();
  assert.equal((await detail()).undone, true);
  await wait(() => cdp.evaluate('document.querySelector(' + json(undoButton) + ')?.disabled === true'), 'Finished undo cannot be submitted twice');
  for (const file of files) {
    assert.deepEqual(await read(file.from), file.bytes);
    await missing(file.to);
  }
  assert.deepEqual(await temps(), []);
  pass('reopening-does-not-repeat-a-finished-undo');
  report.status = 'passed';
}

async function main() {
  if (process.env.SCODEX_FILE_CHANGES_SCOPE === 'color') {
    await fs.mkdir(output, { recursive: true }); await launch();
    const source = (await state()).library.conversations.find(c => c.messages.some(m => m.fileChanges));
    assert.ok(source, 'Existing isolated chat has a file-change card');
    await click('[data-chat-id=' + json(source.id) + ']');
    await wait(() => cdp.evaluate('Boolean(document.querySelector(".task-changes-icon"))'), 'Saved file card visible');
    const category = async label => {
      if (!await cdp.evaluate('Boolean(document.querySelector(".settings-view"))')) await click('[aria-label="设置"]');
      await wait(() => cdp.evaluate('Boolean([...document.querySelectorAll(".settings-category")].find(e=>e.textContent.trim()===' + json(label) + '))'), 'Settings category ' + label);
      await cdp.evaluate('([...document.querySelectorAll(".settings-category")].find(e=>e.textContent.trim()===' + json(label) + ')).click()');
      await wait(() => cdp.evaluate('document.querySelector(".settings-detail-heading h1")?.textContent===' + json(label)), 'Open category ' + label);
    };
    await category('外观');
    await click('[aria-label="深色"]');
    await wait(() => cdp.evaluate('document.querySelector(".app-shell")?.dataset.theme==="dark"'), 'Dark theme rendered');
    await click('[aria-label="浅色"]');
    await wait(() => cdp.evaluate('document.querySelector(".app-shell")?.dataset.theme==="light"'), 'Light theme rendered');
    await click('[aria-label="深色"]');
    await click('[aria-label="强调色"]');
    await cdp.evaluate('(()=>{const e=document.querySelector("[aria-label=输入自定义强调色]");e.focus();e.select()})()');
    await cdp.command('Input.insertText', { text: '#C43E60' });
    await wait(() => cdp.evaluate('document.querySelector("[aria-label=输入自定义强调色]")?.value==="#C43E60"'), 'Accent input');
    await cdp.evaluate('document.querySelector("[aria-label=输入自定义强调色]").blur()');
    await wait(async () => (await state()).preferences.accentColor === '#C43E60', 'Accent saved');
    await click('[aria-label="主页"]');
    await wait(() => cdp.evaluate('Boolean(document.querySelector(".task-changes-icon"))'), 'Card after appearance change');
    const card = await cdp.evaluate('(()=>{const shell=document.querySelector(".app-shell"),icon=document.querySelector(".task-changes-icon"),added=document.querySelector(".task-lines-added"),view=document.querySelector(".task-changes-view"),heading=document.querySelector(".task-changes-summary strong");return {theme:shell.dataset.theme,accent:getComputedStyle(shell).getPropertyValue("--accent").trim(),icon:getComputedStyle(icon).color,added:getComputedStyle(added).color,headingColor:getComputedStyle(heading).color,view:{text:view.textContent,color:getComputedStyle(view).color,background:getComputedStyle(view).backgroundColor,disabled:view.disabled}}})()');
    assert.equal(card.theme, 'dark'); assert.equal(card.accent, '#C43E60'); assert.equal(card.icon, 'rgb(196, 62, 96)'); assert.ok(card.added); assert.equal(card.view.color, card.headingColor);
    report.checks.push({ name: 'appearance-modes-and-file-card-follow-accent', status: 'passed', card });
    await category('电脑操控');
    if ((await state()).preferences.computerFollowTheme !== false) await click('[aria-label="电脑操控跟随工作台外观"]');
    await wait(async () => (await state()).preferences.computerFollowTheme === false, 'Independent banner color enabled');
    await cdp.evaluate('(()=>{const e=document.querySelector("[aria-label=电脑操控强调色]");if(e.disabled)throw Error("Color field disabled");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,"#267CAB");e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}))})()');
    await cdp.evaluate('([...document.querySelectorAll("button")].find(e=>e.textContent.trim()==="保存电脑操控配置")).click()');
    const configPath = path.join(fixture, 'reference', 'computer-use', 'config.json');
    await wait(async () => JSON.parse(await fs.readFile(configPath, 'utf8')).accentColor === '#267CAB', 'Independent color saved');
    report.checks.push({ name: 'independent-computer-color-saved-through-ui', status: 'passed', color: '#267CAB' });
    await stop(); await launch();
    const restored = await state(), persisted = JSON.parse(await fs.readFile(path.join(profile, 'settings.json'), 'utf8'));
    assert.equal(restored.preferences.themeMode, 'dark'); assert.equal(restored.preferences.accentColor, '#C43E60'); assert.equal(restored.preferences.computerFollowTheme, false);
    assert.equal(persisted.preferences.computerFollowTheme, false); assert.equal(restored.integrationConfig.computer.accentColor, '#267CAB');
    await click('[data-chat-id=' + json(source.id) + ']');
    await wait(() => cdp.evaluate('Boolean(document.querySelector(".task-changes-icon"))'), 'Restored card');
    await cdp.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
    await cdp.evaluate('document.querySelector(".task-file-changes").scrollIntoView({block:"center"})');
    const shot = await cdp.command('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.join(output, 'task-file-changes-color.png'), Buffer.from(shot.data, 'base64'));
    report.checks.push({ name: 'appearance-and-computer-colors-survive-restart', status: 'passed', theme: restored.preferences.themeMode, accent: restored.preferences.accentColor, computerAccent: restored.integrationConfig.computer.accentColor });
    report.screenshot = path.join(output, 'task-file-changes-color.png'); report.status = 'passed'; return;
  }
  if (process.env.SCODEX_FILE_CHANGES_SCOPE === 'mobile') {
    await fs.mkdir(output, { recursive: true }); await launch();
    const s = await state(), source = s.library.conversations.find(c => !c.parentId);
    await click('[data-chat-id=' + json(source.id) + ']');
    await wait(async () => (await state()).library.activeId === source.id, 'Source chat selected');
    await cdp.command('Emulation.setDeviceMetricsOverride', { width:390, height:844, deviceScaleFactor:1, mobile:true });
    if (await cdp.evaluate('Boolean(document.querySelector(".app-shell.has-browser"))')) await click('button[aria-label=收起标签工作台]');
    await wait(() => cdp.evaluate('!document.querySelector(".app-shell")?.classList.contains("has-browser")'), 'Right workbench hidden');
    await wait(() => cdp.evaluate('document.querySelectorAll(".task-file-changes").length>0 && !document.querySelector(".app-shell.has-browser") && [...document.querySelectorAll(".task-file-changes")].every(e=>e.getBoundingClientRect().width>0)'), 'Visible mobile cards');
    const mobile = await cdp.evaluate('({width:innerWidth,scrollWidth:document.documentElement.scrollWidth,cards:[...document.querySelectorAll(".task-file-changes")].map(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,width:r.width,parents:[e.parentElement,e.parentElement?.parentElement,e.parentElement?.parentElement?.parentElement].filter(Boolean).map(p=>({className:p.className,left:p.getBoundingClientRect().left,right:p.getBoundingClientRect().right}))}})})');
    mobile.layout = await cdp.evaluate('(()=>{const card=document.querySelector(".task-file-changes");const nodes=[];for(let e=card;e&&nodes.length<10;e=e.parentElement){const r=e.getBoundingClientRect(),s=getComputedStyle(e);nodes.push({className:String(e.className),left:r.left,right:r.right,width:r.width,cssWidth:s.width,minWidth:s.minWidth,marginLeft:s.marginLeft,overflowX:s.overflowX})}return nodes})()');
    report.mobile = mobile; const shot = await cdp.command('Page.captureScreenshot',{format:'png'}); await fs.writeFile(path.join(output,'task-file-changes-mobile.png'),Buffer.from(shot.data,'base64'));
    assert.ok(mobile.cards.length>0); assert.equal(mobile.width,390); assert.ok(mobile.scrollWidth<=390); assert.ok(mobile.cards.every(r=>r.width>0&&r.left>=0&&r.right<=390));
    report.checks.push({name:'accepted-task-cards-fit-narrow-viewport',status:'passed',mobile}); report.status='passed'; return;
  }
  let diffProjects;
  if (diffPreferencesOnly) {
    await fs.mkdir(output, { recursive: true });
    const relative = path.relative(await fs.realpath(output), path.join(await fs.realpath(output), path.basename(fixture)));
    assert.equal(path.dirname(fixture), output);
    assert.match(relative, /^fixture-[0-9a-f-]{36}$/);
    await fs.mkdir(fixture);
    ownedDiffFixture = true;
    const now = new Date().toISOString();
    diffProjects = ['diff-alpha', 'diff-beta'].map(id => ({ id, name: id, path: path.join(fixture, id), createdAt: now, updatedAt: now }));
    for (const project of diffProjects) {
      await fs.mkdir(project.path);
      await fs.writeFile(path.join(project.path, 'task.txt'), '-原内容 ' + project.id + '\n');
    }
    report.executableSha256 = crypto.createHash('sha256').update(await fs.readFile(executable)).digest('hex');
    report.asarSha256 = crypto.createHash('sha256').update(await fs.readFile(path.join(path.dirname(executable), 'resources/app.asar'))).digest('hex');
  }
  if (moveCrashOnly || undoCrashOnly) {
    const relative = path.relative(output, fixture);
    assert(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
    await fs.mkdir(output, { recursive: true });
    await fs.mkdir(fixture);
  }
  await fs.mkdir(output, { recursive: true }); await fs.mkdir(profile, { recursive: true }); await fs.mkdir(home, { recursive: true });
  await fs.writeFile(path.join(home, 'codex-settings.json'), json({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, networkDomains: ['*'], allowLocalBinding: true, workspaceDependencies: false, availableReasoningEfforts: ['low'], defaultReasoningEffort: 'low' }));
  await fs.writeFile(path.join(profile, 'settings.json'), json({ projects: diffProjects || [], activeProjectId: diffProjects?.[0].id || '', workspaceRoot: diffProjects?.[0].path, preferences: { fontSize: 16, contextAccess: 'full', closeConfirmation: 'never', closeToTray: false, notifyOnComplete: false, notifyOnIssues: false, notifyOnPermissions: false, notifyOnQuestions: false } }));
  if (diffProjects) {
    const now = new Date().toISOString();
    const conversations = diffProjects.map(project => ({ id: project.id + '-chat', projectId: project.id, title: project.name, messages: [], createdAt: now, updatedAt: now }));
    await fs.writeFile(path.join(profile, 'conversations.json'), json({ version: 2, activeId: conversations[0].id, conversations }));
  }
  server = http.createServer(async (request, response) => { try { let body = ''; for await (const chunk of request) body += chunk; const input = JSON.parse(body); const userIndex = input.messages.findLastIndex(m => m.role === 'user'), prompt = input.messages[userIndex]?.content, results = input.messages.slice(userIndex + 1).filter(m => m.role === 'tool').map(m => JSON.parse(m.content)); const i = results.length;
    const moveCase = moveCases.get(prompt);
    if (moveCase) {
      moveCase.advertised = input.tools?.some(item => item.function?.name === moveCase.name);
      moveCase.writeAdvertised = input.tools?.some(item => item.function?.name === 'move_files');
      if (!i) return tool(response, moveCase.name, { moves: moveCase.moves }, i);
      moveCase.results = results;
      if (moveCase.hold) return;
      return reply(response, { content: '本轮文件状态核对完成。' });
    }
    const diffProject = diffProjects?.find(project => prompt === '请修改文件 task.txt。验收项目：' + project.id);
    if (diffProject) {
      if (i === 0) return tool(response, 'read_file', { path: 'task.txt' }, i);
      if (i === 1) return tool(response, 'write_file', { path: 'task.txt', expected_hash: results[0].hash, content: '+新内容 ' + diffProject.id + '\n' }, i);
      return reply(response, { content: '实际任务差异已完成。' });
    }
    if (prompt === changePrompt) {
      if (i === 0) return tool(response, 'read_file', { path: 'task.txt' }, i);
      if (i === 1) return tool(response, 'write_file', { path: 'task.txt', expected_hash: results[0].hash, content: 'keep\nnew\nextra\n' }, i);
      if (i === 2) return tool(response, 'write_file', { path: 'created.txt', expected_hash: 'new', content: 'created\nsecond\n' }, i);
      if (i === 3) return tool(response, 'edit_file', { path: 'task.txt', expected_hash: results[1].hash, old_text: 'new', new_text: 'done' }, i);
      if (i === 4) return tool(response, 'run_command', { command: "[System.IO.File]::WriteAllText('command.txt', 'command' + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false))); Remove-Item -LiteralPath 'deleted.txt'", timeout_ms: 10000 }, i);
      if (multiFileOnly && i >= 5 && i <= 7) {
        const writtenFile = ['task.txt', 'created.txt', 'command.txt'][i - 5];
        return tool(response, 'read_file', { path: writtenFile }, i);
      }
    } else if (prompt === deleteFolderPrompt) { if (i === 0) return tool(response, 'run_command', { command: "Remove-Item -LiteralPath 'nested' -Recurse -Force", timeout_ms: 10000 }, i); }
    else if (prompt === conflictPrompt) {
      if (i === 0) return tool(response, 'write_file', { path: 'conflict.txt', expected_hash: 'new', content: 'task conflict\n' }, i);
      if (multiFileOnly && i === 1) return tool(response, 'read_file', { path: 'conflict.txt' }, i);
    }
    reply(response, { content: prompt === changePrompt ? '本次任务文件修改完成。' : prompt === conflictPrompt ? '冲突场景任务完成。' : '纯问答完成。' });
  } catch (error) { report.serverError = error.stack; response.writeHead(500); response.end(); } }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await launch({ inspect: moveCrashOnly && process.env.SCODEX_FILE_CHANGES_CRASH_CASE !== 'receipt-gap' }); const connection = { name: '文件修改本机验收', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', model: 'fixture-model', models: ['fixture-model'], apiKey: 'local-file-fixture', retryLimit: 0, toolProtocol: 'native' };
  await cdp.evaluate('window.scodex.saveModelConnection(' + json(connection) + ').then(()=>location.reload())'); await wait(() => cdp.evaluate('Boolean(document.querySelector("[aria-label=输入工作内容]"))'), 'Connection ready');
  if (diffProjects) return verifyDiffPreferences(diffProjects);
  if (multiFileOnly || movesOnly || moveCrashOnly || undoCrashOnly) {
    const pathFromFixture = path.relative(await fs.realpath(fixture), await fs.realpath(workspace));
    assert.ok(pathFromFixture && pathFromFixture !== '..' && !pathFromFixture.startsWith('..' + path.sep) &&
      !path.isAbsolute(pathFromFixture), 'Batch verification must use the isolated fixture workspace');
    report.asarSha256 = crypto.createHash('sha256').update(await fs.readFile(path.join(path.dirname(executable), 'resources/app.asar'))).digest('hex');
  }
  if (moveCrashOnly) return verifyMoveCrash();
  if (undoCrashOnly) return verifyUndoCrash();
  if (movesOnly) return verifyMoves();
  if (process.env.SCODEX_FILE_CHANGES_SCOPE === 'boundary') {
    const original = '用户原有内容\nsecond line\n', targetFile = path.join(workspace, 'nested/deep/original.txt');
    await fs.mkdir(path.dirname(targetFile), { recursive: true }); await fs.writeFile(targetFile, original);
    const result = await submit(deleteFolderPrompt);
    await assert.rejects(() => fs.stat(path.join(workspace, 'nested')), { code: 'ENOENT' });
    const details = await cdp.evaluate('window.scodex.taskChangeDetails(' + json(result.message.fileChanges.id) + ',' + json(result.chat.id) + ')');
    assert.equal(details.files.length, 1); assert.equal(details.files[0].path, 'nested/deep/original.txt'); assert.equal(details.files[0].removed, 2); assert.equal(details.warning, '');
    report.checks.push({ name: 'real-command-captures-deleted-directory-file', status: 'passed', file: details.files[0].path });
    await cdp.evaluate('window.scodex.openWorkspaceWindow("chat",' + json(result.chat.id) + ')');
    const page = await wait(async () => (await fetch('http://127.0.0.1:' + debugPort + '/json/list').then(r => r.json())).find(t => t.type === 'page' && t.url.includes('workspaceWindow=chat')), 'Detached chat ready');
    detachedWs = new WebSocket(page.webSocketDebuggerUrl); await new Promise((resolve, reject) => { detachedWs.addEventListener('open', resolve, { once: true }); detachedWs.addEventListener('error', reject, { once: true }); });
    const detached = connect(detachedWs); detachedWs.addEventListener('message', ({ data }) => { const e = JSON.parse(data); if (e.method === 'Page.javascriptDialogOpening') detached.command('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); }); await detached.command('Page.enable');
    await wait(() => detached.evaluate('document.querySelector(".task-changes-heading")?.textContent.includes("已编辑 original.txt")'), 'Detached card loaded through snapshot');
    assert.equal(await detached.evaluate('Boolean(document.querySelector(".task-change-files"))'), false);
    assert.equal(await detached.evaluate('document.querySelectorAll(".conversation-versions,.conversation-version-card").length'), 0);
    await detached.evaluate('document.querySelector(".task-changes-view").click()');
    await wait(() => detached.evaluate('document.querySelector(".task-change-diff")?.textContent.includes("-用户原有内容")'), 'Real diff in detached chat');
    report.checks.push({ name: 'detached-window-displays-real-diff-without-version-card', status: 'passed' });
    await detached.evaluate('document.querySelector(".task-changes-actions button:first-child").click()');
    await wait(() => detached.evaluate('document.querySelector(".task-changes-heading")?.textContent.includes("已撤销")'), 'Undo from detached action bridge');
    assert.equal(await fs.readFile(targetFile, 'utf8'), original);
    assert.equal((await cdp.evaluate('window.scodex.taskChangeDetails(' + json(result.message.fileChanges.id) + ',' + json(result.chat.id) + ')')).undone, true);
    report.checks.push({ name: 'detached-undo-restores-deleted-parent-and-exact-file', status: 'passed' });
    const shot = await detached.command('Page.captureScreenshot', { format: 'png' }); await fs.writeFile(path.join(output, 'task-file-changes-detached.png'), Buffer.from(shot.data, 'base64'));
    report.screenshot = path.join(output, 'task-file-changes-detached.png'); report.status = 'passed'; return;
  }
  await fs.writeFile(path.join(workspace, 'task.txt'), 'keep\nold\n'); await fs.writeFile(path.join(workspace, 'deleted.txt'), 'delete me\n');
  const result = await submit(changePrompt); const selector = '[data-message-id=' + json(result.message.id) + ']'; await wait(() => cdp.evaluate('document.querySelector(' + json(selector + ' .task-changes-heading') + ')?.textContent.includes("已编辑 4 个文件")'), 'Actual file summary');
  const details = await cdp.evaluate('window.scodex.taskChangeDetails(' + json(result.message.fileChanges.id) + ',' + json(result.chat.id) + ')'); assert.equal(details.files.length, 4); assert.equal(details.files.reduce((n, f) => n + f.added, 0), 5); assert.equal(details.files.reduce((n, f) => n + f.removed, 0), 2); assert.equal(details.warning, ''); assert.match(details.files.find(f => f.path === 'task.txt').diff, /-old/); assert.match(details.files.find(f => f.path === 'task.txt').diff, /[+]done/); assert.equal(await fs.readFile(path.join(workspace, 'task.txt'), 'utf8'), 'keep\ndone\nextra\n');
  assert.equal(await cdp.evaluate('document.querySelectorAll(".conversation-versions,.conversation-version-card").length'), 0);
  assert.equal(await cdp.evaluate('document.querySelector(' + json(selector) + ').querySelectorAll(".task-change-file").length'), 3);
  await click(selector + ' .task-changes-more');
  assert.equal(await cdp.evaluate('document.querySelector(' + json(selector) + ').querySelectorAll(".task-change-file").length'), 4);
  await click(selector + ' .task-changes-view');
  const diff = selector + ' .task-change-diff[aria-label="task.txt 文件差异"]';
  await wait(() => cdp.evaluate('document.querySelector(' + json(diff) + ')?.textContent.includes("-old")'), 'Current task file diff rendered');
  if (multiFileOnly) {
    const observed = details.files.map(file => file.path).sort();
    assert.deepEqual(observed, ['command.txt', 'created.txt', 'deleted.txt', 'task.txt']);
    assert.equal(await fs.readFile(path.join(workspace, 'created.txt'), 'utf8'), 'created\nsecond\n');
    assert.match(await fs.readFile(path.join(workspace, 'command.txt'), 'utf8'), /^command\r?\n$/);
    await assert.rejects(fs.stat(path.join(workspace, 'deleted.txt')), { code: 'ENOENT' });
    assert.deepEqual(result.message.operations.filter(item => item.name === 'read_file' && item.status === 'succeeded')
      .slice(-3).map(item => path.basename(item.path)), ['task.txt', 'created.txt', 'command.txt']);
    report.checks.push({ name: 'real-tools-four-files-and-post-write-verification', status: 'passed', files: observed });
  } else {
    const layout = await cdp.evaluate('(()=>{const m=document.querySelector(' + json(selector) + '),card=m.querySelector(".task-file-changes"),actions=m.querySelector(".message-actions");return {cardTop:card.getBoundingClientRect().top,actionsTop:actions.getBoundingClientRect().top,buttons:[...actions.querySelectorAll("button")].map(b=>b.getAttribute("aria-label"))}})()');
    assert.ok(layout.actionsTop > layout.cardTop);
    assert.ok(layout.buttons.includes('复制回答'));
    assert.ok(layout.buttons.includes('从此回答分支到新聊天'));
    report.checks.push({ name: 'real-tools-four-file-summary-diff-and-actions-below', status: 'passed', stats: { added: 5, removed: 2 }, files: details.files.map(f => f.path), layout });
  }
  if (!multiFileOnly) {
    await cdp.evaluate('window.__copiedText=null; Object.defineProperty(navigator.clipboard,"writeText",{configurable:true,value:async text=>{window.__copiedText=text;}})');
    await click(selector + ' [aria-label=复制回答]');
    assert.equal(await cdp.evaluate('window.__copiedText'), result.message.content);
    report.checks.push({ name: 'copy-answer-uses-answer-text', status: 'passed', limitation: 'Clipboard handler was captured; native clipboard contents unchanged.' });
  }
  await cdp.evaluate('location.reload()'); await wait(() => cdp.evaluate('Boolean(document.querySelector(".task-file-changes"))'), 'Persisted card after reload'); const persisted = JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8')); assert.equal(persisted.conversations.find(c => c.id === result.chat.id).messages.at(-1).fileChanges.id, result.message.fileChanges.id); assert.equal((await fs.readFile(path.join(profile, 'task-file-changes', result.message.fileChanges.id + '.bin'))).includes(Buffer.from('keep')), false);
  await click(selector + ' .task-changes-actions button:first-child'); await wait(() => cdp.evaluate('document.querySelector(' + json(selector + ' .task-changes-heading') + ')?.textContent.includes("已撤销")'), 'Actual undo'); assert.equal(await fs.readFile(path.join(workspace, 'task.txt'), 'utf8'), 'keep\nold\n'); assert.equal(await fs.readFile(path.join(workspace, 'deleted.txt'), 'utf8'), 'delete me\n'); for (const f of ['created.txt', 'command.txt']) await assert.rejects(() => fs.stat(path.join(workspace, f)), { code: 'ENOENT' }); report.checks.push({ name: 'encrypted-record-persistence-and-real-undo', status: 'passed' });
  const conflict = await submit(conflictPrompt); await fs.writeFile(path.join(workspace, 'conflict.txt'), 'later user content'); const conflictSelector = '[data-message-id=' + json(conflict.message.id) + ']'; await click(conflictSelector + ' .task-changes-actions button:first-child'); await wait(() => cdp.evaluate('document.querySelector(' + json(conflictSelector + ' [role=alert]') + ')?.textContent.includes("后续修改")'), 'Undo conflict visible'); assert.equal(await fs.readFile(path.join(workspace, 'conflict.txt'), 'utf8'), 'later user content'); report.checks.push({ name: 'later-user-edit-blocks-undo', status: 'passed' });
  if (multiFileOnly) { report.status = 'passed'; return; }
  const plain = await submit('NO-CHANGE'); assert.equal(plain.message.fileChanges, undefined); report.checks.push({ name: 'plain-answer-has-no-file-card', status: 'passed' });
  await click(selector + ' .answer-extra-actions summary'); await click(selector + ' [aria-label=从此回答分支到新聊天]'); const branch = await wait(async () => { const s = await state(); return s.library.conversations.find(c => c.id === s.library.activeId && c.parentId === result.chat.id); }, 'Branch at completion answer'); assert.equal(branch.messages.at(-1).content, result.message.content); assert.equal(branch.messages.at(-1).fileChanges, undefined); report.checks.push({ name: 'branch-creates-prefix-without-replaying-file-edits', status: 'passed' });
  await click('[data-chat-id=' + json(result.chat.id) + ']'); await cdp.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); if (await cdp.evaluate('Boolean(document.querySelector(".app-shell.has-browser"))')) await click('button[aria-label=收起标签工作台]'); const mobile = await cdp.evaluate('({width:innerWidth,scrollWidth:document.documentElement.scrollWidth,cards:[...document.querySelectorAll(".task-file-changes")].map(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,width:r.width}})})'); report.mobile = mobile; assert.equal(mobile.width, 390); assert.ok(mobile.scrollWidth <= 390); assert.ok(mobile.cards.every(r => r.width > 0 && r.left >= 0 && r.right <= 390)); report.checks.push({ name: 'narrow-viewport-cards-fit', status: 'passed', mobile });
  await cdp.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }); await cdp.evaluate('document.querySelector(' + json(selector) + ').scrollIntoView({block: "center"})'); const screenshot = await cdp.command('Page.captureScreenshot', { format: 'png' }); await fs.writeFile(path.join(output, 'task-file-changes.png'), Buffer.from(screenshot.data, 'base64')); report.screenshot = path.join(output, 'task-file-changes.png'); report.status = 'passed';
}
main().catch(error => { report.status = 'failed'; report.error = error.stack; console.error(error.stack); process.exitCode = 1; }).finally(async () => { try { await stop(); } catch (error) { report.cleanupError = error.stack; process.exitCode = 1; } if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } report.exitCode = child?.exitCode; if (ownedDiffFixture && !report.cleanupError) { const resolved = await fs.realpath(fixture); const expected = path.join(await fs.realpath(output), path.basename(fixture)); assert.equal(resolved, expected); await fs.rm(resolved, { recursive: true }); assert.equal(await fs.stat(resolved).then(() => true, error => error.code !== 'ENOENT'), false); report.fixtureRemoved = true; } await fs.mkdir(output, { recursive: true }); await fs.writeFile(path.join(output, 'task-file-changes-ui.json'), json(report, null, 2)); console.log(json({ status: report.status, checks: report.checks.length, report: path.join(output, 'task-file-changes-ui.json') })); });
