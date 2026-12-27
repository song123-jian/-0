import { baseOperationName } from './activity-model.js';
import { latestTranscriptPlan, messageProgressLabel, safePathLabel } from './message-presentation.js';
import verificationReports from '../../electron/verification-report.cjs';

const { commandVerificationReports, normalizeEntry, reportRecoveryKind } = verificationReports;

const readNames = new Set(['read_file', 'list_directory', 'inspect_path', 'artifact_read', 'spreadsheet_read', 'image_read']);
const writeNames = new Set(['write_file', 'edit_file', 'artifact_write', 'spreadsheet_write', 'apply_patch']);
const incidental = new Set(['update_plan', 'register_implementation_plan', 'confirm_implementation', 'context_compaction', 'response_continue']);

export function processSummaryTarget(entry, active) {
  const rows = entry.entries || [entry];
  const running = active && rows.findLast(({ operation }) => operation.status === 'running');
  const attention = rows.findLast(({ operation }) => operation.incompleteRead || ['failed', 'interrupted'].includes(operation.status));
  return (running || attention || rows[0]).operation.id;
}

function repeatKey(operation) {
  if (!operation.path || operation.replayed) return '';
  const kind = baseOperationName(operation.name);
  if (kind !== 'run_command' && !readNames.has(kind)) return '';
  const command = kind === 'run_command' ? operation.detail : '';
  if (kind === 'run_command' && !command?.trim()) return '';
  return JSON.stringify([operation.name, operation.taskId || '', operation.proposalVersion || '', operation.stepId || '', operation.path, command]);
}

function confirmedRecovery(operation, next) {
  if (!next) return false;
  const ended = Date.parse(operation.endedAt), started = Date.parse(next.startedAt);
  return Number.isFinite(ended) && Number.isFinite(started) && ended <= started;
}

function recordedStepNames(message, operations) {
  const known = new Map();
  const execution = message.turnExecution;
  const record = execution?.taskRecord;
  const scope = execution?.taskProgress;
  const keyFor = item => JSON.stringify([item.taskId, item.proposalVersion, item.stepId]);
  for (const operation of operations) {
    if (!operation.stepId || !operation.taskId || !operation.proposalVersion) continue;
    if (operation.taskId === record?.id && operation.proposalVersion === record.proposal?.version) {
      const step = record.plan?.steps?.find(item => item.id === operation.stepId);
      if (step) { known.set(operation.id, { key: keyFor(operation), text: step.text }); continue; }
    }
    const number = Number(/^step-(\d{1,2})$/u.exec(operation.stepId)?.[1]);
    if (operation.taskId === execution?.turnId && operation.proposalVersion === scope?.proposalVersion
      && number >= 1 && number <= scope.totalSteps) known.set(operation.id, { key: keyFor(operation), text: `第 ${number} 步` });
  }
  return known;
}

function recentResult(records, evidence) {
  const checks = evidence?.checks;
  if (checks?.reports?.passed || checks?.reports?.failed) {
    const { passed, failed } = checks.reports;
    return { text: ['验收报告', passed > 0 && `${passed} 份通过`, failed > 0 && `${failed} 份未通过`].filter(Boolean).join(' · '), report: true };
  }
  if (checks?.writes) {
    const checked = checks.verifiedWrites || 0, pending = Math.max(0, checks.writes - checked);
    return { text: [checked > 0 && `${checked} 份写入已核对`, pending > 0 && `${pending} 份写入待验证`].filter(Boolean).join(' · '), report: true };
  }
  const result = records.findLast(item => {
    const { operation } = item;
    const name = baseOperationName(operation.name);
    return operation.status === 'succeeded' && !operation.replayed && !operation.incompleteRead && !incidental.has(name)
      && (name === 'run_command' || readNames.has(name) || writeNames.has(name) || operation.visualization || operation.screenshot);
  });
  if (!result) return null;
  const { operation } = result;
  const name = baseOperationName(operation.name);
  const file = safePathLabel(operation.path || operation.readPaths?.[0]);
  const text = writeNames.has(name) ? `${file ? `已写入 ${file}` : '已写入文件'} · 待验证`
    : name === 'run_command' ? '命令已执行成功' : readNames.has(name) ? (file ? `已读取 ${file}` : '读取已完成')
      : '工具已返回结果';
  return { text, id: operation.id };
}

