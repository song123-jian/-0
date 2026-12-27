import test from 'node:test';
import assert from 'node:assert/strict';
import { draftFor, project, modes, modeField } from '../src/lib/model-center.js';
import { startSetup, prepareSetup, defaultChoice, checkIdentity, repairableError, tryAndSave } from '../src/lib/model-setup.js';
import { resolveChatModel } from '../src/lib/model-list.js';
import modelConnection from '../electron/model-connection.cjs';

function current() {
  const state = draftFor({ ...modelConnection.normalizeConnection({
    ...modelConnection.DEFAULT_CONNECTION, baseUrl: 'https://service.example/v1', model: 'daily', models: ['daily', 'extra'],
    subagentModel: 'code', subagentRouteEnabled: true, subagentModels: ['code'], subagentApiProtocol: 'responses',
    subagentContextWindowTokens: 196608 }), revision: 41, availableCredentialModes: ['main', 'subagent'] });
  return project(state, state);
}

test('display and send resolve the same model, defaults are immediate and single-purpose', () => {
  const saved = current(), before = structuredClone(saved);
  const next = defaultChoice(saved, 'subagent');
  assert.deepEqual(saved, before);
  assert.deepEqual(next.directory.routes, { current: 'subagent' });
  assert.equal(next.directory.defaultMode, 'subagent');
  assert.equal(next.subagentContextWindowTokens, 196608);
  assert.equal(checkIdentity(saved, 'subagent'), checkIdentity(next, 'subagent'));
  assert.throws(() => defaultChoice(saved, 'mode6'), /密钥/);
  const state = { connection: next };
  assert.deepEqual(resolveChatModel(state, { messages: [] }), { mode: 'subagent', model: 'code', error: '', automatic: false });
  const manual = { modelMode: 'main', model: 'extra', modelSelection: 'manual', modelSelections: { main: 'daily' } };
  assert.equal(resolveChatModel(state, manual).model, 'extra');
  assert.equal(resolveChatModel(state, manual, { preserve: true, chat: {} }).model, 'extra');
});

test('new account takes an empty position, keeps other accounts and can use a manual ID', () => {
  const saved = current(), before = structuredClone(saved);
  const form = startSetup(saved);
  form.service.baseUrl = saved.baseUrl;
  form.model = 'manual-id';
  form.key = 'example';
  const next = prepareSetup(saved, form);
  assert.equal(form.mode, 'advisor');
  assert.equal(next.advisorModel, 'manual-id');
  assert.deepEqual(next.advisorModels, ['manual-id']);
  assert.equal(next.advisorRouteEnabled, true);
  assert.notEqual(next.directory.bindings.main, next.directory.bindings.advisor);
  assert.equal(next.directory.defaultMode, 'main');
  assert.equal(next.subagentApiProtocol, 'responses');
  assert.deepEqual(saved, before);
  assert.equal(next.directory.services.at(-1).name, 'service.example');
  for (const { id } of modes) saved[modeField(id, 'model')] = 'in-use';
  const full = startSetup(saved);
  assert.equal(full.mode, '');
  full.service.baseUrl = saved.baseUrl;
  assert.throws(() => prepareSetup(saved, full), /明确选择/);
});

test('repair is scoped to the failing account and never sends an old key to an edited address', () => {
  const saved = current();
  const form = startSetup(saved, { mode: 'subagent', serviceId: saved.directory.bindings.subagent, model: 'code' });
  assert.equal(form.model, 'code');
  assert.equal(form.protocol, 'responses');
  assert.equal(form.key, '');
  const input = prepareSetup(saved, form);
  assert.deepEqual(input.serviceKeys, {});
  assert.equal(input.modelChannel, 'subagent');
  form.service.baseUrl += '/new-path';
  assert.throws(() => prepareSetup(saved, form), /密钥/);
  form.key = 'new-key';
  const changed = prepareSetup(saved, form);
  assert.notEqual(checkIdentity(changed, 'subagent'), checkIdentity(saved, 'subagent'));
  assert.equal(checkIdentity(changed, 'main'), checkIdentity(saved, 'main'));
});

