import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { MODEL_MODES, modeField, credentialField } = require('../electron/model-modes.cjs');
const { createModelConnection, DEFAULT_CONNECTION, normalizeConnection } = require('../electron/model-connection.cjs');
const { runIndependentModels, scoreIndependentCandidates, prepareIndependentSynthesis } = require('../electron/model-team.cjs');
const { CRITERIA } = require('../electron/model-review.cjs');
const encryption = { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: bytes => bytes.toString() };
test('all six channels save independent selection, keys, models and tool protocols and survive reopening', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-six-modes-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'connection.json'), input = { ...DEFAULT_CONNECTION, name: 'six modes', apiKey: 'fixture-main', baseUrl: 'https://main.example/v1', model: 'main-model', models: ['main-model'], advisorEnabled: false };
  for (const [i, mode] of MODEL_MODES.entries()) {
    input[modeField(mode.id, 'baseUrl')] = `https://${mode.id}.example/v1`;
    input[modeField(mode.id, 'models')] = [mode.id + '-model'];
    input[modeField(mode.id, 'model')] = mode.id + '-model';
    input[modeField(mode.id, 'independentEnabled')] = i % 2 === 0;
    input[modeField(mode.id, 'toolProtocol')] = i % 2 ? 'json' : 'native';
    input[modeField(mode.id, 'contextWindowTokens')] = 10000 * (i + 1);
    input[mode.id === 'main' ? 'apiKey' : mode.id + 'ApiKey'] = 'fixture-' + mode.id;
  }
  await createModelConnection(file, { encryption }).save(input);
  const reopened = createModelConnection(file, { encryption }), saved = await reopened.get();
  for (const [i, mode] of MODEL_MODES.entries()) {
    const connection = await reopened.request(undefined, 'high', mode.id + '-model', mode.id);
    assert.equal(connection.apiKey, 'fixture-' + mode.id);
    assert.equal(connection.endpoint, `https://${mode.id}.example/v1/chat/completions`);
    assert.equal(connection.toolProtocol, i % 2 ? 'json' : 'native');
    assert.equal(connection.contextWindowTokens, 10000 * (i + 1));
    assert.equal(saved[modeField(mode.id, 'independentEnabled')], i % 2 === 0);
    assert.equal(saved[credentialField(mode.id)], true);
    assert.ok(!JSON.stringify(saved).includes('fixture-'));
  }
  const changed = { ...saved, mode4BaseUrl: 'https://mode4.example/other' };
  await assert.rejects(reopened.save(changed), /独立 API Key/);
  assert.equal((await reopened.get()).mode4BaseUrl, saved.mode4BaseUrl);
});

test('legacy candidate preferences remain separate and explicit opt-out is not reset', () => {
  const config = normalizeConnection({ ...DEFAULT_CONNECTION, advisorEnabled: true, mode5IndependentEnabled: false });
  assert.equal(config.independentEnabled, true);
  assert.equal(config.mode4IndependentEnabled, true);
  assert.equal(config.mode5IndependentEnabled, false);
  assert.equal(config.mode5JudgeEnabled, false);
  const roles = normalizeConnection({ ...config, mode5RouteEnabled: true, mode5JudgeEnabled: true });
  assert.equal(roles.mode5IndependentEnabled, false);
  assert.equal(roles.mode5JudgeEnabled, true);
  const oldDefaults = normalizeConnection({ ...DEFAULT_CONNECTION, ...Object.fromEntries(MODEL_MODES.map(mode => [modeField(mode.id, 'independentEnabled'), false])) });
  assert.ok(MODEL_MODES.every(mode => oldDefaults[modeField(mode.id, 'independentEnabled')] === false));
  const optedOut = normalizeConnection({ ...oldDefaults, multiModelEnabled: true });
  assert.ok(MODEL_MODES.every(mode => optedOut[modeField(mode.id, 'independentEnabled')] === false));
});

test('six independent lanes cross-score candidates and preserve the chosen implementation mode', async () => {
  const models = MODEL_MODES.map(mode => ({ role: mode.role, model: mode.id + '-fixture' }));
  const work = await runIndependentModels({ models, messages: [{ role: 'system', content: 'scope' }, { role: 'user', content: 'task' }], runModel: async ({ model }) => ({ text: model.role + ' complete proposal', evidence: [] }) });
  const seen = [];
  const ranking = await scoreIndependentCandidates({ work, task: 'task', runModel: async ({ role, proposalId, messages }) => {
    seen.push({ reviewer: role, proposalId, prompt: messages[0].content });
    return JSON.stringify({ evaluations: [{ proposalId, scores: Object.fromEntries(Object.keys(CRITERIA).map(key => [key, proposalId === 'advisor' ? 8 : 10])), critique: '具体实现步骤证据' }] });
  } });
  assert.equal(ranking.eliminatedId, null);
  assert.equal(ranking.candidates.find(item => item.id === 'advisor').eligible, false);
  assert.equal(seen.length, 6);
  assert.ok(seen.every(({ reviewer, proposalId, prompt }) => reviewer !== proposalId && prompt.includes('其他模型候选')));
  assert.equal(new Set(seen.map(item => item.proposalId)).size, 6);
  assert.equal(ranking.approvedIds.length, 5);
  assert.equal(prepareIndependentSynthesis(work, 'mode6', ranking).role, 'mode6');
});

