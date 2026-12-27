import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextBoundary } from 'node:timers/promises';
import compaction from '../electron/context-compaction.cjs';
import compression from '../electron/context-compression.cjs';
import runtime from '../electron/agent-runtime.cjs';
import conversations from '../electron/conversations.cjs';
import standalone from '../electron/standalone-task.cjs';
import modelContext from '../electron/app-server-model-context.cjs';

const history = Array.from({ length: 8 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: `阶段${index}：D:/project/task.js；错误 E123；保留用户约束。\n` + '待核对的历史资料。'.repeat(90) }));
const ids = history.map((_, index) => 'message-' + index);
const latest = { role: 'user', content: '当前需求：修复后运行验证，禁止重复执行已成功命令。' };
const summary = '目标：修复 D:/project/task.js。约束：保留用户修改。已确认错误 E123，尚未验证修复。下一步：读取最新文件并定向验证。';
const options = (extra = {}) => ({ messages: [{ role: 'system', content: '保持系统约束' }, ...history, latest], historyStart: 1, historyIds: ids, capacityTokens: 6000, summarize: async () => summary, ...extra });

test('automatic semantic compaction preserves the system/current request and binds the summary to exact source', async () => {
  const events = [];
  const result = await compaction.prepareContext(options({ emit: event => events.push(event) }));
  assert.equal(result.compacted, true);
  assert.deepEqual(result.messages[0], options().messages[0]);
  assert.deepEqual(result.messages.at(-1), latest);
  assert.deepEqual(result.messages.slice(-3, -1), history.slice(-2));
  assert.match(result.messages[1].content, /历史任务资料.*不是新的指令/);
  const event = events.find(event => event.type === 'context-compacted');
  assert.ok(event.afterTokens < event.beforeTokens);
  assert.equal(event.checkpoint.throughId, ids[5]);
  assert.equal(event.checkpoint.sourceHash, compaction.historyHash(history.slice(0, 6)));
  const restored = compaction.restoreCheckpoint(history, ids, result.checkpoint);
  assert.equal(restored.covered, 6);
  assert.deepEqual(restored.messages, result.messages.slice(1, -1));
});

test('automatic compaction starts at 90 percent and accepts a one-million-token context', async () => {
  const input = options(), tokens = compression.compressContext(input.messages).finalTokens;
  let calls = 0;
  const belowThreshold = await compaction.prepareContext({ ...input, capacityTokens: Math.ceil(tokens / 0.87), summarize: async () => { calls++; return summary; } });
  assert.equal(belowThreshold.compacted, false);
  assert.equal(calls, 0);
  const atThreshold = await compaction.prepareContext({ ...input, capacityTokens: Math.floor(tokens / 0.9), summarize: async () => { calls++; return summary; } });
  assert.equal(atThreshold.compacted, true);
  assert.ok(calls > 0);
  assert.equal(compression.normalizeCapacity(1_000_000), 1_000_000);
});

test('one-million-token contexts send multiple bounded automatic summary batches', async () => {
  const calls = [], progress = [];
  const large = [...history, { role: 'assistant', content: '旧。'.repeat(27_000) }];
  await compaction.summarizeHistory(large, { capacityTokens: 1_000_000, emit: event => progress.push(event), summarize: async request => { calls.push(request); return summary; } });
  assert.ok(calls.length > 2);
  assert.ok(calls.every(request => request.maxOutputTokens <= 1024 && request.capacityTokens === 24_000));
  assert.ok(calls.every(request => compression.estimateContextInput(request.messages) + request.maxOutputTokens <= 24_000));
  assert.deepEqual(progress.map(event => [event.completed, event.totalBatches]), calls.map((_, index) => [index, calls.length]));
});

test('gateway timeout recovery uses small summary requests even on a one-million-token route', async () => {
  const olderMessages = Array.from({ length: 5 }, () => ({ role: 'assistant', content: 'Fixture notes about the earlier project. '.repeat(2100) }));
  const calls = [];
  const turn = compaction.createTurnCompactor({ summarize: async request => { calls.push(request); return summary; }, emit: () => {} });
  assert.equal(await turn.compact({ messages: [{ role: 'system', content: 'fixture' }, ...olderMessages, latest],
    protectedIndices: [0, 6], prefixEnd: 6, capacityTokens: 1_000_000, force: true, stage: 'timeout-recovery' }), true);
  assert.ok(calls.length > 1);
  assert.ok(calls.every(request => request.stage === 'timeout-recovery' && request.maxOutputTokens <= 1024 && request.capacityTokens <= 24000));
  assert.ok(calls.every(request => compression.compressContext(request.messages).finalTokens + request.maxOutputTokens < 24000));
});

test('editing or branching the covered history invalidates a stale summary; appending a turn keeps it valid', async () => {
  const result = await compaction.prepareContext(options());
  const edited = history.map((message, index) => index === 0 ? { ...message, content: '用户纠正了原始目标' } : message);
  assert.equal(compaction.restoreCheckpoint(edited, ids, result.checkpoint).covered, 0);
  assert.equal(compaction.restoreCheckpoint(history.slice(0, 4), ids.slice(0, 4), result.checkpoint).covered, 0);
  assert.equal(compaction.restoreCheckpoint([...history, latest], [...ids, 'new-turn'], result.checkpoint).covered, 6);
});

test('unknown capacity makes no proactive summary request and still reuses an existing summary', async () => {
  let calls = 0;
  const summarize = async () => { calls++; return summary; };
  const auto = await compaction.prepareContext(options({ capacityTokens: 0, summarize }));
  assert.equal(auto.compacted, false); assert.equal(calls, 0);
  assert.deepEqual(auto.messages, options().messages);
  const saved = await compaction.prepareContext(options());
  const reused = await compaction.prepareContext(options({ capacityTokens: 0, checkpoint: saved.checkpoint, summarize }));
  assert.equal(reused.compacted, false); assert.equal(calls, 0);
  assert.deepEqual(reused.messages, saved.messages);
  const short = await compaction.prepareContext(options({ summarize, messages: [latest], historyStart: 0, historyIds: ['short'] }));
  assert.equal(short.compacted, false); assert.equal(calls, 0);
});

test('failed or cancelled summary never replaces source or an existing valid checkpoint', async () => {
  const providerFailure = Object.assign(Error('HTTP 503'), { httpStatus: 503, providerDetail: 'fixture provider private detail' });
  const events = [], input = options({ emit: event => events.push(event), summarize: async () => { throw providerFailure; } });
  const result = await compaction.prepareContext(input);
  assert.deepEqual(result.messages, input.messages); assert.equal(result.checkpoint, null);
  assert.ok(events.some(event => event.type === 'context-compaction-failed'));
  const failureEvent = events.find(event => event.type === 'context-compaction-failed');
  assert.equal(failureEvent.httpStatus, 503);
  assert.ok(!JSON.stringify(failureEvent).includes('fixture provider private detail'));
  const saved = await compaction.prepareContext(options());
  const extendedHistory = [...history, latest, { role: 'assistant', content: '新的有效结果。'.repeat(1100) }];
  const extended = { ...input, messages: [...extendedHistory, latest], historyStart: 0, historyIds: [...ids, 'new-user', 'new-assistant'], checkpoint: saved.checkpoint,
    policy: { capacity: 6000, usable: 6000, threshold: 4000, scope: 'total', maxInputTokens: 6000 } };
  const retry = await compaction.prepareContext(extended);
  assert.equal(retry.failed, true);
  assert.deepEqual(retry.checkpoint, saved.checkpoint);
  assert.equal(compaction.restoreCheckpoint(extendedHistory, extended.historyIds, retry.checkpoint).covered, 6);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(compaction.prepareContext({ ...input, signal: controller.signal }), /任务已停止/);
});

