'use strict';

const { MODEL_MODES, modeField, credentialField, modeRouteEnabled } = require('./model-modes.cjs');

const ROLE_DEFINITIONS = Object.freeze({
  review: { label: '结果复核', phase: 'after', instruction: '复核结论与交付回执，列出可核对的错误、遗漏和复验建议。' },
  compare: { label: '并行对比', phase: 'before', instruction: '独立提出可比较的方案，说明取舍和未验证的假设。' },
  evidence: { label: '事实取证', phase: 'before', instruction: '从所给资料提取支持结论的事实，指出对应的资料位置和缺失的信息。' },
  documents: { label: '资料梳理', phase: 'before', instruction: '从所给资料提取需求、约束和验收条件，标明出处和歧义。' },
  counterexample: { label: '反例复核', phase: 'after', instruction: '独立检查边界、反例及失效条件，说明如何复验。' },
  source_check: { label: '证据交叉核对', phase: 'before', instruction: '对照所给资料，查找交叉支持、矛盾和仍需核对的证据。' },
});
const rolePresets = ['review', 'evidence', 'documents', 'counterexample', 'source_check'];
const ROLE_COUNTS = ['auto', 1, 2, 3, 4, 5, 6];
const ROLE_INPUT_CHARS = 6_000;
const ROLE_OUTPUT_TOKENS = 512;
const ROLE_TIMEOUT_MS = 35_000;
const ROLE_CONCURRENCY = 2;
const REVIEW_VERDICTS = ['pass', 'needs_attention', 'unverified'];
const ROLE_DETAILS = Object.freeze({
  unavailable: '所选模型已停用、缺少凭据，或模型、账号、协议已变化。',
  duplicate: '与主控或其他参与者是同一模型。',
  'no-model': '没有符合条件且未分配的不同模型。',
  permission: '当前权限或确认范围未允许发送给该账号。',
  unconfirmed: '参与者或资料范围未确认，未发送。',
  empty: '没有可发送的文字，或未收到可用结果。',
  timeout: '超过辅助角色等待时间。',
  'primary-failed': '主任务未完成，本阶段未开始。',
  'different-primary': '主控已更换，停止沿用原协作分配。',
  'artifact-changed': '产物已变化或回执不完整，当前复核无法确认。',
  'settings-changed': '模型连接或任务范围已变化，未继续发送。',
  interrupted: '此前调用状态需核对，未自动重发。',
  failed: '辅助模型未能返回结果。',
});
const roleLimit = count => count === 'auto' ? 2 : count - 1;
const modelIdentity = model => typeof model === 'string' ? model.trim().toLowerCase() : '';
const validMode = mode => MODEL_MODES.some(item => item.id === mode);
const validProjectId = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(id) && !Object.hasOwn(Object.prototype, id);
const validModel = value => typeof value === 'string' && /^[^\x00-\x20\x7f]{1,200}$/.test(value)
  && !/^(?:sk-|https?:\/\/)/i.test(value);
const roleAttachmentNames = attachments => (attachments || []).filter(item => item?.parsed && item.text?.trim()).map(item => item.name);

function normalizeRoleTarget(value) {
  if (!validMode(value?.mode) || !validModel(value.model) || !/^(legacy-|svc-)[a-z0-9-]{1,64}$/.test(value.serviceId || '')
    || !['chat', 'responses', 'anthropic'].includes(value.protocol)) return null;
  return { mode: value.mode, model: value.model, serviceId: value.serviceId, protocol: value.protocol };
}

function normalizeRoleProfile(input) {
  if (!input || !ROLE_COUNTS.includes(input.count) || !input.roles || typeof input.roles !== 'object' || Array.isArray(input.roles)) return null;
  const roles = {};
  for (const role of Object.keys(ROLE_DEFINITIONS)) {
    const item = input.roles[role];
    if (!item) continue;
    const target = item.target == null ? null : normalizeRoleTarget(item.target);
    // A malformed explicit target must never silently become an auto assignment.
    if (item.target != null && !target) return null;
    roles[role] = { enabled: item.enabled === true, required: item.required === true, target };
  }
  if (Object.values(roles).filter(item => item.enabled).length > roleLimit(input.count)) return null;
  return { count: input.count, withAttachments: input.withAttachments === true, roles };
}

