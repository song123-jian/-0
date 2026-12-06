const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { appServer, waitFor } = require('./codex-package-tui-shortcuts.cjs');
const { listen, sendSse, stopListener, until } = require('./codex-package-recovery-reconnect.cjs');

const release = path.resolve(__dirname, '../release/round-1.3.81/cli-v0.170.0');
const binary = 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe';
const executable = path.join(release, binary);
const output = path.join(release, 'retained-replay-verification.json');
const sha256 = '8d06dc231dba649c7d48d3eecab239c452a1ac498c41dd6492a6f301b90a22ce';
const firstPrompt = 'Keep the isolated replay fixture label alpha.';
const secondPrompt = 'Use the compacted replay fixture once.';
const firstReply = 'Confirmed isolated replay fixture alpha.';
const secondReply = 'Compacted replay fixture resumed.';
const summary = 'Summary marker for the isolated replay fixture.';
const deliveryId = 'msg_fixture_delivery';
const deliveryText = 'A confirmed assistant delivery for the isolated replay fixture.';

function assistant(id, text) {
  return { id, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] };
}

function recordSource(turn, messageId, ordinal, value) {
  return {
    id: { message_id: messageId, turn_id: turn, role: 'assistant' },
    revision: { id: `retained_item${String(value).padStart(3, '0')}`, id_allocation: { prefix: 'retained', salt: 'item', ordinal, value } },
    complete: true,
  };
}

function hasText(input, text) {
  return input.some(item => item.type === 'message' && item.content?.some(part => part.text?.includes(text)));
}

