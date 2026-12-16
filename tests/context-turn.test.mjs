import test from 'node:test';
import assert from 'node:assert/strict';
import runtime from '../electron/agent-runtime.cjs';
import compaction from '../electron/context-compaction.cjs';
import policy from '../electron/chat-policy.cjs';
import { messageDisplayEntries, applyCompactionEvent } from '../src/lib/message-presentation.js';

const summary = '已完成读取，检查 D:/fixture/input.txt，按照当前用户的约束继续，不重放操作。';
const tools = [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object' } } }];
const latest = { role: 'user', content: '请保留当前请求原文。' };
const system = { role: 'system', content: '保留系统约束。' };
const conn = { endpoint: 'http://127.0.0.1/v1/chat/completions', model: 'fixture', apiKey: 'fixture-only', contextWindowTokens: 6000 };
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j6XcAAAAASUVORK5CYII=';
const ready = { id: 'late', role: 'user', content: '最后一条必须原样保留。' };

function sse(...packets) {
  return new Response(packets.map(data => 'data: ' + JSON.stringify(data) + '\n\n').join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
}
function answer(text) { return sse({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] }); }
function call(id) {
  return sse({ choices: [{ delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name: 'read_file', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] });
}
const op = (id, name, contentOffset, status = 'succeeded') => ({ id, name, status, contentOffset, detail: id });

test('prose separates command groups without hiding failures or moving imported operations', () => {
  const message = { content: '先说明\n\n继续\n\n完成', operations: [
    op('first', 'run_command', 5), op('desktop', 'desktop_screenshot', 5),
    op('error', 'run_command', 5, 'failed'), op('stopped', 'run_command', 5, 'cancelled'),
    op('interrupted', 'run_command', 5, 'interrupted'), op('still', 'run_command', 9, 'running'),
  ] };
  const entries = messageDisplayEntries(message);
  assert.deepEqual(entries.map(e => e.text || e.operation?.id || [e.type, ...e.entries.map(x => x.operation.id)]),
    ['先说明', ['steps', 'first', 'desktop', 'error', 'stopped', 'interrupted'], '继续', 'still', '完成']);
  assert.equal(messageDisplayEntries({ content: '原文', operations: [op('x', 'run_command'), op('y', 'run_command')] }).at(-1).text, '原文');
});

test('restored interrupted model records share one activity row without absorbing the compaction warning', () => {
  const operations = [op('skill', 'skill_use', 0), op('compact', 'context_compaction', 0, 'failed'),
    op('team', 'independent_models', 0, 'interrupted'), op('lane', 'independent_model', 0, 'cancelled'),
    op('adapter', 'independent_model_adapter', 0), op('real-error', 'independent_model', 0, 'failed')];
  const rows = messageDisplayEntries({ content: '', operations });
  assert.deepEqual(rows.map(row => row.operation?.id ?? [row.type, ...row.entries.map(entry => entry.operation.id)]),
    ['skill', 'compact', ['steps', 'team', 'lane', 'adapter', 'real-error']]);
  assert.deepEqual(rows[2].entries.map(entry => entry.operation.status), ['interrupted', 'cancelled', 'succeeded', 'failed']);
});

test('a failed compaction shows a numeric HTTP status while retaining the last good checkpoint', () => {
  const checkpoint = { summary: '保留旧摘要' };
  const next = applyCompactionEvent({ id: 'turn', content: '', contextCheckpoint: checkpoint }, {
    type: 'context-compaction-failed', mode: 'auto', httpStatus: 404, message: '保留原聊天', providerDetail: 'private detail',
  });
  assert.match(next.operations[0].detail, /HTTP 404/);
  assert.doesNotMatch(next.operations[0].detail, /private detail/);
  assert.equal(next.contextCheckpoint, checkpoint);
});

test('each compaction attempt is anchored at its own transcript position', () => {
  const initial = { id: 'turn', content: '正文一', pending: true };
  const success = applyCompactionEvent(initial, { type: 'context-compacted', compactionId: 'one', mode: 'auto', checkpoint: { createdAt: '2026-11-22T21:00:00Z' } });
  const later = applyCompactionEvent({ ...success, content: '正文一\n\n正文二' }, { type: 'context-compaction-failed', compactionId: 'two', message: '保留原聊天' });
  assert.equal(later.operations.length, 2);
  assert.deepEqual(later.operations.map(o => o.contentOffset), [3, 8]);
  assert.equal(later.contextCheckpoint, success.contextCheckpoint);
});

test('historical tool screenshots stay at the source message boundary and do not masquerade as new prompts', async () => {
  const items = [
    { id: 'first', role: 'user', content: '历史需求：' + '甲乙'.repeat(1600) },
    { id: 'snap', role: 'assistant', content: '操作记录：' + '已完成。'.repeat(600), operations: [{ name: 'desktop_screenshot', status: 'succeeded', screenshot: { id: 'image', name: 'fixture.png', dataUrl: png } }] },
    ready,
    { id: 'last', role: 'assistant', content: '保留最新工具核验和回答。' },
  ];
  const { messages, historyIds, historyUserIndices } = policy.compactionHistory(items);
  assert.equal(messages.length, 5);
  assert.deepEqual(historyIds, ['first', null, 'snap', 'late', 'last']);
  assert.deepEqual(historyUserIndices, [0, 3]);
  const captures = [];
  const result = await compaction.prepareContext({ messages: [system, ...messages, latest], historyStart: 1, historyIds, historyUserIndices, capacityTokens: 6500,
    summarize: async input => { captures.push(input); return summary; } });
  assert.equal(result.checkpoint.throughId, 'snap');
  assert.equal(result.checkpoint.sourceHash, compaction.historyHash(messages.slice(0, 3)));
  assert.deepEqual(result.messages.slice(-3), [messages[3], messages[4], latest]);
  assert.ok(captures.some(input => input.messages.some(m => Array.isArray(m.content) && m.content.some(p => p.type === 'image_url'))));
  assert.deepEqual(compaction.restoreCheckpoint(messages, historyIds, result.checkpoint).messages, result.messages.slice(1, -1));
});

async function runTurn({ invalidSummary = false, forced = false, oversized = false, usedTokens = 0, cancel = false } = {}) {
  const bodies = [], events = [];
  const controller = new AbortController();
  let reads = 0, summaryRequests = 0;
  const original = [system, { role: 'user', content: '保留一个最近的历史用户限制。' }, { role: 'assistant', content: '先前普通阅读资料。'.repeat(280) }, latest];
  const promise = runtime.runModelTask({ connection: conn, messages: original, tools, signal: controller.signal, preserveTailMessages: 1,
    executeTool: async () => { reads++; return { ok: true, output: '检查 D:/fixture/input.txt\n' + '大工具结果。'.repeat(oversized ? 990 : usedTokens ? 20 : 700) }; },
    activeCompaction: { summarize: async () => { summaryRequests++; if (cancel) { controller.abort(); return new Promise(() => {}); }
      if (invalidSummary) throw Error('fixture 503'); return summary; } },
    emit: event => events.push(event), fetchImpl: async (_url, { body }) => {
      bodies.push(JSON.parse(body).messages);
      if (bodies.length === 1 && usedTokens) return sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-first', function: { name: 'read_file', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }, { usage: { prompt_tokens: usedTokens, completion_tokens: 30, total_tokens: usedTokens + 30 }, choices: [] });
      if (bodies.length === 1) return call('call-first');
      if (bodies.length === 2 && forced) return new Response(JSON.stringify({ error: { message: 'maximum context length exceeded' } }), { status: 400, headers: { 'content-type': 'application/json' } });
      return answer('按已经执行的真实结果完成。');
    } });
  if (cancel) await assert.rejects(promise, /任务已停止/);
  else assert.equal((await promise).text, '按已经执行的真实结果完成。');
  return { bodies, events, original, reads, summaryRequests };
}

test('automatic semantic compaction runs between tool rounds without replaying commands', async () => {
  const { bodies, events, original, reads, summaryRequests } = await runTurn();
  assert.ok(summaryRequests > 0);
  assert.equal(reads, 1);
  assert.deepEqual(bodies[0], original);
  assert.ok(bodies[1].some(m => typeof m.content === 'string' && m.content.includes('此前对话的压缩摘要')));
  assert.ok(bodies[1].some(m => m.content === latest.content));
  const calls = bodies[1].flatMap(m => (m.tool_calls || []).map(c => c.id));
  assert.deepEqual(bodies[1].filter(m => m.role === 'tool').map(m => m.tool_call_id), calls);
  assert.equal(events.find(e => e.type === 'context-compacted')?.stage, 'mid-turn');
});

test('HTTP 524 compacts older history and retries once with the current request intact', async () => {
  const history = Array.from({ length: 8 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: `历史阶段 ${index}：` + '需要保留的项目背景。'.repeat(360) }));
  const current = { role: 'user', content: '当前请求：修复 D:/project/main.js 中的 E123，保留这条完整需求。' };
  const bodies = [], events = []; let summaries = 0;
  const result = await runtime.runModelTask({ connection: { ...conn, contextWindowTokens: 0, retryLimit: 6 }, messages: [system, ...history, current],
    preserveTailMessages: 1, activeCompaction: { summarize: async () => { summaries++; return '摘要：保留项目目标、错误 E123 和待核对文件 D:/project/main.js。'; } },
    emit: event => events.push(event), fetchImpl: async (_url, { body }) => {
      bodies.push(JSON.parse(body).messages);
      return bodies.length === 1 ? new Response('', { status: 524 }) : answer('已按保留的当前请求完成核对。');
    } });
  assert.equal(result.text, '已按保留的当前请求完成核对。');
  assert.equal(bodies.length, 2);
  assert.ok(summaries > 0);
  assert.ok(bodies[1].length < bodies[0].length);
  assert.ok(bodies[1].some(message => typeof message.content === 'string' && message.content.includes('此前对话的压缩摘要')));
  assert.equal(bodies[1].at(-1).content, current.content);
  assert.ok(events.some(event => event.type === 'context-compacted' && event.stage === 'timeout-recovery'));
  assert.equal(events.filter(event => event.type === 'phase' && event.phase === 'retry').length, 0);
});

test('HTTP 524 takes priority over context length wording in gateway details', async () => {
  const history = [{ role: 'user', content: 'Earlier project notes. '.repeat(1400) }];
  const events = []; let requests = 0;
  await runtime.runModelTask({ connection: { ...conn, contextWindowTokens: 0 }, messages: [system, ...history, latest],
    preserveTailMessages: 1, activeCompaction: { summarize: async () => summary }, emit: event => events.push(event),
    fetchImpl: async () => ++requests === 1
      ? Response.json({ error: { message: 'gateway timeout while processing a long context window' } }, { status: 524 }) : answer('done') });
  assert.equal(requests, 2);
  assert.deepEqual(events.filter(event => event.type === 'context-compacted').map(event => event.stage), ['timeout-recovery']);
});

test('HTTP 524 recovery retains large live tool results and blocks reissued completed effects', async () => {
  const history = [{ role: 'user', content: 'Earlier project notes. '.repeat(900) }];
  const commands = [{ type: 'function', function: { name: 'run_command', parameters: { type: 'object' } } }];
  const command = id => sse({ choices: [{ delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name: 'run_command', arguments: '{"command":"fixture-check","cwd":"."}' } }] }, finish_reason: 'tool_calls' }] });
  const output = 'fixture result '.repeat(6400);
  let calls = 0, effects = 0;
  const seen = [];
  const result = await runtime.runModelTask({ connection: { ...conn, contextWindowTokens: 0 }, messages: [system, ...history, latest],
    tools: commands, preserveTailMessages: 1, activeCompaction: { summarize: async ({ messages }) => {
      assert.ok(!JSON.stringify(messages).includes('fixture result'));
      return summary;
    } }, executeTool: async () => { effects++; return { ok: true, output }; }, fetchImpl: async (_url, { body }) => {
      seen.push(JSON.parse(body).messages); calls++;
      if (calls === 1) return command('original');
      if (calls === 2) return new Response('', { status: 524 });
      if (calls === 3) return command('duplicate');
      return answer('done');
    } });
  assert.equal(result.text, 'done');
  assert.equal(calls, 4);
  assert.equal(effects, 1);
  assert.equal(JSON.parse(seen[2].find(message => message.tool_call_id === 'original').content).output, output);
  assert.equal(JSON.parse(seen[3].find(message => message.tool_call_id === 'duplicate').content).loop_replay_blocked, true);
});

