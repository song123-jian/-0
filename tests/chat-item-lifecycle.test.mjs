import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { messageProgressLabel, messageProgressState, messageTranscript } from '../src/lib/message-presentation.js';

const require = createRequire(import.meta.url);
const base = { id: 'turn', role: 'assistant', content: '', pending: true };
const finish = (fields = {}) => ({ type: 'complete', text: '', finishedAt: '2026-11-28T01:00:00Z', ...fields });
const operation = (id, name, status, fields = {}) => ({ type: 'operation', operation: { id, name, status, ...fields } });
const source = new URL('../electron/chat-item-events.cjs', import.meta.url);

async function harness(initial = base, requestId = 'turn') {
  assert.ok(existsSync(source), 'desktop transcript has no item lifecycle publisher');
  const { createChatItemStream } = require('../electron/chat-item-events.cjs');
  const { applyChatItemEvent } = await import('../src/lib/chat-item-projection.js');
  const events = [];
  const stream = createChatItemStream(requestId, event => events.push(event));
  stream.start();
  return { events, stream, apply: applyChatItemEvent, message: () => events.reduce(applyChatItemEvent, initial) };
}

test('model text, real command output and file change are separate ordered items', async () => {
  const h = await harness();
  const { accept } = h.stream;
  accept({ type: 'delta', text: '正在核对内容。' });
  accept(operation('command', 'run_command', 'running', { detail: 'node verify.cjs' }));
  accept(operation('command', 'run_command', 'running', { output: 'FIRST\n', truncated: false }));
  accept(operation('command', 'run_command', 'running', { output: 'FIRST\nSECOND\n', truncated: false }));
  const live = h.message();
  assert.equal(live.content, '正在核对内容。');
  assert.equal(live.operations[0].output, 'FIRST\nSECOND\n');
  assert.equal(live.operations[0].status, 'running');
  accept(operation('command', 'run_command', 'succeeded', { output: 'FIRST\nSECOND\n', exitCode: 0 }));
  accept({ type: 'delta', text: '命令结束。' });
  accept(operation('write', 'write_file', 'running', { detail: 'result.txt' }));
  accept(operation('write', 'write_file', 'succeeded', { path: 'result.txt', diff: '+expected', output: '回读成功' }));
  accept({ type: 'delta', text: '工作完成。' });
  accept(finish({ text: '正在核对内容。命令结束。工作完成。', finalContentOffset: 12 }));
  assert.deepEqual(h.events.filter(event => event.type === 'item/started').map(event => event.item.type),
    ['agentMessage', 'commandExecution', 'agentMessage', 'fileChange', 'agentMessage']);
  assert.deepEqual(h.events.filter(event => event.type === 'item/commandExecution/outputDelta').map(event => event.delta), ['FIRST\n', 'SECOND\n']);
  assert.equal(h.events.at(-1).type, 'turn/completed');
  const m = h.message();
  assert.equal(m.operations[1].diff, '+expected');
  assert.deepEqual(messageTranscript(m).filter(entry => entry.type === 'text').map(entry => entry.text), ['正在核对内容。', '命令结束。', '工作完成。']);
  assert.equal(m.pending, false);
  assert.equal(m.chatItemState, undefined);
});

test('terminal-only records never claim to be running; late deltas cannot resurrect an item', async () => {
  const h = await harness();
  h.stream.accept(operation('read', 'read_file', 'succeeded', { path: 'x' }));
  h.stream.accept(operation('read', 'read_file', 'running', { detail: 'not live' }));
  assert.equal(h.events.length, 3);
  assert.equal(h.events[1].type, 'item/started');
  assert.equal(h.events[1].item.operation, undefined);
  assert.equal(h.message().operations[0].status, 'succeeded');
});

