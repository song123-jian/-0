import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { createModelConnection } = require('../electron/model-connection.cjs');
const { createModelCapabilityStore } = require('../electron/model-capability-store.cjs');
const { EFFORT_ORDER } = require('../electron/model-capabilities.cjs');

const base = 'http://127.0.0.1:49712';
const routes = [
  { role: 'main', model: 'first', key: 'fixture-main', efforts: ['low', 'high', 'ultra'] },
  { role: 'subagent', model: 'second', key: 'fixture-child', efforts: ['medium', 'max'] },
  { role: 'advisor', model: 'third', key: 'fixture-advisor', efforts: [] },
];
const config = {
  name: 'Fixture', baseUrl: base + '/main/v1', model: 'first', apiKey: 'fixture-main',
  subagentBaseUrl: base + '/subagent/v1', subagentModel: 'second', subagentApiKey: 'fixture-child',
  advisorBaseUrl: base + '/advisor/v1', advisorModel: 'third', advisorApiKey: 'fixture-advisor',
};
const reply = () => Response.json({ choices: [{ message: { content: '你好' }, finish_reason: 'stop' }] });
const bad = (message, status = 400) => Response.json({ error: { message } }, { status });

async function fixture(t, fetchImpl) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-reasoning-test-'));
  const connectionFile = path.join(directory, 'connection.json');
  const capabilityFile = path.join(directory, 'capabilities.json');
  t.after(async () => {
    await fs.rm(capabilityFile, { force: true });
    await fs.rm(connectionFile, { force: true });
    await fs.rmdir(directory);
  });
  const capabilities = createModelCapabilityStore(capabilityFile);
  return { connection: createModelConnection(connectionFile, { fetchImpl, capabilities }), connectionFile, capabilities, capabilityFile };
}

test('explicit detection verifies each route independently without a support list or tool calls', async t => {
  const attempts = [];
  const { connection, connectionFile, capabilityFile } = await fixture(t, async (url, options) => {
    const route = routes.find(({ role }) => url === base + '/' + role + '/v1/chat/completions');
    assert.ok(route);
    assert.equal(options.headers.authorization, 'Bearer ' + route.key);
    assert.equal(options.redirect, 'error');
    const body = JSON.parse(options.body);
    assert.equal(body.model, route.model);
    assert.ok(!Object.hasOwn(body, 'tools'));
    assert.deepEqual(body.messages, [{ role: 'user', content: '你好' }]);
    attempts.push([route.role, body.reasoning_effort]);
    if (!body.reasoning_effort || route.efforts.includes(body.reasoning_effort)) return reply();
    if (route.role === 'advisor') return bad("Unsupported parameter: 'reasoning_effort'");
    return bad("Invalid value '" + body.reasoning_effort + "' for parameter 'reasoning_effort'.");
  });
  for (const route of routes) {
    const result = await connection.test({ ...config, probeReasoning: true }, route.role);
    assert.equal(result.httpStatus, 200);
    assert.deepEqual(result.reasoningSupport.efforts, route.efforts);
    assert.equal(result.reasoningSupport.supported, route.efforts.length > 0);
    assert.equal(result.reasoningSupport.complete, true);
  }
  assert.deepEqual(attempts, routes.flatMap(({ role }) =>
    (role === 'advisor' ? [undefined, 'ultra'] : [undefined, ...[...EFFORT_ORDER].reverse()]).map(effort => [role, effort])));
  const reopened = createModelCapabilityStore(capabilityFile);
  await reopened.load();
  for (const route of routes) assert.deepEqual(reopened.get(base + '/' + route.role + '/v1', route.model).efforts, route.efforts);
  await assert.rejects(fs.access(connectionFile), { code: 'ENOENT' });
});