test('HTTP 524 without safely compressible history stops instead of replaying the same payload', async () => {
  const events = []; let calls = 0, summaries = 0;
  await assert.rejects(runtime.runModelTask({ connection: { ...conn, contextWindowTokens: 0, retryLimit: 6 }, messages: [system, latest],
    retryDelayMs: 1,
    preserveTailMessages: 1, activeCompaction: { summarize: async () => { summaries++; return summary; } },
    emit: event => events.push(event), fetchImpl: async () => { calls++; return new Response('', { status: 524 }); } }), error => {
    assert.equal(error.httpStatus, 524);
    assert.equal(error.retryable, true);
    assert.match(error.message, /HTTP 524/);
    return true;
  });
  assert.equal(calls, 1);
  assert.equal(summaries, 0);
  assert.equal(events.filter(event => event.type === 'phase' && event.phase === 'retry').length, 0);
});

test('a second HTTP 524 after timeout compaction stops without a third identical request', async () => {
  const history = Array.from({ length: 8 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: `历史阶段 ${index}：` + '需要保留的项目背景。'.repeat(360) }));
  const events = []; let calls = 0, summaries = 0;
  await assert.rejects(runtime.runModelTask({ connection: { ...conn, contextWindowTokens: 0, retryLimit: 6 }, messages: [system, ...history, latest],
    preserveTailMessages: 1, activeCompaction: { summarize: async () => { summaries++; return summary; } },
    emit: event => events.push(event), fetchImpl: async () => { calls++; return new Response('', { status: 524 }); } }), error => {
    assert.equal(error.httpStatus, 524);
    assert.equal(error.retryable, true);
    return true;
  });
  assert.equal(calls, 2);
  assert.ok(summaries > 0);
  assert.ok(events.some(event => event.type === 'context-compacted' && event.stage === 'timeout-recovery'));
});

