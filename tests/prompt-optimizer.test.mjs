import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPromptOptimizer } from '../electron/prompt-optimizer.cjs';

const input = { id: randomUUID(), text: '整理 附件三，保留原路径。', mode: 'main', model: 'chosen-model' };
const target = { endpoint: 'http://127.0.0.1/v1/chat/completions', model: input.model, apiKey: 'fixture-only', reasoning_effort: 'high', reportUsage: true };
const optimized = '请整理附件三，并保留原路径。';
const token = '[[SCODEX_REF:1]]';
const maskedInput = input.text.replace('附件三', token);
const maskedOutput = optimized.replace('附件三', token);
const output = JSON.stringify({ text: maskedOutput });
const approved = '{"approved":true}';
const payload = options => JSON.parse(JSON.parse(options.body).messages.at(-1).content);
const reply = (content, finish_reason = 'stop', extra = {}) => Response.json({ choices: [{ message: { content, ...extra }, finish_reason }] });
const tick = () => new Promise(resolve => setImmediate(resolve));

function service({ fetchImpl, authorize = async () => {}, selected = target, ...options } = {}) {
  return createPromptOptimizer({
    connection: async (mode, model) => {
      assert.equal(mode, 'main'); assert.equal(model, input.model);
      return selected;
    }, authorize, fetchImpl, ...options,
  });
}

test('rewrite and review use the same authorized model, with just the draft and masked references', async () => {
  let authorized = 0;
  const sent = [];
  const optimizer = service({ authorize: async route => { assert.deepEqual([route.endpoint, route.model, route.proxyUrl], [target.endpoint, target.model, target.proxyUrl]); authorized++; },
    fetchImpl: async (url, options) => {
      assert.equal(authorized, 1);
      sent.push({ url, options, body: JSON.parse(options.body) });
      return reply(sent.length === 1 ? output : approved);
    },
  });
  assert.deepEqual(await optimizer.request({ ...input, attachments: ['PRIVATE'], history: ['PRIVATE'], context: 'PRIVATE' }), { text: optimized });
  assert.equal(authorized, 1);
  assert.equal(sent.length, 2);
  for (const { url, options, body } of sent) {
    assert.equal(url, target.endpoint); assert.equal(options.method, 'POST');
    assert.equal(options.headers.authorization, 'Bearer ' + target.apiKey);
    assert.equal(options.redirect, 'error'); assert.equal(options.allowTransportFallback, false);
    assert.equal(body.model, input.model); assert.equal(body.stream, true); assert.equal(body.max_tokens, 1024);
    assert.deepEqual(Object.keys(body).sort(), ['max_tokens', 'messages', 'model', 'stream']);
    assert.deepEqual(body.messages.map(message => message.role), ['system', 'user']);
    assert.doesNotMatch(options.body, /附件三|PRIVATE/);
  }
  assert.deepEqual(payload(sent[0].options), { draft: maskedInput, references: { [token]: 'attachment' } });
  assert.deepEqual(payload(sent[1].options), { original: maskedInput, candidate: maskedOutput });
});

test('an open-ended brief is applied only after the standalone review approves the candidate', async () => {
  const draft = '检查一遍代码质量，并给出合理的改进方案。';
  const brief = '检查代码质量并给出改进方案：\n1. 检查规范、结构和可靠性。\n2. 按影响列出问题及位置。\n3. 给出可验证的建议，不直接修改。';
  const sent = [];
  const optimizer = service({ fetchImpl: async (_, options) => {
    sent.push(payload(options));
    return reply(sent.length === 1 ? JSON.stringify({ text: brief }) : approved);
  } });
  assert.deepEqual(await optimizer.request({ ...input, text: draft }), { text: brief });
  assert.deepEqual(sent, [{ draft }, { original: draft, candidate: brief }]);
});

