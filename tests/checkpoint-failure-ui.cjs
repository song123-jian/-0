'use strict';

// Real packaged Electron/Windows SafeStorage. Only the provider and the file
// workload are synthetic; a Windows share lock prevents checkpoint replacement.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');
const { hashFile, identifyPackagedElectron } = require('./packaged-electron-evidence.cjs');

const [exe, out, version] = process.argv.slice(2);
assert.ok(process.platform === 'win32' && exe && out && version, 'Expected Windows packaged EXE, new report.json and version');
const executable = path.resolve(exe), reportPath = path.resolve(out);
const report = { id: 'T16', executable, version, provider: 'isolated loopback', runtimes: [], requests: [] };
const json = JSON.stringify, token = randomUUID();
const text = '请执行 PowerShell 命令为 effect.txt 追加一行，随后回读文件核验。已执行的写入不得再次执行。';
const expected = 'original\nperformed-once\n';
const final = '只读回读确认已写入一次，没有重放。';
let root, profile, workspace, app, locker, gate, server, checkpoint, checkpointHash, resumed = false, replyId;
const serverErrors = [];
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: json(args) } });
const baseline = call('baseline-read', 'read_file', { path: 'effect.txt' });
const verify = call('read-after-reopen', 'read_file', { path: 'effect.txt' });
const command = "$ErrorActionPreference='Stop'; [IO.File]::WriteAllText('tool-ready','ready'); $end=[DateTime]::UtcNow.AddSeconds(22); while (!(Test-Path -LiteralPath 'allow-effect')) { if ([DateTime]::UtcNow -gt $end) { throw 'Test gate was not released' }; Start-Sleep -Milliseconds 40 }; [IO.File]::AppendAllText([IO.Path]::GetFullPath('effect.txt'), 'performed-once' + [char]10, [Text.UTF8Encoding]::new($false))";
const effect = call('initial-effect', 'run_command', { command, cwd: '.', timeout_ms: 26000 });
const repeat = { ...effect, id: 'repeat-effect' };
const writeJson = (p, data) => fs.writeFile(p, json(data, null, 2) + '\n', { flag: 'wx' });
const contents = () => fs.readFile(path.join(workspace, 'effect.txt'), 'utf8');
const matchingTool = (messages, id) => {
  const row = messages.find(item => item.role === 'tool' && item.tool_call_id === id);
  return row && JSON.parse(row.content);
};

function reply(res, msg) {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(json({ choices: [{ message: { role: 'assistant', ...msg } }] }));
}

async function provider(req, res) {
  try {
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(req.headers.authorization, 'Bearer ' + token);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { messages, tools } = JSON.parse(Buffer.concat(chunks));
    assert.ok(messages.some(item => item.role === 'user' && item.content === text));
    assert.ok(tools.some(tool => tool.function.name === 'read_file'));
    const packet = { phase: resumed ? 'resumed' : 'initial', toolIds: messages.filter(item => item.role === 'tool').map(item => item.tool_call_id) };
    report.requests.push(packet);
    const index = report.requests.length;
    if (!resumed && index === 1) return reply(res, { tool_calls: [baseline, effect] });
    if (!resumed && index === 2) {
      assert.equal(matchingTool(messages, effect.id)?.ok, true);
      assert.equal(await contents(), expected);
      assert.equal(await hashFile(checkpoint), checkpointHash, 'Successful operation must not update locked checkpoint');
      report.effectExecutedBeforeDisconnect = true;
      res.destroy();
      return;
    }
    assert.ok(resumed && index >= 3 && index <= 5, `Unexpected request ${index}`);
    const unknown = matchingTool(messages, effect.id);
    assert.equal(unknown?.outcome_unknown, true, 'The saved pending effect must be disclosed as unknown');
    assert.equal(unknown.ok, false);
    assert.equal(await contents(), expected, 'The disk effect must occur exactly once');
    if (index === 3) {
      packet.originalResult = 'outcome_unknown';
      return reply(res, { tool_calls: [verify] });
    }
    const read = matchingTool(messages, verify.id);
    assert.equal(read?.ok, true);
    assert.match(read.content, /performed-once/);
    report.readAfterReopen = true;
    if (index === 4) return reply(res, { tool_calls: [repeat] });
    const blocked = matchingTool(messages, repeat.id);
    assert.equal(blocked?.ok, false);
    assert.equal(blocked.outcome_unknown, true);
    assert.equal(blocked.loop_replay_blocked, true);
    report.repeatBlocked = true;
    reply(res, { content: final });
  } catch (error) {
    serverErrors.push(error.stack || String(error));
    if (!res.headersSent) res.writeHead(400);
    res.end();
  }
}

async function socketFor(url) {
  const socket = new WebSocket(url);
  try {
    await Promise.race([once(socket, 'open'), once(socket, 'error').then(() => { throw Error('Renderer CDP socket failed'); }),
      once(AbortSignal.timeout(5000), 'abort').then(() => { throw Error('Renderer CDP socket timed out'); })]);
    return socket;
  } catch (error) { socket.close(); throw error; }
}