test('failed timeout compaction preserves the original request and does not resend it', async () => {
  const history = Array.from({ length: 8 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: `历史阶段 ${index}：` + '需要保留的项目背景。'.repeat(360) }));
  const events = []; let calls = 0;
  await assert.rejects(runtime.runModelTask({ connection: { ...conn, contextWindowTokens: 0, retryLimit: 6 }, messages: [system, ...history, latest],
    preserveTailMessages: 1, activeCompaction: { summarize: async () => { throw Error('summary unavailable'); } },
    emit: event => events.push(event), fetchImpl: async () => { calls++; return new Response('', { status: 524 }); } }), error => {
    assert.equal(error.httpStatus, 524);
    assert.equal(error.retryable, true);
    return true;
  });
  assert.equal(calls, 1);
  assert.ok(events.some(event => event.type === 'context-compaction-failed'));
  assert.ok(events.every(event => event.type !== 'context-compacted'));
});

test('HTTP 524 after a completed tool action compacts context without replaying the action', async () => {
  const history = Array.from({ length: 8 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: `历史证据 ${index}：` + '既有项目背景。'.repeat(360) }));
  const bodies = [], events = []; let calls = 0, effects = 0, summaries = 0;
  const result = await runtime.runModelTask({ connection: { ...conn, contextWindowTokens: 0, retryLimit: 6 }, messages: [system, ...history, latest],
    tools, preserveTailMessages: 1, activeCompaction: { summarize: async () => { summaries++; return '摘要：已检查项目背景；保留当前需求与已执行步骤。'; } },
    executeTool: async () => { effects++; return { ok: true, content: '实际读取结果：文件存在，错误 E123。' }; },
    emit: event => events.push(event), fetchImpl: async (_url, { body }) => {
      bodies.push(JSON.parse(body).messages); calls++;
      if (calls === 1) return call('read');
      if (calls === 2) return new Response('', { status: 524 });
      return answer('基于已有读取结果完成，不再重复读取。');
    } });
  assert.match(result.text, /不再重复读取/);
  assert.equal(calls, 3);
  assert.equal(effects, 1);
  assert.ok(summaries > 0);
  assert.ok(bodies[2].some(message => message.tool_call_id === 'read'));
  assert.ok(events.some(event => event.type === 'context-compacted' && event.stage === 'timeout-recovery'));
});

