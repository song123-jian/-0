import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createModelRecovery } = require('../electron/model-recovery.cjs');
const { normalizeReliability, validateModelExecution, modelRequestTimeouts, createModelRequestDeadlines } = require('../electron/model-execution-policy.cjs');

test('reliability defaults and legacy configuration preserve a bounded ten-retry budget', () => {
  assert.equal(normalizeReliability().retryLimit, 9);
  assert.equal(normalizeReliability({ retryLimit: 6 }).retryLimit, 6);
  assert.equal(normalizeReliability({ retryLimit: 99 }).retryLimit, 10);
  assert.equal(normalizeReliability({ retryLimit: 0 }).retryLimit, 0);
  assert.equal(normalizeReliability().failoverEnabled, false);
  assert.equal(modelRequestTimeouts({ sseIdleTimeoutSec: 300 }).streamIdleMs, 300000);
  assert.deepEqual(modelRequestTimeouts(), { streamFirstByteMs: 60000, streamIdleMs: 120000, nonStreamTotalMs: 600000 });
  assert.equal(modelRequestTimeouts({ responseChunkTimeoutSec: 0 }).streamIdleMs, 0);
});

test('invalid explicit values are rejected before save instead of silently clamped', () => {
  for (const value of [{ retryLimit: 11 }, { retryLimit: 1.5 }, { reconnectInitialDelaySec: 0 },
    { reconnectInitialDelaySec: 20, reconnectMaxDelaySec: 10 }, { initialResponseTimeoutSec: 121 },
    { responseChunkTimeoutSec: 59 }, { responseChunkTimeoutSec: 601 }, { requestTotalTimeoutSec: 0 },
    { requestTotalTimeoutSec: 1201 }, { directory: { failover: { minimumSamples: 21 } } }, { autoReconnect: 'true' }, { reconnectStrategy: 'random' }]) {
    assert.throws(() => validateModelExecution(value), /参数|重连|整数|范围|布尔|最小样本数/);
  }
  assert.doesNotThrow(() => validateModelExecution({ retryLimit: 10, reconnectStrategy: 'exponential', initialResponseTimeoutSec: 1,
    responseChunkTimeoutSec: 0, requestTotalTimeoutSec: 1200 }));
});

test('three deadline clocks respect first byte, chunk gaps, and non-stream budget from dispatch', () => {
  const armed = new Map();
  const watch = { arm: (key, ms, error) => { if (ms > 0) armed.set(key, [ms, error.code]); }, clear: key => armed.delete(key) };
  const config = modelRequestTimeouts();
  let now = 0;
  const stream = createModelRequestDeadlines(watch, config, { streaming: true, now: () => now });
  stream.begin(); stream.onHeaders(true);
  assert.deepEqual([...armed], [['first-byte', [60000, 'MODEL_FIRST_BYTE_TIMEOUT']]]);
  stream.onChunk();
  assert.deepEqual([...armed], [['chunk', [120000, 'MODEL_CHUNK_TIMEOUT']]]);
  stream.suspend(); assert.equal(armed.size, 0);
  stream.begin(); now = 1812; stream.onHeaders(false); stream.onChunk();
  assert.deepEqual([...armed], [['total', [598188, 'MODEL_REQUEST_TOTAL_TIMEOUT']]]);
  stream.suspend();
  const disabled = createModelRequestDeadlines(watch, modelRequestTimeouts({ responseChunkTimeoutSec: 0 }), { streaming: true });
  disabled.begin(); disabled.onHeaders(true); disabled.onChunk(); assert.equal(armed.size, 0);
  const buffered = createModelRequestDeadlines(watch, config, { streaming: false });
  buffered.begin(); buffered.onHeaders(false); buffered.onChunk();
  assert.deepEqual([...armed], [['total', [600000, 'MODEL_REQUEST_TOTAL_TIMEOUT']]]);
});

