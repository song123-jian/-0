import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createModelConnection, DEFAULT_CONNECTION, normalizeConnection } = require('../electron/model-connection.cjs');
const modes = require('../electron/model-modes.cjs');
const team = require('../electron/model-team.cjs');
const review = require('../electron/model-review.cjs');
const { runModelTask } = require('../electron/agent-runtime.cjs');
const encryption = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: bytes => bytes.toString() };
const rating = value => Object.fromEntries(Object.keys(review.CRITERIA).map(key => [key, value]));
const reply = message => Response.json({ choices: [{ message }] });
const toolReply = () => ({ tool_calls: [{ id: 'probe_call', type: 'function', function: { name: 'connection_probe', arguments: '{}' } }] });
async function connectionFixture(t, fetchImpl) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-routing-upgrade-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return createModelConnection(path.join(root, 'models.json'), { encryption, fetchImpl });
}
const settings = { ...DEFAULT_CONNECTION, baseUrl: 'http://127.0.0.1:9011/v1', apiKey: 'fixture-key', model: 'test-model', models: ['test-model'], toolProtocol: 'json' };

test('connection test discovers a working tool channel even when the draft selects another protocol', async t => {
  const seen = [];
  const service = await connectionFixture(t, async (_url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body);
    if (body.tools) return reply(body.messages.some(item => item.role === 'tool') ? { content: '你好' } : toolReply());
    return reply({ content: 'unexpected json protocol' });
  });
  const result = await service.test({ ...settings, verifyTools: true });
  assert.equal(result.toolProtocol, 'native');
  assert.equal(result.toolVerified, true);
  assert.equal(seen.length, 2);
  assert.ok(seen.every(body => body.tools?.length === 1));
  assert.equal(seen[1].messages.at(-1).role, 'tool');
});

test('connection test verifies JSON fallback round trip and never treats a greeting as tool support', async t => {
  let count = 0;
  const service = await connectionFixture(t, async (_url, init) => {
    count++;
    const body = JSON.parse(init.body);
    if (body.tools) return Response.json({ error: { message: 'tools is not supported' } }, { status: 400 });
    const completed = body.messages.some(item => item.role === 'user' && typeof item.content === 'string' && item.content.startsWith('本机工具实际结果') && item.content.includes('"ok":true'));
    return reply({ content: JSON.stringify(completed ? { type: 'final', content: '你好' } : { type: 'tool', name: 'connection_probe', arguments: {} }) });
  });
  const result = await service.test({ ...settings, verifyTools: true });
  assert.equal(result.toolProtocol, 'json');
  assert.equal(result.toolVerified, true);
  assert.equal(count, 3);
});

test('authentication failure is not retried through another connection channel', async t => {
  let requests = 0;
  const service = await connectionFixture(t, async () => { requests++; return new Response('', { status: 401 }); });
  await assert.rejects(service.test({ ...settings, verifyTools: true }), /密钥|401/);
  assert.equal(requests, 1);
});

test('ignored native tools fall back once and still require a real JSON tool result', async t => {
  const requests = [];
  const service = await connectionFixture(t, async (_url, init) => {
    const body = JSON.parse(init.body); requests.push(body);
    assert.equal(body.max_tokens, 256);
    if (body.tools) return reply({ content: '你好' });
    const returned = body.messages.some(item => String(item.content).startsWith('本机工具实际结果'));
    return reply({ content: JSON.stringify(returned ? { type: 'final', content: '你好' } : { type: 'tool', name: 'connection_probe', arguments: {} }) });
  });
  assert.equal((await service.test({ ...settings, verifyTools: true })).toolProtocol, 'json');
  assert.equal(requests.length, 3);
});

test('a probe with endless tool requests stops after three rounds, not a normal task retry budget', async t => {
  let requests = 0;
  const service = await connectionFixture(t, async () => { requests++; return reply(toolReply()); });
  await assert.rejects(service.test({ ...settings, verifyTools: true }), /未返回最终结果|循环/);
  assert.equal(requests, 3);
});

const teamSettings = { ...settings, subagentRouteEnabled: true, subagentModel: 'child', implementationMode: 'subagent' };
const writableRequest = { modelMode: 'main', toolsEnabled: true };

