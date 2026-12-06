const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');
const { appServer } = require('./codex-package-tui-shortcuts.cjs');
const { listen, stopListener, until } = require('./codex-package-recovery-reconnect.cjs');

const release = path.resolve(__dirname, '../release/round-1.3.81/cli-v0.170.0');
const binary = 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe';
const expectedHash = '8d06dc231dba649c7d48d3eecab239c452a1ac498c41dd6492a6f301b90a22ce';
const mode = process.argv[2] ?? 'json';
assert.ok(['json', 'protobuf'].includes(mode), 'Usage: node tests/codex-package-otlp-log-trace-headers.cjs [json|protobuf]');
const protocol = mode === 'protobuf' ? 'protobuf' : 'json';
const configProtocol = mode === 'protobuf' ? 'binary' : 'json';
const reportName = mode === 'json' ? 'otlp-log-trace-headers-json-regression-verification.json' : 'otlp-log-trace-headers-protobuf-verification.json';
const reportPath = path.join(release, reportName);
const success = '\u6210\u529f';
const signals = ['logs', 'traces'];
const refreshInterval = 230;
const exportInterval = 500;
const suppressionInterval = 6000;
const logEvent = 'codex.conversation_starts';
const rpcMethod = 'thread/start';
const attribute = (record, key) => record.attributes?.find(entry => entry.key === key)?.value?.stringValue;

function readVarint(bytes, start) {
  let value = 0n;
  let offset = start;
  for (let index = 0; index < 10; index++) {
    assert.ok(offset < bytes.length, 'Truncated protobuf varint');
    const byte = bytes[offset++];
    value |= BigInt(byte & 0x7f) << BigInt(index * 7);
    if ((byte & 0x80) === 0) {
      if (index === 9) assert.ok(byte <= 1, 'Protobuf varint exceeds 64 bits');
      return { value, offset };
    }
  }
  throw new Error('Invalid protobuf varint');
}

function protobufFields(bytes) {
  const result = [];
  let offset = 0;
  while (offset < bytes.length) {
    const tag = readVarint(bytes, offset);
    offset = tag.offset;
    assert.ok(tag.value > 0n && tag.value <= 0xffffffffn, 'Invalid protobuf field tag');
    const number = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 7n);
    assert.ok(number > 0, 'Invalid protobuf field number');
    if (wireType === 0) {
      const field = readVarint(bytes, offset);
      result.push({ number, wireType, value: field.value });
      offset = field.offset;
    } else if (wireType === 1 || wireType === 5) {
      const size = wireType === 1 ? 8 : 4;
      assert.ok(offset + size <= bytes.length, 'Truncated fixed-width protobuf field');
      result.push({ number, wireType, value: bytes.subarray(offset, offset + size) });
      offset += size;
    } else if (wireType === 2) {
      const length = readVarint(bytes, offset);
      assert.ok(length.value <= BigInt(Number.MAX_SAFE_INTEGER), 'Protobuf field is too large');
      offset = length.offset;
      const size = Number(length.value);
      assert.ok(offset + size <= bytes.length, 'Truncated length-delimited protobuf field');
      result.push({ number, wireType, value: bytes.subarray(offset, offset + size) });
      offset += size;
    } else {
      throw new Error(`Unsupported protobuf wire type ${wireType}`);
    }
  }
  return result;
}

function repeatedMessages(bytes, number) {
  return protobufFields(bytes).filter(field => field.number === number && field.wireType === 2).map(field => field.value);
}

function firstString(bytes, number) {
  const value = repeatedMessages(bytes, number)[0];
  return value?.toString('utf8');
}

function otelAttributes(bytes, number) {
  const attributes = new Map();
  for (const entry of repeatedMessages(bytes, number)) {
    const key = firstString(entry, 1);
    const value = repeatedMessages(entry, 2)[0];
    const stringValue = value && firstString(value, 1);
    if (key && stringValue !== undefined) attributes.set(key, stringValue);
  }
  return attributes;
}

