import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { DEFAULT_CONNECTION, normalizeAddress, normalizeConnection, createModelConnection } = require('../electron/model-connection.cjs');
const { MODEL_MODES, modeField, modeRoutingError, effectiveModelMode, independentWorkEnabled, singleModeDirectMode } = require('../electron/model-modes.cjs');
const { normalizeLibrary, createConversation } = require('../electron/conversations.cjs');
const encryption = { isEncryptionAvailable: () => true, encryptString: (text) => Buffer.from('controlled:' + text), decryptString: (bytes) => bytes.toString().slice(11) };
async function fixture(t, options = {}) { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-model-unit-')); t.after(() => fs.rm(root, { recursive: true, force: true })); const file = path.join(root, 'model-connection.json'); return { file, service: createModelConnection(file, { encryption, ...options }) }; }

test('explicit chat modes select each complete service profile without changing automatic role calls', async (t) => {
  const { file, service } = await fixture(t);
  await service.save({ ...DEFAULT_CONNECTION,
    baseUrl: 'https://main.example/v1', apiKey: 'main-fixture', models: ['m1', 'm2'], model: 'm1', toolProtocol: 'native', contextWindowTokens: 100000,
    subagentBaseUrl: 'https://child.example/v1', subagentApiKey: 'child-fixture', subagentModels: ['c1', 'c2'], subagentModel: 'c1', subagentToolProtocol: 'json', subagentReasoningEffort: 'low', subagentContextWindowTokens: 200000,
    advisorBaseUrl: 'https://advisor.example/v1', advisorApiKey: 'advisor-fixture', advisorModels: ['a1', 'a2'], advisorModel: 'a1', advisorToolProtocol: 'native', advisorReasoningEffort: 'high', advisorContextWindowTokens: 300000, advisorEnabled: false,
  });
  const reopened = createModelConnection(file, { encryption });
  for (const [mode, host, key, model, protocol, capacity] of [
    ['main', 'main', 'main-fixture', 'm2', 'native', 100000],
    ['subagent', 'child', 'child-fixture', 'c2', 'json', 200000],
    ['advisor', 'advisor', 'advisor-fixture', 'a2', 'native', 300000],
  ]) {
    const request = await reopened.request('revision', 'max', model, mode);
    assert.equal(request.endpoint, `https://${host}.example/v1/chat/completions`);
    assert.equal(request.apiKey, key);
    assert.equal(request.model, model);
    assert.equal(request.toolProtocol, protocol);
    assert.equal(request.contextWindowTokens, capacity);
    assert.equal(request.reasoning_effort, 'max');
  }
  assert.equal((await reopened.get()).advisorEnabled, false);
  const automatic = await reopened.request('subagent', 'ultra', 'c2');
  assert.equal(automatic.model, 'c1');
  assert.equal(automatic.reasoning_effort, 'low');
  await assert.rejects(reopened.request('advisor'), /尚未配置或启用/);
  await assert.rejects(reopened.request(undefined, 'max', 'm1', 'subagent'), /配置列表/);
  await assert.rejects(reopened.request(undefined, 'max', 'c1', 'advisor'), /配置列表/);
  await assert.rejects(reopened.request(undefined, 'max', 'a1', 'main'), /配置列表/);
  await assert.rejects(reopened.request(undefined, 'max', 'm1', 'unknown'), /执行模型无效/);
  await assert.rejects(reopened.request(undefined, 'invalid', 'c1', 'subagent'), /推理强度无效/);
});

const routes = (...active) => Object.fromEntries(MODEL_MODES.map(mode => [modeField(mode.id, 'routeEnabled'), active.includes(mode.id)]));

test('exactly one enabled route is direct; additional routes require explicit multi-model opt-in', () => {
  for (const mode of MODEL_MODES) {
    const config = routes(mode.id);
    assert.equal(singleModeDirectMode(config), mode.id);
    assert.equal(effectiveModelMode(config, 'main'), mode.id);
    assert.equal(modeRoutingError(config, mode.id), '');
    assert.match(modeRoutingError(config, MODEL_MODES.find(item => item.id !== mode.id).id), /路由已停用/);
    assert.equal(independentWorkEnabled(config, { modelMode: mode.id, toolsEnabled: true }), false);
  }
  const multi = routes('main', 'subagent');
  assert.equal(singleModeDirectMode(multi), '');
  assert.equal(independentWorkEnabled(multi, { modelMode: 'main', toolsEnabled: true }), false);
  assert.equal(independentWorkEnabled({ ...multi, multiModelEnabled: true }, { modelMode: 'main', toolsEnabled: true }), true);
  assert.equal(modeRoutingError(multi, 'subagent'), '');
});

test('route migration preserves configured legacy modes and converts legacy direct selection to one route', () => {
  const legacy = { ...DEFAULT_CONNECTION, model: 'main-model', subagentModel: 'child-model', advisorModel: 'advisor-model', advisorEnabled: false, mode4Model: 'four-model' };
  for (const mode of MODEL_MODES) delete legacy[modeField(mode.id, 'routeEnabled')];
  delete legacy.singleModeDirectEnabled;
  delete legacy.singleModeDirectMode;
  const migrated = normalizeConnection(legacy);
  assert.deepEqual(MODEL_MODES.filter(mode => migrated[modeField(mode.id, 'routeEnabled')]).map(mode => mode.id), ['main', 'subagent', 'advisor', 'mode4']);
  assert.equal(migrated.advisorModel, 'advisor-model');

  legacy.singleModeDirectEnabled = true;
  legacy.singleModeDirectMode = 'advisor';
  const migratedDirect = normalizeConnection(legacy);
  assert.deepEqual(MODEL_MODES.filter(mode => migratedDirect[modeField(mode.id, 'routeEnabled')]).map(mode => mode.id), ['advisor']);
  assert.equal('singleModeDirectEnabled' in migratedDirect, false);
});

test('route flags persist, reject disabled requests, and cannot disable every route', async (t) => {
  const { file, service } = await fixture(t);
  const onlyMain = { ...DEFAULT_CONNECTION, apiKey: 'route-fixture-key', ...routes('main') };
  await service.save(onlyMain);
  const reopened = createModelConnection(file, { encryption });
  assert.equal((await reopened.get()).subagentRouteEnabled, false);
  assert.equal((await reopened.get()).advisorRouteEnabled, false);
  assert.equal((await reopened.request(undefined, '', DEFAULT_CONNECTION.model, 'main')).model, DEFAULT_CONNECTION.model);
  await assert.rejects(reopened.request(undefined, '', '', 'subagent'), /路由已停用/);
  await assert.rejects(reopened.request('subagent'), /路由已停用/);

  const onlySubagent = { ...await reopened.get(), ...routes('subagent') };
  await reopened.save(onlySubagent);
  assert.equal((await reopened.get()).routeEnabled, false);
  assert.equal((await reopened.request(undefined, '', '', 'subagent')).model, DEFAULT_CONNECTION.model);
  await assert.rejects(reopened.request('subagent'), /不允许子模型委派/);
  await assert.rejects(reopened.save({ ...await reopened.get(), ...routes() }), /至少启用一个/);
  assert.equal(singleModeDirectMode(await createModelConnection(file, { encryption }).get()), 'subagent');
});

test('a sole independently configured mode needs no mode-one model or credential', async (t) => {
  for (const { id } of MODEL_MODES.slice(1)) {
    const { service } = await fixture(t, { blankOnMissing: true });
    const result = await service.save({ ...await service.get(), ...routes(id), [modeField(id, 'baseUrl')]: 'https://sole.example/v1',
      [modeField(id, 'model')]: id + '-fixture', [id + 'ApiKey']: 'sole-fixture-key' });
    assert.equal(result.hasCredential, false);
    const request = await service.request();
    assert.equal(request.model, id + '-fixture');
    assert.equal(request.endpoint, 'https://sole.example/v1/chat/completions');
    await assert.rejects(service.request(undefined, '', '', 'main'), /路由已停用/);
  }
});

test('chat mode three requires its own credential for a separate service even without team collaboration', async (t) => {
  const { service } = await fixture(t);
  await service.save({ ...DEFAULT_CONNECTION, baseUrl: 'https://main.example/v1', apiKey: 'main-fixture', model: 'm1', advisorEnabled: false,
    advisorBaseUrl: 'https://advisor.example/v1', advisorModels: ['a1'], advisorModel: 'a1' });
  await assert.rejects(service.request(undefined, '', 'a1', 'advisor'), /独立 API Key/);
});

test('model output token settings are not rejected by a fixed application ceiling', () => {
  assert.equal(normalizeConnection({ ...DEFAULT_CONNECTION, maxOutputTokens: 200000 }).maxOutputTokens, 200000);
});

test('legacy six-slot Sol windows follow the model default without overriding explicit saves', async t => {
  const { file, service } = await fixture(t);
  const sol = 'gpt-6.2-sol';
  const limits = Object.fromEntries(MODEL_MODES.map(({ id }) => [modeField(id, 'contextWindowTokens'), 272_000]));
  const config = { ...DEFAULT_CONNECTION, ...limits, model: sol, models: [sol], subagentModel: sol, subagentModels: [sol],
    advisorModel: 'other', advisorModels: ['other'], apiKey: 'legacy-fixture' };
  await service.save(config);
  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  const open = () => createModelConnection(file, { encryption });
  assert.equal((await open().get()).contextWindowTokens, 272_000, 'new explicit limit');
  delete saved.config.contextWindowVersion;
  await fs.writeFile(file, JSON.stringify(saved));
  const upgraded = open();
  const current = await upgraded.get();
  assert.equal(current.contextWindowTokens, 0);
  assert.equal(current.subagentContextWindowTokens, 0);
  assert.equal(current.advisorContextWindowTokens, 272_000);
  assert.equal((await upgraded.request('revision', 'max', sol, 'main')).contextWindowTokens, 0);
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), saved, 'reading never rewrites the profile');
  await upgraded.save({ ...current, ...limits });
  assert.equal((await open().get()).contextWindowTokens, 272_000, 'deliberate reset after migration');
  saved.config.subagentContextWindowTokens = 64_000;
  await fs.writeFile(file, JSON.stringify(saved));
  const custom = await open().get();
  assert.equal(custom.contextWindowTokens, 272_000);
  assert.equal(custom.subagentContextWindowTokens, 64_000);
});

