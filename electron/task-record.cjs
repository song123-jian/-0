'use strict';

const { createHash } = require('node:crypto');

const TERMINALS = ['complete', 'error', 'cancelled'];
const STEP_STATES = ['pending', 'in_progress', 'completed'];
const TOOL_STATES = ['succeeded', 'failed', 'cancelled', 'deferred', 'running'];
const DELIVERY_STATES = ['ready', 'partial', 'pending', 'incomplete'];
const identifier = value => typeof value === 'string' && /^[a-z\d:_-]{1,160}$/iu.test(value) ? value : '';
const digest = value => typeof value === 'string' && /^[a-f\d]{64}$/iu.test(value) ? value.toLowerCase() : '';
const items = (value, limit) => Array.isArray(value) ? value.slice(-limit) : [];
const exitCode = value => Number.isSafeInteger(value) ? value : null;
const text = (value, limit) => typeof value === 'string' && value.length <= limit && !/[\u0000-\u001f\u007f]/u.test(value) ? value : '';
const count = value => Number.isSafeInteger(value) && value > 0 ? Math.min(value, 100000) : 0;

function appendVerificationEvidence(existing, item, omitted = 0, limit = 100) {
  const records = [...(Array.isArray(existing) ? existing : []), item];
  const dropped = Math.max(0, records.length - limit);
  return { records: dropped ? records.slice(dropped) : records, omitted: Math.min(100000, count(omitted) + dropped) };
}

function normalizeVerificationReport(value) {
  const entry = text(value?.entry, 4096), version = text(value?.version, 64);
  if (!entry || !version) return null;
  const checkResults = value.checkResults && typeof value.checkResults === 'object' && !Array.isArray(value.checkResults)
    ? Object.fromEntries(Object.entries(value.checkResults).slice(0, 100).flatMap(([name, passed]) => {
      const key = text(name, 120);
      return key && typeof passed === 'boolean' ? [[key, passed]] : [];
    })) : {};
  const files = items(value.files, 30).flatMap(file => {
    const filePath = text(file?.path, 4096), sha256 = digest(file?.sha256);
    return filePath && sha256 ? [{ path: filePath, sha256 }] : [];
  });
  const sha256 = digest(value.sha256), entrySha256 = digest(value.entrySha256) || sha256;
  return { entry, version, passed: value.passed === true, checks: count(value.checks),
    ...(sha256 && { sha256 }), ...(entrySha256 && { entrySha256 }), checkResults, files };
}

function normalizeTaskRecord(input, turnId) {
  if (input?.version !== 1 || !identifier(turnId) || input.id !== turnId || !TERMINALS.includes(input.terminal)) return null;
  const proposalVersion = digest(input.proposal?.version);
  const requirementVersion = digest(input.requirement?.version);
  const plan = values => items(values, 12).flatMap(step => {
    const id = identifier(step?.id);
    return id && typeof step.text === 'string' && step.text.trim() && STEP_STATES.includes(step.status)
      ? [{ id, text: step.text.slice(0, 300), status: step.status }] : [];
  });
  const rawSteps = Array.isArray(input.plan?.steps) ? input.plan.steps : [];
  const rawExecution = Array.isArray(input.plan?.execution) ? input.plan.execution : [];
  const steps = plan(rawSteps);
  const stepIds = new Set(steps.map(step => step.id));
  const stepOf = item => stepIds.has(item?.stepId) ? item.stepId : '';
  const rawTools = Array.isArray(input.tools) ? input.tools : [];
  const rawVerification = Array.isArray(input.verification) ? input.verification : [];
  const tools = items(rawTools, 100).flatMap(item => {
    const id = identifier(item?.id), name = identifier(item?.name);
    return id && name && TOOL_STATES.includes(item.status)
      ? [{ id, name, status: item.status, stepId: stepOf(item), exitCode: exitCode(item.exitCode), replayed: item.replayed === true,
        deferredReason: identifier(item.deferredReason) }] : [];
  });
  const verification = items(rawVerification, 100).flatMap(item => {
    const id = identifier(item?.id);
    if (!id || !['passed', 'failed', 'unverified'].includes(item.status)) return [];
    const stable = item.versionStable === true;
    const reports = items(item.reports, 16).map(normalizeVerificationReport).filter(Boolean);
    const reportFailed = reports.some(report => !report.passed);
    return [{ id, stepId: stepOf(item), exitCode: exitCode(item.exitCode),
      status: item.status === 'passed' && stable && item.exitCode === 0 && !reportFailed ? 'passed'
        : item.status === 'failed' || reportFailed ? 'failed' : 'unverified',
      versionStable: stable, ...(reports.length && { reports }) }];
  });
  const omitted = { tools: count(input.omitted?.tools) + Math.max(0, rawTools.length - 100),
    verification: count(input.omitted?.verification) + Math.max(0, rawVerification.length - 100),
    planSteps: count(input.omitted?.planSteps) + Math.max(0, rawSteps.length - 12),
    executionSteps: count(input.omitted?.executionSteps) + Math.max(0, rawExecution.length - 12) };
  const delivery = ['plan', 'implementation', 'artifact'].includes(input.delivery?.kind) && DELIVERY_STATES.includes(input.delivery.status)
    ? { kind: input.delivery.kind, status: input.delivery.status } : null;
  return { version: 1, id: turnId, terminal: input.terminal,
    requirement: { messageId: identifier(input.requirement?.messageId), ...(requirementVersion && { version: requirementVersion }) },
    ...(proposalVersion && { proposal: { id: identifier(input.proposal.id), version: proposalVersion, scope: String(input.proposal.scope || '').slice(0, 80) } }),
    plan: { steps, execution: plan(rawExecution), mismatch: input.plan?.mismatch === true },
    tools, verification, ...(delivery && { delivery }),
    ...(Object.values(omitted).some(Boolean) && { omitted: Object.fromEntries(Object.entries(omitted).map(([key, value]) => [key, Math.min(value, 100000)])) }),
    ...(input.terminal === 'error' && { error: { phase: identifier(input.error?.phase) || 'request',
      httpStatus: Number.isSafeInteger(input.error?.httpStatus) ? input.error.httpStatus : null } }) };
}

function createTaskRecord({ progress, source, operations, verification, verificationOmitted = 0, terminal, execution }) {
  if (!terminal || !execution) return null;
  const id = execution.turnId;
  const active = operation => operation.taskId === id
    && (!operation.proposalVersion || operation.proposalVersion === progress?.proposalVersion);
  const requirement = progress?.originalRequirement || source?.content;
  return normalizeTaskRecord({ version: 1, id, terminal: terminal.type,
    requirement: { messageId: progress?.sourceId || source?.id,
      ...(typeof requirement === 'string' && { version: createHash('sha256').update(requirement).digest('hex') }) },
    ...(progress?.proposalId && { proposal: { id: progress.proposalId, version: progress.proposalVersion, scope: progress.scope } }),
    plan: { steps: progress?.steps, execution: progress?.executionPlan, mismatch: progress?.planMismatch },
    tools: operations.filter(active), verification: verification.filter(active), omitted: { verification: verificationOmitted }, delivery: terminal.delivery,
    error: { phase: execution.usage?.failure?.failureStage, httpStatus: execution.usage?.failure?.httpStatus },
  }, execution.turnId);
}

module.exports = { appendVerificationEvidence, createTaskRecord, normalizeTaskRecord };
