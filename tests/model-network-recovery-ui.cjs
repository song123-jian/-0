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

const [exe, report, version, ...only] = process.argv.slice(2);
assert.ok(exe && report && version, 'Usage: node tests/model-network-recovery-ui.cjs <EXE> <report.json> <version> [scenario...]');
const executable = path.resolve(exe);
const json = JSON.stringify;
const key = randomUUID();
const draft = '本次断线产生的临时正文';
const final = '追加结果已经回读核验。';
const expectedFile = 'original\n执行一次\n';
const composer = '[aria-label="输入工作内容"]';
const assistant = '.assistant-message';
const scenarios = ['stream', 'headers', 'exhausted', 'disabled', 'cancel', 'partial-coverage'];
const architecture = process.env.SCODEX_NETWORK_ARCHITECTURE || 'current';
assert.ok(['current', 'app-server', 'decoder-only', 'encoder-decoder'].includes(architecture));
assert.ok(only.every(name => scenarios.includes(name)), 'Unknown scenario');
const rootPromise = fs.realpath(os.tmpdir());

function send(res, message) {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(json({ choices: [{ message: { role: 'assistant', ...message } }] }));
}

function call(id, name, args) {
  return { id, type: 'function', function: { name, arguments: json(args) } };
}

async function run(name, summary) {
  const root = await rootPromise;
  const partialCoverage = name === 'partial-coverage';
  const automatic = name === 'stream';
  const restart = !automatic && name !== 'cancel';
  const limit = name === 'disabled' ? 0 : automatic || name === 'exhausted' ? 5 : 1;
  const expectedBeforeResume = 2 + (['headers', 'cancel'].includes(name) ? 0 : limit);
  const fixture = await fs.mkdtemp(path.join(root, 'scodex-network-ui-'));
  const workspace = path.join(fixture, 'workspace'), profile = path.join(fixture, 'profile');
  const file = 'network-' + name + '.txt';
  const prompt = '请运行 PowerShell 命令给 ' + file + ' 追加一行，并回读核验文件内容。';
  let command = '[IO.File]::AppendAllText([IO.Path]::GetFullPath(' + "'" + file + "'" + "), '执行一次' + [char]10, [Text.UTF8Encoding]::new($false))";
  if (partialCoverage) command += "; [IO.File]::AppendAllText([IO.Path]::GetFullPath('large.txt'), 'changed')";
  const append = call('call_initial_write', 'run_command', { command, cwd: '.', timeout_ms: 10000 });
  const read = call('call_verify_read', 'read_file', { path: file });
  const errorLog = [];
  const attempts = [], routeMetrics = [];
  let availableTools;
  let recovered = false, child, page, socket, pending, draftObserved = false, passing = false;
  const server = http.createServer(async (req, res) => {
    try {
      assert.equal(req.url, '/v1/chat/completions');
      assert.equal(req.headers.authorization, 'Bearer ' + key);
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { messages, tools } = JSON.parse(Buffer.concat(chunks));
      const names = tools.map(item => item.function.name).sort();
      availableTools ??= names;
      assert.deepEqual(names, availableTools);
      assert.ok(names.includes('run_command') && names.includes('read_file'));
      assert.ok(messages.some(item => item.role === 'user' && item.content === prompt));
      if (!recovered) assert.ok(messages.every(item => typeof item.content !== 'string' || !item.content.includes(draft)));
      const results = messages.filter(item => item.role === 'tool');
      attempts.push({ toolIds: results.map(item => item.tool_call_id) });
      const order = attempts.length;
      if (order === 1) return send(res, { tool_calls: [append] });
      assert.deepEqual(results[0] && [results[0].tool_call_id, JSON.parse(results[0].content).ok], [append.id, true]);
      const original = messages.findIndex(item => item.tool_calls?.some(tool => tool.id === append.id));
      assert.ok(original >= 0);
      assert.equal(messages[original + 1].tool_call_id, append.id);
      assert.equal(await fs.readFile(path.join(workspace, file), 'utf8'), expectedFile);
      if (!recovered && (order === 2 || order <= expectedBeforeResume && (!automatic || order < expectedBeforeResume))) {
        if (name === 'headers') return res.destroy();
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const incomplete = { ...call('call_incomplete', 'run_command', {}), index: 0 };
        incomplete.function.arguments = '{"command":';
        const frame = value => res.write('data: ' + json({ choices: [{ delta: value, finish_reason: null }] }) + '\n\n');
        frame({ content: draft });
        frame({ tool_calls: [incomplete] });
        if (order > 2) return setTimeout(() => res.destroy(), 120);
        pending = res;
        return;
      }
      if (recovered && results.length === 1) return send(res, { tool_calls: [{ ...append, id: 'call_repeat_write' }] });
      if (recovered && results.at(-1).tool_call_id === 'call_repeat_write') {
        assert.equal(JSON.parse(results.at(-1).content).loop_replay_blocked, true);
      }
      if (results.at(-1).tool_call_id !== read.id) return send(res, { tool_calls: [read] });
      assert.match(JSON.parse(results.at(-1).content).content, /执行一次/);
      send(res, { content: final });
    } catch (error) {
      errorLog.push(error.message);
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
  const write = (filePath, data) => fs.writeFile(filePath, json(data), { flag: 'wx' });
  const saved = async () => (JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8'))).conversations[0];
  const click = selector => wait(() => page.evaluate('(() => { const el = document.querySelector(' + json(selector)
    + '); if (!el || el.disabled) return false; el.click(); return true; })()'), 'Click ' + selector);
  const terminal = () => wait(() => page.evaluate(`(() => {
    const terminal = window.__networkTerminal;
    if (!terminal) return false;
    const article = Array.from(document.querySelectorAll(${json(assistant)})).find(node => node.dataset.messageId === terminal.requestId);
    if (!article) return false;
    // A successful reply may have no standalone progress row in the current layout.
    if (terminal.type === 'complete') {
      return !document.querySelector('[aria-label="停止生成"]') && article.innerText.includes(${json(final)}) && 'complete';
    }
    const expected = terminal.type === 'cancelled' ? 'cancelled' : 'failed';
    return article.querySelector('.message-progress')?.dataset.state === expected && expected;
  })()`), 'Network recovery terminal state', 65000);
  async function start() {
    const port = await freePort();
    child = spawn(executable, ['--remote-debugging-port=' + port, '--scodex-profile=' + profile, '--user-data-dir=' + profile, '--disable-gpu'], {
      cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore',
      env: { ...process.env, SCODEX_HOME: path.join(fixture, 'home'), SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'),
        SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents'), NO_PROXY: '127.0.0.1' },
    });
    const target = await wait(async () => {
      const targets = await fetch('http://127.0.0.1:' + port + '/json/list').then(res => res.json());
      return targets.find(item => item.type === 'page' && item.url.includes('index.html'));
    }, 'Installed Scodex renderer');
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await once(socket, 'open');
    page = connect(socket);
    await wait(() => page.evaluate('Boolean(window.scodex && document.querySelector(".app-shell"))'), 'Renderer ready');
    assert.equal(await page.evaluate('window.scodex.getAppState().then(s => s.version)'), version);
    const runtime = await identifyPackagedElectron(port, child, executable, profile);
    if (summary.runtimes.length) assert.equal(runtime.asarSha256, summary.runtimes[0].asarSha256, 'Restart must run the same ASAR');
    summary.runtimes.push(runtime);
  }
  async function observeRoutes() {
    await page.evaluate(`window.__networkMetrics = []; window.__networkTerminal = null;
      window.scodex.onChatEvent(event => {
        if (event.type === 'request-metrics') window.__networkMetrics.push({ configuredRoute: event.configuredRoute, executionRoute: event.executionRoute });
        if (['complete', 'error', 'cancelled'].includes(event.type)) window.__networkTerminal = { type: event.type, requestId: event.requestId };
      });`);
  }
  async function verifyRoutes() {
    const metrics = await page.evaluate('window.__networkMetrics');
    assert.ok(metrics.length, 'The desktop runtime emitted request metrics');
    const executionRoute = architecture === 'current' ? 'app-server' : architecture;
    for (const item of metrics) assert.deepEqual(item, { configuredRoute: architecture, executionRoute });
    routeMetrics.push(...metrics);
  }
  async function close() {
    if (child && child.exitCode === null && child.signalCode === null && page) {
      const exited = once(child, 'exit');
      await page.evaluate('void window.scodex.quitApp().catch(()=>{})').catch(() => {});
      await wait(() => child.exitCode !== null || child.signalCode !== null, 'Quit isolated Scodex', 12000);
      assert.deepEqual(await exited, [0, null]);
    }
    socket?.close();
    page = socket = null;
  }
  try {
    await Promise.all(['workspace', 'profile', 'home', 'reference', 'agents'].map(dir => fs.mkdir(path.join(fixture, dir))));
    await fs.writeFile(path.join(workspace, file), 'original\n', { flag: 'wx' });
    if (partialCoverage) await fs.writeFile(path.join(workspace, 'large.txt'), Buffer.alloc(2 * 1024 * 1024 + 1, 97), { flag: 'wx' });
    await write(path.join(profile, 'settings.json'), { workspaceRoot: workspace, projects: [{ id: 'network', name: '网络恢复验收', path: workspace }],
      activeProjectId: 'network', preferences: { contextAccess: 'full', trayEnabled: false, closeConfirmation: 'never', notifyOnIssues: false } });
    const now = new Date().toISOString();
    await write(path.join(profile, 'conversations.json'), { version: 2, activeId: 'network-chat',
      conversations: [{ id: 'network-chat', title: '网络恢复验收', projectId: 'network', messages: [], createdAt: now, updatedAt: now }] });
    await write(path.join(fixture, 'home', 'codex-settings.json'), { sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true,
      networkDomains: ['127.0.0.1'], workspaceDependencies: false });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await start();
    const origin = await page.evaluate('performance.timeOrigin');
    const config = { name: '网络恢复验收', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', apiKey: key,
      model: 'network-fixture', models: ['network-fixture'], toolProtocol: 'native', retryLimit: limit, reconnectInitialDelaySec: 1, reconnectMaxDelaySec: 1, reconnectStrategy: 'fixed',
      ...Object.fromEntries(MODEL_MODES.map(mode => [modeField(mode.id, 'routeEnabled'), mode.id === 'main'])) };
    if (architecture !== 'current') config.modelArchitectures = { main: { type: architecture, model: config.model, baseUrl: config.baseUrl } };
    await page.evaluate('window.scodex.saveModelConnection(' + json(config) + ')');
    await page.command('Page.reload');
    await wait(() => page.evaluate('performance.timeOrigin !== ' + origin + ' && Boolean(document.querySelector(".app-shell"))'), 'Reload model connection');
    const savedRoute = await page.evaluate('window.scodex.getModelConnection().then(c=>c.modelArchitectures?.main?.type || "current")');
    assert.equal(savedRoute, architecture);
    await observeRoutes();
    await wait(() => page.evaluate('(() => { const el = document.querySelector(' + json(composer) + '); if (!el || el.disabled) return false;'
      + 'Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, ' + json(prompt) + ');'
      + 'el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()'), 'Enter fixture message');
    await click('[aria-label="发送消息"]');
    if (name !== 'headers') {
      await wait(() => pending && page.evaluate('document.querySelector(' + json(assistant) + ')?.innerText.includes(' + json(draft) + ')'), 'Visible stream content before disconnect');
      draftObserved = true;
      if (name === 'cancel') {
        await click('[aria-label="停止生成"]');
        summary.cancelAt = 'visible partial stream';
      } else pending.destroy();
    }
    const state = await terminal();
    const interrupted = await wait(async () => {
      const message = (await saved()).messages.at(-1);
      // Saved snapshots of live turns omit pending, so wait for the actual terminal timestamp.
      return message?.role === 'assistant' && message.finishedAt && message;
    }, 'Saved terminal message');
    summary.observed = { state, requests: attempts.length, draftObserved, error: interrupted.error,
      resumable: Boolean(interrupted.resumable), operations: interrupted.operations?.filter(op => op.name === 'run_command').map(op => op.status) };
    const changeDetails = message => page.evaluate('window.scodex.taskChangeDetails(' + json(message.fileChanges.id) + ', "network-chat", { summaryOnly: true })');
    if (partialCoverage) {
      const details = await changeDetails(interrupted);
      assert.match(details.warning, /记录不完整/);
      assert.match(details.warning, /large\.txt/);
      assert.deepEqual(details.files.map(item => item.path), [file]);
      summary.observed.fileChanges = details;
    }
    let resumedState = null;
    if (restart) {
      assert.equal(state, 'failed');
      assert.equal(attempts.length, expectedBeforeResume, 'Recovery must honor the safe budget');
      if (name === 'exhausted') assert.match(interrupted.error, /5\/5/);
      assert.match(interrupted.error, /响应流中断|ERR_.*(?:CLOSED|CHUNKED|RESET|EMPTY_RESPONSE)|响应流提前中断|UND_ERR_SOCKET|未自动重发/);
      assert.equal(interrupted.resumable, true);
      assert.equal(interrupted.content.includes(draft), name !== 'headers');
      const count = attempts.length;
      await verifyRoutes();
      await close();
      await start();
      await observeRoutes();
      assert.equal(attempts.length, count);
      recovered = true;
      await click('[aria-label="接续已停止的任务"]');
      resumedState = await terminal();
      if (partialCoverage) assert.equal(resumedState, 'failed');
      else assert.equal(resumedState, 'complete', await page.evaluate('document.querySelector(".message-error")?.innerText'));
      if (!partialCoverage) assert.equal(attempts.length, count + 3);
      else assert.ok(attempts.length > count, 'Partial coverage must perform a bounded continuation check');
    } else if (automatic) {
      assert.equal(state, 'complete', interrupted.error);
      assert.equal(attempts.length, expectedBeforeResume + 1);
      assert.equal(interrupted.content.includes(draft), false);
    } else {
      assert.equal(state, 'cancelled');
      assert.equal(attempts.length, 2);
    }
    const chat = await wait(async () => {
      const value = await saved();
      return (name === 'cancel' ? value.messages.at(-1)?.cancelled : value.messages.at(-1)?.content.includes(final)) && value;
    }, 'Saved recovered reply');
    assert.deepEqual(chat.messages.map(message => message.role), ['user', 'assistant']);
    const reply = chat.messages.at(-1);
    assert.equal(reply.id, interrupted.id);
    if (partialCoverage) {
      assert.equal(resumedState, 'failed');
      assert.equal(reply.turnExecution?.status, 'failed');
      assert.equal(reply.delivery?.status, 'partial');
    }
    assert.equal(reply.content.includes(draft), !automatic && name !== 'headers');
    const usage = await page.evaluate('window.scodex.getModelUsage(' + json(reply.id) + ')');
    assert.equal(usage.requests, attempts.length);
    const streams = usage.records.filter(row => row.failureStage === 'stream-interrupted');
    if (automatic || name === 'exhausted') {
      assert.equal(streams.length, automatic ? 5 : 6);
      assert.ok(streams.every(row => row.responseHeadersReceived && row.requestResult === 'incomplete' && Number.isFinite(row.lastChunkMs)));
      assert.equal(usage.records.filter(row => row.retry).length, 5);
    }
    assert.equal(reply.turnExecution.usage.requests, usage.requests);
    assert.equal(new Set(usage.records.map(row => row.callId)).size, usage.requests);
    summary.usageCalls = usage.requests;
    assert.equal(reply.operations.filter(op => op.name === 'run_command' && op.status === 'succeeded').length, 1);
    assert.deepEqual(errorLog, []);
    assert.equal(await fs.readFile(path.join(workspace, file), 'utf8'), expectedFile);
    if (partialCoverage) {
      assert.equal((await fs.stat(path.join(workspace, 'large.txt'))).size, 2 * 1024 * 1024 + 8);
      const details = await changeDetails(reply);
      assert.equal(details.coverage.complete, false);
      assert.equal(details.warning, summary.observed.fileChanges.warning);
      assert.deepEqual(details.files.map(item => item.path), [file]);
      assert.equal(await page.evaluate('Boolean(document.querySelector(".task-file-changes .task-changes-actions button:first-child:disabled"))'), true);
    }
    await verifyRoutes();
    summary.architecture = architecture;
    summary.routeMetrics = routeMetrics;
    summary.availableTools = availableTools;
    summary.attempts = attempts;
    summary.status = '成功';
    passing = true;
  } finally {
    summary.attempts = attempts;
    summary.errors = errorLog;
    try { await close(); }
    finally {
      if (server.listening) {
        const closed = once(server, 'close');
        server.close();
        server.closeAllConnections();
        await closed;
      }
      if (passing && child?.exitCode === 0) {
        const real = await fs.realpath(fixture);
        assert.equal(path.dirname(real).toLowerCase(), root.toLowerCase());
        assert.match(path.basename(real), /^scodex-network-ui-/);
        await fs.rm(real, { recursive: true });
        summary.fixtureRemoved = true;
      } else summary.fixture = fixture;
    }
  }
}

async function main() {
  const results = [];
  let executableSha256, asarSha256, failure;
  try {
    executableSha256 = await hashFile(executable);
    for (const name of only.length ? only : scenarios) {
      const summary = { name, status: '未测试（已执行，尚未通过验收）', runtimes: [] };
      results.push(summary);
      try {
        await run(name, summary);
        asarSha256 ??= summary.runtimes[0].asarSha256;
        assert.equal(summary.runtimes[0].asarSha256, asarSha256, 'Scenarios must run the same ASAR');
        console.log('PASS ' + name);
      } catch (error) {
        summary.status = '失败';
        summary.failure = error.message;
        throw error;
      }
    }
  } catch (error) {
    failure = error;
  }
  try {
    await fs.writeFile(path.resolve(report), json({ version, executable, executableSha256,
      asarSha256: asarSha256 ?? results.flatMap(result => result.runtimes)[0]?.asarSha256,
      error: failure?.message, results }, null, 2), { flag: 'wx' });
  } catch (error) {
    if (failure) throw new AggregateError([failure, error], 'Scenario failed and its report could not be written');
    throw error;
  }
  if (failure) throw failure;
}

main().catch(error => { console.error(error); process.exitCode = 1; });
