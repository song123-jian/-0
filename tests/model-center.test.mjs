import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import connection from '../electron/model-connection.cjs';
import modelDirectory from '../electron/model-directory.cjs';
import { discoveryPayload, draftFor, project, preview, modes, exportSettings, importSettings, estimatedCost, restoreParameters } from '../src/lib/model-center.js';
import { prepareSetup, startSetup, tryAndSave } from '../src/lib/model-setup.js';
import { preferredModelMode } from '../src/lib/model-list.js';
const { createModelConnection, DEFAULT_CONNECTION } = connection;
const { normalizeDirectory, legacyDirectory } = modelDirectory;
const encryption = { isEncryptionAvailable: () => true, encryptString: text => Buffer.from('controlled:' + text),
  decryptString: bytes => bytes.toString().slice(11) };
async function fixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-model-center-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'model-connection.json');
  return { file, service: createModelConnection(file, { encryption, ...options }) };
}
const legacy = { ...DEFAULT_CONNECTION, baseUrl: 'https://service.example/v1', model: 'chat-a', models: ['chat-a'],
  apiKey: 'fixture-a', subagentModel: 'chat-b', subagentModels: ['chat-b'], subagentApiKey: 'fixture-b', subagentRouteEnabled: true,
  mode4Model: 'code-a', mode4CredentialMode: 'subagent', mode4RouteEnabled: true };

test('a greeting verifies the exact replacement without a catalog and never commits a failed trial', async t => {
  let accept = false;
  const { service, file } = await fixture(t, { fetchImpl: async (url, options) => {
    assert.match(url, /chat\/completions$/);
    assert.equal(options.headers.Authorization || options.headers.authorization, 'Bearer trial-b');
    return accept ? Response.json({ choices: [{ message: { content: '你好' }, finish_reason: 'stop' }] }) : new Response('', { status: 401 });
  } });
  const base = draftFor(await service.save(legacy));
  const saved = await service.save(project(base, base));
  const trial = { ...saved, verifyForSave: true, serviceKeys: { 'legacy-subagent': 'trial-b' } };
  await assert.rejects(service.test(trial, 'subagent'), /401/);
  assert.equal((await service.get()).revision, saved.revision);
  assert.equal((await service.request('', '', '', 'subagent')).apiKey, 'fixture-b');
  accept = true;
  const verify = async () => ({ ...trial, serviceVerificationTokens: {
    'legacy-subagent': (await service.test(trial, 'subagent')).verificationToken,
  } });
  await assert.rejects(service.save({ ...await verify(), subagentModel: 'other' }), /验证/);
  const result = await service.save(await verify());
  assert.equal(result.revision, saved.revision + 1);
  const reopened = createModelConnection(file, { encryption });
  assert.equal((await reopened.request('', '', '', 'subagent')).apiKey, 'trial-b');
  assert.equal((await reopened.request('', '', '', 'main')).apiKey, 'fixture-a');
  assert.doesNotMatch(await fs.readFile(file, 'utf8'), /trial-b|verificationToken/);
});

test('a rejected effort aborts a save trial immediately without issuing a second paid sample', async t => {
  let requests = 0;
  const { service } = await fixture(t, { fetchImpl: async () => {
    requests++;
    return Response.json({ error: { message: 'unsupported reasoning_effort high' } }, { status: 400 });
  } });
  const base = draftFor(await service.save({ ...legacy, reasoningEffort: 'high' }));
  const saved = await service.save(project(base, base));
  await assert.rejects(service.test({ ...saved, verifyForSave: true }, 'main'), /推理强度/);
  assert.equal(requests, 1);
  assert.equal((await service.get()).revision, saved.revision);
});