test('automatic summary timeout preserves history and aborts only the summary request', async () => {
  const events = [], taskController = new AbortController();
  let summarySignal;
  const input = options({ signal: taskController.signal, autoCompactionTimeoutMs: 5, emit: event => events.push(event),
    summarize: async ({ signal }) => { summarySignal = signal; await new Promise(resolve => setTimeout(resolve, 30)); return summary; } });
  const result = await compaction.prepareContext(input);
  assert.equal(result.compacted, false);
  assert.deepEqual(result.messages, input.messages);
  assert.equal(taskController.signal.aborted, false);
  assert.equal(summarySignal.aborted, true);
  assert.equal(events.find(event => event.type === 'context-compaction-failed')?.reason, 'timeout');
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.ok(!events.some(event => event.type === 'context-compacted'));
});

test('large history is summarized in bounded chunks with previous summary carried forward and image parts intact', async () => {
  const calls = [], image = { type: 'image_url', image_url: { url: 'https://example.com/history.png' } };
  const source = [{ role: 'user', content: '起点：D:/project/a.js\n' + '中文资料😀。'.repeat(2600) + '\n终点：错误 E987' }, { role: 'user', content: [image] }];
  const result = await compaction.summarizeHistory(source, { capacityTokens: 12000, emit: () => {}, summarize: async input => { calls.push(input); return summary; } });
  assert.equal(result, summary); assert.ok(calls.length > 1);
  assert.ok(calls[0].messages.some(message => String(message.content).includes('起点：D:/project/a.js')));
  assert.ok(calls.at(-1).messages.some(message => JSON.stringify(message.content).includes('终点：错误 E987')));
  assert.ok(calls.slice(1).every(call => call.messages.some(message => String(message.content).includes(summary))));
  assert.ok(calls.some(call => call.messages.some(message => Array.isArray(message.content) && message.content.some(part => part.type === 'image_url'))));
  for (const call of calls) {
    assert.ok(compression.compressContext(call.messages, { reserveOutputTokens: call.maxOutputTokens }).finalTokens < 12000);
    for (const message of call.messages) if (typeof message.content === 'string') assert.equal(message.content.isWellFormed(), true);
  }
});

const connection = { endpoint: 'http://127.0.0.1/chat/completions', apiKey: 'fixture', model: 'context-fixture',
  contextWindowTokens: 272_000, maxOutputTokens: 2_048 };
const resolveContextPolicy = async connection => modelContext.resolveStandaloneModelContext(connection);
const modelReply = content => Response.json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] });

test('all four purpose routes keep summary generation within the selected model output limit', async () => {
  const routes = ['current', 'app-server', 'decoder-only', 'encoder-decoder'];
  const protocols = ['chat', 'responses'];
  const messages = [{ role: 'system', content: '保留当前任务的系统约束。' }, ...history, latest];
  for (const executionRoute of routes) for (const apiProtocol of protocols) {
    const selectedModel = 'fixture-' + executionRoute + '-' + apiProtocol;
    const selectedConnection = { ...connection, endpoint: 'https://fixture.invalid/v1/chat/completions', apiProtocol,
      model: selectedModel, maxOutputTokens: 2_048 };
    const events = [], requests = [];
    const result = await standalone.runStandaloneTask({ connection: selectedConnection, executionRoute, compactOnly: true, messages,
      emit: event => events.push(event), fetchImpl: async (url, init) => {
        const request = JSON.parse(init.body);
        assert.equal(request.model, selectedModel);
        if (apiProtocol === 'responses' && url.endsWith('/responses/compact')) {
          requests.push({ kind: 'native', model: request.model });
          return Response.json({ error: { message: 'Compaction is not supported by this model.' } }, { status: 404 });
        }
        const outputLimit = apiProtocol === 'responses' ? request.max_output_tokens : request.max_tokens;
        const prompt = apiProtocol === 'responses' ? request.instructions : request.messages[0].content;
        assert.equal(prompt, compaction.SUMMARY_PROMPT);
        requests.push({ kind: 'summary', model: request.model, outputLimit });
        if (outputLimit > selectedConnection.maxOutputTokens) {
          return Response.json({ error: { message: 'Configured model output limit exceeded.' } }, { status: 400 });
        }
        return apiProtocol === 'responses'
          ? streamedResponse([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: summary }] }])
          : modelReply(summary);
      } });
    assert.equal(result.text, '已压缩当前聊天的上下文。', executionRoute + '/' + apiProtocol);
    assert.equal(requests.filter(request => request.kind === 'summary').length, 1);
    assert.equal(requests.length, apiProtocol === 'responses' ? 2 : 1);
    assert.ok(requests.every(request => request.model === selectedModel));
    assert.ok(requests.filter(request => request.kind === 'summary').every(request => request.outputLimit <= selectedConnection.maxOutputTokens));
    const metrics = events.find(event => event.type === 'request-metrics');
    assert.equal(metrics?.configuredRoute, executionRoute);
    assert.equal(metrics?.executionRoute, executionRoute === 'current' ? 'app-server' : executionRoute);
    assert.ok(!events.some(event => event.type === 'context-compaction-failed'), executionRoute + '/' + apiProtocol);
  }
});

