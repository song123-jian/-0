import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import runtime from '../electron/agent-runtime.cjs';
import fetchModule from '../electron/model-fetch.cjs';
import recoveryModule from '../electron/model-recovery.cjs';
import executionModule from '../electron/turn-execution.cjs';

const { runModelTask } = runtime;
const { createModelFetch } = fetchModule;
const { createModelRecovery, parseRetryAfter } = recoveryModule;
const { normalizeTurnExecution } = executionModule;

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
const base = { endpoint, apiKey: 'fixture-key', model: 'fixture-model', serviceId: 'svc-primary', retryLimit: 6 };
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
  test(`bounded model recovery stops once on HTTP ${httpStatus}`, async () => {
    const calls = [], events = [];
    const fetchImpl = createModelFetch({ fetch: async () => {
      calls.push('system');
      return Response.json({ error: { message: 'fixture rejection' } }, { status: httpStatus, headers: { 'retry-after': '17' } });
    } }, { directFetch: async () => { calls.push('direct'); return answer(); } });
    await assert.rejects(runModelTask({ connection: { ...base, apiProtocol: 'responses', recovery: createModelRecovery() }, messages, fetchImpl,
      emit: item => events.push(item) }), /HTTP|网关|鉴权|模型|限流/u);
    assert.deepEqual(calls, ['system']);
    const record = events.find(item => item.type === 'request-metrics');
    assert.equal(record.failureStage, expected);
    if (httpStatus === 429) assert.equal(record.retryAfter, 17);
  });
}

test('transport fallback and runtime recovery use one shared confirmed pre-send attempt', async () => {
  const calls = [];
  const fetchImpl = createModelFetch({ fetch: async () => { calls.push('system'); throw errorWith('ECONNREFUSED'); } },
    { directFetch: async () => { calls.push('direct'); throw errorWith('ECONNREFUSED'); } });
  await assert.rejects(runModelTask({ connection: { ...base, recovery: createModelRecovery() }, messages, fetchImpl, retryDelayMs: 0 }), /未自动重发/u);
  assert.deepEqual(calls, ['system', 'direct']);
});

test('an independent proxy never falls back to a different network', async () => {
  const calls = [];
  const fetchImpl = createModelFetch({ fetch: async () => { calls.push('system'); return answer(); } }, {
    directFetch: async () => { calls.push('direct'); return answer(); },
    proxyFetch: async () => { calls.push('proxy'); throw errorWith('ERR_PROXY_CONNECTION_FAILED'); },
  });
  await assert.rejects(runModelTask({ connection: { ...base, proxyUrl: 'http://127.0.0.1:1', recovery: createModelRecovery() },
    messages, fetchImpl, retryDelayMs: 0 }), /未自动重发/u);
  assert.deepEqual(calls, ['proxy', 'proxy']);
});

test('a response interrupted after partial output keeps it and never starts another request', async () => {
  const events = [];
  let calls = 0, preserved;
  await assert.rejects(runModelTask({ connection: { ...base, recovery: createModelRecovery() }, messages,
    fetchImpl: async () => {
      calls++;
      return new Response('data: {"choices":[{"delta":{"content":"fixture partial"}}]}\n\n', { headers: { 'content-type': 'text/event-stream' } });
    }, emit: event => events.push(event), onPartialText: text => { preserved = text; }, retryDelayMs: 0 }), /未自动重发/u);
  assert.equal(calls, 1);
  assert.match(preserved, /fixture partial/);
  assert.equal(events.find(event => event.type === 'request-metrics').failureStage, 'unknown-delivery');
  assert.equal(parseRetryAfter('Thu, 17 Dec 2026 12:00:20 GMT', Date.parse('2026-12-17T12:00:00Z')), 20);
});


test('an explicit effort rejection permits exactly one adaptation and records the wire efforts', async () => {
  for (const rejectTwice of [false, true]) {
    const requests = [], events = [];
    const task = runModelTask({ connection: { ...base, reasoning_effort: 'ultra', recovery: createModelRecovery() }, messages,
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
