import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createModelConnection, DEFAULT_CONNECTION } = require('../electron/model-connection.cjs');
const { resolveRequestedEffort, selectableEfforts } = require('../electron/model-capabilities.cjs');
const { createModelFetch } = require('../electron/model-fetch.cjs');
const { runModelTask } = require('../electron/agent-runtime.cjs');
let createModelCapabilityStore;
try { ({ createModelCapabilityStore } = require('../electron/model-capability-store.cjs')); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
const ok = () => Response.json({ choices: [{ message: { content: '你好' } }] });
const rejection = message => Response.json({ error: { message } }, { status: 400 });
const endpoint = 'https://capability.example/v1/chat/completions';
const encryption = { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text).map(b => b ^ 45), decryptString: bytes => Buffer.from(bytes).map(b => b ^ 45).toString() };
async function fixture(t) {
  assert.equal(typeof createModelCapabilityStore, 'function', 'Model capability storage is missing');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-capability-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'capabilities.json'), capabilities = createModelCapabilityStore(file);
  await capabilities.load();
  return { dir, file, capabilities };
}

test('unknown capabilities retain selectable user strengths while known protocol restrictions remain enforced', () => {
  const unknown = { supported: null, efforts: [], complete: false };
  assert.deepEqual(selectableEfforts(unknown, ['low', 'high', 'ultra']), ['low', 'high', 'ultra']);
  assert.deepEqual(selectableEfforts(unknown, ['low', 'high', 'ultra'], 'anthropic'), ['low', 'high']);
  assert.deepEqual(selectableEfforts({ supported: false, efforts: [] }, ['high']), []);
  assert.deepEqual(selectableEfforts({ supported: true, efforts: ['low', 'medium', 'high'], complete: true }, ['high', 'xhigh']), ['high']);
});

test('a successful Max request only confirms Max and does not hide other user-configured strengths', () => {
  const observed = { supported: true, efforts: ['max'], complete: false, source: 'response' };
  assert.deepEqual(selectableEfforts(observed, ['low', 'high', 'max', 'ultra']), ['low', 'high', 'max', 'ultra']);
  assert.deepEqual(selectableEfforts(observed, ['high', 'ultra'], 'anthropic'), ['high']);
  assert.deepEqual(selectableEfforts({ ...observed, complete: true }, ['high', 'max']), ['max']);
  assert.equal(resolveRequestedEffort('high', observed), 'high');
});

test('an explicit effort survives unknown capability and is omitted only after a confirmed rejection', () => {
  assert.equal(resolveRequestedEffort('high', { supported: null, efforts: [], complete: false }), 'high');
  assert.equal(resolveRequestedEffort('xhigh', { supported: true, efforts: ['low', 'high'], complete: true }), 'high');
  assert.equal(resolveRequestedEffort('high', { supported: false, efforts: [], complete: true }), '');
});

test('successful direct transport is reused and a later failure switches back to system', async () => {
  const attempts = []; let directFails = false;
  const request = createModelFetch({ async fetch() { attempts.push('system'); if (attempts.length === 1) throw Error('net::ERR_CONNECTION_RESET'); return ok(); } },
    { directFetch: async () => { attempts.push('direct'); if (directFails) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }); return ok(); } });
  await request(endpoint); await request(endpoint); directFails = true; await request(endpoint); await request(endpoint);
  assert.deepEqual(attempts, ['system', 'direct', 'direct', 'direct', 'system', 'system']);
});

test('gateway failure tries the other transport without changing the request or credentials', async () => {
  let body; const attempts = [];
  const request = createModelFetch({ async fetch() { attempts.push('system'); return new Response('gateway', { status: 503 }); } }, {
    directFetch: async (_url, init) => { attempts.push('direct'); body = init; return ok(); },
  });
  const result = await request(endpoint, { method: 'POST', body: '{"messages":[]}', headers: { authorization: 'Bearer fixture' } });
  assert.equal(result.status, 200); assert.deepEqual(attempts, ['system', 'direct']); assert.equal(body.headers.authorization, 'Bearer fixture');
});

test('provider reasoning limits persist and remain isolated by endpoint and model', async t => {
  const { capabilities, file } = await fixture(t);
  const connection = { endpoint, model: 'custom-model', apiKey: 'fixture-key', reasoning_effort: 'ultra', capabilities, retryLimit: 0 };
  const requests = [];
  await runModelTask({ connection, messages: [{ role: 'user', content: '你好' }], tools: [], fetchImpl: async (_url, init) => {
    const body = JSON.parse(init.body); requests.push(body);
    return requests.length === 1 ? rejection("reasoning_effort 'ultra' is not supported. Supported values: low, medium, high") : ok();
  } });
  await capabilities.flush();
  const reopened = createModelCapabilityStore(file); await reopened.load();
  assert.deepEqual(reopened.get(endpoint, connection.model).efforts, ['low', 'medium', 'high']);
  await runModelTask({ connection: { ...connection, capabilities: reopened }, messages: [], tools: [], fetchImpl: async (_url, init) => { requests.push(JSON.parse(init.body)); return ok(); } });
  assert.deepEqual(requests.map(r => r.reasoning_effort), ['ultra', 'high', 'high']);
  assert.equal(connection.reasoning_effort, 'ultra');
  assert.equal(reopened.get('https://other.example/v1', connection.model).supported, null);
  assert.equal(reopened.get(endpoint, 'another-model').supported, null);
  assert.doesNotMatch(await fs.readFile(file, 'utf8'), /fixture-key|messages|你好/);
});