test('enabling another route does not opt an existing or new profile into candidate generation', () => {
  const config = normalizeConnection(teamSettings);
  assert.equal(modes.independentWorkEnabled(config, writableRequest), false);
  assert.equal(modes.implementationModeForRequest(config, 'main', writableRequest), 'main');
  assert.equal(config.multiModelEnabled, false);
  assert.equal(config.subagentRouteEnabled, true);
});

test('candidate participation is independent from implementation and all off stays off', () => {
  const config = normalizeConnection({ ...teamSettings, multiModelEnabled: true, subagentIndependentEnabled: false });
  assert.equal(modes.independentWorkEnabled(config, writableRequest), true);
  assert.equal(modes.implementationModeForRequest(config, 'main', writableRequest), 'subagent');
  assert.deepEqual(modes.enabledCandidateModes(config).map(mode => mode.id), ['main']);
  const allOff = normalizeConnection({ ...config, independentEnabled: false, judgeEnabled: true });
  assert.equal(modes.independentWorkEnabled(allOff, writableRequest), false);
  assert.equal(modes.implementationModeForRequest(allOff, 'main', writableRequest), 'main');
});

test('multi-model opt-in and role preferences survive reopening; role settings do not grant access', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-routing-reopen-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'models.json');
  const service = createModelConnection(file, { encryption });
  const saved = await service.save({ ...teamSettings, multiModelEnabled: true, judgeEnabled: true, subagentIndependentEnabled: false });
  assert.equal(saved.multiModelEnabled, true);
  const reopened = createModelConnection(file, { encryption });
  const latest = await reopened.get();
  assert.equal(latest.multiModelEnabled, true);
  assert.equal(latest.judgeEnabled, true);
  assert.equal(latest.subagentIndependentEnabled, false);
  assert.equal(modes.independentWorkEnabled(latest, { ...writableRequest, readOnly: true }), false);
  assert.equal(modes.independentWorkEnabled(latest, { ...writableRequest, toolsEnabled: false }), false);
  await reopened.save({ ...latest, independentEnabled: false });
  const allOff = await createModelConnection(file, { encryption }).get();
  assert.equal(allOff.multiModelEnabled, true);
  assert.equal(modes.independentWorkEnabled(allOff, writableRequest), false);
});

test('multi-model implementation choice does not override read-only or delegated requests', () => {
  const config = normalizeConnection({ ...teamSettings, multiModelEnabled: true });
  assert.equal(config.implementationMode, 'subagent');
  assert.equal(typeof modes.implementationModeForRequest, 'function');
  assert.equal(modes.implementationModeForRequest(config, 'main', { toolsEnabled: true }), 'subagent');
  assert.equal(modes.implementationModeForRequest(config, 'main', { toolsEnabled: true, readOnly: true }), 'main');
  assert.equal(modes.implementationModeForRequest(config, 'main', { toolsEnabled: true, requestKind: 'subagent' }), 'main');
  assert.throws(() => normalizeConnection({ ...settings, implementationMode: 'bad' }), /实施模型/);
  assert.throws(() => normalizeConnection({ ...settings, subagentRouteEnabled: false, implementationMode: 'subagent' }), /实施模型/);
});

test('confirmed proposals use the configured implementer without generating candidates again', () => {
  for (const multiModelEnabled of [false, true]) {
    const config = normalizeConnection({ ...teamSettings, multiModelEnabled });
    const options = { ...writableRequest, confirmedPlan: true };
    assert.equal(modes.independentWorkEnabled(config, options), false);
    assert.equal(modes.implementationModeForRequest(config, 'main', options), 'subagent');
    assert.equal(modes.implementationModeForRequest(config, 'main', { ...options, resume: true }), 'main');
    assert.equal(modes.independentWorkEnabled(config, { ...options, confirmedPlan: false }), multiModelEnabled);
  }
});

