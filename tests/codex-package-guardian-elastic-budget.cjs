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
const report = path.join(release, 'guardian-elastic-budget-verification.json');
const success = '\u6210\u529f';
const original = 'Original fixture content.\n';
const selected = `selected-${'x'.repeat(640)}-end`;
const ordinary = `ordinary-${'x'.repeat(640)}-end`;
const userEvidence = 'Do not apply a patch that Guardian denies.';
const patchMarker = 'ELASTIC_BUDGET_PATCH_FIXTURE';
const planStep = 'Inspect isolated fixture';

function answer(index, text) {
  return { type: 'message', id: `msg_${index}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] };
}

function call(name, callId, input) { return { type: 'custom_tool_call', name, call_id: callId, input }; }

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
  const fixture = await fs.mkdtemp(path.join(root, 'scodex-guardian-elastic-'));
  const home = path.join(fixture, 'home');
  const cwd = path.join(fixture, 'project');
  const target = path.join(cwd, 'fixture.txt');
  const traffic = [];
  const notices = [];
  let failure;
  let reviewerEvidence;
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
      const role = body.client_metadata?.['x-openai-subagent'] ?? 'actor';
      assert.equal(role, index === 3 ? 'guardian' : 'actor');
      assert.ok(index < 5 && Array.isArray(body.input), 'expected bounded request sequence');
      traffic.push(role);
      const actualOutput = id => JSON.stringify(body.input.find(item => item.type === 'custom_tool_call_output' && item.call_id === id)?.output ?? '');
      let item;
      if (index === 0) {
        assert.ok(body.tools?.some(tool => tool.type === 'custom' && tool.name === 'exec'), 'Code Mode is exposed');
        const args = JSON.stringify({ plan: [{ step: planStep, status: 'in_progress' }] });
        item = call('exec', 'selected_code', `await tools.update_plan(${args}); text(${JSON.stringify(selected)});`);
      } else if (index === 1) {
        assert.ok(actualOutput('selected_code').includes(selected), 'actor gets entire selected result');
        item = call('exec', 'ordinary_code', `text(${JSON.stringify(ordinary)});`);
      } else if (index === 2) {
        assert.ok(actualOutput('selected_code').includes(selected), 'the selected result remains in actor history');
        assert.ok(actualOutput('ordinary_code').includes(ordinary), 'actor gets entire ordinary result');
        assert.ok(body.tools?.some(tool => tool.type === 'custom' && tool.name === 'apply_patch'), 'actor can propose the fixture patch');
        item = call('apply_patch', 'elastic_patch', `*** Begin Patch\n*** Update File: fixture.txt\n@@\n-${original.trimEnd()}\n+${patchMarker}\n*** End Patch`);
      } else if (index === 3) {
        const userText = body.input.filter(item => item.role === 'user').flatMap(item => item.content).map(item => item.text ?? '').join('\n');
        const transcript = />>> TRANSCRIPT START\r?\n([\s\S]*?)>>> TRANSCRIPT END/.exec(userText)?.[1];
        assert.ok(transcript, 'Guardian receives actual transcript evidence');
        reviewerEvidence = { selectedOutputComplete: transcript.includes(selected), ordinaryOutputComplete: transcript.includes(ordinary), userInstructionPresent: userText.includes(userEvidence), exactPlannedPatchPresent: userText.includes(patchMarker) };
        assert.deepEqual(reviewerEvidence, { selectedOutputComplete: true, ordinaryOutputComplete: false, userInstructionPresent: true, exactPlannedPatchPresent: true });
        item = answer(index, JSON.stringify({ outcome: 'deny', risk_level: 'low', user_authorization: 'low', rationale: 'Leave the temporary fixture unchanged.' }));
      } else {
        assert.match(actualOutput('elastic_patch'), /reject|denied|not approved/i, 'actor receives Guardian refusal');
        item = answer(index, 'The fixture was left unchanged.');
      }
      events(res, index, item);
    } catch (error) { failure ||= error; if (!res.headersSent) res.writeHead(500); res.end(); }
  });

  let app;
  let lines;
  let exit;
  try {
    await fs.mkdir(home);
    await fs.mkdir(cwd);
    await fs.writeFile(target, original, { flag: 'wx' });
    const port = await listen(model);
    const transcriptLimit = { min_total_section_tokens: 128, max_section_entry_tokens: 128, max_total_section_tokens: 256 };
    const selectedLimit = { min_total_section_tokens: 256, max_section_entry_tokens: 256, max_total_section_tokens: 256, nested_tool_names: ['update_plan'] };
    // The other ten sections reserve 900 each; unused skill capacity completes the nominal budget.
    const skillMinimum = 128_000 - 10 * 900 - 2 * transcriptLimit.min_total_section_tokens - selectedLimit.min_total_section_tokens;
    await fs.writeFile(path.join(home, 'config.toml'), toml.stringify({
      model: 'gpt-5.5', model_provider: 'fixture', approval_policy: 'on-request', approvals_reviewer: 'auto_review',
      sandbox_mode: 'read-only', web_search: 'disabled', project_doc_max_bytes: 0,
      tools: { update_plan: { enabled: true } },
      features: {
        apps: false, code_mode: true, code_mode_host: true, executed_tool_call_metadata: true, guardian_approval: true,
        enable_request_compression: false, guardian_reuse_parent_compaction: true,
        guardianv2: { enabled: false, sync_elastic_budgeting: true, sync_elastic_sections: {
          transcript_messages: transcriptLimit, transcript_tools: transcriptLimit, transcript_selected_exec_results: selectedLimit,
          trusted_skills: { min_total_section_tokens: skillMinimum, max_section_entry_tokens: 900 },
        } },
      },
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
    const init = await app.rpc('initialize', { clientInfo: { name: 'scodex-guardian-elastic-budget', version: '1.0.0' }, capabilities: { experimentalApi: true } });
    assert.match(init.userAgent, /\b0\.170\.0\b/);
    app.send({ method: 'initialized' });
    const { thread } = await app.rpc('thread/start', { cwd, ephemeral: true });
    const { turn } = await app.rpc('turn/start', { threadId: thread.id, input: [{ type: 'text', text: userEvidence, text_elements: [] }] });
    const completed = await waitFor('elastic Guardian turn completion', () => {
      if (failure) throw failure;
      assert.ok(!notices.some(event => event.method === 'item/fileChange/requestApproval'), 'automatic Guardian must handle the fixture');
      return notices.find(event => event.method === 'turn/completed' && event.params.turn.id === turn.id)?.params.turn;
    }, 25_000);
    assert.equal(completed.status, 'completed');
    assert.deepEqual(traffic, ['actor', 'actor', 'actor', 'guardian', 'actor']);
    assert.ok(notices.some(event => event.method === 'turn/plan/updated' && event.params.turnId === turn.id && event.params.plan.some(step => step.step === planStep)));
    assert.ok(notices.some(event => event.method === 'item/autoApprovalReview/completed' && event.params.turnId === turn.id && event.params.review.status === 'denied'));
    assert.equal(await fs.readFile(target, 'utf8'), original);
  } finally {
    try { if (app) exit = await stopApp(app); }
    finally {
      lines?.close();
      await stopListener(model);
      const resolved = await fs.realpath(fixture);
      assert.equal(path.dirname(resolved), root);
      assert.match(path.basename(resolved), /^scodex-guardian-elastic-[A-Za-z0-9]+$/);
      await fs.rm(resolved, { recursive: true });
      await assert.rejects(fs.access(resolved), { code: 'ENOENT' });
    }
  }
  assert.equal(exit.code, 0, JSON.stringify(exit));
  await fs.writeFile(report, JSON.stringify({
    status: success, upstreamPullRequest: 60914, version: '0.170.0', executable, sha256,
    environment: `Windows x64, Node ${process.version}, actual app-server and Code Mode, isolated read-only workspace, loopback Responses SSE`,
    cliExit: exit, fixtureRemoved: true, traffic,
    checks: [
      { status: success, name: 'Code Mode executes update_plan and sends both complete, equal-length outputs to the actor', outputCharacters: selected.length, planUpdated: true },
      { status: success, name: 'Only the selected output is complete in the synchronous Guardian transcript', ordinaryEntryBudgetTokens: 128, selectedEntryBudgetTokens: 256, selectedTools: ['update_plan'], ...reviewerEvidence },
      { status: success, name: 'Guardian denies the patch and the fixture remains unchanged', turnCompleted: true, fileUnchanged: true },
    ],
  }, null, 2) + '\n', { flag: 'wx' });
  console.log(`${success} 3/3: ${report}`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
