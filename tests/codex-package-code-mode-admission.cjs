const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const http2 = require('node:http2');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const toml = require('@iarna/toml');
const { listen, sendSse, stopListener } = require('./codex-package-recovery-reconnect.cjs');

const release = path.resolve(__dirname, '../release/round-1.3.81/cli-v0.170.0');
const bin = path.join(release, 'package/vendor/x86_64-pc-windows-msvc/bin');
const executable = path.join(bin, 'codex.exe');
const hostExecutable = path.join(bin, 'codex-code-mode-host.exe');
const cliHash = '8d06dc231dba649c7d48d3eecab239c452a1ac498c41dd6492a6f301b90a22ce';
const hostHash = '4dd22666894cbad119023ed64c973105050146f59847bacb8094dfe456efbb62';
const reportPath = path.join(release, 'code-mode-admission-verification.json');
const grpcService = '/codex.code_mode.v1.CodeModeHost/';
const success = '\u6210\u529f';
const cases = [
  { name: 'transient-503', failures: 1, attempts: 2, executes: 1, contentType: 'text/html' },
  { name: 'persistent-503', failures: Infinity, attempts: 5, executes: 0, contentType: 'text/plain', error: 'Unavailable' },
  { name: 'explicit-grpc-internal', failures: Infinity, attempts: 1, executes: 0, contentType: 'text/plain', grpcStatus: '13', error: 'Internal' },
];

async function sha256(filename) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}

async function deadline(promise, label, ms = 25_000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
    })]);
  } finally { clearTimeout(timer); }
}

function start(exe, args, cwd, home) {
  const system = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(SystemRoot|windir|Path|PATHEXT|ComSpec|SYSTEMDRIVE|PROCESSOR_ARCHITECTURE)$/i.test(key)));
  const child = spawn(exe, args, {
    cwd, windowsHide: true,
    env: { ...system, CODEX_HOME: home, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: home, TMP: home, NO_PROXY: '127.0.0.1' },
  });
  const lines = createInterface({ input: child.stdout });
  const stopped = new Promise(resolve => {
    child.once('error', error => resolve({ error: error.message }));
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', data => { stderr = (stderr + data).slice(-2500); });
  child.stdin.on('error', () => {});
  return {
    child, lines,
    alive: (promise, label) => deadline(Promise.race([promise, stopped.then(result => {
      throw new Error(`${label}: process stopped ${JSON.stringify(result)}\n${stderr}`);
    })]), label),
    async stop(graceful) {
      child.stdin.end();
      const kill = () => {
        if (child.exitCode === null && child.signalCode === null) child.kill();
      };
      const timer = graceful ? setTimeout(kill, 4000) : null;
      if (!graceful) kill();
      try { return await deadline(stopped, `${path.basename(exe)} shutdown`, 8000); }
      finally { clearTimeout(timer); lines.close(); }
    },
  };
}

function rpcClient(proc) {
  let id = 0;
  const pending = new Map();
  const completions = new Map();
  const waiters = new Map();
  const send = message => proc.child.stdin.write(`${JSON.stringify(message)}\n`);
  proc.lines.on('line', line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.method === 'turn/completed') {
      const { turn } = message.params;
      completions.set(turn.id, turn);
      waiters.get(turn.id)?.(turn);
    } else if (!message.method) pending.get(message.id)?.(message);
  });
  return {
    send,
    async call(method, params) {
      const seq = ++id;
      const response = new Promise(resolve => pending.set(seq, resolve));
      send({ id: seq, method, params });
      try {
        const reply = await proc.alive(response, method);
        assert.ok(!reply.error, `${method}: ${reply.error?.message}`);
        return reply.result;
      } finally { pending.delete(seq); }
    },
    async completed(turnId) {
      if (completions.has(turnId)) return completions.get(turnId);
      try {
        return await proc.alive(new Promise(resolve => waiters.set(turnId, resolve)), 'turn/completed');
      } finally { waiters.delete(turnId); }
    },
  };
}

