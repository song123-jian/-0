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
const report = path.join(release, 'guardian-approval-routing-verification.json');
const success = '\u6210\u529f';
const original = 'Original fixture content.\n';
const liveMarker = 'SYNC_REVIEW_LIVE_FIXTURE';
const directMarker = 'SYNC_REVIEW_DIRECT_FIXTURE';
const liveCall = 'live_patch_routing';
const directCall = 'direct_patch_routing';
const patch = marker => `*** Begin Patch\n*** Update File: fixture.txt\n@@\n-${original.trimEnd()}\n+${marker}\n*** End Patch`;

function message(index, text) {
  return { type: 'message', id: `msg_${index}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] };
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
  const fixture = await fs.mkdtemp(path.join(root, 'scodex-guardian-routing-'));
  const cwd = path.join(fixture, 'project');
  const home = path.join(fixture, 'home');
  const target = path.join(cwd, 'fixture.txt');
  const traffic = [];
  const notices = [];
  let failure;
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
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const index = traffic.length;
      const subagent = body.client_metadata?.['x-openai-subagent'] ?? null;
      const expectedGuardian = index === 1 || index === 3;
      assert.ok(index < 4 && Array.isArray(body.input), 'exactly four expected Responses requests');
      assert.equal(subagent, expectedGuardian ? 'guardian' : null);
      traffic.push({ subagent, model: body.model });
      if (index === 0) {
        assert.ok(body.tools?.some(tool => tool.type === 'custom' && tool.name === 'apply_patch'), 'actor advertised apply_patch');
        events(res, index, { type: 'custom_tool_call', name: 'apply_patch', call_id: liveCall, input: patch(liveMarker) });
      } else if (expectedGuardian) {
        const marker = index === 1 ? liveMarker : directMarker;
        assert.ok(JSON.stringify(body.input.filter(item => item.role === 'user')).includes(marker), 'Guardian received the intended patch');
        events(res, index, message(index, JSON.stringify({ outcome: 'deny', risk_level: 'low', user_authorization: 'low', rationale: marker })));
      } else {
        const output = body.input.find(item => item.type === 'custom_tool_call_output' && item.call_id === liveCall);
        assert.match(JSON.stringify(output ?? ''), /reject|denied|not approved/i, 'actor received the refusal');
        events(res, index, message(index, 'No fixture file was modified.'));
      }
    } catch (error) { failure ||= error; if (!res.headersSent) res.writeHead(500); res.end(); }
  });

  let app;
  let lines;
  let exit;
  let liveReview;
  let direct;
  try {
    await fs.mkdir(cwd);
    await fs.mkdir(home);
    await fs.writeFile(target, original, { flag: 'wx' });
    const port = await listen(model);
    await fs.writeFile(path.join(home, 'config.toml'), toml.stringify({
      model: 'gpt-5.5', model_provider: 'fixture', approval_policy: 'on-request', approvals_reviewer: 'auto_review',
      sandbox_mode: 'read-only', web_search: 'disabled', project_doc_max_bytes: 0,
      features: { apps: false, guardian_approval: true, guardianv2: false, enable_request_compression: false },
      model_providers: { fixture: { name: 'Loopback fixture', base_url: `http://127.0.0.1:${port}/v1`, wire_api: 'responses', request_max_retries: 0, stream_max_retries: 0 } },
    }), { flag: 'wx' });
    const system = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(SystemRoot|windir|Path|PATHEXT|ComSpec|SYSTEMDRIVE|PROCESSOR_ARCHITECTURE)$/i.test(key)));
    app = appServer(cwd, { ...system, CODEX_HOME: home, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: fixture, TMP: fixture, NO_PROXY: '127.0.0.1' });
    lines = createInterface({ input: app.child.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
      try {
        const event = JSON.parse(line);
        if (event.method) notices.push(event);
      } catch (error) { failure ||= error; }
    });
    const init = await app.rpc('initialize', { clientInfo: { name: 'scodex-guardian-routing', version: '1.0.0' }, capabilities: { experimentalApi: true } });
    assert.match(init.userAgent, /\b0\.170\.0\b/);
    app.send({ method: 'initialized' });
    const { thread } = await app.rpc('thread/start', { cwd, ephemeral: true });
    const { turn } = await app.rpc('turn/start', { threadId: thread.id, input: [{ type: 'text', text: 'Propose the isolated test patch. Do not apply it if it is refused.', text_elements: [] }] });
    const completed = await waitFor('live Guardian turn completion', () => {
      if (failure) throw failure;
      assert.ok(!notices.some(event => event.method === 'item/fileChange/requestApproval'), 'auto-review must not ask the interactive reviewer');
      return notices.find(event => event.method === 'turn/completed' && event.params.turn.id === turn.id)?.params.turn;
    });
    assert.equal(completed.status, 'completed');
    const started = notices.filter(event => event.method === 'item/autoApprovalReview/started' && event.params.turnId === turn.id);
    const reviews = notices.filter(event => event.method === 'item/autoApprovalReview/completed' && event.params.turnId === turn.id);
    assert.equal(started.length, 1);
    assert.equal(reviews.length, 1);
    liveReview = reviews[0].params;
    assert.equal(liveReview.reviewId, started[0].params.reviewId);
    assert.equal(liveReview.review.status, 'denied');
    assert.equal(liveReview.review.rationale, liveMarker);
    assert.equal(liveReview.decisionSource, 'agent');
    assert.equal(await fs.readFile(target, 'utf8'), original);

    await app.rpc('thread/inject_items', { threadId: thread.id, items: [
      { type: 'custom_tool_call', name: 'apply_patch', call_id: directCall, input: patch(directMarker) },
    ] });
    direct = await app.rpc('thread/guardianReview', { threadId: thread.id }, 25_000);
    if (failure) throw failure;
    assert.equal(direct.callId, directCall);
    assert.equal(direct.assessment?.outcome, 'deny');
    assert.equal(direct.assessment?.rationale, directMarker);
    assert.equal(await fs.readFile(target, 'utf8'), original);
    assert.deepEqual(traffic.map(item => item.subagent), [null, 'guardian', null, 'guardian']);
    assert.ok(traffic[1].model, 'reviewer model is named');
    assert.equal(traffic[3].model, traffic[1].model, 'same effective reviewer model for both synchronous paths');
  } finally {
    try { if (app) exit = await stopApp(app); }
    finally {
      lines?.close();
      await stopListener(model);
      const resolved = await fs.realpath(fixture);
      assert.equal(path.dirname(resolved), root);
      assert.match(path.basename(resolved), /^scodex-guardian-routing-[A-Za-z0-9]+$/);
      await fs.rm(resolved, { recursive: true });
      await assert.rejects(fs.access(resolved), { code: 'ENOENT' });
    }
  }
  assert.equal(exit.code, 0, JSON.stringify(exit));
  await fs.writeFile(report, JSON.stringify({
    status: success, upstreamPullRequest: 60784, version: '0.170.0', executable, sha256,
    environment: `Windows x64, Node ${process.version}, actual stdio app-server, isolated read-only project, loopback Responses SSE`,
    cliExit: exit, fixtureRemoved: true, traffic,
    checks: [
      { status: success, name: 'Live approval routes to the synchronous Guardian, not the interactive reviewer', reviewerDecision: liveReview.review.status, linkedLifecycleEvents: true, completedTurn: true, fileUnchanged: true },
      { status: success, name: 'Recorded review selects the same Guardian role and model', callId: direct.callId, reviewerDecision: direct.assessment.outcome, model: traffic[3].model, fileUnchanged: true },
    ],
  }, null, 2) + '\n', { flag: 'wx' });
  console.log(`${success} 2/2: ${report}`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
