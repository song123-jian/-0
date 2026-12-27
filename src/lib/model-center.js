import definitions from '../../electron/model-modes.cjs';
import routing from '../../electron/architecture-routing.cjs';
import directoryModel from '../../electron/model-directory.cjs';
import capabilities from '../../electron/model-capabilities.cjs';
import execution from '../../electron/model-execution-policy.cjs';
import failoverPolicy from '../../electron/failover-policy.cjs';
import quick from '../../electron/quick-collaboration.cjs';
import continuationPolicy from '../../electron/chat-continuation.cjs';
import chatPolicy from '../../electron/chat-task-intent.cjs';
import permissionNetwork from '../../electron/network-policy.cjs';

export const { quickCollaborationTargets, QUICK_INPUT_CHARS, QUICK_OUTPUT_TOKENS } = quick;

export const { MODEL_MODES: modes, modeField, labelForMode, credentialField, DELEGATE_ROLES } = definitions;
export const { connectionCapability, compatibleEffort, protocolAllowsEffort, EFFORT_ORDER } = capabilities;
export const { EXECUTION_FIELDS, RELIABILITY_DEFAULTS, validateModelExecution, validExecutionValue } = execution;
export const { DEFAULT_FAILOVER } = failoverPolicy;
export const { serviceFor } = directoryModel;
export const { ROUTE_REASON_NAMES, TASK_NAMES } = routing;
export const routeNames = { ...routing.ARCHITECTURE_NAMES, current: '默认' };
export const protocols = { chat: 'Chat Completions', responses: 'Responses API', anthropic: 'Messages API' };
export const field = (config, mode, key) => config[modeField(mode, key)];
export const modelName = (config, id) => config.directory.preferences[id].alias || field(config, id, 'model') || labelForMode(id);
export const enabled = (config, id) => field(config, id, 'routeEnabled') === true;
export const boundModes = (directory, serviceId) => modes.filter(({ id }) => directory.bindings[id] === serviceId);
export const formatTokens = value => Number.isFinite(value) ? value.toLocaleString() : '未知';
export const newServiceId = () => 'svc-' + crypto.randomUUID();

export function assignPurpose(directory, purpose, id) {
  if (purpose === 'current') directory.defaultMode = id;
  if (id) directory.routes[purpose] = id;
  else delete directory.routes[purpose];
}

export function draftFor(connection) {
  const directory = connection.directory || directoryModel.legacyDirectory(connection);
  const revisions = connection.serviceRevisions || Object.fromEntries((connection.availableCredentialModes || [])
    .map(mode => ['legacy-' + mode, 'original']));
  return { ...connection, directory, serviceRevisions: revisions };
}

// All six execution slots are derived in one pass, including list/test drafts.
export function project(config, original, keys = {}) {
  const { directory } = config;
  const result = { ...config, serviceRevisions: {}, addresses: [...(config.addresses || [])] };
  for (const item of directory.services) {
    const saved = original.directory.services.find(saved => saved.id === item.id && item.baseUrl === saved.baseUrl);
    if (saved && !keys[item.id]?.trim()) result.serviceRevisions[item.id] = original.serviceRevisions[item.id];
  }
  for (const { id } of modes) {
    const service = serviceFor(directory, id);
    const model = field(config, id, 'model')?.trim();
    result[modeField(id, 'baseUrl')] = service.baseUrl;
    result[modeField(id, 'credentialMode')] = '';
    result[modeField(id, 'models')] = [...new Set([...service.models, model].filter(Boolean))];
    result[credentialField(id)] = Boolean(result.serviceRevisions[service.id] || keys[service.id]?.trim());
  }
  result.name = serviceFor(directory, 'main').name;
  return result;
}

