import test from 'node:test';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { applyTranscriptOperation, messageDisplayEntries, operationCaption } from '../src/lib/message-presentation.js';
const require = createRequire(import.meta.url);
const { normalizeOperations } = require('../electron/conversations.cjs');
const { runModelTask } = require('../electron/agent-runtime.cjs');
const { pairedCheckpoint } = require('../electron/task-continuation.cjs');
const connection = { endpoint: 'http://127.0.0.1/v1/chat/completions', model: 'mode6', apiKey: 'fixture', toolProtocol: 'native' };
const tools = ['read_file', 'write_file', 'run_command'].map(name => ({ type: 'function', function: { name, parameters: { type: 'object' } } }));
const call = (name, args = {}, id = 'call') => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const reply = message => new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', ...message } }] }), { headers: { 'content-type': 'application/json' } });
const tool = (name, args) => reply({ tool_calls: [call(name, args)] });
const final = () => reply({ content: '已核对保留结果。' });
const readResult = hash => ({ ok: true, path: 'source/ui/main_window_quotes.py', hash, start_line: 100, content: '100: actual code', activity: { title: '读取文件', startedAt: Math.random() } });
const recovered = events => events.filter(event => event.type === 'operation' && event.operation.name === 'model_loop_recovery');

test('identical reads interrupt and retry the selected model with all real results retained', async () => {
  let requests = 0, executions = 0; const events = [], bodies = [];
  await runModelTask({ connection, messages: [{ role: 'user', content: '修复代码' }], tools,
    emit: event => events.push(event), executeTool: async () => { executions++; return readResult('same'); },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body); bodies.push(body); requests++;
      if (recovered(events).length || requests > 12) return final();
      return tool('read_file', requests % 2 ? { path: './source/ui/main_window_quotes.py', start_line: 100 } : { max_lines: 240, start_line: 100, path: 'source\\ui\\main_window_quotes.py' });
    },
  });
  assert.equal(executions, 6); assert.equal(recovered(events).length, 1);
  assert.ok(bodies.every(body => body.model === 'mode6'));
  assert.equal(bodies.at(-1).messages.filter(item => item.role === 'tool').length, 6);
  assert.match(bodies.at(-1).messages.at(-1).content, /无进展|循环/);
});

test('short A/B cycles are detected even though individual reads are not consecutive', async () => {
  let requests = 0, executed = 0; const events = [];
  await runModelTask({ connection, messages: [], tools, emit: event => events.push(event),
    executeTool: async (_name, args) => { executed++; return { ok: true, content: args.path }; },
    fetchImpl: async () => ++requests > 12 || recovered(events).length ? final() : tool('read_file', { path: requests % 2 ? 'a.js' : 'b.js' }),
  });
  assert.equal(executed, 6); assert.equal(recovered(events).length, 1);
});

test('new file hashes, pagination and ordinary long tasks are not cut off', async () => {
  let requests = 0; const events = [];
  const result = await runModelTask({ connection, messages: [], tools, emit: event => events.push(event),
    executeTool: async (_name, args) => ({ ok: true, hash: 'changed-' + requests, content: 'actual ' + args.start_line }),
    fetchImpl: async () => ++requests > 35 ? final() : tool('read_file', { path: 'large.js', start_line: requests < 15 ? 1 : requests }),
  });
  assert.equal(result.operations, 35); assert.equal(recovered(events).length, 0);
});

test('persistent loops stop after two automatic recoveries without submitting completion', async () => {
  let requests = 0, executed = 0; const events = [];
  await assert.rejects(runModelTask({ connection, messages: [], tools, emit: event => events.push(event),
    executeTool: async () => { executed++; return readResult('same'); },
    fetchImpl: async () => ++requests > 60 ? final() : tool('read_file', { path: 'same.py', start_line: 100 }),
  }), error => error.code === 'MODEL_LOOP_BLOCKED' && /2次|2 次/.test(error.message));
  assert.equal(executed, 18); assert.equal(requests, 18); assert.equal(recovered(events).length, 2);
  assert.ok(events.some(event => event.type === 'operation' && event.operation.name === 'model_loop_stopped'));
});

test('a looping tool batch is interrupted and every unexecuted call receives a paired result', async () => {
  let requests = 0, reads = 0, writes = 0, lastContext; const events = [];
  await runModelTask({ connection, messages: [], tools, emit: event => events.push(event), onContext: items => { lastContext = [...items]; },
    executeTool: async name => { if (name === 'write_file') writes++; else reads++; return readResult('same'); },
    fetchImpl: async () => ++requests > 1 ? final() : reply({ tool_calls: [...Array.from({ length: 8 }, (_, i) => call('read_file', { path: 'same' }, 'read-' + i)), call('write_file', { path: 'must-not-write', content: 'unsafe' }, 'write')] }),
  });
  assert.equal(reads, 6); assert.equal(writes, 0); assert.equal(recovered(events).length, 1);
  const called = lastContext.flatMap(item => item.tool_calls || []).map(item => item.id);
  assert.deepEqual(lastContext.filter(item => item.role === 'tool').map(item => item.tool_call_id), called);
  assert.equal(JSON.parse(lastContext.find(item => item.tool_call_id === 'write').content).interrupted_for_loop, true);
});

