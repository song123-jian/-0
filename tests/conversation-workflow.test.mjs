import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { MAX_QUEUED_MESSAGES, queueText, createQueuedMessage, changeQueuedMessages, conversationDisplayMessages, canImplementPlan } from '../src/lib/conversation-workflow.js';
import { forkChatRecord, forkChatAtMessage } from '../src/lib/conversation-actions.js';
import { inferWorkMode } from '../src/lib/work-mode-inference.js';
import { createReplyReference, resolveReplyReference } from '../src/lib/conversation-reply.js';
const require = createRequire(import.meta.url);
const { normalizeLibrary } = require('../electron/conversations.cjs');
const { checkpointReplyReference } = require('../electron/chat-continuation.cjs');
const selection = { mode: 'plan', modelMode: 'advisor', model: 'model-three', reasoningEffort: 'high', executionEnabled: false, scopeProjectId: 'project-one', workspaceRoot: 'D:\\project-one' };
const plan = () => ({ id: 'chat', title: '规划', draft: '保留草稿', messages: [{ id: 'user', role: 'user', content: '先做计划', mode: 'plan' }, { id: 'assistant', role: 'assistant', content: '先检查，再修改和验证。', mode: 'plan' }] });

test('queue entries capture their model, mode, permission and project without changing selections', () => {
  const before = structuredClone(selection), item = createQueuedMessage('  下一轮文字  ', selection);
  assert.equal(item.text, '下一轮文字');
  for (const key of Object.keys(selection)) assert.equal(item[key], selection[key]);
  assert.match(item.id, /^[a-f0-9-]{36}$/);
  assert.ok(Number.isFinite(Date.parse(item.createdAt)));
  assert.deepEqual(selection, before);
});

test('queued file context retains source qualification and sanitizes it when reopened', () => {
  const fileContextMeta = { kind: 'chat', sourceResolved: true, truncated: false };
  const item = createQueuedMessage('总结已附加聊天', selection, { fileContext: '完整聊天正文', fileContextMeta });
  assert.deepEqual(item.fileContextMeta, fileContextMeta);
  const reopened = normalizeLibrary({ conversations: [{ ...plan(), queuedMessages: [item] }] }).conversations[0].queuedMessages[0];
  assert.deepEqual(reopened.fileContextMeta, fileContextMeta);

  const legacy = normalizeLibrary({ conversations: [{ ...plan(), queuedMessages: [{ ...item, fileContextMeta: undefined }] }] })
    .conversations[0].queuedMessages[0];
  assert.equal(legacy.fileContext, '完整聊天正文');
  assert.equal(legacy.fileContextMeta, undefined);
});

test('the timeline keeps queued input visible once across requeue, edit and retry', () => {
  const first = { id: 'first-user', role: 'user', content: '队列消息', queueItemId: 'queue-item' };
  const error = { id: 'first', role: 'assistant', content: '', error: '发送失败' };
  const retry = { ...first, id: 'retry-user' };
  const queue = [{ id: 'queue-item', text: first.content }];
  const manual = { id: 'manual', role: 'user', content: first.content };
  assert.deepEqual(conversationDisplayMessages([manual, first, error], queue), [manual, error]);
  assert.deepEqual(conversationDisplayMessages([manual, first, error, retry]), [manual, error, retry]);
  assert.deepEqual(conversationDisplayMessages([first, error], [{ ...queue[0], text: '编辑后的队列消息' }]), [first, error]);
  const chat = normalizeLibrary({ conversations: [{ id: 'chat', messages: [first, error] }] }).conversations[0];
  assert.equal(chat.messages[0].queueItemId, 'queue-item');
  assert.equal(chat.messages[1].queueItemId, undefined);
});

test('queue text rejects empty, NUL and overlong input while accepting the maximum size', () => {
  for (const value of ['', ' \n ', null, 'a\0b', 'a'.repeat(64001)]) assert.throws(() => queueText(value), /64000/);
  assert.equal(queueText('中'.repeat(64000)).length, 64000);
});

test('editing, sorting and removing queue entries preserve their captured execution scope', () => {
  const entries = ['一', '二', '三'].map(text => createQueuedMessage(text, selection)), original = structuredClone(entries);
  let next = changeQueuedMessages(entries, entries[0].id, 'edit', '第一条修改');
  assert.deepEqual(next[0], { ...entries[0], text: '第一条修改' });
  next = changeQueuedMessages(next, entries[0].id, 'down');
  assert.deepEqual(next.map(item => item.text), ['二', '第一条修改', '三']);
  next = changeQueuedMessages(next, entries[2].id, 'remove');
  assert.deepEqual(next.map(item => item.text), ['二', '第一条修改']);
  assert.equal(changeQueuedMessages(next, next[0].id, 'up'), next);
  assert.deepEqual(entries, original);
  assert.throws(() => changeQueuedMessages(next, 'missing', 'remove'), /已变化/);
  assert.throws(() => changeQueuedMessages(next, next[0].id, 'edit', ' '), /64000/);
});