test('one-million-token context windows persist across all configured model roles', async t => {
  const { file, service } = await fixture(t);
  const fields = MODEL_MODES.map(({ id }) => modeField(id, 'contextWindowTokens'));
  await service.save({ ...DEFAULT_CONNECTION, apiKey: 'context-window-fixture-key', ...Object.fromEntries(fields.map(field => [field, 1_000_000])) });
  const reopened = createModelConnection(file, { encryption });
  const saved = await reopened.get();
  for (const field of fields) assert.equal(saved[field], 1_000_000, field);
  assert.doesNotMatch(await fs.readFile(file, 'utf8'), /context-window-fixture-key/);
});

test('addresses normalize root and known suffixes and reject credential or unsafe URLs', () => {
  assert.equal(normalizeAddress('https://example.com'), 'https://example.com/v1');
  assert.equal(normalizeAddress('https://example.com/api/v2/chat/completions/'), 'https://example.com/api/v2');
  assert.equal(normalizeAddress('http://127.0.0.1:1234/v1/models'), 'http://127.0.0.1:1234/v1');
  for (const address of ['http://example.com', 'file:///C:/test', 'https://a:b@example.com', 'https://example.com/?key=secret']) assert.throws(() => normalizeAddress(address));
  assert.throws(() => normalizeConnection({ ...DEFAULT_CONNECTION, name: '' }));
  assert.throws(() => normalizeConnection({ ...DEFAULT_CONNECTION, model: 'two words' }));
});