async function start() {
  const port = await freePort();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(systemroot|windir|comspec|systemdrive|path|pathext|tmp|temp|userprofile|appdata|localappdata)$/i.test(key)));
  Object.assign(env, { CODEX_HOME: path.join(root, 'home'), SCODEX_HOME: path.join(root, 'home'), SCODEX_REFERENCE_HOME: path.join(root, 'reference'),
    SCODEX_REFERENCE_AGENTS_HOME: path.join(root, 'agents'), NO_PROXY: '127.0.0.1' });
  const child = spawn(executable, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, `--scodex-profile=${profile}`, '--disable-gpu'],
    { cwd: path.dirname(executable), env, windowsHide: true, stdio: 'ignore' });
  app = { child };
  child.on('error', error => { app.spawnError = error; });
  const target = await wait(async () => (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2500) }).then(r => r.json()))
    .find(target => target.type === 'page' && target.url.includes('index.html')), 'Isolated packaged renderer', 45000);
  app.socket = await socketFor(target.webSocketDebuggerUrl);
  const page = app.page = connect(app.socket);
  await wait(() => page.evaluate('Boolean(window.scodex && document.querySelector(".app-shell"))'), 'Workbench ready');
  assert.equal(await page.evaluate('window.scodex.getAppState().then(s => s.version)'), version);
  const runtime = await identifyPackagedElectron(port, child, executable, profile);
  if (report.runtimes.length) assert.equal(runtime.asarSha256, report.runtimes[0].asarSha256);
  report.runtimes.push(runtime);
  return page;
}

async function close() {
  if (!app) return;
  const { child, socket, page, spawnError } = app;
  try {
    if (page && child.exitCode === null && child.signalCode === null) {
      await page.evaluate('void window.scodex.quitApp().catch(() => {})').catch(() => {});
      await wait(() => child.exitCode !== null || child.signalCode !== null, 'Isolated app quit', 15000);
    }
    if (spawnError) throw spawnError;
    assert.equal(child.exitCode, 0, 'Test app must exit normally');
    report.runtimes.at(-1).exitCode = child.exitCode;
    app = null;
  } finally { socket?.close(); }
}

async function lockCheckpoint() {
  const directory = path.join(profile, 'task-continuations');
  const bins = (await fs.readdir(directory)).filter(name => /^[a-f0-9-]{36}\.bin$/i.test(name));
  assert.equal(bins.length, 1, 'Expected exactly one task checkpoint');
  checkpoint = path.join(directory, bins[0]);
  replyId = bins[0].slice(0, -4);
  checkpointHash = await hashFile(checkpoint);
  const script = "$ErrorActionPreference='Stop'; $f=[IO.File]::Open($env:SCODEX_TEST_LOCK_PATH,'Open','Read','Read'); try {[Console]::WriteLine('locked'); [void][Console]::ReadLine()} finally {$f.Dispose()}";
  const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  locker = spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true,
    env: { ...process.env, SCODEX_TEST_LOCK_PATH: checkpoint }, stdio: ['pipe', 'pipe', 'pipe'] });
  locker.stderr.resume();
  const [ready] = await Promise.race([once(locker.stdout, 'data'), once(locker, 'exit').then(() => { throw Error('Lock helper exited before lock'); }),
    once(AbortSignal.timeout(5000), 'abort').then(() => { throw Error('Checkpoint share lock timed out'); })]);
  assert.match(ready.toString(), /locked/);
  report.checkpointId = replyId;
  report.pendingCheckpointSha256 = checkpointHash;
}

async function unlock() {
  if (!locker || locker.exitCode !== null || locker.signalCode !== null) return;
  const exited = once(locker, 'exit');
  locker.stdin.end('\n');
  assert.deepEqual(await exited, [0, null]);
  report.lockReleased = true;
}

