import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { draftFor, project } from '../src/lib/model-center.js';

const require = createRequire(import.meta.url);
const { benchmarkChat, benchmarkApiChannels } = require('../electron/model-chat-benchmark.cjs');
const { sendModelRequest } = require('../electron/model-api-channel.cjs');
const { createModelFetch } = require('../electron/model-fetch.cjs');
const { DEFAULT_CONNECTION, createModelConnection } = require('../electron/model-connection.cjs');
const { createUsageLedger } = require('../electron/model-usage.cjs');
const { readCompletion, runModelTask } = require('../electron/agent-runtime.cjs');
const address = 'http://127.0.0.1:49712/v1';
const otherAddress = 'http://127.0.0.1:49713/v1';
const endpoint = address + '/chat/completions';
const model = 'latency-fixture';
const apiKey = 'fixture-key';
const reply = () => Response.json({ choices: [{ message: { content: '你好' }, finish_reason: 'stop' }] });
const frame = (delta, finishReason) => `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] })}\n\n`;

async function temporaryFile(t, filename) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-chat-benchmark-test-'));
  const file = path.join(directory, filename);
  t.after(async () => { await fs.rm(file, { force: true }); await fs.rmdir(directory); });
  return file;
}

const encryption = {
  isEncryptionAvailable: () => true,
  encryptString: value => Buffer.from(value, 'utf8'),
  decryptString: value => value.toString('utf8'),
};

function probeStore(file, fetchImpl, options = {}) {
  return createModelConnection(file, { encryption, fetchImpl, ...options });
}

test('same short request is sent three times and only successful samples set the medians', async () => {
  const requests = [];
  const result = await benchmarkChat({ address, model, apiKey, effort: 'low', fetchImpl: async (url, request) => {
    assert.equal(url, endpoint);
    assert.equal(request.redirect, 'error');
    assert.equal(request.headers.authorization, 'Bearer ' + apiKey);
    requests.push(JSON.parse(request.body));
    if (requests.length === 2) return new Response(null, { status: 429 });
    if (requests.length === 3) return reply();
    return new Response(frame({ reasoning_content: 'thinking' }) + frame({ content: '你好' }, 'stop'));
  } });
  assert.equal(requests.length, 3);
  assert.ok(requests.every(value => JSON.stringify(value) === JSON.stringify(requests[0])));
  assert.deepEqual(Object.keys(requests[0]).sort(), ['max_tokens', 'messages', 'model', 'reasoning_effort', 'stream']);
  assert.equal(requests[0].reasoning_effort, 'low');
  assert.equal(result.succeeded, 2);
  assert.deepEqual(result.samples[1], { status: 'http-error', httpStatus: 429 });
  for (const key of ['firstTextMs', 'durationMs']) {
    assert.equal(result[key], Math.round((result.samples[0][key] + result.samples[2][key]) / 2));
  }
  assert.ok(result.durationMs >= result.firstTextMs);
});

test('gateway errors do not add requests or count as successful benchmark samples', async () => {
  const attempts = [];
  const fetchImpl = createModelFetch({ fetch: async () => {
    attempts.push('system');
    if (attempts.length === 1) return new Response(null, { status: 503 });
    return reply();
  } }, { directFetch: async () => {
    attempts.push('direct');
    return reply();
  } });
  const result = await benchmarkChat({ address, model, apiKey, effort: 'low', fetchImpl });
  assert.deepEqual(attempts, ['system', 'system', 'system']);
  assert.deepEqual(result.samples[0], { status: 'http-error', httpStatus: 503 });
  assert.equal(result.succeeded, 2);
});

test('timeout, reasoning-only output and truncated output are failures and produce no timings', async () => {
  let requests = 0;
  const result = await benchmarkChat({ address, model, apiKey, effort: '', timeoutMs: 15, fetchImpl: async (_url, request) => {
    assert.ok(!('reasoning_effort' in JSON.parse(request.body)));
    if (++requests === 1) {
      return new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(new Error('abort')), { once: true }));
    }
    if (requests === 2) return new Response(frame({ reasoning_content: 'thinking' }, 'stop'));
    return new Response(frame({ content: 'partial' }, 'length'));
  } });
  assert.deepEqual(result.samples.map(sample => sample.status), ['timeout', 'incomplete', 'incomplete']);
  assert.equal(result.succeeded, 0);
  assert.equal(result.firstTextMs, null);
  assert.equal(result.durationMs, null);
});

