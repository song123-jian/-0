const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { launch, openClient, stopProcess, stopListener, listen, sendSse, until } = require('./codex-package-recovery-reconnect.cjs');

const release = path.resolve(__dirname, '../release/round-1.3.81/cli-v0.170.0');
const executable = path.join(release, 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe');
const output = path.join(release, 'daemon-recovery-publication-verification.json');
const expectedHash = '8d06dc231dba649c7d48d3eecab239c452a1ac498c41dd6492a6f301b90a22ce';
const replyText = 'The interrupted fixture continued.';

async function main() {
  await assert.rejects(fs.access(output), { code: 'ENOENT' });
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(executable)) hash.update(chunk);
  assert.equal(hash.digest('hex'), expectedHash);
  const version = execFileSync(executable, ['--version'], { timeout: 10_000, windowsHide: true }).toString().trim();
  assert.equal(version, 'codex-cli 0.170.0');

  const root = await fs.realpath(release);
  const fixture = await fs.mkdtemp(path.join(root, 'rp-'));
  const home = path.join(fixture, 'home');
  const cwd = path.join(fixture, 'project');
  const temp = path.join(fixture, 'tmp');
  const snapshot = path.join(home, 'app-server-daemon', 'loaded-threads.json');
  const env = { SystemRoot: process.env.SystemRoot, CODEX_HOME: home, USERPROFILE: home, HOME: home, TEMP: temp, TMP: temp };
  const owned = new Set();
  const bridges = new Set();
  const requests = [];
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/responses') { res.writeHead(404).end(); return; }
    try {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 1_000_000) { res.writeHead(413).end(); return; }
      }
      const body = JSON.parse(raw);
      const id = `resp_${requests.length + 1}`;
      requests.push({ body, res, id });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      sendSse(res, { type: 'response.created', response: { id, object: 'response', status: 'in_progress', output: [] } });
    } catch {
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
  const startServer = async (name, managed = false) => {
    const socket = path.join(fixture, name, 'rpc.sock');
    assert.ok(Buffer.byteLength(socket) < 108);
    const args = ['app-server', '--listen', `unix://${socket}`, ...(managed ? ['--managed-daemon'] : [])];
    const handle = await launch(cwd, env, owned, args);
    handle.child.stdout.resume();
    await until(`listen ${name}`, async () => {
      assert.equal(handle.child.exitCode, null, `Candidate ${name} startup: ${handle.errorTail}`);
      return fs.access(socket).then(() => true, () => false);
    });
    return { ...handle, socket };
  };
  const connect = handle => openClient(handle, cwd, env, owned, bridges);
  let db;
  let report;
  try {
    const port = await listen(server);
    await Promise.all([fs.mkdir(path.dirname(snapshot), { recursive: true }), fs.mkdir(cwd), fs.mkdir(temp)]);
    await fs.writeFile(path.join(home, 'config.toml'), [
      'model = "gpt-5.5"', 'model_provider = "fixture"', 'model_reasoning_effort = "low"',
      'approval_policy = "never"', 'sandbox_mode = "read-only"', 'project_doc_max_bytes = 0', 'web_search = "disabled"',
      '[model_providers.fixture]', 'name = "Loopback verification"', `base_url = "http://127.0.0.1:${port}/v1"`,
      'wire_api = "responses"', 'request_max_retries = 0', 'stream_max_retries = 0', '',
    ].join('\n'), { flag: 'wx' });
    const original = await startServer('seed');
    const seed = await connect(original);
    const started = await seed.rpc('thread/start', { cwd, historyMode: 'paginated', runtimeWorkspaceRoots: [cwd] });
    const threadId = started.thread.id;
    const { turn: { id: originalId } } = await seed.rpc('turn/start', {
      threadId, input: [{ type: 'text', text: 'Continue the isolated fixture.', text_elements: [] }],
    });
    await until('original model request', () => requests[0]);
    const { thread: originalThread } = await seed.rpc('thread/read', { threadId, includeTurns: true });
    assert.equal(originalThread.turns.at(-1)?.id, originalId);
    const rollout = await fs.realpath(originalThread.path);
    assert.ok(rollout.startsWith(home + path.sep));
    await stopProcess(original);

    const file = await fs.realpath(path.join(home, 'thread_history_1.sqlite'));
    assert.equal(path.dirname(file), home);
    db = new DatabaseSync(file);
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    const turnRows = db.prepare('SELECT turn_id, status FROM thread_turns WHERE thread_id = ? ORDER BY rollout_ordinal');
    const rows = () => turnRows.all(threadId).map(row => [row.turn_id, row.status]);
    assert.deepEqual(rows(), [[originalId, 'inProgress']]);
    const sqlString = value => db.prepare('SELECT quote(?) AS literal').get(value).literal;
    // Delay the first projection of the new turn only. The old abort can commit normally.
    db.exec(`CREATE TRIGGER delay_recovery_start BEFORE INSERT ON thread_turns
      WHEN NEW.thread_id = ${sqlString(threadId)} AND NEW.turn_id <> ${sqlString(originalId)} AND NEW.status = 'inProgress'
      AND NOT EXISTS (SELECT 1 FROM thread_turns WHERE thread_id = NEW.thread_id AND turn_id = NEW.turn_id)
      BEGIN
        SELECT CASE WHEN (WITH RECURSIVE n(x) AS (VALUES(0) UNION ALL SELECT x+1 FROM n WHERE x < 40000000)
          SELECT sum(x) FROM n) <> 800000020000000 THEN RAISE(ABORT, 'invalid fixture barrier') END;
      END;`);
    const localEnvironment = { environmentId: 'local', cwd: started.cwd, runtimeWorkspaceRoots: started.runtimeWorkspaceRoots };
    await fs.writeFile(snapshot, JSON.stringify([threadId, `codex-interrupted-v1:${JSON.stringify({
      interrupted: { [threadId]: { turn_id: originalId, local_environment: localEnvironment } },
    })}`]), { flag: 'wx' });

    const client = await connect(await startServer('recover', true));
    const recoveryId = await until('new start in canonical history before its projection', async () => {
      const text = await fs.readFile(rollout, 'utf8');
      const events = text.slice(0, text.lastIndexOf('\n')).split('\n').map(line => JSON.parse(line))
        .filter(line => line.type === 'event_msg').map(line => line.payload);
      const abortAt = events.findIndex(e => e.type === 'turn_aborted' && e.turn_id === originalId);
      if (abortAt === -1) return undefined;
      return events.slice(abortAt + 1).find(e => ['task_started', 'turn_started'].includes(e.type) && e.turn_id !== originalId)?.turn_id;
    });
    await assert.rejects(fs.access(snapshot), { code: 'ENOENT' });
    assert.deepEqual(rows(), [[originalId, 'interrupted']], 'Old abort was projected; the new start was not');
    assert.equal(requests.length, 1);
    assert.ok((await client.rpc('thread/loaded/list', {})).data.includes(threadId));
    const resumed = await client.rpc('thread/resume', { threadId, excludeTurns: true, config: { model_reasoning_effort: 'medium' } });
    assert.equal(resumed.thread.id, threadId);
    assert.equal(resumed.thread.status.type, 'idle');
    assert.equal(resumed.reasoningEffort, 'low');
    assert.deepEqual(rows(), [[originalId, 'interrupted']], 'Resume returned before the projection committed');
    assert.equal(requests.length, 1);
    const eventsForThread = method => client.messages.filter(e => e.method === method && e.params.threadId === threadId);
    assert.equal(eventsForThread('turn/started').length, 0);

    const { id, res, body } = await until('recovery model request after publication', () => requests[1]);
    assert.match(JSON.stringify(body.input), /server restarted and interrupted the previous turn/i);
    const item = { id: 'msg_recovered', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: replyText, annotations: [] }] };
    sendSse(res, { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id, object: 'response', status: 'completed', output: [item] } });
    res.end();
    await until('recovery turn completion', () => eventsForThread('turn/completed').length > 0);
    const completed = await client.rpc('thread/read', { threadId, includeTurns: true });
    assert.deepEqual(completed.thread.turns.map(({ id: turnId, status }) => [turnId, status]), [[originalId, 'interrupted'], [recoveryId, 'completed']]);
    assert.match(JSON.stringify(completed.thread.turns.at(-1).items), /The interrupted fixture continued\./);
    assert.deepEqual(eventsForThread('turn/started').map(e => e.params.turn.id), [recoveryId]);
    assert.deepEqual(eventsForThread('turn/completed').map(e => [e.params.turn.id, e.params.turn.status]), [[recoveryId, 'completed']]);
    assert.deepEqual(rows(), [[originalId, 'interrupted'], [recoveryId, 'completed']]);
    assert.equal(requests.length, 2);
    report = {
      status: '\u6210\u529f', upstreamPullRequest: 61014, releaseSourceCommit: '29eb79e9866b3262a777fdf8195c1b9e63684c91',
      version, executable, sha256: expectedHash, platform: `${process.platform}-${process.arch}`, node: process.version,
      scope: 'Managed daemon recovery and reconnect before publishing the new turn. Isolated CODEX_HOME, paginated SQLite, private socket proxy and loopback SSE.',
      beforeReconnect: { threadId, originalId, recoveryId, originalSqlStatus: 'interrupted', newCanonicalStart: true, newProjectedRow: false, modelRequests: 1 },
      atResume: { status: resumed.thread.status.type, requestedReasoningEffort: 'medium', effectiveReasoningEffort: resumed.reasoningEffort, newProjectedRow: false, newStartNotifications: 0, modelRequests: 1 },
      afterPublication: { sameRecoveryId: true, startNotifications: 1, completionNotifications: 1, status: 'completed', readBackMatches: true, totalModelRequests: 2 },
      untested: ['Upstream in-process Rust test execution', 'Real Codex Cloud and formal Scodex entry points'],
    };
  } finally {
    db?.close();
    for (const { bridge, sockets } of bridges) {
      for (const socket of sockets) socket.destroy();
      await stopListener(bridge);
    }
    for (const child of [...owned].reverse()) await stopProcess(child);
    await stopListener(server);
    assert.equal(await fs.realpath(fixture), fixture);
    assert.equal(path.dirname(fixture), root);
    await fs.rm(fixture, { recursive: true });
    await assert.rejects(fs.access(fixture), { code: 'ENOENT' });
  }
  report.cleanup = { isolatedProcessesExited: true, listenersClosed: true, fixtureRemoved: true };
  await fs.writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(report));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