test('queue save and reopen retain FIFO and draft but always pause pending execution', () => {
  const chat = { ...plan(), queuedMessages: ['一', '二'].map(text => createQueuedMessage(text, selection)), queuePaused: false };
  const saved = normalizeLibrary({ activeId: chat.id, conversations: [chat] });
  assert.equal(saved.conversations[0].queuePaused, true);
  assert.deepEqual(saved.conversations[0].queuedMessages, chat.queuedMessages);
  assert.equal(saved.conversations[0].draft, chat.draft);
  assert.deepEqual(normalizeLibrary(JSON.parse(JSON.stringify(saved))), saved);
});

test('persisted queues discard invalid and duplicate records and apply a bounded capacity', () => {
  const valid = createQueuedMessage('有效消息', selection);
  const input = [{ ...valid, text: '\0' }, { ...valid, model: 'bad model' }, valid, valid, ...Array.from({ length: 30 }, (_, index) => ({ ...valid, id: 'queued-' + index }))];
  const chat = normalizeLibrary({ conversations: [{ ...plan(), queuedMessages: input }] }).conversations[0];
  assert.equal(chat.queuedMessages.length, MAX_QUEUED_MESSAGES);
  assert.equal(new Set(chat.queuedMessages.map(item => item.id)).size, MAX_QUEUED_MESSAGES);
  assert.equal(chat.queuedMessages[0].text, '有效消息');
});

test('both conversation forks keep history while leaving source pending work in the source', () => {
  const source = { ...plan(), queuedMessages: [createQueuedMessage('源任务', selection)], queuePaused: false }, before = structuredClone(source);
  for (const fork of [forkChatRecord(source), forkChatAtMessage(source, 'assistant')]) {
    assert.equal(fork.queuedMessages, undefined);
    assert.equal(fork.queuePaused, true);
    assert.equal(fork.messages.length, source.messages.length);
  }
  assert.deepEqual(source, before);
});

test('explicit implementation wording selects executable mode while planning stays read-only', () => {
  assert.equal(inferWorkMode('给出方案按照建议实施'), 'code');
  assert.equal(inferWorkMode('按上述方案实施'), 'code');
  assert.equal(inferWorkMode('请给出实施方案和步骤'), 'plan');
  assert.equal(inferWorkMode('修复当前异常'), 'code');
});

test('reply target survives saving and branches remap its message reference', () => {
  const chat = { ...plan(), replyTo: createReplyReference(plan().messages[1]) };
  const reference = createReplyReference(chat.messages[1]);
  assert.equal(resolveReplyReference(chat.messages, reference)?.messageId, 'assistant');
  chat.messages.push({ id: 'reply', role: 'user', content: '请继续', replyTo: reference });
  const saved = normalizeLibrary({ activeId: chat.id, conversations: [chat] }).conversations[0];
  assert.equal(saved.replyTo.messageId, 'assistant');
  assert.equal(saved.messages[2].replyTo.messageId, 'assistant');
  const fork = forkChatAtMessage({ ...saved, messages: [...saved.messages, { id: 'answer', role: 'assistant', content: '已回复' }] }, 'answer');
  assert.equal(fork.draft, '');
  assert.equal(fork.replyTo, undefined);
  assert.equal(fork.messages[2].replyTo.messageId, fork.messages[1].id);
  assert.equal(fork.messages[2].replyTo.excerpt, reference.excerpt);
});

test('reopening a long quoted proposal retains the original checkpoint identity', () => {
  const chat = plan();
  chat.messages[1].content = `${'请'.repeat(179)} 补齐步骤`;
  const sent = createReplyReference(chat.messages[1]);
  chat.messages.push({ id: 'approval', role: 'user', content: '确认按上述方案实施。', replyTo: sent });
  const saved = normalizeLibrary({ conversations: [chat] }).conversations[0];
  const reopened = saved.messages.at(-1).replyTo;
  assert.equal(sent.excerpt.length, 180);
  assert.equal(reopened.excerpt.length, 179);
  assert.deepEqual(checkpointReplyReference(reopened, saved.messages), sent);
  const altered = { ...reopened, excerpt: '另一段引用' };
  assert.equal(checkpointReplyReference(altered, saved.messages), altered);
  const unrelated = { ...reopened, messageId: 'unrelated' };
  assert.equal(checkpointReplyReference(unrelated, saved.messages), unrelated);
});

