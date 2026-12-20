import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import connection from '../electron/model-connection.cjs';
import { draftFor, project, discoveryPayload } from '../src/lib/model-center.js';
import { addConnectionModel, changeConnection, connectionTrials, saveConnectionDraft, validModelId } from '../src/lib/model-connection-draft.js';

const encryption = { isEncryptionAvailable: () => true, encryptString: text => Buffer.from('fixture:' + text),
  decryptString: bytes => bytes.toString().slice(8) };
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-card-unit-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'model-connection.json');
  const calls = [];
  const service = connection.createModelConnection(file, { encryption, fetchImpl: async (url, options) => {
    const body = JSON.parse(options.body);
    const key = options.headers.Authorization || options.headers.authorization;
    calls.push({ model: body.model, rejected: key.includes('invalid') });
    return key.includes('invalid') ? new Response('', { status: 401 })
      : Response.json({ choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }] });
  } });
  const legacy = await service.save({ ...connection.DEFAULT_CONNECTION, baseUrl: 'https://same.example/v1',
    apiKey: 'old-a', model: 'model-a', models: ['model-a'], subagentBaseUrl: 'https://same.example/v1',
    subagentApiKey: 'old-b', subagentModel: 'model-b', subagentModels: ['model-b'], subagentRouteEnabled: true });
  const base = draftFor(legacy);
  const saved = await service.save(project(base, base));
  let writes = 0;
  const api = { testModelConnection: input => service.test(input, input.modelChannel),
    saveModelConnection: async input => { writes++; return service.save(input); }, getModelConnection: () => service.get() };
  return { saved, service, calls, file, api, writes: () => writes };
}

test('shared connection edits isolate keys and directories by connection identity', async t => {
  const { saved } = await fixture(t);
  const draft = structuredClone(saved), a = saved.directory.bindings.main, b = saved.directory.bindings.subagent;
  changeConnection(draft, a, { key: 'draft-a' });
  changeConnection(draft, b, { key: 'draft-b' });
  changeConnection(draft, a, { models: ['model-a', 'extra'] });
  changeConnection(draft, a, { baseUrl: 'https://changed.example/v1' });
  assert.equal(draft.serviceKeys[a], '');
  assert.equal(draft.serviceKeys[b], 'draft-b');
  assert.deepEqual(draft.directory.services.find(s => s.id === a).models, []);
  assert.equal(project(draft, saved, draft.serviceKeys).serviceRevisions[a], undefined);
  assert.deepEqual(saved.serviceKeys, undefined);
  assert.equal(saved.directory.services.find(s => s.id === a).baseUrl, 'https://same.example/v1');
});

test('manual model IDs are validated, deduplicated and scoped to one directory', async t => {
  const { saved } = await fixture(t);
  const draft = structuredClone(saved), a = saved.directory.bindings.main;
  const before = structuredClone(saved.directory.services.find(s => s.id !== a));
  for (const value of ['', 'has space', 'bad\nmodel', '\u0000model', 'x'.repeat(201), null, {}]) {
    assert.throws(() => validModelId(value), /模型 ID/);
  }
  assert.equal(addConnectionModel(draft, a, ' manual-id '), 'manual-id');
  addConnectionModel(draft, a, 'manual-id');
  assert.equal(draft.directory.services.find(s => s.id === a).models.filter(id => id === 'manual-id').length, 1);
  assert.deepEqual(draft.directory.services.find(s => s.id !== a), before);
});