test('credentials are persisted through encryption, never returned, and isolated by origin', async (t) => {
  let legacyCalls = 0; const { file, service } = await fixture(t, { legacyKey: () => { legacyCalls++; return 'legacy-unit-key'; } });
  assert.equal((await service.get()).hasCredential, true);
  await assert.rejects(service.models({ ...DEFAULT_CONNECTION, baseUrl: 'https://another.example' }), /填写 API Key/);
  assert.equal(legacyCalls, 0);
  const saved = await service.save({ ...DEFAULT_CONNECTION, baseUrl: 'https://new.example/v1', apiKey: 'controlled-unit-key', models: ['main-test', 'child-test'], model: 'main-test', subagentModel: 'child-test', reasoningEffort: 'high', subagentReasoningEffort: 'minimal' });
  assert.equal(JSON.stringify(saved).includes('controlled-unit-key'), false);
  const bytes = await fs.readFile(file, 'utf8'); assert.equal(bytes.includes('controlled-unit-key'), false);
  const reopened = createModelConnection(file, { encryption });
  const main = await reopened.request(); assert.equal(main.apiKey, 'controlled-unit-key'); assert.equal(main.model, 'main-test'); assert.equal(main.reasoning_effort, 'high');
  const child = await reopened.request('subagent', 'ultra'); assert.equal(child.model, 'child-test'); assert.equal(child.reasoning_effort, 'minimal');
  const selected = await reopened.request(undefined, 'max', 'child-test'); assert.equal(selected.model, 'child-test'); assert.equal(selected.reasoning_effort, 'max');
  await assert.rejects(reopened.request(undefined, 'max', 'not-configured'), /已配置列表/);
  assert.equal((await reopened.request(undefined, 'low')).reasoning_effort, 'low');
  await assert.rejects(reopened.save({ ...saved, baseUrl: 'https://different.example' }), /API Key/);
  assert.equal((await reopened.get()).baseUrl, 'https://new.example/v1');
  await reopened.save({ ...saved, subagentModel: '', subagentReasoningEffort: '', reasoningEffort: '' });
  const inherited = await reopened.request('subagent'); assert.equal(inherited.model, 'main-test'); assert.equal('reasoning_effort' in inherited, false);
  assert.equal((await reopened.request(undefined, 'max', 'main-test')).reasoning_effort, 'max');
  assert.equal('reasoning_effort' in await reopened.request(undefined, '', 'main-test'), false);
});

