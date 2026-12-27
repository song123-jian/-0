import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { messageContentParts } from '../src/lib/message-presentation.js';

const require = createRequire(import.meta.url);
const { runModelTask } = require('../electron/agent-runtime.cjs');
const { createModelRecovery } = require('../electron/model-recovery.cjs');
const { DEFAULT_CONNECTION, normalizeConnection } = require('../electron/model-connection.cjs');
const { normalizeLibrary } = require('../electron/conversations.cjs');
const connection = { endpoint: 'http://127.0.0.1/v1/chat/completions', model: 'fixture', apiKey: 'fixture', retryLimit: 6 };
const reply = message => Response.json({ choices: [{ message }] });
const task = options => runModelTask({ connection, messages: [], retryDelayMs: 1, ...options });
const tools = [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object' } } }];
const toolMessage = { content: '先检查文件。', tool_calls: [{ id: 'read', type: 'function', function: { name: 'read_file', arguments: '{}' } }] };

test('six retries recover on request seven for transient service statuses that are safe to replay unchanged', async () => {
  let calls = 0; const events = [];
  const result = await task({ emit: event => events.push(event), fetchImpl: async () => ++calls <= 6
    ? new Response('', { status: [429, 502, 503, 504][(calls - 1) % 4] }) : reply({ content: '完成' }) });
  assert.equal(calls, 7); assert.equal(result.text, '完成');
  assert.equal(events.filter(event => event.type === 'phase' && event.phase === 'retry').length, 6);
  assert.equal(events.filter(event => event.type === 'request-metrics').length, 7);
});

test('HTTP 524 remains explicitly retryable when automatic retries are disabled', async () => {
  let calls = 0;
  await assert.rejects(task({ connection: { ...connection, retryLimit: 0 }, fetchImpl: async () => { calls++; return new Response('', { status: 524 }); } }), error => {
    assert.equal(error.httpStatus, 524);
    assert.equal(error.retryable, true);
    assert.match(error.message, /上游.*超时.*HTTP 524/);
    assert.match(error.message, /连接测试只确认短请求/);
    return true;
  });
  assert.equal(calls, 1);
});

test('legacy low-level calls honor direct retry budgets for HTTP 503', async () => {
  for (const [limit, expected] of [[0, 1], [1, 2], [2, 3], [6, 7], [8, 9]]) {
    let calls = 0;
    await assert.rejects(task({ connection: { ...connection, retryLimit: limit }, fetchImpl: async () => {
      calls++; return new Response('', { status: 503 });
    } }), /HTTP 503/);
    assert.equal(calls, expected);
  }
});

test('desktop default is nine recoveries and explicitly accepts zero through ten', async () => {
  assert.equal(normalizeConnection(DEFAULT_CONNECTION).retryLimit, 9);
  for (let limit = 0; limit <= 10; limit++) assert.equal(normalizeConnection({ ...DEFAULT_CONNECTION, retryLimit: limit }).retryLimit, limit);
  assert.equal(normalizeConnection({ ...DEFAULT_CONNECTION, retryLimit: 11 }).retryLimit, 10);
  assert.equal(normalizeConnection({ ...DEFAULT_CONNECTION, retryLimit: 999 }).retryLimit, 10);

  for (const [retryLimit, expected] of [[9, 10], [10, 11]]) {
    const recovery = createModelRecovery({ retryLimit, sleep: async () => {} });
    const events = [];
    let calls = 0;
    await assert.rejects(task({ connection: { ...connection, retryLimit, recovery }, emit: event => events.push(event), fetchImpl: async () => {
      calls++;
      return Response.json({ error: { code: 'server_is_overloaded' } }, { status: 503 });
    } }), error => error.resumable && error.message.includes(retryLimit + '/' + retryLimit));
    assert.equal(calls, expected);
    assert.equal(recovery.snapshot().retriesStarted, retryLimit);
    const last = events.filter(event => event.type === 'request-metrics').at(-1);
    assert.deepEqual([last.serviceErrorCode, last.requestResult, last.recoveryStopReason], ['server_is_overloaded', 'rejected', 'budget-exhausted']);
  }
});

test('shared desktop recovery keeps an unclassified HTTP 503 to one request', async () => {
  const recovery = createModelRecovery({ sleep: async () => assert.fail('bare 503 cannot enter backoff') });
  const events = [];
  let calls = 0;
  await assert.rejects(task({ connection: { ...connection, retryLimit: 9, recovery }, emit: event => events.push(event), fetchImpl: async () => {
    calls++; return new Response('', { status: 503 });
  } }), error => error.resumable && /请求结果未确认/.test(error.message));
  assert.equal(calls, 1);
  assert.equal(recovery.snapshot().retriesStarted, 0);
  assert.equal(events.find(event => event.type === 'request-metrics').recoveryStopReason, 'retry-unsafe');
});

test('authentication, other statuses, and unidentified or invalid responses never retry', async () => {
  const failures = [
    ...[400, 401, 403, 404, 500].map(status => () => new Response('', { status })),
    () => Response.json({ error: { message: 'Upstream authentication failed' } }, { status: 502 }),
    () => Response.json({ error: { code: 'invalid_api_key' } }, { status: 503 }),
    () => Response.json({ error: { message: 'Upstream authentication failed' } }, { status: 524 }),
    () => new Response('data: {"choices":\n\n', { headers: { 'content-type': 'text/event-stream' } }),
    () => { throw new TypeError('fetch failed'); },
  ];
  for (const failure of failures) {
    let calls = 0;
    await assert.rejects(task({ fetchImpl: async () => { calls++; return failure(); } }));
    assert.equal(calls, 1);
  }
});

test('transient connection reset after a tool result retries only the unsent-response round', async () => {
  let calls = 0, effects = 0; const bodies = [], events = [];
  const result = await task({ tools, executeTool: async () => { effects++; return { ok: true, content: '真实读取结果' }; }, emit: event => events.push(event),
    fetchImpl: async (_url, options) => {
      calls++; bodies.push(options.body);
      if (calls === 1) return reply(toolMessage);
      if (calls === 2) throw new TypeError('fetch failed', { cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }) });
      return reply({ content: '已沿用已有工具结果完成' });
    } });
  assert.equal(result.text, '先检查文件。\n\n已沿用已有工具结果完成');
  assert.equal(effects, 1); assert.equal(calls, 3); assert.equal(bodies[1], bodies[2]);
  assert.ok(events.some(e => e.type === 'operation' && e.operation.title === '网络连接自动重试'));
});

