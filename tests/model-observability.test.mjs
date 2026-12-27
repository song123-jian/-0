import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { readCompletion, runModelTask } = require('../electron/agent-runtime.cjs');
const connection = { endpoint: 'http://127.0.0.1/v1/chat/completions', model: 'fixture', apiKey: 'test-only', retryLimit: 1, reportUsage: true };
test('usage-only SSE chunk is retained without adding fields to model messages', async () => {
  let usage;
  const body = [{ choices: [{ delta: { content: '完成' }, finish_reason: 'stop' }] }, { choices: [], usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 } }].map(x => `data: ${JSON.stringify(x)}\n\n`).join('') + 'data: [DONE]\n\n';
  const message = await readCompletion(new Response(body), { onUsage: value => { usage = value; } });
  assert.equal(message.content, '完成'); assert.equal(usage.totalTokens, 52); assert.equal(message.usage, undefined);
});
test('transient HTTP failure retries once and emits actual usage and attempts', async () => {
  let count = 0; const events = [];
  const result = await runModelTask({ connection, messages: [], emit: e => events.push(e), retryDelayMs: 1, fetchImpl: async (_url, init) => {
    assert.equal(JSON.parse(init.body).stream_options.include_usage, true);
    if (++count === 1) return new Response('', { status: 503 });
    return Response.json({ choices: [{ message: { content: '完成' } }], usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 } });
  } });
  assert.equal(count, 2); assert.equal(result.usage.totalTokens, 12);
  assert.equal(events.filter(e => e.type === 'request-metrics').length, 2);
});
test('authentication fails once while partial streams honor the configured retry limit', async () => {
  for (const [kind, expectedAttempts] of [['auth', 1], ['partial', 2]]) {
    const attempts = [];
    await assert.rejects(runModelTask({ connection, messages: [], retryDelayMs: 1, emit: event => {
      if (event.type === 'request-metrics') attempts.push(event);
    }, fetchImpl: async () => kind === 'auth' ? new Response('', { status: 401 })
      : new Response('data: {"choices":[{"delta":{"content":"部分"}}]}\n\n') }), error => error.resumable === (kind === 'auth' ? undefined : true));
    assert.equal(attempts.length, expectedAttempts);
    assert.ok(attempts.every(attempt => attempt.status === 'failed'));
  }
});
test('usage ledger persists bounded metadata only, with unknown usage kept distinct', async t => {
  const { createUsageLedger } = require('../electron/model-usage.cjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-usage-')); t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'usage.json'); const ledger = createUsageLedger(file);
  await ledger.record({ model: 'fixture', status: 'succeeded', durationMs: 25, usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 }, prompt: 'private', apiKey: 'secret' });
  await ledger.record({ model: 'fixture', status: 'failed', durationMs: 5, httpStatus: 200, networkErrorCode: 'ERR_INCOMPLETE_CHUNKED_ENCODING' });
  const stats = await createUsageLedger(file).get();
  assert.equal(stats.requests, 2); assert.equal(stats.unknownUsage, 1); assert.equal(stats.totalTokens, 30);
  assert.equal(stats.records[0].networkErrorCode, 'ERR_INCOMPLETE_CHUNKED_ENCODING');
  await ledger.record({ model: 'fixture', status: 'failed', networkErrorCode: 'ERR_CONTENT_LENGTH_MISMATCH, PRIVATE_UPSTREAM' });
  assert.equal((await ledger.get()).records[0].networkErrorCode, undefined);
  assert.doesNotMatch(await fs.readFile(file, 'utf8'), /private|secret|PRIVATE_UPSTREAM/);
});