test('repair verifies an alternate chat ID, keeps the home model, and rejects a different ID at commit', async t => {
  const { service } = await fixture(t, { fetchImpl: async (_, options) => {
    assert.equal(JSON.parse(options.body).model, 'alternate');
    return Response.json({ choices: [{ message: { content: '你好' }, finish_reason: 'stop' }] });
  } });
  const base = draftFor(await service.save({ ...legacy, models: ['chat-a', 'alternate', 'different'] }));
  const saved = await service.save(project(base, base));
  const form = startSetup(saved, { serviceId: saved.directory.bindings.main, mode: 'main', model: 'alternate', error: 'HTTP 401' });
  form.key = 'new-fixture';
  const input = prepareSetup(saved, form);
  const result = await service.test({ ...input, verifyForSave: true }, 'main');
  assert.equal(result.model, 'alternate');
  const tokens = { 'legacy-main': result.verificationToken };
  await assert.rejects(service.save({ ...input, serviceVerificationTokens: tokens, trialModel: 'different' }), /验证/);
  assert.equal((await service.get()).revision, saved.revision);
  const accepted = await tryAndSave({ testModelConnection: value => service.test(value, 'main'),
    saveModelConnection: value => service.save(value), getModelConnection: () => service.get() }, input, () => true);
  assert.equal(accepted.verified.model, 'chat-a');
  assert.equal((await service.request('', '', 'alternate', 'main')).apiKey, 'new-fixture');
});

test('a missing legacy configuration with a preset and no key can onboard without activating the preset', async t => {
  const { service } = await fixture(t, { fetchImpl: async url => {
    assert.equal(url, 'https://service.example/v1/chat/completions');
    return Response.json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
  } });
  const current = draftFor(await service.get());
  assert.equal(current.revision, 0);
  assert.equal(current.hasCredential, false);
  const form = startSetup(current);
  form.service.baseUrl = 'https://service.example/v1';
  form.model = 'first';
  form.key = 'fixture';
  const candidate = prepareSetup(current, form);
  const result = await tryAndSave({
    testModelConnection: input => service.test(input, input.modelChannel),
    saveModelConnection: input => service.save(input), getModelConnection: () => service.get(),
  }, candidate, () => true);
  assert.equal(result.verified.model, 'first');
  assert.equal(result.verified.subagentModel, '');
  assert.equal(result.verified.directory.defaultMode, 'main');
  assert.equal(result.verified.directory.services.length, 1);
});

test('blank profiles open with six preferences, one editable service and no implicit second model', async t => {
  const { service } = await fixture(t, { blankOnMissing: true });
  const draft = draftFor(await service.get());
  assert.equal(draft.directory.services.length, 1);
  for (const { id } of modes) assert.equal(draft.directory.preferences[id].alias, '');
  assert.equal(draft.directory.services[0].baseUrl, '');
  draft.directory.services[0].baseUrl = 'https://service.example/v1';
  draft.model = 'first';
  const saved = await service.save({ ...project(draft, draft), serviceKeys: { 'legacy-main': 'sample' } });
  assert.equal(saved.subagentModel, '');
  assert.equal(saved.model, 'first');
});

test('same address accounts, shared key changes and the default model survive a fresh process', async t => {
  const { service, file } = await fixture(t, { fetchImpl: async () => Response.json({ data: [{ id: 'chat-b' }] }) });
  const draft = draftFor(await service.save(legacy));
  assert.equal(draft.directory.bindings.mode4, 'legacy-subagent');
  draft.directory.defaultMode = 'subagent';
  const saved = await service.save(project(draft, draft));
  assert.equal((await service.request()).apiKey, 'fixture-b');
  const replacement = { ...saved, modelChannel: 'subagent', serviceKeys: { 'legacy-subagent': 'fixture-next' } };
  const verification = await service.models(replacement, 'subagent');
  const next = await service.save({ ...replacement, serviceVerificationTokens: { 'legacy-subagent': verification.verificationToken } });
  assert.notEqual(next.serviceRevisions['legacy-subagent'], saved.serviceRevisions['legacy-subagent']);
  const reopened = createModelConnection(file, { encryption });
  for (const id of ['main', 'subagent', 'mode4']) {
    const request = await reopened.request(undefined, undefined, undefined, id);
    assert.equal(request.apiKey, id === 'main' ? 'fixture-a' : 'fixture-next');
  }
  assert.equal(preferredModelMode({ connection: next }, { messages: [] }), 'subagent');
  assert.equal(preferredModelMode({ connection: next }, { modelSelection: 'manual', modelMode: 'main' }), 'main');
  assert.doesNotMatch(JSON.stringify(next), /fixture-|encryptedKey/);
  assert.doesNotMatch(await fs.readFile(file, 'utf8'), /fixture-/);
});

