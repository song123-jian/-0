'use strict';

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { startProviderBridge } = require('../electron/app-server-provider.cjs');
const { createModelRecovery } = require('../electron/model-recovery.cjs');

const connection = {
  endpoint: 'http://127.0.0.1:1/v1/chat/completions',
  apiKey: 'fixture-token',
  model: 'fixture-model',
  retryLimit: 5,
};

function completionResponse() {
  return new Response(JSON.stringify({
    choices: [{ message: { content: 'fixture complete' }, finish_reason: 'stop' }],
  }), { headers: { 'content-type': 'application/json' } });
}

function rateLimitResponse(retryAfter) {
  return new Response(JSON.stringify({ error: { message: 'fixture rate limit' } }), {
    status: 429,
    headers: { 'content-type': 'application/json', ...(retryAfter ? { 'retry-after': retryAfter } : {}) },
  });
}

async function withProviderBridge({ fetchImpl, recovery, signal, events = [], bridgeOptions = {}, connectionOptions = {} }, action) {
  const failures = [];
  const bridge = await startProviderBridge({
    connection: { ...connection, recovery, ...connectionOptions },
    fetchImpl,
    signal,
    system: [],
    authored: [{ role: 'user', content: 'isolated provider recovery fixture' }],
    tools: [],
    aliases: new Map(),
    emit: event => events.push(event),
    onFailure: error => failures.push(error),
    ...bridgeOptions,
  });
  try {
    return await action(bridge, failures);
  } finally {
    await bridge.close();
  }
}

function postResponsesRequest(bridge) {
  return fetch(bridge.baseUrl + '/responses', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + bridge.token,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: connection.model,
      stream: true,
      tools: [],
      input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'isolated provider recovery fixture' }] }],
    }),
  });
}

test('provider bridge leaves the initial successful request outside the reconnect budget', { timeout: 10_000 }, async () => {
  const controller = new AbortController();
  let calls = 0;
  const delays = [];
  const recovery = createModelRecovery({ retryLimit: 5, sleep: async ms => delays.push(ms) });

  await withProviderBridge({
    signal: controller.signal,
    recovery,
    fetchImpl: async () => { calls++; return completionResponse(); },
  }, async bridge => {
    const response = await postResponsesRequest(bridge);
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.match(body, /fixture complete/);
  });

  assert.equal(calls, 1);
  assert.deepEqual(delays, []);
  assert.equal(recovery.snapshot().retryIndex, 0);
});

test('provider bridge shares five retries across 429 and confirmed pre-send failures', { timeout: 10_000 }, async () => {
  const controller = new AbortController();
  const delays = [];
  const events = [];
  let calls = 0;
  const recovery = createModelRecovery({
    retryLimit: 5,
    reconnectInitialDelaySec: 1,
    reconnectMaxDelaySec: 8,
    random: () => 0.5,
    sleep: async ms => delays.push(ms),
  });

  await withProviderBridge({
    signal: controller.signal,
    recovery,
    events,
    fetchImpl: async () => {
      calls++;
      if (calls === 1) return rateLimitResponse('3');
      if (calls === 2) throw Object.assign(new Error('fixture connection refused'), { code: 'ECONNREFUSED' });
      if (calls === 3) return rateLimitResponse();
      if (calls === 4) throw Object.assign(new Error('fixture connection refused'), { code: 'ECONNREFUSED' });
      if (calls === 5) return rateLimitResponse();
      return completionResponse();
    },
  }, async bridge => {
    const response = await postResponsesRequest(bridge);
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.match(body, /fixture complete/);
  });

  const retryPhases = events.filter(event => event.type === 'phase' && event.phase === 'retry');
  assert.equal(calls, 6);
  assert.deepEqual(retryPhases.map(event => event.retryIndex), [1, 2, 3, 4, 5]);
  assert.equal(retryPhases[0].retryAfter, 3);
  assert.deepEqual(delays, [3000, 2000, 4000, 8000, 8000]);
  assert.equal(recovery.snapshot().retryIndex, 5);
  assert.equal(recovery.available(), false);
});

test('provider bridge reports long retry waits without sleeping or requesting again', async () => {
  for (const native of [false, true]) for (const streamed of [false, true]) {
    let calls = 0;
    const events = [];
    const recovery = createModelRecovery({ reconnectMaxDelaySec: 3, sleep: async () => assert.fail('must not enter backoff') });
    await withProviderBridge({ signal: new AbortController().signal, recovery, events,
      bridgeOptions: { ...(native && { native: { identify: () => null } }) },
      fetchImpl: async () => {
        calls++;
        return streamed
          ? new Response('data: {"error":{"code":"server_is_overloaded"}}\n\n', {
            headers: { 'content-type': 'text/event-stream', 'retry-after': '3600' },
          })
          : rateLimitResponse('3600');
      },
    }, async bridge => {
      const response = await postResponsesRequest(bridge);
      await response.text();
      assert.match(bridge.providerError()?.message || '', /超过最大重连等待/);
      assert.equal(bridge.providerError()?.resumable, true);
    });
    assert.equal(calls, 1);
    assert.equal(recovery.snapshot().retryIndex, 0);
    const attempts = events.filter(event => event.type === 'request-metrics');
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].recoveryStopReason, 'wait-limit');
    assert.equal(attempts[0].retryAfter, 3600);
  }
});