test('provider-reported usage can trigger compaction before the next model step', async () => {
  const { reads, summaryRequests, events } = await runTurn({ usedTokens: 5500 });
  assert.equal(reads, 1);
  assert.ok(summaryRequests > 0);
  assert.ok(events.some(e => e.type === 'context-compacted' && e.stage === 'mid-turn'));
});

test('automatic failure keeps raw request context and completes when it still fits', async () => {
  const { bodies, events, reads, summaryRequests } = await runTurn({ invalidSummary: true, usedTokens: 5500 });
  assert.equal(reads, 1);
  assert.equal(summaryRequests, 1);
  assert.ok(events.some(e => e.type === 'context-compaction-failed' && /保留原聊天/.test(e.message)));
  assert.ok(events.every(e => e.type !== 'context-compacted'));
  assert.ok(bodies[1].some(m => m.tool_call_id === 'call-first'));
});

test('cancelling a mid-turn compaction never sends the next task request or reports failure', async () => {
  const { bodies, events, reads, summaryRequests } = await runTurn({ cancel: true });
  assert.equal(reads, 1);
  assert.equal(summaryRequests, 1);
  assert.equal(bodies.length, 1);
  assert.ok(events.every(e => !['context-compacted', 'context-compaction-failed'].includes(e.type)));
});