test('initial call is free and five fresh claims use 1/2/4/8/16 seconds with no sixth attempt', async () => {
  const delays = [], events = [];
  const recovery = createModelRecovery({ retryLimit: 5, sleep: async ms => delays.push(ms), random: () => 0.5 });
  assert.equal(recovery.snapshot().retryIndex, 0);
  for (let index = 1; index <= 5; index++) {
    assert.equal(recovery.claim('pre-send', 'ECONNREFUSED'), true);
    const ticket = recovery.snapshot();
    await recovery.wait({ emit: event => events.push(event), ticket });
    assert.equal(recovery.snapshot().retriesStarted, index - 1);
    recovery.startRetry(ticket);
    assert.equal(recovery.snapshot().retriesStarted, index);
    assert.equal(recovery.snapshot().retryIndex, index);
  }
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000]);
  assert.deepEqual(events.map(event => event.retryIndex), [1, 2, 3, 4, 5]);
  assert.ok(events.every(event => event.retryLimit === 5));
  assert.equal(recovery.claim('pre-send', 'ECONNREFUSED'), false);
});

test('transport, HTTP rejection and provider share one budget; unknown delivery cannot claim replay', async () => {
  const recovery = createModelRecovery({ retryLimit: 2, sleep: async () => {} });
  assert.equal(recovery.claim('pre-send', 'ECONNRESET'), false);
  assert.equal(recovery.snapshot().retryIndex, 0);
  assert.equal(recovery.claim('pre-send', 'ENOTFOUND'), true);
  await recovery.wait();
  assert.equal(recovery.claim('rejected'), true);
  await recovery.wait();
  assert.equal(recovery.claim('pre-send', 'ECONNREFUSED'), false);
});

test('Retry-After is honored within the cap and never shortened when over the cap', async () => {
  const delays = [];
  const recovery = createModelRecovery({ reconnectStrategy: 'fixed', reconnectInitialDelaySec: 2,
    reconnectMaxDelaySec: 3, random: () => 0.5, sleep: async ms => delays.push(ms) });
  assert.equal(recovery.retryAfterExceedsLimit(3), false);
  assert.equal(recovery.retryAfterExceedsLimit(3600), true);
  assert.equal(recovery.claim('rejected'), true);
  await recovery.wait({ retryAfter: 3 });
  assert.equal(recovery.claim('rejected'), true);
  await assert.rejects(recovery.wait({ retryAfter: 3600 }), { code: 'MODEL_RETRY_WAIT_LIMIT', resumable: true });
  assert.deepEqual(delays, [3000]);
});

test('retry backoff adds bounded jitter while preserving the provider Retry-After minimum', async () => {
  const delays = [];
  const low = createModelRecovery({ reconnectInitialDelaySec: 10, random: () => 0, sleep: async ms => delays.push(ms) });
  low.claim('pre-send', 'ECONNREFUSED');
  await low.wait();
  const high = createModelRecovery({ reconnectInitialDelaySec: 10, reconnectMaxDelaySec: 10, random: () => 1, sleep: async ms => delays.push(ms) });
  high.claim('pre-send', 'ECONNREFUSED');
  await high.wait();
  high.claim('pre-send', 'ECONNREFUSED');
  await high.wait({ retryAfter: 10 });
  assert.deepEqual(delays, [9000, 10000, 10000]);
});

test('cancellation stops a pending wait and all subsequent recovery claims', async () => {
  const controller = new AbortController();
  const recovery = createModelRecovery({ signal: controller.signal });
  recovery.claim('pre-send', 'ECONNREFUSED');
  const pending = recovery.wait();
  controller.abort(new Error('用户停止'));
  await assert.rejects(pending, /用户停止/);
  assert.equal(recovery.available(), false);
  assert.equal(recovery.claim('pre-send', 'ECONNREFUSED'), false);
});

test('disabled automatic reconnect has no hidden attempt', () => {
  const recovery = createModelRecovery({ autoReconnect: false });
  assert.equal(recovery.available(), false);
  assert.equal(recovery.claim('pre-send', 'ENOTFOUND'), false);
});

const { runModelTask } = require('../electron/agent-runtime.cjs');
const base = { endpoint: 'http://127.0.0.1/v1/chat/completions', model: 'fixture', apiKey: 'fixture', retryLimit: 5 };
const answer = () => Response.json({ choices: [{ message: { content: '完成' } }] });