test('repair preserves a configured default when a chat is using another model from the same account', async () => {
  const saved = current();
  const mode = 'main';
  const form = startSetup(saved, { serviceId: saved.directory.bindings.main, mode, model: 'extra', error: 'HTTP 401' });
  const input = prepareSetup(saved, form);
  assert.equal(input.model, 'daily');
  assert.equal(input.trialModel, 'extra');
  const result = await tryAndSave({
    testModelConnection: async trial => ({ status: 'succeeded', model: trial.trialModel, reply: 'ok' }),
    saveModelConnection: async config => { assert.equal(config.model, 'daily'); return saved; },
    getModelConnection: async () => saved,
  }, input, () => true);
  assert.equal(result.model, 'extra');
  assert.equal(result.verified.model, 'daily');
});

test('repair targets a failed account after history is reopened, without offering repair for other errors', async () => {
  const { default: { normalizeLibrary } } = await import('../electron/conversations.cjs');
  const failure = { role: 'assistant', error: '模型请求失败（HTTP 401）', content: '', modelServiceId: 'svc-isolated-a' };
  const message = normalizeLibrary([failure]).conversations[0].messages[0];
  assert.equal(message.modelServiceId, failure.modelServiceId);
  assert.equal(repairableError(message), true);
  assert.equal(repairableError({ ...message, error: '文件不存在' }), false);
  assert.equal(repairableError({ ...message, cancelled: true }), false);
  assert.equal(normalizeLibrary([{ ...failure, modelServiceId: 'invalid id' }]).conversations[0].messages[0].modelServiceId, undefined);
});

test('repair handles confirmed configuration failures and leaves temporary or unknown service errors for continuation', () => {
  const message = { role: 'assistant', error: '模型请求失败（HTTP 502）', resumable: true };
  const withStage = failureStage => ({ ...message, turnExecution: { usage: { failure: { failureStage } } } });
  for (const stage of ['credentials', 'endpoint', 'proxy', 'connection', 'response-format']) assert.equal(repairableError(withStage(stage)), true, stage);
  for (const stage of ['unknown-delivery', 'response-service', 'quota', 'rate-limit', 'stream-interrupted']) assert.equal(repairableError(withStage(stage)), false, stage);
  assert.equal(repairableError(message), false);
});

test('setting a previously disabled connection as default re-enables it and resets rejected effort only on request', () => {
  const saved = current();
  saved.subagentReasoningEffort = 'high';
  saved.subagentRouteEnabled = false;
  const form = startSetup(saved, { serviceId: saved.directory.bindings.subagent, mode: 'subagent' });
  const untouched = prepareSetup(saved, form);
  assert.equal(untouched.subagentRouteEnabled, false);
  assert.equal(untouched.subagentReasoningEffort, 'high');
  const restored = prepareSetup(saved, { ...form, resetEffort: true, makeDefault: true });
  assert.equal(restored.directory.defaultMode, 'subagent');
  assert.equal(restored.subagentRouteEnabled, true);
  assert.equal(restored.subagentReasoningEffort, '');
  assert.equal(saved.subagentReasoningEffort, 'high');
});

test('a delayed trial cannot commit after closing, malformed results and revision conflicts never report success', async () => {
  const saved = current();
  const input = prepareSetup(saved, startSetup(saved, { serviceId: saved.directory.bindings.main }));
  let saves = 0;
  const api = { testModelConnection: async () => ({ status: 'succeeded', model: 'daily', reply: 'ok' }),
    saveModelConnection: async () => { saves++; return { revision: 42 }; }, getModelConnection: async () => ({ revision: 43 }) };
  assert.equal(await tryAndSave(api, input, () => false), null);
  await assert.rejects(tryAndSave({ ...api, testModelConnection: async () => ({ status: 'succeeded' }) }, input, () => true), /有效回复/);
  assert.equal(saves, 0);
  await assert.rejects(tryAndSave(api, input, () => true), /重新载入/);
  assert.equal(saves, 1);
});