test('provider window rejection uses semantic retry without replaying an earlier tool', async () => {
  const { bodies, events, reads, summaryRequests } = await runTurn({ forced: true, usedTokens: 1 });
  assert.equal(bodies.length, 3);
  assert.equal(reads, 1);
  assert.ok(summaryRequests > 0);
  assert.ok(events.some(e => e.type === 'context-compacted' && e.stage === 'provider-limit'));
  assert.ok(bodies[2].some(m => m.tool_call_id === 'call-first'));
  const assistant = bodies[2].findIndex(m => m.tool_calls?.[0]?.id === 'call-first');
  assert.equal(bodies[2][assistant + 1]?.tool_call_id, 'call-first');
});

test('after pre-turn failure the same route does not reattempt summary in each later step', async () => {
  let fetches = 0, summaryRequests = 0;
  const r = await runtime.runModelTask({ connection: conn, messages: [system, { role: 'assistant', content: '大历史内容。'.repeat(600) }, latest], tools,
    executeTool: async () => ({ ok: true, report: '大工具结果。'.repeat(560) }), preserveTailMessages: 1,
    activeCompaction: { initialFailure: true, summarize: async () => { summaryRequests++; return summary; } },
    fetchImpl: async () => fetches++ ? answer('保留已完成的步骤。') : call('read') });
  assert.equal(r.operations, 1);
  assert.equal(fetches, 2);
  assert.equal(summaryRequests, 0);
});