export function discoveryPayload(config, keys, id, service) {
  if (!service?.baseUrl) throw Error('请先填写服务地址。');
  const { id: serviceId, baseUrl } = service;
  return {
    baseUrl,
    model: '',
    modelChannel: id,
    [modeField(id, 'apiProtocol')]: field(config, id, 'apiProtocol'),
    directory: {
      network: config.directory.network,
      services: [{ id: serviceId, name: service.name.trim() || '模型服务', baseUrl, proxyUrl: service.proxyUrl || '' }],
      bindings: Object.fromEntries(modes.map(({ id: mode }) => [mode, serviceId])),
    },
    serviceKeys: { [serviceId]: keys[serviceId] },
  };
}

export function preview(config, prompt, options = {}) {
  const { selectedMode = config.directory?.defaultMode || 'main', modelSelection, modelArchitecture, model, workMode = 'answer',
    images, attachments, fileContext, fileContextMeta, droppedFolders, skillId, hasImages, hasVideo, execution, readOnly, compactOnly,
    messages, replyTo, permission } = options;
  const attached = Boolean(hasImages || hasVideo || images?.length || attachments?.length || fileContext || droppedFolders?.length || skillId);
  const newAttachment = images?.length || attachments?.length || fileContext || droppedFolders?.length;
  const continuation = !compactOnly && !newAttachment ? continuationPolicy.continuationSource(prompt, messages) : null;
  if (continuation) {
    const bound = continuation.interrupted.turnExecution?.route;
    return { model: bound?.model || continuation.interrupted.model || model, mode: bound?.mode || selectedMode,
      task: routing.TASK_NAMES[bound?.task] || '继续任务', reason: '沿用已绑定的续接路线' };
  }
  const attachedTextOnly = workMode === 'answer' && !hasImages && !hasVideo && !compactOnly
    && routing.isResolvedAttachmentTextRequest(prompt, { images, attachments, fileContext, fileContextMeta, droppedFolders, skillId });
  const inlineText = attachedTextOnly || (!attached && workMode === 'answer' && routing.isInlineTextRequest(prompt));
  const confirmation = !compactOnly && !inlineText ? continuationPolicy.resolvePlanTurn(prompt, workMode, messages, replyTo) : null;
  if (confirmation?.kind === 'clarify') return null;
  const mode = confirmation?.kind === 'confirmed' ? 'code' : confirmation?.kind === 'plan' ? 'plan' : workMode;
  const implementation = !inlineText && chatPolicy.requiresToolExecution(prompt, mode, confirmation);
  const plan = routing.resolveTurnRoute(config, { selectedMode, modelSelection, modelArchitecture, model,
    hasImages: Boolean(hasImages || hasVideo || images?.length), hasVideo, attachedTextOnly, inlineText,
    requiresTools: execution && implementation,
    eligible: profile => {
      const proxy = serviceFor(config.directory, profile.mode)?.proxyUrl;
      if (!proxy) return true;
      try { return permissionNetwork.networkAllowed(permission, new URL(proxy).hostname); } catch { return false; }
    },
    taskInput: { prompt, mode, attached, technical: implementation, pinned: Boolean(confirmation) },
    options: { readOnly: readOnly || chatPolicy.isClearlyReadOnlyRequest(prompt, mode, null, confirmation),
      toolsEnabled: execution, compactOnly, confirmedPlan: confirmation?.kind === 'confirmed' } });
  const route = plan.selectedArchitecture;
  return { task: routing.TASK_NAMES[plan.task], mode: plan.mode, model: plan.model, purpose: routeNames[route?.type || plan.route?.type || 'current'],
    reason: route ? routing.ROUTE_REASON_NAMES[route.reason] : modelSelection === 'manual' ? '手动指定' : hasImages || hasVideo ? '图片或视频保持当前模型'
      : plan.forcedImplementation ? '使用已指定的实施模型' : plan.automatic ? '使用默认模型' : '自动选路已关闭' };
}

export function requestKindLabel(record) {
  if (record.requestKind === 'compact') return '上下文压缩';
  if (record.kind === 'collaboration' || record.stage) return '多模型协作';
  return record.delivery === 'stream' ? '流式对话' : '模型请求';
}

