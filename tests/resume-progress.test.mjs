import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import * as view from '../src/lib/message-presentation.js';

const require = createRequire(import.meta.url);
const { runModelTask } = require('../electron/agent-runtime.cjs');
const { createTaskFileChanges } = require('../electron/task-file-changes.cjs');
const { withFileCommit } = require('../electron/file-commit.cjs');
const encryption = { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: bytes => bytes.toString() };
const reply = message => Response.json({ choices: [{ message, finish_reason: 'stop' }] });

test('continuation keeps the original reply, operations and duration but clears terminal state', () => {
  const stopped = { id: crypto.randomUUID(), role: 'assistant', content: '已经完成第一步。', elapsedMs: 4000,
    finishedAt: '2026-11-28T01:00:00Z', cancelled: true, error: 'old error', operations: [{ id: 'first' }], fileChanges: { id: 'changes' } };
  const resumed = view.resumeTranscriptMessage(stopped, 10000);
  assert.equal(resumed.id, stopped.id);
  assert.equal(resumed.content, stopped.content);
  assert.equal(resumed.operations, stopped.operations);
  assert.equal(resumed.fileChanges, stopped.fileChanges);
  assert.equal(resumed.finishedAt, undefined);
  assert.equal(resumed.cancelled, undefined);
  assert.equal(resumed.error, undefined);
  assert.equal(view.messageElapsedMs(resumed, 12000), 6000);
  assert.equal(view.settledTiming(resumed, 12000, 2000).elapsedMs, 6000);
});

test('a resumed runtime appends to existing prose and never rewinds its prefix', async () => {
  const events = [];
  const result = await runModelTask({ connection: { endpoint: 'http://127.0.0.1/v1/chat/completions', apiKey: 'fixture', model: 'fixture', toolProtocol: 'native' },
    messages: [{ role: 'user', content: '继续未完成部分' }], initialText: '已经完成第一步。',
    fetchImpl: async () => reply({ content: '接着完成第二步。' }), emit: event => events.push(event) });
  assert.ok(result.text.startsWith('已经完成第一步。'));
  assert.match(result.text, /接着完成第二步/);
  assert.ok(!events.some(event => event.type === 'replace-content' && !event.text.startsWith('已经完成第一步。')));
  assert.equal(result.finalContentOffset >= '已经完成第一步。'.length, true);
});

test('file reading remains anchored through live, failed and historical states', () => {
  let turn = { content: '', pending: true, operations: [], runtimeNarrative: true };
  turn = view.applyTranscriptOperation(turn, { id: 'read', name: 'read_file', status: 'running', progressTarget: 'main.cjs' });
  assert.equal(view.messageDisplayEntries(turn)[0].operation.status, 'running');
  assert.match(view.messageProgressLabel(turn), /读取.*main.cjs/);
  turn = view.applyTranscriptOperation(turn, { id: 'read', status: 'failed' });
  assert.equal(view.messageDisplayEntries(turn)[0].operation.status, 'failed');
  const content = '先检查入口。';
  const withProse = { ...turn, content, operations: [{ ...turn.operations[0], status: 'succeeded', contentOffset: content.length }] };
  assert.deepEqual(view.messageDisplayEntries(withProse).map(entry => entry.text ?? entry.operation.progressTarget), [content, 'main.cjs']);
});

test('delivered charts stay visible but charts between paragraphs remain in the disclosure', () => {
  const opening = '先对照数据。', ending = '\n\n这是最终结论。';
  const chart = { id: 'chart', name: 'visualize_render', status: 'succeeded', visualization: { id: 'result' } };
  const afterAnswer = { content: opening, operations: [{ ...chart, contentOffset: opening.length }], runtimeNarrative: true };
  assert.deepEqual(view.messageDisplayEntries(afterAnswer).map(entry => entry.type), ['text', 'operation']);
  const beforeAnswer = { ...afterAnswer, operations: [{ ...chart, contentOffset: 0 }] };
  assert.deepEqual(view.messageDisplayEntries(beforeAnswer).map(entry => entry.type), ['operation', 'text']);
  const between = { ...afterAnswer, content: opening + ending };
  const middle = view.messageDisplayEntries(between);
  assert.deepEqual(middle.map(entry => entry.type), ['text', 'steps', 'text']);
  assert.equal(middle[1].entries[0].operation.id, chart.id);
  const noText = { ...afterAnswer, content: '', operations: [{ ...chart, contentOffset: 0 }] };
  assert.deepEqual(view.messageDisplayEntries(noText).map(entry => entry.type), ['operation']);
});

test('resumption never collapses or rewrites repeated prose in the existing prefix', async () => {
  const paragraph = '这是停止前已经显示的完整段落，需要原样保留，继续后不能擅自调整这段文字的内容和位置。';
  const initialText = paragraph + '\n\n' + paragraph + '\n\n';
  const result = await runModelTask({ connection: { endpoint: 'http://127.0.0.1/v1/chat/completions', apiKey: 'fixture', model: 'fixture' },
    messages: [{ role: 'user', content: '继续' }], initialText, fetchImpl: async () => reply({ content: '继续剩余工作。' }) });
  assert.ok(result.text.startsWith(initialText));
});

