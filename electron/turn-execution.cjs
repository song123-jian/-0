'use strict';

const { MODEL_MODES } = require('./model-modes.cjs');
const { isArchitectureRoute, TASK_NAMES, ROUTE_REASON_NAMES } = require('./architecture-routing.cjs');
const { EFFORT_ORDER } = require('./model-capabilities.cjs');

const { isUsageId: isTurnId, normalizeTurnUsage } = require('./model-usage.cjs');
const { normalizeQuickResult } = require('./quick-collaboration.cjs');
const { normalizeRoleExecution } = require('./role-collaboration.cjs');
const { normalizeTaskRecord } = require('./task-record.cjs');
const isServiceId = value => typeof value === 'string' && /^(legacy-|svc-)[a-z0-9-]{1,64}$/.test(value);
const validModel = value => typeof value === 'string' && !/\b(?:sk-[a-z\d_-]{16,}|bearer\s+|https?:\/\/)/i.test(value)
  ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200) : '';
const safeCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const validProtocol = value => ['chat', 'responses', 'anthropic', 'local-process'].includes(value) ? value : '';
const safeIdentifier = value => typeof value === 'string' && /^[a-z\d_-]{1,100}$/iu.test(value) ? value : '';
const safeLabel = (value, limit = 4096) => typeof value === 'string'
  && !/[\u0000-\u001f\u007f]|https?:\/\/|\b(?:sk-[a-z\d_-]{16,}|bearer\s+)/iu.test(value) ? value.slice(0, limit) : '';
const hash = value => typeof value === 'string' && /^[a-f\d]{64}$/iu.test(value) ? value.toLowerCase() : '';
const RULE_STATUSES = new Set(['loaded', 'empty', 'chat-only', 'failed', 'skipped']);

function normalizeTurnPolicy(value) {
  if (value?.version !== 1) return null;
  const rules = Array.isArray(value.rules) ? value.rules.flatMap(item => {
    const file = safeLabel(item?.path), digest = hash(item?.hash);
    return file && digest && ['personal', 'project', 'ancestor', 'codex-personal'].includes(item.scope)
      ? [{ path: file, hash: digest, scope: item.scope }] : [];
  }).slice(0, 40) : [];
  const proposalId = safeIdentifier(value.proposalId), sourceId = safeIdentifier(value.sourceId);
  const scope = typeof value.scope === 'string' && /^第?[一二三四五六七八九十\d]+(?:[-至到][一二三四五六七八九十\d]+)?步?$/u.test(value.scope) ? value.scope : '';
  const ruleStatus = RULE_STATUSES.has(value.ruleStatus) ? value.ruleStatus
    : value.fingerprint ? (rules.length ? 'loaded' : 'empty') : undefined;
  return { version: 1, task: ['answer', 'plan', 'code', 'office'].includes(value.task) ? value.task : 'answer',
    tools: value.tools === true, readOnly: value.readOnly === true, explicitPlanMode: value.explicitPlanMode === true,
    sandboxMode: ['read-only', 'workspace-write', 'danger-full-access'].includes(value.sandboxMode) ? value.sandboxMode : '',
    approvalPolicy: ['never', 'on-request', 'on-failure', 'untrusted'].includes(value.approvalPolicy) ? value.approvalPolicy : '',
    fingerprint: hash(value.fingerprint), rules, ...(ruleStatus && { ruleStatus }), ...(proposalId && { proposalId, sourceId, scope }) };
}

function normalizeDeliveryBasis(value) {
  if (!['plan', 'implementation', 'artifact'].includes(value?.kind) || !['ready', 'partial', 'pending', 'incomplete'].includes(value.status)) return null;
  return { kind: value.kind, status: value.status, writes: safeCount(value.writes) ?? 0, verifiedWrites: safeCount(value.verifiedWrites) ?? 0,
    reads: safeCount(value.reads) ?? 0, commands: safeCount(value.commands) ?? 0, issues: safeCount(value.issues) ?? 0, ui: value.ui === true };
}

function normalizeTurnExecution(input, turnId = input?.turnId) {
  if (!isTurnId(turnId) || input?.turnId !== turnId || !input.route) return null;
  const { route, scope = {} } = input;
  const model = validModel(route.model), usage = normalizeTurnUsage(input.usage), collaboration = normalizeQuickResult(input.collaboration);
  const roleCollaboration = normalizeRoleExecution(input.roleCollaboration);
  const progress = input.taskProgress;
  const taskProgress = hash(progress?.proposalVersion) && safeCount(progress?.totalSteps) <= 12 && safeCount(progress?.totalSteps) !== null
    && safeCount(progress?.completedSteps) !== null && progress.completedSteps <= progress.totalSteps
    && safeCount(progress?.currentStep) !== null && progress.currentStep <= progress.totalSteps
    ? { proposalVersion: progress.proposalVersion, totalSteps: progress.totalSteps, completedSteps: progress.completedSteps, currentStep: progress.currentStep, planMismatch: progress.planMismatch === true } : null;
  const policy = normalizeTurnPolicy(input.policy), deliveryBasis = normalizeDeliveryBasis(input.deliveryBasis);
  const taskRecord = normalizeTaskRecord(input.taskRecord, turnId);
  if (!model || !MODEL_MODES.some(({ id }) => id === route.mode)) return null;
  return { turnId, route: { model, mode: route.mode,
    serviceId: isServiceId(route.serviceId) ? route.serviceId : '',
    protocol: validProtocol(route.protocol),
    proxy: route.proxy === true,
    architecture: isArchitectureRoute(route.architecture) ? route.architecture : 'current',
    task: Object.hasOwn(TASK_NAMES, route.task) ? route.task : 'general',
    ...(typeof route.automatic === 'boolean' && { automatic: route.automatic }),
    reason: Object.hasOwn(ROUTE_REASON_NAMES, route.reason) || ['resume-pinned', 'visual-pinned', 'implementation-pinned'].includes(route.reason) ? route.reason : 'configured',
    requestedEffort: EFFORT_ORDER.includes(route.requestedEffort) ? route.requestedEffort : '',
    effectiveEffort: EFFORT_ORDER.includes(route.effectiveEffort) ? route.effectiveEffort : '',
    effectiveKnown: route.effectiveKnown === true,
    effortReason: ['capability', 'rejected', 'wire'].includes(route.effortReason) ? route.effortReason : '',
  }, scope: { history: safeCount(scope.history) ?? 0, attachments: safeCount(scope.attachments) ?? 0,
    images: safeCount(scope.images) ?? 0, folders: safeCount(scope.folders) ?? 0,
    fileContext: scope.fileContext === true, tools: scope.tools === true },
  status: ['succeeded', 'failed', 'cancelled'].includes(input.status) ? input.status : 'running',
  ...(usage && { usage }), ...(taskProgress && { taskProgress }),
  ...(collaboration && { collaboration }),
  ...(roleCollaboration && { roleCollaboration }),
  ...(policy && { policy }), ...(deliveryBasis && { deliveryBasis }), ...(taskRecord && { taskRecord }),
  contextStatus: ['compacting', 'compacted', 'failed', 'blocked'].includes(input.contextStatus) ? input.contextStatus : '',
  elapsedMs: safeCount(input.elapsedMs), changes: Math.min(100, safeCount(input.changes) ?? 0),
  };
}

module.exports = { normalizeTurnExecution, normalizeTurnPolicy, normalizeDeliveryBasis, isTurnId, isServiceId, validModel, validProtocol, safeCount };