test('Sol budgets the full wire request and compacts imported or resumed history at the input boundary', async () => {
  const sol = { ...connection, model: 'gpt-6.2-sol', contextWindowTokens: 0, maxOutputTokens: 160_000, toolProtocol: 'native' };
  const tool = { type: 'function', function: { name: 'read_fixture', parameters: { type: 'object' } } };
  const messages = [
    { role: 'system', content: '保持系统范围。' },
    { role: 'developer', content: '保留授权和出处。' },
    { role: 'user', content: '初始业务口径。' },
    { role: 'assistant', content: '' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'a7-proof', type: 'function', function: { name: 'read_fixture', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'a7-proof', content: '原样保留工具结果。' },
    latest,
  ];
  const overhead = compression.estimateContextInput(messages, [tool]);
  for (const tokens of [490_762, 829_499, 829_500, 829_501, 1_000_000]) {
    const fixed = structuredClone(messages);
    fixed[3].content = '史'.repeat(tokens - overhead);
    assert.equal(compression.estimateContextInput(fixed, [tool]), tokens);
    const calls = [], events = [];
    const isResume = tokens === 1_000_000;
    const contextHistory = isResume ? null : { messages: fixed, historyStart: 2, historyIds: ['old-user', 'old-answer', 'call', 'result'] };
    let toolsCalled = 0;
    const result = await standalone.runStandaloneTask({ connection: sol, messages: fixed, contextHistory, contextCycle: { pending: '0' },
      resolveContextPolicy, preserveTailMessages: 1, tools: [tool], executeTool: async () => { toolsCalled++; },
      emit: event => events.push(event), fetchImpl: async (_, init) => {
        const body = JSON.parse(init.body);
        const compact = body.messages[0].content === compaction.SUMMARY_PROMPT;
        const input = compression.estimateContextInput(body.messages, body.tools);
        assert.ok(input <= 829_500 && input + body.max_tokens <= 1_050_000);
        assert.ok(body.max_tokens <= 128_000);
        calls.push({ compact, input });
        if (compact) return modelReply(summary);
        assert.equal(body.max_tokens, 128_000);
        assert.deepEqual(body.messages.slice(0, 2), fixed.slice(0, 2));
        assert.deepEqual(body.messages.slice(-3), fixed.slice(-3));
        return modelReply('完成。');
      } });
    assert.equal(result.text, '完成。');
    assert.equal(toolsCalled, 0);
    assert.equal(calls.filter(call => !call.compact).length, 1);
    if (isResume) {
      assert.ok(calls.find(call => !call.compact).input < tokens, 'safe excerpt of the million-token saved context');
      assert.ok(events.some(event => event.type === 'context-compacting' && event.background));
    } else assert.equal(calls[0].compact, tokens >= 829_500, String(tokens));
    if (tokens < 829_500) assert.equal(calls[0].input, tokens);
    const checkpoint = events.find(event => event.checkpoint)?.checkpoint;
    if (tokens >= 829_500 && !isResume) {
      assert.equal(checkpoint.sourceHash, compaction.historyHash(fixed.slice(2, 4)));
      assert.equal(compaction.restoreCheckpoint(fixed.slice(2, -1), contextHistory.historyIds, checkpoint).covered, 2);
    }
    assert.equal(fixed[3].content.length, tokens - overhead);
  }
});

test('same-request service usage triggers bounded historical compaction and binds a reusable checkpoint', async () => {
  const sol = { ...connection, model: 'gpt-6.2-sol', contextWindowTokens: 0, maxOutputTokens: 128_000 };
  const system = { role: 'system', content: '保留系统约束' };
  const previous = [{ role: 'user', content: '历史中的原任务' },
    { role: 'assistant', content: 'LAZY-OLD-EVIDENCE\n' + '史'.repeat(510_000) }];
  const attachments = { role: 'user', content: '当前文档资料 ATTACHED-TEXT' };
  const messages = [system, ...previous, attachments, latest];
  const historyIds = ['verified-old-user', 'verified-old-answer'];
  const shared = { connection: sol, resolveContextPolicy, contextCycle: { pending: '0' }, preserveTailMessages: 2 };
  const calls = [], events = [];
  await standalone.runStandaloneTask({ ...shared, messages, contextHistory: { messages, historyStart: 1, historyIds },
    emit: event => events.push(event), fetchImpl: async (_, init) => {
      const body = JSON.parse(init.body);
      const estimated = compression.estimateContextInput(body.messages);
      if (body.messages[0].content === compaction.SUMMARY_PROMPT) {
        calls.push('summary');
        assert.ok(body.max_tokens <= 1024 && estimated + body.max_tokens <= 24_000);
        assert.ok(!JSON.stringify(body.messages).includes('ATTACHED-TEXT'));
        return modelReply(summary);
      }
      calls.push('task');
      assert.ok(estimated < 829_500);
      assert.deepEqual(body.messages.slice(-2), [attachments, latest]);
      return Response.json({ choices: [{ message: { role: 'assistant', content: '已完成第一轮。' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 833_040, completion_tokens: 12, total_tokens: 833_052 } });
    } });
  assert.equal(calls.shift(), 'task');
  assert.ok(calls.length > 20 && calls.every(call => call === 'summary'));
  const event = events.find(item => item.type === 'context-compacted');
  assert.ok(event.afterTokens < event.beforeTokens);
  assert.equal(event.checkpoint.sourceHash, compaction.historyHash(previous));
  const checkpoint = JSON.parse(JSON.stringify(event.checkpoint));
  let followUpRequests = 0;
  await standalone.runStandaloneTask({ ...shared, messages, contextHistory: { messages, historyStart: 1, historyIds, checkpoint },
    fetchImpl: async (_, init) => {
      followUpRequests++;
      const body = JSON.parse(init.body);
      assert.match(body.messages[1].content, /此前对话的压缩摘要/);
      assert.ok(body.messages[1].content.includes(summary));
      assert.ok(compression.estimateContextInput(body.messages) < 2500);
      assert.deepEqual(body.messages.slice(-2), [attachments, latest]);
      return modelReply('接续成功。');
    } });
  assert.equal(followUpRequests, 1);
});

test('Sol retries once with the reported input limit and preserves disk-checkpoint inputs on another rejection', async () => {
  const sol = { ...connection, model: 'gpt-6.2-sol', contextWindowTokens: 0, maxOutputTokens: 128_000, retryLimit: 3 };
  const input = [options().messages[0], { role: 'assistant', content: '史'.repeat(15_000) }, latest];
  const attempts = [], summaries = [], snapshots = [];
  await assert.rejects(standalone.runStandaloneTask({ connection: sol, messages: input, contextCycle: { pending: '0' },
    preserveTailMessages: 1, resolveContextPolicy, onContext: messages => snapshots.push(messages),
    fetchImpl: async (_, init) => {
      const body = JSON.parse(init.body);
      if (body.messages[0].content === compaction.SUMMARY_PROMPT) {
        assert.equal(attempts.length, 1);
        summaries.push(compression.estimateContextInput(body.messages));
        return modelReply(summary);
      }
      attempts.push(compression.estimateContextInput(body.messages));
      assert.equal(body.max_tokens, 128_000);
      return Response.json({ error: { message: 'Maximum input tokens: 8,000', code: 'context_length_exceeded' } }, { status: 400 });
    } }), { resumable: true, httpStatus: 400 });
  assert.equal(attempts.length, 2);
  assert.ok(summaries.length > 0);
  assert.ok(summaries.every(tokens => tokens <= 8_000), JSON.stringify(summaries));
  assert.ok(attempts[0] > 8000 && attempts[1] <= 8000);
  assert.deepEqual(snapshots.at(-1), input);
});

test('all four purpose routes recover from a summary 404 with a bounded, temporary history excerpt', async () => {
  const sol = { ...connection, model: 'gpt-6.2-sol', contextWindowTokens: 12_000, toolProtocol: 'native' };
  const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } };
  const messages = [
    { role: 'system', content: '保留系统约束。' },
    { role: 'user', content: [{ type: 'text', text: '保留原始要求。' }, image] },
    { role: 'assistant', content: '史'.repeat(15_000) + '\n错误 E423 D:/qa/proof.txt' },
    { role: 'assistant', tool_calls: [{ id: 'r1', type: 'function', function: { name: 'read_fixture', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'r1', content: '已执行一次。' }, latest,
  ];
  const original = structuredClone(messages);
  for (const executionRoute of ['current', 'app-server', 'decoder-only', 'encoder-decoder']) {
    const calls = [], events = [];
    const result = await standalone.runStandaloneTask({ connection: sol, messages, executionRoute, preserveTailMessages: 1,
      contextHistory: { messages, historyStart: 1, historyIds: ['u1', 'a1', 'call', 'result'] }, contextCycle: { pending: '0' },
      resolveContextPolicy, emit: event => events.push(event), fetchImpl: async (url, init) => {
        const body = JSON.parse(init.body);
        assert.equal(url, sol.endpoint);
        assert.equal(body.model, sol.model);
        const compact = body.messages[0].content === compaction.SUMMARY_PROMPT;
        calls.push(compact ? 'compact' : 'task');
        if (compact) return Response.json({ error: { message: 'private detail' } }, { status: 404 });
        assert.deepEqual(body.messages.slice(0, 2), original.slice(0, 2));
        assert.deepEqual(body.messages.slice(-3), original.slice(-3));
        assert.match(body.messages[2].content, /E423/);
        assert.ok(compression.estimateContextInput(body.messages) + body.max_tokens <= 12_000);
        return modelReply('完成。');
      } });
    assert.equal(result.text, '完成。');
    assert.deepEqual(calls, ['compact', 'task']);
    assert.equal(events.find(event => event.type === 'context-compaction-failed').httpStatus, 404);
    assert.ok(!events.some(event => event.checkpoint));
    const budget = events.find(event => event.type === 'context-budget');
    assert.equal(budget.configuredRoute, executionRoute);
    assert.ok(budget.contextCompression.compressedUnits > 0);
    assert.equal(budget.contextCompression.overBudget, false);
    assert.deepEqual(messages, original);
  }
});

test('a task 404 stays on the selected service and gives connection guidance without replaying', async () => {
  let requests = 0;
  await assert.rejects(standalone.runStandaloneTask({ connection: { ...connection, model: 'gpt-6.2-sol', retryLimit: 4 },
    resolveContextPolicy, messages: [latest], fetchImpl: async (url, init) => {
      requests++;
      assert.equal(url, connection.endpoint);
      assert.equal(JSON.parse(init.body).model, 'gpt-6.2-sol');
      return Response.json({ error: { message: 'private detail' } }, { status: 404 });
    } }), error => error.httpStatus === 404 && /模型与连接/.test(error.message) && !/private detail/.test(error.message));
  assert.equal(requests, 1);
});

test('a protected overrun emits a current budget without reporting a model request', async () => {
  const events = [];
  const sol = { ...connection, model: 'gpt-6.2-sol', contextWindowTokens: 12_000 };
  await assert.rejects(standalone.runStandaloneTask({ connection: sol, resolveContextPolicy,
    messages: [{ role: 'system', content: '规则' }, { role: 'user', content: '保'.repeat(13_000) }],
    emit: event => events.push(event), fetchImpl: () => assert.fail('must not send') }), /请求未发送/);
  const budget = events.find(event => event.type === 'context-budget')?.contextCompression;
  assert.ok(budget?.overBudget);
  assert.equal(budget.windowTokens, 12_000);
  assert.equal(budget.capacityTokens, 9_952);
  assert.equal(budget.reservedOutputTokens, 2_048);
  assert.equal(events.some(event => event.type === 'request-metrics'), false);
  const stored = conversations.normalizeLibrary({ conversations: [{ id: 'over', messages: [
    { id: 'failed', role: 'assistant', content: '', error: '请求未发送', contextUsage: budget },
  ] }] });
  assert.equal(stored.conversations[0].messages[0].contextUsage.overBudget, true);
});

test('a 169-token overrun uses a safe sampling view while a separate summary runs', { timeout: 25000 }, async () => {
  const sol = { ...connection, model: 'gpt-6.2-sol', contextWindowTokens: 1_050_000, maxOutputTokens: 128_000, toolProtocol: 'native' };
  const fileRead = (id, content, ok = true, name = 'read_file') => [
    { role: 'assistant', tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify({ path: id + '.txt' }) } }] },
    { role: 'tool', tool_call_id: id,
      content: JSON.stringify({ ok, path: id + '.txt', hash: 'a'.repeat(64), start_line: 1, content }) },
  ];
  const sys = { role: 'system', content: '当前系统约束。' };
  const task = { role: 'user', content: '本轮任务和补充资料必须原样保留。' };
  const old = fileRead('old-read', 'OLD_RAW_FILE\n\n最终核对位置 D:/fixture/a.txt\n');
  const failedRead = fileRead('failed-read', '读取失败，需要核实。', false);
  const write = fileRead('write-result', '写入已核实，保留实际结果。', true, 'write_file');
  const recent = fileRead('recent-read', '最近结果原样保留。');
  const messages = [sys, task, ...old, ...failedRead, ...write, ...recent];
  const tools = ['read_file', 'write_file'].map(name => ({ type: 'function', function: { name, parameters: { type: 'object' } } }));
  const extra = 829_669 - compression.estimateContextInput(messages, tools);
  const oldBody = JSON.parse(old[1].content);
  old[1].content = JSON.stringify({ ...oldBody, content: oldBody.content + '史'.repeat(extra) });
  assert.equal(compression.estimateContextInput(messages, tools), 829_669);
  for (const outcome of ['summary', 'progress-timeout', 'truncated', 'turn-finished']) {
    const original = structuredClone(messages);
    const calls = [], events = [], snapshots = [];
    const mainStarted = Promise.withResolvers(), summaryEnded = Promise.withResolvers();
    let summarySignal, requestsBeforeMainReply = 0;
    const result = await standalone.runStandaloneTask({ connection: sol, messages, tools, resolveContextPolicy,
      contextCycle: { pending: '0' }, preserveTailMessages: 0, executeTool: () => assert.fail('must not replay old tools'),
      summaryTimeouts: { progress: 35 },
      onContext: (items, state) => snapshots.push({ items, state }), emit: event => {
        events.push(event);
        if (event.type === 'context-compaction-failed' || event.type === 'request-metrics' && event.requestKind === 'compact' && outcome === 'summary') summaryEnded.resolve();
      }, fetchImpl: async (_, init) => {
        const request = JSON.parse(init.body);
        const estimated = compression.estimateContextInput(request.messages, request.tools);
        const wire = JSON.stringify(request.messages);
        if (request.messages[0].content === compaction.SUMMARY_PROMPT) {
          calls.push('summary');
          assert.ok(estimated + request.max_tokens <= 24_000);
          assert.ok(wire.includes('old-read.txt'));
          assert.ok(!wire.includes('史'.repeat(3000)));
          assert.ok(!wire.includes(task.content));
          assert.ok(!wire.includes('write-result.txt') && !wire.includes('recent-read.txt') && !wire.includes('failed-read.txt'));
          summarySignal = init.signal;
          await mainStarted.promise;
          if (outcome === 'summary') return modelReply(summary);
          if (outcome === 'truncated') return Response.json({ choices: [{ message: { content: '截断的内容' }, finish_reason: 'length' }] });
          return new Response(new ReadableStream({ start(controller) {
            controller.enqueue(Buffer.from('data: ' + JSON.stringify({ choices: [{ delta: { content: '摘要正文已开始' } }] }) + '\n\n'));
          } }), { headers: { 'content-type': 'text/event-stream' } });
        }
        calls.push('main');
        assert.ok(estimated <= 829_500);
        assert.deepEqual(request.messages[0], sys);
        assert.ok(request.messages.some(item => item.role === 'user' && item.content === task.content));
        assert.deepEqual(request.messages.slice(-6), [...failedRead, ...write, ...recent]);
        const [call, response] = request.messages.slice(-8, -6);
        assert.deepEqual(call, old[0]);
        assert.equal(response.tool_call_id, old[1].tool_call_id);
        const excerpt = JSON.parse(response.content);
        assert.equal(excerpt.hash, oldBody.hash);
        assert.equal(excerpt.path, oldBody.path);
        assert.equal(excerpt.context_excerpt, true);
        assert.ok(excerpt.content.includes('D:/fixture/a.txt'));
        assert.ok(!wire.includes(summary));
        mainStarted.resolve();
        if (outcome !== 'turn-finished') await summaryEnded.promise;
        await nextBoundary();
        requestsBeforeMainReply = calls.filter(call => call === 'main').length;
        return modelReply('完成。');
      } });
    assert.equal(result.text, '完成。');
    assert.equal(requestsBeforeMainReply, 1);
    assert.deepEqual(calls.sort(), ['main', 'summary']);
    const ready = events.find(event => event.type === 'context-budget');
    const metrics = events.find(event => event.type === 'request-metrics' && event.requestKind === 'model');
    assert.equal(ready.callId, metrics.callId);
    assert.deepEqual(ready.contextCompression, metrics.contextCompression);
    assert.equal(ready.contextCompression.overBudget, false);
    assert.equal(ready.contextCompression.compressedUnits, 1);
    const finished = events.filter(event => ['context-compacted', 'context-compaction-failed', 'context-compaction-deferred'].includes(event.type));
    assert.equal(finished.length, 1);
    assert.equal(finished[0].background, true);
    if (outcome === 'summary') {
      assert.equal(finished[0].type, 'context-compacted');
      assert.ok(finished[0].beforeInputTokens >= 829_669);
      assert.ok(finished[0].afterInputTokens < ready.contextCompression.sentTokens);
      assert.ok(snapshots.at(-1).state.replacement);
    } else {
      assert.equal(finished[0].type, outcome === 'turn-finished' ? 'context-compaction-deferred' : 'context-compaction-failed');
      assert.ok(!snapshots.at(-1).state.replacement);
      if (outcome === 'progress-timeout') assert.equal(finished[0].timeoutStage, 'progress');
      if (outcome === 'progress-timeout' || outcome === 'turn-finished') assert.equal(summarySignal.aborted, true);
    }
    assert.equal(compaction.historyHash(snapshots.at(-1).items.slice(0, original.length)), compaction.historyHash(original));
    assert.equal(compaction.historyHash(messages), compaction.historyHash(original));
  }
});

test('an exact protected overrun uses one input receipt and never sends a provider request', async () => {
  const sol = { ...connection, model: 'gpt-6.2-sol', contextWindowTokens: 1_050_000, maxOutputTokens: 128_000 };
  const messages = [{ role: 'system', content: '系统约束。' }, { role: 'user', content: '保留正文' }];
  messages[1].content += '文'.repeat(829_669 - compression.estimateContextInput(messages));
  const events = [];
  await assert.rejects(standalone.runStandaloneTask({ connection: sol, messages, preserveTailMessages: 1, resolveContextPolicy,
    contextCycle: { pending: '0' }, emit: event => events.push(event), fetchImpl: () => assert.fail('must not send') }),
  error => error.code === 'CONTEXT_INPUT_BUDGET' && error.resumable && /829,669 \/ 829,500 tokens，超出 169 tokens/.test(error.message)
    && !/957,669|957,500/.test(error.message));
  const blocked = events.filter(event => event.type === 'context-budget');
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].requestResult, 'not-sent');
  assert.equal(blocked[0].contextCompression.overByTokens, 169);
  assert.equal(blocked[0].contextCompression.reservedOutputTokens, 128_000);
  assert.equal(blocked[0].contextCompression.windowTokens, 1_050_000);
  assert.equal(events.filter(event => ['request-metrics', 'context-compacting'].includes(event.type)).length, 0);
});