test('same-address modes keep separate model lists through saving, reopening and requests', async (t) => {
  const { file, service } = await fixture(t);
  const config = { ...DEFAULT_CONNECTION, baseUrl: 'https://shared.example/v1', apiKey: 'controlled-unit-key',
    models: ['glm-5.3', 'glm-5.3-flash'], model: 'glm-5.3',
    subagentModels: ['grok-4.6', 'grok-4.7'], subagentModel: 'grok-4.7',
    advisorModels: ['advisor-test'], advisorModel: 'advisor-test' };
  await service.save(config);
  const reopened = createModelConnection(file, { encryption });
  const saved = await reopened.get();
  assert.deepEqual(saved.models, config.models);
  assert.deepEqual(saved.subagentModels, config.subagentModels);
  assert.deepEqual(saved.advisorModels, config.advisorModels);
  assert.equal((await reopened.request(undefined, '', 'grok-4.7', 'subagent')).model, 'grok-4.7');
  await assert.rejects(reopened.request(undefined, '', 'grok-4.7', 'main'), /配置列表/);
  const shared = await reopened.save({ ...saved, models: [...saved.models, 'grok-4.7'] });
  assert.ok(shared.models.includes('grok-4.7'), 'Explicitly configured overlapping IDs remain valid');
  await reopened.save({ ...shared, models: config.models });
  assert.deepEqual((await createModelConnection(file, { encryption }).get()).models, config.models);
  const inherited = normalizeConnection({ name: 'Inherited lists', baseUrl: config.baseUrl, model: 'glm-5.3', models: ['glm-5.3'], subagentModel: 'grok-4.7' });
  assert.deepEqual(inherited.models, ['glm-5.3']);
  assert.deepEqual(inherited.subagentModels, ['glm-5.3', 'grok-4.7']);
  assert.deepEqual(inherited.advisorModels, ['glm-5.3']);
});

test('the same model ID in separate modes never borrows another mode credential', async (t) => {
  const { file, service } = await fixture(t);
  await service.save({ ...DEFAULT_CONNECTION, baseUrl: 'https://shared.example/v1', model: 'same-model', models: ['same-model'], apiKey: 'main-key',
    subagentBaseUrl: 'https://shared.example/v1', subagentModel: 'same-model', subagentModels: ['same-model'], subagentApiKey: 'subagent-key',
    advisorBaseUrl: 'https://shared.example/v1', advisorModel: 'same-model', advisorModels: ['same-model'], advisorApiKey: 'advisor-key' });
  const reopened = createModelConnection(file, { encryption });
  assert.equal((await reopened.request(undefined, undefined, undefined, 'main')).apiKey, 'main-key');
  assert.equal((await reopened.request(undefined, undefined, undefined, 'subagent')).apiKey, 'subagent-key');
  assert.equal((await reopened.request(undefined, undefined, undefined, 'advisor')).apiKey, 'advisor-key');
});

test('main and subagent credentials route independently and never expose either credential', async (t) => {
  const { file, service } = await fixture(t);
  const saved = await service.save({ ...DEFAULT_CONNECTION,
    baseUrl: 'https://main.example/v1', apiKey: 'main-secret', model: 'main-model', models: ['main-model'],
    subagentBaseUrl: 'https://child.example/v1', subagentApiKey: 'child-secret', subagentModel: 'child-model', subagentModels: ['child-model'],
  });
  assert.equal(saved.hasCredential, true);
  assert.equal(saved.hasSubagentCredential, true);
  assert.doesNotMatch(JSON.stringify(saved), /main-secret|child-secret/);
  const bytes = await fs.readFile(file, 'utf8');
  assert.doesNotMatch(bytes, /main-secret|child-secret/);
  const reopened = createModelConnection(file, { encryption });
  const main = await reopened.request('main');
  const child = await reopened.request('subagent');
  assert.deepEqual({ endpoint: main.endpoint, model: main.model, apiKey: main.apiKey }, { endpoint: 'https://main.example/v1/chat/completions', model: 'main-model', apiKey: 'main-secret' });
  assert.deepEqual({ endpoint: child.endpoint, model: child.model, apiKey: child.apiKey }, { endpoint: 'https://child.example/v1/chat/completions', model: 'child-model', apiKey: 'child-secret' });
});