export function taskProcessPresentation(message, entries, evidence = null) {
  const rows = entries.flatMap(entry => entry.entries || [entry]);
  const steps = recordedStepNames(message, rows.map(item => item.operation));
  const plan = latestTranscriptPlan(message)?.plan;
  const activeStep = plan?.find(item => item.status === 'in_progress');
  const current = message.pending
    ? (!message.approval && !message.inputQuestion && message.phase !== 'paused' && activeStep?.text) || messageProgressLabel(message)
    : message.error || message.cancelled || message.resumable ? messageProgressLabel(message)
      : plan?.every(item => item.status === 'completed') ? '计划步骤已完成' : '本轮处理已结束';

  const subsequent = new Map();
  const reportRows = rows.map(row => ({ row, reports: commandVerificationReports(row.operation) }));
  const passingReports = new Map();
  for (const { row, reports } of reportRows) for (const report of reports) if (report.passed) {
    const entry = normalizeEntry(report.entry);
    if (!passingReports.has(entry)) passingReports.set(entry, []);
    passingReports.get(entry).push({ operation: row.operation, report });
  }
  const records = new Array(rows.length);
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const { row, reports } = reportRows[i], operation = row.operation;
    const name = baseOperationName(operation.name);
    const key = repeatKey(operation);
    let status = '', recoveredBy = '', recoveryKind = '';
    const failures = reports.filter(report => !report.passed);
    if (operation.incompleteRead || name === 'skill_verification_pending') status = 'unknown';
    else if (failures.length) {
      const recoveries = failures.map(report => {
        const candidates = passingReports.get(normalizeEntry(report.entry)) || [];
        for (const candidate of candidates) {
          if (!confirmedRecovery(operation, candidate.operation)) continue;
          const kind = reportRecoveryKind(report, candidate.report);
          if (kind) return { ...candidate, kind };
        }
        return null;
      });
      if (recoveries.every(Boolean)) {
        status = 'recovered';
        recoveredBy = recoveries[0].operation.id;
        recoveryKind = recoveries.some(item => item.kind === 'superseded') ? 'superseded' : 'recovered';
      } else status = 'failed';
    }
    else if (operation.status === 'failed' && operation.errorCode !== 'windows_sandbox_unavailable') {
      const next = key && subsequent.get(key);
      if (confirmedRecovery(operation, next)) { status = 'recovered'; recoveredBy = next.id; }
      else status = 'failed';
    } else if (operation.status === 'interrupted' || operation.status === 'running' && !message.pending
      || name === 'run_command' && (operation.truncated === true || operation.activity?.truncated === true)) status = 'unknown';
    else if (operation.status === 'cancelled') status = 'cancelled';
    else if (operation.status === 'deferred' || operation.errorCode === 'windows_sandbox_unavailable') status = 'deferred';
    if (key && !status && operation.status === 'succeeded' && (name !== 'run_command' || operation.exitCode === 0)) subsequent.set(key, operation);
    records[i] = { ...row, status, recoveredBy, recoveryKind, step: steps.get(operation.id),
      ...(reports.length && { verificationReports: reports.map(report => ({ entry: report.entry, version: report.version,
        ...(report.entrySha256 && { entrySha256: report.entrySha256 }), checks: report.checks, checkResults: report.checkResults || {} })) }) };
  }

  const stepOptions = new Map();
  for (const item of records) if (item.step) stepOptions.set(item.step.key, item.step.text);
  const counts = { failed: 0, unknown: 0, cancelled: 0, deferred: 0, recovered: 0 };
  for (const item of records) if (item.status) counts[item.status] += 1;
  const focusIssue = records.findLast(item => item.status === 'failed' || item.status === 'unknown')
    || records.findLast(item => item.status === 'cancelled' || item.status === 'deferred');
  const omitted = message.turnExecution?.taskRecord?.omitted || {};
  const omissionNotice = [omitted.tools > 0 && `工具 ${omitted.tools} 条`, omitted.verification > 0 && `验收 ${omitted.verification} 条`,
    omitted.planSteps > 0 && `原计划步骤 ${omitted.planSteps} 条`, omitted.executionSteps > 0 && `执行步骤 ${omitted.executionSteps} 条`].filter(Boolean);
  return { current, records, stepOptions, counts, focusIssue, recent: recentResult(records, evidence),
    omissionNotice: omissionNotice.length ? `任务摘要保留最近记录，较早条目已省略：${omissionNotice.join('、')}` : '' };
}