function matchingProtobufIds(signal, payload) {
  const ids = [];
  for (const resource of repeatedMessages(payload, 1)) {
    for (const scope of repeatedMessages(resource, 2)) {
      for (const record of repeatedMessages(scope, 2)) {
        const attributes = otelAttributes(record, signal === 'logs' ? 6 : 9);
        if (signal === 'logs') {
          const eventName = attributes.get('event.name') ?? firstString(record, 12);
          if (eventName === logEvent) {
            const id = attributes.get('conversation.id');
            if (id) ids.push(id);
          }
        } else if (attributes.get('rpc.method') === rpcMethod && attributes.get('rpc.transport') === 'stdio') {
          const id = attributes.get('rpc.request_id');
          if (id) ids.push(id);
        }
      }
    }
  }
  return ids;
}

function protobufRecordDiagnostics(signal, payload, expectedId) {
  const resources = repeatedMessages(payload, 1);
  const scopes = resources.flatMap(resource => repeatedMessages(resource, 2));
  const records = scopes.flatMap(scope => repeatedMessages(scope, 2));
  const targetSamples = records.filter(record => {
    const attributes = otelAttributes(record, signal === 'logs' ? 6 : 9);
    if (signal === 'logs') return (attributes.get('event.name') ?? firstString(record, 12)) === logEvent;
    return attributes.get('rpc.method') === rpcMethod && attributes.get('rpc.transport') === 'stdio';
  }).map(record => {
    const attributes = otelAttributes(record, signal === 'logs' ? 6 : 9);
    const candidateId = signal === 'logs' ? attributes.get('conversation.id') : attributes.get('rpc.request_id');
    return {
      eventName: signal === 'logs' ? (attributes.get('event.name') ?? firstString(record, 12) ?? null) : undefined,
      rpcMethod: signal === 'traces' ? (attributes.get('rpc.method') ?? null) : undefined,
      rpcTransport: signal === 'traces' ? (attributes.get('rpc.transport') ?? null) : undefined,
      targetAttributePresent: candidateId !== undefined,
      targetSampleMatch: expectedId !== undefined && candidateId === expectedId,
    };
  });
  return {
    resourceCount: resources.length,
    scopeCount: scopes.length,
    recordCount: records.length,
    targetRecordCount: targetSamples.length,
    targetAttributeCount: targetSamples.filter(sample => sample.targetAttributePresent).length,
    targetSampleMatchCount: targetSamples.filter(sample => sample.targetSampleMatch).length,
    samples: targetSamples.slice(0, 12),
  };
}

function matchingIds(signal, payload) {
  if (protocol === 'protobuf') return matchingProtobufIds(signal, payload);
  if (signal === 'logs') {
    return payload.resourceLogs.flatMap(item => item.scopeLogs ?? []).flatMap(item => item.logRecords ?? [])
      .filter(record => (attribute(record, 'event.name') ?? record.eventName) === logEvent)
      .map(record => attribute(record, 'conversation.id'));
  }
  return payload.resourceSpans.flatMap(item => item.scopeSpans ?? []).flatMap(item => item.spans ?? [])
    .filter(record => attribute(record, 'rpc.method') === rpcMethod && attribute(record, 'rpc.transport') === 'stdio')
    .map(record => attribute(record, 'rpc.request_id'));
}

