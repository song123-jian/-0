// Normalize exactly two known, text-only client turns to the same HTTPS request.
// The credential comes from an existing, origin-bound Scodex profile via safeStorage.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const { once } = require('node:events');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { wait } = require('./agent-workflow-ui.cjs');

const sha = text => createHash('sha256').update(text).digest('hex');
const redact = text => String(text || '').replace(/sk-[\w-]{8,}|bearer\s+[\w.-]+/gi, '[redacted]')
  .replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted URL]').slice(0, 240);
const [scodex, codex, version, connectionFile, promptFile, instructionsFile, output] = process.argv.slice(2);
const upstreamTimeoutMs = Number(process.env.SCODEX_PARITY_UPSTREAM_TIMEOUT_MS ?? 110000);
assert.ok(Number.isSafeInteger(upstreamTimeoutMs) && upstreamTimeoutMs >= 110000 && upstreamTimeoutMs <= 240000,
  'SCODEX_PARITY_UPSTREAM_TIMEOUT_MS must be 110000–240000 milliseconds');
assert.ok(version && [scodex, codex, connectionFile, promptFile, instructionsFile, output].every(file => file && path.isAbsolute(file)),
  'Pass absolute SCODEX_EXE CODEX_CLI VERSION CONNECTION_FILE USER_FIXTURE SYSTEM_FIXTURE NEW_OUTPUT_DIRECTORY');