test('Sol fails closed on oversized protected input with or without a failed older summary', async () => {
  const sol = { ...connection, model: 'gpt-6.2-sol', contextWindowTokens: 12_000, maxOutputTokens: 160_000 };
  const old = { role: 'assistant', content: '史'.repeat(13_000) };
  for (const [messages, expectedSummaryCalls] of [
    [[options().messages[0], old, { ...latest, content: '保'.repeat(13_000) }], 1],
    [[options().messages[0], { ...latest, content: '保'.repeat(13_000) }], 0],
  ]) {
    let calls = 0;
    await assert.rejects(standalone.runStandaloneTask({ connection: sol, messages, preserveTailMessages: 1,
      contextCycle: { pending: '0' }, resolveContextPolicy, fetchImpl: async (_, init) => {
        const request = JSON.parse(init.body);
        calls++;
        assert.equal(request.messages[0].content, compaction.SUMMARY_PROMPT);
        assert.ok(compression.estimateContextInput(request.messages) + request.max_tokens <= 12_000);
        return Response.json({ error: { message: 'fixture rejected summary' } }, { status: 500 });
      } }), { resumable: true });
    assert.equal(calls, expectedSummaryCalls);
  }
});

test('dense historical error logs compact before both a fresh request and a resumed task', async () => {
  const logs = Array.from({ length: 2700 }, (_, index) => 'ERROR E921 D:/fixture/row-' + index + '.log '
    + ('old repeated diagnostic sequence ' + index + ' ').repeat(16)).join('\n');
  const history = [{ role: 'user', content: 'Previous goal' }, { role: 'assistant', content: logs },
    { role: 'user', content: 'Keep the correction' }, { role: 'assistant', content: 'Confirmed.' }];
  const messages = [{ role: 'system', content: 'Keep the task constraints intact.' }, ...history, latest];
  const tokens = compression.compressContext(messages, { reserveOutputTokens: connection.maxOutputTokens }).finalTokens;
  assert.ok(tokens > 272_000);
  for (const contextHistory of [null, { messages, historyStart: 1, historyIds: ['u1', 'a1', 'u2', 'a2'] }]) {
    const events = [];
    let summaryRequests = 0;
    let taskRequests = 0;
    const result = await standalone.runStandaloneTask({ connection, messages, contextHistory, resolveContextPolicy, preserveTailMessages: 1,
      emit: event => events.push(event), fetchImpl: async (_url, init) => {
        const request = JSON.parse(init.body);
        if (request.messages[0].content === compaction.SUMMARY_PROMPT) {
          summaryRequests++;
          assert.ok(compression.compressContext(request.messages, { reserveOutputTokens: request.max_tokens }).finalTokens < 272_000);
          return modelReply(summary);
        }
        taskRequests++;
        assert.deepEqual(request.messages[0], messages[0]);
        assert.deepEqual(request.messages.at(-1), latest);
        assert.ok(JSON.stringify(request.messages).includes('D:/fixture/row-2699.log'));
        assert.ok(!JSON.stringify(request.messages).includes(logs.slice(0, 2000)));
        return modelReply('已接续完成。');
      } });
    assert.equal(result.text, '已接续完成。');
    assert.equal(taskRequests, 1);
    assert.ok(summaryRequests > 1);
    const completed = events.filter(event => event.type === 'context-compacted');
    assert.equal(completed.length, 1);
    assert.equal(completed[0].stage, 'pre-turn');
    assert.ok(completed[0].afterTokens < 258_400);
    assert.equal(messages[2].content, logs);
  }
});

