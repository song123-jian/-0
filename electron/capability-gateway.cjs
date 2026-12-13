'use strict';

const crypto = require('node:crypto');
const {
  CapabilityError,
  createPlatformCapabilityRegistry,
  normalizeSourceChange,
  providerErrorToCapabilityError,
  stableHash,
  stableId,
} = require('./platform-capabilities.cjs');

const MAX_PREPARED_RUNS = 512;
const DEFAULT_BUDGET = Object.freeze({ maxInputTokens: null, maxOutputTokens: null, maxDurationMs: 15 * 60 * 1000, maxToolCalls: 100 });
const SENSITIVE_KEYS = /api[-_]?key|authorization|bearer|password|secret|token|credential|cookie/i;

const clone = value => JSON.parse(JSON.stringify(value));
const clean = (value, max = 200) => String(value ?? '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, max);

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, SENSITIVE_KEYS.test(key) ? '[redacted]' : canonical(value[key])]));
}

function normalizePermissionSnapshot(input = {}, workspaceRoot = '') {
  return {
    sandboxMode: ['read-only', 'workspace-write', 'danger-full-access'].includes(input.sandboxMode) ? input.sandboxMode : 'read-only',
    approvalPolicy: ['on-request', 'never'].includes(input.approvalPolicy) ? input.approvalPolicy : 'on-request',
    networkAccess: Boolean(input.networkAccess),
    allowLocalBinding: Boolean(input.allowLocalBinding),
    contextAccess: input.contextAccess === 'chat-only' ? 'chat-only' : 'manual',
    workspaceRoot: clean(input.workspaceRoot || workspaceRoot, 800),
  };
}

function normalizeBudget(input = {}) {
  const bounded = (value, max) => {
    if (value == null || value === '') return null;
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < 1 || number > max) throw new CapabilityError('invalid_request', '运行预算无效。');
    return number;
  };
  return {
    maxInputTokens: bounded(input.maxInputTokens, 10_000_000),
    maxOutputTokens: bounded(input.maxOutputTokens, 2_000_000),
    maxDurationMs: bounded(input.maxDurationMs ?? DEFAULT_BUDGET.maxDurationMs, 24 * 60 * 60 * 1000),
    maxToolCalls: bounded(input.maxToolCalls ?? DEFAULT_BUDGET.maxToolCalls, 10_000),
  };
}

function normalizeRunInput(input = {}, context = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CapabilityError('invalid_request', '运行请求必须是对象。');
  const platform = clean(input.platform, 80);
  const capability = clean(input.capability || input.operation || 'session', 80);
  if (!platform || !capability) throw new CapabilityError('invalid_request', '运行请求缺少 platform 或 capability。');
  const taskId = clean(input.taskId, 160) || crypto.randomUUID();
  const revision = Number.isSafeInteger(input.revision) && input.revision >= 1 ? input.revision : 1;
  const payload = input.input && typeof input.input === 'object' ? input.input : {};
  const inputSnapshot = stableHash(JSON.stringify(canonical(payload)));
  const budget = normalizeBudget(input.budget);
  const permissionSnapshot = normalizePermissionSnapshot(input.permissionSnapshot || context.permissionSnapshot, context.workspaceRoot);
  const fingerprint = stableHash(JSON.stringify(canonical({ platform, capability, taskId, revision, inputSnapshot, budget, permissionSnapshot })));
  const idempotencyKey = clean(input.idempotencyKey, 240) || `${taskId}:${revision}:${fingerprint.slice(0, 24)}`;
  const runId = clean(input.runId, 80) || stableId('run', `${platform}:${taskId}:${revision}:${idempotencyKey}`);
  return { platform, capability, taskId, revision, inputSnapshot, budget, permissionSnapshot, fingerprint, idempotencyKey, runId };
}

function createCapabilityGateway({ registry = createPlatformCapabilityRegistry(), now = () => new Date() } = {}) {
  const prepared = new Map();

  function ensureCapability(request) {
    const platform = registry.getPlatform(request.platform);
    if (!platform) throw new CapabilityError('unknown_platform', `未知平台 ${request.platform}。`, { platform: request.platform });
    const descriptor = registry.getCapability(request.platform, request.capability);
    if (!descriptor) throw new CapabilityError('unsupported', `平台 ${request.platform} 不声明 ${request.capability} 能力。`, { platform: request.platform, capability: request.capability });
    if (descriptor.state === 'unsupported') throw new CapabilityError('unsupported', descriptor.note || `平台 ${request.platform} 不支持 ${request.capability}。`, { platform: request.platform, capability: request.capability });
    if (descriptor.execution !== 'local') throw new CapabilityError('unsupported', descriptor.note || `平台 ${request.platform} 的 ${request.capability} 仅用于电脑端参考，未提供外部连接执行。`, { platform: request.platform, capability: request.capability });
    if (descriptor.state === 'unverified') throw new CapabilityError('schema_unsupported', descriptor.note || `平台 ${request.platform} 的 ${request.capability} 尚未通过契约验证。`, { platform: request.platform, capability: request.capability });
    return platform;
  }

  function prepare(input, context = {}) {
    const request = normalizeRunInput(input, context);
    const platform = ensureCapability(request);
    const key = `${request.platform}:${request.idempotencyKey}`;
    const existing = prepared.get(key);
    if (existing) {
      if (existing.fingerprint !== request.fingerprint) throw new CapabilityError('version_conflict', '相同幂等键对应的运行输入已变化。', { platform: request.platform });
      return { ...clone(existing.contract), replayed: true };
    }
    const createdAt = new Date(now()).toISOString();
    const contract = {
      contractVersion: 'scodex.run.v1',
      adapterId: platform.adapterId,
      platform: request.platform,
      capability: request.capability,
      taskId: request.taskId,
      revision: request.revision,
      runId: request.runId,
      idempotencyKey: request.idempotencyKey,
      inputSnapshot: request.inputSnapshot,
      permissionSnapshot: request.permissionSnapshot,
      budget: request.budget,
      status: 'prepared',
      createdAt,
      events: [{ type: 'run-prepared', at: createdAt }],
    };
    prepared.set(key, { fingerprint: request.fingerprint, contract });
    while (prepared.size > MAX_PREPARED_RUNS) prepared.delete(prepared.keys().next().value);
    return { ...clone(contract), replayed: false };
  }

  function mapError(error, details = {}) {
    const mapped = providerErrorToCapabilityError(error, details);
    return {
      code: mapped.code,
      message: mapped.message,
      retryable: mapped.retryable,
      retryAfterMs: mapped.retryAfterMs,
      platform: mapped.platform,
      capability: mapped.capability,
      providerRequestId: mapped.providerRequestId,
      status: mapped.status,
    };
  }

  function snapshot() {
    return { ...registry.snapshot(), gateway: { preparedRuns: prepared.size, maxPreparedRuns: MAX_PREPARED_RUNS } };
  }

  return { prepare, mapError, normalizeSourceChange: input => normalizeSourceChange(input, now()), snapshot, normalizeRunInput };
}

module.exports = { createCapabilityGateway, normalizeBudget, normalizePermissionSnapshot, normalizeRunInput };