export function estimatedCost(record) {
  const amount = record?.estimatedCost;
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

const slotSettings = ['model', 'apiProtocol', 'toolProtocol', 'reasoningEffort', 'contextWindowTokens',
  'routeEnabled', 'independentEnabled', 'judgeEnabled'];
const settings = [...Object.keys(EXECUTION_FIELDS), ...Object.keys(RELIABILITY_DEFAULTS), 'maxOutputTokens', 'reportUsage', 'imageModel',
  'multiModelEnabled', 'collaborationMode', 'implementationMode', 'advisorEnabled', 'architectureRoutingEnabled',
  'autoHandoffEnabled', ...modes.flatMap(({ id }) => slotSettings.map(key => modeField(id, key)))];

function address(value) {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash || !['http:', 'https:'].includes(url.protocol)) throw Error('请检查服务地址。');
  return value;
}
function portable(config) {
  const directory = directoryModel.normalizeDirectory(config.directory, address, id => typeof id === 'string' ? id.trim() : '');
  const data = { directory, modelCapabilityLevels: {}, modelArchitectures: {} };
  for (const key of settings) {
    const value = config[key];
    if (!['string', 'boolean', 'number'].includes(typeof value)) throw Error('配置字段缺失或格式不正确。');
    data[key] = value;
  }
  for (const { id } of modes) {
    const level = config.modelCapabilityLevels?.[id];
    data.modelCapabilityLevels[id] = Number.isInteger(level) ? level : 0;
    const type = config.modelArchitectures?.[id]?.type;
    if (typeof type === 'string' && Object.hasOwn(routeNames, type)) data.modelArchitectures[id] = {
      type, model: field(config, id, 'model'), baseUrl: serviceFor(directory, id).baseUrl,
    };
  }
  return data;
}
export const exportSettings = config => JSON.stringify({ format: 'scodex-models-v1', reliabilityVersion: 2, settings: portable(config) }, null, 2);
export function importSettings(text, original) {
  const parsed = JSON.parse(text);
  if (parsed?.format !== 'scodex-models-v1') throw Error('请选择 Scodex 的模型配置文件。');
  const legacy = { ...execution.normalizeModelExecution(), ...execution.normalizeReliability(), ...parsed.settings };
  if (parsed.reliabilityVersion === undefined) {
    // Interpret the old timeout fields in the new three-clock model.
    const interpreted = execution.normalizeModelExecution(parsed.settings);
    for (const key of ['initialResponseTimeoutSec', 'responseChunkTimeoutSec', 'requestTotalTimeoutSec']) {
      if (parsed.settings?.[key] === undefined || Number.isSafeInteger(parsed.settings[key]) && parsed.settings[key] >= (key === 'requestTotalTimeoutSec' ? 0 : 1)
        && parsed.settings[key] <= 86400) legacy[key] = interpreted[key];
    }
  }
  // Keep the historical migration for exports from before the autoReconnect flag.
  if (legacy.retryLimit === 6 && !Object.hasOwn(parsed.settings || {}, 'autoReconnect')) legacy.retryLimit = 5;
  validateModelExecution(legacy);
  const data = portable(legacy);
  for (const key of settings) if (typeof data[key] !== typeof original[key]) throw Error('配置参数类型不匹配。');
  return { ...original, ...data };
}

export function restoreParameters(config) {
  const next = { ...config, ...execution.normalizeModelExecution(), ...execution.normalizeReliability(), maxOutputTokens: 0, reportUsage: false,
    autoHandoffEnabled: false, architectureRoutingEnabled: false, multiModelEnabled: false, implementationMode: '',
    directory: { ...config.directory, routes: {}, network: 'auto', preferences: {},
      failover: { ...DEFAULT_FAILOVER, order: config.directory.failover?.order || [] } } };
  for (const { id } of modes) {
    next[modeField(id, 'reasoningEffort')] = '';
    next[modeField(id, 'toolProtocol')] = id === 'main' ? 'auto' : '';
    next[modeField(id, 'contextWindowTokens')] = 0;
    next.directory.preferences[id] = { ...config.directory.preferences[id], threshold: 0 };
  }
  return next;
}