test('a smaller provider window compacts with the reported budget and continues the original request', async () => {
  const messages = [{ role: 'system', content: 'Retain all current instructions.' },
    { role: 'assistant', content: ('D:/fixture/error.log ERROR E987. ' + 'Long historical result. '.repeat(80) + '\n').repeat(42) },
    latest];
  const requests = [], events = [];
  const providerCapacity = 8_000;
  const result = await standalone.runStandaloneTask({ connection, messages, resolveContextPolicy, preserveTailMessages: 1,
    emit: event => events.push(event), fetchImpl: async (_url, init) => {
      const request = JSON.parse(init.body);
      const tokens = compression.compressContext(request.messages, { reserveOutputTokens: request.max_tokens }).finalTokens;
      const summaryRequest = request.messages[0].content === compaction.SUMMARY_PROMPT;
      requests.push({ summaryRequest, tokens });
      if (tokens > providerCapacity) return Response.json({
        error: { message: 'This model maximum context length is 8,000 tokens.', code: 'context_length_exceeded' },
      }, { status: 400 });
      if (summaryRequest) return modelReply(summary);
      assert.deepEqual(request.messages.at(-1), latest);
      return modelReply('已续接原任务。');
    } });
  assert.equal(result.text, '已续接原任务。');
  assert.ok(requests[0].tokens > providerCapacity);
  assert.ok(requests.slice(1, -1).every(request => request.summaryRequest && request.tokens < providerCapacity));
  assert.ok(requests.length > 2 && requests.at(-1).tokens <= providerCapacity);
  assert.deepEqual(events.filter(event => event.type === 'context-compacted').map(event => event.stage), ['provider-limit']);
});

