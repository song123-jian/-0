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
const { continuationSource } = require('../electron/chat-continuation.cjs');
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
  const pendingResult = JSON.parse(checkpoint.messages.at(-1).content);
  assert.equal(pendingResult.outcome_unknown, true);
  assert.equal(pendingResult.stopped_before_execution, undefined);
  assert.equal(await reopened.load(id, { ...binding, conversationId: 'other' }), null);
  const issues = [], options = { onUnavailable: reason => issues.push(reason) };
  assert.equal(await reopened.load(id, { ...binding, fingerprint: 'changed' }, options), null);
  assert.equal(await reopened.load(crypto.randomUUID(), binding, options), null);
  const damaged = crypto.randomUUID();
  await fs.writeFile(path.join(directory, damaged + '.bin'), Buffer.from('not-json-private'), { flag: 'wx' });
  assert.equal(await reopened.load(damaged, binding, options), null);
  assert.deepEqual(issues, ['binding', 'missing', 'unreadable']);
  await assert.rejects(reopened.save('../outside', binding, {}), /无效/);

  let encryptCalls = 0, sideEffectExecutions = 0;
  const failSecondEncryption = {
    isEncryptionAvailable: () => true,
    encryptString: value => {
      encryptCalls += 1;
      if (encryptCalls === 2) throw new Error('synthetic result checkpoint failure');
      return Buffer.from(value);
    },
    decryptString: value => value.toString(),
  };
  const failedSaveId = crypto.randomUUID();
  const failingStore = createTaskContinuationStore(directory, { encryption: failSecondEncryption });
  const pendingMessages = [{ role: 'user', content: 'task' }, { role: 'assistant', content: null,
    tool_calls: [{ id: 'effect-1', type: 'function', function: { name: 'write_file', arguments: '{}' } }] }];
  await failingStore.save(failedSaveId, binding, { messages: pendingMessages });
  sideEffectExecutions += 1;
  await assert.rejects(failingStore.save(failedSaveId, binding, { messages: [...pendingMessages,
    { role: 'tool', tool_call_id: 'effect-1', content: '{"ok":true}' }] }), /synthetic result checkpoint failure/);
  const reopenedAfterFailedResultSave = await createTaskContinuationStore(directory, { encryption: failSecondEncryption }).load(failedSaveId, binding);
  assert.equal(sideEffectExecutions, 1);
  const unknownResult = JSON.parse(reopenedAfterFailedResultSave.messages.at(-1).content);
  assert.equal(unknownResult.outcome_unknown, true);
  assert.equal(unknownResult.stopped_before_execution, undefined);
  const recoveryInstruction = require('../electron/task-continuation.cjs').restoreContinuationMessages('rules', reopenedAfterFailedResultSave).at(-1).content;
  assert.match(recoveryInstruction, /结果未知/);
  assert.match(recoveryInstruction, /只读核验/);
  assert.match(recoveryInstruction, /不得自动重发/);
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