test('silent command progress names the actual operation, not just the workspace', () => {
  const message = { content: '', pending: true, runtimeNarrative: true, operations: [
    { id: 'command', name: 'run_command', status: 'running', progressTarget: '项目目录', contentOffset: 0 },
  ] };
  const [row] = view.messageDisplayEntries(message);
  assert.deepEqual(view.operationSummary(row.operation), { caption: '正在运行命令', preview: '项目目录' });
});

test('restored execution uses paired tool results and partial draft without repeating the original user task', () => {
  const { restoreContinuationMessages } = require('../electron/task-continuation.cjs');
  const messages = restoreContinuationMessages('fresh rules', { messages: [{ role: 'user', content: 'original task' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'done', function: { name: 'write_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'done', content: '{"ok":true}' }], partialText: '停止前草稿' });
  assert.equal(messages[0].content, 'fresh rules');
  assert.equal(messages.filter(item => item.content === 'original task').length, 1);
  assert.equal(messages.find(item => item.role === 'tool').tool_call_id, 'done');
  assert.equal(messages.at(-2).content, '停止前草稿');
  assert.match(messages.at(-1).content, /未完成|中断/);
});

test('local continuation points to the command interrupted after a saved write', () => {
  const { restoreContinuationMessages } = require('../electron/task-continuation.cjs');
  const checkpoint = { messages: [{ role: 'user', content: 'repair and verify the project' }] };
  const operations = [
    { name: 'edit_file', status: 'succeeded', detail: 'calculator.cjs' },
    { name: 'run_command', status: 'cancelled', detail: 'node --test calculator.test.cjs' },
    { name: 'subagent_start', status: 'failed' },
  ];
  const instruction = previous => restoreContinuationMessages('workbench rules', checkpoint, previous).at(-1).content;
  assert.match(instruction(operations), /node --test calculator\.test\.cjs/);
  assert.doesNotMatch(instruction(operations.slice(1)), /node --test/u);
  assert.doesNotMatch(instruction([...operations, { name: 'run_command', status: 'succeeded' }]), /node --test/u);
});

test('approved candidate evidence tolerates only verified changes from this same task', async t => {
  const { validIndependentResultEvidence } = require('../electron/model-team.cjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-resume-evidence-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sha = value => crypto.createHash('sha256').update(value).digest('hex');
  await fs.writeFile(path.join(root, 'task.txt'), 'after');
  const candidate = { evidence: [{ tool: 'read_file', ok: true, path: 'task.txt', hash: sha('before') }] };
  const trackedChanges = { complete: true, files: [{ path: 'task.txt', beforeHash: sha('before'), afterHash: sha('after') }] };
  assert.equal(await validIndependentResultEvidence(root, candidate), false);
  assert.equal(await validIndependentResultEvidence(root, candidate, { trackedChanges }), true);
  assert.equal(await validIndependentResultEvidence(root, candidate, { trackedChanges: { ...trackedChanges, warning: 'incomplete' } }), false);
  await fs.writeFile(path.join(root, 'task.txt'), 'external');
  assert.equal(await validIndependentResultEvidence(root, candidate, { trackedChanges }), false);
});

test('continuation checkpoints are encrypted, task-bound, paired and survive reopening', async t => {
  const { createTaskContinuationStore } = require('../electron/task-continuation.cjs');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-continuation-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const binding = { conversationId: 'chat', workspaceRoot: directory, fingerprint: 'config', task: 'task' };
  const id = crypto.randomUUID();
  const store = createTaskContinuationStore(directory, { encryption });
  await store.save(id, binding, { messages: [{ role: 'system', content: 'old system' }, { role: 'user', content: 'task' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'done', type: 'function', function: { name: 'write_file', arguments: '{}' } },
      { id: 'pending', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'done', content: '{"ok":true}' }], rulesFingerprint: 'rules', partialText: '正在继续' });
  const reopened = createTaskContinuationStore(directory, { encryption });
  const checkpoint = await reopened.load(id, binding);
  assert.equal(checkpoint.messages[0].role, 'user');
  assert.equal(checkpoint.messages.at(-2).tool_call_id, 'done');
  assert.equal(checkpoint.messages.at(-1).tool_call_id, 'pending');
  assert.match(checkpoint.messages.at(-1).content, /未执行/);
  assert.equal(await reopened.load(id, { ...binding, conversationId: 'other' }), null);
  assert.equal(await reopened.load(id, { ...binding, fingerprint: 'changed' }), null);
  await assert.rejects(reopened.save('../outside', binding, {}), /无效/);
});

test('resuming file tracking preserves the original diff and refuses an externally changed baseline', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-resume-diff-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const service = createTaskFileChanges(path.join(root, 'records'), { encryption });
  const target = path.join(root, 'task.txt'), id = crypto.randomUUID();
  await fs.writeFile(target, 'original');
  const write = (tracker, text) => tracker.run(() => withFileCommit(target, () => fs.writeFile(target, text)));
  const first = service.begin(id, root, 'chat');
  await write(first, 'intermediate'); await first.finish();
  const resumed = await service.resume(id, root, 'chat');
  await write(resumed, 'final'); await resumed.finish();
  const details = await service.details(id, 'chat');
  assert.match(details.files[0].diff, /-original/);
  assert.match(details.files[0].diff, /[+]final/);
  assert.doesNotMatch(details.files[0].diff, /intermediate/);
  await fs.writeFile(target, 'external');
  await assert.rejects(service.resume(id, root, 'chat'), /变化/);
  assert.match((await service.details(id, 'chat')).files[0].diff, /-original/);
});