test('a verified replacement can be saved when the selected model belongs to another service', async t => {
  const replacementKey = 'replacement-for-subagent';
  const { service } = await fixture(t, {
    fetchImpl: async () => Response.json({ data: [{ id: 'chat-b' }] }),
  });
  const initialDraft = draftFor(await service.save(legacy));
  const saved = await service.save(project(initialDraft, initialDraft));
  const draft = draftFor(saved);
  const secondary = draft.directory.services.find(item => item.id === 'legacy-subagent');
  const verificationInput = discoveryPayload(draft, { [secondary.id]: replacementKey }, 'subagent', secondary);
  const verification = await service.models(verificationInput, 'subagent');
  const next = await service.save({
    ...draft,
    modelChannel: 'main',
    serviceKeys: { [secondary.id]: replacementKey },
    serviceVerificationTokens: { [secondary.id]: verification.verificationToken },
  });

  assert.notEqual(next.serviceRevisions[secondary.id], saved.serviceRevisions[secondary.id]);
  assert.equal((await service.request(undefined, undefined, undefined, 'subagent')).apiKey, replacementKey);
});

test('a service change cannot borrow a credential from the same host at another path', async t => {
  let calls = 0;
  const { service } = await fixture(t, { fetchImpl: () => { calls++; throw Error('unexpected request'); } });
  const draft = draftFor(await service.save(legacy));
  const changed = structuredClone(draft);
  changed.directory.services[0].baseUrl = 'https://service.example/v2';
  await assert.rejects(service.models(changed), /地址/);
  await assert.rejects(service.models(project(changed, draft)), /密钥/);
  await assert.rejects(service.save(project(changed, draft)), /密钥/);
  assert.equal(calls, 0);
  assert.equal((await service.get()).baseUrl, draft.baseUrl);
});

test('model discovery validates only the target connection on a blank profile', async t => {
  const calls = [];
  const { service, file } = await fixture(t, { blankOnMissing: true, fetchImpl: async (url, { headers }) => {
    calls.push({ url, headers });
    return Response.json({ data: [{ id: 'discovered-model' }] });
  } });
  const saved = draftFor(await service.get());
  const draft = structuredClone(saved);
  const target = { id: 'svc-new', name: 'New service', baseUrl: 'https://new.example/v1', models: [] };
  draft.directory.services.push(target);
  const keys = { [target.id]: 'new-fixture-key', 'legacy-main': 'unrelated-fixture-key' };
  const input = discoveryPayload(draft, keys, 'main', target);
  assert.deepEqual((await service.models(input, input.modelChannel)).models, ['discovered-model']);
  assert.deepEqual(calls, [{ url: 'https://new.example/v1/models', headers: { authorization: 'Bearer new-fixture-key' } }]);
  assert.doesNotMatch(JSON.stringify(input), /unrelated-fixture-key/);
  assert.equal(draft.directory.bindings.main, 'legacy-main');
  await assert.rejects(service.save({ ...project(draft, saved, keys), serviceKeys: keys }), /完整的 HTTP 或 HTTPS 地址/);
  await assert.rejects(fs.access(file), { code: 'ENOENT' });
});

