import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import runtime from '../electron/agent-runtime.cjs';
import fetchModule from '../electron/model-fetch.cjs';
import recoveryModule from '../electron/model-recovery.cjs';
import executionModule from '../electron/turn-execution.cjs';

const { runModelTask } = runtime;
const { createModelFetch } = fetchModule;
const { createModelRecovery, parseRetryAfter } = recoveryModule;
const { normalizeTurnExecution } = executionModule;
const require = createRequire(import.meta.url);
const { ModelResponseError } = require('../electron/app-server-provider.cjs');

test('optional execution policy retains safe provenance and excludes secrets', () => {
  const digest = 'a'.repeat(64);
  const input = { version: 1, task: 'code', tools: true, readOnly: false,
    explicitPlanMode: false, sandboxMode: 'workspace-write', approvalPolicy: 'on-request',
    fingerprint: digest, proposalId: 'proposal-1', sourceId: 'source-1', scope: '1-9',
    apiKey: 'secret', endpoint: 'https://private.invalid', rules: [
      { path: 'E:\\Scodex\\AGENTS.md', hash: digest, scope: 'project', content: 'private rule text' },
      { path: 'https://private.invalid/AGENTS.md', hash: digest, scope: 'project' },
      { path: 'bad.md', hash: 'wrong', scope: 'project' }, null,
    ] };
  const safe = executionModule.normalizeTurnPolicy(input);
  assert.equal(safe.rules.length, 1);
  assert.deepEqual(safe.rules[0], { path: 'E:\\Scodex\\AGENTS.md', hash: digest, scope: 'project' });
  assert.equal(safe.scope, '1-9');
  assert.equal(safe.apiKey, undefined);
  assert.equal(safe.endpoint, undefined);
  assert.equal(executionModule.normalizeTurnPolicy({ ...input, scope: '执行额外步骤' }).scope, '');
  assert.equal(executionModule.normalizeTurnPolicy(undefined), null);
  assert.equal(executionModule.normalizeTurnPolicy({ version: 2 }), null);
});

test('rule loading snapshots distinguish empty, skipped, failed and legacy states', () => {
  const normalize = executionModule.normalizeTurnPolicy;
  const emptyFingerprint = 'a'.repeat(64);
  assert.equal(normalize({ version: 1, ruleStatus: 'empty', fingerprint: emptyFingerprint }).ruleStatus, 'empty');
  assert.equal(normalize({ version: 1, ruleStatus: 'chat-only' }).ruleStatus, 'chat-only');
  assert.equal(normalize({ version: 1, ruleStatus: 'failed' }).ruleStatus, 'failed');
  assert.equal(normalize({ version: 1, fingerprint: emptyFingerprint }).ruleStatus, 'empty');
  assert.equal(normalize({ version: 1, ruleStatus: 'loaded', rules: [{ path: 'E:\\AGENTS.md', hash: emptyFingerprint, scope: 'project' }] }).ruleStatus, 'loaded');
});

test('App Server HTTP 520 is explicitly resumable and does not imply an automatic replay', () => {
  const error = new ModelResponseError('App Server: 模型服务请求失败（HTTP 520）。', { httpStatus: 520 });
  assert.equal(error.httpStatus, 520);
  assert.equal(error.resumable, true);
  assert.equal(error.code, undefined);
  assert.match(error.message, /继续/);
});

test('delivery basis only persists known fields and bounded counts', () => {
  const safe = executionModule.normalizeDeliveryBasis({ kind: 'plan', status: 'ready', writes: -1,
    verifiedWrites: 2, reads: 3, commands: NaN, issues: 0, ui: true, output: 'secret' });
  assert.deepEqual(safe, { kind: 'plan', status: 'ready', writes: 0, verifiedWrites: 2,
    reads: 3, commands: 0, issues: 0, ui: true });
  assert.equal(executionModule.normalizeDeliveryBasis({ kind: 'plan', status: 'made-up' }), null);
});
const endpoint = 'https://loopback.invalid/v1/chat/completions';
const answer = () => Response.json({ choices: [{ message: { content: 'fixture answer' } }] });
const errorWith = code => Object.assign(new Error(code), { code });
const base = { endpoint, apiKey: 'fixture-key', model: 'fixture-model', serviceId: 'svc-primary', retryLimit: 5 };
const messages = [{ role: 'user', content: 'fixture request' }];