test('App Server benchmark samples without visible final text are excluded from channel timings', async () => {
  const texts = ['', ' \n\t', '你好'];
  const result = await benchmarkChat({ address, model, apiKey, effort: 'low', runSample: async () => ({
    text: texts.shift(), metrics: { status: 'succeeded', firstVisibleTextMs: 12, durationMs: 40 },
  }) });
  assert.equal(result.succeeded, 1);
  assert.deepEqual(result.samples, [
    { status: 'incomplete' },
    { status: 'incomplete' },
    { status: 'succeeded', firstTextMs: 12, durationMs: 40 },
  ]);
  assert.equal(result.firstTextMs, 12);
  assert.equal(result.durationMs, 40);
});

test('chat timing and protocol comparison retain the bound service proxy through the App Server runner', async t => {
  const file = await temporaryFile(t, 'connection.json');
  const proxyUrl = 'http://127.0.0.1:49714';
  const requests = [];
  const runConnectionTask = async ({ connection: route, fetchImpl, emit }) => {
    const response = await sendModelRequest(route, {
      model: route.model, stream: true, max_tokens: 64, messages: [{ role: 'user', content: '你好' }],
    }, { fetchImpl });
    const text = (await readCompletion(response, { apiKey: route.apiKey })).content;
    emit({ type: 'request-metrics', status: 'succeeded', firstVisibleTextMs: 5, durationMs: 12 });
    return { text };
  };
  const connection = probeStore(file, async (url, options) => {
    requests.push({ url, proxyUrl: options.proxyUrl || '', proxyId: options.proxyId || '' });
    if (url.endsWith('/responses')) return Response.json({ status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: '你好' }] }] });
    return new Response(frame({ content: '你好' }) + frame({}, 'stop'), {
      headers: { 'content-type': 'text/event-stream' },
    });
  }, { runConnectionTask });
  const saved = await connection.save({ ...DEFAULT_CONNECTION, name: 'Fixture', baseUrl: address, addresses: [address],
    model, models: [model], apiKey, reasoningEffort: 'low', apiProtocol: 'chat' });
  const draft = draftFor(saved);
  draft.directory.services[0].proxyUrl = proxyUrl;
  await connection.save(project(draft, draft));

  const chatResult = await connection.benchmark({ address, modelChannel: 'main', model, reasoningEffort: 'low' });
  assert.equal(chatResult.succeeded, 3);
  assert.equal(requests.length, 3);
  assert.ok(requests.every(request => request.proxyUrl === proxyUrl && request.proxyId === 'legacy-main'));

  requests.length = 0;
  const comparison = await connection.benchmarkChannels({ address, model, reasoningEffort: 'low' });
  assert.equal(requests.length, 6);
  assert.deepEqual(requests.map(request => request.url.endsWith('/responses') ? 'responses' : 'chat'),
    ['chat', 'responses', 'responses', 'chat', 'chat', 'responses']);
  assert.ok(requests.every(request => request.proxyUrl === proxyUrl && request.proxyId === 'legacy-main'));
  assert.equal(comparison.results.every(result => result.succeeded === 3), true);
});

test('API channel comparison alternates routes and excludes unsuccessful samples from full-response medians', async () => {
  const order = [];
  const values = {
    chat: [
      { status: 'succeeded', firstVisibleTextMs: 12, durationMs: 100 },
      { status: 'failed', firstVisibleTextMs: 1, durationMs: 1 },
      { status: 'succeeded', firstVisibleTextMs: 14, durationMs: 100 },
    ],
    responses: [
      { status: 'succeeded', firstVisibleTextMs: 80, durationMs: 80 },
      { status: 'failed', firstVisibleTextMs: 1, durationMs: 1 },
      { status: 'succeeded', firstVisibleTextMs: 90, durationMs: 80 },
    ],
  };
  const result = await benchmarkApiChannels({ address, model, apiKey, effort: 'high', runSample: async request => {
    order.push(request.apiProtocol);
    assert.equal(request.model, model);
    assert.equal(request.effort, 'high');
    assert.equal(request.prompt, '请只回复“你好”，不要添加其他内容。');
    const metrics = values[request.apiProtocol].shift();
    return { text: metrics.status === 'succeeded' ? '你好' : '', metrics };
  } });
  assert.deepEqual(order, ['chat', 'responses', 'responses', 'chat', 'chat', 'responses']);
  assert.equal(result.trialsPerProtocol, 3);
  assert.equal(result.results.find(item => item.apiProtocol === 'chat').succeeded, 2);
  assert.equal(result.results.find(item => item.apiProtocol === 'chat').durationMs, 100);
  assert.equal(result.results.find(item => item.apiProtocol === 'responses').succeeded, 2);
  assert.equal(result.results.find(item => item.apiProtocol === 'responses').durationMs, 80);
});