function proxyFor(backend, scenario, observed) {
  const server = http2.createServer();
  const sessions = new Set();
  const upstream = http2.connect(backend);
  upstream.on('error', error => { observed.error ||= error; });
  server.on('session', session => {
    sessions.add(session);
    session.once('close', () => sessions.delete(session));
  });
  server.on('stream', (client, headers) => {
    client.on('error', () => {});
    const route = headers[':path'];
    if (route === grpcService + 'OpenSession') {
      const reject = observed.opens.length < scenario.failures;
      observed.opens.push(reject ? { httpStatus: 503, grpcStatus: scenario.grpcStatus ?? null } : { forwarded: true });
      if (reject) {
        client.respond({ ':status': 503, 'content-type': scenario.contentType, ...(scenario.grpcStatus ? { 'grpc-status': scenario.grpcStatus } : {}) });
        client.resume();
        client.end(scenario.contentType === 'text/html' ? '<html>fixture upstream unavailable</html>' : 'fixture upstream unavailable');
        return;
      }
    }
    if (route === grpcService + 'Execute') observed.executes++;

    // The successful admission keeps a streaming lease open. Relay data and trailers.
    const service = upstream.request({ ...headers, ':authority': new URL(backend).host });
    let trailers = {};
    service.on('trailers', headers => { trailers = headers; });
    service.on('response', responseHeaders => {
      if (client.destroyed) return;
      client.respond(responseHeaders, { waitForTrailers: true });
      service.pipe(client);
    });
    client.on('wantTrailers', () => client.sendTrailers(trailers));
    client.once('close', () => { if (!service.closed) service.close(); });
    service.on('error', error => {
      if (client.closed) return;
      observed.error ||= error;
      client.close(http2.constants.NGHTTP2_INTERNAL_ERROR);
    });
    client.pipe(service);
  });
  return { server, async close() {
    for (const session of sessions) session.destroy();
    upstream.destroy();
    await deadline(stopListener(server), 'HTTP/2 listener shutdown', 5000);
  } };
}

function events(res, index, item) {
  const envelope = { id: `resp_${index}`, object: 'response', status: 'completed', output: [item] };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  sendSse(res,
    { type: 'response.created', response: { ...envelope, status: 'in_progress', output: [] } },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: envelope });
  res.end();
}

async function runScenario(fixture, backend, scenario) {
  const cwd = path.join(fixture, scenario.name);
  const home = path.join(cwd, 'home');
  await fs.mkdir(home, { recursive: true });
  const observed = { opens: [], executes: 0, modelRequests: 0 };
  const callId = 'call_admission';
  const proxy = proxyFor(backend, scenario, observed);
  const model = http.createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/responses') return res.writeHead(404).end();
      let bytes = '';
      for await (const chunk of req) {
        bytes += chunk;
        assert.ok(bytes.length < 2_000_000, 'fixture request size');
      }
      const body = JSON.parse(bytes);
      const index = observed.modelRequests++;
      if (index === 0) {
        assert.ok(body.tools?.some(tool => tool.type === 'custom' && tool.name === 'exec'), 'CLI advertised the Code Mode exec tool');
        events(res, index, { type: 'custom_tool_call', id: 'tool_admission', name: 'exec', call_id: callId, input: 'text(42);' });
      } else {
        assert.equal(index, 1, 'exactly one tool follow-up');
        const outputs = body.input?.filter(item => item.type === 'custom_tool_call_output' && item.call_id === callId);
        assert.equal(outputs?.length, 1, 'the model follow-up contains the actual tool result');
        observed.output = outputs[0].output;
        events(res, index, { type: 'message', id: 'msg_done', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Fixture completed.', annotations: [] }] });
      }
    } catch (error) { observed.error ||= error; if (!res.headersSent) res.writeHead(500); res.end(); }
  });
  let app;
  try {
    const [proxyPort, modelPort] = await deadline(Promise.all([listen(proxy.server), listen(model)]), 'loopback listeners');
    const catalog = path.join(home, 'models.json');
    await fs.writeFile(catalog, JSON.stringify({ models: [{
      slug: 'gpt-5.5', display_name: 'Loopback fixture', shell_type: 'shell_command', visibility: 'list',
      supported_in_api: true, priority: 0, supported_reasoning_levels: [], support_verbosity: false,
      base_instructions: 'Run only the fixture code announced by the loopback response.',
      truncation_policy: { mode: 'tokens', limit: 10000 }, context_window: 32000,
      experimental_supported_tools: [], supports_search_tool: false, use_responses_lite: false,
    }] }));
    await fs.writeFile(path.join(home, 'config.toml'), toml.stringify({
      model: 'gpt-5.5', model_provider: 'fixture', approval_policy: 'never', sandbox_mode: 'read-only',
      project_doc_max_bytes: 0, web_search: 'disabled', model_catalog_json: catalog,
      features: { code_mode: true, code_mode_host: true },
      model_providers: { fixture: { name: 'Loopback fixture', base_url: `http://127.0.0.1:${modelPort}/v1`, wire_api: 'responses', request_max_retries: 0, stream_max_retries: 0 } },
    }));
    app = start(executable, ['app-server', '--code-mode-host', `http://127.0.0.1:${proxyPort}`], cwd, home);
    const rpc = rpcClient(app);
    const initialized = await rpc.call('initialize', { clientInfo: { name: 'scodex-code-mode-admission', version: '1.0.0' }, capabilities: { experimentalApi: true } });
    assert.match(initialized.userAgent, /\b0\.170\.0\b/);
    rpc.send({ method: 'initialized' });
    const { thread } = await rpc.call('thread/start', { cwd, ephemeral: true });
    const { turn } = await rpc.call('turn/start', { threadId: thread.id, input: [{ type: 'text', text: 'Exercise the isolated Code Mode fixture.', text_elements: [] }] });
    const completed = await rpc.completed(turn.id);
    if (observed.error) throw observed.error;
    assert.equal(observed.opens.length, scenario.attempts, `${scenario.name}: admission attempts`);
    assert.equal(observed.executes, scenario.executes, `${scenario.name}: actual host Execute requests`);
    const text = typeof observed.output === 'string' ? [observed.output] : observed.output?.filter(item => item.type === 'input_text').map(item => item.text);
    if (scenario.executes) {
      assert.equal(completed.status, 'completed', JSON.stringify(completed.error));
      assert.ok(text?.some(value => value.trim() === '42'), `host returned 42, got ${JSON.stringify(observed.output)}`);
    } else {
      const diagnostic = [text?.join('\n'), completed.error?.message].filter(Boolean).join('\n');
      assert.match(diagnostic, new RegExp(`\\b${scenario.error}\\b`, 'i'), `${scenario.name}: terminal gRPC diagnostic`);
    }
    const exit = await app.stop(true);
    app = undefined;
    assert.equal(exit.code, 0, JSON.stringify(exit));
    return {
      name: scenario.name, status: success, expectedAttempts: scenario.attempts, observedAttempts: observed.opens.length,
      responses: observed.opens, hostExecutions: observed.executes, modelRequests: observed.modelRequests,
      result: observed.output ?? completed.error?.message, turnStatus: completed.status, cliExitCode: exit.code,
    };
  } finally {
    try { if (app) await app.stop(true); }
    finally { await Promise.all([proxy.close(), deadline(stopListener(model), 'model listener shutdown', 5000)]); }
  }
}

