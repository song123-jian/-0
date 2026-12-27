import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { normalizeConnection, DEFAULT_CONNECTION } = require('../electron/model-connection.cjs');
const { runModelTask } = require('../electron/agent-runtime.cjs');
const { runIndependentModels } = require('../electron/model-team.cjs');
const { MODEL_MODES } = require('../electron/model-modes.cjs');
const { createSubagentCoordinator } = require('../electron/subagent-coordinator.cjs');
const connection = { endpoint: 'http://127.0.0.1/v1/chat/completions', apiKey: 'test', model: 'fixture', toolProtocol: 'native', retryLimit: 0 };
const messages = [{ role: 'system', content: 'Task instructions' }, { role: 'user', content: 'Produce a result' }];
const encode = new TextEncoder();
const pending = () => new Promise(() => {});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const streamed = source => new Response(new ReadableStream(source), { headers: { 'content-type': 'text/event-stream' } });
const delta = text => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`;

test('profiles use the shared execution policy and ten same-task attempts', () => {
  const config = normalizeConnection(DEFAULT_CONNECTION);
  assert.deepEqual([config.responseHeaderTimeoutSec, config.responseChunkTimeoutSec, config.sseIdleTimeoutSec, config.initialResponseTimeoutSec, config.requestTotalTimeoutSec, config.subagentStallTimeoutSec, config.sameTaskAttempts, config.subagentMaxConcurrent], [60, 120, 120, 60, 600, 600, 10, 2]);
  const clamped = normalizeConnection({ ...config, responseHeaderTimeoutSec: -1, requestTotalTimeoutSec: 0, sameTaskAttempts: 11, subagentMaxConcurrent: 6 });
  assert.deepEqual([clamped.responseHeaderTimeoutSec, clamped.requestTotalTimeoutSec, clamped.sameTaskAttempts, clamped.subagentMaxConcurrent], [1, 600, 10, 6]);
  assert.deepEqual(MODEL_MODES.map(item => item.label), Array.from({ length: 6 }, (_, i) => `模型${i + 1}`));
});

test('request times out before headers even when fetch does not honor abort', { timeout: 1200 }, async () => {
  const events = [];
  let signal;
  await assert.rejects(runModelTask({ connection, messages, tools: [], fetchImpl: (_url, options) => { signal = options.signal; return pending(); }, requestTimeouts: { headersMs: 25 }, emit: e => events.push(e) }), { code: 'MODEL_HEADERS_TIMEOUT' });
  assert.equal(signal.aborted, true);
  assert.equal(events.find(e => e.type === 'request-metrics')?.networkErrorCode, 'MODEL_HEADERS_TIMEOUT');
});

test('transport gap and effective SSE idle are different failures; heartbeat is not model progress', { timeout: 1200 }, async () => {
  let heartbeat;
  const run = (fetchImpl, requestTimeouts) => runModelTask({ connection, messages, tools: [], fetchImpl, requestTimeouts });
  try {
    await assert.rejects(run(() => streamed({}), { chunkMs: 25, sseIdleMs: 500 }), { code: 'MODEL_CHUNK_TIMEOUT' });
    await assert.rejects(run(() => streamed({ start(c) { heartbeat = setInterval(() => c.enqueue(encode.encode(': keepalive\n\n')), 8); }, cancel() { clearInterval(heartbeat); } }), { chunkMs: 500, initialSseIdleMs: 30, sseIdleMs: 30 }), { code: 'MODEL_SSE_IDLE' });
  } finally { clearInterval(heartbeat); }
});

test('continuous SSE progress can exceed the idle budget; only an explicit request total caps it', { timeout: 1600 }, async () => {
  function fetchImpl() {
    let timer;
    return streamed({ start(c) {
      let count = 0;
      const tick = () => {
        c.enqueue(encode.encode(delta('x')));
        if (++count === 5) { c.enqueue(encode.encode('data: [DONE]\n\n')); c.close(); }
        else timer = setTimeout(tick, 20);
      };
      tick();
    }, cancel() { clearTimeout(timer); } });
  }
  const config = { connection, messages, tools: [], fetchImpl };
  const result = await runModelTask({ ...config, requestTimeouts: { headersMs: 500, chunkMs: 60, sseIdleMs: 60, totalMs: 0 } });
  assert.equal(result.text, 'xxxxx');
  const partials = [];
  await assert.rejects(runModelTask({ ...config, requestTimeouts: { sseIdleMs: 300, totalMs: 45 }, onPartialText: text => partials.push(text) }), { code: 'MODEL_REQUEST_TOTAL_TIMEOUT' });
  assert.match(partials[0], /^x{1,4}$/);
});

test('candidate retries only an unfinished route, restores partial progress, and stops at the attempt limit', { timeout: 1200 }, async () => {
  const models = [{ role: 'main', model: 'm1' }, { role: 'explorer', model: 'm2' }];
  const counts = { main: 0, explorer: 0 };
  const work = await runIndependentModels({ models, messages, attemptLimit: 3, stallMs: 30,
    runModel: async ({ model, checkpoint, onProgress, attempt }) => {
      counts[model.role]++;
      if (model.role === 'explorer') return { text: 'second route completed' };
      if (attempt === 1) { assert.ok(checkpoint); checkpoint.draft = 'part one'; return pending(); }
      assert.equal(checkpoint.draft, 'part one');
      onProgress();
      throw Object.assign(Error('retryable failure'), { retryable: true });
    } });
  assert.equal(work.status, 'partial');
  assert.equal(work.results[0].role, 'explorer');
  assert.deepEqual(counts, { main: 3, explorer: 1 });
  assert.match(work.failures[0].reason, /retryable failure/);
});

test('the model work pool prioritizes eligible work, skips paused work and discards an aborted waiter', async () => {
  const { createModelWorkPool } = require('../electron/model-execution-policy.cjs');
  let timestamp = 0, paused = true;
  const pool = createModelWorkPool(1, { now: () => timestamp });
  const released = await pool.acquire();
  const order = [];
  const add = (name, options, signal) => pool.acquire(signal, options).then(release => {
    order.push(name);
    release();
  });
  const ordinary = add('ordinary');
  timestamp = 61_000;
  const high = add('high', { priority: 'high' });
  const later = add('later');
  const waiting = add('unpaused', { priority: 'high', ready: () => !paused });
  const controller = new AbortController();
  const cancelled = add('cancelled', { priority: 'high' }, controller.signal);
  const rejection = assert.rejects(cancelled, { message: '任务已停止。' });
  controller.abort();
  await rejection;

  released();
  await Promise.all([ordinary, high, later]);
  assert.deepEqual(order, ['ordinary', 'high', 'later']);
  paused = false;
  pool.drain();
  await waiting;
  assert.deepEqual(order, ['ordinary', 'high', 'later', 'unpaused']);
});

test('delegated work shares the local slot cap and retains partial text for follow-up', { timeout: 1200 }, async () => {
  const { createModelWorkPool } = require('../electron/model-execution-policy.cjs');
  const pool = createModelWorkPool(1);
  let active = 0, peak = 0, resumed = '';
  const coordinator = createSubagentCoordinator({ workspaceRoot: process.cwd(), acquire: pool.acquire, stallMs: 35, run: async ({ task, signal, recordPartial, partial }) => {
    peak = Math.max(peak, ++active);
    try {
      if (task === 'partial') {
        recordPartial('saved partial');
        await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      }
      if (task === 'continue') resumed = partial;
      await sleep(5); return 'complete';
    } finally { active--; }
  } });
  const first = await coordinator.start({ task: 'partial', mode: 'analysis' });
  const second = await coordinator.start({ task: 'other', mode: 'analysis' });
  assert.equal(second.status, 'queued');
  const stopped = await coordinator.wait(first.id, 500);
  assert.equal(stopped.status, 'error');
  assert.equal(stopped.result, 'saved partial');
  assert.equal((await coordinator.wait(second.id, 500)).status, 'complete');
  await coordinator.followup(first.id, 'continue');
  assert.equal((await coordinator.wait(first.id, 500)).status, 'complete');
  assert.equal(resumed, 'saved partial');
  assert.equal(peak, 1);
});

test('a stale candidate attempt cannot overwrite the saved checkpoint', { timeout: 1200 }, async () => {
  let stale;
  const work = await runIndependentModels({ models: [{ role: 'main', model: 'fixture' }], messages, attemptLimit: 2, stallMs: 20,
    runModel: async ({ attempt, checkpoint }) => {
      if (attempt === 1) { checkpoint.draft = 'recoverable draft'; stale = checkpoint; return pending(); }
      stale.draft = 'late callback';
      assert.equal(checkpoint.draft, 'recoverable draft');
      throw Object.assign(Error('stopped without result'), { retryable: true });
    } });
  assert.equal(work.status, 'unavailable');
  assert.equal(work.failures[0].attempts, 2);
  assert.equal(work.failures[0].partial, 'recoverable draft');
  assert.equal(work.failures[0].retryable, true);
});

test('failed candidate rounds can continue without becoming cancelled or complete', async () => {
  const { normalizeLibrary, createConversation } = require('../electron/conversations.cjs');
  const { continuationSource, safeHistory } = require('../electron/chat-policy.cjs');
  const ui = await import('../src/lib/conversation-steering.js');
  const chat = { ...createConversation(), messages: [
    { id: 'task', role: 'user', content: 'Implement the task' },
    { id: 'attempt', role: 'assistant', error: 'idle timeout', content: '', resumable: true, operations: [
      { id: 'read', name: 'independent_read_file', status: 'succeeded', output: 'private candidate draft' },
    ] },
  ] };
  const saved = normalizeLibrary({ conversations: [chat] }).conversations[0].messages;
  assert.equal(saved[1].resumable, true);
  assert.equal(saved[1].cancelled, undefined);
  assert.equal(continuationSource('继续', saved).task, 'Implement the task');
  assert.equal(ui.continuationSource('继续', saved).source.id, saved[0].id);
  assert.doesNotMatch(safeHistory(saved, { compactReviewOutputs: true })[1].content, /private candidate draft/);
  assert.equal(continuationSource('继续', [saved[0], { ...saved[1], resumable: false }]), null);
});

test('saving one model does not commit the pending shared concurrency or retry limit', async () => {
  const { roleSavePayload } = await import('../src/lib/model-connection-draft.js');
  const saved = { ...DEFAULT_CONNECTION };
  const draft = { ...saved, subagentMaxConcurrent: 4, sameTaskAttempts: 7 };
  const update = roleSavePayload(saved, draft, 'subagent', '');
  assert.equal(update.subagentMaxConcurrent, saved.subagentMaxConcurrent);
  assert.equal(update.sameTaskAttempts, 10);
});

test('edit follow-up keeps only paired history and blocks replay of a successful effect', async () => {
  const call = (id, path) => ({ id, type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path }) } });
  const resumed = [...messages, { role: 'assistant', content: '', tool_calls: [call('written', 'a.txt'), call('missing', 'b.txt')] },
    { role: 'tool', tool_call_id: 'written', content: '{"ok":true}' }, { role: 'user', content: 'Follow up' }];
  const sent = [];
  let writes = 0;
  const result = await runModelTask({ connection, messages: resumed, tools: [{ type: 'function', function: { name: 'write_file' } }], resumeCompletedEffects: true,
    executeTool: async () => { writes++; return { ok: true }; }, fetchImpl: async (_url, request) => {
      sent.push(JSON.parse(request.body).messages);
      return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: sent.length === 1
        ? { content: '', tool_calls: [call('repeated', 'a.txt')] } : { content: 'Follow-up done' } }] }), { headers: { 'content-type': 'application/json' } });
    } });
  assert.equal(result.text.trim(), 'Follow-up done');
  assert.deepEqual(sent[0].find(item => item.role === 'assistant').tool_calls.map(item => item.id), ['written']);
  assert.equal(writes, 0);
  assert.match(sent[1].at(-1).content, /已执行结果/);
});