test('a different API path on the same host requires its own subagent key', async (t) => {
  const { service } = await fixture(t);
  const input = { ...DEFAULT_CONNECTION, baseUrl: 'https://provider.example/v1', apiKey: 'main-key',
    model: 'main-model', subagentBaseUrl: 'https://provider.example/child/v1',
    subagentModel: 'child-model', subagentModels: ['child-model'] };
  await assert.rejects(service.save(input), /独立密钥/);
  const saved = await service.save({ ...input, subagentApiKey: 'child-key' });
  assert.equal((await service.request('subagent')).apiKey, 'child-key');
  await assert.rejects(service.save({ ...saved, subagentBaseUrl: 'https://provider.example/other/v1' }), /独立密钥/);
  await assert.rejects(service.models({ ...saved, subagentBaseUrl: 'https://provider.example/other/v1' }, 'subagent'), /独立 API Key/);
});

test('a separate subagent service must select a model before saving', async (t) => {
  const { service } = await fixture(t);
  await assert.rejects(service.save({ ...DEFAULT_CONNECTION, baseUrl: 'https://main.example/v1', apiKey: 'main-key',
    subagentBaseUrl: 'https://child.example/v1', subagentApiKey: 'child-key', subagentModel: '', subagentModels: [] }), /请先选择子模型/);
});

test('subagent tool protocol and reasoning effort are independent of a different main model', async (t) => {
  const { file, service } = await fixture(t);
  await service.save({ ...DEFAULT_CONNECTION, baseUrl: 'https://main.example/v1', apiKey: 'main-key',
    model: 'main-model', reasoningEffort: 'high', toolProtocol: 'json',
    subagentBaseUrl: 'https://child.example/v1', subagentApiKey: 'child-key',
    subagentModels: ['child-model'], subagentModel: 'child-model', subagentReasoningEffort: '', subagentToolProtocol: 'native' });
  const reopened = createModelConnection(file, { encryption });
  const main = await reopened.request('main');
  const child = await reopened.request('subagent');
  assert.equal(main.toolProtocol, 'json');
  assert.equal(main.reasoning_effort, 'high');
  assert.equal(child.toolProtocol, 'native');
  assert.equal('reasoning_effort' in child, false);
  assert.equal((await reopened.get()).subagentToolProtocol, 'native');
});

test('subagent model discovery uses its own address and key and cannot silently lose a required key', async (t) => {
  let seen;
  const { file, service } = await fixture(t, { fetchImpl: async (url, options) => { seen = { url, authorization: options.headers.authorization }; return Response.json({ data: [{ id: 'child-model' }] }); } });
  const input = { ...DEFAULT_CONNECTION, apiKey: 'main-secret', baseUrl: 'https://main.example/v1', subagentApiKey: 'child-secret', subagentBaseUrl: 'https://child.example/v1', subagentModels: ['child-model'], subagentModel: 'child-model' };
  await service.save(input);
  const result = await service.models(input, 'subagent');
  assert.equal(result.address, 'https://child.example/v1');
  assert.deepEqual(seen, { url: 'https://child.example/v1/models', authorization: 'Bearer child-secret' });
  const reopened = createModelConnection(file, { encryption });
  await assert.rejects(reopened.save({ ...input, subagentBaseUrl: 'https://other-child.example/v1', subagentApiKey: '' }), /独立密钥/);
});

test('model list uses the configured URL, refuses redirects and handles HTTP and malformed lists', async (t) => {
  let response = new Response(JSON.stringify({ data: [{ id: 'z-model' }, { id: 'a-model' }, { id: 'z-model' }] }));
  let call; const { service } = await fixture(t, { fetchImpl: async (url, options) => { call = { url, options }; return response; } });
  const input = { ...DEFAULT_CONNECTION, baseUrl: 'https://model.example', apiKey: 'controlled-unit-key' };
  assert.deepEqual((await service.models(input)).models, ['a-model', 'z-model']);
  assert.equal(call.url, 'https://model.example/v1/models'); assert.equal(call.options.redirect, 'error');
  response = new Response('no', { status: 401 }); await assert.rejects(service.models(input), /HTTP 401/);
  response = new Response('{}'); await assert.rejects(service.models(input), /兼容模型列表/);
  response = new Response('not json'); await assert.rejects(service.models(input), /JSON/);
});

