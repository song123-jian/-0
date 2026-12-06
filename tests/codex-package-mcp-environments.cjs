const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const { createInterface } = require('node:readline');
const toml = require('@iarna/toml');

const release = path.resolve(__dirname, '../release/round-1.3.81/cli-v0.170.0');
const executable = path.join(release, 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe');
const sha256 = '8d06dc231dba649c7d48d3eecab239c452a1ac498c41dd6492a6f301b90a22ce';
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(SystemRoot|windir|Path|PATHEXT|ComSpec|SYSTEMDRIVE|PROCESSOR_ARCHITECTURE)$/i.test(key)));
const labels = new Map([['/alpha', 'env-a'], ['/beta', 'env-b']]);
const resourceUri = 'memo://shared';

function deadline(operation, label, ms = 18000) {
  let timer;
  return Promise.race([operation, new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error(`${label} timed out`)), ms);
  })]).finally(() => clearTimeout(timer));
}

function processAt(args, dir) {
  const child = spawn(executable, args, {
    cwd: dir, windowsHide: true,
    env: { ...env, CODEX_HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, TEMP: dir, TMP: dir, NO_PROXY: '127.0.0.1' },
  });
  const lines = createInterface({ input: child.stdout });
  const stopped = new Promise(resolve => {
    child.once('close', resolve);
    child.once('error', error => resolve(error.message));
  });
  let diagnostic = '';
  child.stderr.setEncoding('utf8').on('data', data => { diagnostic = (diagnostic + data).slice(-1200); });
  child.stdin.on('error', () => {});
  const alive = (operation, label) => deadline(Promise.race([
    operation, stopped.then(code => { throw Error(`${label}: process exited ${code}\n${diagnostic}`); }),
  ]), label);
  const stop = async graceful => {
    child.stdin.end();
    if (!graceful && child.exitCode === null && child.signalCode === null) child.kill();
    const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); }, 4000);
    try { return await deadline(stopped, 'process exit', 8000); }
    finally { clearTimeout(timer); lines.close(); }
  };
  return { child, lines, alive, stop };
}

function client(proc) {
  let sequence = 0;
  const responses = new Map();
  const notifications = [];
  let wake;
  proc.lines.on('line', line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.method === 'turn/completed') {
      notifications.push(message);
      wake?.(message);
    } else if ('id' in message && !message.method) responses.get(message.id)?.(message);
  });
  const send = value => proc.child.stdin.write(JSON.stringify(value) + '\n');
  return {
    send,
    async rpc(method, params) {
      const id = ++sequence;
      try {
        const reply = await proc.alive(new Promise(resolve => { responses.set(id, resolve); send({ id, method, params }); }), method);
        if (reply.error) throw Error(`${method}: ${reply.error.message}`);
        return reply.result;
      } finally { responses.delete(id); }
    },
    async notification(method, matches) {
      const includes = message => message.method === method && matches(message.params);
      const earlier = notifications.find(includes);
      if (earlier) return earlier.params;
      try {
        const message = await proc.alive(new Promise(resolve => { wake = event => { if (includes(event)) resolve(event); }; }), method);
        return message.params;
      } finally { wake = undefined; }
    },
  };
}

function replyEvents(response, id, items) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
  const envelope = { id, object: 'response', status: 'completed', output: items };
  const events = [
    { type: 'response.created', response: { ...envelope, status: 'in_progress', output: [] } },
    ...items.map((item, output_index) => ({ type: 'response.output_item.done', output_index, item })),
    { type: 'response.completed', response: envelope },
  ];
  response.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
}

function mcpResult(label, { method, params }) {
  const tool = { name: 'inspect_note', description: `Read the note in ${label}`, inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } };
  if (method === 'server/discover') return { resultType: 'complete', supportedVersions: ['2026-07-28'], capabilities: { tools: {}, resources: {} }, ttlMs: 0, cacheScope: 'private', _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'docs', version: '1' } } };
  if (method === 'initialize') return { protocolVersion: params.protocolVersion, capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'docs', version: '1' } };
  if (method === 'tools/list') return { tools: [tool], resultType: 'complete' };
  if (method === 'tools/call' && params.name === tool.name) return { resultType: 'complete', content: [{ type: 'text', text: `tool ${label}` }] };
  if (method === 'resources/list') return { resultType: 'complete', resources: [{ name: 'Note', uri: resourceUri }] };
  if (method === 'resources/templates/list') return { resultType: 'complete', resourceTemplates: [] };
  if (method === 'resources/read' && params.uri === resourceUri) return { resultType: 'complete', contents: [{ uri: resourceUri, text: `resource ${label}` }] };
  if (method === 'ping') return {};
  return null;
}