function streamedServiceFailure(error, partialText = '') {
  const draft = partialText ? 'data: ' + JSON.stringify({ choices: [{ delta: { content: partialText }, finish_reason: null }] }) + '\n\n' : '';
  return new Response(draft + 'data: ' + JSON.stringify({ error }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
}

test('bridge recovers a typed stream rejection and does not replay ambiguous or already-started responses', async () => {
  const cases = [
    { code: 'server_is_overloaded', retry: true },
    { message: 'Upstream service temporarily unavailable', retry: false, stop: 'retry-unsafe' },
    { code: 'server_is_overloaded', partial: 'received draft', retry: false, stop: 'retry-unsafe' },
    { code: 'insufficient_quota', retry: false, stop: 'non-retryable' },
  ];
  for (const native of [false, true]) for (const scenario of cases) {
    const events = [], drafts = [];
    let calls = 0;
    const recovery = createModelRecovery({ sleep: async () => {} });
    await withProviderBridge({ signal: new AbortController().signal, recovery, connectionOptions: { retryLimit: 9 }, events,
      bridgeOptions: { ...(native && { native: { identify: () => null } }), onDraftDelta: text => drafts.push(text) },
      fetchImpl: async () => ++calls === 1 ? streamedServiceFailure({ code: scenario.code, message: scenario.message }, scenario.partial) : completionResponse(),
    }, async bridge => {
      const response = await postResponsesRequest(bridge);
      const body = await response.text();
      assert.equal(response.status, 200);
      if (scenario.retry) assert.match(body, /fixture complete/);
      else {
        assert.doesNotMatch(body, /fixture complete|Upstream service temporarily unavailable/);
        assert.ok(bridge.providerError());
      }
    });
    assert.equal(calls, scenario.retry ? 2 : 1);
    assert.equal(recovery.snapshot().retriesStarted, Number(scenario.retry));
    const metrics = events.filter(event => event.type === 'request-metrics');
    assert.equal(metrics[0].serviceErrorCode, scenario.code);
    assert.equal(metrics[0].recoveryStopReason, scenario.stop);
    if (scenario.partial) assert.deepEqual(drafts, [scenario.partial]);
  }
});

test('provider bridge does not replay a result-unknown ECONNRESET', { timeout: 10_000 }, async () => {
  const controller = new AbortController();
  let calls = 0;
  const events = [];
  const recovery = createModelRecovery({ retryLimit: 5, sleep: async () => assert.fail('unknown delivery must not enter backoff') });

  await withProviderBridge({
    signal: controller.signal,
    recovery,
    events,
    fetchImpl: async () => {
      calls++;
      throw Object.assign(new Error('fixture response delivery is unknown'), { code: 'ECONNRESET' });
    },
  }, async bridge => {
    const response = await postResponsesRequest(bridge);
    await response.text();
    assert.equal(response.status, 502);
  });

  assert.equal(calls, 1);
  assert.equal(recovery.snapshot().retryIndex, 0);
  assert.equal(events.some(event => event.type === 'phase' && event.phase === 'retry'), false);
});

test('provider bridge cancellation during backoff prevents the next upstream request', { timeout: 10_000 }, async () => {
  const controller = new AbortController();
  const sleepStarted = Promise.withResolvers();
  let calls = 0;
  const recovery = createModelRecovery({
    signal: controller.signal,
    retryLimit: 5,
    sleep: (_ms, signal) => new Promise((resolve, reject) => {
      const onAbort = () => {
        signal.removeEventListener('abort', onAbort);
        reject(signal.reason || new Error('fixture cancelled'));
      };
      sleepStarted.resolve();
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }),
  });

  await withProviderBridge({
    signal: controller.signal,
    recovery,
    fetchImpl: async () => {
      calls++;
      throw Object.assign(new Error('fixture connection refused'), { code: 'ECONNREFUSED' });
    },
  }, async bridge => {
    let pending;
    try {
      pending = postResponsesRequest(bridge).then(async response => {
        await response.text();
        return response.status;
      });
      await sleepStarted.promise;
      controller.abort();
      assert.equal(await pending, 502);
    } finally {
      controller.abort();
      if (pending) await pending.catch(() => {});
    }
  });

  assert.equal(calls, 1);
  assert.equal(recovery.snapshot().retryIndex, 1);
  assert.equal(recovery.snapshot().cancelled, true);
});

function brokenSse(draft, { stall = false } = {}) {
  const encoder = new TextEncoder();
  const chunk = `data: ${JSON.stringify({ choices: [{ delta: { content: draft, tool_calls: [{ index: 0,
    id: 'call_partial', function: { name: 'write_file', arguments: '{"path":' } }] } }] })}\n\n`;
  let seen = false;
  return new Response(new ReadableStream({ pull(controller) {
    if (!seen) { seen = true; controller.enqueue(encoder.encode(chunk)); }
    else if (stall) return new Promise(() => {});
    else controller.error(Object.assign(Error('fixture socket closed'), { code: 'UND_ERR_SOCKET' }));
  } }, { highWaterMark: 0 }), { headers: { 'content-type': 'text/event-stream' } });
}

for (const native of [false, true]) {
  test(`provider ${native ? 'native CLI' : 'regular'} mode replaces failed draft and commits exactly one complete response`, { timeout: 10_000 }, async () => {
    const events = [], drafts = [], requests = [], delays = [], checkpoints = [];
    const recovery = createModelRecovery({ retryLimit: 5, random: () => 0.5, sleep: async ms => delays.push(ms) });
    await withProviderBridge({ signal: new AbortController().signal, recovery, events,
      bridgeOptions: { ...(native && { native: { identify: () => null } }),
        onDraftDelta: text => drafts.push(text), onDraftDiscard: () => drafts.push(null), onContext: ctx => checkpoints.push(ctx) },
      fetchImpl: async (_, { body }) => {
        requests.push(body);
        if (requests.length <= 5) return brokenSse('provisional text ' + requests.length);
        return completionResponse();
      },
    }, async (bridge, failures) => {
      const response = await postResponsesRequest(bridge);
      const body = await response.text();
      assert.equal(response.status, 200);
      assert.doesNotMatch(body, /provisional text|call_partial/u);
      assert.equal((body.match(/"type":"response.completed"/g) || []).length, 1);
      assert.match(body, /fixture complete/);
      assert.deepEqual(bridge.pendingCalls(new Set()), []);
      assert.deepEqual(failures, []);
    });
    assert.equal(requests.length, 6);
    assert.equal(new Set(requests).size, 1);
    assert.equal(checkpoints.length, 1);
    assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000]);
    assert.deepEqual(drafts.slice(0, 10), Array.from({ length: 5 }, (_, i) => ['provisional text ' + (i + 1), null]).flat());
    const attempts = events.filter(e => e.type === 'request-metrics');
    assert.equal(attempts.length, 6);
    assert.equal(new Set(attempts.map(e => e.callId)).size, 6);
    assert.deepEqual(attempts.slice(0, 5).map(e => [e.networkErrorCode, e.failureStage, e.requestResult, e.responseHeadersReceived]),
      Array.from({ length: 5 }, () => ['UND_ERR_SOCKET', 'stream-interrupted', 'incomplete', true]));
    assert.equal(attempts.at(-1).requestResult, 'completed');
  });
}

