import assert from 'node:assert/strict';
import test from 'node:test';
import { chatSearchPattern } from '../src/lib/chat-search.js';
import { recentTaskRows, recentTaskState } from '../src/lib/recent-tasks.js';

const chat = (id, fields = {}) => ({ id, title: id, messages: [], updatedAt: '2026-12-07T10:00:00Z', ...fields });
const answer = (fields = {}) => ({ id: 'answer', role: 'assistant', content: '已完成', ...fields });
const queued = [{ id: 'queued', text: '待发送内容' }];

test('live state belongs to the matching request and gives pending decisions priority', () => {
  const current = { requestId: 'current' };
  const prior = answer({ id: 'old', pending: true, approval: { id: 'old-approval' } });
  const status = (fields, request = current) => recentTaskState(chat('a', {
    messages: [prior, answer({ id: 'current', pending: true, ...fields })], queuedMessages: queued,
  }), request);
  assert.deepEqual(status({}), { id: 'running', label: '运行中' });
  assert.deepEqual(status({ approval: { id: 'approval' } }), { id: 'attention', label: '等待批准' });
  assert.deepEqual(status({ inputQuestion: { id: 'question' } }), { id: 'attention', label: '等待回复' });
  assert.deepEqual(status({}, { ...current, paused: true }), { id: 'attention', label: '已暂停' });
});

test('settled, interrupted, queued, and draft chats do not depend on a live request', () => {
  const status = (messages, fields = {}) => recentTaskState(chat('a', { messages, ...fields }));
  assert.deepEqual(status([answer({ error: '故障' })]), { id: 'attention', label: '处理失败' });
  assert.deepEqual(status([answer({ cancelled: true })]), { id: 'attention', label: '已停止' });
  assert.deepEqual(status([answer({ resumable: true }), answer({ contextAction: true })]), { id: 'attention', label: '等待继续' });
  assert.deepEqual(status([answer({ pending: true })]), { id: 'attention', label: '等待继续' });
  assert.deepEqual(status([answer()], { queuedMessages: queued }), { id: 'queued', label: '排队中' });
  assert.deepEqual(status([answer()], { queuedMessages: queued, queuePaused: true }), { id: 'attention', label: '队列已暂停' });
  assert.deepEqual(status([answer()]), { id: 'replied', label: '已回复' });
  assert.deepEqual(status([answer({ contextAction: true })]), { id: 'draft', label: '未发送' });
});

const projects = [
  { id: 'a', name: '甲项目' },
  { id: 'b', name: '乙项目' },
  { id: 'closed', name: '已关闭项目', archivedAt: '2026-12-07' },
];
const conversations = [
  chat('a-chat', { projectId: 'a', pinned: true, messages: [answer({ content: '报告 [A].md', operations: [{ name: 'write_file', status: 'succeeded', path: 'A.md' }] })] }),
  chat('ordinary', { updatedAt: '2026-12-07T11:00:00Z', draft: '另一个草稿' }),
  chat('b-chat', { projectId: 'b', updatedAt: '2026-12-07T12:00:00Z', unreadResult: true, messages: [answer({ id: 'b-final' })] }),
  chat('hidden', { projectId: 'closed' }),
  chat('orphan', { projectId: 'missing' }),
  chat('archived-b', { projectId: 'b', archivedAt: '2026-12-07', messages: [answer({ operations: [{ name: 'write_file', status: 'succeeded', path: 'old.md' }] })] }),
];
const rows = (fields = {}) => recentTaskRows(conversations, {
  projects, activeProjectId: 'a', requests: [], archived: false, scope: 'current', state: 'all', pattern: null, ...fields,
});
const ids = result => result.map(row => row.chat.id);

test('current and all scopes preserve ordinary chats, exclude unavailable projects, and keep pinned order', () => {
  assert.deepEqual(ids(rows()), ['a-chat', 'ordinary']);
  assert.deepEqual(ids(rows({ activeProjectId: '' })), ['ordinary']);
  assert.deepEqual(ids(rows({ scope: 'all' })), ['a-chat', 'b-chat', 'ordinary']);
  assert.deepEqual(rows({ scope: 'all' }).map(item => item.projectName), ['甲项目', '乙项目', '普通对话']);
});

test('status and search compose while results and archive controls retain their own scope', () => {
  assert.deepEqual(ids(rows({ scope: 'all', state: 'unread' })), ['b-chat']);
  assert.deepEqual(ids(rows({ scope: 'all', state: 'running', requests: [{ conversationId: 'b-chat', requestId: 'b-final' }] })), ['b-chat']);
  assert.deepEqual(ids(rows({ state: 'draft' })), ['ordinary']);
  const [hit] = rows({ scope: 'all', state: 'replied', pattern: chatSearchPattern('[A].md') });
  assert.equal(hit.messageId, 'answer');
  assert.equal(hit.snippet, '报告 [A].md');
  assert.equal(hit.hasResult, true);
  assert.equal(rows({ state: 'draft', pattern: chatSearchPattern('[A].md') }).length, 0);
  assert.equal(rows({ archived: true }).length, 0);
  const archived = rows({ archived: true, scope: 'all', state: 'running' });
  assert.deepEqual(ids(archived), ['archived-b']);
  assert.equal(archived[0].status, null);
  assert.equal(archived[0].hasResult, false);
});
