const MODEL_MODES = Object.freeze([
  { id: 'main', role: 'main', channel: 'main', label: '模型1', prefix: '' },
  { id: 'subagent', role: 'explorer', channel: 'subagent', label: '模型2', prefix: 'subagent' },
  { id: 'advisor', role: 'advisor', channel: 'advisor', label: '模型3', prefix: 'advisor' },
  { id: 'mode4', role: 'mode4', channel: 'mode4', label: '模型4', prefix: 'mode4' },
  { id: 'mode5', role: 'mode5', channel: 'mode5', label: '模型5', prefix: 'mode5' },
  { id: 'mode6', role: 'mode6', channel: 'mode6', label: '模型6', prefix: 'mode6' },
]);

const MAIN_FIELDS = Object.freeze({ apiProtocol: 'apiProtocol', credentialMode: 'credentialMode', baseUrl: 'baseUrl', models: 'models', model: 'model', reasoningEffort: 'reasoningEffort', toolProtocol: 'toolProtocol', contextWindowTokens: 'contextWindowTokens', independentEnabled: 'independentEnabled', judgeEnabled: 'judgeEnabled', routeEnabled: 'routeEnabled' });
const SUFFIXES = Object.freeze({ apiProtocol: 'ApiProtocol', credentialMode: 'CredentialMode', baseUrl: 'BaseUrl', models: 'Models', model: 'Model', reasoningEffort: 'ReasoningEffort', toolProtocol: 'ToolProtocol', contextWindowTokens: 'ContextWindowTokens', independentEnabled: 'IndependentEnabled', judgeEnabled: 'JudgeEnabled', routeEnabled: 'RouteEnabled' });
const byId = new Map(MODEL_MODES.map(mode => [mode.id, mode]));
const byRole = new Map(MODEL_MODES.map(mode => [mode.role, mode]));
const descriptorForMode = mode => byId.get(mode) || byRole.get(mode);
const labelForMode = mode => descriptorForMode(mode)?.label || '所选模型';
const modeField = (mode, field) => {
  const descriptor = descriptorForMode(mode);
  if (!descriptor || !SUFFIXES[field]) return '';
  return descriptor.prefix ? descriptor.prefix + SUFFIXES[field] : MAIN_FIELDS[field];
};
const credentialField = mode => {
  if (mode === 'main') return 'hasCredential';
  if (mode === 'subagent') return 'hasSubagentCredential';
  if (mode === 'advisor') return 'hasAdvisorCredential';
  return byId.has(mode) ? 'has' + mode[0].toUpperCase() + mode.slice(1) + 'Credential' : '';
};
const credentialSourceField = mode => {
  if (mode === 'main') return 'credentialSource';
  if (mode === 'subagent') return 'subagentCredentialSource';
  if (mode === 'advisor') return 'advisorCredentialSource';
  return byId.has(mode) ? mode + 'CredentialSource' : '';
};
const modeForRole = role => byRole.get(role)?.id || 'main';
const roleForMode = mode => byId.get(mode)?.role || 'main';
const channelForRole = role => byRole.get(role)?.channel || 'main';
const modeRouteEnabled = (config, mode) => {
  const descriptor = descriptorForMode(mode);
  const field = descriptor && modeField(descriptor.id, 'routeEnabled');
  return Boolean(field) && config?.[field] !== false;
};
const enabledRouteModes = config => MODEL_MODES.filter(mode => modeRouteEnabled(config, mode.id));
const enabledCandidateModes = config => enabledRouteModes(config).filter(mode => config?.[modeField(mode.id, 'independentEnabled')] !== false);
const enabledJudgeModes = config => enabledRouteModes(config).filter(mode => config?.[modeField(mode.id, 'judgeEnabled')] === true);
const DELEGATE_ROLES = Object.freeze({
  evidence: { mode: 'mode4', label: '取证', instruction: '定位实现和调用链，返回来源、行号或文件哈希及尚待核实项。' },
  review: { mode: 'mode5', label: '验收复审', instruction: '对照实际差异、来源和验证结果，指出遗漏和可复跑的验收步骤。' },
  documents: { mode: 'advisor', label: '资料梳理', instruction: '从指定的文档与日志中提取直接相关的证据并标明出处。' },
  second_review: { mode: 'subagent', label: '独立复审', instruction: '独立复核所分配的问题，给出证据和与已有结论的分歧。' },
  counterexample: { mode: 'mode6', label: '反例复核', instruction: '根据给定文字寻找反例，标明假设和置信边界。' },
});
const usesRoleDelegation = config => config?.multiModelEnabled === true && config.collaborationMode === 'roles'
  && modeRouteEnabled(config, 'main') && enabledRouteModes(config).length > 1;