function rolePreset(count, reviewRole = 'review') {
  if (!ROLE_COUNTS.includes(count)) return null;
  const roles = Object.fromEntries(rolePresets.slice(0, roleLimit(count)).map((role, index) =>
    [index === 0 && reviewRole === 'compare' ? 'compare' : role, { enabled: true, required: false, target: null }]));
  return normalizeRoleProfile({ count, roles });
}

function normalizeRoleProfiles(value) {
  return { global: normalizeRoleProfile(value?.global), projects: Object.fromEntries(Object.entries(value?.projects || {})
    .filter(([id]) => validProjectId(id)).slice(0, 300).flatMap(([id, input]) => {
      const profile = normalizeRoleProfile(input);
      return profile ? [[id, profile]] : [];
    })) };
}

function savedRoleProfile(config, projectId) {
  return (validProjectId(projectId) && Object.hasOwn(config?.roleProfiles?.projects || {}, projectId)
    ? config.roleProfiles.projects[projectId] : null) || config?.roleProfiles?.global || null;
}

function roleTargets(config) {
  return MODEL_MODES.flatMap(({ id: mode }) => {
    const model = config?.[modeField(mode, 'model')];
    const value = normalizeRoleTarget({ mode, model, serviceId: config?.directory?.bindings?.[mode],
      protocol: config?.[modeField(mode, 'apiProtocol')] || 'chat' });
    return value && modeRouteEnabled(config, mode) && config[credentialField(mode)] === true
      && config[modeField(mode, 'models')]?.includes(model) ? [value] : [];
  });
}

const sameRoleTarget = (a, b) => Boolean(a && b && a.mode === b.mode && a.serviceId === b.serviceId && a.protocol === b.protocol && a.model === b.model);

function resolveRolePlan(config, primary, profile) {
  if (!normalizeRoleProfile(profile)) return null;
  const occupied = new Set([modelIdentity(primary?.model)]);
  const targets = primary?.serviceId ? roleTargets(config) : [];
  const assignments = Object.entries(profile.roles).filter(([role, item]) => Object.hasOwn(ROLE_DEFINITIONS, role) && item.enabled)
    .map(([role, item]) => ({ role, required: item.required, target: item.target, status: 'planned', detail: '' }));
  const order = assignments.slice().sort((a, b) => Number(Boolean(b.target)) - Number(Boolean(a.target)) || Number(b.required) - Number(a.required));
  for (const entry of order) {
    const chosen = entry.target ? targets.find(item => sameRoleTarget(item, entry.target))
      : targets.filter(item => profile.count !== 'auto' || item.serviceId === primary.serviceId)
        .sort((a, b) => Number(b.serviceId === primary.serviceId) - Number(a.serviceId === primary.serviceId))
        .find(item => !occupied.has(modelIdentity(item.model)));
    const key = modelIdentity(chosen?.model);
    entry.detail = !chosen ? entry.target ? 'unavailable' : 'no-model' : occupied.has(key) ? 'duplicate' : '';
    if (entry.detail) entry.status = 'skipped';
    else { occupied.add(key); entry.target = chosen; }
  }
  const crossAccount = assignments.some(item => item.status === 'planned' && item.target.serviceId !== primary.serviceId);
  return { count: profile.count, assignments, maxRequests: roleLimit(profile.count), withAttachments: profile.withAttachments,
    needsConfirmation: (typeof profile.count === 'number' && profile.count >= 4) || crossAccount, crossAccount };
}