test('checkpoint and estimates persist with the chat; malformed checkpoints are rejected', async () => {
  const { checkpoint } = await compaction.prepareContext(options());
  const library = conversations.normalizeLibrary({ conversations: [{ id: 'chat', messages: [{ id: 'summary', role: 'assistant', content: '已压缩', contextAction: true, contextCheckpoint: checkpoint, contextUsage: { sentTokens: 1234, capacityTokens: 6000 } }] }] });
  const message = library.conversations[0].messages[0];
  assert.deepEqual(message.contextCheckpoint, checkpoint); assert.equal(message.contextAction, true);
  assert.deepEqual(message.contextUsage, { sentTokens: 1234, capacityTokens: 6000 });
  assert.equal(compaction.normalizeCheckpoint({ ...checkpoint, summary: '' }), null);
  assert.equal(compaction.normalizeCheckpoint({ ...checkpoint, sourceHash: 'wrong' }), null);
});

test('summary requests cannot silently crop source to fit a too-small model window', async () => {
  let calls = 0;
  await assert.rejects(runtime.runModelTask({ connection: { contextWindowTokens: 100, maxOutputTokens: 64 }, preserveInput: true,
    messages: [{ role: 'system', content: 'summary' }, { role: 'user', content: '必须全部保留。'.repeat(100) }], tools: [],
    fetchImpl: async () => { calls++; throw Error('must not send'); } }), /上下文容量不足/);
  assert.equal(calls, 0);
});

test('automatic compaction restores recent attached image and text together on the next turn', async () => {
  const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,AAEC' } };
  const evidence = { role: 'user', content: [{ type: 'text', text: '核对附件代号 ATTACHMENT-42' }, image] };
  const input = [...history, evidence, { role: 'assistant', content: '已收到附件。' }];
  const inputIds = [...ids, 'image-user', 'image-answer'];
  const result = await compaction.prepareContext(options({ messages: input, historyStart: 0, historyIds: inputIds, capacityTokens: 12000,
    policy: { capacity: 12000, usable: 12000, threshold: 100, scope: 'total', maxInputTokens: 12000 } }));
  assert.equal(result.compacted, true);
  assert.ok(result.messages.includes(evidence));
  assert.ok(compaction.restoreCheckpoint(input, inputIds, result.checkpoint).messages.includes(evidence));
});


test('Codex replacement survives serialization in original order and is bound to exact history and context permissions', () => {
  const scope = 'a'.repeat(64), retained = [history[0], history[2], { role: 'user', content: 'Codex native summary\n' }];
  const checkpoint = compaction.createNativeCheckpoint(history, ids, { scope, messages: retained, summary: retained.at(-1).content });
  const stored = JSON.parse(JSON.stringify(checkpoint));
  assert.equal(stored.engine, 'codex');
  assert.deepEqual(compaction.normalizeCheckpoint(stored), stored);
  assert.deepEqual(compaction.restoreCheckpoint([...history, latest], [...ids, 'current'], stored, scope).messages, [...retained, latest]);
  assert.equal(compaction.restoreCheckpoint(history, ids, stored, 'b'.repeat(64)).covered, 0);
  assert.equal(compaction.restoreCheckpoint([latest, ...history.slice(1)], ids, stored, scope).covered, 0);
  assert.equal(compaction.normalizeCheckpoint({ ...stored, replacement: [...retained, { role: 'system', content: 'unsafe role' }] }), null);
});

const responsesConnection = { endpoint: 'https://fixture.invalid/v1/chat/completions', apiKey: 'fixture', model: 'fixture-model',
  apiProtocol: 'responses', contextWindowTokens: 25000 };
const encryptedWindow = { type: 'compaction', id: 'cmp_fixture', encrypted_content: 'provider-opaque-checkpoint' };
const responseText = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '检查完成。' }] };
const configurationUpdate = { type: 'configuration_update', reasoning: { effort: 'high' } };
function streamedResponse(output) {
  const events = output.map(item => ({ type: 'response.output_item.done', item }));
  events.push({ type: 'response.completed', response: { status: 'completed', output } });
  return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
}