test('model discovery uses the selected same-address account and its protocol', async t => {
  const calls = [];
  const { service } = await fixture(t, { fetchImpl: async (url, { headers }) => {
    calls.push({ url, headers });
    return Response.json({ data: [{ id: 'same-address-model' }] });
  } });
  const draft = draftFor(await service.save(legacy));
  const account = { id: 'svc-other', name: 'Another account', baseUrl: draft.baseUrl, models: [] };
  draft.directory.services.push(account);
  const saved = await service.save({ ...project(draft, draft), serviceKeys: { [account.id]: 'other-fixture-key' } });
  const config = { ...saved, mode4ApiProtocol: 'anthropic' };
  const query = (target, keys = {}) => service.models(discoveryPayload(config, keys, 'mode4', target), 'mode4');
  await query(account);
  await query(account, { [account.id]: 'rotated-fixture-key' });
  await assert.rejects(query({ ...account, baseUrl: 'https://service.example/v2' }), /独立密钥/);
  assert.deepEqual(calls.map(call => call.headers), ['other-fixture-key', 'rotated-fixture-key'].map(key => ({
    'x-api-key': key, 'anthropic-version': '2023-06-01',
  })));
  assert.ok(calls.every(call => call.url === 'https://service.example/v1/models'));
  assert.equal((await service.get()).directory.bindings.mode4, 'legacy-subagent');
  assert.equal((await service.get()).serviceRevisions[account.id], saved.serviceRevisions[account.id]);
});

test('one revision can be saved once and unused services can be removed', async t => {
  const { service } = await fixture(t);
  const draft = draftFor(await service.save(legacy));
  draft.directory.services.push({ id: 'svc-other', name: 'Other', baseUrl: draft.baseUrl, models: [] });
  const payload = { ...project(draft, draft), serviceKeys: { 'svc-other': 'fixture-other' } };
  const results = await Promise.allSettled([service.save(payload), service.save(payload)]);
  assert.deepEqual(results.map(result => result.status), ['fulfilled', 'rejected']);
  assert.match(results[1].reason.message, /其他窗口/);
  const saved = structuredClone(await service.get());
  assert.ok(saved.serviceRevisions['svc-other']);
  saved.directory.services.pop();
  assert.equal((await service.save(saved)).serviceRevisions['svc-other'], undefined);
});

test('the saved default model also wins the default automatic route when old settings disagree', async t => {
  const { service } = await fixture(t);
  const draft = draftFor(await service.save(legacy));
  draft.architectureRoutingEnabled = true;
  draft.directory.defaultMode = 'subagent';
  draft.directory.routes = { current: 'main', 'decoder-only': 'mode4' };

  const saved = await service.save(project(draft, draft));
  assert.equal(preferredModelMode({ connection: saved }, { messages: [] }), 'subagent');
  assert.equal(preview(saved, '你好').mode, 'subagent');
  assert.equal(preview(saved, '编写 Python 脚本').mode, 'mode4');
});

test('four purposes can share models, preview follows online classification, exports exclude secrets', async t => {
  const { service } = await fixture(t);
  const draft = draftFor(await service.save(legacy));
  draft.architectureRoutingEnabled = true;
  draft.directory.routes = { current: 'main', 'app-server': 'main', 'decoder-only': 'mode4', 'encoder-decoder': 'mode4' };
  const config = await service.save(project(draft, draft));
  assert.equal(preview(config, '翻译：Hello world').mode, 'mode4');
  assert.equal(preview(config, '你好').mode, 'main');
  assert.equal(preview(config, '编写 Python 脚本').mode, 'mode4');
  const json = exportSettings({ ...config, apiKey: 'fixture', serviceKeys: { key: 'fixture' }, note: 'fixture' });
  assert.doesNotMatch(json, /fixture|apiKey|serviceRevisions|serviceKeys/);
  assert.deepEqual(importSettings(json, config).directory, config.directory);
  assert.equal(restoreParameters(config).architectureRoutingEnabled, false);
  assert.equal(estimatedCost({ model: config.model, usage: { inputTokens: 1e6, outputTokens: 100 } }), null);
  assert.equal(estimatedCost({ model: config.model, estimatedCost: 2.0003 }), 2.0003);
  assert.equal(estimatedCost({ estimatedCost: 0 }), 0);
});

