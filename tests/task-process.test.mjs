import assert from 'node:assert/strict';
import test from 'node:test';
import { latestTranscriptPlan } from '../src/lib/message-presentation.js';
import { processSummaryTarget, taskProcessPresentation } from '../src/lib/task-process.js';

const startedAt = '2026-12-26T00:00:00.000Z';
const endedAt = '2026-12-26T00:00:01.000Z';
const later = '2026-12-26T00:00:02.000Z';
const row = (id, status, extra = {}) => ({ type: 'operation', operation: {
  id, status, name: 'run_command', detail: './verify.ps1', path: 'E:/fixture', startedAt, endedAt, ...extra,
} });
const reportCommand = (id, report, extra = {}) => row(id, 'succeeded', { exitCode: 0, output: JSON.stringify(report), ...extra });
const report = (patch = {}) => ({ entry: 'Scodex.exe', version: '1.3.238.0', status: 'failed', sha256: 'a'.repeat(64),
  checks: { starts: false, settings: true }, ...patch });

test('a grouped summary targets the running command or the operation needing attention', () => {
  const plan = row('plan', 'succeeded', { name: 'update_plan' });
  const active = row('command', 'running'), failed = row('failed', 'failed');
  assert.equal(processSummaryTarget({ entries: [plan, failed, active] }, true), 'command');
  assert.equal(processSummaryTarget({ entries: [plan, active, failed] }, false), 'failed');
  assert.equal(processSummaryTarget({ entries: [plan, row('done', 'succeeded')] }, false), 'plan');
  assert.equal(processSummaryTarget(row('single', 'succeeded'), true), 'single');
});

test('the overview takes its current step only from the latest successful plan', () => {
  const operations = [row('previous', 'succeeded', { plan: [{ text: '旧计划', status: 'in_progress' }] }).operation,
    row('updated', 'succeeded', { plan: [{ text: '已完成的第一步', status: 'completed' }, { text: '验收备份', status: 'in_progress' }] }).operation,
    row('unaccepted', 'failed', { plan: [{ text: '未生效的计划', status: 'in_progress' }] }).operation];
  const message = { operations, pending: true, phase: 'tool' };
  assert.equal(latestTranscriptPlan(message).id, 'updated');
  assert.equal(taskProcessPresentation(message, []).current, '验收备份');
  assert.equal(taskProcessPresentation({ ...message, approval: { id: 'waiting' } }, []).current, '等待审批');
  assert.equal(taskProcessPresentation({ ...message, pending: false, error: 'failure' }, []).current, '处理失败');
});

test('operation states stay distinct and a later confirmed retry retains the original failure record', () => {
  const rows = [row('first', 'failed'), row('unknown', 'interrupted'), row('stopped', 'cancelled', { detail: './other.ps1' }),
    row('failed-hard', 'failed', { detail: './fail.ps1' }), row('retry', 'succeeded', { startedAt: later, exitCode: 0 }),
    row('never-started', 'deferred'), row('policy', 'failed', { errorCode: 'windows_sandbox_unavailable' }),
    row('incomplete', 'succeeded', { name: 'read_files', incompleteRead: true })];
  const view = taskProcessPresentation({ operations: rows.map(item => item.operation) }, [{ entries: rows }]);
  assert.deepEqual(view.counts, { failed: 1, unknown: 2, cancelled: 1, deferred: 2, recovered: 1 });
  assert.equal(view.focusIssue.operation.id, 'incomplete');
  assert.equal(view.records[0].status, 'recovered');
  assert.equal(view.records[0].recoveredBy, 'retry');
  assert.equal(view.records[0].operation.status, 'failed');
  assert.deepEqual(view.recent, { text: '命令已执行成功', id: 'retry' });
});

test('an unrelated, overlapping, replayed or unverified retry never clears a failure', () => {
  const failed = row('failed', 'failed', { taskId: 'task', stepId: 'step-1', proposalVersion: 'version-1' });
  for (const patch of [{ path: 'E:/different' }, { taskId: 'different' }, { stepId: 'step-2' }, { proposalVersion: 'version-2' },
    { name: 'subagent.run_command' }, { detail: './unrelated.ps1' }, { startedAt }, { startedAt: '' }, { replayed: true }, { exitCode: null }]) {
    const next = row('next', 'succeeded', { ...failed.operation, id: 'next', status: 'succeeded', startedAt: later, exitCode: 0, ...patch });
    const view = taskProcessPresentation({}, [failed, next]);
    assert.equal(view.records[0].status, 'failed', JSON.stringify(patch));
  }
});