async function exists(filename) {
  return fs.stat(filename).then(() => true, error => { if (error.code !== 'ENOENT') throw error; return false; });
}

async function main() {
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, 'x64');
  assert.equal(await exists(reportPath), false, 'report already exists');
  const hashes = await Promise.all([sha256(executable), sha256(hostExecutable)]);
  assert.deepEqual(hashes, [cliHash, hostHash], 'pinned candidate binaries');
  const root = await fs.realpath(os.tmpdir());
  const fixture = await fs.mkdtemp(path.join(root, 'scodex-code-mode-admission-'));
  const checks = [];
  let host;
  let hostExit;
  try {
    host = start(hostExecutable, ['--listen', 'grpc://127.0.0.1:0'], fixture, fixture);
    const [backend] = await host.alive(once(host.lines, 'line'), 'Code Mode host loopback address');
    assert.match(backend, /^http:\/\/127\.0\.0\.1:\d+$/);
    for (const scenario of cases) {
      const result = await runScenario(fixture, backend, scenario);
      checks.push(result);
      console.log(`${scenario.name}: ${result.observedAttempts} admission request(s), ${result.hostExecutions} execution(s)`);
    }
  } finally {
    if (host) hostExit = await host.stop(false);
    const resolved = await fs.realpath(fixture);
    assert.equal(path.dirname(resolved), root);
    assert.match(path.basename(resolved), /^scodex-code-mode-admission-[A-Za-z0-9]+$/);
    await fs.rm(resolved, { recursive: true });
    assert.equal(await exists(resolved), false);
  }
  assert.equal(hostExit.signal, 'SIGTERM', JSON.stringify(hostExit));
  await fs.writeFile(reportPath, JSON.stringify({
    status: success, version: '0.170.0', executable, sha256: hashes[0], hostExecutable, hostSha256: hashes[1],
    environment: `Windows x64; Node ${process.version}; isolated CODEX_HOME and workspace per case; loopback HTTP/2 proxy and controlled Responses SSE`,
    hostShutdown: hostExit, fixtureRemoved: true, checks,
  }, null, 2) + '\n', { flag: 'wx' });
  console.log(`${success} ${checks.length}/${cases.length}: ${reportPath}`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