function roleConfirmationKey(plan, primary, revision, materialScope = '') {
  return JSON.stringify([revision, plan.count, normalizeRoleTarget(primary), plan.withAttachments, materialScope,
    plan.assignments.map(({ role, required, target, detail }) => [role, required, target, detail])]);
}

function normalizeRoleExecution(input) {
  if (!input || !ROLE_COUNTS.includes(input.count) || !Array.isArray(input.roles)) return null;
  const profile = normalizeRoleProfile(input.profile);
  if (!profile || profile.count !== input.count) return null;
  const ids = new Set();
  const roles = input.roles.slice(0, roleLimit(input.count)).flatMap(item => {
    if (!item || !Object.hasOwn(ROLE_DEFINITIONS, item.role) || ids.has(item.role) || !profile.roles[item.role]?.enabled) return [];
    ids.add(item.role);
    const status = ['planned', 'running', 'succeeded', 'failed', 'cancelled', 'skipped', 'interrupted'].includes(item.status) ? item.status : 'planned';
    const target = normalizeRoleTarget(item.target);
    return [{ role: item.role, target, required: profile.roles[item.role].required, status,
      detail: Object.hasOwn(ROLE_DETAILS, item.detail) ? item.detail : '',
      ...(typeof item.version === 'string' && /^[a-f0-9]{64}$/.test(item.version) && { version: item.version }),
      ...(status === 'succeeded' && typeof item.text === 'string' && { text: item.text.slice(0, ROLE_INPUT_CHARS) }),
      ...(status === 'succeeded' && REVIEW_VERDICTS.includes(item.verdict) && { verdict: item.verdict }),
      ...(item.sent === true && { sent: true }),
    }];
  });
  const pending = roles.some(item => ['planned', 'running'].includes(item.status));
  const requiredReview = roles.some(item => item.required && (item.status !== 'succeeded'
    || ROLE_DEFINITIONS[item.role].phase === 'after' && item.verdict !== 'pass'));
  return { count: input.count, profile, roles, pending, requiredReview,
    ...(Number.isSafeInteger(input.revision) && input.revision >= 0 && { revision: input.revision }),
    requests: roles.filter(item => item.sent).length, maxRequests: roleLimit(input.count) };
}

function recoverRoleExecution(value) {
  if (!value?.pending) return value;
  return normalizeRoleExecution({ ...value, roles: value.roles.map(item => ['planned', 'running'].includes(item.status)
    ? { ...item, status: 'interrupted', detail: 'interrupted' } : item) });
}

function restoreRoleAssignments(assignments, previous, { sameConnection, inputVersion } = {}) {
  if (!previous) return assignments;
  return assignments.map(item => {
    const prior = previous.roles.find(old => old.role === item.role);
    if (!prior) return item;
    if (!sameConnection || !sameRoleTarget(prior.target, item.target)) return { ...item, status: 'skipped', detail: 'settings-changed', sent: prior.sent };
    if (ROLE_DEFINITIONS[item.role].phase === 'before' && prior.status === 'succeeded' && prior.version === inputVersion) return prior;
    // A sent or possibly sent request isn't replayed across an interrupted turn.
    if (prior.sent || ['running', 'interrupted'].includes(prior.status)) return { ...item, status: 'interrupted', detail: 'interrupted', sent: prior.sent };
    return item;
  });
}

module.exports = { ROLE_DEFINITIONS, ROLE_COUNTS, ROLE_DETAILS, ROLE_INPUT_CHARS, ROLE_OUTPUT_TOKENS, ROLE_TIMEOUT_MS, ROLE_CONCURRENCY, REVIEW_VERDICTS,
  normalizeRoleTarget, modelIdentity, roleLimit, rolePreset, validProjectId, normalizeRoleProfile, normalizeRoleProfiles, savedRoleProfile,
  roleTargets, sameRoleTarget, resolveRolePlan, roleConfirmationKey, roleAttachmentNames, normalizeRoleExecution, recoverRoleExecution, restoreRoleAssignments };
