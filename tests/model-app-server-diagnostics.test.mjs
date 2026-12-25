import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { createModelConnection } = require('../electron/model-connection.cjs');
const { createModelCapabilityStore } = require('../electron/model-capability-store.cjs');
const { runAppServerTask } = require('../electron/app-server-engine.cjs');
const { checkAppServerExecutable, resolveAppServerExecutable } = require('./app-server-test-entry.cjs');
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const executable = resolveAppServerExecutable({ env: process.env, projectRoot });
// Fail before test cleanup hooks or the first fixture turn if the native CLI cannot start.
checkAppServerExecutable(executable);
const address = 'http://127.0.0.1:49712/diagnostics/v1';
const endpoint = address + '/chat/completions';
const model = 'preview-fixture';
const apiKey = 'preview-fixture-credential';
const config = { baseUrl: address, model, apiKey };
const reply = (content = 'hello', finish = 'stop') => Response.json({ choices: [{ message: { content }, finish_reason: finish }] });
const bad = (status, message) => Response.json({ error: { message } }, { status });

async function fixture(t, service) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-diagnostics-test-'));
  const capabilityFile = path.join(directory, 'capabilities.json');
  const connectionFile = path.join(directory, 'connection.json');
  t.after(async () => {
    await fs.rm(capabilityFile, { force: true });
    await fs.rm(connectionFile, { force: true });
    await fs.rmdir(directory);
  });
  const runs = [], requests = [];
  const capabilities = createModelCapabilityStore(capabilityFile);
  const connection = createModelConnection(connectionFile, {
    capabilities,
    encryption: {
      isEncryptionAvailable: () => true,
      encryptString: value => Buffer.from(value),
      decryptString: value => value.toString(),
    },
    runConnectionTask: options => {
      runs.push({ messages: options.messages, rounds: options.maxRounds, tools: options.tools ?? [] });
      return runAppServerTask({ ...options, executable });
    },
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      requests.push({ url, body, auth: options.headers.authorization, redirect: options.redirect, fallback: options.allowTransportFallback });
      return service(body, requests.length);
    },
  });
  return { connection, capabilities, runs, requests };
}

test('preview greeting and every reasoning sample use strict single-round App Server tasks', { timeout: 40_000 }, async t => {
  const { connection, capabilities, runs, requests } = await fixture(t, body => body.reasoning_effort === 'ultra'
    ? bad(422, "Invalid reasoning_effort 'ultra'. Supported values: low, medium, high") : reply());
  const result = await connection.test({ ...config, reasoningEffort: 'ultra', probeReasoning: true });
  assert.equal(runs.length, 5);
  assert.deepEqual(requests.map(({ body }) => body.reasoning_effort ?? ''), ['ultra', '', 'high', 'medium', 'low']);
  for (const [i, request] of requests.entries()) {
    const messages = [{ role: 'user', content: '你好' }];
    assert.deepEqual(runs[i], { messages, rounds: 1, tools: [] });
    assert.equal(request.url, endpoint);
    assert.equal(request.auth, 'Bearer ' + apiKey);
    assert.deepEqual(request.body.messages, messages);
    assert.equal(request.body.max_tokens, 256);
    assert.equal(request.body.model, model);
    assert.equal(request.body.tools, undefined);
    assert.equal(request.redirect, 'error');
    assert.equal(request.fallback, false);
  }
  assert.equal(result.reply, 'hello');
  assert.equal(result.httpStatus, 200);
  assert.equal(result.reasoningEffort, '');
  assert.equal(result.requestedReasoningEffort, 'ultra');
  assert.deepEqual(result.reasoningSupport, { supported: true, efforts: ['low', 'medium', 'high'], complete: true });
  assert.deepEqual(result.reasoningCapabilities, capabilities.snapshot());
});

test('preview does not interpret authentication-related 400 as a rejected effort or save capability evidence', { timeout: 20_000 }, async t => {
  const { connection, runs, requests, capabilities } = await fixture(t, () => bad(400,
    "Invalid API key " + apiKey + ": Invalid reasoning_effort 'ultra'. Supported values: low, medium, high"));
  await assert.rejects(connection.test({ ...config, reasoningEffort: 'ultra', probeReasoning: true }), error =>
    /HTTP 400/.test(error.message) && !error.message.includes(apiKey));
  assert.equal(runs.length, 1);
  assert.equal(requests.length, 1);
  assert.deepEqual(capabilities.snapshot(), {});
});

test('preview benchmark uses three App Server turns and reports only complete nonblank upstream timing', { timeout: 40_000 }, async t => {
  const frame = (delta, finish = null) => 'data: ' + JSON.stringify({ choices: [{ delta, finish_reason: finish }] }) + '\n\n';
  const { connection, runs, requests } = await fixture(t, (_body, index) => {
    if (index === 1) return bad(503, 'fixture rate limit');
    if (index === 3) return reply('partial', 'length');
    return new Response(new ReadableStream({ async start(stream) {
      stream.enqueue(Buffer.from(frame({ content: ' ' })));
      await delay(50);
      stream.enqueue(Buffer.from(frame({ content: 'hello' }, 'stop')));
      stream.close();
    } }), { headers: { 'Content-Type': 'text/event-stream' } });
  });
  await connection.save({ ...config, name: 'Benchmark fixture' });
  const result = await connection.benchmark({ address, baseUrl: address, model, reasoningEffort: 'low' });
  assert.equal(runs.length, 3);
  assert.equal(requests.length, 3);
  assert.ok(requests.every(({ fallback, body }) => !fallback && body.temperature === undefined && body.reasoning_effort === 'low' && body.tools === undefined));
  assert.equal(result.succeeded, 1);
  assert.deepEqual(result.samples.map(sample => sample.status), ['http-error', 'succeeded', 'incomplete']);
  assert.equal(result.samples[0].httpStatus, 503);
  assert.ok(result.firstTextMs >= 35);
  assert.equal(result.firstTextMs, result.samples[1].firstTextMs);
  assert.ok(result.durationMs >= result.firstTextMs);
});