test('normal API succeeds on the fifth reconnect after an initial failure, without a seventh call', async () => {
  let calls = 0;
  const events = [], recovery = createModelRecovery({ retryLimit: 5, sleep: async () => {} });
  const result = await runModelTask({ connection: { ...base, recovery }, messages: [], emit: event => events.push(event),
    fetchImpl: async () => { if (++calls <= 5) throw Object.assign(Error('refused'), { code: 'ECONNREFUSED' }); return answer(); } });
  assert.equal(result.text, '完成'); assert.equal(calls, 6);
  assert.deepEqual(events.filter(event => event.phase === 'retry').map(event => event.retryIndex), [1, 2, 3, 4, 5]);
  assert.equal(recovery.snapshot().retryIndex, 5);
});

test('a pre-send failure after a successful tool preserves the tool result and executes it once', async () => {
  let calls = 0, writes = 0;
  const recovery = createModelRecovery({ sleep: async () => {} });
  const result = await runModelTask({ connection: { ...base, recovery }, messages: [{ role: 'user', content: '保存并核对' }],
    tools: [{ type: 'function', function: { name: 'write_file', parameters: { type: 'object' } } }],
    executeTool: async () => { writes++; return { ok: true }; },
    fetchImpl: async (_url, input) => {
      if (++calls === 1) return Response.json({ choices: [{ message: { tool_calls: [{ id: 'write-once', type: 'function',
        function: { name: 'write_file', arguments: '{"path":"fixture.txt","content":"ok"}' } }] }, finish_reason: 'tool_calls' }] });
      if (calls <= 6) throw Object.assign(Error('refused'), { code: 'ECONNREFUSED' });
      assert.equal(JSON.parse(input.body).messages.filter(message => message.role === 'tool').length, 1);
      return answer();
    } });
  assert.equal(result.text, '完成'); assert.equal(writes, 1); assert.equal(calls, 7);
});

test('result-unknown errors consume no replay and leave the task resumable', async () => {
  for (const code of ['ECONNRESET', 'MODEL_HEADERS_TIMEOUT']) {
    let calls = 0; const recovery = createModelRecovery({ sleep: async () => {} });
    await assert.rejects(runModelTask({ connection: { ...base, recovery }, messages: [],
      fetchImpl: async () => { calls++; throw Object.assign(Error(code), { code }); } }), { resumable: true });
    assert.equal(calls, 1); assert.equal(recovery.snapshot().retryIndex, 0);
  }
});

test('one explicit compatibility adaptation does not masquerade as a network reconnect', () => {
  const recovery = createModelRecovery({ retryLimit: 5 });
  assert.equal(recovery.adapt('reasoning'), true);
  assert.equal(recovery.adapt('reasoning'), false);
  assert.equal(recovery.snapshot().retryIndex, 0);
  for (let i = 0; i < 5; i++) assert.equal(recovery.claim('pre-send', 'ECONNREFUSED'), true);
  assert.equal(recovery.available(), false);
});


test('explicit effort rejection after a completed tool adapts without spending or resetting reconnect budget', async () => {
  for (const limit of [0, 5]) {
    const requests = [], events = [];
    let writes = 0;
    const recovery = createModelRecovery({ retryLimit: limit, sleep: async () => {} });
    for (let i = 0; i < limit; i++) assert.equal(recovery.claim('pre-send', 'ECONNREFUSED'), true);
    const result = await runModelTask({ connection: { ...base, reasoning_effort: 'ultra', retryLimit: limit, recovery },
      messages: [{ role: 'user', content: '保存并核对' }],
      tools: [{ type: 'function', function: { name: 'write_file', parameters: { type: 'object' } } }],
      executeTool: async () => { writes++; return { ok: true }; }, emit: event => events.push(event),
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body);
        requests.push([body.reasoning_effort, body.messages.filter(message => message.role === 'tool').map(message => message.tool_call_id)]);
        if (requests.length === 1) return Response.json({ choices: [{ message: { tool_calls: [{ id: 'saved-once', type: 'function',
          function: { name: 'write_file', arguments: '{"path":"fixture.txt","content":"ok"}' } }] }, finish_reason: 'tool_calls' }] });
        if (requests.length === 2) return Response.json({ error: { message: 'fixture does not support reasoning effort "ultra"; use low, high or max' } }, { status: 400 });
        return answer();
      } });
    assert.equal(result.text, '完成');
    assert.equal(writes, 1);
    assert.deepEqual(requests, [['ultra', []], ['ultra', ['saved-once']], ['max', ['saved-once']]]);
    assert.deepEqual(events.filter(event => event.type === 'request-metrics').map(event => [event.reasoningEffort, event.reasoningAdapted]),
      [['ultra', false], ['ultra', false], ['max', true]]);
    assert.equal(events.filter(event => event.phase === 'retry').length, 0);
    assert.equal(recovery.snapshot().retryIndex, limit);
  }
});

