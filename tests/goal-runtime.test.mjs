import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { runModelTask } = require('../electron/agent-runtime.cjs');
const { normalizeLibrary } = require('../electron/conversations.cjs');
const { goalElapsedMs, transitionGoalRun } = require('../electron/conversation-goals.cjs');
const connection = { endpoint: 'http://127.0.0.1/v1/chat/completions', apiKey: 'fixture', model: 'fixture' };
test('explicit goal continues after interim answer then stops at evidence-bearing finish', async () => {
  let calls = 0;
  const result = await runModelTask({ connection, messages: [], tools: [], goal: { maxRequests: 4 }, fetchImpl: async () => {
    calls++;
    return Response.json({ choices: [{ message: calls === 1 ? { content: '继续检查' } : { tool_calls: [{ id: 'finish', type: 'function', function: { name: 'goal_finish', arguments: JSON.stringify({ status: 'completed', summary: '已完成', evidence: '已回读结果' }) } }] } }] });
  } });
  assert.equal(calls, 2); assert.equal(result.goalStatus, 'completed'); assert.match(result.text, /已完成/);
});
test('goal ignores a legacy request budget and continues until an evidence-bearing finish', async () => {
  let calls = 0;
  const result = await runModelTask({ connection, messages: [], goal: { maxRequests: 1 }, fetchImpl: async () => { calls++; return Response.json({ choices: [{ message: calls === 1 ? { content: '仍在处理' } : { tool_calls: [{ id: 'finish', type: 'function', function: { name: 'goal_finish', arguments: JSON.stringify({ status: 'completed', summary: '已完成', evidence: '已回读结果' }) } }] } }] }); } });
  assert.equal(calls, 2); assert.equal(result.goalStatus, 'completed');
});
test('goal completion waits for verification after a successful file write', async () => {
  let calls = 0;
  const operations = [];
  const toolCall = (name, args) => ({
    tool_calls: [{ id: `call-${calls}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  });
  const result = await runModelTask({
    connection,
    messages: [],
    tools: ['write_file', 'read_file'].map(name => ({ type: 'function', function: { name, description: name,
      parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path'] } } })),
    goal: {},
    workspaceRoot: 'C:/goal-workspace',
    verifyChangedFiles: true,
    executeTool: async (_name, args) => ({ ok: true, path: args.path, content: '已写入的内容' }),
    emit: event => { if (event.type === 'operation') operations.push(event.operation); },
    fetchImpl: async (_url, options) => {
      calls++;
      const messages = JSON.parse(options.body).messages;
      const toolResults = messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content));
      if (calls === 1) return Response.json({ choices: [{ message: toolCall('write_file', { path: 'goal-proof.txt', content: '已写入的内容' }) }] });
      if (calls === 2) return Response.json({ choices: [{ message: toolCall('goal_finish', { status: 'completed', summary: '已完成', evidence: '文件已写入' }) }] });
      if (calls === 3) {
        assert.equal(toolResults.at(-1).ok, false);
        assert.match(toolResults.at(-1).error, /goal-proof\.txt/);
        return Response.json({ choices: [{ message: toolCall('read_file', { path: 'goal-proof.txt' }) }] });
      }
      assert.equal(calls, 4);
      assert.equal(toolResults.at(-1).content, '已写入的内容');
      return Response.json({ choices: [{ message: toolCall('goal_finish', { status: 'completed', summary: '已完成', evidence: 'goal-proof.txt 已回读' }) }] });
    },
  });

  assert.equal(calls, 4);
  assert.equal(result.goalStatus, 'completed');
  assert.equal(result.rounds, 4);
  assert.equal(operations.filter(operation => operation.name === 'goal_finish' && operation.status === 'failed').length, 1);
  assert.equal(operations.filter(operation => operation.name === 'write_file' && operation.status === 'succeeded').length, 1);
});
test('ordinary chat does not silently enter a goal loop', async () => {
  let calls = 0;
  await runModelTask({ connection, messages: [], fetchImpl: async () => { calls++; return Response.json({ choices: [{ message: { content: '回答' } }] }); } });
  assert.equal(calls, 1);
});
test('restart changes persisted running goal to paused', () => {
  const result = normalizeLibrary({ conversations: [{ id: 'goal', goal: '完成文件', goalRun: {
    status: 'running', runId: 'run-1', messageId: 'record-1', rounds: 2, elapsedMs: 12000, startedAt: 1000, summary: '已核对一项',
  }, messages: [] }] }, new Date(90_000).toISOString());
  assert.equal(result.conversations[0].goalRun.status, 'paused');
  assert.equal(result.conversations[0].goalRun.rounds, 2);
  assert.equal(result.conversations[0].goalRun.elapsedMs, 12000);
  assert.equal(result.conversations[0].goalRun.startedAt, undefined);
  assert.equal(result.conversations[0].goalRun.runId, 'run-1');
  assert.equal(result.conversations[0].goalRun.messageId, 'record-1');
});

test('goal duration accumulates while running, freezes while paused, and excludes restart downtime', () => {
  const running = transitionGoalRun({ status: 'paused', elapsedMs: 12000, runId: 'run-1' }, 'running', 5000);
  assert.equal(goalElapsedMs(running, 8500), 15500);

  const checkpoint = transitionGoalRun(running, 'running', 8500, { rounds: 3 });
  assert.equal(checkpoint.elapsedMs, 15500);
  assert.equal(goalElapsedMs(checkpoint, 10500), 17500);

  const paused = transitionGoalRun(checkpoint, 'paused', 10500, { summary: '等待继续' });
  assert.equal(paused.elapsedMs, 17500);
  assert.equal(paused.startedAt, undefined);
  assert.equal(goalElapsedMs(paused, 100_000), 17500);
});