test('a blocked input budget is durable and excluded from actual request and cache statistics', async t => {
  const { randomUUID } = require('node:crypto');
  const { createUsageLedger } = require('../electron/model-usage.cjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-blocked-budget-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'usage.json'), ledger = createUsageLedger(file);
  const turnId = randomUUID(), callId = randomUUID();
  const blocked = { type: 'context-budget', turnId, callId, model: 'gpt-6.2-sol', serviceId: 'svc-fixture',
    requestResult: 'not-sent', requestKind: 'model', kind: 'primary', prompt: 'fixture-private',
    contextCompression: { sentTokens: 829_669, capacityTokens: 829_500, windowTokens: 1_050_000, overBudget: true,
      overByTokens: 169, autoCompactTokens: 829_500, reservedOutputTokens: 128_000 } };
  await ledger.record(blocked);
  assert.equal(await ledger.record(blocked), false);
  await ledger.record({ turnId, callId: randomUUID(), kind: 'compact', status: 'succeeded', model: 'gpt-6.2-sol', serviceId: 'svc-fixture',
    usage: { inputTokens: 200, outputTokens: 10, cachedInputTokens: 20 } });
  const result = await createUsageLedger(file).get({ turnId, all: true });
  assert.equal(result.requests, 1);
  assert.equal(result.cache.requests, 1);
  assert.equal(result.totalTokens, 210);
  assert.equal(result.records.length, 1);
  const [row] = result.blockedContexts;
  assert.equal(result.blockedContexts.length, 1);
  assert.equal(row.status, 'blocked');
  assert.equal(row.callId, callId);
  assert.equal(row.requestResult, 'not-sent');
  assert.equal(row.usage, null);
  for (const key of ['sentTokens', 'capacityTokens', 'windowTokens', 'overByTokens', 'autoCompactTokens', 'reservedOutputTokens']) {
    assert.equal(row.budget[key], blocked.contextCompression[key]);
  }
  assert.doesNotMatch(await fs.readFile(file, 'utf8'), /fixture-private/);
});

test('usage ledger persists independent proposal and review stages', async t => {
  const { createUsageLedger } = require('../electron/model-usage.cjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-debate-usage-')); t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'usage.json'); const ledger = createUsageLedger(file);
  for (const stage of ['debate-proposal', 'debate-review', 'independent-work']) await ledger.record({
    model: 'fixture', role: 'advisor', stage, status: 'succeeded', durationMs: 10,
    usage: { inputTokens: 4, outputTokens: 3, totalTokens: 7 },
  });
  const records = (await createUsageLedger(file).get()).records;
  assert.deepEqual(records.map(record => record.stage), ['independent-work', 'debate-review', 'debate-proposal']);
  assert.ok(records.every(record => record.role === 'advisor'));
});