test('execution snapshots persist safe metadata only', () => {
  const id = randomUUID();
  const record = normalizeTurnExecution({ turnId: id, route: { mode: 'main', model: 'fixture', serviceId: 'svc-primary',
    protocol: 'chat', proxy: true, endpoint, apiKey: 'fixture-key' }, scope: { history: 2, content: 'private fixture' } }, id);
  assert.equal(record.scope.history, 2);
  assert.equal(record.route.proxy, true);
  assert.equal(record.route.serviceId, 'svc-primary');
  assert.doesNotMatch(JSON.stringify(record), /loopback\.invalid|fixture-key|private fixture/);
  assert.equal(normalizeTurnExecution(record, randomUUID()), null);
});

for (const [httpStatus, expected] of [[401, 'credentials'], [429, 'rate-limit'], [404, 'endpoint'], [502, 'unknown-delivery'], [503, 'unknown-delivery']]) {
  test(`bounded model recovery classifies HTTP ${httpStatus}`, async () => {
    const calls = [], events = [];
    const fetchImpl = createModelFetch({ fetch: async () => {
      calls.push('system');
      return Response.json({ error: { message: 'fixture rejection' } }, { status: httpStatus, headers: { 'retry-after': '17' } });
    } }, { directFetch: async () => { calls.push('direct'); return answer(); } });
    await assert.rejects(runModelTask({ connection: { ...base, apiProtocol: 'responses', recovery: createModelRecovery({ retryLimit: base.retryLimit, sleep: async () => {} }) }, messages, fetchImpl,
      emit: item => events.push(item) }), /HTTP|网关|鉴权|模型|限流/u);
    assert.deepEqual(calls, Array(httpStatus === 429 ? 6 : 1).fill('system'));
    const record = events.find(item => item.type === 'request-metrics');
    assert.equal(record.failureStage, expected);
    if (httpStatus === 429) assert.equal(record.retryAfter, 17);
  });
}

test('the default recovery makes nine retries while the initial request stays free', async () => {
  let calls = 0;
  const recovery = createModelRecovery({ sleep: async () => {} });
  await assert.rejects(runModelTask({ connection: { ...base, retryLimit: recovery.snapshot().retryLimit, recovery }, messages,
    fetchImpl: async () => {
      calls++;
      return Response.json({ error: { message: 'fixture rejection' } }, { status: 429 });
    } }), /额度已用完/);
  assert.equal(calls, 10);
  assert.equal(recovery.snapshot().retriesStarted, 9);
});

test('ordinary API stops before retrying when the upstream wait exceeds the cap', async () => {
  for (const streamed of [false, true]) {
    let calls = 0;
    const events = [];
    const recovery = createModelRecovery({ reconnectMaxDelaySec: 3, sleep: async () => assert.fail('must not enter backoff') });
    await assert.rejects(runModelTask({ connection: { ...base, recovery }, messages, emit: event => events.push(event),
      fetchImpl: async () => {
        calls++;
        return streamed
          ? new Response('data: {"error":{"code":"server_is_overloaded"}}\n\n', {
            headers: { 'content-type': 'text/event-stream', 'retry-after': '3600' },
          })
          : Response.json({ error: { message: 'fixture rejection' } }, { status: 429, headers: { 'retry-after': '3600' } });
      } }), error => error.resumable && /超过最大重连等待/.test(error.message));
    assert.equal(calls, 1);
    assert.equal(recovery.snapshot().retryIndex, 0);
    const attempts = events.filter(event => event.type === 'request-metrics');
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].recoveryStopReason, 'wait-limit');
    assert.equal(attempts[0].retryAfter, 3600);
  }
  assert.equal(parseRetryAfter(' 3600 '), 3600);
  assert.equal(parseRetryAfter('9'.repeat(40)), Number.MAX_SAFE_INTEGER);
});

