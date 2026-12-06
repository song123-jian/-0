const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');
const { appServer, TerminalView, waitFor } = require('./codex-package-tui-shortcuts.cjs');
const { listen, sendSse, stopListener, until } = require('./codex-package-recovery-reconnect.cjs');

const release = path.resolve(__dirname, '../release/round-1.3.81/cli-v0.170.0');
const binary = 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe';
const executable = path.join(release, binary);
const output = path.join(release, 'tui-title-failure-verification.json');
const sha256 = '8d06dc231dba649c7d48d3eecab239c452a1ac498c41dd6492a6f301b90a22ce';
const size = { cols: 120, rows: 30 };
const first = 'Review local backup notes';
const follow = 'Confirm title failure handling';
const firstReply = 'The backup notes are ready.';
const followReply = 'The main session is still responsive.';

function sendReply(res, id, text) {
  const item = { type: 'message', id: `msg_${id}`, role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }] };
  const response = { id: `resp_${id}`, status: 'completed', output: [item] };
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  sendSse(res, { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response });
  res.end();
}

async function main() {
  assert.equal(process.platform, 'win32');
  await assert.rejects(fs.access(output), { code: 'ENOENT' });
  const digest = createHash('sha256');
  for await (const bytes of createReadStream(executable)) digest.update(bytes);
  assert.equal(digest.digest('hex'), sha256, 'Published Windows CLI candidate');
  const root = await fs.realpath(release);
  const fixture = await fs.mkdtemp(path.join(root, 'title-failure-'));
  const home = path.join(fixture, 'ch');
  const project = path.join(fixture, 'p');
  const temp = path.join(fixture, 'tmp');
  const env = { SystemRoot: process.env.SystemRoot, CODEX_HOME: home, TERM: 'xterm-256color',
    HOME: home, USERPROFILE: home, TEMP: temp, TMP: temp };
  const view = new TerminalView(size);
  const processId = 'title-failure';
  const calls = { initial: 0, title: 0, followup: 0 };
  let titleFailure;
  let fixtureError;
  const model = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/responses') { res.writeHead(404).end(); return; }
    void (async () => {
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        assert.ok(length < 1_000_000, 'Unexpected fixture request size');
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const user = body.input.filter(item => item.role === 'user').at(-1)?.content;
      const text = user?.map(item => item.text ?? '').join('\n');
      if (body.text?.format?.schema?.properties?.title?.type === 'string') {
        assert.equal(++calls.title, 1);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Intentional title-generation failure fixture', type: 'server_error' } }));
        titleFailure = { statusCode: 500, responseEnded: res.writableEnded };
      } else if (text === first) {
        assert.equal(++calls.initial, 1);
        sendReply(res, 'initial', firstReply);
      } else if (text === follow) {
        assert.equal(++calls.followup, 1);
        sendReply(res, 'followup', followReply);
      } else {
        throw Error('Unexpected model request in the title-failure fixture');
      }
    })().catch(error => { fixtureError = error; res.destroy(); });
  });
  let host;
  let tui;
  let tuiOutcome;
  let report;
  let cleanupPending;
  let stage = 'setup';
  const readIndex = async () => {
    const text = await fs.readFile(path.join(home, 'session_index.jsonl'), 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    return text.split('\n').slice(0, -1).filter(line => line.trim()).map(line => JSON.parse(line));
  };
  try {
    const port = await listen(model);
    await Promise.all([fs.mkdir(home), fs.mkdir(project), fs.mkdir(temp)]);
    await fs.writeFile(path.join(home, 'config.toml'), [
      'model = "gpt-5.5"', 'model_provider = "fixture"', 'approval_policy = "never"',
      'sandbox_mode = "danger-full-access"', 'project_doc_max_bytes = 0', 'web_search = "disabled"',
      '[tui]', 'disable_paste_burst = true', 'status_line = ["thread-title"]',
      '[model_providers.fixture]', 'name = "Local title failure verification"', `base_url = "http://127.0.0.1:${port}/v1"`,
      'wire_api = "responses"', 'request_max_retries = 0', 'stream_max_retries = 0', '',
    ].join('\n'));
    host = appServer(project, env);
    const init = await host.rpc('initialize', { clientInfo: { name: 'scodex-title-failure', version: '1.0.0' },
      capabilities: { experimentalApi: true } });
    assert.match(init.userAgent, /0\.170\.0/);
    assert.equal(path.resolve(init.codexHome), home);
    host.send({ method: 'initialized' });
    host.pipes.set(processId, { decoder: new StringDecoder('utf8'), view });
    tui = host.rpc('command/exec', { command: [executable, '--no-daemon', '--no-alt-screen'],
      processId, cwd: project, env, tty: true, size, timeoutMs: 65_000 }, 70_000)
      .then(result => (tuiOutcome = { result }), error => (tuiOutcome = { error }));
    const expect = (label, probe) => until(label, () => {
      if (fixtureError) throw fixtureError;
      if (tuiOutcome?.error) throw tuiOutcome.error;
      if (tuiOutcome?.result) throw Error(`TUI exited before ${label}`);
      return probe();
    });
    const type = text => host.rpc('command/exec/write', { processId, deltaBase64: Buffer.from(text).toString('base64') });
    const see = text => view.text().includes(text);
    const submit = async text => {
      await type(text);
      await expect('typed command or prompt', () => see(text));
      await type('\r');
    };
    const readyAt = Date.now() + 500;
    stage = 'initial ConPTY prompt';
    const firstRun = await expect('initial composer or first-run notice', () => {
      if (see('Use existing model')) return 'notice';
      if (Date.now() >= readyAt && /for shortcuts|for commands/i.test(view.text())) return 'ready';
    });
    if (firstRun === 'notice') {
      await type('\x1b[B');
      await expect('fixture model selected', () => /\u203a\s*2\.\s*Use existing model/i.test(view.text()));
      await type('\r');
      await expect('composer after first-run notice', () => !see('Use existing model') && /for shortcuts|for commands/i.test(view.text()));
    }
    await submit(first);
    await expect('foreground response and HTTP 500 title failure', () => see(firstReply) && titleFailure?.responseEnded);
    assert.deepEqual(titleFailure, { statusCode: 500, responseEnded: true });
    const saved = await expect('first-message fallback title persisted', async () =>
      (await readIndex()).findLast(entry => entry.thread_name === first));
    assert.match(saved.id, /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i);
    await submit(follow);
    await expect('foreground remains responsive after title failure', () => see(followReply));
    stage = 'exit and persisted fallback readback';
    await submit('/exit');
    const ended = await tui;
    if (ended.error) throw ended.error;
    assert.equal(ended.result.exitCode, 0);
    const exitHint = `Or run codex resume and select ${first}.`;
    assert.ok(see(exitHint), 'Resume hint retains the first-message fallback title');
    assert.ok(see(`codex resume ${saved.id}`), 'Resume hint refers to the same thread');
    const stored = (await readIndex()).filter(entry => entry.id === saved.id);
    assert.equal(stored.at(-1)?.thread_name, first);
    const { thread } = await host.rpc('thread/read', { threadId: saved.id, includeTurns: true });
    assert.equal(thread.id, saved.id);
    assert.equal(path.resolve(thread.cwd), project);
    assert.equal(thread.name, first);
    assert.deepEqual(thread.turns.map(turn => turn.status), ['completed', 'completed']);
    assert.deepEqual(calls, { initial: 1, title: 1, followup: 1 });
    assert.ifError(fixtureError);
    host.child.stdin.end();
    await waitFor('terminal host exit', () => host.child.exitCode !== null, 5_000);
    assert.deepEqual(await host.closed, { code: 0, signal: null });
    report = {
      status: '成功', upstreamPullRequest: 60842, version: 'codex-cli 0.170.0', executable: binary, sha256,
      environment: { platform: process.platform, arch: process.arch, node: process.version, tty: 'Windows ConPTY', size,
        isolation: 'Separate CODEX_HOME and project; loopback HTTP 500 only replaces title inference.' },
      checks: [{ name: 'Background title HTTP 500 preserves first-message fallback and foreground interaction', status: '成功',
        initialPrompt: first, followupPrompt: follow, titleRequestStatus: 500, fallbackTitle: first,
        storedTitle: stored.at(-1).thread_name, appServerReadback: thread.name, completedForegroundTurns: thread.turns.length,
        calls, exitCode: ended.result.exitCode, terminalResumeHint: exitHint }],
      notTested: ['Hidden title thread creation failure', 'Title request timeout', 'Overview rename',
        'Returned automatic title versus manual rename race', 'External model', 'Formal CLI entry'],
    };
  } catch (error) {
    console.error(view.text().slice(-2400));
    if (host?.stderr()) console.error(host.stderr());
    throw Error(`TUI title failure verification at ${stage}`, { cause: error });
  } finally {
    if (host) {
      if (tui && !tuiOutcome) await host.rpc('command/exec/terminate', { processId }, 3_000).catch(() => {});
      if (host.child.stdin.writable) host.child.stdin.end();
      if (host.child.exitCode === null && host.child.signalCode === null) host.child.kill();
      await waitFor('host process exit during cleanup', () => host.child.exitCode !== null, 5_000).catch(() => {});
    }
    await stopListener(model).catch(() => {});
    try {
      const resolved = await fs.realpath(fixture);
      assert.equal(path.dirname(resolved), root, 'Only remove the unique fixture directly under the release directory');
      assert.ok(path.basename(resolved).startsWith('title-failure-'), 'Only remove this test-owned fixture');
      await fs.rm(resolved, { recursive: true });
      await assert.rejects(fs.access(fixture), { code: 'ENOENT' });
    } catch (error) {
      cleanupPending = fixture;
      console.error(`Isolated fixture needs cleanup: ${fixture} (${error.code || error.message})`);
    }
  }
  if (!report || cleanupPending) throw Error(`Verification did not produce a clean success report: ${cleanupPending || 'no report'}`);
  report.cleanup = { fixtureRemoved: true, loopbackClosed: true, cliProcessesExited: true };
  await fs.writeFile(output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  console.log(JSON.stringify({ status: report.status, passed: report.checks.length, output,
    titleFailure: report.checks[0].titleRequestStatus, cleanupPending }));
}

main().catch(error => { console.error(error); process.exitCode = 1; });