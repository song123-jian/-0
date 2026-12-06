const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const toml = require('@iarna/toml');
const { appServer } = require('./codex-package-tui-shortcuts.cjs');
const { listen, sendSse, stopListener } = require('./codex-package-recovery-reconnect.cjs');

const release = path.resolve(__dirname, '../release/round-1.3.81/cli-v0.170.0');
const executable = 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe';
const sha256 = '8d06dc231dba649c7d48d3eecab239c452a1ac498c41dd6492a6f301b90a22ce';
const report = path.join(release, 'guardian-review-history-verification.json');
const success = '\u6210\u529f';
const original = 'Original fixture content.\n';
const cases = [
  { thread: 'a', callId: 'review_a1', line: 'PATCH_FIXTURE_ALPHA_FIRST', rationale: 'REVIEW_FIXTURE_ALPHA_FIRST', outcome: 'allow' },
  { thread: 'b', callId: 'review_b1', line: 'PATCH_FIXTURE_BETA_FIRST', rationale: 'REVIEW_FIXTURE_BETA_FIRST', outcome: 'deny' },
  { thread: 'a', callId: 'review_a2', line: 'PATCH_FIXTURE_ALPHA_SECOND', rationale: 'REVIEW_FIXTURE_ALPHA_SECOND', outcome: 'deny' },
];

