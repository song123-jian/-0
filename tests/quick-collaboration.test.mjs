import test from 'node:test';
import assert from 'node:assert/strict';
import quick from '../electron/quick-collaboration.cjs';
import definitions from '../electron/model-modes.cjs';
import runtime from '../electron/agent-runtime.cjs';
import recovery from '../electron/model-recovery.cjs';

const { quickCollaborationTargets, normalizeQuickChoice, normalizeQuickResult, runQuickCollaboration, QUICK_INPUT_CHARS } = quick;
const main = { mode: 'main', model: 'primary', serviceId: 'svc-first', protocol: 'chat' };
const other = { mode: 'advisor', model: 'alternate', serviceId: 'svc-other', protocol: 'responses' };
const config = { directory: { bindings: {} } };
for (const row of [main, other, { ...main, mode: 'subagent' }, { ...other, mode: 'mode6', serviceId: 'svc-unknown' }]) {
  config.directory.bindings[row.mode] = row.serviceId;
  config[definitions.credentialField(row.mode)] = row.mode !== 'mode6';
  for (const [field, value] of Object.entries({ model: row.model, models: [row.model], apiProtocol: row.protocol, routeEnabled: true })) {
    config[definitions.modeField(row.mode, field)] = value;
  }
}
const connection = { model: 'alternate', apiKey: 'fixture', endpoint: 'http://127.0.0.1/v1/chat/completions', retryLimit: 6 };

test('quick selection lists only a usable independent model and preserves the named account and protocol', () => {
  assert.deepEqual(quickCollaborationTargets(config, main), [other]);
  assert.deepEqual(normalizeQuickChoice({ ...other, kind: 'review', apiKey: 'internal-fixture' }), { ...other, kind: 'review' });
  assert.equal(normalizeQuickChoice({ ...other, kind: 'danger' }), null);
  assert.equal(normalizeQuickResult({ ...other, kind: 'compare', status: 'failed', text: 'private fixture' }).text, '');
});

for (const kind of ['review', 'compare']) test(`${kind} sends only its disclosed text with no tools, only one round and a bounded output`, async () => {
  const calls = [], events = [];
  const result = await runQuickCollaboration({ choice: { ...other, kind }, prompt: 'Q'.repeat(7000), answer: 'A'.repeat(6500),
    connection, waitIfPaused: async () => {}, run: runtime.runModelTask, emit: event => events.push(event),
    fetchImpl: async (_url, init) => {
      calls.push(JSON.parse(init.body));
      return Response.json({ choices: [{ message: { content: 'independent evidence' } }] });
    } });
  assert.equal(result.text, 'independent evidence');
  assert.equal(calls.length, 1);
  const [body] = calls;
  assert.equal(body.tools, undefined);
  assert.equal(body.max_tokens, 512);
  const source = JSON.parse(body.messages.at(-1).content);
  assert.deepEqual(Object.keys(source), kind === 'review' ? ['question', 'answer'] : ['question']);
  assert.equal(source.question.length, QUICK_INPUT_CHARS);
  if (source.answer) assert.equal(source.answer.length, QUICK_INPUT_CHARS);
  assert.equal(events.filter(event => event.type === 'request-metrics').length, 1);
});

test('quick rejection never retries or spends the primary recovery allowance', async () => {
  const allowance = recovery.createModelRecovery();
  let attempts = 0;
  await assert.rejects(runQuickCollaboration({ choice: { ...other, kind: 'review' }, prompt: 'fixture', answer: 'answer',
    connection: { ...connection, reasoning_effort: 'ultra', recovery: allowance }, run: runtime.runModelTask,
    fetchImpl: async () => {
      attempts++;
      return Response.json({ error: { message: 'fixture does not support reasoning effort "ultra"; use low, high or max' } }, { status: 400 });
    } }));
  assert.equal(attempts, 1);
  assert.equal(allowance.available(), true);
});

test('empty and cancelled branches open no model call', async () => {
  const run = () => assert.fail('No model call expected');
  const options = { run, choice: { ...other, kind: 'review' }, prompt: 'a task' };
  assert.equal((await runQuickCollaboration({ ...options, answer: '' })).status, 'skipped');
  assert.equal((await runQuickCollaboration({ ...options, answer: 'a draft', signal: AbortSignal.abort() })).status, 'cancelled');
});
