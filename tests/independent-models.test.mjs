import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
const require = createRequire(import.meta.url);
const api = require('../electron/model-team.cjs');
const models = ['main', 'explorer', 'advisor'].map(role => ({ role, model: role + '-fixture' }));
const messages = () => [{ role: 'system', content: '保留系统约束' }, { role: 'user', content: '历史纠正及附件资料' }, { role: 'user', content: '独立完成当前任务' }];
const run = options => { assert.equal(typeof api.runIndependentModels, 'function', 'Independent equal-model workflow is required'); return api.runIndependentModels(options); };

test('independent work starts all three models before any finishes and isolates their histories', async () => {
  const input = messages(), original = structuredClone(input), started = [];
  let release; const barrier = new Promise(resolve => { release = resolve; });
  const result = await run({ models, messages: input, runModel: async ({ model, messages: own }) => {
    started.push(model.role); assert.equal(own.at(-1).content, input.at(-1).content);
    assert.equal(own[2].content, '历史纠正及附件资料');
    assert.ok(!JSON.stringify(own).includes('other-model-output'));
    own[2].content = 'other-model-output'; if (started.length === 3) release(); await barrier;
    return { text: model.role + ' 独立结果', evidence: [{ tool: 'read_file', path: 'src/main.js', hash: 'a'.repeat(64), ok: true }] };
  } });
  assert.deepEqual(started, ['main', 'explorer', 'advisor']); assert.deepEqual(input, original);
  assert.equal(result.status, 'complete'); assert.equal(result.results.length, 3); assert.equal(result.failures.length, 0);
  assert.ok(result.results.every(item => item.evidence[0].path === 'src/main.js'));
});

test('one unavailable service keeps the other independent results and never enters cross review', async () => {
  const events = [], calls = [];
  const result = await run({ models, messages: messages(), secrets: ['fixture-secret'], emit: event => events.push(event), runModel: async ({ model, stage }) => {
    calls.push({ role: model.role, stage }); if (model.role === 'advisor') throw Error('HTTP403 fixture-secret'); return model.role + ' useful content';
  } });
  assert.equal(result.status, 'partial'); assert.deepEqual(result.results.map(item => item.role), ['main', 'explorer']);
  assert.equal(calls.length, 3); assert.ok(calls.every(item => item.stage === 'independent'));
  assert.ok(!JSON.stringify(result).includes('fixture-secret'));
  assert.equal(events.at(-1).operation.status, 'succeeded'); assert.match(events.at(-1).operation.detail, /2/);
});

test('an HTTP 524 candidate is not retried while a sole surviving candidate proceeds without a judge', async () => {
  const calls = [];
  const result = await run({ models: models.slice(0, 2), messages: messages(), attemptLimit: 3, runModel: async ({ model, attempt }) => {
    calls.push([model.role, attempt]);
    if (model.role === 'main') throw Object.assign(Error('上游响应超时（HTTP 524）'), { httpStatus: 524, retryable: true });
    return 'Independent fixture result';
  } });
  assert.deepEqual(calls, [['main', 1], ['explorer', 1]]);
  assert.equal(result.status, 'partial');
  assert.equal(result.failures[0].attempts, 1);
  assert.equal(result.failures[0].retryable, true);
  const ranking = await api.scoreIndependentCandidates({ work: result, preferredRole: 'main' });
  assert.equal(ranking.scoring, 'single');
  assert.equal(ranking.status, 'approved');
  assert.equal(ranking.candidates[0].score, null);
  await assert.rejects(api.scoreIndependentCandidates({ work: result, preferredRole: 'main', reviewerRoles: ['advisor'] }), /模型1.*HTTP 524/);
});

test('missing connections and empty responses are honest failures without invented results', async () => {
  const result = await run({ models, messages: messages(), runModel: async ({ model }) => { if (model.role !== 'explorer') throw Error('fetch failed'); return { text: '  ' }; } });
  assert.equal(result.status, 'unavailable'); assert.deepEqual(result.results, []); assert.equal(result.failures.length, 3);
});

test('a lane timeout stops only that lane and retains completed peers', async () => {
  let stopped = false;
  const result = await run({ models, messages: messages(), timeoutMs: 25, runModel: async ({ model, signal }) => {
    if (model.role !== 'main') return model.role + ' result';
    await new Promise((resolve, reject) => signal.addEventListener('abort', () => { stopped = true; reject(signal.reason); }, { once: true }));
  } });
  assert.equal(stopped, true); assert.equal(result.status, 'partial'); assert.equal(result.results.length, 2);
});

test('user cancellation cancels every in-flight independent lane and prevents synthesis', async () => {
  const controller = new AbortController(); let started = 0, stopped = 0;
  const pending = run({ models, messages: messages(), signal: controller.signal, runModel: async ({ signal }) => {
    started++; if (started === 3) queueMicrotask(() => controller.abort(Error('user stop')));
    await new Promise((resolve, reject) => signal.addEventListener('abort', () => { stopped++; reject(signal.reason); }, { once: true }));
  } });
  await assert.rejects(pending, /停止|user stop/); assert.equal(stopped, 3);
});

test('continuation reuses completed lanes and runs only unfinished lanes', async () => {
  const controller = new AbortController(), completed = [], firstCalls = [];
  const pending = run({ models, messages: messages(), signal: controller.signal, onResult: item => { completed.push(item); controller.abort(Error('user stop')); }, runModel: async ({ model, signal }) => {
    firstCalls.push(model.role);
    if (model.role === 'main') return 'main completed';
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  } });
  await assert.rejects(pending, /停止|user stop/);
  assert.deepEqual(completed.map(item => item.role), ['main']);
  const resumedCalls = [];
  const resumed = await run({ models, messages: messages(), previousResults: completed, runModel: async ({ model }) => {
    resumedCalls.push(model.role); return model.role + ' completed';
  } });
  assert.equal(resumed.status, 'complete');
  assert.deepEqual(resumedCalls, ['explorer', 'advisor']);
  assert.equal(resumed.results[0].text, 'main completed');
});

