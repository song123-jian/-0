const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { appServer, waitFor } = require('./codex-package-tui-shortcuts.cjs');
const { listen, stopListener, until } = require('./codex-package-recovery-reconnect.cjs');

const release = path.resolve(__dirname, '../release/round-1.3.81/cli-v0.170.0');
const binary = 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe';
const expectedHash = '8d06dc231dba649c7d48d3eecab239c452a1ac498c41dd6492a6f301b90a22ce';
const reportPath = path.join(release, 'otlp-headers-verification.json');
const metricPath = '/v1/metrics';
const exportInterval = 550;
const refreshInterval = 230;

async function main() {
  assert.equal(process.platform, 'win32');
  await assert.rejects(fs.access(reportPath), { code: 'ENOENT' });
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path.join(release, binary))) hash.update(bytes);
  assert.equal(hash.digest('hex'), expectedHash);

  const workspace = await fs.realpath(path.resolve(__dirname, '../..'));
  const fixture = await fs.mkdtemp(path.join(workspace, 'cli-otlp-'));
  const home = path.join(fixture, 'home');
  const project = path.join(fixture, 'project');
  const headerFile = path.join(home, 'headers.json');
  const requests = [];
  let app;
  let report;
  const collector = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.once('end', () => {
      const body = Buffer.concat(chunks);
      requests.push({
        method: req.method, path: req.url, type: req.headers['content-type'],
        generation: req.headers['x-fixture-generation'], old: req.headers['x-fixture-old'],
        staticHeader: req.headers['x-fixture-static'], processMetric: body.includes('codex.process.start'),
      });
      res.writeHead(200, { 'Content-Type': 'application/x-protobuf' }).end();
    });
  });
  const setHelperOutput = async value => {
    const candidate = `${headerFile}.new`;
    await fs.writeFile(candidate, value, { flag: 'wx' });
    await fs.rename(candidate, headerFile);
  };
  const expect = (label, read) => until(label, () => {
    if (app.child.exitCode !== null) throw Error(`CLI app-server exited with code ${app.child.exitCode}`);
    return read();
  });
  try {
    const port = await listen(collector);
    await Promise.all([fs.mkdir(home), fs.mkdir(project)]);
    await setHelperOutput(JSON.stringify({ 'X-Fixture-Generation': 'first', 'X-Fixture-Old': 'old-only' }));
    await fs.writeFile(path.join(home, 'config.toml'), [
      'project_doc_max_bytes = 0', 'web_search = "disabled"', 'sandbox_mode = "read-only"',
      '[analytics]', 'enabled = false', '[otel]',
      'environment = "scodex-local-fixture"', 'exporter = "none"', 'trace_exporter = "none"',
      'headers_helper = "type headers.json"', `headers_helper_refresh_interval_ms = ${refreshInterval}`,
      '[otel.metrics_exporter.otlp-http]', `endpoint = "http://127.0.0.1:${port}${metricPath}"`,
      'protocol = "binary"', 'headers = { "x-fixture-static" = "configured", "x-fixture-generation" = "static-fallback" }', '',
    ].join('\n'), { flag: 'wx' });
    const systemRoot = process.env.SystemRoot;
    app = appServer(project, {
      SystemRoot: systemRoot, ComSpec: path.join(systemRoot, 'System32', 'cmd.exe'),
      Path: path.join(systemRoot, 'System32'), USERPROFILE: fixture, CODEX_HOME: home,
      OTEL_METRIC_EXPORT_INTERVAL: String(exportInterval),
      OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE: 'cumulative',
    });
    const init = await app.rpc('initialize', { clientInfo: { name: 'scodex-otlp-headers-verification', version: '1.0.0' } });
    assert.match(init.userAgent, /\b0\.170\.0\b/);
    assert.equal(path.resolve(init.codexHome), home);
    app.send({ method: 'initialized' });

    const first = await expect('the initial metric export uses the helper headers', () => requests.find(item => item.generation === 'first'));
    assert.equal(first.old, 'old-only');
    assert.equal(first.staticHeader, 'configured');
    assert.equal(first.processMetric, true);

    await setHelperOutput('intentionally not JSON');
    await expect('the running helper observes the invalid fixture', () => /OTel headers helper failed/.test(app.stderr()));
    const suppressedAt = requests.length;
    await delay(exportInterval * 3 + refreshInterval);
    assert.equal(requests.length, suppressedAt, 'Bad helper output suppresses export; no stale or static fallback');

    await setHelperOutput(JSON.stringify({ 'X-Fixture-Generation': 'second' }));
    const second = await expect('the same process resumes export with refreshed headers', () => requests.find(item => item.generation === 'second'));
    assert.equal(second.old, undefined);
    assert.equal(second.staticHeader, 'configured');
    assert.equal(second.processMetric, true);
    app.child.stdin.end();
    await waitFor('app-server exits after stdin closes', () => app.child.exitCode !== null, 10_000);
    assert.deepEqual(await app.closed, { code: 0, signal: null });
    assert.ok(requests.every(item => item.method === 'POST' && item.path === metricPath && item.type === 'application/x-protobuf'));
    assert.ok(requests.every(item => item.generation === 'first' || item.generation === 'second'));
    report = {
      status: '成功', upstreamPullRequest: 61028, version: 'codex-cli 0.170.0', executable: binary, sha256: expectedHash,
      environment: 'Windows x64 actual app-server, local-only OTLP HTTP metrics collector, isolated CODEX_HOME, no model request',
      refreshIntervalMs: refreshInterval, exportIntervalMs: exportInterval,
      checks: [
        { status: '成功', name: 'Initial helper headers override the configured generation and preserve other configured headers', processStartMetricReceived: true },
        { status: '成功', name: 'Invalid helper output suppresses metric exports, without falling back to cached or configured headers', quietMs: exportInterval * 3 + refreshInterval, requestsDuringSuppression: 0 },
        { status: '成功', name: 'The same process resumes export with new headers and removes a retired helper-only header', processStartMetricReceived: true },
      ],
      notTested: ['OTLP logs and traces', 'gRPC', 'Managed exporter credentials and external collectors', 'Formal CLI entry'],
    };
  } catch (error) {
    if (app?.stderr()) console.error(app.stderr());
    throw error;
  } finally {
    if (app) {
      if (app.child.exitCode === null && app.child.signalCode === null) app.child.kill();
      await app.closed;
    }
    await stopListener(collector);
    const resolved = await fs.realpath(fixture);
    assert.equal(resolved, fixture);
    assert.equal(path.dirname(resolved), workspace);
    assert.ok(path.basename(resolved).startsWith('cli-otlp-'));
    try {
      await fs.rm(resolved, { recursive: true });
      await assert.rejects(fs.access(resolved), { code: 'ENOENT' });
    } catch (error) {
      console.error(`Fixture cleanup required: ${resolved} (${error.code || error.message})`);
      if (report) report.cleanupPending = resolved;
    }
  }
  await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  console.log(JSON.stringify({ status: report.status, passed: report.checks.length, reportPath, cleanupPending: report.cleanupPending }));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
