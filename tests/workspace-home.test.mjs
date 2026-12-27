import assert from 'node:assert/strict';
import test from 'node:test';
import { switchWorkspaceDraft } from '../src/lib/composer-draft.js';
import { workspaceWebAddress, workspaceHomeTasks, workspaceTaskProgress } from '../src/lib/workspace-home.js';

const answer = fields => ({ id: 'answer', role: 'assistant', content: '实际进展', ...fields });
const chat = (id, fields = {}) => ({ id, title: id, projectId: 'p', messages: [], updatedAt: '2026-12-27T00:00:00Z', ...fields });
const projects = [{ id: 'p', name: '当前项目' }, { id: 'other', name: '另一项目' }, { id: 'closed', archivedAt: '2026-12-27' }];
const tasks = rows => workspaceHomeTasks(rows, projects, 'p');

test('workspace web mode accepts HTTP addresses and normalizes domains', () => {
  for (const [input, expected] of [[' github.com ', 'https://github.com/'], ['http://localhost:3000/page?q=a', 'http://localhost:3000/page?q=a'], ['example.com/docs#intro', 'https://example.com/docs#intro'], ['https://例子.中国', 'https://xn--fsqu00a.xn--fiqs8s/']]) assert.equal(workspaceWebAddress(input), expected);
});
test('workspace web mode keeps prose, credentials, scripts and invalid addresses out', () => {
  for (const input of ['', '请打开 github.com', '整理资料', 'javascript:alert(1)', 'file:///E:/Scodex', 'https://user:pass@example.com', 'example.com@evil.com', 'https://', 'https://exa mple.com', 'foo', 'example.com:bad']) assert.equal(workspaceWebAddress(input), null, input);
});
test('workspace tasks retain current-project and ordinary chats while excluding archived and orphaned projects', () => {
  const rows = ['p', 'other', 'closed', 'orphan', ''].map((projectId, index) => chat(String(index), { projectId, draft: '草稿' }));
  rows.push(chat('archived', { archivedAt: '2026-12-27', draft: '草稿' }));
  assert.deepEqual(tasks(rows).continuing.map(row => row.chat.id), ['0', '4']);
});
test('workspace hides empty drafts and replies without inventing task progress', () => {
  const rows = [chat('empty'), chat('spaces', { draft: '  ' }), chat('draft', { draft: '待发送' }), chat('reply', { messages: [answer()] })];
  assert.deepEqual(tasks(rows).continuing.map(row => row.chat.id), ['draft']);
  assert.equal(workspaceTaskProgress(rows[0]), null);
});
test('workspace prioritizes decisions, running, interrupted, queued and unsent tasks with a four-item limit', () => {
  const rows = [chat('draft', { draft: '待发送' }), chat('queued', { queuedMessages: [{ id: 'q' }] }), chat('stopped', { messages: [answer({ cancelled: true })] }), chat('running', { messages: [answer({ pending: true })] }), chat('error', { messages: [answer({ error: '真实错误' })] })];
  const result = workspaceHomeTasks(rows, projects, 'p', [{ conversationId: 'running', requestId: 'answer' }]);
  assert.deepEqual(result.continuing.map(row => row.chat.id), ['error', 'running', 'stopped', 'queued']);
});
test('workspace results require actual file evidence and exclude imported history', () => {
  const withFile = [answer({ operations: [{ name: 'write_file', status: 'succeeded', path: 'report.md' }] })];
  const rows = [chat('real', { messages: withFile }), chat('claim', { messages: [answer({ content: '报告已完成' })] }), chat('imported', { messages: withFile, backupImported: true })];
  assert.deepEqual(tasks(rows).results.map(row => row.chat.id), ['real']);
});
test('workspace latest operation list and summary use only recorded assistant data', () => {
  const record = chat('progress', { messages: [answer({ content: 'A'.repeat(800), operations: Array.from({ length: 5 }, (_, i) => ({ id: String(i), name: '工具' + i, status: 'succeeded' })) }), { role: 'assistant', contextAction: true, content: '不显示此压缩记录' }] });
  const progress = workspaceTaskProgress(record);
  assert.equal(progress.summary, 'A'.repeat(600));
  assert.deepEqual(progress.operations.map(item => item.id), ['2', '3', '4']);
  assert.equal(progress.status.id, 'replied');
});
test('workspace surfaces actual errors and pending decisions', () => {
  const error = workspaceTaskProgress(chat('error', { messages: [answer({ error: '文件不存在' })] }));
  assert.equal(error.summary, '文件不存在');
  assert.equal(error.error, true);
  const pending = chat('pending', { messages: [answer({ pending: true, approval: { id: 'approval' } })] });
  const decision = workspaceTaskProgress(pending, { requestId: 'answer' });
  assert.equal(decision.status.label, '等待批准');
  assert.equal(decision.decision, true);
  assert.match(decision.summary, /批准/);
});

test('workspace switches retain transient drafts by project and consume the restored buffer', () => {
  const saved = new Map();
  const first = { id: 'draft-a', projectId: 'p', draft: '长中文草稿' };
  const second = { id: 'draft-b', projectId: 'other', draft: '其他项目' };
  assert.equal(switchWorkspaceDraft(saved, first, 'other'), null);
  assert.equal(switchWorkspaceDraft(saved, second, 'p'), first);
  assert.equal(saved.has('p'), false);
  assert.equal(switchWorkspaceDraft(saved, null, 'other'), second);
  assert.equal(switchWorkspaceDraft(saved, null, 'p'), null);
});
test('workspace retains material-only drafts and never saves empty drafts', () => {
  const saved = new Map();
  const material = { id: 'material-only', projectId: 'p', draft: '' };
  assert.equal(switchWorkspaceDraft(saved, material, 'other', true), null);
  assert.equal(switchWorkspaceDraft(saved, null, 'p'), material);
  switchWorkspaceDraft(saved, { id: 'empty', projectId: 'p', draft: '  ' }, 'other');
  assert.equal(saved.size, 0);
});