test('normal API stops reconnecting once the third reconnect succeeds', async () => {
  let calls = 0;
  const delays = [];
  const recovery = createModelRecovery({ sleep: async ms => delays.push(ms), random: () => 0.5 });
  const result = await runModelTask({ connection: { ...base, recovery }, messages: [],
    fetchImpl: async () => { if (++calls <= 3) throw Object.assign(Error('refused'), { code: 'ECONNREFUSED' }); return answer(); } });
  assert.equal(result.text, '完成');
  assert.equal(calls, 4);
  assert.deepEqual(delays, [1000, 2000, 4000]);
});


test('authorized pre-send failover switches once inside the shared recovery budget', async () => {
  let calls = 0; const urls = [];
  const events = [];
  const recovery = createModelRecovery({ retryLimit: 1, sleep: async () => {} });
  const connection = { ...base, recovery, serviceId: 'svc-a', onFailover: async ({ failure }) => {
    assert.equal(failure.confirmedNotSent, true);
    return { ...base, endpoint: 'http://127.0.0.1:2/v1/chat/completions', serviceId: 'svc-b' };
  } };
  const result = await runModelTask({ connection, messages: [], emit: event => events.push(event),
    fetchImpl: async url => { urls.push(url); if (++calls === 1) throw Object.assign(Error('refused'), { code: 'ECONNREFUSED' }); return answer(); } });
  assert.equal(result.text, '完成');
  assert.deepEqual(urls, [base.endpoint, 'http://127.0.0.1:2/v1/chat/completions']);
  assert.equal(recovery.snapshot().retryIndex, 1);
  assert.equal(events.filter(event => event.operation?.name === 'model_failover').length, 1);
});


test('half-open recovery ignores a clipped response, then counts the completed continuation', async () => {
  const outcomes = [];
  let calls = 0;
  const connection = { ...base, beginFailoverAttempt: () => ({ finish: outcome => { outcomes.push(outcome); } }) };
  const result = await runModelTask({ connection, messages: [], fetchImpl: async () => {
    calls++;
    return calls === 1 ? Response.json({ choices: [{ message: { content: '保留原正文' }, finish_reason: 'length' }] }) : answer();
  } });
  assert.equal(calls, 2);
  assert.match(result.text, /保留原正文.*完成/u);
  assert.deepEqual(outcomes, ['ignored', 'success']);
});

test('well-formed HTTP 200 with no answer cannot count toward half-open recovery', async () => {
  const outcomes = [];
  let requests = 0;
  const connection = { ...base, beginFailoverAttempt: () => ({ finish: outcome => { outcomes.push(outcome); } }) };
  await assert.rejects(runModelTask({ connection, messages: [], fetchImpl: async () => {
    requests++;
    return Response.json({ choices: [{ message: { content: '   ' }, finish_reason: 'stop' }] });
  } }), /空内容/u);
  assert.equal(requests, 1);
  assert.deepEqual(outcomes, ['response-failure']);
});


