import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { applySteeringPlanOperation, insertSteeringMessage, updateSteeringStatus, settleSteeringChat, transcriptMessageGroups, rebaseTranscriptAnchors } from '../src/lib/conversation-steering.js';
import { messageTranscript } from '../src/lib/message-presentation.js';

const require = createRequire(import.meta.url);
const { createSteeringPlan } = require('../electron/steering-plan.cjs');
const { normalizeLibrary, recoverQueuedSteering } = require('../electron/conversations.cjs');
const taskId = 'c48b5d76-15c2-4e25-9edb-275cd85c3ba2';
const id = '34436172-5ca0-44cd-aeca-7321f5c9bfd6';
const other = '847c089a-5fe3-4d19-a1a7-cf6b2d8e6d5b';
const older = 'cccaa740-253d-4b6f-9251-967687bdf740';
const a = { text: '已核对来源', status: 'completed' };
const b = { text: '写出结果文件', status: 'in_progress' };
const c = { text: '写出结果文件并回读合计', status: 'in_progress' };
const initial = () => [
  { id: 'request', role: 'user', content: '开始工作' },
  { id: taskId, role: 'assistant', content: '已核对来源。', pending: true },
];
const add = (messages, steeringId = id) => insertSteeringMessage(messages, { requestId: taskId, steeringId, text: '补充要求' });

test('only the accepted supplement bound to a changed plan step gets an applied receipt', () => {
  const state = createSteeringPlan(taskId);
  assert.equal(state.update([a, b]).revision, 1);
  assert.equal(state.receive(id).status, 'pending');
  assert.equal(state.receive(other).status, 'pending');
  const update = state.update([a, c], [{ id: older, disposition: 'applied', step: c.text },
    { id, disposition: 'applied', step: c.text },
    { id: other, disposition: 'unchanged', reason: '已有相同文件格式要求' }]);
  assert.deepEqual(update.receipts, [{ id, status: 'applied', taskId, revision: 2, step: c.text },
    { id: other, status: 'unchanged', taskId, revision: 2, reason: '已有相同文件格式要求' }]);
  assert.deepEqual(update.unconfirmed, [older]);
  assert.deepEqual(state.update([a, c], [{ id, disposition: 'applied', step: c.text }]).receipts, []);
});

test('a status-only or unrelated update cannot be reported as incorporating a supplement', () => {
  const state = createSteeringPlan(taskId);
  state.update([a, b]); state.receive(id);
  assert.throws(() => state.update([c], [{ id, disposition: 'applied', step: c.text }]), /保留已完成步骤/);
  assert.throws(() => state.update([{ ...a, status: 'pending' }, c]), /保留已完成步骤/);
  assert.deepEqual(state.update([a, { ...b, status: 'pending' }], [{ id, disposition: 'applied', step: b.text }]).receipts, []);
  assert.equal(state.update([a, c]).receipts.length, 0);
  assert.deepEqual(state.update([a, c], [{ id, disposition: 'applied', step: c.text }]).receipts, []);
});

test('renderer persists the receipt only with the successful same-task plan and rejects unrelated or stale results', () => {
  const state = createSteeringPlan(taskId);
  state.update([a, b]);
  const accepted = updateSteeringStatus(add(initial()), taskId, id, 'accepted', state.receive(id));
  assert.equal(accepted[1].steering.plan.status, 'pending');
  const { receipts, revision } = state.update([a, c], [{ id, disposition: 'applied', step: c.text }]);
  const operation = { name: 'update_plan', taskId, status: 'succeeded', plan: [a, c], planRevision: revision, steeringPlanReceipts: receipts };
  for (const event of [{ ...operation, status: 'failed' }, { ...operation, taskId: older }, { ...operation, planRevision: 1 }, { ...operation, plan: [a, b] }]) {
    assert.deepEqual(applySteeringPlanOperation(accepted, taskId, event), accepted);
  }
  assert.deepEqual(applySteeringPlanOperation(accepted, older, operation), accepted);
  const updated = applySteeringPlanOperation(accepted, taskId, operation);
  assert.equal(updated[1].steering.plan.status, 'applied');
  const persisted = normalizeLibrary({ conversations: [{ id: 'chat', messages: updated }] });
  assert.equal(persisted.conversations[0].messages[1].steering.plan.step, c.text);
  const settled = settleSteeringChat({ messages: accepted }, taskId, [], true);
  assert.equal(settled.messages[1].steering.plan.status, 'unconfirmed');
  assert.deepEqual(applySteeringPlanOperation(settled.messages, taskId, operation), settled.messages);
  const resumed = createSteeringPlan(taskId);
  resumed.restore({ taskId, executionPlan: [a,b], executionPlanRevision: 1 }, settled.messages.map(item => item.steering).filter(Boolean));
  const catchUp = resumed.update([a,c], [{ id, disposition: 'applied', step: c.text }]);
  assert.deepEqual(catchUp.receipts, receipts);
  const appliedAfterResume = applySteeringPlanOperation(settled.messages, taskId, { ...operation, steeringPlanReceipts: catchUp.receipts }, { resumed: true });
  assert.equal(appliedAfterResume[1].steering.plan.status, 'applied');
  assert.equal(appliedAfterResume[1].steering.plan.taskId, taskId);
});

test('unknown delivery is retained once and is absent from retry queues even across reopen', () => {
  let messages = updateSteeringStatus(add(initial()), taskId, id, 'dispatching');
  const followUp = { id, text: '补充要求', workspaceRoot: 'E:/project', scopeProjectId: 'project' };
  messages = updateSteeringStatus(messages, taskId, id, 'unknown');
  const result = settleSteeringChat({ messages }, taskId, [followUp], true);
  assert.equal(result.messages[1].steering.status, 'unknown');
  const saved = normalizeLibrary({ conversations: [{ id: 'chat', ...result }] });
  assert.equal(saved.conversations[0].messages[1].steering.status, 'unknown');
  assert.deepEqual(recoverQueuedSteering(saved).conversations[0].queuedMessages || [], []);
});

test('streamed text and tool summaries retain chronological placement through discarded drafts and finalization', () => {
  let messages = initial();
  const assistant = changes => { messages = messages.map(m => m.id === taskId ? { ...m, ...changes } : m); };
  const ops = [{ id: 'read', name: 'read_file', status: 'succeeded', contentOffset: 6 },
    { id: 'run', name: 'run_command', status: 'running', contentOffset: 12 }];
  assistant({ content: '已核对来源。旧草稿末尾。', operations: ops });
  messages = add(messages);
  const before = messages;
  assistant({ content: '已核对来源。', operations: ops.slice(0, 1) });
  messages = rebaseTranscriptAnchors(before, messages, taskId);
  assistant({ content: '已核对来源。收到补充，继续执行。', operations: [...ops.slice(0, 1), { id: 'plan', name: 'update_plan', status: 'succeeded', contentOffset: 6 }] });
  messages = add(messages, other);
  assistant({ content: '已核对来源。收到补充，继续执行。交付完成。', pending: false, finalContentOffset: 6 });
  const group = transcriptMessageGroups(messages).at(-1);
  const entries = messageTranscript(group.message, group.inline);
  assert.deepEqual(entries.map(e => e.type === 'user' ? e.item.message.id : e.operation?.id || e.text),
    ['已核对来源。', 'read', id, 'plan', '收到补充，继续执行。', other, '交付完成。']);
  assert.equal(entries.filter(entry => entry.final).length, 1);
  assert.equal(messages.at(-1).id, taskId);
});