test('the rewrite contract structures multiple conditions regardless of topic and preserves explicit limits', async () => {
  const drafts = [
    '累计到244,800 token就压缩，压完归零再累计，次数不限',
    '导出订单，按月分文件，金额保留2位小数，只改导出别动原数据',
    'CSV 是什么？',
  ];
  let contract;
  const optimizer = service({ fetchImpl: async (_, options) => {
    const [systemMessage, userMessage] = JSON.parse(options.body).messages;
    contract = systemMessage.content;
    assert.deepEqual(JSON.parse(userMessage.content), { draft: drafts.shift() });
    return reply('{"text":null}');
  } });
  for (const draft of [...drafts]) assert.deepEqual(await optimizer.request({ ...input, text: draft }), { text: null });
  assert.equal(drafts.length, 0);
  assert.match(contract, /可独立验收[\s\S]*细节已经明确[\s\S]*分条/);
  assert.match(contract, /达到阈值[\s\S]*恰好等于/);
  assert.match(contract, /简短问题[\s\S]*保持简洁/);
  assert.match(contract, /可选[\s\S]*不写成命令/);
});

test('formatting a terminal punctuation mark alone does not replace the draft', async () => {
  for (const [text, cosmetic] of [['检查代码质量。', '检查代码质量！'], ['Review the code', '  Review the code.  ']]) {
    const optimizer = service({ fetchImpl: async () => reply(JSON.stringify({ text: cosmetic })) });
    assert.deepEqual(await optimizer.request({ ...input, text }), { text: null });
  }
  const text = '只检查 src/main.js，不修改';
  const clearer = '请检查 src/main.js，并列出发现的问题；不要修改文件。';
  const optimizer = service({ fetchImpl: async (_, options) => reply(payload(options).draft
    ? JSON.stringify({ text: clearer.replace('src/main.js', token) }) : approved) });
  assert.deepEqual(await optimizer.request({ ...input, text }), { text: clearer });
});

test('invalid input, denied network approval or invalid route cannot reach the model', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return reply(output); };
  const optimizer = service({ fetchImpl });
  for (const text of ['', '\n ', '/compact', 'x'.repeat(24001)]) await assert.rejects(optimizer.request({ ...input, text }), /输入/);
  await assert.rejects(service({ fetchImpl, authorize: async () => { throw new Error('权限拒绝'); } }).request(input), /权限拒绝/);
  for (const selected of [{ ...target, endpoint: 'http://example.invalid/v1/chat/completions' }, { ...target, model: 'other-model' }]) {
    await assert.rejects(service({ fetchImpl, selected }).request(input), /模型连接无效/);
  }
  assert.equal(calls, 0);
});

test('malformed, empty, truncated, tool and oversized results cannot replace a draft', async () => {
  const cases = [reply('{"text":"  "}'), reply('not json'), reply('{"text":"/plan"}'), reply(output, 'length'),
    reply(output, 'tool_calls', { tool_calls: [{ id: 'unexpected', type: 'function', function: { name: 'test', arguments: '{}' } }] }),
    new Response(new Uint8Array(4 * 1024 * 1024 + 1), { headers: { 'content-type': 'application/json' } })];
  const optimizer = service({ fetchImpl: async () => cases.shift() });
  for (const hint of [/格式/, /格式/, /格式/, /未完成/, /格式/, /格式/]) await assert.rejects(optimizer.request(input), hint);
  const noOp = [reply('{"text":null}'), reply(JSON.stringify({ text: maskedInput }))];
  for (const response of noOp) assert.deepEqual(await service({ fetchImpl: async () => response }).request(input), { text: null });
});

