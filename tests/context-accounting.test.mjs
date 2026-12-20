import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
const require = createRequire(import.meta.url);
const { sourceMessage, sourceTools, contextBreakdown, normalizeContextBreakdown } = require('../electron/context-accounting.cjs');
const { estimateContextInput, estimateTokens } = require('../electron/context-compression.cjs');
const { createUsageLedger } = require('../electron/model-usage.cjs');
const { serviceLimitsFromHeaders, normalizeServiceLimits } = require('../electron/service-limits.cjs');
const { normalizeLibrary, createConversation } = require('../electron/conversations.cjs');

test('source accounting sums to the request estimate and stays out of JSON', () => {
  const messages = [sourceMessage({ role: 'system', content: '系统规则\n技能正文' }, [{ category: 'skills', text: '技能正文' }]), { role: 'user', content: '你好' }];
  const tools = sourceTools([{ type: 'function', function: { name: 'mcp_probe' } }], 'mcpTools');
  const sentTokens = estimateContextInput(messages, tools);
  const breakdown = contextBreakdown(messages, tools, { sentTokens, toolTokens: estimateTokens(tools) });
  assert.equal(Object.values(breakdown.tokens).reduce((a, b) => a + b), sentTokens);
  assert.ok(breakdown.tokens.skills > 0);
  assert.ok(breakdown.tokens.mcpTools > 0);
  assert.equal(JSON.stringify(messages), JSON.stringify(messages.map(({ role, content }) => ({ role, content }))));
  assert.equal(JSON.stringify(tools).includes('scodex.context'), false);
  assert.deepEqual(normalizeContextBreakdown(breakdown, sentTokens), breakdown);
  assert.equal(normalizeContextBreakdown(breakdown, sentTokens + 1), null);
});

test('embedded tool catalogs are counted once and unknown system sources stay unknown', () => {
  const tools = [{ type: 'function', function: { name: 'probe' } }];
  const toolTokens = estimateTokens(JSON.stringify(tools.map(item => item.function)));
  const messages = [sourceMessage({ role: 'system', content: '规则\n' + JSON.stringify(tools.map(item => item.function)) })];
  const sentTokens = estimateContextInput(messages);
  const result = contextBreakdown(messages, tools, { sentTokens, toolTokens, toolsInMessages: true });
  assert.equal(result.tokens.systemTools, toolTokens);
  assert.equal(Object.values(result.tokens).reduce((a, b) => a + b), sentTokens);
  const unknown = contextBreakdown([{ role: 'system', content: '旧记录' }], [], { sentTokens: 7, toolTokens: 0 });
  assert.equal(unknown.tokens.systemPrompt, 0);
  assert.equal(unknown.tokens.other, 7);
});

test('cache telemetry is weighted, scoped and deduplicated while missing values stay unknown', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-accounting-'));
  try {
    const file = path.join(directory, 'usage.json');
    const ledger = createUsageLedger(file);
    const common = { turnId: crypto.randomUUID(), serviceId: 'svc-test', model: 'fixture', status: 'succeeded', kind: 'primary' };
    const callId = crypto.randomUUID();
    await ledger.record({ ...common, callId, usage: { inputTokens: 100, outputTokens: 2, cachedInputTokens: 100 } });
    assert.equal(await ledger.record({ ...common, callId }), false);
    await ledger.record({ ...common, callId: crypto.randomUUID(), usage: { inputTokens: 900, outputTokens: 2, cachedInputTokens: 0 } });
    await ledger.record({ ...common, callId: crypto.randomUUID(), usage: { inputTokens: 300, outputTokens: 2 } });
    await ledger.record({ ...common, serviceId: 'svc-other', callId: crypto.randomUUID(), usage: { inputTokens: 500, outputTokens: 2, cachedInputTokens: 500 } });
    const result = await createUsageLedger(file).get({ serviceId: 'svc-test', model: 'fixture' });
    assert.equal(result.cache.rate, 0.1);
    assert.equal(result.cache.reportedRequests, 2);
    assert.equal(result.cache.requests, 3);
    assert.equal((await ledger.get({ serviceId: 'svc-empty' })).cache.rate, null);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('limit headers preserve reported zero and expire at the earliest reset', () => {
  const now = Date.parse('2026-12-20T00:00:00Z');
  const limits = serviceLimitsFromHeaders(new Headers({ 'x-ratelimit-limit-requests': '100', 'x-ratelimit-remaining-requests': '0', 'x-ratelimit-reset-requests': '1m2s' }), now);
  assert.equal(limits.windows[0].remaining, 0);
  assert.equal(Date.parse(limits.expiresAt) - now, 62000);
  assert.equal(serviceLimitsFromHeaders(new Headers(), now), null);
  assert.equal(normalizeServiceLimits({ ...limits, windows: {} }), null);
  const extreme = serviceLimitsFromHeaders(new Headers({ 'x-ratelimit-limit-tokens': '100', 'x-ratelimit-remaining-tokens': '80', 'x-ratelimit-reset-tokens': '999999999999999999999d' }), now);
  assert.equal(extreme.windows[0].resetAt, null);
  assert.equal(Date.parse(extreme.expiresAt) - now, 300000);
});

test('context metadata round trips and legacy messages retain their original fields', () => {
  const chat = createConversation('answer');
  chat.messages = [{ id: 'legacy', role: 'assistant', content: '旧中文', contextUsage: { sentTokens: 7, capacityTokens: 100 } }, { id: 'current', role: 'assistant', content: '新中文', contextUsage: { sentTokens: 7, capacityTokens: 100, observedAt: '2026-12-20T00:00:00Z', serviceId: 'svc-test', breakdown: { version: 1, basis: 'local-estimate', tokens: { messages: 7, systemTools: 0, mcpTools: 0, systemPrompt: 0, skills: 0, other: 0 } } } }];
  const result = normalizeLibrary({ activeId: chat.id, conversations: [chat] });
  assert.deepEqual(normalizeLibrary(JSON.parse(JSON.stringify(result))), result);
  assert.equal(result.conversations[0].messages[0].contextUsage.breakdown, undefined);
  assert.equal(result.conversations[0].messages[1].contextUsage.breakdown.tokens.messages, 7);
});