test('network errors expose a sanitized cause and honor the configured retry limit', async () => {
  let calls = 0;
  await assert.rejects(task({ connection: { ...connection, apiKey: 'secret-credential', retryLimit: 1 },
    fetchImpl: async () => { calls++; throw new TypeError('fetch failed secret-credential', { cause: Object.assign(new Error('secret-credential'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) }); },
  }), error => { assert.match(error.message, /UND_ERR_CONNECT_TIMEOUT/); assert.ok(!error.message.includes('secret-credential')); return true; });
  assert.equal(calls, 2);
});

test('certificate errors before and after response headers never trigger transport retries', async () => {
  for (const afterHeaders of [false, true]) {
    let calls = 0;
    await assert.rejects(task({ fetchImpl: async () => {
      calls++;
      const error = new TypeError('fetch failed', { cause: Object.assign(new Error('failure'), { code: 'CERT_HAS_EXPIRED' }) });
      if (!afterHeaders) throw error;
      return new Response(new ReadableStream({ start(controller) { controller.error(error); } }), { headers: { 'content-type': 'text/event-stream' } });
    } }));
    assert.equal(calls, 1);
  }
});

test('early SSE EOF retries only the interrupted sample and keeps earlier confirmed text', async () => {
  const bodies = [], events = [], partials = [];
  let effects = 0;
  const result = await task({ tools, emit: event => events.push(event), onPartialText: text => partials.push(text),
    executeTool: async () => { effects++; return { ok: true, content: 'read result' }; },
    fetchImpl: async (_url, options) => {
      bodies.push(options.body);
      if (bodies.length === 1) return reply(toolMessage);
      if (bodies.length !== 2) return reply({ content: '最终回复。' });
      const frames = ['中断草稿', '尚在缓冲'].map(content =>
        'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n');
      return new Response(frames.join(''), { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  assert.equal(effects, 1);
  assert.equal(bodies.length, 3);
  assert.equal(bodies[1], bodies[2]);
  assert.equal(result.text, '先检查文件。\n\n最终回复。');
  assert.ok(events.some(event => event.type === 'replace-content' && event.text === '先检查文件。'));
  assert.ok(events.some(event => event.type === 'request-metrics' && event.networkErrorCode === 'MODEL_STREAM_INTERRUPTED'));
  assert.ok(partials.includes('中断草稿尚在缓冲'));
});

test('disabled retries still report an interrupted sample as resumable', async () => {
  const partials = [], events = [];
  let calls = 0;
  await assert.rejects(task({ connection: { ...connection, retryLimit: 0 }, emit: event => events.push(event),
    onPartialText: text => partials.push(text),
    fetchImpl: async () => {
      calls++;
      return new Response('data: {"choices":[{"delta":{"content":"临时正文"}}]}\n\n',
        { headers: { 'content-type': 'text/event-stream' } });
    },
  }), { retryable: true, resumable: true });
  assert.equal(calls, 1);
  assert.equal(partials.at(-1), '临时正文');
  assert.ok(!events.some(event => event.type === 'replace-content' && event.text === ''));
});

test('network recovery blocks a completed command followed by a separate file write', async () => {
  const command = { name: 'run_command', arguments: '{"command":"Add-Content report.txt once"}' };
  const write = { name: 'write_file', arguments: '{"path":"other.txt","content":"done"}' };
  const verify = { name: 'run_command', arguments: '{"command":"npm test"}' };
  const call = (id, fn) => ({ id, type: 'function', function: fn });
  const executions = [];
  let sample = 0;
  const result = await task({
    tools: [command.name, write.name].map(name => ({ type: 'function', function: { name } })),
    workspaceRoot: process.cwd(),
    executeTool: async (name, args) => {
      executions.push(args.command || name);
      return { ok: true, content: name + ' finished' };
    },
    fetchImpl: async (_url, options) => {
      sample++;
      if (sample === 1) return reply({ tool_calls: [
        call('original_command', command), call('original_verification', verify), call('original_write', write),
      ] });
      if (sample === 2) throw Error('net::ERR_CONNECTION_CLOSED');
      if (sample === 3) return reply({ tool_calls: [call('duplicate_command', command), call('verify_fresh_write', verify)] });
      const messages = JSON.parse(options.body).messages.filter(message => message.role === 'tool');
      assert.deepEqual(messages.map(message => message.tool_call_id), [
        'original_command', 'original_verification', 'original_write', 'duplicate_command', 'verify_fresh_write',
      ]);
      assert.equal(JSON.parse(messages[3].content).cached_result?.content, 'run_command finished');
      assert.equal(JSON.parse(messages[4].content).ok, true);
      return reply({ content: '已核对原结果' });
    },
  });
  assert.deepEqual(executions, ['Add-Content report.txt once', 'npm test', 'write_file', 'npm test']);
  assert.equal(result.text, '已核对原结果');
});

test('header, chunk and SSE idle watchdogs retry without restarting the task', async () => {
  for (const [code, timeout, stall] of [
    ['MODEL_HEADERS_TIMEOUT', { headersMs: 20 }, () => new Promise(() => {})],
    ['MODEL_CHUNK_TIMEOUT', { chunkMs: 20 }, () => new Response(new ReadableStream(), { headers: { 'content-type': 'application/json' } })],
    ['MODEL_SSE_IDLE', { initialSseIdleMs: 20, sseIdleMs: 20 }, () => new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } })],
  ]) {
    const events = [];
    let calls = 0;
    const result = await task({
      connection: { ...connection, retryLimit: 1 },
      requestTimeouts: timeout,
      emit: event => events.push(event),
      fetchImpl: async () => ++calls === 1 ? stall() : reply({ content: '恢复' }),
    });
    assert.equal(calls, 2);
    assert.equal(result.text, '恢复');
    assert.ok(events.some(event => event.type === 'request-metrics' && event.networkErrorCode === code));
  }
});

test('recoverable legacy errors mark only the original failed reply as resumable', () => {
  const offline = '模型网络请求失败（ERR_CONNECTION_CLOSED）。请检查网络、代理和服务可用性；已完成的操作与工具结果保留。';
  const interrupted = '模型响应流提前中断；尚未执行本轮未完整返回的操作。';
  const messages = [offline, interrupted, offline.replace('ERR_CONNECTION_CLOSED', 'CERT_HAS_EXPIRED'),
    offline + '额外文字', '上下文容量不足：请求未发送。', offline].map((error, index) => ({
    id: 'legacy-' + index, role: 'assistant', content: '', error, ...(index === 5 && { contextAction: true }),
  }));
  const saved = normalizeLibrary({ conversations: [{ id: 'chat', messages }] }).conversations[0].messages;
  assert.deepEqual(saved.map(item => Boolean(item.resumable)), [true, true, false, false, false, false]);
});

test('Chromium transient network failures retry and certificate failures retain a useful cause', async () => {
  let calls = 0;
  const result = await task({ fetchImpl: async () => { if (++calls === 1) throw Error('net::ERR_CONNECTION_RESET'); return reply({ content: '连接已恢复' }); } });
  assert.equal(result.text, '连接已恢复'); assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(task({ fetchImpl: async () => { calls++; throw Error('net::ERR_CERT_AUTHORITY_INVALID'); } }), /ERR_CERT_AUTHORITY_INVALID/);
  assert.equal(calls, 1);
});

test('cancelling retry backoff prevents the next request', async () => {
  const controller = new AbortController(); let calls = 0;
  await assert.rejects(task({ signal: controller.signal, emit: event => {
    if (event.type === 'phase' && event.phase === 'retry') controller.abort();
  }, fetchImpl: async () => { calls++; return new Response('', { status: 429 }); } }), /停止/);
  assert.equal(calls, 1);
});

test('a service failure after returned text or a tool result stops without replay', async () => {
  for (const status of [504, 524]) {
    for (const withTool of [false, true]) {
      let calls = 0, effects = 0;
      await assert.rejects(task({ tools: withTool ? tools : undefined, goal: withTool ? null : {}, maxRounds: 3,
        executeTool: async () => { effects++; return { ok: true }; }, fetchImpl: async () => ++calls === 1
          ? reply(withTool ? toolMessage : { content: '已返回的进展' }) : new Response('', { status }),
      }), new RegExp(`HTTP ${status}`));
      assert.equal(calls, 2); assert.equal(effects, withTool ? 1 : 0);
    }
  }
});

test('recorded final-answer boundary survives history normalization without losing source content', async () => {
  let calls = 0;
  const result = await task({ tools, executeTool: async () => ({ ok: true }), fetchImpl: async () =>
    reply(++calls === 1 ? toolMessage : { content: '最后答复。' }) });
  assert.equal(result.text, '先检查文件。\n\n最后答复。');
  const message = { id: 'answer', role: 'assistant', content: result.text, finalContentOffset: result.finalContentOffset };
  const readHistory = entry => normalizeLibrary({ conversations: [{ id: 'chat', messages: [entry] }] }).conversations[0].messages[0];
  const saved = readHistory(message);
  assert.equal(saved.content, result.text);
  assert.equal(saved.finalContentOffset, result.finalContentOffset);
  assert.deepEqual(messageContentParts(saved), { activity: '先检查文件。', answer: '最后答复。' });

  const cases = [
    { offset: 0, retained: true, parts: { activity: '', answer: result.text } },
    // A boundary at the end records that there is no separate final answer.
    { offset: result.text.length, retained: true, parts: { activity: result.text, answer: '' } },
    ...[-1, 1.5, 99999, '0'].map(offset => ({ offset, retained: false, parts: { activity: '', answer: result.text } })),
  ];
  for (const { offset, retained, parts } of cases) {
    const entry = { ...message, finalContentOffset: offset };
    const history = readHistory(entry);
    const label = 'offset ' + JSON.stringify(offset);
    assert.equal(history.content, result.text, label);
    assert.equal(Object.hasOwn(history, 'finalContentOffset'), retained, label);
    if (retained) assert.equal(history.finalContentOffset, offset, label);
    assert.deepEqual(messageContentParts(entry), parts, label);
    assert.deepEqual(messageContentParts(history), parts, label);
  }
});

test('streamed progress and failed/cancelled partial answers remain readable', () => {
  const message = { content: '仍在工作', finalContentOffset: 2 };
  assert.deepEqual(messageContentParts({ ...message, pending: true }), { activity: '仍在工作', answer: '' });
  for (const state of [{ error: '失败' }, { cancelled: true }]) {
    assert.deepEqual(messageContentParts({ ...message, ...state }), { activity: '', answer: '仍在工作' });
  }
});