test('a failed replacement-key verification preserves the saved credential and configuration revision', async t => {
  const { service, file } = await fixture(t, { fetchImpl: async (url, { headers }) => {
    assert.equal(url, 'https://service.example/v1/models');
    return headers.authorization === 'Bearer replacement-invalid'
      ? new Response('', { status: 401 })
      : Response.json({ data: [{ id: 'chat-a' }] });
  } });
  const saved = await service.save(legacy);
  const draft = draftFor(saved);
  const before = await fs.readFile(file, 'utf8');
  await assert.rejects(service.models({
    ...project(draft, draft, { 'legacy-main': 'replacement-invalid' }),
    modelChannel: 'main',
    serviceKeys: { 'legacy-main': 'replacement-invalid' },
  }), /HTTP 401/);
  await assert.rejects(service.save({
    ...project(draft, draft, { 'legacy-main': 'replacement-invalid' }),
    serviceKeys: { 'legacy-main': 'replacement-invalid' },
  }), /验证|密钥/);
  assert.equal((await service.get()).revision, saved.revision);
  assert.equal((await service.request()).apiKey, 'fixture-a');
  assert.equal(await fs.readFile(file, 'utf8'), before);
});

test('verified replacement key is bound to the account, endpoint, and API protocol', async t => {
  let observed;
  const { service } = await fixture(t, { fetchImpl: async (url, { headers }) => {
    observed = { url, headers };
    return (headers.authorization === 'Bearer replacement-valid' || headers['x-api-key'] === 'replacement-valid')
      ? Response.json({ data: [{ id: 'chat-a' }] })
      : new Response('', { status: 401 });
  } });
  const saved = await service.save(legacy);
  const draft = draftFor(saved);
  const verify = async (config, key) => {
    const input = { ...project(config, draft, { 'legacy-main': key }), modelChannel: 'main',
      serviceKeys: { 'legacy-main': key } };
    return { input, result: await service.models(input, 'main') };
  };
  const { input, result } = await verify(draft, 'replacement-valid');
  assert.ok(result.verificationToken);
  assert.equal(observed.url, 'https://service.example/v1/models');
  await assert.rejects(service.save({ ...input, serviceKeys: { 'legacy-main': 'different-key' } }), /验证|密钥/);
  const changedProtocol = structuredClone(input);
  changedProtocol.apiProtocol = 'anthropic';
  changedProtocol.serviceVerificationTokens = { 'legacy-main': result.verificationToken };
  await assert.rejects(service.save(changedProtocol), /验证|密钥/);
  const { input: verifiedProtocol, result: protocolResult } = await verify(changedProtocol, 'replacement-valid');
  assert.equal(observed.headers['x-api-key'], 'replacement-valid');
  const savedNext = await service.save({ ...verifiedProtocol,
    serviceVerificationTokens: { 'legacy-main': protocolResult.verificationToken } });
  assert.notEqual(savedNext.revision, saved.revision);
  assert.equal((await service.request()).apiKey, 'replacement-valid');
});