test('transport fallback and runtime recovery use one shared five-reconnect budget', async () => {
  const calls = [];
  const fetchImpl = createModelFetch({ fetch: async () => { calls.push('system'); throw errorWith('ECONNREFUSED'); } },
    { directFetch: async () => { calls.push('direct'); throw errorWith('ECONNREFUSED'); } });
  await assert.rejects(runModelTask({ connection: { ...base, recovery: createModelRecovery({ retryLimit: base.retryLimit, sleep: async () => {} }) }, messages, fetchImpl, retryDelayMs: 0 }), /未自动重发/u);
  assert.deepEqual(calls, ['system', 'direct', 'system', 'direct', 'system', 'direct']);
});

test('an independent proxy never falls back to a different network', async () => {
  const calls = [];
  const fetchImpl = createModelFetch({ fetch: async () => { calls.push('system'); return answer(); } }, {
    directFetch: async () => { calls.push('direct'); return answer(); },
    proxyFetch: async () => { calls.push('proxy'); throw errorWith('ERR_PROXY_CONNECTION_FAILED'); },
  });
  await assert.rejects(runModelTask({ connection: { ...base, proxyUrl: 'http://127.0.0.1:1', recovery: createModelRecovery({ retryLimit: base.retryLimit, sleep: async () => {} }) },
    messages, fetchImpl, retryDelayMs: 0 }), /未自动重发/u);
  assert.deepEqual(calls, Array(6).fill('proxy'));
});

test('a partial stream exhausts five reconnects and retains the last draft', async () => {
  const events = [];
  let calls = 0, preserved;
  await assert.rejects(runModelTask({ connection: { ...base, recovery: createModelRecovery({ retryLimit: base.retryLimit, sleep: async () => {} }) }, messages,
    fetchImpl: async () => {
      calls++;
      return new Response('data: {"choices":[{"delta":{"content":"fixture partial ' + calls + '"}}]}\n\n', { headers: { 'content-type': 'text/event-stream' } });
    }, emit: event => events.push(event), onPartialText: text => { preserved = text; }, retryDelayMs: 0 }), /响应流中断|未自动重发/u);
  assert.equal(calls, 6);
  assert.equal(preserved, 'fixture partial 6');
  const attempts = events.filter(event => event.type === 'request-metrics');
  assert.deepEqual(attempts.map(event => [event.httpStatus, event.failureStage, event.requestResult]),
    Array(6).fill([200, 'stream-interrupted', 'incomplete']));
  assert.equal(attempts.at(-1).recoveryStopReason, 'budget-exhausted');
  assert.equal(parseRetryAfter('Thu, 17 Dec 2026 12:00:20 GMT', Date.parse('2026-12-17T12:00:00Z')), 20);
});


test('an explicit effort rejection permits exactly one adaptation and records the wire efforts', async () => {
  for (const rejectTwice of [false, true]) {
    const requests = [], events = [];
    const task = runModelTask({ connection: { ...base, reasoning_effort: 'ultra', recovery: createModelRecovery({ sleep: async () => {} }) }, messages,
      emit: event => events.push(event), fetchImpl: async (_url, init) => {
        requests.push(JSON.parse(init.body).reasoning_effort);
        return requests.length === 1 || rejectTwice
          ? Response.json({ error: { message: 'fixture-model does not support reasoning effort "ultra"; use low, high or max' } }, { status: 400 })
          : answer();
      } });
    if (rejectTwice) await assert.rejects(task); else assert.equal((await task).text, 'fixture answer');
    assert.deepEqual(requests, ['ultra', 'max']);
    assert.deepEqual(events.filter(event => event.type === 'request-metrics').map(event => [event.reasoningEffort, event.reasoningAdapted]),
      [['ultra', false], ['max', true]]);
  }
});