function run(file, args, env, streams, timeout) {
  const child = spawn(file, args, { windowsHide: true, env, stdio: streams, timeout });
  const exit = new Promise(resolve => {
    child.once('error', error => resolve({ code: null, error: error.code }));
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  return { child, exit };
}

async function openBinding(connection, origin) {
  const electron = path.join(__dirname, '..', 'node_modules', 'electron', 'dist', 'electron.exe');
  const binding = JSON.parse(await fs.readFile(connection, 'utf8'));
  const localState = JSON.parse(await fs.readFile(path.join(path.dirname(connection), 'Local State'), 'utf8'));
  assert.ok(binding.keyOrigin === origin && binding.encryptedKey && localState.os_crypt?.encrypted_key
    && !localState.os_crypt.app_bound_encrypted_key, 'Existing profile credential does not match the verified HTTPS origin');
  return { electron, binding, localState: { os_crypt: { encrypted_key: localState.os_crypt.encrypted_key } } };
}

const frame = (res, type, fields) => res.write('data: ' + JSON.stringify({ type, ...fields }) + '\n\n');
function relayReply(res, side, reply, model) {
  const content = reply.text;
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
  if (side === 'codex') {
    const output = [{ id: 'msg_fixture', type: 'message', status: 'completed', role: 'assistant',
      content: [{ type: 'output_text', text: content, annotations: [] }] }];
    const response = { id: 'resp_fixture', object: 'response', model, status: 'completed', output };
    frame(res, 'response.created', { response: { ...response, status: 'in_progress', output: [] } });
    frame(res, 'response.output_item.done', { output_index: 0, item: output[0] });
    frame(res, 'response.completed', { response });
  } else {
    for (const chunk of content.match(/[\s\S]{1,93}/gu) || []) {
      res.write('data: ' + JSON.stringify({ model, choices: [{ index: 0, delta: { content: chunk } }] }) + '\n\n');
    }
    res.write('data: ' + JSON.stringify({ model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
  }
  res.end();
}

async function readBody(request) {
  const parts = [];
  let size = 0;
  for await (const part of request) {
    size += part.length;
    assert.ok(size <= 2 * 1024 * 1024, 'Unexpected fixture body size');
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

const contents = content => Array.isArray(content) ? content.map(item => item.text || '').join('') : typeof content === 'string' ? content : '';

async function main() {
  const [prompt, instructions, source] = await Promise.all([
    fs.readFile(promptFile, 'utf8'), fs.readFile(instructionsFile, 'utf8'), fs.readFile(connectionFile, 'utf8').then(JSON.parse),
  ]);
  assert.ok(prompt && prompt === prompt.trim() && !/[\r\n]/.test(prompt) && instructions.trim());
  const endpoint = new URL(source.config.baseUrl.replace(/\/$/, '') + '/chat/completions');
  assert.equal(endpoint.protocol, 'https:');
  assert.ok(!endpoint.username && !endpoint.password && !endpoint.hash && !endpoint.search);
  const model = source.config.model;
  const effort = source.config.reasoningEffort;
  assert.ok(model && effort && source.keyOrigin === endpoint.origin && source.config.routeEnabled);
  const borrowed = await openBinding(connectionFile, endpoint.origin);
  await fs.mkdir(output);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-common-wire-'));
  const profile = path.join(temp, 'profile'), codexHome = path.join(temp, 'codex-home'), work = path.join(temp, 'project');
  await Promise.all([profile, codexHome, work].map(dir => fs.mkdir(dir)));
  const protectedState = path.join(profile, 'Local State');
  await fs.writeFile(protectedState, JSON.stringify(borrowed.localState), { flag: 'wx' });

  // Only this Electron child can see the key. Nothing from either incoming request is forwarded.
  const requestBody = JSON.stringify({ model, reasoning_effort: effort, stream: true, messages: [
    { role: 'system', content: instructions }, { role: 'user', content: prompt },
  ] });
  const requestSource = path.join(temp, 'request.cjs');
  await fs.writeFile(requestSource, String.raw`
    const fs = require('node:fs');
    const { app, net, safeStorage } = require('electron');
    app.setPath('userData', process.env.SCODEX_PARITY_PROFILE);
    let phase = 'startup';
    const emit = value => process.stdout.write(JSON.stringify(value), () => app.exit(0));
    app.whenReady().then(async () => {
      const { endpoint, body, encrypted, timeoutMs } = JSON.parse(fs.readFileSync(0, 'utf8'));
      phase = 'decrypt';
      const key = safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
      const start = Date.now();
      phase = 'connect';
      const res = await net.fetch(endpoint, { method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store',
        signal: AbortSignal.timeout(timeoutMs), headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key }, body });
      phase = 'stream';
      let text = '', finishReason, model, fingerprint;
      if (res.ok) {
        const wire = await res.text();
        for (const line of wire.split(/\r?\n/)) {
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          const value = JSON.parse(data);
          text += value.choices?.[0]?.delta?.content || '';
          finishReason = value.choices?.[0]?.finish_reason || finishReason;
          model = value.model ?? model;
          fingerprint = value.system_fingerprint ?? fingerprint;
        }
      }
      emit({ status: res.status, startedAt: new Date(start).toISOString(), durationMs: Date.now() - start, text, finishReason, model, fingerprint });
    }).catch(error => emit({ errorPhase: phase, errorClass: error.name, code: error.code || error.cause?.code || null }));
  `, { flag: 'wx' });
  const report = { mode: 'two equal upstream requests via a controlled local relay', model, reasoningEffort: effort,
    userSha256: sha(prompt), systemSha256: sha(instructions), upstream: { endpointOriginSha256: sha(endpoint.origin),
      bodySha256: sha(requestBody), protocol: 'https/chat/completions', stream: true, timeoutMs: upstreamTimeoutMs }, isolatedDirectory: temp,
    nativePromptsReplacedBySharedFixture: true, nativeUiSystemPromptEquivalence: 'unavailable', requests: {}, fixtureErrors: [] };
  const jobs = [];
  let releaseRequests;
  const paired = new Promise(resolve => { releaseRequests = resolve; });
  let accepting = true;
  const server = http.createServer(async (req, res) => {
    try {
      const side = req.url === '/scodex/v1/chat/completions' ? 'scodex'
        : req.url === '/codex/v1/responses' ? 'codex' : null;
      if (!accepting || !side || req.method !== 'POST' || report.requests[side]) { res.writeHead(409); res.end(); return; }
      const body = await readBody(req);
      const content = side === 'scodex' ? body.messages : body.input;
      assert.equal(body.model, model);
      const users = content.filter(message => message.role === 'user').map(message => contents(message.content));
      assert.ok(users.includes(prompt), side + ' did not submit the exact fixture text');
      assert.ok(!report.requests[side]);
      const row = { receivedAt: new Date().toISOString(), exactUserPrompt: true, selectedModel: body.model,
        incomingEffort: body.reasoning_effort ?? body.reasoning?.effort ?? null, clientToolDefinitions: (body.tools || []).length,
        upstreamToolDefinitions: 0, upstreamBodySha256: sha(requestBody) };
      report.requests[side] = row;
      if (Object.keys(report.requests).length === 2) releaseRequests(true);
      const both = await Promise.race([paired, new Promise(resolve => setTimeout(() => resolve(false), 20000).unref())]);
      assert.ok(both, 'Both clients must arrive before the shared HTTPS requests start');
      const env = { ...process.env, SCODEX_PARITY_PROFILE: profile };
      delete env.ELECTRON_RUN_AS_NODE;
      const result = run(borrowed.electron, [requestSource, '--disable-gpu'], env, ['pipe', 'pipe', 'ignore'], upstreamTimeoutMs + 23000);
      jobs.push(result.exit);
      result.child.stdin.on('error', () => {});
      result.child.stdin.end(JSON.stringify({ endpoint: endpoint.href, body: requestBody, encrypted: borrowed.binding.encryptedKey, timeoutMs: upstreamTimeoutMs }), 'utf8');
      let stdout = '';
      result.child.stdout.setEncoding('utf8').on('data', data => { if (stdout.length <= 2 * 1024 * 1024) stdout += data; });
      const ended = await result.exit;
      assert.equal(ended.code, 0, 'HTTPS request helper failed');
      const reply = JSON.parse(stdout);
      if (reply.errorPhase) row.upstreamFailure = { phase: reply.errorPhase, kind: reply.errorClass, code: reply.code };
      Object.assign(row, { upstreamStartedAt: reply.startedAt, upstreamStatus: reply.status, durationMs: reply.durationMs,
        finishReason: reply.finishReason || null, returnedModel: reply.model || null,
        modelFingerprint: reply.fingerprint || null, replyLength: reply.text?.length || 0 });
      assert.ok(reply.status === 200 && typeof reply.text === 'string' && reply.text.trim() && reply.finishReason === 'stop',
        side + ' upstream did not return a complete nonempty answer');
      row.replySha256 = sha(reply.text);
      await fs.writeFile(path.join(output, side + '-upstream.md'), reply.text, { flag: 'wx' });
      relayReply(res, side, reply, model);
    } catch (error) {
      report.fixtureErrors.push(redact(error.message));
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Controlled comparison failed. See the redacted fixture report.' }));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let clientExits = [];
  try {
    const port = server.address().port;
    const goFile = path.join(output, 'start.txt'), scodexOutput = path.join(output, 'scodex');
    await fs.writeFile(path.join(codexHome, 'config.toml'), [
      'model = ' + JSON.stringify(model), 'model_provider = "fixture"', 'model_reasoning_effort = ' + JSON.stringify(effort),
      'approval_policy = "never"', 'sandbox_mode = "read-only"', 'web_search = "disabled"',
      'analytics.enabled = false', 'features.shell_tool = false', 'features.plugins = false', 'features.hooks = false',
      '[model_providers.fixture]', 'name = "loopback"', 'wire_api = "responses"', 'request_max_retries = 0', 'stream_max_retries = 0',
      'stream_idle_timeout_ms = ' + (upstreamTimeoutMs + 30000),
      'base_url = "http://127.0.0.1:' + port + '/codex/v1"',
    ].join('\n'), { flag: 'wx' });
    const app = run(process.execPath, [path.join(__dirname, 'chat-output-live-ui.cjs'), scodex, scodexOutput, version, '--relay',
      'http://127.0.0.1:' + port + '/scodex/v1'], { ...process.env, SCODEX_LIVE_CAPTURE_COPY: '1', SCODEX_CHAT_OUTPUT_START_FILE: goFile,
      SCODEX_CHAT_OUTPUT_PROMPT_FILE: promptFile, SCODEX_PARITY_MODEL: model, SCODEX_PARITY_EFFORT: effort,
      SCODEX_PARITY_UI_COMPLETION_TIMEOUT_MS: String(upstreamTimeoutMs + 65000) }, ['ignore', 'inherit', 'inherit']);
    clientExits = [app.exit];
    await wait(async () => {
      if (app.child.exitCode !== null) throw Error('Scodex exited before the paired submission');
      return fs.access(path.join(scodexOutput, 'ready.txt')).then(() => true, () => false);
    }, 'Wait for Scodex composer', 35000);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(systemroot|windir|comspec|systemdrive|path)$/i.test(key)));
    Object.assign(env, { CODEX_HOME: codexHome, TMP: temp, TEMP: temp, NO_PROXY: '127.0.0.1' });
    report.codexCli = execFileSync(codex, ['--version'], { encoding: 'utf8', windowsHide: true }).trim();
    const cli = run(codex, ['exec', '--json', '--ephemeral', '--ignore-rules', '--skip-git-repo-check', '--cd', work, '-'], env,
      ['pipe', 'pipe', 'ignore'], upstreamTimeoutMs + 50000);
    clientExits.push(cli.exit);
    let codexText = '';
    readline.createInterface({ input: cli.child.stdout }).on('line', line => {
      try {
        const event = JSON.parse(line);
        if (event.type === 'turn.completed' || event.type === 'turn.failed') report.codexTerminal = event.type;
        if (event.type === 'item.completed' && event.item?.type === 'agent_message') codexText = event.item.text;
        if (event.type === 'error') report.fixtureErrors.push(redact(event.message));
      } catch {}
    });
    cli.child.stdin.on('error', () => {});
    cli.child.stdin.end(prompt, 'utf8');
    await fs.writeFile(goFile, 'go\n', { flag: 'wx' });
    report.clients = await Promise.all(clientExits);
    const appReport = JSON.parse(await fs.readFile(path.join(scodexOutput, 'live-chat.json'), 'utf8'));
    const a = report.requests.scodex, b = report.requests.codex;
    assert.ok(a && b && a.replySha256 && b.replySha256 && report.clients.every(row => row.code === 0));
    assert.equal(sha(codexText), b.replySha256);
    assert.equal(appReport.replySha256, a.replySha256);
    assert.equal(report.codexTerminal, 'turn.completed');
    report.upstreamStartDifferenceMs = Math.abs(Date.parse(a.upstreamStartedAt) - Date.parse(b.upstreamStartedAt));
    report.replyBytesEqual = a.replySha256 === b.replySha256;
    report.status = 'observed';
  } catch (error) {
    report.status = 'incomplete';
    report.fixtureErrors.push(redact(error.message));
    if (!report.clients) report.clients = await Promise.all(clientExits);
  } finally {
    accepting = false;
    server.close();
    server.closeAllConnections();
    await Promise.all(jobs);
    await fs.unlink(protectedState);
    report.temporaryCredentialRemoved = true;
    await fs.writeFile(path.join(output, 'common-wire.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ status: report.status, requests: report.requests, replyBytesEqual: report.replyBytesEqual, errors: report.fixtureErrors }));
    if (report.status !== 'observed') process.exitCode = 1;
  }
}

main().catch(error => { console.error(redact(error.message)); process.exitCode = 1; });