test('unsupported reasoning is hidden and omitted on later requests', async t => {
  const { capabilities } = await fixture(t), sent = [];
  const connection = { endpoint, model: 'simple', apiKey: 'fixture', reasoning_effort: 'high', capabilities };
  const fetchImpl = async (_url, init) => { const b = JSON.parse(init.body); sent.push(b); return sent.length === 1 ? rejection("Unsupported parameter: 'reasoning_effort'") : ok(); };
  await runModelTask({ connection, messages: [], tools: [], fetchImpl });
  await runModelTask({ connection, messages: [], tools: [], fetchImpl });
  assert.deepEqual(sent.map(b => b.reasoning_effort), ['high', undefined, undefined]);
  assert.equal(capabilities.get(endpoint, 'simple').supported, false);
  assert.deepEqual(capabilities.get(endpoint, 'simple').efforts, []);
  await capabilities.flush();
});

for (const role of ['main', 'subagent', 'advisor']) test(role + ' connection test sends a short request using that role without saving drafts', async t => {
  const { dir, capabilities } = await fixture(t), calls = [];
  const service = createModelConnection(path.join(dir, 'connection.json'), { encryption, capabilities, fetchImpl: async (url, init) => { calls.push({ url, body: JSON.parse(init.body), authorization: init.headers.authorization }); return ok(); } });
  const config = { ...DEFAULT_CONNECTION, baseUrl: 'https://main.example/v1', model: 'main-test', apiKey: 'main-fixture',
    subagentBaseUrl: 'https://second.example/v1', subagentModel: 'second-test', subagentModels: ['second-test'], subagentApiKey: 'second-fixture',
    advisorBaseUrl: 'https://third.example/v1', advisorModel: 'third-test', advisorModels: ['third-test'], advisorApiKey: 'third-fixture', advisorEnabled: true };
  await service.save(config); const before = await fs.readFile(path.join(dir, 'connection.json'));
  assert.equal(typeof service.test, 'function', 'Real model connection test is missing');
  const result = await service.test({ ...config, note: 'unsaved-draft' }, role);
  const index = ['main', 'subagent', 'advisor'].indexOf(role);
  assert.equal(result.status, 'succeeded'); assert.equal(result.httpStatus, 200); assert.ok(result.latencyMs >= 0);
  assert.equal(calls.length, 1); assert.equal(calls[0].authorization, 'Bearer ' + ['main', 'second', 'third'][index] + '-fixture');
  assert.equal(calls[0].body.model, ['main-test', 'second-test', 'third-test'][index]);
  assert.deepEqual(calls[0].body.messages, [{ role: 'user', content: '你好' }]);
  assert.equal(calls[0].body.tools, undefined);
  assert.equal(result.toolVerified, false);
  assert.ok(calls[0].body.messages.every(m => typeof m.content === 'string' && m.content.length < 1500));
  assert.deepEqual(await fs.readFile(path.join(dir, 'connection.json')), before);
  assert.doesNotMatch(JSON.stringify(result), /main-fixture|second-fixture|third-fixture/);
});

test('native preference fails over to compatible JSON before tools execute', async () => {
  const sent = []; let executions = 0;
  await runModelTask({ connection: { endpoint, model: 'native-preference', apiKey: 'fixture', toolProtocol: 'native' }, messages: [],
    tools: [{ type: 'function', function: { name: 'probe', parameters: { type: 'object', properties: {} } } }], executeTool: () => { executions++; },
    fetchImpl: async (_url, init) => { const b = JSON.parse(init.body); sent.push(b); return sent.length === 1 ? rejection('Unsupported parameter: tools') : Response.json({ choices: [{ message: { content: '{"type":"final","content":"你好"}' } }] }); } });
  assert.equal(sent.length, 2); assert.equal(sent[1].tools, undefined); assert.equal(executions, 0);
});

for (const mode of ['main', 'subagent', 'advisor']) test(mode + ' explicit provider default omits the saved reasoning strength', async t => {
  const { dir } = await fixture(t);
  const service = createModelConnection(path.join(dir, 'connection.json'), { encryption });
  await service.save({ ...DEFAULT_CONNECTION, baseUrl: 'https://main.example/v1', model: 'main-test', apiKey: 'fixture', reasoningEffort: 'high',
    subagentModel: 'second-test', subagentModels: ['second-test'], subagentReasoningEffort: 'medium',
    advisorModel: 'third-test', advisorModels: ['third-test'], advisorEnabled: true, advisorReasoningEffort: 'max' });
  const selected = { main: 'main-test', subagent: 'second-test', advisor: 'third-test' }[mode];
  assert.equal((await service.request(undefined, '', selected, mode)).reasoning_effort, undefined);
  assert.equal((await service.request(mode)).reasoning_effort, { main: 'high', subagent: 'medium', advisor: 'max' }[mode]);
});
