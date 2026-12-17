'use strict';

const { MODEL_MODES } = require('./model-modes.cjs');
const { isArchitectureRoute, TASK_NAMES, ROUTE_REASON_NAMES } = require('./architecture-routing.cjs');
const { EFFORT_ORDER } = require('./model-capabilities.cjs');

const { isUsageId: isTurnId, normalizeTurnUsage } = require('./model-usage.cjs');
const { normalizeQuickResult } = require('./quick-collaboration.cjs');
const { normalizeRoleExecution } = require('./role-collaboration.cjs');
const isServiceId = value => typeof value === 'string' && /^(legacy-|svc-)[a-z0-9-]{1,64}$/.test(value);
const validModel = value => typeof value === 'string' && !/\b(?:sk-[a-z\d_-]{16,}|bearer\s+|https?:\/\/)/i.test(value)
  ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200) : '';
const safeCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const validProtocol = value => ['chat', 'responses', 'anthropic', 'local-process'].includes(value) ? value : '';

function normalizeTurnExecution(input, turnId = input?.turnId) {
  if (!isTurnId(turnId) || input?.turnId !== turnId || !input.route) return null;
  const { route, scope = {} } = input;
  const model = validModel(route.model), usage = normalizeTurnUsage(input.usage), collaboration = normalizeQuickResult(input.collaboration);
  const roleCollaboration = normalizeRoleExecution(input.roleCollaboration);
  if (!model || !MODEL_MODES.some(({ id }) => id === route.mode)) return null;
  return { turnId, route: { model, mode: route.mode,
    serviceId: isServiceId(route.serviceId) ? route.serviceId : '',
    protocol: validProtocol(route.protocol),
    proxy: route.proxy === true,
    architecture: isArchitectureRoute(route.architecture) ? route.architecture : 'current',
    task: Object.hasOwn(TASK_NAMES, route.task) ? route.task : 'general',
    reason: Object.hasOwn(ROUTE_REASON_NAMES, route.reason) || ['resume-pinned', 'visual-pinned', 'implementation-pinned'].includes(route.reason) ? route.reason : 'configured',
    requestedEffort: EFFORT_ORDER.includes(route.requestedEffort) ? route.requestedEffort : '',
    effectiveEffort: EFFORT_ORDER.includes(route.effectiveEffort) ? route.effectiveEffort : '',
    effectiveKnown: route.effectiveKnown === true,
    effortReason: ['capability', 'rejected', 'wire'].includes(route.effortReason) ? route.effortReason : '',
  }, scope: { history: safeCount(scope.history) ?? 0, attachments: safeCount(scope.attachments) ?? 0,
    images: safeCount(scope.images) ?? 0, folders: safeCount(scope.folders) ?? 0,
    fileContext: scope.fileContext === true, tools: scope.tools === true },
  status: ['succeeded', 'failed', 'cancelled'].includes(input.status) ? input.status : 'running',
  ...(usage && { usage }),
  ...(collaboration && { collaboration }),
  ...(roleCollaboration && { roleCollaboration }),
  contextStatus: ['compacting', 'compacted', 'failed', 'blocked'].includes(input.contextStatus) ? input.contextStatus : '',
  elapsedMs: safeCount(input.elapsedMs), changes: Math.min(100, safeCount(input.changes) ?? 0),
  };
}

module.exports = { normalizeTurnExecution, isTurnId, isServiceId, validModel, validProtocol, safeCount };
