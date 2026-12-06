const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { appServer, waitFor } = require('./codex-package-tui-shortcuts.cjs');
const { listen, stopListener, until } = require('./codex-package-recovery-reconnect.cjs');

const release = path.resolve(__dirname, '../release/round-1.3.81/cli-v0.170.0');
const binary = 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe';
const output = path.join(release, 'saved-id-allocation-verification.json');
const sha256 = '8d06dc231dba649c7d48d3eecab239c452a1ac498c41dd6492a6f301b90a22ce';

function message(role, turnId, id, text, allocation) {
  return {
    type: 'message', role, id, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
    internal_chat_message_metadata_passthrough: { turn_id: turnId },
    ...(allocation ? { id_allocation: allocation } : {}),
  };
}

async function rowsFile(file) {
  const contents = await fs.readFile(file, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
  return contents.slice(0, contents.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(row => JSON.parse(row));
}

async function main() {
  await assert.rejects(fs.access(output), { code: 'ENOENT' });
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path.join(release, binary))) hash.update(bytes);
  assert.equal(hash.digest('hex'), sha256);
  const workspace = await fs.realpath(path.resolve(__dirname, '../..'));
  const fixture = await fs.mkdtemp(path.join(workspace, 'cli-saved-id-'));
  const fixtureConfig = path.join(fixture, 'ch');
  const project = path.join(fixture, 'project');
  const env = { SystemRoot: process.env.SystemRoot, CODEX_HOME: fixtureConfig };
  const hosts = [];
  let requests = 0;
  const service = http.createServer((req, res) => { requests++; req.resume(); res.writeHead(404).end(); });
  const openApp = async () => {
    const app = appServer(project, env);
    hosts.push(app);
    const ready = await app.rpc('initialize', { clientInfo: { name: 'scodex-saved-id-verification', version: '1.0.0' }, capabilities: { experimentalApi: true } });
    assert.match(ready.userAgent, /0\.170\.0/);
    assert.equal(path.resolve(ready.codexHome), fixtureConfig);
    app.send({ method: 'initialized' });
    return app;
  };
  const closeApp = async app => {
    app.child.stdin.end();
    await waitFor('app server exits after stdin closes', () => app.child.exitCode !== null, 8_000);
    assert.deepEqual(await app.closed, { code: 0, signal: null });
  };
  let report;
  let stage = 'allocate isolated history path';
  try {
    const port = await listen(service);
    await Promise.all([fs.mkdir(fixtureConfig), fs.mkdir(project)]);
    await fs.writeFile(path.join(fixtureConfig, 'config.toml'), [
      'model = "gpt-5.5"', 'model_provider = "fixture"', 'approval_policy = "never"', 'sandbox_mode = "read-only"',
      'project_doc_max_bytes = 0', 'web_search = "disabled"', '[windows]', 'sandbox = "unelevated"', '[model_providers.fixture]',
      'name = "Local history fixture"', `base_url = "http://127.0.0.1:${port}/v1"`, 'wire_api = "responses"', 'request_max_retries = 0', '',
    ].join('\n'));
    const allocator = await openApp();
    const { thread: seed } = await allocator.rpc('thread/start', { cwd: project, runtimeWorkspaceRoots: [project] });
    await closeApp(allocator);
    const sessions = path.join(fixtureConfig, 'sessions');
    const seedRelative = path.relative(sessions, seed.path);
    assert.ok(seedRelative && !seedRelative.startsWith('..') && !path.isAbsolute(seedRelative));
    const turnId = randomUUID();
    const timestamp = new Date().toISOString();
    const allocation = { prefix: 'msg', salt: 'item', ordinal: 18, value: 11 };
    const user = message('user', turnId, 'msg_item011', 'Keep the structured saved ID.', allocation);
    const legacy = message('assistant', turnId, 'msg_legacy_string', 'Legacy saved string ID is readable.');
    const windowId = { salt: 'window', ordinal: 1, value: 42 };
    const checkpoint = { message: 'Fixture summary', window_number: 1, window_id: windowId, first_window_id: windowId,
      replacement_history: [user, legacy], resume_metadata: { next_item_ordinal: 19 } };
    const rows = [
      { type: 'session_meta', payload: { id: seed.id, timestamp, cwd: project, originator: 'codex_cli_rs', cli_version: '0.170.0', source: 'cli', model_provider: 'fixture', base_instructions: { text: 'Isolated fixture.' } } },
      { type: 'event_msg', payload: { type: 'task_started', turn_id: turnId } },
      { type: 'response_item', payload: user, metadata: { client_authored: true, user_input_order: 1 } },
      { type: 'response_item', payload: legacy },
      { type: 'event_msg', payload: { type: 'task_complete', turn_id: turnId, last_agent_message: 'Legacy saved string ID is readable.' } },
      { type: 'compacted', payload: checkpoint },
    ].map((row, ordinal) => ({ timestamp, ordinal, ...row }));
    const seedBytes = `${rows.map(row => JSON.stringify(row)).join('\n')}\n`;
    await fs.mkdir(path.dirname(seed.path), { recursive: true });
    await fs.writeFile(seed.path, seedBytes, { flag: 'wx' });
    stage = 'fork through the actual stored-history reader and writer';
    const app = await openApp();
    const { thread: child } = await app.rpc('thread/fork', { threadId: seed.id, cwd: project, excludeTurns: true });
    assert.notEqual(child.id, seed.id);
    assert.equal(path.resolve(child.cwd), project);
    const childRelative = path.relative(sessions, child.path);
    assert.ok(childRelative && !childRelative.startsWith('..') && !path.isAbsolute(childRelative) && child.path !== seed.path);
    const rewritten = await until('forked thread history persisted', async () => {
      const rows = await rowsFile(child.path);
      return rows.some(row => row.type === 'compacted') && rows;
    });
    await closeApp(app);
    assert.equal(await fs.readFile(seed.path, 'utf8'), seedBytes, 'Fork leaves parent rollout bytes intact');
    stage = 'stored fork disk check';
    const item = rewritten.find(row => row.type === 'response_item' && row.payload.id === user.id)?.payload;
    const legacyItem = rewritten.find(row => row.type === 'response_item' && row.payload.id === legacy.id)?.payload;
    const saved = rewritten.find(row => row.type === 'compacted').payload;
    assert.deepEqual(item?.id_allocation, allocation);
    assert.equal(legacyItem?.id, legacy.id);
    assert.equal(legacyItem.id_allocation, undefined);
    assert.deepEqual(saved.replacement_history.find(item => item.id === user.id)?.id_allocation, allocation);
    assert.deepEqual(saved.window_id, windowId);
    assert.ok(saved.replacement_history.some(item => item.id === legacy.id && !item.id_allocation));
    assert.equal(requests, 0);
    report = {
      status: '成功', upstreamPullRequest: 60771, version: 'codex-cli 0.170.0', executable: binary, sha256,
      environment: 'Windows x64 actual app-server, synthetic history, two fresh processes, no model request',
      checks: [
        { status: '成功', name: 'A stored history fork preserves the response item ID and its allocation data and reads a legacy string ID', parent: seed.id, child: child.id, id: item.id, allocation: item.id_allocation, legacyId: legacyItem.id },
        { status: '成功', name: 'The forked compacted checkpoint preserves replacement history allocations and structured window ID', windowId: saved.window_id, allocation },
      ],
      notTested: ['Live inter-agent and Guardian checkpoint variants', 'Older binary round-trip', 'Formal CLI entry'],
    };
  } catch (error) {
    for (const app of hosts) if (app.stderr()) console.error(app.stderr());
    throw Error(`Saved history allocation verification at ${stage}`, { cause: error });
  } finally {
    for (const app of hosts) {
      if (app.child.exitCode === null && app.child.signalCode === null) app.child.kill();
      await app.closed;
    }
    await stopListener(service);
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