test('one effective candidate skips automatic scoring and a missing review only excludes its assigned candidate', async () => {
  const one = { status: 'partial', results: [{ role: 'main', text: 'main candidate' }], failures: [{ role: 'mode4', reason: 'unavailable' }] };
  const solo = await scoreIndependentCandidates({ work: one, task: 'task', preferredRole: 'main', runModel: () => { throw Error('must not score a single source'); } });
  assert.equal(solo.scoring, 'single');
  assert.deepEqual(solo.approvedIds, ['main']);
  assert.match(prepareIndependentSynthesis(one, 'main', solo).instruction, /无需二次确认/);
  const retainedWriter = await scoreIndependentCandidates({ work: one, task: 'task', preferredRole: 'mode4' });
  assert.equal(retainedWriter.scoring, 'single');
  assert.equal(prepareIndependentSynthesis(one, 'mode4', retainedWriter).role, 'mode4');
  const results = ['main', 'mode4', 'mode5'].map(role => ({ role, text: role }));
  let settled = false;
  const partial = await scoreIndependentCandidates({ work: { status: 'complete', results }, task: 'task', preferredRole: 'main', runModel: async ({ proposalId }) => {
    if (proposalId === 'mode4') throw Error('missing scoring response');
    if (proposalId === 'mode5') { await Promise.resolve(); settled = true; }
    return JSON.stringify({ evaluations: [{ proposalId, scores: Object.fromEntries(Object.keys(CRITERIA).map(key => [key, 10])), critique: '证据' }] });
  } });
  assert.equal(settled, true);
  assert.deepEqual(partial.approvedIds, ['main', 'mode5']);
  assert.deepEqual(partial.scoringFailures.map(({ reviewer, proposalId }) => [reviewer, proposalId]), [['mode5', 'mode4']]);
  assert.equal(partial.candidates.find(item => item.id === 'main').reviews.length, 1);
});

test('two valid modes cross-score and keep both qualified candidates', async () => {
  const results = ['main', 'mode4'].map(role => ({ role, text: role + ' candidate' }));
  const ranking = await scoreIndependentCandidates({ work: { status: 'complete', results }, task: 'task', preferredRole: 'mode4', runModel: async ({ proposalId }) =>
    JSON.stringify({ evaluations: [{ proposalId, scores: Object.fromEntries(Object.keys(CRITERIA).map(key => [key, 10])), critique: '有效依据' }] }) });
  assert.deepEqual(ranking.approvedIds, ['main', 'mode4']);
  assert.equal(prepareIndependentSynthesis({ results }, 'mode4', ranking).role, 'mode4');
});

test('scoring failures in synthesis evidence redact configured credentials', async () => {
  const results = ['main', 'mode4'].map(role => ({ role, text: role + ' candidate' }));
  const ranking = await scoreIndependentCandidates({ work: { status: 'complete', results }, task: 'task', preferredRole: 'main', secrets: ['fixture-secret'], runModel: async ({ proposalId }) => {
    if (proposalId === 'mode4') throw Error('provider rejected fixture-secret');
    return JSON.stringify({ evaluations: [{ proposalId, scores: Object.fromEntries(Object.keys(CRITERIA).map(key => [key, 10])), critique: '有效依据' }] });
  } });
  assert.ok(!JSON.stringify(ranking).includes('fixture-secret'));
  assert.deepEqual(ranking.approvedIds, ['main']);
});

test('no qualified candidate gives a read-only response path and keeps the implementation gate closed', async () => {
  const results = ['main', 'mode4'].map(role => ({ role, label: role, text: role + ' unverified advice' }));
  const context = '用户问题：请评审附件。\n附件正文：第七章验收要求。';
  const ranking = await scoreIndependentCandidates({ work: { status: 'complete', results }, task: context, preferredRole: 'main', runModel: async ({ proposalId, messages }) => {
    assert.match(messages[1].content, /附件正文：第七章验收要求/);
    return JSON.stringify({ evaluations: [{ proposalId, scores: Object.fromEntries(Object.keys(CRITERIA).map(key => [key, 6])), critique: '需要核对附件' }] });
  } });
  assert.equal(ranking.status, 'blocked');
  assert.deepEqual(ranking.approvedIds, []);
  const response = prepareIndependentSynthesis({ status: 'complete', results }, 'main', ranking);
  assert.match(response.instruction, /禁止实施、写入/);
  assert.match(response.instruction, /回应用户当前问题/);
  assert.match(response.message.content, /只读候选与评分诊断/);
  const unscored = await scoreIndependentCandidates({ work: { status: 'complete', results }, task: context, preferredRole: 'main', runModel: async () => { throw Error('评分服务不可用'); } });
  assert.equal(unscored.status, 'blocked');
  assert.deepEqual(unscored.unscoredIds, ['main', 'mode4']);
});