test('original twelve-step plan keeps its version and completed work across checkpoint restart', async t => {
  const { createTaskProgress, updateTaskProgress, taskProgressSummary, createTaskContinuationStore, restoreContinuationMessages } = require('../electron/task-continuation.cjs');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-plan-continuation-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const id = crypto.randomUUID(), binding = { conversationId: 'chat', workspaceRoot: directory, fingerprint: 'permissions-v1', task: '继续已确认方案' };
  const proposal = { id: 'proposal', content: '## 实施下一步计划\n| 序号 | 原方案步骤 | 验收条件 |\n| --- | --- | --- |\n'
    + Array.from({ length: 12 }, (_, i) => '| ' + (i + 1) + ' | 原步骤 ' + (i + 1) + ' | 核对步骤 ' + (i + 1) + ' |').join('\n')
    + '\n## 交付状态\n待确认' };
  let progress = createTaskProgress({ taskId: id, task: binding.task, proposal, source: { id: 'requirement', content: '原始需求，不重复执行' } });
  const version = progress.proposalVersion;
  progress = updateTaskProgress(progress, progress.steps.map((step, index) => ({ ...step, status: index < 3 ? 'completed' : index === 3 ? 'in_progress' : 'pending' })));
  assert.deepEqual(progress.executionPlan.map(step => step.id), progress.steps.map(step => step.id));
  const store = createTaskContinuationStore(directory, { encryption }), generation = store.begin(id);
  const evidence = [{ id: 'test-1', command: 'node --test', status: 'passed', exitCode: 0, files: [{ path: 'src/main.js', hash: 'a'.repeat(64) }] }];
  const operationResult = { id: 'write-1', taskId: id, stepId: 'step-4', proposalVersion: version, name: 'write_file', status: 'succeeded' };
  await store.save(id, binding, { taskProgress: progress, messages: [{ role: 'user', content: binding.task }], verificationEvidence: evidence,
    operationResults: [operationResult] }, { generation });
  const reopened = createTaskContinuationStore(directory, { encryption });
  const checkpoint = await reopened.load(id, binding);
  assert.deepEqual(taskProgressSummary(checkpoint.taskProgress), { proposalVersion: version, totalSteps: 12, completedSteps: 3, currentStep: 4, planMismatch: false });
  assert.deepEqual(checkpoint.verificationEvidence, evidence);
  assert.deepEqual(checkpoint.operationResults, [operationResult]);
  const instruction = restoreContinuationMessages('current permissions only', checkpoint).at(-1).content;
  assert.match(instruction, /原始已确认方案/); assert.match(instruction, /write-1/); assert.match(instruction, /test-1/);
  const changed = { ...binding, fingerprint: 'permissions-v2' };
  assert.equal(await reopened.load(id, changed), null);
  const safe = await reopened.load(id, changed, { progressOnly: true });
  assert.deepEqual(Object.keys(safe), ['taskProgress']);
  assert.equal(safe.taskProgress.proposalVersion, version);
  const reset = updateTaskProgress(progress, progress.steps.map(step => ({ ...step, status: 'pending' })));
  assert.equal(taskProgressSummary(reset).completedSteps, 3);
  const replaced = updateTaskProgress(progress, [{ text: '重做全部', status: 'pending' }]);
  assert.equal(replaced.planMismatch, true); assert.equal(replaced.steps.length, 12);
  assert.equal(taskProgressSummary(replaced).completedSteps, 3);
  const localPlan = updateTaskProgress(progress, [
    { text: '局部重连验证', status: 'completed' }, { text: '候选入口复核', status: 'in_progress' },
  ]);
  assert.equal(localPlan.planMismatch, true);
  assert.equal(localPlan.steps.length, 12);
  assert.deepEqual(localPlan.steps.map(step => step.text), Array.from({ length: 12 }, (_, index) => '原步骤 ' + (index + 1)));
  assert.deepEqual(localPlan.executionPlan.map(step => [step.text, step.status]), [
    ['局部重连验证', 'completed'], ['候选入口复核', 'in_progress'],
  ]);
  await store.save(id, binding, { ...checkpoint, taskProgress: localPlan }, { generation });
  const localPlanCheckpoint = await reopened.load(id, binding);
  assert.equal(taskProgressSummary(localPlanCheckpoint.taskProgress).totalSteps, 12);
  assert.equal(taskProgressSummary(localPlanCheckpoint.taskProgress).planMismatch, true);
  assert.deepEqual(localPlanCheckpoint.taskProgress.executionPlan.map(step => [step.text, step.status]), [
    ['局部重连验证', 'completed'], ['候选入口复核', 'in_progress'],
  ]);
});

test('checkpoint snapshots actual tracked file versions and requires read-only recheck after restart', async t => {
  const { createTaskProgress, createTaskContinuationStore, captureFileVersionSnapshot, restoreContinuationMessages } = require('../electron/task-continuation.cjs');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-file-version-continuation-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const id = crypto.randomUUID(), workspace = path.join(directory, 'workspace');
  await fs.mkdir(path.join(workspace, 'src'), { recursive: true });
  const target = path.join(workspace, 'src', 'app.js'), before = Buffer.from('before'), after = Buffer.from('after');
  await fs.writeFile(target, after);
  const tracker = createTaskFileChanges(path.join(directory, 'file-changes'), { encryption }).begin(id, workspace, 'chat');
  tracker.record(target, before, after);
  const fileVersions = await captureFileVersionSnapshot(tracker);
  assert.deepEqual(fileVersions, [{ path: 'src/app.js', hash: crypto.createHash('sha256').update(after).digest('hex'), valid: true }]);

  const binding = { conversationId: 'chat', workspaceRoot: workspace, fingerprint: 'permissions-v1', task: '续接已确认方案' };
  const store = createTaskContinuationStore(path.join(directory, 'continuations'), { encryption }), generation = store.begin(id);
  const taskProgress = createTaskProgress({ taskId: id, task: binding.task,
    proposal: { id: 'proposal', content: '## 实施下一步计划\n1. **核对已修改文件**' } });
  await store.save(id, binding, { taskProgress, messages: [{ role: 'user', content: binding.task }], fileVersions }, { generation });

  const external = Buffer.from('changed outside the checkpoint');
  await fs.writeFile(target, external);
  const reopened = createTaskContinuationStore(path.join(directory, 'continuations'), { encryption });
  const checkpoint = await reopened.load(id, binding);
  assert.deepEqual(checkpoint.fileVersions, fileVersions);
  const instruction = restoreContinuationMessages('current permissions only', checkpoint).at(-1).content;
  assert.match(instruction, /文件版本快照是历史核对线索/);
  assert.match(instruction, /先只读核对/);
  assert.match(instruction, /不得按旧快照覆盖当前文件/);
  assert.equal((await fs.readFile(target)).toString(), external.toString());
});