test('fetched replacement survives persistence and reopening without resurrecting old selections', async (t) => {
  const { replaceModelList } = await import('../src/lib/model-list.js');
  const models = Array.from({ length: 36 }, (_, index) => 'fetched-' + String(index + 1).padStart(2, '0'));
  const { file, service } = await fixture(t, { fetchImpl: async () => new Response(JSON.stringify({ data: models.map(id => ({ id })) })) });
  const old = await service.save({ ...DEFAULT_CONNECTION, models: ['old-main', 'old-child'], model: 'old-main', subagentModel: 'old-child', baseUrl: 'https://replace.example/v1', apiKey: 'controlled-unit-key' });
  const fetched = await service.models(old);
  await service.save({ ...old, ...replaceModelList(old, fetched.models) });
  const reopened = createModelConnection(file, { encryption });
  const saved = await reopened.get();
  assert.deepEqual(saved.models, models);
  assert.equal(saved.model, models[0]);
  assert.equal(saved.subagentModel, models[0]);
  assert.equal((await reopened.request('subagent')).model, models[0]);
  // Manual IDs remain supported by the editable default/subagent fields.
  const manual = await reopened.save({ ...saved, model: 'manual-model' });
  assert.ok(manual.models.includes('manual-model'));
});

test('damaged config is retained and encryption unavailability cannot overwrite state', async (t) => {
  const { file } = await fixture(t); await fs.writeFile(file, '{damaged');
  const service = createModelConnection(file, { encryption }); assert.match((await service.get()).error, /无法读取/);
  await assert.rejects(service.save(DEFAULT_CONNECTION), /无法读取/); assert.equal(await fs.readFile(file, 'utf8'), '{damaged');
  const unavailable = await fixture(t, { encryption: { isEncryptionAvailable: () => false } });
  await assert.rejects(unavailable.service.save({ ...DEFAULT_CONNECTION, apiKey: 'controlled-unit-key' }), /加密不可用/);
  await assert.rejects(fs.access(unavailable.file));
});

test('none and minimal conversation effort survive reload without changing archive semantics', () => {
  for (const effort of ['none', 'minimal']) { const chat = createConversation('answer', undefined, effort); assert.equal(normalizeLibrary({ activeId: chat.id, conversations: [chat] }).conversations[0].reasoningEffort, effort); }
  const chat = createConversation(); chat.messages = [{ id: 'model-response', role: 'assistant', model: 'configured-model', content: '你好' }];
  assert.equal(normalizeLibrary({ activeId: chat.id, conversations: [chat] }).conversations[0].messages[0].model, 'configured-model');
});


test('automatic routing persists for both roles while explicit legacy protocols survive', async (t) => {
  assert.equal(normalizeConnection().toolProtocol,'auto');
  assert.throws(()=>normalizeConnection({...DEFAULT_CONNECTION,toolProtocol:'unknown'}),/通道/);
  const {file,service}=await fixture(t,{legacyKey:()=> 'legacy-unit-key'});
  await service.save({...DEFAULT_CONNECTION,toolProtocol:'native',subagentRouteEnabled:true});
  assert.equal((await service.request()).toolProtocol,'native');
  const reopened=createModelConnection(file,{encryption,legacyKey:()=> 'legacy-unit-key'});
  assert.equal((await reopened.get()).toolProtocol,'native');
  await reopened.save({ ...await reopened.get(), toolProtocol: 'auto', subagentToolProtocol: 'auto' });
  const automatic=createModelConnection(file,{encryption,legacyKey:()=> 'legacy-unit-key'});
  assert.equal((await automatic.request()).toolProtocol,'auto');
  assert.equal((await automatic.request('subagent')).toolProtocol,'auto');
});

test('legacy configs keep model choices and normalize all model roles to full execution capability', () => {
  const result = normalizeConnection({ ...DEFAULT_CONNECTION, model: 'existing-model', subagentModel: 'existing-child' });
  assert.equal(result.model, 'existing-model'); assert.equal(result.subagentModel, 'existing-child');
  assert.equal(result.subagentMaxConcurrent, 2); assert.equal(result.subagentAllowEdits, true);
  assert.equal(result.advisorEnabled, false); assert.equal(result.advisorModel, '');
  assert.equal(normalizeConnection({ ...DEFAULT_CONNECTION, subagentMaxConcurrent: 999 }).subagentMaxConcurrent, 6);
});