test('explicit self-only reviewer cannot score its candidate or bypass the gate; the non-candidate executor can explain why', async () => {
  const work = { status: 'complete', results: [{ role: 'main', text: 'unscored candidate' }], failures: [] };
  const ranked = await team.scoreIndependentCandidates({ work, preferredRole: 'explorer', reviewerRoles: ['main'],
    runModel: async () => assert.fail('self-scoring must not dispatch a request') });
  assert.equal(ranked.status, 'blocked');
  assert.deepEqual(ranked.approvedIds, []);
  assert.deepEqual(ranked.unscoredIds, ['main']);
  assert.match(ranked.scoringFailures[0].reason, /没有与该候选不同的评判路由/);
  const response = team.prepareIndependentSynthesis(work, 'explorer', ranked);
  assert.equal(response.role, 'explorer');
  assert.match(response.instruction, /禁止实施、写入/);
});

test('a sole surviving candidate proceeds without a judge even when the selected writer candidate timed out', async () => {
  const work = { status: 'partial', results: [{ role: 'explorer', model: 'survivor', text: 'valid survivor', usedOnlyTaskInput: true }],
    failures: [{ role: 'main', label: '模型1', httpStatus: 524, retryable: true }] };
  let calls = 0;
  const ranked = await team.scoreIndependentCandidates({ work, preferredRole: 'main', runModel: async () => { calls++; } });
  assert.equal(ranked.status, 'approved');
  assert.equal(ranked.scoring, 'single');
  assert.equal(ranked.candidates[0].score, null);
  assert.equal(calls, 0);
  const merge = team.prepareIndependentSynthesis(work, 'main', ranked);
  assert.equal(merge.role, 'main');
  assert.match(merge.instruction, /直接实施/);
});

test('an explicit judge retains the 90/9/9 gate for a sole candidate', async () => {
  const ranked = await team.scoreIndependentCandidates({ work: { status: 'complete', results: [{ role: 'main', text: 'plan' }] },
    preferredRole: 'main', reviewerRoles: ['advisor'], runModel: async ({ proposalId }) => JSON.stringify({ evaluations: [{ proposalId, scores: rating(7), critique: 'missing concrete steps' }] }) });
  assert.equal(ranked.status, 'blocked');
  assert.equal(ranked.candidates[0].score, 70);
});

test('proposal scoring distinguishes a pre-implementation plan from completed runtime evidence', () => {
  const prompt = review.candidateReviewMessagesForRole('advisor', 'implement', { id: 'main', text: 'plan' })[0].content;
  assert.match(prompt, /实施前|尚未实施/);
  assert.match(prompt, /不能.*未.*(?:实施|运行|测试).*扣分|不.*要求.*(?:实施|运行|测试)/);
  assert.match(prompt, /90/);
});

test('low-scoring proposals are revised by their original author and rescored without inflating ratings', async () => {
  const calls = [], events = [];
  const work = { status: 'complete', results: [{ role: 'main', model: 'm1', text: 'incomplete plan' }, { role: 'explorer', model: 'm2', text: 'ready plan' }] };
  const ranked = await team.scoreIndependentCandidates({ work, preferredRole: 'main', emit: event => events.push(event),
    runModel: async ({ proposalId, messages }) => {
      calls.push(proposalId);
      const fixed = messages[1].content.includes('corrected plan');
      return JSON.stringify({ evaluations: [{ proposalId, scores: rating(proposalId === 'main' && !fixed ? 7 : 9), critique: 'need exact files, constraints and acceptance steps' }] });
    },
    reviseCandidate: async ({ candidate, review: assessment }) => {
      assert.equal(candidate.id, 'main');
      assert.equal(assessment.evaluations[0].scores.correctness, 7);
      return { text: 'corrected plan', evidence: [], usedOnlyTaskInput: true };
    } });
  assert.equal(ranked.status, 'approved');
  assert.equal(ranked.candidates.find(item => item.id === 'main').score, 90);
  assert.equal(work.results.find(item => item.role === 'main').text, 'corrected plan');
  assert.equal(calls.filter(id => id === 'main').length, 2);
  assert.equal(calls.filter(id => id === 'explorer').length, 1);
  assert.ok(events.some(event => event.operation?.name === 'model_quality_warning'));
  assert.equal(ranked.candidates.find(item => item.id === 'main').revisionHistory[0].score, 70);
});