async function observe(page, send = false) {
  await page.evaluate(`window.__checkpointEvents = []; window.scodex.onChatEvent(event => {
    if (['notice','error','complete','cancelled'].includes(event.type)) window.__checkpointEvents.push({type:event.type, requestId:event.requestId, message:event.message});
  });`);
  const selector = send ? '[aria-label="发送消息"]' : '[aria-label="接续已停止的任务"]';
  if (send) await page.evaluate(`(() => { const el=document.querySelector('textarea[aria-label="输入工作内容"]');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${json(text)}); el.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  await wait(() => page.evaluate(`(() => { const el=document.querySelector(${json(selector)}); if(!el||el.disabled)return false;el.click();return true;})()`), 'Click ' + selector);
}

async function main() {
  const tmp = await fs.realpath(os.tmpdir());
  root = await fs.mkdtemp(path.join(tmp, 'scodex-checkpoint-ui-'));
  profile = path.join(root, 'profile'); workspace = path.join(root, 'workspace'); gate = path.join(workspace, 'allow-effect');
  report.fixture = root;
  await Promise.all(['profile', 'workspace', 'home', 'reference', 'agents'].map(name => fs.mkdir(path.join(root, name))));
  await fs.writeFile(path.join(workspace, 'effect.txt'), 'original\n', { flag: 'wx' });
  await writeJson(path.join(profile, 'settings.json'), { workspaceRoot: workspace, projects: [{ id: 'checkpoint', name: '断点验收', path: workspace }],
    activeProjectId: 'checkpoint', preferences: { contextAccess: 'full', trayEnabled: false, closeConfirmation: 'never', notifyOnIssues: false } });
  const now = new Date().toISOString();
  await writeJson(path.join(profile, 'conversations.json'), { version: 2, activeId: 'checkpoint-chat', conversations: [
    { id: 'checkpoint-chat', title: '断点验收', projectId: 'checkpoint', messages: [], createdAt: now, updatedAt: now }] });
  await writeJson(path.join(root, 'home', 'codex-settings.json'), { sandboxMode: 'danger-full-access', approvalPolicy: 'never',
    networkAccess: true, networkDomains: ['127.0.0.1'], workspaceDependencies: false });
  server = http.createServer(provider); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  let page = await start();
  const origin = await page.evaluate('performance.timeOrigin');
  await page.evaluate('window.scodex.saveModelConnection(' + json({ name: '断点验收', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    apiKey: token, model: 'checkpoint-fixture', models: ['checkpoint-fixture'], toolProtocol: 'native', retryLimit: 0,
    ...Object.fromEntries(MODEL_MODES.map(mode => [modeField(mode.id, 'routeEnabled'), mode.id === 'main'])) }) + ')');
  await page.command('Page.reload');
  await wait(() => page.evaluate(`performance.timeOrigin!==${origin} && Boolean(document.querySelector('.app-shell'))`), 'Reload connection');
  await observe(page, true);
  await wait(() => fs.access(path.join(workspace, 'tool-ready')).then(() => true), 'Tool entered the gate after the paired checkpoint', 22000);
  assert.equal(await contents(), 'original\n');
  await lockCheckpoint();
  await fs.writeFile(gate, 'release', { flag: 'wx' });
  await wait(() => page.evaluate('window.__checkpointEvents.some(e=>e.type==="error") && !document.querySelector(\'[aria-label="停止生成"]\')'), 'Initial run interrupted', 30000);
  assert.equal(await contents(), expected);
  assert.equal(await hashFile(checkpoint), checkpointHash);
  report.saveFailureNotice = await page.evaluate('window.__checkpointEvents.find(e=>e.type==="notice" && /续接断点未能保存/.test(e.message))?.message');
  assert.match(report.saveFailureNotice, /续接断点未能保存/);
  const historyFile = path.join(profile, 'conversations.json');
  const chat = async () => JSON.parse(await fs.readFile(historyFile, 'utf8')).conversations.find(item => item.id === 'checkpoint-chat');
  const interrupted = await wait(async () => { const answer = (await chat()).messages.at(-1); return answer?.id === replyId && answer.finishedAt && answer; }, 'Saved interrupted task');
  assert.equal(interrupted.resumable, true);
  assert.equal(report.requests.length, 2);
  await close();
  assert.equal(await hashFile(checkpoint), checkpointHash);
  await unlock();
  resumed = true;
  page = await start();
  assert.equal(report.requests.length, 2, 'Restart must not resend on its own');
  await observe(page);
  const completed = await wait(async () => { const answer = (await chat()).messages.at(-1); return answer?.finishedAt && answer.content.includes(final) && answer; }, 'Resumed task finishes with actual readback', 35000);
  assert.equal(completed.id, replyId);
  assert.equal((await chat()).messages.length, 2);
  assert.equal(await contents(), expected);
  assert.equal(report.requests.length, 5);
  assert.deepEqual(serverErrors, []);
  assert.ok(report.repeatBlocked && report.readAfterReopen);
  report.appendCount = 1;
  await close();
  report.status = 'passed';
  console.log('PASS T16: encrypted checkpoint stayed pending, real restart read and blocked repeat, one append');
}

(async () => {
  await fs.stat(reportPath).then(() => { throw Error('Report must not exist'); }, error => { if (error.code !== 'ENOENT') throw error; });
  report.executableSha256 = await hashFile(executable);
  try { await main(); }
  catch (error) { report.status = 'failed'; report.error = error.stack; console.error(error); process.exitCode = 1; }
  finally {
    try { await close(); } catch (error) { report.cleanupError = error.message; process.exitCode = 1; }
    try { await unlock(); } catch (error) { report.lockError = error.message; process.exitCode = 1; }
    if (server?.listening) { const closed = once(server, 'close'); server.close(); server.closeAllConnections(); await closed; }
    report.serverErrors = serverErrors;
    await writeJson(reportPath, report);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