test('automatic recovery blocks replay of a successful command and preserves its evidence', async () => {
  let requests = 0, commands = 0; const bodies = [];
  await runModelTask({ connection, messages: [], tools,
    executeTool: async name => name === 'run_command' ? (commands++, { ok: true, output: 'actual successful side effect', exitCode: 0 }) : readResult('same'),
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(init.body)); requests++;
      if (requests === 1 || requests === 8) return tool('run_command', { command: 'append actual result' });
      return requests < 8 ? tool('read_file', { path: 'same' }) : final();
    },
  });
  assert.equal(commands, 1);
  const result = JSON.parse(bodies.at(-1).messages.findLast(item => item.role === 'tool').content);
  assert.equal(result.loop_replay_blocked, true); assert.match(result.cached_result.output, /actual successful/);
});

test('a fresh successful file change allows the same validation command to run against new code', async () => {
  let requests = 0, commands = 0;
  await runModelTask({ connection, messages: [], tools,
    executeTool: async name => name === 'run_command' ? (commands++, { ok: true, exitCode: 0, output: 'validated' })
      : name === 'write_file' ? { ok: true, hash: 'new-code' } : readResult('same'),
    fetchImpl: async () => {
      requests++;
      if (requests === 1 || requests === 9) return tool('run_command', { command: 'node --check current.js' });
      if (requests === 8) return tool('write_file', { path: 'current.js', expected_hash: 'old-code', content: 'new actual code' });
      return requests < 8 ? tool('read_file', { path: 'same' }) : final();
    },
  });
  assert.equal(commands, 2);
});

test('user cancellation takes priority over an automatic recovery', async () => {
  const controller = new AbortController(); let requests = 0;
  await assert.rejects(runModelTask({ connection, messages: [], tools, signal: controller.signal,
    emit: event => { if (event.type === 'operation' && event.operation.name === 'model_loop_recovery') controller.abort(); },
    executeTool: async () => readResult('same'),
    fetchImpl: async () => ++requests > 30 ? final() : tool('read_file', { path: 'same' }),
  }), /停止/);
  assert.equal(requests, 6);
});

test('manual executor switching is applied before a recovery request and keeps previous results', async () => {
  let pending = false, switched = false, requests = 0; const models = [];
  await runModelTask({ connection, messages: [], tools,
    emit: event => { if (event.type === 'operation' && event.operation.name === 'model_loop_recovery') pending = true; },
    takeExecution: () => pending && !switched ? (switched = true, { connection: { ...connection, model: 'mode5' }, systemPrompt: '用户选择模型5' }) : null,
    executeTool: async () => readResult('same'),
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body); models.push(body.model);
      if (body.model === 'mode5') { assert.equal(body.messages.filter(item => item.role === 'tool').length, 6); return final(); }
      return ++requests > 30 ? final() : tool('read_file', { path: 'same' });
    },
  });
  assert.equal(switched, true); assert.deepEqual(models, [...Array(6).fill('mode6'), 'mode5']);
});

test('pause gates remain authoritative while recovery is queued', async () => {
  let requests = 0, paused = false, release; const gate = new Promise(resolve => { release = resolve; });
  let recoverySeen; const detected = new Promise(resolve => { recoverySeen = resolve; });
  const task = runModelTask({ connection, messages: [], tools,
    waitIfPaused: async () => { if (paused) await gate; },
    emit: event => { if (event.type === 'operation' && event.operation.name === 'model_loop_recovery') { paused = true; recoverySeen(); } },
    executeTool: async () => readResult('same'),
    fetchImpl: async () => ++requests > 6 ? final() : tool('read_file', { path: 'same' }),
  });
  const observed = await Promise.race([detected.then(() => true), task.then(() => false)]);
  assert.equal(observed, true); await new Promise(resolve => setTimeout(resolve, 20)); assert.equal(requests, 6);
  paused = false; release(); await task; assert.equal(requests, 7);
});

test('new actual evidence resets the recovery budget for later independent work', async () => {
  let requests = 0; const events = [];
  await runModelTask({ connection, messages: [], tools, emit: event => events.push(event),
    executeTool: async (_name, args) => ({ ok: true, content: args.path, hash: args.path }),
    fetchImpl: async () => ++requests > 24 ? final() : tool('read_file', { path: 'stage-' + Math.floor((requests - 1) / 6) }),
  });
  assert.equal(recovered(events).length, 4);
});

test('JSON compatible channels receive the same loop protection and preserved results', async () => {
  let requests = 0; const events = [];
  await runModelTask({ connection: { ...connection, toolProtocol: 'json' }, messages: [], tools,
    emit: event => events.push(event), executeTool: async () => readResult('same'),
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body); assert.equal(body.tools, undefined); requests++;
      return reply({ content: JSON.stringify(recovered(events).length || requests > 12 ? { type: 'final', content: '保留结果后完成' } : { type: 'tool', name: 'read_file', arguments: { path: 'same' } }) });
    },
  });
  assert.equal(requests, 7); assert.equal(recovered(events).length, 1);
});