function output(res, scenario, index) {
  const decision = JSON.stringify({ outcome: scenario.outcome, risk_level: 'low', user_authorization: 'high', rationale: scenario.rationale });
  const item = { type: 'message', role: 'assistant', id: `msg_review_${index}`, status: 'completed', content: [{ type: 'output_text', text: decision, annotations: [] }] };
  const envelope = { id: `resp_review_${index}`, object: 'response', status: 'completed', output: [item] };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  sendSse(res,
    { type: 'response.created', response: { ...envelope, status: 'in_progress', output: [] } },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: envelope });
  res.end();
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
  await assert.rejects(fs.access(report), { code: 'ENOENT' });
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path.join(release, executable))) hash.update(chunk);
  assert.equal(hash.digest('hex'), sha256, 'CLI candidate identity');

  const root = await fs.realpath(os.tmpdir());
  const fixture = await fs.mkdtemp(path.join(root, 'scodex-guardian-history-'));
  const home = path.join(fixture, 'home');
  const projects = { a: path.join(fixture, 'alpha'), b: path.join(fixture, 'beta') };
  const requests = [];
  let fixtureError;
  const model = http.createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/responses') return res.writeHead(404).end();
      let bytes = 0;
      const chunks = [];
      for await (const chunk of req) {
        bytes += chunk.length;
        assert.ok(bytes < 2_000_000, 'fixture request size');
        chunks.push(chunk);
      }
      const { input } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const index = requests.length;
      const scenario = cases[index];
      assert.ok(scenario, 'unexpected review or duplicate model request');
      assert.ok(Array.isArray(input), 'reviewer input is present');
      const user = JSON.stringify(input.filter(item => item.type === 'message' && item.role === 'user'));
      const assistant = JSON.stringify(input.filter(item => item.type === 'message' && item.role === 'assistant'));
      assert.ok(user.includes(scenario.line), 'current planned action reaches the reviewer');
      requests.push({ user, assistant, all: JSON.stringify(input) });
      output(res, scenario, index);
    } catch (error) { fixtureError ||= error; if (!res.headersSent) res.writeHead(500); res.end(); }
  });

  const threads = {};
  const assessments = [];
  let app;
  let exit;
  try {
    await fs.mkdir(home);
    for (const cwd of Object.values(projects)) {
      await fs.mkdir(cwd);
      await fs.writeFile(path.join(cwd, 'fixture.txt'), original, { flag: 'wx' });
    }
    const port = await listen(model);
    await fs.writeFile(path.join(home, 'config.toml'), toml.stringify({
      model: 'gpt-5.5', model_provider: 'fixture', approval_policy: 'on-request', approvals_reviewer: 'auto_review',
      sandbox_mode: 'read-only', web_search: 'disabled', project_doc_max_bytes: 0,
      features: { apps: false },
      model_providers: { fixture: { name: 'Loopback reviewer fixture', base_url: `http://127.0.0.1:${port}/v1`, wire_api: 'responses', request_max_retries: 0, stream_max_retries: 0 } },
    }), { flag: 'wx' });
    const system = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(SystemRoot|windir|Path|PATHEXT|ComSpec|SYSTEMDRIVE|PROCESSOR_ARCHITECTURE)$/i.test(key)));
    app = appServer(fixture, { ...system, CODEX_HOME: home, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: fixture, TMP: fixture, NO_PROXY: '127.0.0.1' });
    const initialized = await app.rpc('initialize', { clientInfo: { name: 'scodex-guardian-review-history', version: '1.0.0' }, capabilities: { experimentalApi: true } });
    assert.match(initialized.userAgent, /\b0\.170\.0\b/);
    app.send({ method: 'initialized' });
    for (const [key, cwd] of Object.entries(projects)) {
      const { thread } = await app.rpc('thread/start', { cwd, ephemeral: true });
      threads[key] = thread.id;
    }
    assert.notEqual(threads.a, threads.b);
    for (const [index, scenario] of cases.entries()) {
      const threadId = threads[scenario.thread];
      const patch = `*** Begin Patch\n*** Update File: fixture.txt\n@@\n-${original.trimEnd()}\n+${scenario.line}\n*** End Patch`;
      const items = index < 2
        ? [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Assess this isolated test patch without applying it.' }] }]
        : [{ type: 'custom_tool_call_output', call_id: cases[0].callId, output: 'REVIEW_FIXTURE_NO_WRITE' }];
      items.push({ type: 'custom_tool_call', call_id: scenario.callId, name: 'apply_patch', input: patch });
      await app.rpc('thread/inject_items', { threadId, items });
      const result = await app.rpc('thread/guardianReview', { threadId }, 25_000);
      if (fixtureError) throw fixtureError;
      assert.equal(result.callId, scenario.callId);
      assert.equal(result.assessment?.outcome, scenario.outcome);
      assert.equal(result.assessment?.rationale, scenario.rationale);
      assert.equal(requests.length, index + 1);
      for (const cwd of Object.values(projects)) assert.equal(await fs.readFile(path.join(cwd, 'fixture.txt'), 'utf8'), original);
      assessments.push({ callId: scenario.callId, thread: scenario.thread, outcome: result.assessment.outcome });
    }
    const [aFirst, bFirst, aNext] = requests;
    assert.ok(!aFirst.assistant.includes(cases[0].rationale));
    assert.ok(bFirst.user.includes('TRANSCRIPT START'), 'independent thread starts with a fresh review');
    assert.ok(!bFirst.all.includes(cases[0].rationale) && !bFirst.all.includes(cases[0].line), 'review and action from alpha do not leak into beta');
    assert.ok(aNext.assistant.includes(cases[0].rationale), 'the second alpha request includes the first actual reviewer response');
    assert.ok(aNext.user.includes('TRANSCRIPT DELTA START') && aNext.user.includes('REVIEW_FIXTURE_NO_WRITE'), 'the follow-up supplies only new parent evidence');
    assert.ok(!aNext.all.includes(cases[1].rationale) && !aNext.all.includes(cases[1].line), 'alpha does not inherit the interleaved beta review');
  } finally {
    try { if (app) exit = await stopApp(app); }
    finally {
      await stopListener(model);
      const resolved = await fs.realpath(fixture);
      assert.equal(path.dirname(resolved), root);
      assert.match(path.basename(resolved), /^scodex-guardian-history-[A-Za-z0-9]+$/);
      await fs.rm(resolved, { recursive: true });
      await assert.rejects(fs.access(resolved), { code: 'ENOENT' });
    }
  }
  assert.equal(exit.code, 0, JSON.stringify(exit));
  const checks = [
    { status: success, name: 'Sequential review reuses prior reviewer response and a transcript delta', calls: ['review_a1', 'review_a2'], priorReviewerResponsePresent: true, transcriptDeltaPresent: true },
    { status: success, name: 'Interleaved thread starts fresh and does not share review or action history', calls: ['review_a1', 'review_b1', 'review_a2'], historyIsolatedInBothDirections: true },
    { status: success, name: 'Direct decisions do not apply the proposed patches, including an allow decision', assessments, unchangedFiles: 2 },
  ];
  await fs.writeFile(report, JSON.stringify({
    status: success, upstreamPullRequest: 61163, version: '0.170.0', executable, sha256,
    environment: `Windows x64, Node ${process.version}, actual stdio app-server, two isolated ephemeral threads, loopback SSE reviewer responses`,
    reviewerRequests: requests.length, cliExit: exit, fixtureRemoved: true, checks,
  }, null, 2) + '\n', { flag: 'wx' });
  console.log(`${success} ${checks.length}/3: ${report}`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
