const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');
const { appServer, TerminalView, waitFor } = require('./codex-package-tui-shortcuts.cjs');
const { launch, openClient, stopProcess, stopListener, listen, sendSse, until } = require('./codex-package-recovery-reconnect.cjs');

const release = path.resolve(__dirname, '../release/round-1.3.81/cli-v0.170.0');
const binary = 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe';
const executable = path.join(release, binary);
const output = path.join(release, 'tui-legacy-policy-verification.json');
const sha256 = '8d06dc231dba649c7d48d3eecab239c452a1ac498c41dd6492a6f301b90a22ce';
const viewport = { cols: 124, rows: 32 };
const callId = 'call_legacy_policy';
const baselinePrompt = 'Prepare the isolated verification conversation.';
const parentPrompt = 'Create the isolated verification task.';
const childPrompt = 'Reply with child-verification-complete.';
const childReply = 'child-verification-complete';

function hasUserPrompt(request, prompt) {
  return request.input?.some(item => item.type === 'message' && item.role === 'user' && JSON.stringify(item.content).includes(prompt));
}

function delegatedInput(request) {
  for (const item of request.input || []) {
    if (item.type !== 'function_call_output') continue;
    const parts = typeof item.output === 'string' ? [item.output] : item.output?.map(content => content.text) || [];
    const text = parts.find(part => typeof part === 'string' && part.startsWith('<codex_delegation>') && part.includes(`<input>${childPrompt}</input>`));
    if (text) return text;
  }
}

function readCreatedThreadId(output) {
  const parts = typeof output === 'string' ? [output] : output.filter(item => item.type === 'input_text').map(item => item.text);
  const ids = parts.flatMap(text => {
    try { return [JSON.parse(text)?.threadId]; } catch { return []; }
  }).filter(id => typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id));
  assert.equal(ids.length, 1, 'Exactly one actual child ID is returned by the approved tool');
  return ids[0];
}

function complete(res, id, item) {
  const envelope = { id, object: 'response', status: 'completed', output: [item] };
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
  sendSse(res, { type: 'response.created', response: { ...envelope, status: 'in_progress', output: [] } },
    { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response: envelope });
  res.end();
}

function reply(id, text) {
  return { id, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] };
}

