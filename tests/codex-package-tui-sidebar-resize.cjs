const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');
const { appServer, TerminalView, waitFor } = require('./codex-package-tui-shortcuts.cjs');
const { listen, sendSse, stopListener } = require('./codex-package-recovery-reconnect.cjs');

const release = path.resolve(__dirname, '../release/round-1.3.81/cli-v0.170.0');
const binary = 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe';
const executable = path.join(release, binary);
const output = path.join(release, 'tui-sidebar-resize-verification.json');
const sha256 = '8d06dc231dba649c7d48d3eecab239c452a1ac498c41dd6492a6f301b90a22ce';
const wide = { cols: 122, rows: 30 };
const narrow = { cols: 88, rows: 30 };
const reply = 'The resize fixture is ready.';
const draft = 'primary resize draft';
const chooser = 'New side chat';

function locate(view, text, minColumn = 0) {
  for (let row = 0; row < view.rows; row++) {
    const column = view.cells[row].join('').indexOf(text, minColumn);
    if (column !== -1) return { column: column + 1, row: row + 1 };
  }
}

async function main() {
  await assert.rejects(fs.access(output), { code: 'ENOENT' });
  const digest = createHash('sha256');
  for await (const bytes of createReadStream(executable)) digest.update(bytes);
  assert.equal(digest.digest('hex'), sha256, 'Published CLI candidate identity');
  const workspace = await fs.realpath(path.resolve(__dirname, '../..'));
  const fixture = await fs.mkdtemp(path.join(workspace, 'cli-resize-'));
  const fixtureConfig = path.join(fixture, 'ch');
  const project = path.join(fixture, 'p');
  const env = { SystemRoot: process.env.SystemRoot, CODEX_HOME: fixtureConfig, TERM: 'xterm-256color', HOME: fixtureConfig, USERPROFILE: fixtureConfig };
  const view = new TerminalView(wide);
  let requests = 0;
  const model = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/responses') { res.writeHead(404).end(); return; }
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1_000_000) { res.writeHead(413).end(); return; }
    }
    const serial = ++requests;
    const item = { type: 'message', id: `msg_resize_${serial}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: reply, annotations: [] }] };
    const response = { id: `resp_resize_${serial}`, status: 'completed', output: [item] };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    sendSse(res, { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
      { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response });
    res.end();
  });
  let host;
  let tuiResult;
  let tui;
  let report;
  let state = 'setup';
  const processId = 'sidebar-resize';
  try {
    const port = await listen(model);
    await Promise.all([fs.mkdir(fixtureConfig), fs.mkdir(project)]);
    await fs.writeFile(path.join(fixtureConfig, 'config.toml'), [
      'model = "gpt-5.5"', 'model_provider = "fixture"', 'approval_policy = "never"', 'sandbox_mode = "danger-full-access"',
      'project_doc_max_bytes = 0', 'web_search = "disabled"', '[tui]', 'disable_paste_burst = true',
      '[features]', 'tui_workspace = true', '[model_providers.fixture]', 'name = "Local sidebar verification"',
      `base_url = "http://127.0.0.1:${port}/v1"`, 'wire_api = "responses"', 'request_max_retries = 0', 'stream_max_retries = 0', '',
    ].join('\n'));
    host = appServer(project, env);
    const init = await host.rpc('initialize', { clientInfo: { name: 'scodex-sidebar-resize', version: '1.0.0' }, capabilities: { experimentalApi: true } });
    assert.equal(path.resolve(init.codexHome), fixtureConfig);
    assert.match(init.userAgent, /0\.170\.0/);
    host.send({ method: 'initialized' });
    host.pipes.set(processId, { decoder: new StringDecoder('utf8'), view });
    tui = host.rpc('command/exec', { command: [executable, '--no-daemon'], processId, cwd: project, env, tty: true, size: wide, timeoutMs: 55_000 }, 60_000)
      .then(result => (tuiResult = { result }), error => (tuiResult = { error }));
    const expect = (label, probe) => waitFor(label, () => {
      if (tuiResult?.error) throw tuiResult.error;
      if (tuiResult?.result) throw Error(`TUI exited before ${label}`);
      return probe();
    });
    const type = text => host.rpc('command/exec/write', { processId, deltaBase64: Buffer.from(text).toString('base64') });
    const submit = async text => {
      await type(text);
      await expect('input rendered', () => locate(view, text));
      await type('\r');
    };
    const click = ({ column, row }) => type(`\x1b[<0;${column};${row}M\x1b[<0;${column};${row}m`);
    const resize = async size => {
      view.resize(size);
      await host.rpc('command/exec/resize', { processId, size });
    };
    state = 'first turn';
    const readyAfter = Date.now() + 1000;
    const firstRun = await expect('first-run notice or main composer', () => {
      if (/Use existing model/i.test(view.text())) return 'notice';
      if (Date.now() >= readyAfter && /for shortcuts|for commands/i.test(view.text())) return 'composer';
    });
    if (firstRun === 'notice') {
      await type('\x1b[B');
      await expect('keep test model selected', () => /\u203a\s*2\.\s*Use existing model/i.test(view.text()));
      await type('\r');
      await expect('composer after first-run notice', () => !/Use existing model/i.test(view.text()) && /for shortcuts|for commands/i.test(view.text()));
    }
    await submit('Start the live sidebar resize fixture.');
    await expect('first actual reply', () => locate(view, reply));
    state = 'open chooser in the side pane';
    await submit('/side');
    const add = await expect('side-pane plus control', () => locate(view, '+', Math.floor(wide.cols / 2)));
    await click(add);
    const wideBefore = await expect('wide chooser positioned on the right', () => locate(view, chooser, 70));
    const composer = await expect('main composer beside the open chooser', () => {
      const row = view.cells.findLastIndex(cells => cells[0] === '\u203a' && cells[1] === ' ');
      return row >= Math.floor(view.rows / 2) && { row: row + 1, column: 3 };
    });
    assert.ok(composer.column < wideBefore.column);
    await click(composer);
    await type(draft);
    const mainDraft = await expect('draft is in the main pane', () => locate(view, draft));
    assert.ok(mainDraft.column < wideBefore.column);
    await click(await expect('side chooser heading', () => locate(view, 'Open in sidebar', 70)));
    state = 'shrink and grow the already open chooser';
    await resize(narrow);
    const narrowChooser = await expect('live narrow chooser fills terminal', () => {
      const position = locate(view, chooser);
      return position && position.column <= 8 && !locate(view, draft) && position;
    });
    await resize(wide);
    const wideAfter = await expect('live wide split restores the draft', () => locate(view, draft) && locate(view, chooser, 70));
    assert.equal(wideAfter.column, wideBefore.column);
    state = 'focus after resizing';
    await type('\x1b');
    await expect('Escape closed chooser and retained original draft', () => !locate(view, chooser) && locate(view, draft));
    const composerAfter = locate(view, draft);
    await click(composerAfter);
    await type('\x1b[F');
    await type(' kept');
    await expect('main draft accepts new text after focus return', () => locate(view, `${draft} kept`));
    await type('\x15');
    await expect('draft cleared before exit', () => !locate(view, draft));
    await submit('/exit');
    const final = await tui;
    if (final.error) throw final.error;
    assert.equal(final.result.exitCode, 0);
    host.child.stdin.end();
    await waitFor('terminal host exit', () => host.child.exitCode !== null, 5_000);
    assert.deepEqual(await host.closed, { code: 0, signal: null });
    report = {
      status: '成功', upstreamPullRequest: 61167, version: 'codex-cli 0.170.0', sha256, executable: binary,
      environment: 'Actual Windows x64 ConPTY TUI, one process with live resizing, isolated project and loopback model fixture',
      checks: [{ name: 'An open sidebar chooser refits both viewports and preserves the main composer', status: '成功',
        viewports: [wide, narrow, wide], chooserColumns: [wideBefore.column, narrowChooser.column, wideAfter.column],
        mainDraftPreserved: true, escapeClosedChooser: true, mainDraftAcceptsInput: true, exitCode: final.result.exitCode }],
      notTested: ['Other side panels', 'Non-Windows terminals', 'Formal CLI entry'],
    };
  } catch (error) {
    console.error(view.text().slice(-2400));
    if (host?.stderr()) console.error(host.stderr());
    throw Error(`TUI sidebar resize verification at ${state}`, { cause: error });
  } finally {
    if (host) {
      if (tui && !tuiResult) await host.rpc('command/exec/terminate', { processId }, 3000).catch(() => {});
      if (host.child.exitCode === null && host.child.signalCode === null) host.child.kill();
      await host.closed;
      if (tui) await tui;
    }
    await stopListener(model);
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