async function main() {
  assert.equal(process.platform, 'win32');
  await assert.rejects(fs.access(reportPath), { code: 'ENOENT' });
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path.join(release, binary))) hash.update(bytes);
  assert.equal(hash.digest('hex'), expectedHash);

  const workspace = await fs.realpath(path.resolve(__dirname, '../..'));
  const fixture = await fs.mkdtemp(path.join(workspace, 'cli-otlp-log-trace-'));
  const home = path.join(fixture, 'home');
  const project = path.join(fixture, 'project');
  const headers = path.join(home, 'headers.json');
  const requests = [];
  const localLogs = new Set();
  const localSpans = new Set();
  let rejectedHelper = false;
  let catalogReads = 0;
  let costProbes = 0;
  const unexpectedRoutes = [];
  let unexpectedRouteCount = 0;
  const requestDiagnostics = [];
  let collectorError;
  let collectorErrorDiagnostic;
  let expectedSamples;
  let app;
  let result;

  const captureCollectorError = error => {
    collectorError ??= error;
    collectorErrorDiagnostic ??= {
      type: String(error?.name ?? "Error").slice(0, 48),
      message: String(error?.message ?? error).replace(/\s+/g, " ").slice(0, 240),
    };
  };
  const diagnosticSnapshot = () => ({
    process: { pid: app?.child.pid ?? null, exitCode: app?.child.exitCode ?? null, signal: app?.child.signalCode ?? null },
    collectorError: collectorErrorDiagnostic ?? null,
    requests: requestDiagnostics.slice(-16),
    unexpectedRoutes: unexpectedRoutes.slice(-8),
  });

  const collector = http.createServer((req, res) => {
    const route = new URL(req.url, 'http://127.0.0.1').pathname;
    const diagnostic = {
      method: String(req.method ?? '').slice(0, 16), path: route.slice(0, 160),
      contentType: String(req.headers['content-type'] ?? '').slice(0, 120), bodyBytes: 0,
    };
    requestDiagnostics.push(diagnostic);
    if (requestDiagnostics.length > 16) requestDiagnostics.shift();
    req.on('data', chunk => { diagnostic.bodyBytes = Math.min(Number.MAX_SAFE_INTEGER, diagnostic.bodyBytes + chunk.length); });
    if (req.method === 'GET' && route === '/no-model/models') {
      // Startup may read the fixture catalog, but must never call a model.
      catalogReads++;
      req.resume();
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"models":[]}');
      return;
    }
    if (req.method === 'POST' && route === '/no-model/analytics/codex/turn-costs') {
      // The log exporter starts a cost-worker availability probe with one synthetic ID.
      const chunks = [];
      req.on('data', chunk => chunks.push(chunk));
      req.once('end', () => {
        try {
          assert.equal(++costProbes, 1, 'The fixture does not serve cost polling');
          assert.equal(req.headers.authorization, undefined);
          const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          assert.deepEqual(Object.keys(payload), ['turn_ids']);
          assert.ok(Array.isArray(payload.turn_ids));
          assert.equal(payload.turn_ids.length, 1);
          assert.match(payload.turn_ids[0], /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
        } catch (error) {
          captureCollectorError(error);
        }
        res.writeHead(404).end();
      });
      return;
    }
    const signal = signals.find(name => req.url === `/v1/${name}`);
    if (!signal) {
      unexpectedRouteCount++;
      unexpectedRoutes.push(`${String(req.method ?? "").slice(0, 16)} ${route}`.slice(0, 200));
      if (unexpectedRoutes.length > 8) unexpectedRoutes.shift();
      req.resume();
      res.writeHead(404).end();
      return;
    }
    const request = {
      signal, generation: req.headers['x-fixture-generation'], retired: req.headers['x-fixture-retired'],
      staticHeader: req.headers['x-fixture-static'], ids: [], contentType: undefined, payloadBytes: undefined,
    };
    requests.push(request);
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.once('end', () => {
      try {
        assert.equal(req.method, 'POST');
        const contentType = req.headers['content-type'] ?? '';
        request.contentType = contentType;
        const body = Buffer.concat(chunks);
        request.payloadBytes = body.length;
        if (protocol === 'protobuf') assert.match(contentType, /^application\/x-protobuf(?:;|$)/);
        else assert.match(contentType, /^application\/json(?:;|$)/);
        if (protocol === 'protobuf') {
          try {
            diagnostic.protobuf = protobufRecordDiagnostics(signal, body, expectedSamples?.[signal]);
          } catch (error) {
            diagnostic.protobufDecodeError = { type: String(error?.name ?? 'Error').slice(0, 48), message: String(error?.message ?? error).replace(/\s+/g, ' ').slice(0, 160) };
          }
        }
        request.ids = matchingIds(signal, protocol === 'protobuf' ? body : JSON.parse(body.toString('utf8')));
        const responseType = protocol === 'protobuf' ? 'application/x-protobuf' : 'application/json';
        res.writeHead(200, { 'Content-Type': responseType }).end(protocol === 'protobuf' ? Buffer.alloc(0) : '{}');
      } catch (error) {
        captureCollectorError(error);
        res.writeHead(400).end();
      }
    });
  });

  async function replaceOutput(text) {
    const replacement = `${headers}.new`;
    await fs.writeFile(replacement, text, { flag: 'wx' });
    await fs.rename(replacement, headers);
  }

  const expect = (label, probe) => until(label, () => {
    if (collectorError) throw collectorError;
    if (app.child.exitCode !== null) throw Error(`App server exited with ${app.child.exitCode}`);
    return probe();
  }).catch(error => {
    throw new Error(`${error?.message ?? error}; diagnostics=${JSON.stringify(diagnosticSnapshot())}`, { cause: error });
  });

  // The shared client uses sequential numeric IDs starting at 1 (initialize).
  // Refresh probes use string IDs and do not consume a thread/start request ID.
  let sequence = 1;
  async function startThread() {
    const requestId = String(++sequence);
    const { thread } = await app.rpc(rpcMethod, { cwd: project, ephemeral: true });
    assert.ok(thread.id);
    return { logs: thread.id, traces: requestId };
  }

  const contains = (request, ids) => request.ids.includes(ids[request.signal]);
  function checkHeaders(request, generation, retired) {
    assert.equal(request.generation, generation, `${request.signal}: helper overrides the static generation`);
    assert.equal(request.retired, retired, `${request.signal}: retired header state`);
    assert.equal(request.staticHeader, 'configured', `${request.signal}: unrelated static header preserved`);
  }

  try {
    const port = await listen(collector);
    const base = `http://127.0.0.1:${port}`;
    await Promise.all([fs.mkdir(home), fs.mkdir(project)]);
    await replaceOutput(JSON.stringify({ 'X-Fixture-Generation': 'first', 'X-Fixture-Retired': 'first-only' }));
    await fs.writeFile(path.join(home, 'config.toml'), [
      'project_doc_max_bytes = 0', 'web_search = "disabled"', 'sandbox_mode = "read-only"',
      'cli_auth_credentials_store = "file"', 'check_for_update_on_startup = false',
      'model = "gpt-5.5"', 'model_provider = "fixture"', 'approval_policy = "never"',
      '[model_providers.fixture]', 'name = "Local no-model guard"', `base_url = "${base}/no-model"`, 'wire_api = "responses"',
      '[features]', 'plugins = false', 'apps = false', '[analytics]', 'enabled = false',
      '[otel]', 'environment = "scodex-local-fixture"', 'metrics_exporter = "none"',
      'headers_helper = "type headers.json"', `headers_helper_refresh_interval_ms = ${refreshInterval}`,
      ...signals.flatMap(signal => [
        signal === 'logs' ? '[otel.exporter.otlp-http]' : '[otel.trace_exporter.otlp-http]',
        `endpoint = "${base}/v1/${signal}"`, `protocol = "${configProtocol}"`,
        'headers = { "x-fixture-static" = "configured", "x-fixture-generation" = "static-fallback" }',
      ]), '',
    ].join('\n'), { flag: 'wx' });

    const systemRoot = process.env.SystemRoot;
    app = appServer(project, {
      SystemRoot: systemRoot, ComSpec: path.join(systemRoot, 'System32', 'cmd.exe'),
      Path: path.join(systemRoot, 'System32'), USERPROFILE: fixture, CODEX_HOME: home,
      OTEL_BLRP_SCHEDULE_DELAY: String(exportInterval), OTEL_BSP_SCHEDULE_DELAY: String(exportInterval),
      LOG_FORMAT: 'json', RUST_LOG: 'warn,codex_otel=info,codex_app_server::app_server_tracing=info',
    });
    createInterface({ input: app.child.stderr, crlfDelay: Infinity }).on('line', line => {
      if (line.startsWith('WARNING: OTel headers helper failed;')) rejectedHelper = true;
      if (!line.startsWith('{')) return;
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event.fields?.['event.name'] === logEvent) localLogs.add(event.fields['conversation.id']);
      if (event.fields?.message === 'close' && event.span?.['rpc.method'] === rpcMethod) {
        localSpans.add(String(event.span['rpc.request_id']));
      }
    });
    const init = await app.rpc('initialize', { clientInfo: { name: 'scodex-otlp-log-trace-verification', version: '1.0.0' } });
    assert.match(init.userAgent, /\b0\.170\.0\b/);
    assert.equal(path.resolve(init.codexHome), home);
    app.send({ method: 'initialized' });

    const first = await startThread();
    expectedSamples = first;
    for (const signal of signals) {
      const received = await expect(`${signal} first thread/start export`, () => requests.find(item => item.signal === signal && contains(item, first)));
      checkHeaders(received, 'first', 'first-only');
    }

    await replaceOutput('intentionally not JSON');
    await expect('the live helper rejects the malformed output', () => rejectedHelper);
    const suppressedAt = requests.length;
    const blocked = await startThread();
    expectedSamples = blocked;
    await expect('blocked thread has a locally emitted log and completed RPC span', () => localLogs.has(blocked.logs) && localSpans.has(blocked.traces));
    await delay(suppressionInterval);
    const suppressed = requests.slice(suppressedAt);
    assert.equal(suppressed.length, 0, 'No HTTP exports while the live helper output is invalid');

    await replaceOutput(JSON.stringify({ 'X-Fixture-Generation': 'second' }));
    let nextProbe = 0;
    let probes = 0;
    await expect('the same process refreshes its headers before producing the recovery sample', () => {
      if (requests.some(item => item.signal === 'traces' && item.generation === 'second')) return true;
      if (Date.now() >= nextProbe) {
        app.send({ id: `otel-refresh-${++probes}`, method: 'config/read', params: {} });
        nextProbe = Date.now() + exportInterval;
      }
      return false;
    });
    const recovered = await startThread();
    expectedSamples = recovered;
    for (const signal of signals) {
      const received = await expect(`${signal} recovered thread/start export`, () => requests.find(item => item.signal === signal && contains(item, recovered)));
      checkHeaders(received, 'second', undefined);
    }

    app.child.stdin.end();
    await until('app-server exits after stdin closes', () => app.child.exitCode !== null, 10_000);
    assert.deepEqual(await app.closed, { code: 0, signal: null });
    assert.ifError(collectorError);
    assert.deepEqual(unexpectedRoutes, [], 'No inference, metric, or unexpected route reached the fixture');
    assert.ok(!requests.some(item => contains(item, blocked)), 'Blocked samples were not replayed at recovery or shutdown');
    for (const request of requests) {
      assert.ok(['first', 'second'].includes(request.generation));
      checkHeaders(request, request.generation, request.generation === 'first' ? 'first-only' : undefined);
    }
    result = {
      status: success, upstreamPullRequest: 61028, version: 'codex-cli 0.170.0', executable: binary, sha256: expectedHash,
      mode, protocol, environment: `Windows x64 actual stdio app-server; one PID; loopback-only OTLP HTTP/${protocol}; isolated CODEX_HOME; no model turn`,
      refreshIntervalMs: refreshInterval, configuredExportIntervalMs: exportInterval, suppressionIntervalMs: suppressionInterval,
      localCatalogReads: catalogReads, localTurnCostProbes: costProbes, unexpectedRequests: unexpectedRouteCount, diagnosticCaptureLimits: { requests: 16, unexpectedRoutes: 8 }, exitCode: 0,
      requestSummary: requests.map(({ signal, generation, retired, staticHeader, contentType, payloadBytes }) => ({ signal, generation, retired, staticHeader, contentType, payloadBytes })),
      checks: signals.flatMap(signal => [
        { status: success, signal, scenario: 'Initial export has helper override and preserved static header', sampleId: first[signal], generation: 'first', retiredHeader: 'first-only' },
        { status: success, signal, scenario: 'Malformed helper output suppresses the locally generated sample without fallback or replay', sampleId: blocked[signal], localEventObserved: true, requestsDuringSuppression: suppressed.filter(item => item.signal === signal).length, replayedAfterSuppression: false },
        { status: success, signal, scenario: 'Same process recovers with refreshed headers and removes the retired header', sampleId: recovered[signal], generation: 'second', retiredHeader: null },
      ]),
      notTested: [...(mode === 'json' ? ['HTTP/protobuf logs and traces'] : ['HTTP/JSON logs and traces regression']), 'gRPC', 'Managed credentials and external collectors', 'Formal CLI entry'],
    };
  } finally {
    if (app) {
      if (app.child.exitCode === null && app.child.signalCode === null) app.child.kill();
      await app.closed;
    }
    await stopListener(collector);
    const resolved = await fs.realpath(fixture);
    assert.equal(resolved, fixture);
    assert.equal(path.dirname(resolved), workspace);
    assert.ok(path.basename(resolved).startsWith('cli-otlp-log-trace-'));
    try {
      await fs.rm(resolved, { recursive: true });
      await assert.rejects(fs.access(resolved), { code: 'ENOENT' });
      if (result) result.fixtureRemoved = true;
    } catch (error) {
      console.error(`Fixture cleanup required: ${resolved} (${error.code || error.message})`);
      if (result) result.cleanupPending = resolved;
    }
  }
  await fs.writeFile(reportPath, `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx' });
  console.log(JSON.stringify({ status: result.status, passed: result.checks.length, reportPath, cleanupPending: result.cleanupPending }));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