async function main() {
  await assert.rejects(fs.access(output), { code: 'ENOENT' });
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(executable)) hash.update(bytes);
  assert.equal(hash.digest('hex'), sha256, 'Published CLI candidate identity');

  const workspace = await fs.realpath(path.resolve(__dirname, '../..'));
  const fixture = await fs.mkdtemp(path.join(workspace, 't60936-'));
  const fixtureHome = path.join(fixture, 'ch');
  const terminalConfig = path.join(fixture, 'terminal');
  const project = path.join(fixture, 'p');
  const extraRoot = path.join(fixture, 'extra');
  const fixtureTemp = path.join(fixture, 'tmp');
  const env = { SystemRoot: process.env.SystemRoot, CODEX_HOME: fixtureHome, TERM: 'xterm-256color',
    HOME: fixtureHome, USERPROFILE: fixtureHome, TEMP: fixtureTemp, TMP: fixtureTemp };
  const expected = {
    type: 'workspaceWrite', writableRoots: [extraRoot], networkAccess: true, excludeTmpdirEnvVar: true, excludeSlashTmp: true,
  };
  const owned = new Set();
  const bridges = new Set();
  const requests = [];
  const problems = [];
  let grantedCall = false;
  const service = http.createServer(async (req, res) => {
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
      requests.push(body);
      const id = `resp_${requests.length}`;
      if (!grantedCall && hasUserPrompt(body, parentPrompt)) {
        const namespace = body.tools?.find(spec => spec.type === 'namespace' && spec.name.includes('codex_tui') && spec.tools?.some(tool => tool.name === 'create_thread'));
        const tool = namespace ? { name: 'create_thread', namespace: namespace.name } :
          body.tools?.find(spec => spec.type === 'function' && spec.name === 'mcp__codex_tui__create_thread');
        assert.ok(tool, `TUI create_thread not exposed (${body.tools?.map(spec => spec.name || spec.type).join(', ')})`);
        grantedCall = true;
        complete(res, id, { id: 'fc_legacy_policy', type: 'function_call', call_id: callId, name: tool.name,
          ...(tool.namespace ? { namespace: tool.namespace } : {}),
          arguments: JSON.stringify({ prompt: childPrompt, title: 'Legacy policy verification' }), status: 'completed' });
      } else {
        let text = 'terminal-ready';
        if (delegatedInput(body)) text = childReply;
        if (hasUserPrompt(body, parentPrompt)) text = 'parent-verification-complete';
        complete(res, id, reply(`msg_${id}`, text));
      }
    } catch (error) {
      problems.push(error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  let host;
  let tui;
  let report;
  let stage = 'fixture startup';
  try {
    const port = await listen(service);
    await Promise.all([fixtureHome, terminalConfig, project, extraRoot, fixtureTemp].map(dir => fs.mkdir(dir)));
    const modelCatalog = path.join(fixtureHome, 'models.json');
    await fs.writeFile(modelCatalog, JSON.stringify({ models: [{
      slug: 'gpt-5.5', display_name: 'Loopback fixture', shell_type: 'shell_command', visibility: 'list',
      supported_in_api: true, priority: 0, supported_reasoning_levels: [], support_verbosity: false,
      base_instructions: 'Use only the isolated task fixture.', truncation_policy: { mode: 'tokens', limit: 10000 },
      context_window: 32000, experimental_supported_tools: [], tool_mode: 'direct', supports_search_tool: false, use_responses_lite: false,
    }] }));
    await fs.writeFile(path.join(fixtureHome, 'config.toml'), [
      'model = "gpt-5.5"', 'model_provider = "fixture"', 'approval_policy = "on-request"', 'sandbox_mode = "read-only"',
      `model_catalog_json = ${JSON.stringify(modelCatalog)}`,
      'project_doc_max_bytes = 0', 'web_search = "disabled"', '[tui]', 'disable_paste_burst = true', '[windows]', 'sandbox = "unelevated"',
      '[model_providers.fixture]', 'name = "Local permission verification"', `base_url = "http://127.0.0.1:${port}/v1"`,
      'wire_api = "responses"', 'request_max_retries = 0', 'stream_max_retries = 0', '',
    ].join('\n'));
    // Windows PTY streaming is available on the terminal host. The TUI separately connects to the test backend.
    const terminalEnv = { ...env, CODEX_HOME: terminalConfig };
    await fs.writeFile(path.join(terminalConfig, 'config.toml'), 'sandbox_mode = "danger-full-access"\napproval_policy = "never"\nweb_search = "disabled"\n');
    const backend = await launch(project, env, owned, ['app-server', '--listen', 'unix://']);
    backend.child.stdout.resume();
    const socket = path.join(fixtureHome, 'app-server-control', 'app-server-control.sock');
    await until('local app-server private socket', async () => {
      assert.equal(backend.child.exitCode, null, backend.errorTail);
      return fs.access(socket).then(() => true, () => false);
    });
    const peer = await openClient({ socket }, project, env, owned, bridges);
    stage = 'actual TUI startup';
    host = appServer(project, terminalEnv);
    const initialized = await host.rpc('initialize', { clientInfo: { name: 'scodex-tui-policy-test', version: '1.0.0' }, capabilities: { experimentalApi: true } });
    assert.equal(path.resolve(initialized.codexHome), terminalConfig);
    host.send({ method: 'initialized' });
    const processId = 'tui-policy';
    const view = new TerminalView(viewport);
    host.pipes.set(processId, { decoder: new StringDecoder('utf8'), view });
    let tuiOutcome;
    tui = host.rpc('command/exec', {
      command: [executable], cwd: project, env, processId, tty: true, size: viewport, timeoutMs: 80_000,
    }, 85_000).then(result => (tuiOutcome = { result }), error => (tuiOutcome = { error }));
    const type = data => host.rpc('command/exec/write', { processId, deltaBase64: Buffer.from(data).toString('base64') });
    const submit = async text => {
      await type(text);
      await waitFor('prompt rendered in the composer', () => view.text().includes(text));
      await type('\r');
    };
    try {
      const firstRun = /Use existing model/i;
      const composer = /for shortcuts|for commands/i;
      const startupDeadline = Date.now() + 1000;
      const startupState = await waitFor('TUI first-run notice or composer', () => {
        if (tuiOutcome?.error) throw tuiOutcome.error;
        if (tuiOutcome?.result) throw Error(`TUI exited during startup (${tuiOutcome.result.exitCode})`);
        const screen = view.text();
        if (firstRun.test(screen)) return 'first-run';
        if (Date.now() >= startupDeadline && composer.test(screen)) return 'composer';
      });
      if (startupState === 'first-run') {
        await type('\x1b[B');
        await waitFor('Keep the fixture model', () => /›\s*2\.\s*Use existing model/i.test(view.text()));
        await type('\r');
        await waitFor('TUI composer after first run', () => !firstRun.test(view.text()) && composer.test(view.text()));
      }
      await submit(baselinePrompt);
      await waitFor('TUI baseline turn', () => {
        if (problems.length) throw problems[0];
        return view.text().includes('terminal-ready');
      });
      const started = await until('parent attached to the same app-server', async () => {
        const { data } = await peer.rpc('thread/list', { cwd: project, limit: 5 });
        return data[0];
      });
      const parent = started.id;
      const original = await peer.rpc('thread/resume', { threadId: parent });
      assert.equal(original.sandbox.type, 'readOnly');
      stage = 'replace parent sandbox with a legacy workspace template';
      await peer.rpc('thread/settings/update', { threadId: parent, sandboxPolicy: expected });
      const effective = await waitFor('parent permission publication', () => peer.messages.find(message =>
        message.method === 'thread/settings/updated' && message.params.threadId === parent));
      assert.deepEqual(effective.params.threadSettings.sandboxPolicy, expected);
      assert.equal(effective.params.threadSettings.activePermissionProfile ?? null, null);
      stage = 'actual TUI task tool';
      await submit(parentPrompt);
      await waitFor('selected approval for the fixture task', () => {
        if (problems.length) throw problems[0];
        const screen = view.text();
        return /Allow the codex_tui MCP server to run tool "create_thread"\?/i.test(screen) &&
          screen.includes(childPrompt) && /\u203a\s*1\.\s*Allow\s+Run the tool and continue/i.test(screen);
      });
      await type('\r');
      const toolOutput = await waitFor('TUI delegation result returned to the parent', () => {
        if (problems.length) throw problems[0];
        return requests.flatMap(request => request.input || []).find(item => item.type === 'function_call_output' && item.call_id === callId);
      });
      const child = readCreatedThreadId(toolOutput.output);
      assert.notEqual(child, parent);
      stage = 'child permissions read-back';
      const resumed = await peer.rpc('thread/resume', { threadId: child });
      assert.equal(resumed.thread.id, child);
      assert.equal(path.resolve(resumed.cwd), project);
      assert.deepEqual(resumed.sandbox, expected);
      assert.equal(resumed.activePermissionProfile ?? null, null);
      stage = 'delegated child turn completion';
      await waitFor('isolated child received its prompt from the parent', () => requests.some(request =>
        delegatedInput(request)?.includes(`<source_thread_id>${parent}</source_thread_id>`)));
      const completed = await until('child completed its delegated turn', async () => {
        const { thread } = await peer.rpc('thread/read', { threadId: child, includeTurns: true });
        return thread.turns.find(turn => turn.status === 'completed' && turn.items.some(item => item.type === 'agentMessage' && item.text === childReply));
      });
      await waitFor('parent turn completed in TUI', () => view.text().includes('parent-verification-complete'));
      await type('/exit');
      await waitFor('exit command was entered', () => /\/exit/i.test(view.text()));
      await type('\r');
      const outcome = await tui;
      if (outcome.error) throw outcome.error;
      assert.equal(outcome.result.exitCode, 0);
      report = {
        status: '成功', version: 'codex-cli 0.170.0', sha256, executable: binary, upstreamPullRequest: 60936, viewport,
        environment: 'Windows x64 ConPTY TUI, isolated local app server and project, loopback-only model fixture',
        checks: [{ name: 'Live TUI create_thread preserves the parent legacy workspace-write template', status: '成功',
          parent, child, childTurn: completed.id, approvedInTui: true, previousMode: original.sandbox.type, expected, observed: resumed.sandbox }],
        notTested: ['Windows OS ACL enforcement', 'Cloud and remote app server', 'formal CLI entry'],
      };
    } catch (error) {
      console.error(view.text().slice(-1900));
      await host.rpc('command/exec/terminate', { processId }, 3000).catch(() => {});
      await tui;
      throw error;
    }
  } catch (error) {
    for (const child of owned) if (child.errorTail) console.error(child.errorTail);
    throw new Error(`TUI legacy policy verification at ${stage}`, { cause: error });
  } finally {
    if (host) {
      host.child.stdin.end();
      await waitFor('terminal host exit', () => host.child.exitCode !== null, 5_000)
        .catch(() => { host.child.kill(); return true; });
      await host.closed;
    }
    for (const connection of bridges) {
      for (const socket of connection.sockets) socket.destroy();
      await stopListener(connection.bridge);
    }
    for (const child of [...owned].reverse()) await stopProcess(child);
    await stopListener(service);
    assert.equal(await fs.realpath(fixture), fixture);
    assert.equal(path.dirname(fixture), workspace);
    try {
      await fs.rm(fixture, { recursive: true, force: false });
      await assert.rejects(fs.access(fixture), { code: 'ENOENT' });
    } catch (error) {
      console.error(`Isolated fixture cleanup required: ${fixture} (${error.code || error.message})`);
      if (report) report.cleanupPending = fixture;
    }
  }
  await fs.writeFile(output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  console.log(JSON.stringify({ status: report.status, passed: report.checks.length, output, cleanupPending: report.cleanupPending }));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