async function main() {
  const hash = createHash('sha256');
  for await (const data of createReadStream(executable)) hash.update(data);
  assert.equal(hash.digest('hex'), sha256, 'CLI candidate identity');
  const output = path.join(release, 'mcp-environments-verification.json');
  await assert.rejects(fs.access(output), { code: 'ENOENT' });
  const fixture = await fs.mkdtemp(path.join(release, 'mcp-environments-fixture-'));
  const seen = [];
  const requests = [];
  const owned = [];
  const checks = [];
  let fixtureProblem;
  let server;
  try {
    server = http.createServer(async (req, res) => {
      try {
        const label = labels.get(req.url);
        if (req.method !== 'POST' || (!label && req.url !== '/v1/responses')) { res.writeHead(404).end(); return; }
        let bytes = '';
        for await (const chunk of req) {
          bytes += chunk;
          if (bytes.length > 2_000_000) throw Error('Fixture input too large');
        }
        const body = JSON.parse(bytes);
        if (label) {
          seen.push({ label, method: body.method });
          if (body.id === undefined) { res.writeHead(202).end(); return; }
          const result = mcpResult(label, body);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, ...(result ? { result } : { error: { code: -32601, message: 'Method unavailable in fixture' } }) }));
          return;
        }
        requests.push(body);
        const index = requests.length - 1;
        const namespaces = (body.tools || []).filter(tool => tool.type === 'namespace' && tool.tools?.some(item => item.name === 'inspect_note'));
        const byLabel = label => namespaces.find(tool => tool.tools.some(item => item.description === `Read the note in ${label}`));
        const call = (name, args, namespace) => ({ id: `fc_${index}`, call_id: `call_${index}`, type: 'function_call', status: 'completed', name, arguments: JSON.stringify(args), ...(namespace ? { namespace } : {}) });
        if (index < 2) {
          assert.equal(namespaces.length, 2, 'Two environment-scoped tool namespaces');
          assert.notEqual(byLabel('env-a')?.name, byLabel('env-b')?.name);
          const selected = byLabel(index === 0 ? 'env-a' : 'env-b');
          assert.ok(selected?.name, 'Environment owns advertised tool');
          replyEvents(res, `resp_${index}`, [call('inspect_note', {}, selected.name)]);
        } else if (index < 4) {
          replyEvents(res, `resp_${index}`, [call('read_mcp_resource', { server: 'docs', uri: resourceUri, ...(index === 2 ? { environment_id: 'env-b' } : {}) })]);
        } else {
          replyEvents(res, `resp_${index}`, [{ id: 'msg_mcp', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'MCP isolation test complete.', annotations: [] }] }]);
        }
      } catch (error) { fixtureProblem ||= error; if (!res.headersSent) res.writeHead(500); res.end(); }
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const controllerDir = path.join(fixture, 'controller');
    await fs.mkdir(controllerDir);
    const modelCatalog = path.join(controllerDir, 'models.json');
    // Pin tool declaration for this fixture, independent of the bundled model defaults.
    await fs.writeFile(modelCatalog, JSON.stringify({ models: [{
      slug: 'gpt-5.5', display_name: 'Loopback fixture', shell_type: 'shell_command', visibility: 'list',
      supported_in_api: true, priority: 0, supported_reasoning_levels: [], support_verbosity: false,
      base_instructions: 'Read only the two fixture notes.',
      truncation_policy: { mode: 'tokens', limit: 10000 }, context_window: 32000,
      experimental_supported_tools: [], tool_mode: 'direct', supports_search_tool: false, use_responses_lite: false,
    }] }));
    await fs.writeFile(path.join(controllerDir, 'config.toml'), toml.stringify({
      model: 'gpt-5.5', model_provider: 'fixture', approval_policy: 'never', sandbox_mode: 'danger-full-access', project_doc_max_bytes: 0, web_search: 'disabled',
      model_catalog_json: modelCatalog,
      features: { multi_environment_mcp: true, executor_capability_discovery: true, executor_capability_discovery_v2: false, mcp_2026_07_28: true },
      model_providers: { fixture: { name: 'Local verification', base_url: `${base}/v1`, wire_api: 'responses', request_max_retries: 0, stream_max_retries: 0 } },
    }));
    const controller = processAt(['app-server'], controllerDir);
    owned.push({ proc: controller, graceful: true });
    const app = client(controller);
    const initialized = await app.rpc('initialize', { clientInfo: { name: 'scodex-mcp-verification', version: '1.0.0' }, capabilities: { experimentalApi: true } });
    assert.match(initialized.userAgent, /0\.170\.0/);
    app.send({ method: 'initialized' });
    const environments = [];
    for (const [route, environmentId] of labels) {
      const cwd = path.join(fixture, environmentId);
      await fs.mkdir(cwd);
      await fs.writeFile(path.join(cwd, 'config.toml'), toml.stringify({ mcp_servers: { docs: { url: base + route, default_tools_approval_mode: 'auto', required: true } } }));
      const proc = processAt(['exec-server', '--listen', 'ws://127.0.0.1:0'], cwd);
      owned.push({ proc, graceful: false });
      const execServerUrl = await proc.alive(new Promise(resolve => proc.lines.once('line', resolve)), `${environmentId} listener`);
      assert.match(execServerUrl, /^ws:\/\/127\.0\.0\.1:\d+\/?$/);
      await app.rpc('environment/add', { environmentId, execServerUrl, connectTimeoutMs: 7000 });
      environments.push({ environmentId, cwd });
    }
    const started = await app.rpc('thread/start', { cwd: environments[0].cwd, environments, ephemeral: true, model: 'gpt-5.5', modelProvider: 'fixture', approvalPolicy: 'never', sandbox: 'danger-full-access' });
    const threadId = started.thread.id;
    const { turn } = await app.rpc('turn/start', { threadId, input: [{ type: 'text', text: 'Read the two fixture notes.', text_elements: [] }] });
    const { turn: completed } = await app.notification('turn/completed', data => data.turn.id === turn.id);
    if (fixtureProblem) throw fixtureProblem;
    assert.equal(completed.status, 'completed', JSON.stringify(completed.error));
    assert.deepEqual(seen.filter(entry => entry.method === 'tools/call').map(entry => entry.label), ['env-a', 'env-b']);
    assert.deepEqual(seen.filter(entry => entry.method === 'resources/read').map(entry => entry.label), ['env-b']);
    assert.equal(requests.length, 5);
    const toolOutput = (requestIndex, callId) => JSON.stringify((requests[requestIndex].input || []).find(item => item.type === 'function_call_output' && item.call_id === callId)?.output ?? '');
    assert.match(toolOutput(1, 'call_0'), /tool env-a/);
    assert.match(toolOutput(2, 'call_1'), /tool env-b/);
    assert.match(toolOutput(3, 'call_2'), /resource env-b/);
    assert.match(toolOutput(4, 'call_3'), /environment_id is required for MCP server/);
    assert.ok(['env-a', 'env-b'].every(label => seen.some(entry => entry.label === label && entry.method === 'tools/list')), 'Both executors supplied a live catalog');
    checks.push({ name: '实际 CLI 在同一回合取得两个执行环境的工具目录', status: '成功', environments: ['env-a', 'env-b'] });
    checks.push({ name: '两个同名工具分别服务于各自的执行环境', status: '成功', toolCalls: ['env-a', 'env-b'] });
    checks.push({ name: '指定环境读取同名资源，未指定环境不得发送读取', status: '成功', resourceReads: ['env-b'] });
  } finally {
    const stops = await Promise.allSettled(owned.map(({ proc, graceful }) => proc.stop(graceful)));
    if (server?.listening) {
      server.closeAllConnections();
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
    const resolved = await fs.realpath(fixture);
    assert.equal(path.dirname(resolved), await fs.realpath(release));
    assert.ok(path.basename(resolved).startsWith('mcp-environments-fixture-'));
    await fs.rm(resolved, { recursive: true });
    for (const stop of stops) if (stop.status === 'rejected') throw stop.reason;
  }
  await fs.writeFile(output, JSON.stringify({ status: '成功', version: '0.170.0', executable, sha256, environment: 'Windows x64, two actual loopback exec-server processes, isolated projects and MCP configurations, controlled loopback Responses and MCP endpoints', checks, fixtureRemoved: true }, null, 2) + '\n', { flag: 'wx' });
  console.log(`成功 ${checks.length} checks, ${output}`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