test('only the latest successful completed plan offers implementation, including legacy plan answers', () => {
  const chat = plan();
  assert.equal(canImplementPlan(chat, 'assistant'), true);
  delete chat.messages[1].mode;
  assert.equal(canImplementPlan(chat, 'assistant'), true);
  chat.messages.push({ id: 'steer', role: 'user', content: '补充', steering: {} });
  assert.equal(canImplementPlan(chat, 'assistant'), false);
  for (const patch of [{ pending: true }, { error: '失败' }, { cancelled: true }, { content: ' ' }]) {
    const current = plan(); Object.assign(current.messages[1], patch);
    assert.equal(canImplementPlan(current, 'assistant'), false);
  }
  const answer = plan(); answer.messages.forEach(message => { message.mode = 'answer'; });
  assert.equal(canImplementPlan(answer, 'assistant'), false);
  assert.equal(canImplementPlan(plan(), 'missing'), false);
});

test('ordinary turns retain their source and scoped terminal evidence without requiring a plan', () => {
  const { createTaskRecord, normalizeTaskRecord } = require('../electron/task-record.cjs');
  const turnId = randomUUID();
  const source = { id: turnId + '-user', content: '保留原始要求和中文回执' };
  const operations = [
    { id: 'read-1', taskId: turnId, name: 'read_file', status: 'succeeded' },
    { id: 'other', taskId: randomUUID(), name: 'read_file', status: 'succeeded' },
  ];
  const verification = [
    { id: 'verified', taskId: turnId, status: 'passed', versionStable: true, exitCode: 0 },
    { id: 'unbound', taskId: turnId, status: 'passed', versionStable: false, exitCode: 0 },
  ];
  const saved = createTaskRecord({ source, operations, verification, execution: { turnId },
    terminal: { type: 'complete', delivery: { kind: 'artifact', status: 'partial' } } });
  assert.equal(saved.requirement.messageId, source.id);
  assert.equal(saved.requirement.version, createHash('sha256').update(source.content).digest('hex'));
  assert.deepEqual(saved.plan.steps, []);
  assert.deepEqual(saved.tools.map(row => row.id), ['read-1']);
  assert.deepEqual(saved.verification.map(row => row.status), ['passed', 'unverified']);
  assert.equal(saved.delivery.status, 'partial');
  assert.deepEqual(normalizeTaskRecord(JSON.parse(JSON.stringify(saved)), turnId), saved);
  assert.equal(normalizeTaskRecord(saved, randomUUID()), null);
});

test('long task records keep the newest evidence and disclose every clipped range', () => {
  const { createTaskRecord, normalizeTaskRecord } = require('../electron/task-record.cjs');
  const turnId = randomUUID();
  const operations = Array.from({ length: 105 }, (_, index) => ({ id: `tool-${index}`, taskId: turnId,
    name: 'read_file', status: 'succeeded' }));
  const verification = Array.from({ length: 103 }, (_, index) => ({ id: `verify-${index}`, taskId: turnId,
    status: 'passed', versionStable: true, exitCode: 0, ...(index === 102 && { reports: [{ entry: 'Scodex.exe', version: '1.3.239.0',
      passed: true, checks: 2, sha256: 'a'.repeat(64), entrySha256: 'a'.repeat(64), checkResults: { starts: true, settings: true },
      files: [{ path: 'Scodex.exe', sha256: 'a'.repeat(64) }] }] }) }));
  const steps = Array.from({ length: 13 }, (_, index) => ({ id: `step-${index + 1}`, text: `步骤 ${index + 1}`, status: 'pending' }));
  const saved = createTaskRecord({ operations, verification, execution: { turnId }, terminal: { type: 'complete' },
    progress: { taskId: turnId, steps } });
  assert.equal(saved.tools.length, 100);
  assert.equal(saved.verification.length, 100);
  assert.equal(saved.plan.steps.length, 12);
  assert.deepEqual(saved.omitted, { tools: 5, verification: 3, planSteps: 1, executionSteps: 0 });
  assert.deepEqual(saved.verification.at(-1).reports[0], { entry: 'Scodex.exe', version: '1.3.239.0', passed: true,
    checks: 2, sha256: 'a'.repeat(64), entrySha256: 'a'.repeat(64), checkResults: { starts: true, settings: true },
    files: [{ path: 'Scodex.exe', sha256: 'a'.repeat(64) }] });
  assert.deepEqual(normalizeTaskRecord(saved, turnId).omitted, saved.omitted);
});

test('long-running verification append counts entries evicted by the live history cap', () => {
  const { appendVerificationEvidence } = require('../electron/task-record.cjs');
  let records = [], omitted = 0;
  for (let index = 0; index < 105; index++) {
    const next = appendVerificationEvidence(records, { id: `verify-${index}` }, omitted);
    records = next.records;
    omitted = next.omitted;
  }
  assert.equal(records.length, 100);
  assert.equal(records[0].id, 'verify-5');
  assert.equal(records.at(-1).id, 'verify-104');
  assert.equal(omitted, 5);
});