test('explicit detection verifies an advertised list and can refresh completed evidence', async t => {
  const attempts = [];
  const { connection, capabilities } = await fixture(t, async (_url, options) => {
    const body = JSON.parse(options.body);
    attempts.push(body.reasoning_effort);
    if (body.reasoning_effort === 'ultra') return bad("Invalid reasoning_effort 'ultra'. Supported values: low, medium, high", 422);
    return reply();
  });
  capabilities.record(config.baseUrl, config.model, { supported: true, efforts: ['minimal'], complete: true });
  const result = await connection.test({ ...config, probeReasoning: true });
  assert.deepEqual(attempts, [undefined, 'ultra', 'high', 'medium', 'low']);
  assert.deepEqual(result.reasoningSupport.efforts, ['low', 'medium', 'high']);
  assert.deepEqual(capabilities.get(config.baseUrl, config.model).efforts, ['low', 'medium', 'high']);
});

test('advertised but rejected levels are not presented as verified and short probes are bounded', async t => {
  const { connection } = await fixture(t, async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.ok(body.max_tokens > 0 && body.max_tokens <= 256);
    if (body.reasoning_effort === 'ultra') return bad("Invalid reasoning_effort 'ultra'. Supported values: low, medium, high", 422);
    if (body.reasoning_effort === 'medium') return bad("Invalid value 'medium' for parameter 'reasoning_effort'.");
    return reply();
  });
  const result = await connection.test({ ...config, probeReasoning: true });
  assert.deepEqual(result.reasoningSupport.efforts, ['low', 'high']);
  assert.equal(result.reasoningSupport.complete, true);
});

test('authentication, rate limits and unrelated validation errors do not overwrite capabilities', async t => {
  const statuses = [401, 429, 400];
  let calls = 0;
  const { connection, capabilities } = await fixture(t, async () => bad('Invalid service request.', statuses[calls++]));
  const support = { supported: true, efforts: ['low'], complete: false };
  capabilities.record(config.baseUrl, config.model, support);
  await capabilities.flush();
  for (const status of statuses) {
    const before = calls;
    await assert.rejects(connection.test({ ...config, probeReasoning: true }), new RegExp('HTTP ' + status));
    assert.equal(calls, before + 1);
    assert.deepEqual(capabilities.get(config.baseUrl, config.model).efforts, ['low']);
    assert.equal(capabilities.get(config.baseUrl, config.model).complete, false);
  }
});


test('a failed capability check still reports a successful greeting and preserves known capability evidence', async t => {
  const efforts = [];
  const { connection, capabilities } = await fixture(t, async (_url, options) => {
    const body = JSON.parse(options.body);
    efforts.push(body.reasoning_effort);
    return efforts.length === 1 ? reply() : bad('Rate limit exceeded', 429);
  });
  capabilities.record(config.baseUrl, config.model, { supported: true, efforts: ['low'], complete: true });
  await capabilities.flush();
  const result = await connection.test({ ...config, probeReasoning: true });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.httpStatus, 200);
  assert.equal(result.reasoningSupport, null);
  assert.match(result.reasoningProbeError, /HTTP 429/);
  assert.deepEqual(efforts, [undefined, 'ultra']);
  assert.deepEqual(capabilities.get(config.baseUrl, config.model).efforts, ['low']);
});

test('a rejected selected effort falls back to one greeting without claiming support', async t => {
  const efforts = [];
  const { connection } = await fixture(t, async (_url, options) => {
    const body = JSON.parse(options.body);
    efforts.push(body.reasoning_effort);
    return body.reasoning_effort ? bad("Unsupported parameter: 'reasoning_effort'") : reply();
  });
  const result = await connection.test({ ...config, reasoningEffort: 'low', probeReasoning: true });
  assert.equal(result.reasoningEffort, '');
  assert.equal(result.requestedReasoningEffort, 'low');
  assert.deepEqual(result.reasoningSupport.efforts, []);
  assert.equal(result.reasoningSupport.supported, false);
  assert.deepEqual(efforts, ['low', undefined]);
});

test('an incomplete greeting is not mistaken for a working connection', async t => {
  const { connection } = await fixture(t, async () => Response.json({ choices: [{ message: { content: 'partial' }, finish_reason: 'length' }] }));
  await assert.rejects(connection.test(config), /未收到有效完整/);
});