test('provider re-arms the chunk watchdog on a new confirmed incomplete attempt', { timeout: 10_000 }, async () => {
  let calls = 0;
  const recovery = createModelRecovery({ retryLimit: 1, sleep: async () => {} });
  const events = [];
  await withProviderBridge({ signal: new AbortController().signal, recovery, events,
    connectionOptions: { retryLimit: 1, requestTimeouts: { chunkMs: 40, sseIdleMs: 1000 } },
    fetchImpl: async () => ++calls === 1 ? brokenSse('stalled provisional output', { stall: true }) : completionResponse(),
  }, async bridge => assert.match(await (await postResponsesRequest(bridge)).text(), /fixture complete/));
  assert.equal(calls, 2);
  assert.equal(events.find(e => e.type === 'request-metrics').networkErrorCode, 'MODEL_CHUNK_TIMEOUT');
});

test('provider exhaustion keeps only the latest local draft and exposes a resumable reason', { timeout: 10_000 }, async () => {
  let calls = 0, draft = '';
  const recovery = createModelRecovery({ retryLimit: 2, sleep: async () => {} }), events = [];
  await withProviderBridge({ signal: new AbortController().signal, recovery, events,
    bridgeOptions: { onDraftDelta: text => { draft += text; }, onDraftDiscard: () => { draft = ''; } },
    fetchImpl: async () => brokenSse('partial ' + ++calls),
  }, async (bridge, failures) => {
    const response = await postResponsesRequest(bridge);
    const body = await response.text();
    assert.match(body, /response\.failed/);
    assert.doesNotMatch(body, /response\.completed|partial 1|partial 2|partial 3|call_partial/);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].resumable, true);
    assert.match(failures[0].message, /UND_ERR_SOCKET[\s\S]*2\/2/u);
    assert.deepEqual(bridge.pendingCalls(new Set()), []);
  });
  assert.equal(calls, 3);
  assert.equal(draft, 'partial 3');
  assert.equal(events.filter(e => e.type === 'request-metrics').at(-1).recoveryStopReason, 'budget-exhausted');
});