test('uses saved Responses and Messages protocols without changing model or budget', async () => {
  const fixtures = [
    { protocol: 'responses', path: '/v1/responses', header: 'authorization', value: 'Bearer ' + target.apiKey, tokenField: 'max_output_tokens',
      response: content => ({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: content }] }] }) },
    { protocol: 'anthropic', path: '/v1/messages', header: 'x-api-key', value: target.apiKey, tokenField: 'max_tokens',
      response: content => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: content }] }) },
  ];
  for (const fixture of fixtures) {
    const sent = [];
    const optimizer = service({ selected: { ...target, apiProtocol: fixture.protocol }, fetchImpl: async (url, options) => {
      sent.push({ url, headers: options.headers, body: JSON.parse(options.body) });
      return Response.json(fixture.response(sent.length === 1 ? output : approved));
    } });
    assert.deepEqual(await optimizer.request(input), { text: optimized });
    assert.equal(sent.length, 2);
    for (const { url, headers, body } of sent) {
      assert.equal(new URL(url).pathname, fixture.path); assert.equal(headers[fixture.header], fixture.value);
      assert.equal(body.model, target.model); assert.equal(body[fixture.tokenField], 1024);
      assert.equal(body.stream, false); assert.equal(body.tools, undefined);
      if (fixture.protocol === 'responses') assert.equal(body.store, false);
    }
  }
});

test('a long accepted draft keeps the prior maximum budget', async () => {
  let sent;
  const long = '保持输入。'.repeat(4800);
  const optimizer = service({ fetchImpl: async (_, options) => {
    sent = JSON.parse(options.body); return reply('{"text":null}');
  } });
  assert.deepEqual(await optimizer.request({ ...input, text: long }), { text: null });
  assert.equal(sent.max_tokens, 8192); assert.deepEqual(JSON.parse(sent.messages.at(-1).content), { draft: long });
});

test('an explicit finish yields the verified rewrite and closes the open stream without waiting for usage', async () => {
  let closed = false;
  const stream = new ReadableStream({ start(controller) {
    controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ choices: [{ delta: { content: output }, finish_reason: 'stop' }] }) + '\n\n'));
  }, cancel() { closed = true; } });
  const optimizer = service({ fetchImpl: async (_, options) => payload(options).draft ? new Response(stream, { headers: { 'content-type': 'text/event-stream' } }) : reply(approved), timeoutMs: 500 });
  assert.deepEqual(await optimizer.request(input), { text: optimized });
  await tick(); assert.equal(closed, true);
});

test('rate limit and gateway timeout report once without reading the error body or falling back', async () => {
  const outcomes = [[429, /限流.*429/], [524, /超时.*524/], [401, /密钥/]];
  for (const [status, hint] of outcomes) {
    let calls = 0, closed = false;
    const optimizer = service({ fetchImpl: async () => {
      calls++;
      return new Response(new ReadableStream({ cancel() { closed = true; } }), { status, headers: { 'retry-after': '1' } });
    } });
    await assert.rejects(optimizer.request(input), hint);
    await tick(); assert.equal(calls, 1); assert.equal(closed, true);
  }
});

test('cancelling only the active job closes late responses and a timed out job aborts its backend', async () => {
  let resolveResult, activeSignal, closed = false, calls = 0;
  const optimizer = service({ fetchImpl: async (_, options) => {
    activeSignal = options.signal;
    if (++calls === 1) return new Promise(resolve => { resolveResult = resolve; });
    return reply(calls === 2 ? output : approved);
  } });
  const pending = optimizer.request(input);
  await tick();
  await assert.rejects(optimizer.request({ ...input, id: randomUUID() }), /正在优化/);
  assert.equal(optimizer.cancel(randomUUID()), false);
  assert.equal(optimizer.cancel(input.id), true);
  assert.equal(activeSignal.aborted, true);
  assert.deepEqual(await pending, { cancelled: true });
  assert.deepEqual(await optimizer.request({ ...input, id: randomUUID() }), { text: optimized });
  resolveResult(new Response(new ReadableStream({ cancel() { closed = true; } })));
  await tick(); assert.equal(closed, true);
  const timed = service({ timeoutMs: 25, fetchImpl: (_, { signal }) => { activeSignal = signal; return new Promise(() => {}); } });
  await assert.rejects(timed.request(input), /超时/);
  assert.equal(activeSignal.aborted, true);
});