test('same-length reordering or replacement cannot mark other confirmed steps complete', () => {
  const { createTaskProgress, updateTaskProgress } = require('../electron/task-continuation.cjs');
  const original = createTaskProgress({ proposal: { id: 'approved', content: '## 实施下一步计划\n1. 建立基线\n2. 实施修改\n3. 验收修改' } });
  const progress = updateTaskProgress(original, original.steps.map((step, index) => ({ ...step, status: index === 0 ? 'completed' : index === 1 ? 'in_progress' : 'pending' })));
  const [baseline, change, verify] = progress.steps;
  for (const incoming of [
    [baseline, { ...verify, status: 'completed' }, { ...change, status: 'in_progress' }],
    [baseline, { text: '改写原方案', status: 'completed' }, verify],
  ]) {
    const rejected = updateTaskProgress(progress, incoming);
    assert.equal(rejected.planMismatch, true);
    assert.deepEqual(rejected.steps, progress.steps);
    assert.equal(rejected.proposalVersion, original.proposalVersion);
  }
  const resumed = updateTaskProgress(progress, [baseline, { ...change, status: 'completed' }, { ...verify, status: 'in_progress' }]);
  assert.equal(resumed.planMismatch, false);
  assert.deepEqual(resumed.steps.map(({ id, status }) => [id, status]), [['step-1', 'completed'], ['step-2', 'completed'], ['step-3', 'in_progress']]);
});

test('old execution generations cannot overwrite or delete a resumed checkpoint', async t => {
  const { createTaskContinuationStore } = require('../electron/task-continuation.cjs');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-generation-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createTaskContinuationStore(directory, { encryption }), id = crypto.randomUUID();
  const binding = { conversationId: 'chat', workspaceRoot: directory, fingerprint: 'p', task: 'task' };
  const old = store.begin(id), generation = store.begin(id);
  await store.save(id, binding, { messages: [{ role: 'user', content: 'current' }] }, { generation });
  await assert.rejects(store.save(id, binding, { messages: [] }, { generation: old }), /接管/);
  await assert.rejects(store.remove(id, { generation: old }), /接管/);
  assert.equal((await store.load(id, binding)).messages[0].content, 'current');
});


test('explicit implementation continuation commands reuse the interrupted task', () => {
  const messages = [
    { role: 'user', id: 'user-1', content: '按已确认方案修复项目', mode: 'code' },
    { role: 'assistant', id: 'answer-1', content: '已完成步骤 1。', cancelled: true, mode: 'code' },
  ];
  for (const prompt of ['继续实施', '接着做']) {
    const continuation = continuationSource(prompt, messages);
    assert.equal(continuation?.interrupted.id, 'answer-1');
    assert.equal(continuation?.task, '按已确认方案修复项目');
  }
  assert.equal(continuationSource('继续检查一下这个结果', messages), null);
});

test('persisted claims reject a stale process after restart takeover', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-persisted-claim-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const { createTaskContinuationStore } = require('../electron/task-continuation.cjs');
  const id = crypto.randomUUID();
  const binding = { conversationId: 'chat', workspaceRoot: directory, fingerprint: 'permissions-v1', task: '继续实施原方案' };
  const first = createTaskContinuationStore(directory, { encryption });
  const oldGeneration = first.begin(id);
  await first.save(id, binding, { messages: [{ role: 'user', content: binding.task }] }, { generation: oldGeneration });
  const restarted = createTaskContinuationStore(directory, { encryption });
  const newGeneration = restarted.begin(id);
  await assert.rejects(first.save(id, binding, { messages: [{ role: 'user', content: '旧进程迟到' }] }, { generation: oldGeneration }), /接管/);
  await assert.rejects(first.remove(id, { generation: oldGeneration }), /接管/);
  await restarted.save(id, binding, { messages: [{ role: 'user', content: '新进程继续' }] }, { generation: newGeneration });
  const checkpoint = await restarted.load(id, binding);
  assert.equal(checkpoint.messages[0].content, '新进程继续');
  await restarted.remove(id, { generation: newGeneration });
});
