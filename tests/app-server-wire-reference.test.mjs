import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAppServerExecutable, resolveAppServerExecutable } from './app-server-test-entry.cjs';
import { createInterface } from 'node:readline';
import test from 'node:test';

// Drive the bundled Codex binary directly against the Responses wire, without Scodex's bridge.
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const executable = resolveAppServerExecutable({ env: process.env, projectRoot });
// Preflight before any test registers subprocess cleanup; a missing CLI must fail fast, never hang a t.after hook.
checkAppServerExecutable(executable);
const traceNative = process.env.SCODEX_TRACE_NATIVE === '1';
const frame = (reply, type, fields) => reply.write('data: ' + JSON.stringify({ type, ...fields }) + '\n\n');
const item = text => ({ id: 'msg_fixture', type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] });
const response = (status, fields) => ({ id: 'resp_fixture', object: 'response', model: 'fixture', status, output: [], ...fields });
function finish(reply, text) {
  frame(reply, 'response.output_item.done', { output_index: 0, item: item(text) });
  frame(reply, 'response.completed', { response: response('completed', { output: [item(text)] }) });
  reply.end();
}

async function native(t, behavior, { every = false, status = 200 } = {}) {
  const tmp = await fs.realpath(os.tmpdir());
  const home = await fs.mkdtemp(path.join(tmp, 'scodex-wire-fixture-'));
  const cwd = path.join(home, 'project');
  await fs.mkdir(cwd);
  let requests = 0;
  const server = http.createServer((req, reply) => {
    assert.equal(req.url, '/v1/responses');
    req.resume();
    req.once('end', () => {
      const attempt = ++requests;
      const failing = attempt === 1 || every;
      const httpStatus = failing ? status : 200;
      if (httpStatus !== 200) {
        reply.writeHead(httpStatus, { 'Content-Type': 'application/json' });
        behavior(reply);
        return;
      }
      reply.writeHead(200, { 'Content-Type': 'text/event-stream' });
      frame(reply, 'response.created', { response: response('in_progress') });
      if (failing) behavior(reply); else finish(reply, 'retry finished');
    });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  await fs.writeFile(path.join(home, 'config.toml'), [
    'model = "fixture"', 'model_provider = "fixture"', 'approval_policy = "never"', 'sandbox_mode = "read-only"',
    'web_search = "disabled"', 'analytics.enabled = false', 'features.shell_tool = false', 'features.plugins = false',
    'features.hooks = false', '[model_providers.fixture]', 'name = "fixture"', 'wire_api = "responses"',
    'base_url = "http://127.0.0.1:' + server.address().port + '/v1"',
  ].join('\n') + '\n', { flag: 'wx' });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(systemroot|windir|comspec|systemdrive)$/i.test(k)));
  Object.assign(env, { CODEX_HOME: home, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TMP: home, TEMP: home, NO_PROXY: '127.0.0.1' });
  const child = spawn(executable, ['app-server', '--listen', 'stdio://'], { cwd, env, windowsHide: true });
  child.stderr.resume();
  const exit = once(child, 'exit');
  t.after(async () => {
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exit;
    server.close(); server.closeAllConnections();
    const target = await fs.realpath(home);
    assert.equal(path.dirname(target).toLowerCase(), tmp.toLowerCase());
    assert.match(path.basename(target), /^scodex-wire-fixture-/);
    await fs.rm(target, { recursive: true, maxRetries: 3, retryDelay: 100 });
  });
  const lines = createInterface({ input: child.stdout });
  const calls = new Map();
  const errors = [];
  let completed;
  const terminal = new Promise(resolve => { completed = resolve; });
  lines.on('line', line => {
    const message = JSON.parse(line);
    if (message.method === 'error') {
      const { error, willRetry } = message.params;
      errors.push({ willRetry, info: error.codexErrorInfo, message: error.message });
    }
    if (message.method === 'turn/completed') completed(message.params.turn);
    if (calls.has(message.id)) { calls.get(message.id)(message); calls.delete(message.id); }
  });
  let id = 0;
  const send = (method, params, ident) => child.stdin.write(JSON.stringify({ method, params, id: ident }) + '\n');
  const rpc = async (method, params) => {
    const ident = ++id;
    const reply = new Promise(resolve => calls.set(ident, resolve));
    send(method, params, ident);
    const { error, result } = await reply;
    assert.equal(error, undefined, method + ': ' + JSON.stringify(error));
    return result;
  };
  await rpc('initialize', { clientInfo: { name: 'scodex_wire_test', version: '1.0.0' }, capabilities: { experimentalApi: true } });
  send('initialized');
  const opened = await rpc('thread/start', { cwd, model: 'fixture', modelProvider: 'fixture', ephemeral: true, environments: [] });
  await rpc('turn/start', { threadId: opened.thread.id, input: [{ type: 'text', text: 'Only use the loopback fixture.' }] });
  const turn = await terminal;
  return { requests, status: turn.status, errors, terminalInfo: turn.error?.codexErrorInfo };
}

const fail = code => reply => {
  frame(reply, 'response.failed', { response: response('failed', { error: { code, message: 'synthetic upstream error' } }) });
  reply.end();
};
const examples = [
  ['disconnect', reply => {
    frame(reply, 'response.output_item.added', { output_index: 0, item: { ...item(''), status: 'in_progress' } });
    frame(reply, 'response.output_text.delta', { item_id: 'msg_fixture', output_index: 0, content_index: 0, delta: 'unfinished' });
    setTimeout(() => reply.destroy(), 45);
  }, 2, 'completed'],
  ['malformed then complete', reply => { reply.write('data: {malformed\n\n'); finish(reply, 'valid terminal'); }, 1, 'completed'],
  ['malformed then EOF', reply => { reply.end('data: {malformed\n\n'); }, 2, 'completed'],
  ['generic service failure', fail('server_error'), 2, 'completed'],
  ['overloaded', fail('server_is_overloaded'), 1, 'failed'],
  ['quota', fail('insufficient_quota'), 1, 'failed'],
  ['unknown policy code', fail('content_policy_violation'), 2, 'completed'],
];
for (const [name, behavior, expectedRequests, expectedStatus] of examples) {
  test('bundled Codex Responses wire: ' + name, { timeout: 20_000 }, async t => {
    const actual = await native(t, behavior);
    if (traceNative) t.diagnostic(JSON.stringify(actual));
    assert.equal(actual.requests, expectedRequests);
    assert.equal(actual.status, expectedStatus);
    if (expectedRequests > 1) assert.ok(actual.errors.some(error => error.willRetry));
  });
}


for (const status of [401, 403]) {
  test('bundled Codex custom provider HTTP ' + status, { timeout: 25_000 }, async t => {
    const actual = await native(t, res => res.end('{"error":{"message":"synthetic HTTP failure"}}'), { every: true, status });
    if (traceNative) t.diagnostic(JSON.stringify(actual));
    assert.equal(actual.status, 'failed');
    assert.equal(actual.requests, 6);
  });
}
