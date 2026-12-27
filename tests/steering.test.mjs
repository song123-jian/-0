import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createSteeringQueue } = require('../electron/steering-queue.cjs');
const { runModelTask } = require('../electron/agent-runtime.cjs');

const stream = (chunks) => new Response(chunks.map((chunk) => `data: ${JSON.stringify({ choices: [{ delta: chunk }] })}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });

test('steering queue validates, drains once, and expires after close', () => {
  const queue = createSteeringQueue();
  assert.equal(queue.enqueue({ id: 's1', text: '继续检查结果' }), true);
  assert.deepEqual(queue.drain(), [{ id: 's1', text: '继续检查结果' }]);
  assert.deepEqual(queue.drain(), []);
  assert.throws(() => queue.enqueue({ id: 's4', text: ' ' }), /引导内容/);
  queue.enqueue({ id: 's2', text: '不要重复写入' });
  assert.deepEqual(queue.close(), [{ id: 's2', text: '不要重复写入' }]);
  assert.throws(() => queue.enqueue({ id: 's3', text: '已结束' }), /已结束/);
});

test('steering queue keeps sanitized source metadata and leaves legacy text unqualified', () => {
  const queue = createSteeringQueue();
  queue.enqueue({ id: 'qualified', text: '总结原文', fileContext: '完整原文',
    fileContextMeta: { kind: 'chat', sourceResolved: true, truncated: false } });
  queue.enqueue({ id: 'directory', text: '总结目录', fileContext: '目录清单',
    fileContextMeta: { kind: 'folder', sourceResolved: true, truncated: false } });
  queue.enqueue({ id: 'legacy', text: '总结旧资料', fileContext: '旧版资料' });
  const [qualified, directory, legacy] = queue.drain();
  assert.deepEqual(qualified.fileContextMeta, { kind: 'chat', sourceResolved: true, truncated: false });
  assert.deepEqual(directory.fileContextMeta, { kind: 'folder', sourceResolved: false, truncated: false });
  assert.equal(legacy.fileContextMeta, undefined);
});

test('withdrawal can only remove still-pending steering and keeps sibling items', () => {
  const queue = createSteeringQueue();
  queue.enqueue({ id: 'to-withdraw', text: '移除整个未发送补充' });
  queue.enqueue({ id: 'to-keep', text: '保留别的补充' });
  assert.equal(queue.withdraw('other-chat-id'), false);
  assert.equal(queue.withdraw('to-withdraw'), true);
  assert.equal(queue.withdraw('to-withdraw'), false);
  assert.deepEqual(queue.drain().map(item => item.id), ['to-keep']);
  assert.equal(queue.withdraw('to-keep'), false);
  assert.throws(() => queue.enqueue({ id: 'to-withdraw', text: '过期的重复提交' }), /已提交/);
});

test('steering queue notifies active listeners and stops after unsubscribe', () => {
  const queue = createSteeringQueue();
  let notifications = 0;
  const unsubscribe = queue.subscribe(() => { notifications++; });
  queue.enqueue({ id: 'wake-1', text: '更新要求' });
  assert.equal(notifications, 1);
  unsubscribe();
  queue.enqueue({ id: 'wake-2', text: '再补充一条' });
  assert.equal(notifications, 1);
});

test('a running supplement restarts model generation and removes the abandoned partial text', async () => {
  const queue = createSteeringQueue(), requests = [], events = [], listeners = new Set();
  const controller = new AbortController();
  let firstRequestStarted, firstResponseCancelled = false;
  const firstStarted = new Promise(resolve => { firstRequestStarted = resolve; });
  const task = runModelTask({ connection: { endpoint: 'http://fixture/v1/chat/completions', model: 'fixture', apiKey: 'fixture' },
    signal: controller.signal, messages: [{ role: 'user', content: '原始实施任务' }],
    takeSteering: () => queue.drain(), subscribeSteering: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    emit: event => events.push(event),
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(init.body));
      if (requests.length === 1) return new Response(new ReadableStream({
        start(streamController) {
          streamController.enqueue(Buffer.from('data: ' + JSON.stringify({ choices: [{ delta: { content: '过期的半截答复' } }] }) + '\n\n'));
          firstRequestStarted();
        },
        cancel() { firstResponseCancelled = true; },
      }), { headers: { 'content-type': 'text/event-stream' } });
      return stream([{ content: '已按补充要求完成并验证。' }]);
    },
  });

  let timeout;
  try {
    await firstStarted;
    for (let index = 0; index < 100 && !events.some(event => event.type === 'delta'); index++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(events.some(event => event.type === 'delta'), 'the initial partial reply reached the live transcript');
    queue.enqueue({ id: 'amendment', text: '把处理范围改为仅更新当前文件' });
    for (const listener of listeners) listener();
    const result = await Promise.race([task, new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('补充未能唤醒当前模型请求')), 1500); })]);
    assert.equal(requests.length, 2);
    assert.match(JSON.stringify(requests[1].messages), /仅更新当前文件/);
    assert.equal(result.text, '已按补充要求完成并验证。');
    let visible = '';
    for (const event of events) {
      if (event.type === 'delta') visible += event.text;
      if (event.type === 'replace-content') visible = event.text;
    }
    assert.equal(visible, result.text);
    assert.ok(events.some(event => event.type === 'request-metrics' && event.status === 'steered'));
    for (let index = 0; index < 20 && !firstResponseCancelled; index++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(firstResponseCancelled, true);
  } finally {
    clearTimeout(timeout);
    if (!controller.signal.aborted) controller.abort();
    await task.catch(() => {});
  }
});

test('a running tool is not interrupted by a supplement and its side effect is not replayed', async () => {
  const queue = createSteeringQueue(), requests = [], listeners = new Set();
  const controller = new AbortController();
  let startTool, releaseTool;
  const toolStarted = new Promise(resolve => { startTool = resolve; });
  const toolGate = new Promise(resolve => { releaseTool = resolve; });
  let toolEffects = 0, toolWasAborted = false;
  const task = runModelTask({ connection: { endpoint: 'http://fixture/v1/chat/completions', model: 'fixture' },
    signal: controller.signal, messages: [{ role: 'user', content: '原始实施任务' }], takeSteering: () => queue.drain(),
    subscribeSteering: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    tools: [{ type: 'function', function: { name: 'write_file', parameters: { type: 'object' } } }],
    executeTool: async (_name, _args, { signal }) => {
      toolEffects++;
      signal.addEventListener('abort', () => { toolWasAborted = true; }, { once: true });
      startTool();
      await toolGate;
      return { ok: true, output: '文件已写入' };
    },
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(init.body));
      const call = (index, id, argumentsJson) => ({ index, id, type: 'function', function: { name: 'write_file', arguments: argumentsJson } });
      if (requests.length === 1) return stream([{ tool_calls: [call(0, 'write-once', '{}'), call(1, 'old-second', '{"path":"out-of-scope"}')] }]);
      if (requests.length === 2) return stream([{ tool_calls: [call(0, 'replay', '{}')] }]);
      return stream([{ content: '已按补充复核文件。' }]);
    },
  });

  let timer;
  try {
    await Promise.race([toolStarted, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('模拟工具未启动')), 1500); })]);
    assert.equal(listeners.size, 0, 'there is no active model request while the tool runs');
    queue.enqueue({ id: 'tool-safe-amendment', text: '写入后再核对文件内容' });
    assert.equal(toolWasAborted, false);
    releaseTool();
    const result = await task;
    assert.equal(toolWasAborted, false);
    assert.equal(toolEffects, 1);
    assert.equal(requests.length, 3);
    const prior = requests[1].messages;
    const at = prior.findIndex(message => message.tool_calls?.[0]?.id === 'write-once');
    assert.equal(prior[at + 1].tool_call_id, 'write-once');
    assert.equal(JSON.parse(prior[at + 1].content).ok, true);
    assert.equal(prior[at + 2].tool_call_id, 'old-second');
    assert.equal(JSON.parse(prior[at + 2].content).skipped_for_steering, true);
    assert.match(prior[at + 3].content, /再核对文件内容/);
    assert.equal(JSON.parse(requests[2].messages.find(message => message.tool_call_id === 'replay').content).loop_replay_blocked, true);
    assert.match(result.text, /按补充复核文件/);
  } finally { clearTimeout(timer); releaseTool(); await task.catch(() => {}); }
});

test('runtime injects steering at the next model request boundary and acknowledges it', async () => {
  const queue = createSteeringQueue();
  const requests = [], events = [];
  const result = await runModelTask({
    connection: { endpoint: 'http://fixture/v1/chat/completions', model: 'fixture', apiKey: 'fixture' },
    messages: [{ role: 'user', content: '执行任务' }],
    takeSteering: () => queue.drain(),
    emit: event => events.push(event),
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body); requests.push(body);
      if (requests.length === 1) queue.enqueue({ id: 's1', text: '请在下一轮先核对已有结果' });
      return stream(requests.length === 1
        ? [{ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] }, { content: '' }, { content: '' }]
        : [{ content: '已按引导核对结果。' }, { content: '' }]);
    },
    tools: [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object' } } }],
    executeTool: async () => ({ ok: true, output: '结果' }),
  });
  assert.equal(result.text, '已按引导核对结果。');
  assert.equal(requests.length, 2);
  assert.match(JSON.stringify(requests[1].messages), /请在下一轮先核对已有结果/);
  assert.deepEqual(events.filter(event => event.type === 'steering-accepted').map(event => event.steeringId), ['s1']);
});

test('a running supplement asks the model to update an existing plan before continuing', async () => {
  const queue = createSteeringQueue(), requests = [], events = [], plans = [];
  const originalPlan = [
    { text: '已完成的核对', status: 'completed' },
    { text: '继续实施现有功能', status: 'in_progress' },
  ];
  const revisedPlan = [
    originalPlan[0],
    { text: '先把补充要求纳入当前计划', status: 'in_progress' },
    { text: '继续实施并按补充要求验收', status: 'pending' },
  ];
  const result = await runModelTask({
    connection: { endpoint: 'http://fixture/v1/chat/completions', model: 'fixture', apiKey: 'fixture' },
    messages: [{ role: 'user', content: '执行原任务' }],
    takeSteering: () => queue.drain(),
    emit: event => events.push(event),
    tools: [{ type: 'function', function: { name: 'update_plan', parameters: { type: 'object' } } }],
    executeTool: async (_name, args) => {
      plans.push(args.steps);
      if (plans.length === 1) queue.enqueue({ id: '34436172-5ca0-44cd-aeca-7321f5c9bfd6', text: '补充要求：先纳入任务计划，再继续实施' });
      return { ok: true, plan: args.steps, activity: { title: '更新计划', plan: args.steps } };
    },
    fetchImpl: async (_url, input) => {
      requests.push(JSON.parse(input.body));
      const call = steps => ({ tool_calls: [{ index: 0, id: `plan-${requests.length}`, type: 'function',
        function: { name: 'update_plan', arguments: JSON.stringify({ steps }) } }] });
      return stream(requests.length === 1 ? [call(originalPlan)] : requests.length === 2 ? [call(revisedPlan)] : [{ content: '计划已更新，继续执行。' }]);
    },
  });

  assert.equal(result.text, '计划已更新，继续执行。');
  assert.equal(requests.length, 3);
  assert.deepEqual(plans, [originalPlan, revisedPlan]);
  const followUpMessages = requests[1].messages.filter(message => message.role === 'user');
  assert.match(JSON.stringify(followUpMessages), /补充要求：先纳入任务计划，再继续实施/);
  assert.match(JSON.stringify(followUpMessages), /当前任务已有计划/);
  assert.match(JSON.stringify(followUpMessages), /保留已完成步骤/);
  assert.match(JSON.stringify(followUpMessages), /补充编号 34436172-5ca0-44cd-aeca-7321f5c9bfd6/);
  assert.equal(requests[1].tools.some(tool => tool.function.name === 'update_plan'), true);
  assert.deepEqual(events.filter(event => event.type === 'steering-accepted').map(event => event.steeringId), ['34436172-5ca0-44cd-aeca-7321f5c9bfd6']);
});
test('a supplement queued during a final text response continues the same task', async () => {
  const queue = createSteeringQueue(), requests = [], events = [];
  const result = await runModelTask({ connection: { endpoint: 'http://fixture/v1/chat/completions', model: 'fixture' },
    messages: [{ role: 'user', content: '原始任务' }], takeSteering: () => queue.drain(), emit: event => events.push(event),
    fetchImpl: async (_url, input) => {
      const body = JSON.parse(input.body); requests.push(body);
      if (requests.length === 1) queue.enqueue({ id: 'late', text: '结束前补充内容' });
      return stream([{ content: requests.length === 1 ? '初步答复。' : '已处理补充。' }]);
    } });
  assert.equal(requests.length, 2);
  assert.match(JSON.stringify(requests[1].messages), /结束前补充内容/);
  assert.match(result.text, /已处理补充/);
  assert.deepEqual(events.filter(event => event.type === 'steering-accepted').map(event => event.steeringId), ['late']);
});

test('a supplement queued before goal_finish delays completion until it is handled', async () => {
  const queue = createSteeringQueue(), requests = [], events = [];
  const result = await runModelTask({ connection: { endpoint: 'http://fixture/v1/chat/completions', model: 'fixture' }, goal: {},
    messages: [{ role: 'user', content: '持续目标' }], takeSteering: () => queue.drain(), emit: event => events.push(event),
    fetchImpl: async (_url, input) => {
      const body = JSON.parse(input.body); requests.push(body);
      if (requests.length === 1) queue.enqueue({ id: 'goal-late', text: '完成前补充目标' });
      return stream([{ tool_calls: [{ index: 0, id: 'finish-' + requests.length, type: 'function', function: { name: 'goal_finish',
        arguments: JSON.stringify({ status: 'completed', summary: '已完成', evidence: requests.length === 1 ? '初步证据' : '补充后证据' }) } }] }]);
    } });
  assert.equal(requests.length, 2);
  assert.match(JSON.stringify(requests[1].messages), /完成前补充目标/);
  assert.equal(result.goalStatus, 'completed');
  assert.match(result.text, /补充后证据/);
  assert.deepEqual(events.filter(event => event.type === 'steering-accepted').map(event => event.steeringId), ['goal-late']);
});

test('several running supplements are injected in order once without replaying a tool', async () => {
  const queue = createSteeringQueue(), requests = [], events = [];
  let effects = 0;
  await runModelTask({ connection: { endpoint: 'http://fixture/v1/chat/completions', model: 'fixture' }, messages: [{ role: 'user', content: '原始任务' }],
    takeSteering: () => queue.drain(), emit: event => events.push(event),
    tools: [{ type: 'function', function: { name: 'write_file', parameters: { type: 'object' } } }],
    executeTool: async () => { effects++; queue.enqueue({ id: 'first', text: '补充第一条' }); queue.enqueue({ id: 'second', text: '补充第二条' }); return { ok: true }; },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body); requests.push(body);
      return stream(requests.length === 1 ? [{ tool_calls: [{ index: 0, id: 'write_once', type: 'function', function: { name: 'write_file', arguments: '{}' } }] }] : [{ content: '已整合补充' }]);
    },
  });
  assert.equal(effects, 1); assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].messages.filter(m => m.role === 'user').map(m => m.content.split('\n').at(-1)), ['原始任务', '补充第一条', '补充第二条']);
  assert.deepEqual(events.filter(e => e.type === 'steering-accepted').map(e => e.steeringId), ['first', 'second']);
});

test('an attachment-only running supplement reaches the same model and has one receipt', async () => {
  const queue = createSteeringQueue(), requests = [], receipts = [];
  const images = [{ name: 'reference.png', dataUrl: 'data:image/png;base64,AAEC' }];
  const attachments = [{ name: 'ref.txt', size: 15, parsed: true, format: 'text', text: 'FILE_MARKER_195' }];
  const result = await runModelTask({ connection: { endpoint: 'http://fixture/v1/chat/completions', model: 'fixture', apiKey: 'fixture' },
    messages: [{ role: 'user', content: '原任务' }], takeSteering: () => queue.drain(),
    emit: event => { if (event.type === 'steering-accepted') receipts.push(event.steeringId); },
    fetchImpl: async (_url, input) => {
      requests.push(JSON.parse(input.body));
      assert.deepEqual(receipts, []);
      if (requests.length === 1) queue.enqueue({ id: 'with-material', text: '', images, attachments, fileContext: '项目资料 CONTEXT_195' });
      return stream([{ content: requests.length === 1 ? '正在处理。' : '已接收资料。' }]);
    } });
  assert.equal(result.text, '正在处理。\n\n已接收资料。');
  assert.equal(requests.length, 2);
  const submitted = requests[1].messages.find(message => Array.isArray(message.content));
  assert.equal(submitted.content[1].image_url.url, images[0].dataUrl);
  assert.match(submitted.content[0].text, /FILE_MARKER_195/);
  assert.match(submitted.content[0].text, /CONTEXT_195/);
  assert.deepEqual(receipts, ['with-material']);
  assert.throws(() => queue.enqueue({ id: 'with-material', text: '重复提交' }), /已提交/);
});

test('an oversized supplement is deferred without interrupting the original reply or claiming a receipt', async () => {
  const queue = createSteeringQueue(), events = [], requests = [];
  const result = await runModelTask({ connection: { endpoint: 'http://fixture/v1/chat/completions', model: 'fixture', apiKey: 'fixture', contextWindowTokens: 4096 },
    messages: [{ role: 'user', content: '原任务' }], takeSteering: () => queue.drain(),
    emit: event => events.push(event),
    fetchImpl: async (_url, input) => {
      requests.push(JSON.parse(input.body));
      queue.enqueue({ id: 'large', text: '补充证据。'.repeat(6000) });
      return stream([{ content: '原任务结果。' }]);
    } });
  assert.equal(result.text, '原任务结果。');
  assert.equal(requests.length, 1);
  const receipts = events.filter(event => event.type.startsWith('steering-'));
  assert.deepEqual(receipts.map(({ type, steeringId }) => [type, steeringId]), [['steering-deferred', 'large']]);
  assert.equal(receipts[0].budget.overBudget, true);
});


test('HTTP 200 and transport-only SSE leave an interrupted supplement unconfirmed and unreplayed', async () => {
  const queue = createSteeringQueue(), events = [], bodies = [], snapshots = [];
  queue.enqueue({ id: 'awaiting-body', text: '本次补充应只发出一次' });
  await assert.rejects(runModelTask({
    connection: { endpoint: 'http://fixture/v1/chat/completions', model: 'fixture', apiKey: 'fixture', retryLimit: 5 },
    messages: [{ role: 'user', content: '原任务' }], takeSteering: () => queue.drain(),
    onContext: items => snapshots.push(structuredClone(items)),
    emit: event => events.push(event),
    fetchImpl: async (_, init) => {
      bodies.push(JSON.parse(init.body));
      return new Response('data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n' +
        'data: {"error":{"code":"server_error","message":"Upstream connection reset by peer (HTTP/2 INTERNAL_ERROR)."}}\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
    },
  }), { resumable: true });
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].messages.filter(item => item.content?.includes('本次补充应只发出一次')).length, 1);
  assert.deepEqual(events.filter(e => e.type.startsWith('steering-')).map(e => [e.type,e.steeringId]),
    [['steering-dispatching','awaiting-body'], ['steering-unknown','awaiting-body']]);
  assert.ok(snapshots.every(items => items.every(item => !item.content?.includes('本次补充应只发出一次'))));
});
