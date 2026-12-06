const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const toml = require('@iarna/toml');
const { appServer, waitFor } = require('./codex-package-tui-shortcuts.cjs');
const { listen, sendSse, stopListener } = require('./codex-package-recovery-reconnect.cjs');

const release = path.resolve(__dirname, '../release/round-1.3.81/cli-v0.170.0');
const executable = 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe';
const sha256 = '8d06dc231dba649c7d48d3eecab239c452a1ac498c41dd6492a6f301b90a22ce';
const reportPath = path.join(release, 'history-notes-verification.json');
const success = '\u6210\u529f';
const untested = '\u672a\u6d4b\u8bd5';
// A non-canonical API path keeps the workspace discovery owner from replacing the loopback origin.
const apiPath = '/fixture/v1';
const fixtureAccount = 'scodex-history-notes-fixture-account';
const fixtureBearer = 'scodex-loopback-only-fixture-bearer';
const notePath = 'fixture.txt';
const noteText = 'fixture-sealed-note';
const historyArguments = { query: 'fixture-sealed-query', role: null, limit: 1, future_option: 'forward-unchanged' };
const noteArguments = { path: notePath, text: noteText };
const readArguments = { path: notePath, start_line: -1, stop_line: null };

const contracts = {
  history: {
    list_windows: [[], { limit: 'positive', agent_name: 'nullableString', recent_first: 'boolean' }],
    list_items: [[], { limit: 'positive', recent_first: 'boolean', tool_namespace: 'nullableString', role: 'nullableRole', agent_name: 'nullableString', tool_name: 'nullableString', window_id: 'nullableString', max_chars_per_item: 'positive' }],
    read_item: [['item_id', 'window_id'], { agent_name: 'nullableString', item_id: 'string', offset_chars: 'zeroBased', limit_chars: 'positive', window_id: 'string' }],
    search_contents: [['query'], { limit: 'positive', query: 'encrypted', recent_first: 'boolean', tool_namespace: 'nullableString', role: 'nullableRole', agent_name: 'nullableString', tool_name: 'nullableString', window_id: 'nullableString' }],
  },
  notes: {
    list_files_by_prefix: [[], { prefix: 'nullableString', max_results: 'positive', file_order_by: 'orderBy', file_order: 'order' }],
    read_file: [['path'], { path: 'string', start_line: 'nullableInteger', stop_line: 'nullableInteger' }],
    search_contents: [['query'], { max_matches_per_file: 'positive', query: 'encrypted', recent_file_first: 'boolean', max_files: 'positive', path_prefix: 'nullableString' }],
    append_to_file: [['text', 'path'], { text: 'encrypted', path: 'string' }],
    write_file: [['text', 'path'], { text: 'encrypted', path: 'string' }],
  },
};

function checkField(field, contract, label, numericBounds) {
  assert.ok(field?.description?.trim(), `${label}: documented field`);
  if (contract.startsWith('nullable')) {
    assert.equal(field.anyOf?.length, 2, `${label}: nullable union`);
    assert.ok(field.anyOf.some(entry => entry.type === 'null'), `${label}: explicit null accepted`);
    const variant = field.anyOf.find(entry => entry.type !== 'null');
    assert.equal(variant.type, contract === 'nullableInteger' ? 'integer' : 'string', label);
    if (contract === 'nullableRole') assert.deepEqual(variant.enum, ['user', 'assistant', 'tool', 'system', 'developer'], label);
  } else if (contract === 'positive' || contract === 'zeroBased') {
    assert.equal(field.type, 'integer', label);
    // Measure this separately: the release's intermediate JsonSchema omits numeric bound fields.
    numericBounds.push({ field: label, requestTypeMinimum: contract === 'positive' ? 1 : 0, modelSchemaMinimum: field.minimum ?? null });
  } else if (contract === 'encrypted') {
    assert.equal(field.type, 'string', label);
    assert.equal(field.encrypted, true, label);
  } else if (contract === 'orderBy' || contract === 'order') {
    assert.equal(field.type, 'string', label);
    assert.deepEqual(field.enum, contract === 'orderBy' ? ['name', 'created_at', 'updated_at'] : ['ascending', 'descending'], label);
  } else {
    assert.equal(field.type, contract, label);
  }
}