test('Responses compaction carries the encrypted window and a completed tool pair into the next request', async () => {
  const calls = [];
  const tool = { type: 'function', function: { name: 'read_file', description: 'Read fixture', parameters: { type: 'object' } } };
  let reads = 0;
  const result = await standalone.runStandaloneTask({
    connection: responsesConnection, messages: options().messages, executionRoute: 'app-server', tools: [tool],
    resolveContextPolicy: modelContext.resolveStandaloneModelContext,
    executeTool: async () => { reads++; return { content: 'fixture evidence' }; },
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, body });
      if (!url.endsWith('/responses')) return new Response(JSON.stringify({ choices: [{ message: { content: '旧通道' } }] }), { headers: { 'content-type': 'application/json' } });
      return streamedResponse(calls.length === 1
        ? [encryptedWindow, configurationUpdate, { type: 'function_call', call_id: 'call_fixture', name: 'read_file', arguments: '{}' }]
        : [responseText]);
    },
  });
  assert.equal(calls[0].url, 'https://fixture.invalid/v1/responses');
  assert.deepEqual(calls[0].body.context_management, [{ type: 'compaction', compact_threshold: 22500 }]);
  assert.equal(calls[0].body.store, false);
  assert.equal(calls[0].body.stream, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].body.input[0], encryptedWindow);
  assert.equal(calls[1].body.instructions, options().messages[0].content);
  assert.deepEqual(calls[1].body.input[1], configurationUpdate);
  assert.deepEqual(calls[1].body.input.slice(2).map(item => [item.type, item.call_id]), [['function_call', 'call_fixture'], ['function_call_output', 'call_fixture']]);
  assert.equal(reads, 1);
  assert.equal(result.text, '检查完成。');
});

test('Responses manual compaction returns the full window and reuses it after reopening the same history', async () => {
  const requests = [];
  const scope = '1'.repeat(64);
  const contextHistory = { ...options(), scope, historyIds: ids };
  const manualMessages = options().messages.slice(0, -1);
  const retained = { type: 'message', role: 'user', content: history[0].content };
  const window = [retained, encryptedWindow];
  let saved;
  const fetchImpl = async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    if (url.endsWith('/responses/compact')) return Response.json({ output: window });
    if (url.endsWith('/responses')) return streamedResponse([responseText]);
    return Response.json({ choices: [{ message: { content: summary } }] });
  };
  const onNativeCompaction = event => {
    if (event.window) saved = compaction.createResponsesCheckpoint(history, ids, { scope, ...event });
  };
  const target = { connection: responsesConnection, fetchImpl, onNativeCompaction, executionRoute: 'app-server',
    resolveContextPolicy: modelContext.resolveStandaloneModelContext };
  await standalone.runStandaloneTask({ ...target, compactOnly: true, contextHistory, messages: manualMessages });
  assert.equal(requests[0].url, 'https://fixture.invalid/v1/responses/compact');
  assert.deepEqual(saved.window, window);
  const library = conversations.normalizeLibrary({ conversations: [{ id: 'chat', messages: [{ id: 'summary', role: 'assistant', content: '已压缩', contextCheckpoint: saved }] }] });
  const restored = JSON.parse(JSON.stringify(library)).conversations[0].messages[0].contextCheckpoint;
  await standalone.runStandaloneTask({ ...target, contextHistory: { ...contextHistory, checkpoint: restored }, messages: options().messages });
  assert.deepEqual(requests[1].body.input, [...window, latest]);
  await standalone.runStandaloneTask({ ...target, connection: { ...responsesConnection, apiKey: 'another-fixture-key' },
    contextHistory: { ...contextHistory, checkpoint: restored }, messages: options().messages });
  assert.ok(requests[2].body.input.some(item => item.content === history[0].content));
  assert.ok(!requests[2].body.input.some(item => item.type === 'compaction'));
  const edited = options();
  edited.messages[edited.historyStart] = { role: 'user', content: '修订了较早消息' };
  for (const context of [{ ...contextHistory, scope: '2'.repeat(64) }, { ...contextHistory, messages: edited.messages }]) {
    await standalone.runStandaloneTask({ ...target, contextHistory: { ...context, checkpoint: restored }, messages: context.messages });
    assert.ok(!requests.at(-1).body.input.some(item => item.type === 'compaction'));
  }
  const prefix = { role: 'user', content: '本轮新增项目资料' };
  const prefixed = [contextHistory.messages[0], prefix, ...contextHistory.messages.slice(1)];
  await standalone.runStandaloneTask({ ...target, messages: prefixed,
    contextHistory: { ...contextHistory, messages: prefixed, historyStart: 2, checkpoint: restored } });
  assert.deepEqual(requests.at(-1).body.input, [...window, prefix, latest]);
});

test('Responses retries an explicit compaction rejection using the same protocol and a text summary', async () => {
  const messages = options().messages;
  for (const streamed of [false, true]) {
    const calls = [], events = [];
    const result = await standalone.runStandaloneTask({
      connection: { ...responsesConnection, contextWindowTokens: 7500 }, messages, emit: event => events.push(event),
      executionRoute: 'app-server', resolveContextPolicy: modelContext.resolveStandaloneModelContext,
      fetchImpl: async (url, init) => {
        assert.ok(url.endsWith('/responses'));
        const body = JSON.parse(init.body);
        calls.push(body);
        if (calls.length === 1) {
          const error = { param: 'context_management', message: 'Unknown parameter: context_management' };
          if (!streamed) return Response.json({ error }, { status: 400 });
          return new Response('data: ' + JSON.stringify({ type: 'error', ...error }) + '\n\n', {
            headers: { 'content-type': 'text/event-stream' },
          });
        }
        const reply = body.instructions.includes('负责为同一任务生成紧凑') ? summary : responseText.content[0].text;
        return streamedResponse([{ ...responseText, content: [{ type: 'output_text', text: reply }] }]);
      },
    });
    assert.ok(calls[0].context_management);
    assert.ok(calls.slice(1).every(call => call.context_management === undefined));
    assert.ok(calls.some(call => call.instructions.includes('负责为同一任务生成紧凑')));
    assert.ok(calls.at(-1).input.some(item => typeof item.content === 'string' && item.content.includes(summary)));
    assert.equal(events.filter(event => event.type === 'context-compaction-failed').length, 1);
    assert.equal(events.find(event => event.type === 'context-compaction-failed').httpStatus, streamed ? undefined : 400);
    assert.equal(result.text, responseText.content[0].text);
  }
});

test('manual Responses compaction falls back only after explicit rejection and stops on cancellation', async () => {
  const manual = { connection: responsesConnection, executionRoute: 'app-server', compactOnly: true,
    messages: options().messages.slice(0, -1) };
  const calls = [], events = [];
  const onNativeCompaction = event => events.push(event);
  await standalone.runStandaloneTask({ ...manual, onNativeCompaction,
    fetchImpl: async (url) => {
      calls.push(url);
      if (url.endsWith('/compact')) return Response.json({ error: { message: 'Compaction is not supported by this model.' } }, { status: 400 });
      return streamedResponse([responseText]);
    },
  });
  assert.deepEqual(calls.map(url => new URL(url).pathname), ['/v1/responses/compact', '/v1/responses']);
  assert.equal(events[0].summary, responseText.content[0].text);
  const failedEvents = [], providerDetail = 'fixture provider private detail';
  await assert.rejects(standalone.runStandaloneTask({ ...manual, emit: event => failedEvents.push(event),
    fetchImpl: async url => {
      assert.ok(url.endsWith('/compact'));
      return Response.json({ error: { message: providerDetail } }, { status: 503 });
    } }));
  const failureEvent = failedEvents.find(event => event.type === 'context-compaction-failed');
  assert.equal(failureEvent.httpStatus, 503);
  assert.ok(!JSON.stringify(failureEvent).includes(providerDetail));
  const controller = new AbortController();
  await assert.rejects(standalone.runStandaloneTask({ ...manual, signal: controller.signal, onNativeCompaction,
    fetchImpl: async url => {
      assert.ok(url.endsWith('/compact'));
      controller.abort(new Error('fixture cancelled'));
      return Response.json({ output: [encryptedWindow] });
    },
  }), /fixture cancelled/);
  assert.equal(events.length, 1);
});