test('draft replacement, output clipping, abort, replay and resume preserve real effects', async () => {
  const h = await harness({ ...base, content: '旧正文。' });
  const { accept } = h.stream;
  accept({ type: 'delta', text: '应撤回草稿。' });
  accept({ type: 'replace-content', text: '旧正文。' });
  accept({ type: 'delta', text: '更正。' });
  accept(operation('command', 'run_command', 'running', { output: 'abc' }));
  accept(operation('command', 'run_command', 'running', { output: 'bcd', truncated: true }));
  const replay = h.events.at(-1);
  const before = h.message();
  assert.equal(before.operations[0].output, 'bcd');
  assert.strictEqual(h.apply(before, replay), before);
  accept({ type: 'cancelled', finishedAt: '2026-11-28T01:00:00Z' });
  accept({ type: 'delta', text: '迟到' });
  const stopped = h.message();
  assert.equal(stopped.content, '旧正文。更正。');
  assert.equal(stopped.operations[0].status, 'cancelled');
  assert.equal(stopped.operations[0].output, 'bcd');
  const resumed = await harness({ ...stopped, cancelled: undefined, pending: true });
  resumed.stream.accept({ type: 'delta', text: '续作完成。' });
  assert.notEqual(resumed.events[0].runId, h.events[0].runId);
  const live = resumed.message();
  assert.strictEqual(resumed.apply(live, replay), live);
  assert.equal(live.content, '旧正文。更正。续作完成。');
  assert.equal(live.operations.length, 1);
});

test('concurrent completions retain original order and command failure uses the real exit code', async () => {
  const h = await harness();
  const { accept } = h.stream;
  accept(operation('first', 'run_command', 'running'));
  accept({ type: 'delta', text: '等待工具。' });
  accept(operation('second', 'read_file', 'running'));
  accept(operation('second', 'read_file', 'succeeded', { output: 'read' }));
  accept(operation('first', 'run_command', 'failed', { output: 'error', exitCode: 2 }));
  accept({ type: 'error', message: '请求失败', finishedAt: '2026-11-28T01:00:00Z' });
  const m = h.message();
  assert.deepEqual(m.operations.map(item => [item.id, item.contentOffset]), [['first', 0], ['second', 5]]);
  assert.equal(m.operations[0].exitCode, 2);
  assert.equal(m.error, '请求失败');
});

for (const status of ['blocked','completed',undefined]) test('goal closure '+status+' preserves only blocked resumability', async()=>{
  const h=await harness({...base,resumable:status!=='blocked'});
  h.stream.accept(operation('effect','run_command','succeeded',{output:'ONCE',exitCode:0}));
  h.stream.accept(finish({text:'原始目标结论',goalStatus:status}));
  const message=h.message(); assert.equal(message.pending,false);assert.equal(Boolean(message.resumable),status==='blocked');
  assert.equal(messageProgressState(message), status === 'blocked' ? 'blocked' : 'complete');
  assert.equal(messageProgressLabel(message), status === 'blocked' ? '任务等待继续' : '用时');
  assert.equal(message.content,'原始目标结论');assert.equal(message.operations[0].output,'ONCE');
});

const { createScodexAppServer } = require('../electron/scodex-app-server.cjs');
const tick = () => new Promise(resolve => setImmediate(resolve));