function checkTools(tools, enabled, numericBounds) {
  assert.ok(Array.isArray(tools), 'actual model request has a tool list');
  const namespaces = tools.filter(tool => tool.type === 'namespace' && Object.hasOwn(contracts, tool.name));
  if (!enabled) { assert.deepEqual(namespaces, [], 'disabled extension must not publish either namespace'); return 0; }
  const verified = new Set();
  for (const namespace of namespaces) {
    assert.ok(namespace.description?.trim(), `${namespace.name}: documented namespace`);
    for (const tool of namespace.tools) {
      const label = `${namespace.name}.${tool.name}`;
      const contract = contracts[namespace.name][tool.name];
      assert.ok(contract && !verified.has(label), `unexpected or duplicate tool ${label}`);
      const [required, fields] = contract;
      assert.equal(tool.type, 'function', label);
      assert.equal(tool.strict, false, label);
      assert.ok(tool.description?.trim(), `${label}: documented function`);
      assert.equal(tool.parameters.type, 'object', label);
      assert.deepEqual(tool.parameters.required ?? [], required, `${label}: required fields and ordering`);
      assert.deepEqual(Object.keys(tool.parameters.properties).sort(), Object.keys(fields).sort(), `${label}: exact property set`);
      assert.ok(!JSON.stringify(tool.parameters).includes('"$ref"'), `${label}: parameter schemas are inline`);
      for (const [field, shape] of Object.entries(fields)) checkField(tool.parameters.properties[field], shape, `${label}.${field}`, numericBounds);
      verified.add(label);
    }
  }
  assert.equal(verified.size, Object.values(contracts).reduce((count, tools) => count + Object.keys(tools).length, 0), 'all released tools must be present');
  return verified.size;
}

function fixtureAuth() {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  // This unsigned test-only input can never authenticate to an external service.
  const claims = { 'https://api.openai.com/auth': { chatgpt_account_id: fixtureAccount, chatgpt_plan_type: 'plus', chatgpt_user_id: 'fixture-user' } };
  const idToken = `${encode({ alg: 'none', typ: 'JWT' })}.${encode(claims)}.fixture`;
  return { auth_mode: 'chatgpt', tokens: { id_token: idToken, access_token: fixtureBearer, refresh_token: 'scodex-loopback-only-refresh', account_id: fixtureAccount }, last_refresh: new Date().toISOString() };
}

function reply(res, index, item) {
  const response = { id: `response_${index}`, object: 'response', status: 'completed', output: [item] };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  sendSse(res,
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response });
  res.end();
}

function toolCall(index, namespace, name, args) {
  return { type: 'function_call', id: `fc_${index}`, call_id: `call_${index}`, namespace, name, arguments: JSON.stringify(args), status: 'completed' };
}

async function stopApp(app) {
  app.child.stdin.end();
  const timer = setTimeout(() => {
    if (app.child.exitCode === null && app.child.signalCode === null) app.child.kill();
  }, 4000);
  try { return await app.closed; }
  finally { clearTimeout(timer); }
}