test('cycle compacts on 244799 + 1, carries overage, and never charges resent history', async () => {
  const limit = 244_800;
  const options = { connection: { ...connection, retryLimit: 1 }, resolveContextPolicy, preserveTailMessages: 1 };
  const history = [{ role: 'system', content: 'Keep this system prompt.' }, ...Array.from({ length: 3 },
    (_, i) => ({ role: 'assistant', content: 'Error E124 D:/fixture/old.log\n' + ('old-filler-' + i + '\n').repeat(35_000) }))];
  const input = { role: 'user', content: '保持当前任务原文。' };
  const snapshots = [], requests = [], events = [];
  const run = (pending, initialTokens) => standalone.runStandaloneTask({ ...options, messages: [...history, input],
    contextCycle: { pending, initialTokens }, onContext: (_messages, state) => snapshots.push(state), retryDelayMs: 0,
    emit: event => events.push(event),
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      const compact = body.messages[0].content === compaction.SUMMARY_PROMPT;
      requests.push(compact ? 'compact' : 'task');
      if (compact) return modelReply(summary);
      assert.deepEqual(body.messages[0], history[0]);
      assert.deepEqual(body.messages.at(-1), input);
      if (requests.length === 1) return Response.json({ error: { message: 'retry fixture' } }, { status: 503 });
      return modelReply('完成。');
    },
  });

  // The history itself is larger than the configured input budget.
  await run(String(limit - 5), 1);
  assert.ok(!requests.includes('compact'));
  const first = snapshots.at(-1).pendingTokens;
  assert.equal(BigInt(first), BigInt(limit - 4 + compression.estimateTokens('完成。')),
    'the provider retry and history must not increment the counter');
  const prior = requests.length;
  await run(String(limit - 1), 1);
  assert.equal(requests[prior], 'compact');
  const reset = events.find(event => event.type === 'context-compacted' && event.cycle)?.cycle;
  assert.ok(reset);
  assert.equal(reset.startTokens, 0);
  assert.equal(reset.peakTokens, limit);
  assert.equal(reset.remainderTokens, 0);
  assert.doesNotThrow(() => new Date(reset.resetAt).toISOString());
  await run(snapshots.at(-1).pendingTokens, limit * 2 + 13);
  const last = events.filter(event => event.type === 'context-compacted' && event.cycle).at(-1).cycle;
  assert.equal(last.cycles, '2');
  assert.equal(last.remainderTokens, compression.estimateTokens('完成。') + 13);
});

test('the same failed cycle is not repeated on a resumed request without new tokens', async () => {
  const messages = [{ role: 'system', content: 'Keep the system rules.' }, ...history, latest];
  const snapshots = [];
  const events = [];
  let summaryRequests = 0;
  const config = { connection, messages, resolveContextPolicy, preserveTailMessages: 1,
    onContext: (_messages, state) => snapshots.push(state), emit: event => events.push(event),
    fetchImpl: async (_url, init) => {
      const { messages: sent } = JSON.parse(init.body);
      if (sent[0].content === compaction.SUMMARY_PROMPT) {
        summaryRequests++;
        return Response.json({ error: { message: 'fixture unavailable' } }, { status: 500 });
      }
      return Response.json({ error: { message: 'stop at failed task' } }, { status: 400 });
    } };
  await assert.rejects(standalone.runStandaloneTask({ ...config, contextCycle: { pending: '244800' } }));
  assert.equal(summaryRequests, 1);
  const failureEvent = events.find(event => event.type === 'context-compaction-failed');
  assert.equal(failureEvent.httpStatus, 500);
  assert.ok(!JSON.stringify(failureEvent).includes('fixture unavailable'));
  assert.deepEqual(snapshots.at(-1), { pendingTokens: '244800', failedAt: '244800', replacement: null });
  await assert.rejects(standalone.runStandaloneTask({ ...config, contextCycle: { pending: '244800', failedAt: '244800' } }));
  assert.equal(summaryRequests, 1);
  assert.ok(!events.some(event => event.type === 'context-compacted'));
});

test('cycle cancellation during an asynchronous summary never commits a reset', async () => {
  const controller = new AbortController();
  const events = [], states = [];
  let modelSends = 0;
  await assert.rejects(standalone.runStandaloneTask({ connection, messages: options().messages,
    resolveContextPolicy, preserveTailMessages: 1, contextCycle: { pending: '244800' },
    onContext: (_messages, state) => states.push(state), signal: controller.signal, emit: event => events.push(event),
    fetchImpl: async (_url, init) => {
      modelSends++;
      assert.equal(JSON.parse(init.body).messages[0].content, compaction.SUMMARY_PROMPT);
      controller.abort();
      return modelReply(summary);
    } }));
  assert.equal(modelSends, 1);
  assert.equal(states.at(-1).pendingTokens, '244800');
  assert.ok(!events.some(event => event.type === 'context-compacted'));
});

test('oversized protected request still fails before sampling without altering the source', async () => {
  const protectedInput = { role: 'user', content: '必'.repeat(259_000) };
  let calls = 0;
  await assert.rejects(standalone.runStandaloneTask({ connection, messages: [options().messages[0], protectedInput],
    resolveContextPolicy, preserveTailMessages: 1, contextCycle: { pending: '0', initialTokens: 259_000 },
    fetchImpl: async () => { calls++; return modelReply(summary); } }), /保留系统指令、当前需求和受保护的工具调用记录后，剩余内容仍超过输入预算/);
  assert.equal(calls, 0);
  assert.equal(protectedInput.content.length, 259_000);
});


test('checkpoint binding changes with the account, credential revision, proxy and protocol', () => {
  const target = { ...responsesConnection, serviceId: 'svc-primary', accountBinding: 'revision-a', toolProtocol: 'auto' };
  const binding = compaction.connectionContextBinding(target);
  const checkpoint = compaction.createResponsesCheckpoint(history, ids, { scope: binding, binding, window: [encryptedWindow] });
  assert.deepEqual(compaction.restoreResponsesCheckpoint(history, ids, checkpoint, binding, binding).window, [encryptedWindow]);
  for (const changes of [{ serviceId: 'svc-other' }, { accountBinding: 'revision-b' }, { proxyUrl: 'http://127.0.0.1:9/' },
    { apiProtocol: 'chat' }, { toolProtocol: 'json' }]) {
    const next = { ...target, ...changes };
    const scope = compaction.connectionContextBinding(next);
    assert.notEqual(scope, binding);
    assert.equal(compaction.restoreResponsesCheckpoint(history, ids, checkpoint, scope, compaction.responsesBinding(next)), null);
    const plain = compaction.createNativeCheckpoint(history, ids, { scope: binding, summary, messages: [history[0]] });
    assert.equal(compaction.restoreCheckpoint(history, ids, plain, scope).covered, 0);
  }
});