test('turn usage joins distinct model, collaboration, compression and retry calls without counting duplicates', async t => {
  const { randomUUID } = require('node:crypto');
  const { createUsageLedger, createTurnUsage } = require('../electron/model-usage.cjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-linked-usage-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'usage.json'), ledger = createUsageLedger(file), aggregate = createTurnUsage();
  const turnId = randomUUID();
  const original = { turnId, callId: randomUUID(), serviceId: 'svc-main', kind: 'primary', status: 'failed', httpStatus: 400 };
  const retry = { ...original, callId: randomUUID(), retry: true, status: 'succeeded', httpStatus: 200,
    usage: { input_tokens: 1e6, output_tokens: 20, cachedInputTokens: 250_000 }, pricing: { inputRate: 2, outputRate: 5 }, firstVisibleTextMs: 40 };
  const review = { ...retry, callId: randomUUID(), kind: 'collaboration', serviceId: 'svc-reviewer', retry: false, usage: null };
  const compact = { ...retry, callId: randomUUID(), kind: 'compact', retry: false, pricing: null, usage: { inputTokens: 20, outputTokens: 3 } };
  for (const row of [original, retry, review, compact]) {
    assert.equal(aggregate.add(row), true);
    await ledger.record(row);
  }
  assert.equal(aggregate.add(retry), false);
  assert.equal(await ledger.record({ ...retry, pricing: { inputRate: 50, outputRate: 50 } }), false);
  await ledger.record({ ...retry, turnId: randomUUID() });
  await ledger.record({ ...retry, turnId, callId: 'invalid-id' });
  const summary = aggregate.snapshot();
  assert.equal(summary.requests, 4);
  assert.equal(summary.retries, 1);
  assert.equal(summary.reported, 2);
  assert.equal(summary.cachedInputTokens, 250_000);
  assert.equal(summary.groups.primary.cachedInputTokens, 250_000);
  assert.equal(summary.groups.compact.totalTokens, 23);
  assert.equal(summary.groups.collaboration.reported, 0);
  assert.equal(summary.firstTextMs, 40);
  assert.equal(summary.estimatedCost, 2.0001);
  const saved = await createUsageLedger(file).get({ turnId, all: true });
  assert.equal(saved.requests, 4);
  assert.equal(saved.totalTokens, summary.totalTokens);
  assert.equal(saved.unknownUsage, 2);
  assert.equal(saved.records.find(row => row.callId === retry.callId).estimatedCost, 2.0001);
});

test('native compaction reports one stable call with provider usage and no encrypted data', async () => {
  const { requestResponsesCompaction } = require('../electron/model-api-channel.cjs');
  const events = [];
  const output = [{ type: 'compaction', encrypted_content: 'fixture-private-window' }];
  const result = await requestResponsesCompaction({ ...connection, apiProtocol: 'responses' }, [{ role: 'user', content: 'fixture-private-text' }], {
    onMetrics: event => events.push(event), fetchImpl: async () => Response.json({ output, usage: { input_tokens: 17, output_tokens: 4 } }),
  });
  assert.deepEqual(result, output);
  assert.equal(events.length, 1);
  assert.equal(events[0].requestKind, 'compact');
  assert.equal(events[0].usage.totalTokens, 21);
  assert.match(events[0].callId, /^[0-9a-f-]{36}$/u);
  assert.doesNotMatch(JSON.stringify(events), /fixture-private|test-only|127.0.0.1/);
});

test('cache read and creation use their own prices and missing usage remains unpriced after reopen', async t => {
  const { randomUUID } = require('node:crypto');
  const { createUsageLedger, createTurnUsage } = require('../electron/model-usage.cjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-cache-prices-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'usage.json');
  const ledger = createUsageLedger(file);
  const aggregate = createTurnUsage();
  const pricing = { inputRate: 2, outputRate: 4, cacheReadRate: 0.5, cacheWriteRate: 3 };
  const priced = {
    turnId: randomUUID(), callId: randomUUID(), kind: 'primary', status: 'succeeded', pricing,
    usage: { inputTokens: 10000, outputTokens: 1000, cachedInputTokens: 4000, cacheWriteInputTokens: 2000 },
    contextCompression: { sentTokens: 12000 },
  };
  for (const row of [priced, { ...priced, callId: randomUUID(), usage: { inputTokens: 1000, outputTokens: 50 } },
    { ...priced, callId: randomUUID(), usage: null }]) {
    aggregate.add(row);
    await ledger.record(row);
  }
  const summary = aggregate.snapshot();
  assert.equal(summary.cachedInputTokens, 4000);
  assert.equal(summary.cacheWriteInputTokens, 2000);
  assert.equal(summary.inputComparisons, 2);
  assert.equal(summary.estimated, 1);
  assert.equal(summary.estimatedCost, 0.02);
  const reopened = await createUsageLedger(file).get({ turnId: priced.turnId, all: true });
  assert.equal(reopened.unknownUsage, 1);
  assert.equal(reopened.records.filter(row => Number.isFinite(row.estimatedCost)).length, 1);
  assert.equal(reopened.records.find(row => row.callId === priced.callId).estimatedCost, 0.02);
});

test('interruption diagnostics survive disk and turn normalization without raw error data', async t => {
  const { createUsageLedger, createTurnUsage } = require('../electron/model-usage.cjs');
  const { recoveryDetails } = await import('../src/lib/model-diagnostics.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-recovery-log-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'usage.json');
  const row = { kind: 'primary', callId: '34436172-5ca0-44cd-aeca-7321f5c9bfd6', status: 'failed', failureStage: 'stream-interrupted',
    networkErrorCode: 'UND_ERR_SOCKET', httpStatus: 200, responseHeadersReceived: true, lastChunkMs: 350, lastProgressMs: 310,
    retryIndex: 5, retryLimit: 5, recoveryStopReason: 'budget-exhausted', requestResult: 'incomplete', error: 'PRIVATE_RAW_DATA' };
  const turn = createTurnUsage(); turn.add(row);
  await createUsageLedger(file).record(row);
  const saved = (await createUsageLedger(file).get()).records[0];
  for (const item of [saved, turn.snapshot().failure]) {
    assert.equal(item.responseHeadersReceived, true); assert.equal(item.lastChunkMs, 350);
    assert.match(recoveryDetails(item), /响应未完成.*UND_ERR_SOCKET.*310 ms.*5\/5.*额度用尽/);
  }
  await createUsageLedger(file).record({ ...row, retryIndex: 7, requestResult: 'PRIVATE_RAW_DATA', recoveryStopReason: 'PRIVATE_RAW_DATA', networkErrorCode: 'PRIVATE_RAW_DATA' });
  assert.doesNotMatch(await fs.readFile(file, 'utf8'), /PRIVATE_RAW_DATA/);
});