async function main() {
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, 'x64');
  await assert.rejects(fs.access(reportPath), { code: 'ENOENT' });
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path.join(release, executable))) hash.update(chunk);
  assert.equal(hash.digest('hex'), sha256, 'CLI candidate identity');

  const temp = await fs.realpath(os.tmpdir());
  const fixture = await fs.mkdtemp(path.join(temp, 'scodex-history-notes-'));
  const notes = new Map();
  const traffic = [];
  const results = [];
  const numericBounds = [];
  let scenario;
  let failure;
  let blockedProxyRequests = 0;
  const denyProxy = http.createServer((_req, res) => { blockedProxyRequests++; res.writeHead(403).end(); });
  denyProxy.on('connect', (_req, socket) => { blockedProxyRequests++; socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); });
  const fixtureServer = http.createServer(async (req, res) => {
    try {
      assert.ok(req.url.startsWith('/') && !req.url.startsWith('//'), 'fixture only accepts local origin-form HTTP requests');
      const route = new URL(req.url, 'http://127.0.0.1').pathname;
      const json = value => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
      if (req.method === 'GET' && route.endsWith('/models')) return json({ models: [] });
      const isResponse = route === `${apiPath}/responses`;
      const endpoint = route.startsWith(`${apiPath}/`) && /\/alpha\/(history|notes)\/v2\/([a-z_]+)$/.exec(route)?.slice(1).join('.');
      if (!isResponse && !endpoint) return res.writeHead(404).end();
      assert.equal(req.method, 'POST', route);
      assert.ok(req.headers.authorization === `Bearer ${fixtureBearer}`, 'fixture must use only its synthetic bearer');
      const parts = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        assert.ok(bytes <= 1_000_000, 'fixture request is bounded');
        parts.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
      if (isResponse) {
        const index = scenario.modelRequests++;
        if (index === 0) scenario.schemaCount = checkTools(body.tools, scenario.enabled, numericBounds);
        if (scenario.enabled && index > 0) {
          const item = body.input.find(entry => entry.type === 'function_call_output' && entry.call_id === `call_${index - 1}`);
          assert.ok(item, `output for tool call ${index - 1} reaches the model`);
          assert.ok(JSON.stringify(item.output).includes(['history-fixture-item', 'note-fixture-written', noteText][index - 1]), `expected tool result ${index - 1}`);
        }
        const calls = [
          () => toolCall(index, 'history', 'search_contents', historyArguments),
          () => toolCall(index, 'notes', 'write_file', noteArguments),
          () => toolCall(index, 'notes', 'read_file', readArguments),
        ];
        const answer = { type: 'message', id: `msg_${index}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Isolated schema fixture complete.', annotations: [] }] };
        assert.ok(index <= (scenario.enabled ? calls.length : 0), 'bounded number of model requests');
        return reply(res, index, scenario.enabled && index < calls.length ? calls[index]() : answer);
      }
      assert.equal(scenario.enabled, true, 'disabled extension must not call history or notes endpoints');
      const { context, ...args } = body;
      assert.equal(context?.session_id, scenario.threadId, 'backend tool uses actual isolated thread');
      assert.ok(context.current_agent_name?.length, 'backend receives agent identity');
      if (endpoint === 'notes.thread_hint') return json({ text: '' });
      assert.ok(req.headers['x-openai-tool-output-truncation-policy'], 'output policy accompanies the call');
      traffic.push(endpoint);
      if (endpoint === 'history.search_contents') {
        assert.deepEqual(args, historyArguments, 'null and unknown catalog fields survive forwarding');
        assert.equal(req.headers['x-openai-encrypted-tool-arguments'], 'true');
        return json({ items: [{ id: 'history-fixture-item' }] });
      }
      if (endpoint === 'notes.write_file') {
        assert.deepEqual(args, noteArguments);
        assert.equal(req.headers['x-openai-encrypted-tool-arguments'], 'true');
        notes.set(args.path, args.text);
        return json({ status: 'note-fixture-written' });
      }
      assert.equal(endpoint, 'notes.read_file');
      assert.deepEqual(args, readArguments);
      assert.equal(req.headers['x-openai-encrypted-tool-arguments'], undefined);
      assert.equal(notes.get(args.path), noteText);
      return json({ text: notes.get(args.path) });
    } catch (error) { failure ||= error; if (!res.headersSent) res.writeHead(500); res.end(); }
  });
  fixtureServer.on('upgrade', (req, socket) => {
    const status = req.url === `${apiPath}/responses` ? '426 Upgrade Required' : '404 Not Found';
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  });

  try {
    const base = `http://127.0.0.1:${await listen(fixtureServer)}`;
    const proxy = `http://127.0.0.1:${await listen(denyProxy)}`;
    const system = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(SystemRoot|windir|Path|PATHEXT|ComSpec|SYSTEMDRIVE|PROCESSOR_ARCHITECTURE)$/i.test(key)));
    for (const enabled of [true, false]) {
      scenario = { enabled, modelRequests: 0 };
      const dir = path.join(fixture, enabled ? 'enabled' : 'disabled');
      const home = path.join(dir, 'home');
      const cwd = path.join(dir, 'project');
      await fs.mkdir(home, { recursive: true });
      await fs.mkdir(cwd);
      await fs.writeFile(path.join(home, 'config.toml'), toml.stringify({
        model: 'gpt-5.5', model_provider: 'openai', cli_auth_credentials_store: 'file',
        chatgpt_base_url: `${base}/backend-api`, openai_base_url: `${base}${apiPath}`, approval_policy: 'never', sandbox_mode: 'read-only',
        check_for_update_on_startup: false, web_search: 'disabled', project_doc_max_bytes: 0,
        analytics: { enabled: false }, feedback: { enabled: false },
        features: { apps: false, plugins: false, code_mode: false, enable_request_compression: false, token_budget: { enabled: true, use_history_notes_extension: enabled } },
      }), { flag: 'wx' });
      await fs.writeFile(path.join(home, 'auth.json'), JSON.stringify(fixtureAuth()), { flag: 'wx' });
      const app = appServer(cwd, { ...system, CODEX_HOME: home, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
        TEMP: fixture, TMP: fixture, OPENAI_BASE_URL: `${base}${apiPath}`,
        HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy, NO_PROXY: '127.0.0.1' });
      const notices = [];
      const lines = createInterface({ input: app.child.stdout, crlfDelay: Infinity });
      lines.on('line', line => {
        try { const event = JSON.parse(line); if (event.method === 'turn/completed') notices.push(event.params); }
        catch (error) { failure ||= error; }
      });
      try {
        const init = await app.rpc('initialize', { clientInfo: { name: 'scodex-history-notes-test', version: '1.0.0' }, capabilities: { experimentalApi: true } });
        assert.match(init.userAgent, /\b0\.170\.0\b/);
        app.send({ method: 'initialized' });
        const { thread } = await app.rpc('thread/start', { cwd, ephemeral: true });
        scenario.threadId = thread.id;
        const { turn } = await app.rpc('turn/start', { threadId: thread.id, input: [{ type: 'text', text: 'Run the isolated schema fixture.', text_elements: [] }] });
        const done = await waitFor('history and notes fixture completion', () => {
          if (failure) throw failure;
          return notices.find(notice => notice.threadId === thread.id && notice.turn?.id === turn.id);
        }, 15_000);
        assert.equal(done.turn.status, 'completed', JSON.stringify(done.turn.error ?? null));
        assert.equal(scenario.modelRequests, enabled ? 4 : 1);
        assert.equal(scenario.schemaCount, enabled ? 9 : 0);
      } finally { lines.close(); scenario.cliExit = await stopApp(app); }
      assert.deepEqual(scenario.cliExit, { code: 0, signal: null });
      results.push({ enabled, exposedTools: scenario.schemaCount, modelRequests: scenario.modelRequests, cliExit: scenario.cliExit });
    }
    assert.deepEqual(traffic, ['history.search_contents', 'notes.write_file', 'notes.read_file']);
    assert.deepEqual([...notes], [[notePath, noteText]]);
  } finally {
    await stopListener(fixtureServer);
    await stopListener(denyProxy);
    const resolved = await fs.realpath(fixture);
    assert.equal(path.dirname(resolved), temp, 'remove only this test-owned directory under the resolved temp root');
    assert.equal(resolved, fixture);
    await fs.rm(resolved, { recursive: true });
  }
  await assert.rejects(fs.access(fixture), { code: 'ENOENT' });
  assert.equal(numericBounds.length, 9, 'all numeric bound fields were observed');
  const matchedBounds = numericBounds.filter(bound => bound.requestTypeMinimum === bound.modelSchemaMinimum).length;
  const boundsStatus = matchedBounds === numericBounds.length ? success : untested;
  const report = { status: boundsStatus, upstreamPullRequest: 60770, sourceReleaseCommit: '29eb79e9866b3262a777fdf8195c1b9e63684c91', version: '0.170.0', executable, sha256,
    environment: `Windows x64, Node ${process.version}, stdio app-server, isolated CODEX_HOME, synthetic loopback auth/model/history/notes`,
    checks: [
      { status: success, name: 'All nine typed tool schemas match required fields, types, variants, and encryption markers' },
      { status: success, name: 'History search and note write/read preserve inputs and return loopback backend results' },
      { status: success, name: 'Disabling the extension removes both namespaces without stopping the turn' },
      { status: boundsStatus, name: 'Numeric minimum from the request type survives model schema export', matchedBounds, totalBounds: numericBounds.length,
        ...(boundsStatus === untested ? { followUp: 'Not accepted: recheck when a candidate preserves the numeric bound in its model schema.' } : {}) },
    ], results, traffic, numericBounds, blockedProxyRequests, fixtureRemoved: true };
  await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  console.log(JSON.stringify(report));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