test('multiple changed keys require every trial to succeed before a single atomic save', async t => {
  const { saved, service, calls, file, api, writes } = await fixture(t);
  const before = await fs.readFile(file, 'utf8'), draft = structuredClone(saved);
  const a = saved.directory.bindings.main, b = saved.directory.bindings.subagent;
  changeConnection(draft, a, { key: 'new-a' });
  changeConnection(draft, b, { key: 'invalid-b' });
  await assert.rejects(saveConnectionDraft(api, draft, saved, 'subagent'), /401/);
  assert.equal(writes(), 0);
  assert.equal(calls.length, 2);
  assert.equal(await fs.readFile(file, 'utf8'), before);
  assert.equal((await service.request('', '', '', 'main')).apiKey, 'old-a');
  changeConnection(draft, b, { key: 'new-b' });
  const result = await saveConnectionDraft(api, draft, saved, 'subagent');
  assert.equal(writes(), 1);
  assert.equal(result.trials.length, 2);
  assert.equal((await service.request('', '', '', 'subagent')).apiKey, 'new-b');
  assert.equal(result.verified.revision, saved.revision + 1);
  assert.doesNotMatch(await fs.readFile(file, 'utf8'), /new-a|new-b|verificationToken/);
});

test('a later incomplete connection is rejected before any paid trial', async t => {
  const { saved, calls, api, writes } = await fixture(t), draft = structuredClone(saved);
  changeConnection(draft, saved.directory.bindings.main, { key: 'new-a' });
  changeConnection(draft, saved.directory.bindings.subagent, { baseUrl: 'https://different.example/v1' });
  await assert.rejects(saveConnectionDraft(api, draft, saved, 'main'), /API 密钥/);
  assert.equal(calls.length, 0);
  assert.equal(writes(), 0);
  changeConnection(draft, saved.directory.bindings.subagent, { key: 'new-b', baseUrl: 'file:///local' });
  await assert.rejects(saveConnectionDraft(api, draft, saved, 'main'), /HTTPS/);
  assert.equal(calls.length, 0);
});

test('directory-only changes save without model requests and cancellation prevents saving', async t => {
  const { saved, api, calls, writes } = await fixture(t), draft = structuredClone(saved);
  addConnectionModel(draft, saved.directory.bindings.main, 'manual');
  assert.equal(connectionTrials(draft, saved, 'main').length, 0);
  const result = await saveConnectionDraft(api, draft, saved, 'main');
  assert.equal(result.trials.length, 0);
  assert.equal(calls.length, 0);
  assert.equal(writes(), 1);
  const next = structuredClone(result.verified);
  changeConnection(next, next.directory.bindings.main, { key: 'new-a' });
  assert.equal(await saveConnectionDraft(api, next, result.verified, 'main', () => false), null);
  assert.equal(calls.length, 0);
  assert.equal(writes(), 1);
});

test('explicit secret reads require exact connection, endpoint and revisions', async t => {
  const { saved, service } = await fixture(t), a = saved.directory.bindings.main, b = saved.directory.bindings.subagent;
  const reference = id => ({ serviceId: id, baseUrl: saved.directory.services.find(s => s.id === id).baseUrl,
    keyRevision: saved.serviceRevisions[id], revision: saved.revision });
  assert.equal(await service.readServiceKey(reference(a)), 'old-a');
  assert.equal(await service.readServiceKey(reference(b)), 'old-b');
  for (const input of [null, [], '', 1, true]) {
    await assert.rejects(service.readServiceKey(input), /连接引用无效/);
  }
  for (const patch of [{ serviceId: 'unknown' }, { baseUrl: 'https://other.example/v1' }, { revision: 0 }, { keyRevision: 'old' }]) {
    await assert.rejects(service.readServiceKey({ ...reference(a), ...patch }), /已变化/);
  }
  assert.doesNotMatch(JSON.stringify(await service.get()), /old-a|old-b/);
  await service.save(saved);
  await assert.rejects(service.readServiceKey(reference(a)), /已变化/);
});

test('directory discovery preserves the configured network route without another account key', async t => {
  const { saved } = await fixture(t), service = saved.directory.services[0];
  saved.directory.network = { mode: 'proxy', proxyUrl: 'http://127.0.0.1:1111' };
  const payload = discoveryPayload(saved, { [service.id]: 'draft', unrelated: 'secret' }, 'main', service);
  assert.deepEqual(payload.directory.network, saved.directory.network);
  assert.deepEqual(Object.keys(payload.serviceKeys), [service.id]);
  assert.equal(payload.directory.services.length, 1);
});