test('automatic channel choice compares complete response time and persists only the winning protocol', async t => {
  const file = await temporaryFile(t, 'connection.json');
  const requests = [];
  const encoder = new TextEncoder();
  const connection = probeStore(file, async (url, request) => {
    const body = JSON.parse(request.body);
    const protocol = url.endsWith('/responses') ? 'responses' : 'chat';
    requests.push({ protocol, body });
    if (protocol === 'responses') {
      await new Promise(resolve => setTimeout(resolve, 10));
      return new Response(JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '你好' }] }] }),
        { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(encoder.encode(frame({ content: '你好' })));
      setTimeout(() => { controller.enqueue(encoder.encode(frame({}, 'stop'))); controller.close(); }, 80);
    } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  });
  await connection.save({ ...DEFAULT_CONNECTION, name: 'Fixture', baseUrl: address, addresses: [address], model, models: [model], apiKey,
    reasoningEffort: 'low', apiProtocol: 'chat', note: 'keep this value', toolProtocol: 'json' });
  const before = JSON.parse(await fs.readFile(file, 'utf8'));
  const result = await connection.benchmarkChannels({ address, model, reasoningEffort: 'low' });
  const after = JSON.parse(await fs.readFile(file, 'utf8'));

  assert.equal(requests.length, 6);
  assert.deepEqual(requests.filter(row => row.protocol === 'chat').map(row => row.body.reasoning_effort), Array(3).fill('low'));
  assert.deepEqual(requests.filter(row => row.protocol === 'responses').map(row => row.body.reasoning.effort), Array(3).fill('low'));
  assert.ok(requests.filter(row => row.protocol === 'chat').every(row => row.body.max_tokens === 64));
  assert.ok(requests.filter(row => row.protocol === 'responses').every(row => row.body.max_output_tokens === 64));
  const chat = result.results.find(row => row.apiProtocol === 'chat');
  const responses = result.results.find(row => row.apiProtocol === 'responses');
  assert.ok(chat.firstTextMs < responses.firstTextMs, 'streaming Chat should show text before the non-streaming Responses payload');
  assert.ok(chat.durationMs > responses.durationMs, 'the complete response should determine the selected route');
  assert.equal(result.winningProtocol, 'responses');
  assert.equal(result.selectedProtocol, 'responses');
  assert.equal(result.autoSaved, true);
  assert.equal(after.config.apiProtocol, 'responses');
  assert.equal(after.config.reasoningEffort, 'low');
  assert.equal(after.config.note, 'keep this value');
  assert.equal(after.config.toolProtocol, 'json');
  assert.equal(after.encryptedKey, before.encryptedKey);
  assert.deepEqual({ ...after.config, apiProtocol: before.config.apiProtocol }, before.config);
});

test('channel auto-selection refuses stale settings and keeps the saved protocol when every sample fails', async t => {
  const file = await temporaryFile(t, 'connection.json');
  let requests = 0;
  const connection = probeStore(file, async url => {
    requests++;
    return new Response('unavailable', { status: url.endsWith('/responses') ? 400 : 503 });
  });
  await connection.save({ ...DEFAULT_CONNECTION, name: 'Fixture', baseUrl: address, addresses: [address], model, models: [model], apiKey,
    reasoningEffort: 'low', apiProtocol: 'chat' });
  const before = await fs.readFile(file);
  await assert.rejects(connection.benchmarkChannels({ address: otherAddress, model, reasoningEffort: 'low' }), /请先保存当前服务地址/);
  assert.equal(requests, 0);
  const result = await connection.benchmarkChannels({ address, model, reasoningEffort: 'low' });
  assert.equal(requests, 6);
  assert.equal(result.winningProtocol, null);
  assert.equal(result.selectedProtocol, 'chat');
  assert.equal(result.autoSaved, false);
  assert.deepEqual(await fs.readFile(file), before);
});