const enabledDelegateRoles = config => Object.keys(DELEGATE_ROLES).filter(role => {
  const { mode } = DELEGATE_ROLES[role];
  return modeRouteEnabled(config, mode) && config?.[credentialField(mode)] === true
    && config?.[modeField(mode, 'models')]?.includes(config[modeField(mode, 'model')]);
});
const usesIndependentCandidates = config => config?.multiModelEnabled === true && config.collaborationMode !== 'roles'
  && enabledRouteModes(config).length > 1 && enabledCandidateModes(config).length > 0;
const singleModeDirectMode = config => {
  const enabled = enabledRouteModes(config);
  return enabled.length === 1 ? enabled[0].id : '';
};
const modeRoutingError = (config, mode) => {
  const descriptor = descriptorForMode(mode);
  if (!descriptor) return '执行模型无效，请重新选择。';
  if (!modeRouteEnabled(config, descriptor.id)) return descriptor.label + '路由已停用，请先在“模型与连接”的路由管控中启用。';
  return '';
};
const effectiveModelMode = (config, mode) => {
  const enabled = enabledRouteModes(config);
  if (enabled.length === 1) return enabled[0].id;
  if (enabled.some(item => item.id === mode)) return mode;
  return enabled[0]?.id || 'main';
};
const projectRoutingEligible = (config, { readOnly, modelMode, toolsEnabled, compactOnly, requestKind } = {}) =>
  enabledRouteModes(config).length > 1 && !readOnly && byId.has(modelMode) && modeRouteEnabled(config, modelMode)
  && toolsEnabled && compactOnly !== true && !['subagent', 'scheduled'].includes(requestKind);
const independentWorkEnabled = (config, options = {}) => !options.confirmedPlan && projectRoutingEligible(config, options) && usesIndependentCandidates(config);

const implementationModeForRequest = (config, selected, options = {}) =>
  !options.resume && projectRoutingEligible(config, { ...options, modelMode: selected }) && (options.confirmedPlan || usesIndependentCandidates(config)) && byId.has(config?.implementationMode)
    && modeRouteEnabled(config, config.implementationMode) ? config.implementationMode : selected;

function candidateReviewAssignments(candidates, reviewerRoles = []) {
  const explicit = reviewerRoles.length > 0;
  const reviewers = explicit ? [...new Set(reviewerRoles)] : candidates.map(item => item.id);
  if (reviewers.some(role => !byRole.has(role))) throw Error('评判模型无效。');
  if (candidates.length === 1 && !explicit) return [];
  return candidates.map(({ id: proposalId }, index) => {
    const eligible = reviewers.filter(role => role !== proposalId);
    const reviewer = explicit ? (eligible.length ? eligible[index % eligible.length] : null) : reviewers[(index + 1) % reviewers.length];
    return { proposalId, reviewer: reviewer || null };
  });
}

module.exports = { MODEL_MODES, DELEGATE_ROLES, enabledDelegateRoles, usesRoleDelegation, modeField, credentialField, credentialSourceField, labelForMode, modeForRole, roleForMode, channelForRole,
  enabledRouteModes, enabledCandidateModes, enabledJudgeModes, usesIndependentCandidates, singleModeDirectMode,
  modeRouteEnabled, modeRoutingError, effectiveModelMode, independentWorkEnabled, implementationModeForRequest, candidateReviewAssignments };