test('a failed revision keeps the original honest score and does not block other qualified candidates', async () => {
  let revisions = 0;
  const ranked = await team.scoreIndependentCandidates({ work: { status: 'complete', results: [{ role: 'main', text: 'weak' }, { role: 'explorer', text: 'good' }] },
    preferredRole: 'main', reviseCandidate: async () => { revisions++; throw Error('revision unavailable'); },
    runModel: async ({ proposalId }) => JSON.stringify({ evaluations: [{ proposalId, scores: rating(proposalId === 'main' ? 6 : 9), critique: 'evidence gap' }] }) });
  assert.equal(revisions, 1);
  assert.equal(ranked.status, 'approved');
  assert.equal(ranked.candidates.find(item => item.id === 'main').score, 60);
  assert.deepEqual(ranked.approvedIds, ['explorer']);
  assert.match(ranked.candidates.find(item => item.id === 'main').revisionFailure, /unavailable/);
});

test('a revised candidate with another 70 score remains blocked and is not revised indefinitely', async () => {
  let revisions = 0;
  const ranked = await team.scoreIndependentCandidates({ work: { status: 'complete', results: [{ role: 'main', text: 'weak' }] }, preferredRole: 'main', reviewerRoles: ['advisor'],
    reviseCandidate: async () => { revisions++; return { text: 'revised but insufficient', evidence: [] }; },
    runModel: async ({ proposalId }) => JSON.stringify({ evaluations: [{ proposalId, scores: rating(7), critique: 'unresolved gap' }] }) });
  assert.equal(revisions, 1);
  assert.equal(ranked.status, 'blocked');
  assert.equal(ranked.candidates[0].score, 70);
  assert.equal(ranked.minimumScore, 90);
});

test('cancellation during a candidate revision prevents rescore and implementation', async () => {
  const controller = new AbortController();
  let scores = 0;
  await assert.rejects(team.scoreIndependentCandidates({ signal: controller.signal,
    work: { status: 'complete', results: [{ role: 'main', text: 'weak' }] }, preferredRole: 'main', reviewerRoles: ['advisor'],
    reviseCandidate: async () => { controller.abort(Error('cancelled-fixture')); return { text: 'must not be adopted' }; },
    runModel: async ({ proposalId }) => { scores++; return JSON.stringify({ evaluations: [{ proposalId, scores: rating(7), critique: 'gap' }] }); } }), /cancelled-fixture/);
  assert.equal(scores, 1);
});

test('only the targeted protocol field changes when a tested channel is saved and reopened', async t => {
  const service = await connectionFixture(t, async (_url, init) => {
    const body = JSON.parse(init.body);
    return reply(body.messages.some(item => item.role === 'tool') ? { content: '你好' } : toolReply());
  });
  const saved = await service.save({ ...settings, subagentModel: 'test-model', subagentToolProtocol: 'json', implementationMode: 'subagent', subagentRouteEnabled: true });
  const result = await service.test({ ...saved, verifyTools: true }, 'subagent');
  const updated = await service.save({ ...saved, subagentToolProtocol: result.toolProtocol });
  assert.equal(updated.toolProtocol, 'json');
  assert.equal(updated.subagentToolProtocol, 'native');
  assert.equal((await service.request(undefined, '', undefined, 'subagent')).toolProtocol, 'native');
  assert.equal((await service.get()).implementationMode, 'subagent');
});

test('a response model mismatch emits one advisory while tools and final output continue exactly once', async () => {
  const events = [];
  let writes = 0, calls = 0;
  const result = await runModelTask({ connection: { endpoint: 'http://127.0.0.1/v1/chat/completions', model: 'requested', apiKey: 'fixture-key', toolProtocol: 'native' },
    messages: [{ role: 'user', content: 'write' }], tools: [{ type: 'function', function: { name: 'write_file', parameters: { type: 'object' } } }],
    executeTool: async () => { writes++; return { ok: true }; }, emit: event => events.push(event),
    fetchImpl: async () => Response.json({ model: 'different-model', choices: [{ message: ++calls === 1
      ? { tool_calls: [{ id: 'call_write', type: 'function', function: { name: 'write_file', arguments: '{}' } }] }
      : { content: 'finished' } }] }) });
  assert.equal(result.text, 'finished');
  assert.equal(writes, 1);
  assert.equal(calls, 2);
  const warnings = events.filter(event => event.operation?.name === 'model_quality_warning');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].operation.detail, /继续|不中断/);
  assert.doesNotMatch(JSON.stringify(warnings), /fixture-key/);
});