test('draft keys stay on the selected route and a second benchmark cannot start concurrently', async t => {
  const file = await temporaryFile(t, 'connection.json');
  const requests = [];
  let release;
  let started;
  const startedRequest = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const connection = probeStore(file, async (url, request) => {
    requests.push([url, request.headers.authorization]);
    if (requests.length === 1) { started(); await gate; }
    return reply();
  });
  await connection.save({ name: 'Fixture', baseUrl: address, addresses: [address, otherAddress], model, apiKey });
  const before = await fs.readFile(file);
  await assert.rejects(connection.benchmark({ address: otherAddress, baseUrl: address, model, apiKey: 'draft-key' }), /填写 API Key/);
  assert.deepEqual(requests, []);
  const activeBenchmark = connection.benchmark({ address: otherAddress, baseUrl: otherAddress, model, apiKey: 'draft-key' });
  await startedRequest;
  try {
    await assert.rejects(connection.benchmark({ address, baseUrl: address, model }), /正在进行/);
  } finally { release(); }
  assert.equal((await activeBenchmark).succeeded, 3);
  assert.deepEqual(requests.splice(0), Array(3).fill([otherAddress + '/chat/completions', 'Bearer draft-key']));
  await connection.benchmark({ address, baseUrl: otherAddress, model, apiKey: 'draft-key' });
  assert.deepEqual(requests, Array(3).fill([endpoint, 'Bearer ' + apiKey]));
  assert.deepEqual(await fs.readFile(file), before);
});

test('ordinary connection test omits default effort and uses the selected explicit effort', async t => {
  const file = await temporaryFile(t, 'connection.json');
  const requests = [];
  const connection = probeStore(file, async (_url, request) => {
    requests.push(JSON.parse(request.body));
    return reply();
  });
  const config = { name: 'Fixture', baseUrl: address, model, apiKey, reasoningEffort: '' };
  assert.equal((await connection.test(config)).reasoningEffort, '');
  assert.equal((await connection.test({ ...config, reasoningEffort: 'low' })).reasoningEffort, 'low');
  assert.deepEqual(requests.map(body => body.reasoning_effort), [undefined, 'low']);
  assert.ok(requests.every(body => body.tools === undefined && body.messages.at(-1).content === '你好'));
});

test('buffered reply metrics distinguish model data from usable text and survive ledger reload', async t => {
  const events = [];
  const tools = [{ type: 'function', function: { name: 'example', parameters: { type: 'object' } } }];
  let stream;
  const response = new Response(new ReadableStream({ start(controller) { stream = controller; } }));
  const output = runModelTask({ connection: { endpoint, model, apiKey, toolProtocol: 'json' }, messages: [], tools,
    emit: event => {
      events.push(event);
      if (event.phase === 'buffering-json') {
        setTimeout(() => stream.enqueue(Buffer.from(frame({ content: '你好"}' }, 'stop'))), 32);
      }
    },
    fetchImpl: async () => {
      stream.enqueue(Buffer.from(frame({ reasoning: 'thinking' }) + frame({ content: '{"type":"final","content":"' })));
      return response;
    },
  });
  assert.equal((await output).text, '你好');
  const metrics = events.find(event => event.type === 'request-metrics');
  assert.ok(metrics.firstVisibleTextMs >= metrics.firstTextMs + 10);
  assert.ok(metrics.firstTextMs >= metrics.firstTokenMs);
  assert.deepEqual(events.filter(event => event.type === 'delta').map(event => event.text), ['你好']);
  const file = await temporaryFile(t, 'usage.json');
  const ledger = createUsageLedger(file);
  await ledger.record({ model, status: 'succeeded', durationMs: 10 });
  await ledger.record(metrics);
  const { records } = await createUsageLedger(file).get();
  assert.equal(records[0].firstVisibleTextMs, metrics.firstVisibleTextMs);
  assert.equal(records[1].firstVisibleTextMs, null);
});
