const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const release = path.resolve(__dirname, '../release/round-1.3.81/cli-v0.170.0');
const relativeExe = 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe';
const executable = path.join(release, relativeExe);
const sha256 = '8d06dc231dba649c7d48d3eecab239c452a1ac498c41dd6492a6f301b90a22ce';
const output = path.join(release, 'recovery-reconnect-verification.json');
const completionText = 'Isolated daemon recovery finished.';

async function until(name, probe, timeout = 12_000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await probe();
    if (value) return value;
    await delay(35);
  } while (Date.now() < deadline);
  throw Error(`Timed out: ${name}`);
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

async function stopListener(server) {
  if (!server.listening) return;
  const done = once(server, 'close');
  server.close();
  server.closeAllConnections?.();
  await done;
}

function sendSse(res, ...events) {
  for (const event of events) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
}

async function openClient(server, cwd, env, owned, bridges) {
  const proxy = await launch(cwd, env, owned, ['app-server', 'proxy', '--sock', server.socket]);
  const { child } = proxy;
  const messages = [];
  let transportError;
  let sequence = 0;
  const sockets = new Set();
  // The proxy relays a raw socket. Use the built-in WebSocket client for the handshake and frames.
  const bridge = net.createServer(socket => {
    sockets.add(socket);
    socket.on('error', error => { transportError ||= error; });
    socket.on('close', () => sockets.delete(socket));
    socket.pipe(child.stdin);
    child.stdout.pipe(socket);
  });
  bridge.maxConnections = 1;
  const connection = { proxy, bridge, sockets };
  bridges.add(connection);
  child.stdin.on('error', error => { transportError ||= error; });
  const port = await listen(bridge);
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  connection.ws = ws;
  ws.addEventListener('error', () => { transportError ||= Error('Control socket WebSocket handshake or transport failed'); });
  ws.addEventListener('message', ({ data }) => {
    try { messages.push(JSON.parse(data)); } catch (error) { transportError ||= error; }
  });
  await until('control socket WebSocket handshake', () => {
    if (transportError) throw transportError;
    assert.equal(child.exitCode, null, 'Control socket proxy exited during handshake');
    return ws.readyState === WebSocket.OPEN;
  });
  const send = message => ws.send(JSON.stringify(message));
  const rpc = async (method, params) => {
    const id = ++sequence;
    send({ id, method, params });
    const reply = await until(method, () => {
      if (transportError) throw transportError;
      assert.equal(ws.readyState, WebSocket.OPEN, `Proxy disconnected during ${method}`);
      return messages.find(message => message.id === id && !message.method);
    });
    assert.ok(!reply.error, `${method}: ${reply.error?.message}`);
    return reply.result;
  };
  const { codexHome, userAgent } = await rpc('initialize', {
    clientInfo: { name: 'scodex-reconnect-verification', version: '1.0.0' },
    capabilities: { experimentalApi: true },
  });
  assert.equal(path.resolve(codexHome), env.CODEX_HOME);
  assert.match(userAgent, /0\.170\.0/);
  send({ method: 'initialized' });
  return { ...connection, messages, rpc };
}

async function closeClient({ ws, proxy, bridge, sockets }) {
  for (const socket of sockets) socket.destroy();
  await until('client disconnected', () => ws.readyState === WebSocket.CLOSED, 4_000);
  await stopListener(bridge);
  await stopProcess(proxy);
}

async function launch(cwd, env, owned, args) {
  const child = spawn(executable, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = new Promise(resolve => child.once('close', resolve));
  const handle = { child, exited, errorTail: '' };
  owned.add(handle);
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { handle.errorTail = (handle.errorTail + chunk).slice(-2000); });
  await once(child, 'spawn');
  return handle;
}

async function launchServer(socket, cwd, env, owned, managed = false) {
  assert.ok(Buffer.byteLength(socket, 'utf8') < 108, 'Local control socket path must fit the OS limit');
  const args = ['app-server', '--listen', `unix://${socket}`, ...(managed ? ['--managed-daemon'] : [])];
  const handle = await launch(cwd, env, owned, args);
  handle.child.stdout.resume();
  await until('local app-server control socket', async () => {
    assert.equal(handle.child.exitCode, null, 'Candidate app-server startup');
    return fs.access(socket).then(() => true, () => false);
  });
  return { ...handle, socket };
}

async function stopProcess({ child, exited }) {
  if (child.exitCode === null && child.signalCode === null) child.kill();
  await exited;
}