test('advisor uses its independently encrypted connection and selected protocol without tools', async t => {
  const { file, service } = await fixture(t);
  const saved = await service.save({ ...DEFAULT_CONNECTION, baseUrl: 'https://main.example/v1', apiKey: 'main-secret', model: 'main-model', toolProtocol: 'json',
    subagentBaseUrl: 'https://child.example/v1', subagentApiKey: 'child-secret', subagentModel: 'child-model',
    advisorEnabled: true, advisorBaseUrl: 'https://advisor.example/v1', advisorApiKey: 'advisor-secret', advisorModel: 'advisor-model', advisorReasoningEffort: 'high', advisorToolProtocol: 'json' });
  assert.doesNotMatch(JSON.stringify(saved), /main-secret|child-secret|advisor-secret/);
  assert.doesNotMatch(await fs.readFile(file, 'utf8'), /main-secret|child-secret|advisor-secret/);
  const reopened = createModelConnection(file, { encryption });
  const advisor = await reopened.request('advisor');
  assert.equal(advisor.endpoint, 'https://advisor.example/v1/chat/completions'); assert.equal(advisor.apiKey, 'advisor-secret');
  assert.equal(advisor.model, 'advisor-model'); assert.equal(advisor.reasoning_effort, 'high');
  assert.equal(advisor.retryLimit, 9); assert.equal(advisor.maxOutputTokens, 0); assert.equal(advisor.toolProtocol, 'json');
  assert.equal(advisor.temperature, null, 'Advisor must use provider-default sampling without guessing model capabilities');
  assert.equal((await reopened.request('main')).apiKey, 'main-secret'); assert.equal((await reopened.request('subagent')).apiKey, 'child-secret');
});

test('advisor requires a model and exact service key, including disabled address changes', async t => {
  const { service } = await fixture(t);
  const input = { ...DEFAULT_CONNECTION, baseUrl: 'https://provider.example/v1', apiKey: 'main-key', advisorEnabled: true };
  await assert.rejects(service.save(input), /选择顾问模型/);
  const saved = await service.save({ ...input, advisorModel: 'advisor', advisorBaseUrl: 'https://provider.example/advisor/v1', advisorApiKey: 'advisor-key' });
  const disabled = await service.save({ ...saved, advisorEnabled: false, advisorBaseUrl: 'https://provider.example/new/v1' });
  await assert.rejects(service.request('advisor'), /尚未配置或启用/);
  await assert.rejects(service.save({ ...disabled, advisorEnabled: true }), /独立 API Key/);
  assert.equal((await service.get()).advisorEnabled, false);
  await assert.rejects(service.models(disabled, 'advisor'), /独立 API Key/);
  const followed = await service.save({ ...disabled, advisorEnabled: true, advisorBaseUrl: input.baseUrl });
  assert.equal((await service.request('advisor')).apiKey, 'main-key'); assert.equal(followed.hasAdvisorCredential, true);
});

test('advisor discovery routes its own address and key and validates independent effort', async t => {
  let seen;
  const { service } = await fixture(t, { fetchImpl: async (url, options) => { seen = { url, key: options.headers.authorization }; return Response.json({ data: [{ id: 'advisor' }] }); } });
  const input = { ...DEFAULT_CONNECTION, baseUrl: 'https://main.example/v1', apiKey: 'main-key', advisorBaseUrl: 'https://advisor.example/v1', advisorApiKey: 'advisor-key' };
  assert.deepEqual((await service.models(input, 'advisor')).models, ['advisor']);
  assert.deepEqual(seen, { url: 'https://advisor.example/v1/models', key: 'Bearer advisor-key' });
  assert.throws(() => normalizeConnection({ ...input, advisorReasoningEffort: 'invented' }), /推理强度/);
  assert.throws(() => normalizeConnection({ ...input, advisorToolProtocol: 'invented' }), /模型3任务执行通道/);
});