test('known steps use a recorded identity and legacy or mismatched records remain unassociated', () => {
  const scoped = row('scoped', 'succeeded', { taskId: 'active', proposalVersion: 'v1', stepId: 'step-1' });
  const old = row('old', 'succeeded', { taskId: 'active', proposalVersion: 'different-version', stepId: 'step-1' });
  const unbound = row('legacy', 'succeeded', { stepId: 'step-1' });
  const turnExecution = { turnId: 'active', taskProgress: { totalSteps: 2, proposalVersion: 'v1' },
    taskRecord: { id: 'active', plan: { steps: [{ id: 'step-1', text: '验证备份' }] }, proposal: { version: 'v1' } } };
  const view = taskProcessPresentation({ turnExecution }, [scoped, old, unbound]);
  assert.deepEqual(view.records.map(item => item.step?.text), ['验证备份', undefined, undefined]);
  assert.deepEqual([...view.stepOptions.values()], ['验证备份']);
});

test('writes are not labelled verified until matching delivery evidence exists', () => {
  const written = row('write', 'succeeded', { name: 'write_file', path: 'E:/fixture/result.txt' });
  assert.deepEqual(taskProcessPresentation({}, [written]).recent, { text: '已写入 result.txt · 待验证', id: 'write' });
  assert.deepEqual(taskProcessPresentation({}, [written], { checks: { writes: 3, verifiedWrites: 1 } }).recent,
    { text: '1 份写入已核对 · 2 份写入待验证', report: true });
  assert.deepEqual(taskProcessPresentation({}, [written], { checks: { reports: { passed: 1, failed: 1 } } }).recent,
    { text: '验收报告 · 1 份通过 · 1 份未通过', report: true });
});

test('structured report failures recover only from matching entry, artifact hash, and failed checks', () => {
  const failed = reportCommand('failed-report', report());
  const matching = reportCommand('matching-pass', report({ status: 'passed', checks: { starts: true, settings: true } }), { startedAt: later });
  const recovered = taskProcessPresentation({}, [failed, matching]);
  assert.equal(recovered.records[0].status, 'recovered');
  assert.equal(recovered.records[0].recoveredBy, 'matching-pass');
  assert.equal(recovered.records[0].recoveryKind, 'recovered');
  assert.equal(taskProcessPresentation({}, [matching, failed]).records[1].status, 'recovered');

  for (const patch of [
    { entry: 'Other.exe' }, { version: '1.3.237.0' }, { sha256: 'b'.repeat(64) },
    { checks: { different: true } }, { sha256: undefined },
  ]) {
    const candidate = reportCommand('unrelated-pass', report({ status: 'passed', checks: { starts: true, settings: true }, ...patch }), { startedAt: later });
    assert.equal(taskProcessPresentation({}, [failed, candidate]).records[0].status, 'failed', JSON.stringify(patch));
  }
});

test('a newer passing artifact supersedes an old report failure and truncated output remains unknown', () => {
  const failed = reportCommand('old-report', report());
  const newer = reportCommand('new-report', report({ version: '1.3.239.0', status: 'passed', sha256: 'b'.repeat(64),
    checks: { starts: true, settings: true } }), { startedAt: later });
  const view = taskProcessPresentation({}, [failed, newer]);
  assert.equal(view.records[0].status, 'recovered');
  assert.equal(view.records[0].recoveryKind, 'superseded');
  const truncated = reportCommand('truncated', report({ status: 'passed', checks: { starts: true, settings: true } }), { truncated: true });
  assert.equal(taskProcessPresentation({}, [truncated]).records[0].status, 'unknown');
});

test('the overview discloses bounded history that was omitted from a long task record', () => {
  const view = taskProcessPresentation({ turnExecution: { taskRecord: { omitted: { tools: 7, verification: 3 } } } }, []);
  assert.equal(view.omissionNotice, '任务摘要保留最近记录，较早条目已省略：工具 7 条、验收 3 条');
});