async function readRows(file) {
  const raw = await fs.readFile(file, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
  // The file writer may still be appending its final line.
  return raw.slice(0, raw.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(line => JSON.parse(line));
}

async function seedRecord(file, fixture, payload, metadata) {
  const resolved = await fs.realpath(file);
  const relative = path.relative(fixture, resolved);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'Synthetic rollout must be inside the isolated fixture');
  const rows = await readRows(file);
  const ordinal = rows.at(-1)?.ordinal;
  assert.ok(Number.isSafeInteger(ordinal) && ordinal >= 0, 'Existing owned rollout is ordinal-versioned');
  await fs.appendFile(resolved, `${JSON.stringify({ timestamp: new Date().toISOString(), ordinal: ordinal + 1, type: 'response_item', payload, metadata })}\n`);
}

function retainedEntry(checkpoint, messageId) {
  return checkpoint.retained_context?.assistant_messages?.find(entry => entry.message_id === messageId);
}

async function main() {
  await assert.rejects(fs.access(output), { code: 'ENOENT' });
  const digest = createHash('sha256');
  for await (const bytes of createReadStream(executable)) digest.update(bytes);
  assert.equal(digest.digest('hex'), sha256, 'Published CLI candidate identity');
  const workspace = await fs.realpath(path.resolve(__dirname, '../..'));
  const fixture = await fs.mkdtemp(path.join(workspace, 'cli-replay-'));
  const fixtureConfig = path.join(fixture, 'ch');
  const project = path.join(fixture, 'project');
  const env = { SystemRoot: process.env.SystemRoot, CODEX_HOME: fixtureConfig };
  const owned = [];
  const requests = [];
  const fixtureProblems = [];
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/responses') { res.writeHead(404).end(); return; }
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1_000_000) { res.writeHead(413).end(); return; }
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks));
      assert.ok(Array.isArray(body.input));
      requests.push(body.input);
      const serial = requests.length;
      const compacting = hasText(body.input, 'CONTEXT CHECKPOINT COMPACTION');
      const text = compacting ? summary : hasText(body.input, secondPrompt) ? secondReply : firstReply;
      const item = assistant(`msg_fixture_${serial}`, text);
      const response = { id: `resp_fixture_${serial}`, object: 'response', status: 'completed', output: [item] };
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      sendSse(res, { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
        { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response });
      res.end();
    } catch (error) {
      fixtureProblems.push(error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  let report;
  let stage = 'fixture setup';
  const openApp = async () => {
    const app = appServer(project, env);
    owned.push(app);
    const init = await app.rpc('initialize', { clientInfo: { name: 'scodex-cli-replay-verification', version: '1.0.0' }, capabilities: { experimentalApi: true } });
    assert.match(init.userAgent, /0\.170\.0/);
    assert.equal(path.resolve(init.codexHome), fixtureConfig);
    app.send({ method: 'initialized' });
    return app;
  };
  const closeApp = async app => {
    app.child.stdin.end();
    await waitFor('app-server stdin shutdown', () => app.child.exitCode !== null, 8_000);
    assert.deepEqual(await app.closed, { code: 0, signal: null });
  };
  try {
    const port = await listen(server);
    await Promise.all([fs.mkdir(fixtureConfig), fs.mkdir(project)]);
    await fs.writeFile(path.join(fixtureConfig, 'config.toml'), [
      'model = "gpt-5.5"', 'model_provider = "fixture"', 'approval_policy = "never"', 'sandbox_mode = "read-only"',
      'project_doc_max_bytes = 0', 'web_search = "disabled"', '[windows]', 'sandbox = "unelevated"', '[model_providers.fixture]',
      'name = "Local replay verification"', `base_url = "http://127.0.0.1:${port}/v1"`, 'wire_api = "responses"',
      'request_max_retries = 0', 'stream_max_retries = 0', '',
    ].join('\n'));
    const origin = await openApp();
    stage = 'live retained reply';
    const { thread } = await origin.rpc('thread/start', { cwd: project, runtimeWorkspaceRoots: [project] });
    assert.equal(path.resolve(thread.cwd), project);
    const rollout = thread.path;
    const turn = async (app, text, reply) => {
      const { turn: created } = await app.rpc('turn/start', { threadId: thread.id, input: [{ type: 'text', text, text_elements: [] }] });
      return until('complete turn persisted', async () => {
        if (fixtureProblems.length) throw fixtureProblems[0];
        const rows = await readRows(rollout);
        const event = rows.find(row => row.type === 'event_msg' && row.payload.type === 'task_complete' && row.payload.turn_id === created.id);
        if (!event) return;
        assert.equal(event.payload.last_agent_message, reply);
        return created.id;
      });
    };
    const firstTurn = await turn(origin, firstPrompt, firstReply);
    await closeApp(origin);
    const live = (await readRows(rollout)).find(row => row.type === 'response_item' && row.payload.id === 'msg_fixture_1');
    const liveSource = live?.metadata?.retained_source;
    assert.equal(liveSource?.id.turn_id, firstTurn);
    assert.equal(liveSource?.complete, true);
    assert.ok(liveSource.revision);
    stage = 'first resume with an older-format delivered item';
    const deliverySource = recordSource(firstTurn, deliveryId, 25, 7);
    await seedRecord(rollout, fixture, {
      ...assistant(deliveryId, deliveryText), internal_chat_message_metadata_passthrough: { turn_id: firstTurn },
    }, { user_input_order: 12, delivered_assistant_message: 'codex:code-mode-delivery:v1:complete', retained_source: deliverySource });
    const resume = async app => {
      const resumed = await app.rpc('thread/resume', { threadId: thread.id });
      assert.equal(resumed.thread.id, thread.id);
      assert.equal(path.resolve(resumed.thread.cwd), project);
    };
    const compact = async (app, count) => {
      await app.rpc('thread/compact/start', { threadId: thread.id });
      return until('durable compaction checkpoint', async () => {
        if (fixtureProblems.length) throw fixtureProblems[0];
        const rows = await readRows(rollout);
        const checkpoints = rows.filter(row => row.type === 'compacted');
        if (checkpoints.length < count) return;
        assert.equal(checkpoints.length, count);
        assert.ok(checkpoints.at(-1).payload.message.includes(summary));
        return checkpoints.at(-1).payload;
      });
    };
    const initialResume = await openApp();
    await resume(initialResume);
    const first = await compact(initialResume, 1);
    await closeApp(initialResume);
    const firstDelivery = retainedEntry(first, deliveryId);
    assert.equal(firstDelivery?.text, deliveryText, 'First compaction preserves delivered assistant evidence');
    assert.deepEqual(firstDelivery.revision, deliverySource.revision);
    assert.deepEqual(retainedEntry(first, liveSource.id.message_id)?.revision, liveSource.revision);
    assert.equal(first.resume_metadata.next_item_ordinal, 26);
    assert.ok(first.window_id && first.first_window_id);
    stage = 'resume from compacted history with a later local allocation';
    await seedRecord(rollout, fixture, {
      ...assistant('msg_item008', 'One local response after the compaction checkpoint.'),
      id_allocation: { prefix: 'msg', salt: 'item', ordinal: 30, value: 8 },
      internal_chat_message_metadata_passthrough: { turn_id: firstTurn },
    }, { user_input_order: 13, guardian_sources: [recordSource('external-turn', 'msg_external', 300, 9)] });
    const compactedResume = await openApp();
    await resume(compactedResume);
    const resumedTurn = await turn(compactedResume, secondPrompt, secondReply);
    assert.notEqual(resumedTurn, firstTurn);
    const resumingRequest = requests.find(input => hasText(input, secondPrompt) && !hasText(input, 'CONTEXT CHECKPOINT COMPACTION'));
    assert.ok(resumingRequest && hasText(resumingRequest, summary), 'Model continuation receives the saved summary');
    const second = await compact(compactedResume, 2);
    await closeApp(compactedResume);
    assert.deepEqual(retainedEntry(second, deliveryId), firstDelivery);
    assert.deepEqual(retainedEntry(second, liveSource.id.message_id)?.revision, liveSource.revision);
    assert.equal(second.resume_metadata.next_item_ordinal, 31, 'Local ordinal 30 advances the cursor without adopting foreign ordinal 300');
    assert.deepEqual(second.previous_window_id, first.window_id);
    assert.deepEqual(second.first_window_id, first.first_window_id);
    assert.equal(second.window_number, first.window_number + 1);
    assert.notDeepEqual(second.window_id, first.window_id);
    assert.equal(requests.length, 4, 'Two regular turns and two explicit compactions');
    report = {
      status: '成功', version: 'codex-cli 0.170.0', sha256, executable: binary, upstreamPullRequests: [60839, 60942],
      environment: 'Actual Windows x64 app-server, three fresh processes, isolated project and CODEX_HOME, scripted localhost model output',
      checks: [
        { status: '成功', name: 'Retained live reply and legacy-wire delivered assistant revisions survive replay and compaction', threadId: thread.id, firstTurn, resumedTurn,
          liveRevision: liveSource.revision, deliveredRevision: firstDelivery.revision, replayedDelivery: retainedEntry(second, deliveryId).revision },
        { status: '成功', name: 'Durable item cursor resumes at 26 and advances to 31 without adopting a foreign ordinal', checkpointCursors: [first.resume_metadata.next_item_ordinal, second.resume_metadata.next_item_ordinal], omittedForeignOrdinal: 300 },
        { status: '成功', name: 'Resume restores the prior context window and the next compaction advances it once', first: first.window_id, nextPrevious: second.previous_window_id, next: second.window_id, windowNumbers: [first.window_number, second.window_number] },
      ],
      notTested: ['live inter-agent delivery capture', 'older binary round-trip', 'remote compaction and Cloud', 'formal CLI entry'],
    };
  } catch (error) {
    for (const app of owned) if (app.stderr()) console.error(app.stderr());
    throw Error(`Retained history verification at ${stage}`, { cause: error });
  } finally {
    for (const app of owned) {
      if (app.child.exitCode === null && app.child.signalCode === null) app.child.kill();
      await app.closed;
    }
    await stopListener(server);
    assert.equal(await fs.realpath(fixture), fixture);
    assert.equal(path.dirname(fixture), workspace);
    try {
      await fs.rm(fixture, { recursive: true });
      await assert.rejects(fs.access(fixture), { code: 'ENOENT' });
    } catch (error) {
      console.error(`Fixture cleanup required: ${fixture} (${error.code || error.message})`);
      if (report) report.cleanupPending = fixture;
    }
  }
  await fs.writeFile(output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  console.log(JSON.stringify({ status: report.status, passed: report.checks.length, output, cleanupPending: report.cleanupPending }));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