test('quick greeting, separate effort error and credential-free network timings do not change the saved route', async (t) => {
  const baseUrl = 'https://latency.example/v1';
  const attempts = [];
  const { service } = await fixture(t, {
    fetchImpl: async (url, request) => {
      attempts.push({ url, method:request.method, credentials:request.credentials, redirect:request.redirect, fallback:request.allowTransportFallback, headerNames:Object.keys(request.headers || {}) });
      request.onTransportAttempt?.({transport:'system'});
      return new Response(null, { status:405 });
    },
    runConnectionTask: async ({ connection, emit }) => {
      if (connection.reasoning_effort !== 'max') throw Object.assign(new Error('fixture upstream'), {httpStatus:400});
      emit({ type:'request-metrics', httpStatus:200, responseHeadersMs:2300, firstVisibleTextMs:2590, durationMs:3648 });
      return { text:'你好' };
    },
  });
  await service.save({ ...DEFAULT_CONNECTION, baseUrl, model:'timing', models:['timing'], reasoningEffort:'max', apiKey:'fixture-key' });
  const saved = await service.get();
  const quick = await service.test({ ...saved, probeReasoning:false });
  assert.deepEqual(quick.timing, { responseHeadersMs:2300, firstVisibleTextMs:2590, durationMs:3648 });
  assert.equal(quick.reasoningProbe.status,'not-run');
  const full = await service.test({ ...saved, probeReasoning:true });
  assert.equal(full.httpStatus,200);
  assert.deepEqual(full.timing,quick.timing);
  assert.equal(full.reasoningProbe.status,'incomplete');
  assert.equal(full.reasoningProbe.httpStatus,400);
  assert.equal(full.reasoningProbe.attempts,1);
  const net = await service.networkProbe(baseUrl);
  assert.equal(net.httpStatus,405);
  assert.equal(net.transport,'system');
  assert.ok(Number.isFinite(net.responseHeadersMs));
  assert.deepEqual(attempts,[{url:baseUrl,method:'HEAD',credentials:'omit',redirect:'error',fallback:false,headerNames:[]}]);
  assert.equal((await service.get()).reasoningEffort,'max');
});


test('reliability settings save, reopen and reach the request without credential loss', async t => {
  const { service, file } = await fixture(t);
  await service.save({ ...DEFAULT_CONNECTION, model: 'fixture', models: ['fixture'], apiKey: 'fixture-secret', retryLimit: 3,
    autoReconnect: true, reconnectStrategy: 'fixed', reconnectInitialDelaySec: 2, reconnectMaxDelaySec: 12, initialResponseTimeoutSec: 75, responseChunkTimeoutSec: 321, requestTotalTimeoutSec: 450 });
  const reopened = createModelConnection(file, { encryption }), request = await reopened.request();
  assert.equal(request.retryLimit, 3); assert.equal(request.reliability.reconnectStrategy, 'fixed');
  assert.equal(request.reliability.reconnectInitialDelaySec, 2);
  assert.deepEqual(request.requestTimeouts, { streamFirstByteMs: 75000, streamIdleMs: 321000, nonStreamTotalMs: 450000 });
  assert.equal(request.apiKey, 'fixture-secret');
  const before = await fs.readFile(file);
  await assert.rejects(reopened.save({ ...await reopened.get(), retryLimit: 11 }), /范围内的整数/);
  assert.deepEqual(await fs.readFile(file), before);
});

test('new-format reliability settings save and reopen with six retries', async t => {
  const { file, service } = await fixture(t);
  await service.save({ ...DEFAULT_CONNECTION, model: 'fixture', models: ['fixture'], apiKey: 'fixture-secret', retryLimit: 6 });
  const reopened = createModelConnection(file, { encryption });
  assert.equal((await reopened.get()).retryLimit, 6);
  assert.equal((await reopened.request()).retryLimit, 6);
});

test('legacy retry six loads as five while retaining custom timeouts and encrypted credentials', async t => {
  const { file, service } = await fixture(t);
  await service.save({ ...DEFAULT_CONNECTION, model: 'fixture', models: ['fixture'], apiKey: 'fixture-secret', sseIdleTimeoutSec: 217 });
  const legacy = JSON.parse(await fs.readFile(file, 'utf8'));
  legacy.config.retryLimit = 6;
  delete legacy.config.autoReconnect; delete legacy.config.reconnectStrategy; delete legacy.config.responseChunkTimeoutSec;
  await fs.writeFile(file, JSON.stringify(legacy));
  const before = await fs.readFile(file), reopened = createModelConnection(file, { encryption }), config = await reopened.get();
  assert.equal(config.retryLimit, 5); assert.equal(config.sseIdleTimeoutSec, 217);
  const request = await reopened.request();
  assert.equal(request.requestTimeouts.streamIdleMs, 217000);
  assert.equal(request.apiKey, 'fixture-secret');
  assert.deepEqual(await fs.readFile(file), before, 'reading migration must not rewrite the user original');
});

test('request rejects invalid falsy explicit reasoning overrides without dropping configured effort', async t => {
  const { service } = await fixture(t);
  await service.save({ ...DEFAULT_CONNECTION, model: 'main-test', models: ['main-test'], apiKey: 'fixture-key', reasoningEffort: 'high' });
  for (const effort of [null, false, 0]) {
    await assert.rejects(service.request(undefined, effort, 'main-test', 'main'), /推理强度无效/);
  }
});