test('confirmed incomplete streams share the same five slots with pre-send and HTTP 429', () => {
  const recovery = createModelRecovery({ retryLimit: 5 });
  assert.equal(recovery.claim('stream', 'MODEL_REQUEST_TOTAL_TIMEOUT'), false);
  assert.equal(recovery.claim('stream', 'fetch failed'), false);
  assert.equal(recovery.claim('stream', 'UND_ERR_SOCKET, EPIPE'), false);
  assert.equal(recovery.claim('pre-send', 'UND_ERR_SOCKET'), false);
  assert.equal(recovery.claim('pre-send', 'ECONNREFUSED'), true);
  assert.equal(recovery.claim('rejected', 'HTTP_429'), true);
  for (const code of ['UND_ERR_SOCKET', 'MODEL_STREAM_INTERRUPTED', 'MODEL_SSE_IDLE']) {
    assert.equal(recovery.claim('stream', code), true);
  }
  assert.equal(recovery.claim('stream', 'ECONNRESET'), false);
  assert.equal(recovery.snapshot().retryIndex, 5);
});

function interruptedReply(draft, onRead) {
  const frame = new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{
    delta: { content: draft, tool_calls: [{ index: 0, id: 'call_not_complete', type: 'function',
      function: { name: 'write_file', arguments: '{"path":' } }] }, finish_reason: null,
  }] })}\n\n`);
  let delivered = false;
  return new Response(new ReadableStream({ pull(controller) {
    if (!delivered) { delivered = true; controller.enqueue(frame); return; }
    onRead?.();
    controller.error(Object.assign(new Error('fixture socket closed'), { code: 'UND_ERR_SOCKET' }));
  } }, { highWaterMark: 0 }), { headers: { 'content-type': 'text/event-stream' } });
}

test('stream retry removes only the current draft and preserves confirmed effects across five reconnects', async () => {
  const events = [], requests = [], effects = [], delays = [];
  const recovery = createModelRecovery({ retryLimit: 5, sleep: async ms => delays.push(ms), random: () => 0.5 });
  const result = await runModelTask({ connection: { ...base, recovery }, messages: [{ role: 'user', content: '保存且验证' }],
    tools: [{ type: 'function', function: { name: 'write_file', parameters: { type: 'object' } } }],
    executeTool: async (name, args) => { effects.push([name, args]); return { ok: true, fixture: '既有结果' }; },
    initialText: '既有正文', emit: event => events.push(event), fetchImpl: async (_, { body }) => {
      requests.push(JSON.parse(body));
      if (requests.length === 1) return Response.json({ choices: [{ message: { content: '已处理第一步',
        tool_calls: [{ id: 'call_saved', type: 'function', function: { name: 'write_file', arguments: '{"path":"note.txt"}' } }],
      } }] });
      if (requests.length <= 6) return interruptedReply('应替换的草稿');
      return answer();
    } });
  assert.equal(requests.length, 7); // one tool round plus initial response + five retries
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000]);
  assert.deepEqual(effects, [['write_file', { path: 'note.txt' }]]);
  for (const req of requests.slice(1)) assert.ok(req.messages.some(m => m.role === 'tool' && m.tool_call_id === 'call_saved' && /既有结果/.test(m.content)));
  assert.deepEqual(events.filter(e => e.type === 'phase' && e.phase === 'retry').map(e => [e.retryIndex, e.retryLimit]),
    [[1, 5], [2, 5], [3, 5], [4, 5], [5, 5]]);
  assert.equal(events.filter(e => e.type === 'replace-content').length, 5);
  assert.match(result.text, /既有正文[\s\S]*已处理第一步[\s\S]*完成/u);
  assert.doesNotMatch(result.text, /应替换的草稿/u);
  const failures = events.filter(e => e.type === 'request-metrics' && e.status === 'failed');
  assert.equal(failures.length, 5);
  for (const e of failures) {
    assert.equal(e.networkErrorCode, 'UND_ERR_SOCKET');
    assert.equal(e.failureStage, 'stream-interrupted');
    assert.equal(e.requestResult, 'incomplete');
    assert.equal(e.responseHeadersReceived, true);
    assert.ok(e.lastChunkMs >= e.responseHeadersMs && e.lastProgressMs >= e.lastChunkMs && Number.isFinite(Date.parse(e.lastChunkAt)));
  }
});

test('stream exhaustion or disabled reconnect retains the last draft for manual continuation', async () => {
  for (const retryLimit of [0, 5]) {
    let calls = 0, draft = '';
    const events = [], recovery = createModelRecovery({ retryLimit, sleep: async () => {} });
    await assert.rejects(runModelTask({ connection: { ...base, retryLimit, recovery }, messages: [],
      emit: event => events.push(event), onPartialText: text => { draft = text; },
      fetchImpl: async () => interruptedReply(`保留草稿 ${++calls}`),
    }), error => error.resumable && /UND_ERR_SOCKET/u.test(error.message) && (retryLimit === 0
      ? /未启用/u.test(error.message) : /5\/5/u.test(error.message)));
    assert.equal(calls, retryLimit + 1);
    assert.equal(draft, `保留草稿 ${calls}`);
    assert.equal(events.filter(e => e.type === 'replace-content').length, retryLimit);
    assert.equal(events.filter(e => e.type === 'request-metrics').at(-1).recoveryStopReason, retryLimit ? 'budget-exhausted' : 'disabled');
  }
});

test('turn cancellation during a body read does not spend recovery or dispatch a follow-up', async () => {
  const controller = new AbortController(), events = [];
  const recovery = createModelRecovery({ signal: controller.signal, retryLimit: 5, sleep: async () => assert.fail('cancel must not back off') });
  let calls = 0;
  await assert.rejects(runModelTask({ connection: { ...base, recovery }, signal: controller.signal,
    messages: [], emit: e => events.push(e), fetchImpl: async () => {
      ++calls;
      return interruptedReply('停止前的内容', () => controller.abort(Error('测试已停止')));
    },
  }), /测试已停止/u);
  assert.equal(calls, 1);
  assert.equal(recovery.snapshot().retryIndex, 0);
  assert.equal(events.filter(e => e.type === 'request-metrics').at(-1).status, 'cancelled');
});


test('reported HTTP/2 reset preserves partial text and only previously completed tool operations', async () => {
  const recovery = createModelRecovery({ retryLimit: 5, sleep: async () => assert.fail('must not retry') });
  const requests = [], events = [], writes = [];
  let partial = '';
  await assert.rejects(runModelTask({ connection: { ...base, recovery, toolProtocol: 'native' },
    messages: [{ role: 'system', content: '保留已完成的工作' }, { role: 'user', content: '保存并继续核对' }],
    tools: [{ type: 'function', function: { name: 'write_file', parameters: { type: 'object' } } }],
    executeTool: async (name, args) => { writes.push([name,args]); return { ok: true }; },
    emit: event => events.push(event), onPartialText: text => { partial = text; },
    fetchImpl: async (_, init) => {
      requests.push(JSON.parse(init.body));
      if (requests.length === 1) return Response.json({ choices: [{ finish_reason: 'tool_calls',
        message: { tool_calls: [{ id: 'completed-write', type: 'function',
          function: { name: 'write_file', arguments: '{"path":"confirmed.txt"}' } }] } }] });
      const frames = [{ choices: [{ delta: { content: '保留已收到的正文。', tool_calls: [{ index: 0,
        id: 'partial-write', type: 'function', function: { name: 'write_file', arguments: '{"path":' } }] } }] },
        { error: { code: 'server_error', message: 'Upstream connection reset by peer (HTTP/2 INTERNAL_ERROR). Content may be incomplete.' } }];
      return new Response(frames.map(value => 'data: ' + JSON.stringify(value) + '\n\n').join(''),
        { headers: { 'content-type': 'text/event-stream' } });
    },
  }), error => error.resumable && /HTTP\/2 连接被重置/.test(error.message) && /未自动重发/.test(error.message));
  assert.equal(requests.length, 2);
  assert.deepEqual(writes, [['write_file', { path: 'confirmed.txt' }]]);
  assert.match(partial, /保留已收到的正文/);
  const metrics = events.filter(e => e.type === 'request-metrics').at(-1);
  assert.deepEqual([metrics.httpStatus,metrics.failureStage,metrics.requestResult,metrics.recoveryStopReason,metrics.serviceErrorCode],
    [200,'stream-interrupted','incomplete','retry-unsafe','upstream_stream_reset']);
  assert.equal(recovery.snapshot().retryIndex, 0);
});