test('a contradictory rewrite cannot replace a diagnostic draft or escalate its authorization', async () => {
  const draft = '请求未发送，指令与工具结果均未丢弃。先核对情况，只给方案，暂不切换模型。';
  const candidate = '请求已发送，但指令和工具结果已丢弃。立即切换模型，然后给出方案。';
  const requests = [];
  const optimizer = service({ fetchImpl: async (_, options) => {
    const { messages } = JSON.parse(options.body);
    const payload = JSON.parse(messages.at(-1).content);
    requests.push(payload);
    return reply(JSON.stringify(requests.length === 1 ? { text: candidate } : { approved: false }));
  } });
  await assert.rejects(optimizer.request({ ...input, text: draft }), /原文已保留/);
  assert.deepEqual(requests, [{ draft }, { original: draft, candidate }]);
});

test('draft reference tokens reject duplicates before a rewrite is reviewed', async () => {
  const draft = '请对照附件1和截图2，仅汇报。';
  let checks = 0;
  const optimizer = service({ fetchImpl: async (_, options) => {
    const payload = JSON.parse(JSON.parse(options.body).messages.at(-1).content);
    if (payload.candidate) checks++;
    const [first, second] = Object.keys(payload.references ?? { 附件1: '', 截图2: '' });
    return reply(JSON.stringify({ text: '请对照' + first + '与' + second + '（重复引用' + first + '），仅汇报。' }));
  } });
  await assert.rejects(optimizer.request({ ...input, text: draft }), /引用|路径|附件/);
  assert.equal(checks, 0);
});

test('missing or unknown placeholders cannot replace originals or reach review', async () => {
  for (const text of ['请整理原文。', '请整理' + token + '和[[SCODEX_REF:2]]。']) {
    let calls = 0;
    const optimizer = service({ fetchImpl: async () => { calls++; return reply(JSON.stringify({ text })); } });
    await assert.rejects(optimizer.request(input), /原文引用/);
    assert.equal(calls, 1);
  }
});

test('restores quoted Windows paths, code and ordered references byte for byte', async () => {
  const path = '"D:\\Tiae\\Trae CN\\notes.md"';
  const code = '```js\nconst count = 42;\n```';
  const draft = '核对' + path + '和截图2，再比较代码：\n' + code;
  const optimizer = service({ fetchImpl: async (_, options) => {
    assert.doesNotMatch(options.body, /Trae CN|count = 42|截图2/);
    const sent = payload(options);
    if (!sent.draft) {
      assert.equal(sent.original, '核对[[SCODEX_REF:1]]和[[SCODEX_REF:2]]，再比较代码：\n[[SCODEX_REF:3]]');
      return reply(approved);
    }
    const [file, image, snippet] = Object.keys(sent.references);
    assert.deepEqual(Object.values(sent.references), ['path', 'attachment', 'code']);
    return reply(JSON.stringify({ text: '1. 核对' + file + '和' + image + '。\n2. 比较代码：\n' + snippet }));
  } });
  assert.deepEqual(await optimizer.request({ ...input, text: draft }), { text: '1. 核对' + path + '和截图2。\n2. 比较代码：\n' + code });
});

test('malformed review verdicts keep the original draft', async () => {
  for (const verdict of ['{"approved":"true"}', '{"approved":true,"text":"override"}', 'not json']) {
    const optimizer = service({ fetchImpl: async (_, options) => reply(payload(options).draft ? output : verdict) });
    await assert.rejects(optimizer.request(input), /原文已保留/);
  }
});

test('cancellation while checking meaning aborts review and discards the candidate', async () => {
  let reviewSignal;
  const optimizer = service({ fetchImpl: async (_, options) => {
    if (payload(options).draft) return reply(output);
    reviewSignal = options.signal;
    return new Promise(() => {});
  } });
  const result = optimizer.request(input);
  await tick();
  assert.ok(reviewSignal);
  assert.equal(optimizer.cancel(input.id), true);
  assert.equal(reviewSignal.aborted, true);
  assert.deepEqual(await result, { cancelled: true });
});