test('a resumed task skips an identical command from a successful legacy attempt, but permits unfinished work', async () => {
  const workspaceRoot = path.resolve('effect-fixture');
  const command = 'Add-Content -LiteralPath log.txt -Value completed';
  const nextCommand = 'Add-Content -LiteralPath log.txt -Value remaining';
  const resumedOperations = normalizeOperations([
    { name: 'run_command', status: 'succeeded', detail: command, path: workspaceRoot, exitCode: 0 },
    { name: 'run_command', status: 'cancelled', detail: nextCommand, path: workspaceRoot, exitCode: null },
  ], 0);
  const executed = [], bodies = [], events = [];
  const responses = [tool('run_command', { command, cwd: './', timeout_ms: 2000 }), tool('run_command', { command: nextCommand }), final()];
  await runModelTask({ connection, messages: [], tools, workspaceRoot, resumedOperations,
    emit: event => events.push(event),
    executeTool: async (_name, args) => { executed.push(args.command); return { ok: true, exitCode: 0 }; },
    fetchImpl: async (_url, init) => { bodies.push(JSON.parse(init.body)); return responses.shift(); },
  });
  assert.deepEqual(executed, [nextCommand]);
  const result = JSON.parse(bodies[1].messages.findLast(item => item.role === 'tool').content);
  assert.equal(result.loop_replay_blocked, true);
  assert.equal(result.cached_result.ok, true);
  const deferred = events.find(event => event.type === 'operation' && event.operation.status === 'deferred').operation;
  const live = applyTranscriptOperation({ content: '', pending: true, runtimeNarrative: true }, deferred);
  assert.equal(operationCaption(deferred), '已拦截重复操作');
  assert.equal(operationCaption(messageDisplayEntries(live)[0].operation), '已拦截重复操作');
  const saved = normalizeOperations(JSON.parse(JSON.stringify(live.operations)), 0)[0];
  assert.equal(operationCaption(saved), '已拦截重复操作');
  assert.match(saved.output, /已在接续前成功完成/);
});

test('two identical failed calls remain stopped after their paired checkpoint is reopened', async () => {
  const failedArgs = { path: 'failed.txt', content: 'same route' };
  const alternativeArgs = { path: 'alternative.txt', content: 'changed route' };
  let savedMessages, firstRequests = 0, firstExecutions = 0;
  await runModelTask({ connection, messages: [{ role: 'user', content: '完成文件写入' }], tools,
    onContext: messages => { savedMessages = structuredClone(messages); },
    executeTool: async () => { firstExecutions++; return { ok: false, error: 'fixture failure' }; },
    fetchImpl: async () => ++firstRequests <= 2 ? tool('write_file', failedArgs) : final(),
  });
  assert.equal(firstExecutions, 2);
  const reopenedMessages = pairedCheckpoint(savedMessages);
  assert.equal(reopenedMessages.filter(item => item.role === 'tool').length, 2);

  const operations = [], executed = [];
  let resumedRequests = 0;
  await runModelTask({ connection, messages: reopenedMessages, tools, resumeCompletedEffects: true,
    emit: event => { if (event.type === 'operation') operations.push(event.operation); },
    executeTool: async (_name, args) => { executed.push(args); return { ok: true, output: 'alternative succeeded' }; },
    fetchImpl: async () => {
      resumedRequests++;
      if (resumedRequests === 1) return tool('write_file', failedArgs);
      if (resumedRequests === 2) return tool('write_file', alternativeArgs);
      return final();
    },
  });
  assert.equal(resumedRequests, 3);
  assert.deepEqual(executed, [alternativeArgs]);
  const deferred = operations.find(operation => operation.status === 'deferred');
  assert.equal(deferred.deferredReason, 'failure-route-stopped');
  assert.equal(operationCaption(deferred), '已停止连续失败的调用');
});

test('exactly completed writes stay protected after saving and reopening an interrupted attempt', async () => {
  const workspaceRoot = path.resolve('effect-fixture');
  const args = { path: './result.txt', expected_hash: 'new', content: 'scoped fixture' };
  const events = [], executed = [];
  let responses = [tool('write_file', args), final()];
  await runModelTask({ connection, messages: [], tools, workspaceRoot, emit: event => events.push(event),
    executeTool: async () => ({ ok: true, path: args.path }), fetchImpl: async () => responses.shift(),
  });
  const resumedOperations = normalizeOperations(events.filter(event => event.type === 'operation').map(event => event.operation), 0);
  assert.match(resumedOperations.find(item => item.status === 'succeeded').completedEffectKey, /^[a-f0-9]{64}$/);
  responses = [tool('write_file', { ...args, path: path.join(workspaceRoot, 'result.txt') }),
    tool('write_file', { ...args, content: 'new intended content', expected_hash: 'new-baseline' }), final()];
  await runModelTask({ connection, messages: [], tools, workspaceRoot, resumedOperations,
    executeTool: async (_name, input) => { executed.push(input.content); return { ok: true }; },
    fetchImpl: async () => responses.shift(),
  });
  assert.deepEqual(executed, ['new intended content']);
});