test('scoring timeout preserves finished reviews for continuation', async () => {
  const work = { status: 'complete', results: models.map(model => ({ role: model.role, model: model.model, text: model.role + ' plan', evidence: [] })) };
  const completed = [], calls = [];
  const review = role => JSON.stringify({ evaluations: [{ proposalId: role, scores: { correctness: 10, consistency: 10, evidence: 10, constraints: 10, verifiability: 10, risk: 10 }, critique: 'fixture evidence' }] });
  const first = await api.scoreIndependentCandidates({ work, task: 'implement', preferredRole: 'main', timeoutMs: 25,
    onReview: item => completed.push(item), runModel: async ({ role, proposalId, signal }) => {
      calls.push(role);
      if (role === 'advisor') return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      return review(proposalId);
    } });
  assert.deepEqual(calls, ['explorer', 'advisor', 'main']);
  assert.equal(first.scoringFailures.length, 1);
  assert.deepEqual(completed.map(item => item.reviewer), ['explorer', 'main']);
  const resumedCalls = [];
  const second = await api.scoreIndependentCandidates({ work, task: 'implement', preferredRole: 'main', previousReviews: completed,
    runModel: async ({ role, proposalId }) => { resumedCalls.push(role); return review(proposalId); } });
  assert.deepEqual(resumedCalls, ['advisor']);
  assert.equal(second.status, 'approved');
  assert.equal(second.scoringFailures.length, 0);
});

test('cached file evidence is reused only while its current hash matches', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'scodex-review-evidence-'));
  try {
    const file = path.join(root, 'source.js');
    await writeFile(file, 'first');
    const result = { role: 'main', model: 'main-fixture', text: 'plan', evidence: [
      { tool: 'read_file', path: 'source.js', hash: crypto.createHash('sha256').update('first').digest('hex'), ok: true },
    ] };
    assert.equal(await api.validIndependentResultEvidence(root, result), true);
    assert.equal(await api.validIndependentResultEvidence(root, { ...result, evidence: [] }), false);
    await writeFile(file, 'changed');
    assert.equal(await api.validIndependentResultEvidence(root, result), false);
    assert.equal(await api.validIndependentResultEvidence(root, { ...result, evidence: [{ tool: 'search_text', path: '', ok: true }] }), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('independent tools allow evidence collection and exclude shared mutations or delegation', () => {
  assert.equal(typeof api.independentModelTools, 'function');
  const names = ['read_file', 'search_text', 'list_directory', 'skill_read', 'write_file', 'run_command', 'subagent_start', 'task_send', 'update_plan'];
  const tools = names.map(name => ({ type: 'function', function: { name } }));
  assert.deepEqual(api.independentModelTools(tools).map(item => item.function.name), names.slice(0, 4));
  assert.equal(api.independentOperationTitle('mode6', { name: 'read_file' }), '模型6 · 读取文件');
  assert.equal(api.independentOperationTitle('mode4', { name: 'read_file', title: '已读取文件' }), '模型4 · 已读取文件');
});

test('synthesis preserves the selected single writer and never silently falls back', () => {
  const results = [{ role: 'mode4', text: '独立方案D：错误边界', evidence: [] }, { role: 'mode5', text: '独立方案E：验证方法', evidence: [] }];
  const work = { status: 'partial', results, failures: [{ role: 'main', reason: 'fetch failed' }] };
  assert.throws(() => api.prepareIndependentSynthesis(work, 'main'), /唯一实施者/);
  const merged = api.prepareIndependentSynthesis(work, 'mode4', { baseId: 'mode5' });
  assert.equal(merged.role, 'mode4');
  assert.match(merged.instruction, /原方案|归属/);
  assert.ok(merged.message.content.includes(results[1].text));
});


test('an assigned judge without a candidate scores each proposal separately', async () => {
  const work = { status: 'complete', results: [
    { role: 'main', model: 'candidate-a', text: 'first proposal' },
    { role: 'explorer', model: 'candidate-b', text: 'second proposal' },
  ] };
  const results = [];
  const ranking = await api.scoreIndependentCandidates({ work, task: 'implement', preferredRole: 'main', reviewerRoles: ['advisor'],
    emit: event => results.push(event.operation),
    runModel: async ({ role, proposalId, messages }) => {
      assert.equal(role, 'advisor');
      assert.match(messages[1].content, proposalId === 'main' ? /first proposal/ : /second proposal/);
      if (proposalId === 'explorer') throw Error('fixture scoring failure');
      return JSON.stringify({ evaluations: [{ proposalId, scores: { correctness: 9, consistency: 10, evidence: 8, constraints: 10, verifiability: 9, risk: 10 }, critique: 'fixture evidence' }] });
    } });
  assert.equal(ranking.status, 'approved');
  assert.equal(ranking.candidates[0].reviews[0].reviewer, 'advisor');
  assert.equal(ranking.candidates[0].score, 92.5);
  assert.equal(ranking.candidates[1].text, 'second proposal');
  assert.equal(ranking.candidates[1].score, null);
  assert.equal(ranking.scoringFailures[0].proposalId, 'explorer');
  const scoreActivity = JSON.parse(results.find(operation => operation.name === 'candidate_scores' && operation.output).output);
  assert.equal(scoreActivity.candidates[0].text, undefined);
});