async function main() {
  await assert.rejects(fs.access(output), { code: 'ENOENT' });
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(executable)) hash.update(chunk);
  assert.equal(hash.digest('hex'), sha256, 'Published executable identity');
  const root = await fs.realpath(release);
  const fixture = await fs.mkdtemp(path.join(root, 'rr-'));
  const home = path.join(fixture, 'home');
  const cwd = path.join(fixture, 'project');
  const temp = path.join(fixture, 'temp');
  const daemon = path.join(home, 'app-server-daemon');
  const snapshot = path.join(daemon, 'loaded-threads.json');
  const env = { SystemRoot: process.env.SystemRoot, CODEX_HOME: home, USERPROFILE: home, HOME: home, TEMP: temp, TMP: temp };
  const owned = new Set();
  const bridges = new Set();
  const requests = [];
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/responses') { res.writeHead(404).end(); return; }
    try {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 1_000_000) { res.writeHead(413).end(); return; }
      }
      const body = JSON.parse(raw);
      const id = `resp_${requests.length + 1}`;
      requests.push({ body, res, id });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      sendSse(res, { type: 'response.created', response: { id, object: 'response', status: 'in_progress', output: [] } });
    } catch { res.writeHead(400).end(); }
  });
  let report;
  let primaryError;
  let cleanupProblem;
  let stage = 'fixture startup';
  try {
    const version = execFileSync(executable, ['--version'], { windowsHide: true, timeout: 10_000 }).toString().trim();
    assert.equal(version, 'codex-cli 0.170.0');
    const port = await listen(server);
    await Promise.all([fs.mkdir(daemon, { recursive: true }), fs.mkdir(cwd), fs.mkdir(temp)]);
    await fs.writeFile(path.join(home, 'config.toml'), [
      'model = "gpt-5.5"', 'model_provider = "fixture"', 'model_reasoning_effort = "low"',
      'approval_policy = "never"', 'sandbox_mode = "read-only"', 'project_doc_max_bytes = 0', 'web_search = "disabled"',
      '[model_providers.fixture]', 'name = "Loopback verification"', `base_url = "http://127.0.0.1:${port}/v1"`,
      'wire_api = "responses"', 'request_max_retries = 0', 'stream_max_retries = 0', '',
    ].join('\n'));
    const original = await launchServer(path.join(fixture, 'seed', 'rpc.sock'), cwd, env, owned);
    stage = 'original paginated turn';
    const seed = await openClient(original, cwd, env, owned, bridges);
    const started = await seed.rpc('thread/start', { cwd, historyMode: 'paginated', runtimeWorkspaceRoots: [cwd] });
    const threadId = started.thread.id;
    const { turn: { id: originalTurnId } } = await seed.rpc('turn/start', {
      threadId, input: [{ type: 'text', text: 'Finish the isolated verification.', text_elements: [] }],
    });
    await until('interrupted turn reached the fixture API', () => requests[0]);
    const originalRead = await seed.rpc('thread/read', { threadId, includeTurns: true });
    assert.equal(originalRead.thread.turns.at(-1)?.id, originalTurnId);
    stage = 'isolated snapshot handoff';
    await closeClient(seed);
    await stopProcess(original);
    assert.deepEqual(started.runtimeWorkspaceRoots.map(root => path.resolve(root)), [cwd]);
    const localEnvironment = { environmentId: 'local', cwd: started.cwd, runtimeWorkspaceRoots: started.runtimeWorkspaceRoots };
    await fs.writeFile(snapshot, JSON.stringify([threadId, `codex-interrupted-v1:${JSON.stringify({
      interrupted: { [threadId]: { turn_id: originalTurnId, local_environment: localEnvironment } },
    })}`]), { flag: 'wx' });

    const recovering = await launchServer(path.join(fixture, 'recover', 'rpc.sock'), cwd, env, owned, true);
    stage = 'daemon recovery';
    await until('managed daemon consumed its recovery snapshot', () => fs.access(snapshot).then(() => false, error => {
      if (error.code === 'ENOENT') return true;
      throw error;
    }));
    const recoveryResponse = await until('managed daemon continuation reached the fixture API', () => requests[1]);
    const recoveryRequest = recoveryResponse.body;
    assert.match(JSON.stringify(recoveryRequest.input), /server restarted and interrupted the previous turn/i);
    await assert.rejects(fs.access(snapshot), { code: 'ENOENT' });
    const first = await openClient(recovering, cwd, env, owned, bridges);
    stage = 'active recovery turn';
    const active = await first.rpc('thread/resume', { threadId });
    assert.equal(active.thread.id, threadId);
    assert.equal(active.reasoningEffort, 'low');
    const running = active.thread.turns.at(-1);
    assert.ok(running?.id && running.id !== originalTurnId);
    assert.equal(running.status, 'inProgress');
    const unsubscribe = await first.rpc('thread/unsubscribe', { threadId });
    assert.equal(unsubscribe.status, 'unsubscribed');
    await closeClient(first);

    const second = await openClient(recovering, cwd, env, owned, bridges);
    stage = 'reconnected client';
    const resumed = await second.rpc('thread/resume', { threadId, config: { model_reasoning_effort: 'medium' } });
    assert.equal(resumed.thread.id, threadId);
    assert.equal(path.resolve(resumed.thread.cwd), cwd);
    assert.equal(resumed.thread.turns.at(-1)?.id, running.id);
    assert.equal(resumed.thread.turns.at(-1)?.status, 'inProgress');
    assert.equal(resumed.reasoningEffort, active.reasoningEffort);
    const { id, res } = recoveryResponse;
    const item = { id: 'msg_recovered', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: completionText, annotations: [] }] };
    sendSse(res, { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id, object: 'response', status: 'completed', output: [item] } });
    res.end();
    const completion = await until('completion notification delivered to the new client', () => second.messages.find(event =>
      event.method === 'turn/completed' && event.params.threadId === threadId && event.params.turn.id === running.id));
    assert.equal(completion.params.turn.status, 'completed');
    assert.equal(second.messages.filter(event => event.method === 'turn/completed' && event.params.threadId === threadId).length, 1);
    assert.equal(requests.length, 2, 'One original request and one recovery request');
    const completed = await second.rpc('thread/read', { threadId, includeTurns: true });
    assert.deepEqual(completed.thread.turns.map(({ id, status }) => [id, status]), [[originalTurnId, 'interrupted'], [running.id, 'completed']]);
    assert.match(JSON.stringify(completed.thread.turns.at(-1)?.items), /Isolated daemon recovery finished\./);
    await closeClient(second);
    await stopProcess(recovering);
    stage = 'readback in a fresh app server';
    const reader = await launchServer(path.join(fixture, 'read', 'rpc.sock'), cwd, env, owned);
    const fresh = await openClient(reader, cwd, env, owned, bridges);
    const persisted = await fresh.rpc('thread/read', { threadId, includeTurns: true });
    assert.deepEqual(persisted.thread.turns.map(({ id, status }) => [id, status]), [[originalTurnId, 'interrupted'], [running.id, 'completed']]);
    assert.match(JSON.stringify(persisted.thread.turns.at(-1)?.items), /Isolated daemon recovery finished\./);
    await closeClient(fresh);
    report = { status: '成功', version, sha256, executable: relativeExe, upstreamPullRequest: 61014,
      scenario: 'An already-published recovery turn survives unsubscribe, proxy disconnect, and resume with an override.',
      environment: 'Windows x64 candidate, isolated CODEX_HOME, WebSocket over the candidate control socket proxy, seeded daemon handoff from an interrupted paginated turn, loopback SSE in place of the model.',
      expected: 'Same thread and recovery-turn ID, one completion, no repeated model request, and matching persisted history.',
      observed: { threadId, originalTurnId, recoveryTurnId: running.id, originalStatus: 'interrupted', recoveryStatus: 'completed',
        requestedReasoningEffort: 'medium', effectiveReasoningEffort: resumed.reasoningEffort,
        completionEventsOnReconnectedClient: 1, totalModelRequests: requests.length, readBackFromFreshProcess: true },
      unverified: ['The pre-publication window where the core turn is occupied but both published statuses are still idle.', 'Cloud streams, system sandbox execution, and formal entry.'],
    };
  } catch (error) {
    for (const { errorTail } of owned) if (errorTail) console.error(errorTail);
    console.error(`Verification stage: ${stage}`);
    primaryError = error;
  } finally {
    for (const { ws, bridge, sockets } of bridges) {
      ws?.close();
      for (const socket of sockets) socket.destroy();
      await stopListener(bridge);
    }
    for (const child of [...owned].reverse()) await stopProcess(child);
    await stopListener(server);
    assert.equal(await fs.realpath(fixture), fixture);
    assert.equal(path.dirname(fixture), root);
    try {
      await fs.rm(fixture, { recursive: true, force: false });
      await assert.rejects(fs.access(fixture), { code: 'ENOENT' });
    } catch (error) { cleanupProblem = error; console.error('Fixture cleanup:', error.message); }
  }
  if (primaryError) throw primaryError;
  report.cleanup = { fixtureRemoved: !cleanupProblem, loopbackClosed: true, cliProcessesExited: true,
    ...(cleanupProblem ? { retainedFixture: fixture } : {}) };
  await fs.writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(report));
}

module.exports = { launch, openClient, stopProcess, stopListener, listen, sendSse, until };

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