test('failed credential encryption leaves the old key intact and requires a fresh verification for retry', async t => {
  let failReplacementEncryption = false;
  const encryption = {
    isEncryptionAvailable: () => true,
    encryptString: value => {
      if (failReplacementEncryption && value === 'replacement-valid') throw Error('controlled encryption failure');
      return Buffer.from('controlled:' + value);
    },
    decryptString: value => value.toString().slice(11),
  };
  const { service, file } = await fixture(t, { encryption,
    fetchImpl: async () => Response.json({ data: [{ id: 'chat-a' }] }) });
  const saved = await service.save(legacy);
  const draft = draftFor(saved);
  const input = { ...project(draft, draft, { 'legacy-main': 'replacement-valid' }),
    modelChannel: 'main', serviceKeys: { 'legacy-main': 'replacement-valid' } };
  const before = await fs.readFile(file, 'utf8');
  const verification = await service.models(input, 'main');
  failReplacementEncryption = true;
  await assert.rejects(service.save({ ...input,
    serviceVerificationTokens: { 'legacy-main': verification.verificationToken } }), /controlled encryption failure/);
  assert.equal((await service.get()).revision, saved.revision);
  assert.equal((await service.request()).apiKey, 'fixture-a');
  assert.equal(await fs.readFile(file, 'utf8'), before);
  failReplacementEncryption = false;
  const retry = await service.models(input, 'main');
  await service.save({ ...input, serviceVerificationTokens: { 'legacy-main': retry.verificationToken } });
  assert.equal((await service.request()).apiKey, 'replacement-valid');
});

test('a verified replacement cannot authorize a different account on the same endpoint', async t => {
  const { service, file } = await fixture(t, {
    fetchImpl: async () => Response.json({ data: [{ id: 'chat-a' }] }),
  });
  const legacyDraft = draftFor(await service.save(legacy));
  legacyDraft.directory.services.push({ id: 'svc-same-host', name: '同地址另一个账号',
    baseUrl: legacyDraft.directory.services[0].baseUrl, models: ['chat-a'] });
  const saved = await service.save({ ...project(legacyDraft, legacyDraft),
    serviceKeys: { 'svc-same-host': 'second-account' } });
  const firstAccountKey = 'first-account-next';
  const firstVerificationInput = { ...saved, modelChannel: 'main',
    serviceKeys: { 'legacy-main': firstAccountKey } };
  const verification = await service.models(firstVerificationInput, 'main');
  const moved = draftFor(saved);
  moved.directory.bindings.main = 'svc-same-host';
  const secondAccountKey = 'second-account-next';
  const secondAccountInput = { ...project(moved, moved, { 'svc-same-host': secondAccountKey }),
    modelChannel: 'main', serviceKeys: { 'svc-same-host': secondAccountKey },
    serviceVerificationTokens: { 'svc-same-host': verification.verificationToken } };
  const before = await fs.readFile(file, 'utf8');
  await assert.rejects(service.save(secondAccountInput), /验证|密钥/);
  assert.equal((await service.get()).revision, saved.revision);
  assert.equal(await fs.readFile(file, 'utf8'), before);
});

test('service proxy settings are normalized and follow model requests without exporting credentials', async t => {
  let seen;
  const { service } = await fixture(t, { fetchImpl: async (url, options) => {
    seen = { url, proxyUrl: options.proxyUrl, proxyId: options.proxyId };
    return Response.json({ data: [{ id: 'chat-a' }] });
  } });
  const draft = draftFor(await service.save(legacy));
  draft.directory.services[0].proxyUrl = 'https://127.0.0.1:8443';
  const saved = await service.save(project(draft, draft));
  const request = await service.request();
  assert.equal(request.proxyUrl, 'https://127.0.0.1:8443');
  assert.equal(request.serviceId, 'legacy-main');
  await service.models(saved, 'main');
  assert.deepEqual(seen, { url: 'https://service.example/v1/models', proxyUrl: 'https://127.0.0.1:8443', proxyId: 'legacy-main' });
  const exported = exportSettings(saved);
  assert.match(exported, /https:\/\/127\.0\.0\.1:8443/);
  assert.doesNotMatch(exported, /fixture-a|fixture-b/);
});