test('one server turn owns pause, steering and cancellation, and resume keeps the task key', async () => {
  const events = [];
  const receiver = { isDestroyed: () => false, send: (_channel, event) => events.push(event) };
  let stoppedTurn;
  const server = createScodexAppServer({ execute: async (turn, input) => {
    if (input.resumeMessageId) {
      turn.emit({ type: 'delta', text: '继续后的结果' });
      return finish({ text: '继续后的结果' });
    }
    stoppedTurn = turn;
    await turn.pauseGate.wait(turn.controller.signal);
    turn.emit(operation('command', 'run_command', 'running'));
    await new Promise(resolve => turn.controller.signal.addEventListener('abort', resolve, { once: true }));
    turn.controller.signal.throwIfAborted();
  } });
  const input = { requestId: 'task', conversationId: 'thread', receiver, desktop: true, input: {} };
  const first = server.startTurn(input);
  assert.equal(server.setPaused(receiver, 'task', true), true);
  assert.throws(() => server.startTurn({ ...input, requestId: 'other' }), /此聊天/);
  await tick();
  assert.equal(events.some(event => event.type === 'item/started'), false);
  assert.equal(server.interrupt({}, 'task'), false);
  stoppedTurn.steering.enqueue({ id: 'steer', text: '继续验证' });
  assert.equal(stoppedTurn.steering.drain()[0].text, '继续验证');
  assert.equal(server.setPaused(receiver, 'task', false), true);
  await tick();
  assert.ok(events.some(event => event.type === 'item/started'));
  assert.equal(server.interrupt(receiver, 'task'), true);
  assert.equal((await first).type, 'cancelled');
  assert.equal(server.size(), 0);
  assert.equal((await server.startTurn({ ...input, input: { resumeMessageId: 'task' } })).type, 'complete');
  stoppedTurn.emit({ type: 'delta', text: '迟到事件' });

  const starts = events.filter(event => event.type === 'turn/started');
  const terminals = events.filter(event => event.type === 'turn/completed');
  assert.equal(starts.length, 2);
  assert.ok(starts.every((event) => event.threadId === 'thread' && event.requestId === 'task' && event.turnId === event.runId));
  assert.notEqual(starts[0].turnId, starts[1].turnId);
  assert.equal(starts[1].resuming, true);
  assert.deepEqual(terminals.map(event => event.outcome), ['cancelled', 'complete']);
  assert.deepEqual(terminals.map(event => event.turnId), starts.map(event => event.turnId));
  assert.equal(events.at(-1), terminals[1]);
});

test('command decisions are tied to the visible approval and cannot cross windows or survive stop', async () => {
  const events = [], approvalState = [], effects = [];
  const receiver = { isDestroyed: () => false, send: (_channel, event) => events.push(event) };
  const server = createScodexAppServer({ onApprovalState: pending => approvalState.push(pending), execute: async turn => {
    const run = async command => {
      await turn.requestApproval({ command }, turn.controller.signal, 'item/commandExecution/requestApproval');
      effects.push(command);
    };
    const settled = await Promise.allSettled([run('deny'), run('approve'), run('stop')]);
    assert.equal(settled[0].reason.code, 'SCODEX_TOOL_APPROVAL_DENIED');
    assert.equal(settled[1].status, 'fulfilled');
    assert.equal(settled[2].status, 'rejected');
    turn.controller.signal.throwIfAborted();
  } });
  const done = server.startTurn({ requestId: 'task', conversationId: 'thread', receiver, desktop: true, input: {} });
  await tick();
  const prompts = () => events.filter(event => event.type === 'approval' && event.approval);
  const [first] = prompts();
  assert.equal(first.approval.method, 'item/commandExecution/requestApproval');
  assert.equal(first.turnId, events[0].turnId);
  assert.throws(() => server.respondApproval({}, first.approval.id, true), /不属于/);
  assert.equal(prompts().length, 1);
  server.respondApproval(receiver, first.approval.id, false);
  const second = prompts().at(-1);
  assert.equal(second.approval.command, 'approve');
  assert.throws(() => server.respondApproval(receiver, first.approval.id, true), /已结束/);
  server.respondApproval(receiver, second.approval.id, true);
  const third = prompts().at(-1);
  assert.equal(third.approval.command, 'stop');
  await server.stopAll();
  assert.equal((await done).type, 'cancelled');
  assert.throws(() => server.respondApproval(receiver, third.approval.id, true), /已结束/);
  assert.deepEqual(effects, ['approve']);
  assert.deepEqual(approvalState, [true, false]);
  assert.equal(events.findLast(event => event.type === 'approval').approval, null);
});
