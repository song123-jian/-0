const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const toml = require('@iarna/toml');
const { appServer } = require('./codex-package-tui-shortcuts.cjs');
const { listen, stopListener } = require('./codex-package-recovery-reconnect.cjs');

const release = path.resolve(__dirname, '../release/round-1.3.81/cli-v0.170.0');
const executable = 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe';
const sha256 = '8d06dc231dba649c7d48d3eecab239c452a1ac498c41dd6492a6f301b90a22ce';
const reportPath = path.join(release, 'mcp-headers-helper-verification.json');
const success = '\u6210\u529f';
const bearerEnv = 'SCODEX_MCP_FIXTURE_BEARER';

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

  const accepted = [];
  let rejectedRequests = 0;
  let fixtureError;
  const tool = { name: 'read_fixture', description: 'Read a fixture note', inputSchema: { type: 'object', properties: {} } };
  const listener = http.createServer(async (req, res) => {
    try {
      if (req.url === '/reserved') { rejectedRequests++; return res.writeHead(400).end(); }
      if (req.url !== '/accepted') return res.writeHead(404).end();
      const record = { method: req.method, helper: req.headers['x-scodex-fixture'], keep: req.headers['x-scodex-keep'], auth: req.headers.authorization };
      accepted.push(record);
      if (req.method !== 'POST') return res.writeHead(405).end();
      let bytes = '';
      for await (const chunk of req) {
        bytes += chunk;
        assert.ok(bytes.length < 64_000, 'fixture request size');
      }
      const request = JSON.parse(bytes);
      record.rpc = request.method;
      if (request.id === undefined) return res.writeHead(202).end();
      const result = request.method === 'initialize'
        ? { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'headers-fixture', version: '1.0.0' } }
        : request.method === 'tools/list' ? { tools: [tool] } : {};
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }));
    } catch (error) { fixtureError ||= error; if (!res.headersSent) res.writeHead(500); res.end(); }
  });

  const root = await fs.realpath(os.tmpdir());
  const fixture = await fs.mkdtemp(path.join(root, 'scodex-mcp-headers-'));
  const home = path.join(fixture, 'home');
  let app;
  let cliExit;
  let status;
  let denied;
  try {
    await fs.mkdir(home);
    const port = await listen(listener);
    const acceptedJson = path.join(fixture, 'accepted.json');
    const reservedJson = path.join(fixture, 'reserved.json');
    await fs.writeFile(acceptedJson, JSON.stringify({ 'x-scodex-fixture': 'helper-fixture', authorization: 'Bearer ignored-fixture' }));
    await fs.writeFile(reservedJson, JSON.stringify({ 'mcp-session-id': 'reserved-fixture' }));
    await fs.writeFile(path.join(home, 'config.toml'), toml.stringify({
      approval_policy: 'never', sandbox_mode: 'read-only', web_search: 'disabled', project_doc_max_bytes: 0,
      features: { apps: false, mcp_2026_07_28: false },
      mcp_servers: {
        accepted: {
          url: `http://127.0.0.1:${port}/accepted`, bearer_token_env_var: bearerEnv,
          http_headers: { 'x-scodex-fixture': 'static-fixture', 'x-scodex-keep': 'keep-fixture' },
          http_headers_helper: `type "${acceptedJson}"`, startup_timeout_sec: 6,
        },
        reserved: { url: `http://127.0.0.1:${port}/reserved`, http_headers_helper: `type "${reservedJson}"`, startup_timeout_sec: 6 },
      },
    }));
    const system = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      /^(SystemRoot|windir|Path|PATHEXT|ComSpec|SYSTEMDRIVE|PROCESSOR_ARCHITECTURE)$/i.test(name)));
    app = appServer(fixture, { ...system, [bearerEnv]: 'explicit-fixture', CODEX_HOME: home, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: fixture, TMP: fixture, NO_PROXY: '127.0.0.1' });
    const initialized = await app.rpc('initialize', { clientInfo: { name: 'scodex-mcp-headers-verification', version: '1.0.0' }, capabilities: { experimentalApi: true } });
    assert.match(initialized.userAgent, /\b0\.170\.0\b/);
    app.send({ method: 'initialized' });
    const list = serverName => app.rpc('mcpServerStatus/list', { serverName, detail: 'toolsAndAuthOnly' });
    const first = await list('accepted');
    const second = await list('reserved');
    assert.equal(first.data.length, 1);
    assert.equal(second.data.length, 1);
    [status] = first.data;
    [denied] = second.data;
  } finally {
    try { if (app) cliExit = await stopApp(app); }
    finally {
      await stopListener(listener);
      const resolved = await fs.realpath(fixture);
      assert.equal(path.dirname(resolved), root);
      assert.match(path.basename(resolved), /^scodex-mcp-headers-[A-Za-z0-9]+$/);
      await fs.rm(resolved, { recursive: true });
      await assert.rejects(fs.access(resolved), { code: 'ENOENT' });
    }
  }
  if (fixtureError) throw fixtureError;
  assert.equal(cliExit.code, 0, JSON.stringify(cliExit));
  const methods = accepted.map(row => row.rpc);
  assert.ok(methods.includes('initialize') && methods.includes('tools/list'), 'real MCP initialization and tool discovery');
  assert.equal(status.name, 'accepted');
  assert.equal(status.tools?.read_fixture?.name, tool.name);
  assert.equal(status.toolsError, null);
  assert.ok(accepted.every(row => row.helper === 'helper-fixture' && row.keep === 'keep-fixture' && row.auth === 'Bearer explicit-fixture'), JSON.stringify(accepted));
  assert.equal(denied.name, 'reserved');
  assert.deepEqual(denied.tools, {});
  assert.match(denied.toolsError ?? '', /headers helper returned a reserved header/i);
  assert.equal(rejectedRequests, 0);

  const checks = [
    { status: success, name: 'Helper overrides a static header but preserves explicit authentication and unrelated static header', methods: methods.filter(Boolean), tool: status.tools.read_fixture.name },
    { status: success, name: 'Reserved MCP header is rejected before network send', requests: rejectedRequests, diagnostic: 'MCP HTTP headers helper returned a reserved header' },
  ];
  await fs.writeFile(reportPath, JSON.stringify({
    status: success, upstreamPullRequest: 61018, version: '0.170.0', executable, sha256,
    environment: `Windows x64, Node ${process.version}, actual stdio app-server and loopback Streamable HTTP MCP server, isolated CODEX_HOME, no model request`,
    cliExit, fixtureRemoved: true, checks,
  }, null, 2) + '\n', { flag: 'wx' });
  console.log(`${success} ${checks.length}/2: ${reportPath}`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