test('per-service proxy addresses reject credentials and non-proxy URL content', () => {
  const directory = legacyDirectory(legacy);
  const setProxy = proxyUrl => normalizeDirectory({ ...directory, services: directory.services.map((item, index) =>
    index === 0 ? { ...item, proxyUrl } : item) }, value => value, value => value);
  assert.equal(setProxy('socks5://127.0.0.1:1080').services[0].proxyUrl, 'socks5://127.0.0.1:1080');
  assert.equal(setProxy('http://127.0.0.1:8080').services[0].proxyUrl, 'http://127.0.0.1:8080');
  assert.throws(() => setProxy('http://user:password@127.0.0.1:8080'), /无账号密码/);
  assert.throws(() => setProxy('http://127.0.0.1:8080/path'), /无账号密码/);
  assert.throws(() => setProxy('file:///tmp/proxy'), /无账号密码/);
});


test('legacy accounts also bind execution state to the effective credential and protocol across reopens', async t => {
  const { service, file } = await fixture(t);
  await service.save(legacy);
  const primary = await service.request();
  const child = await service.request('subagent');
  assert.equal(primary.serviceId, 'legacy-main');
  assert.equal(child.serviceId, 'legacy-subagent');
  assert.match(primary.accountBinding, /^[a-f0-9]{64}$/);
  assert.notEqual(primary.accountBinding, child.accountBinding);
  const reopened = createModelConnection(file, { encryption });
  assert.equal((await reopened.request()).accountBinding, primary.accountBinding);
  await reopened.save({ ...legacy, apiKey: 'fixture-a-new' });
  assert.notEqual((await reopened.request()).accountBinding, primary.accountBinding);
});

test('preview shares media and proxy exclusions with execution, and keeps continuation bindings', () => {
  const config = { ...legacy, architectureRoutingEnabled: true,
    hasCredential: true, hasMode4Credential: true, mode4BaseUrl: legacy.baseUrl,
    visionModels: { mode4: 'code-a' },
    modelArchitectures: { mode4: { model: 'code-a', baseUrl: legacy.baseUrl, type: 'decoder-only' } } };
  config.directory = legacyDirectory(config);
  config.directory.services.push({ id: 'svc-proxy', name: '代理候选', baseUrl: legacy.baseUrl, proxyUrl: 'http://127.0.0.1:33601', models: ['code-a'] });
  config.directory.bindings.mode4 = 'svc-proxy';
  const auto = { model: 'chat-a', selectedMode: 'main', modelSelection: 'auto', hasImages: true, workMode: 'plan' };
  const forecast = permission => preview(config, '请给出图片中的改造方案', { ...auto, permission });
  assert.equal(preview({ ...config, directory: undefined }, '请修改项目文件。', { modelSelection: 'auto' }).mode, 'mode4');
  assert.equal(forecast({ sandboxMode: 'workspace-write', allowLocalBinding: false }).mode, 'main');
  assert.equal(forecast({ sandboxMode: 'workspace-write', allowLocalBinding: true }).mode, 'mode4');
  assert.equal(preview(config, '请给出画面中的改造方案', {
    ...auto, hasVideo: true, permission: { allowLocalBinding: true }
  }).mode, 'main');
  const messages = [{ role: 'user', content: '请写入结果文件。', mode: 'code' }, {
    id: 'interrupted', role: 'assistant', cancelled: true, mode: 'code', turnExecution: { route: { model: 'bound', mode: 'mode5' } }
  }];
  assert.equal(preview(config, '继续', { selectedMode: 'main', messages }).model, 'bound');
});

test('a verified image result is process-local and a failed rerun revokes it', async t => {
  let colour = '红';
  const { service, file } = await fixture(t, { runConnectionTask: async () => ({ text: colour }) });
  const saved = await service.save(legacy);
  assert.deepEqual((await service.get()).visionModels, {});
  assert.equal((await service.test({ ...saved, checkVision: true }, 'main')).status, 'succeeded');
  assert.equal((await service.get()).visionModels.main, legacy.model);
  assert.deepEqual((await createModelConnection(file, { encryption }).get()).visionModels, {});
  colour = '绿';
  await assert.rejects(service.test({ ...saved, checkVision: true }, 'main'), /识别结果不符/);
  assert.deepEqual((await service.get()).visionModels, {});
});

