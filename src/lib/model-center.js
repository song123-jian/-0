import definitions from '../../electron/model-modes.cjs';
import routing from '../../electron/architecture-routing.cjs';
import directoryModel from '../../electron/model-directory.cjs';
import capabilities from '../../electron/model-capabilities.cjs';
import execution from '../../electron/model-execution-policy.cjs';

export const { MODEL_MODES: modes, modeField, labelForMode, credentialField, DELEGATE_ROLES } = definitions;
export const { connectionCapability, compatibleEffort, EFFORT_ORDER } = capabilities;
export const { EXECUTION_FIELDS } = execution;
export const { serviceFor } = directoryModel;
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
  const result = { ...config, serviceRevisions: {}, addresses: [] };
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
      services: [{ id: serviceId, name: service.name.trim() || '模型服务', baseUrl, proxyUrl: service.proxyUrl || '' }],
      bindings: Object.fromEntries(modes.map(({ id: mode }) => [mode, serviceId])),
    },
    serviceKeys: { [serviceId]: keys[serviceId] },
  };
}

export function preview(config, prompt) {
  const task = routing.onlineArchitectureTask({ prompt, mode: 'answer' });
  const selectedMode = config.directory.defaultMode;
  const route = routing.selectArchitectureRoute(config, { task, selectedMode });
  return { task: routing.TASK_NAMES[task], mode: route?.mode || selectedMode, purpose: routeNames[route?.type || 'current'],
    reason: route ? routing.ROUTE_REASON_NAMES[route.reason] : config.architectureRoutingEnabled ? '使用默认模型' : '自动选路已关闭' };
}

export function requestKindLabel(record) {
  if (record.requestKind === 'compact') return '上下文压缩';
  if (record.stage) return '多模型协作';
  return record.delivery === 'stream' ? '流式对话' : '模型请求';
}

export function estimatedCost(config, record) {
  if (!record.usage || !record.serviceId) return null;
  const candidates = boundModes(config.directory, record.serviceId).filter(({ id }) => field(config, id, 'model') === record.model);
  const match = candidates.length === 1 ? candidates[0] : candidates.find(item => item.role === record.role);
  if (!match) return null;
  const { inputRate, outputRate } = config.directory.preferences[match.id];
  if (![inputRate, outputRate].every(Number.isFinite)) return null;
  return (record.usage.inputTokens * inputRate + record.usage.outputTokens * outputRate) / 1e6;
}

const slotSettings = ['model', 'apiProtocol', 'toolProtocol', 'reasoningEffort', 'contextWindowTokens',
  'routeEnabled', 'independentEnabled', 'judgeEnabled'];
const settings = [...Object.keys(EXECUTION_FIELDS), 'retryLimit', 'maxOutputTokens', 'reportUsage', 'imageModel',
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
export const exportSettings = config => JSON.stringify({ format: 'scodex-models-v1', settings: portable(config) }, null, 2);
export function importSettings(text, original) {
  const parsed = JSON.parse(text);
  if (parsed?.format !== 'scodex-models-v1') throw Error('请选择 Scodex 的模型配置文件。');
  const data = portable(parsed.settings);
  for (const key of settings) if (typeof data[key] !== typeof original[key]) throw Error('配置参数类型不匹配。');
  return { ...original, ...data };
}

export function restoreParameters(config) {
  const next = { ...config, ...execution.normalizeModelExecution(), maxOutputTokens: 0, retryLimit: 6, reportUsage: false,
    autoHandoffEnabled: false, architectureRoutingEnabled: false, multiModelEnabled: false, implementationMode: '',
    directory: { ...config.directory, routes: {}, network: 'auto', preferences: {} } };
  for (const { id } of modes) {
    next[modeField(id, 'reasoningEffort')] = '';
    next[modeField(id, 'toolProtocol')] = id === 'main' ? 'auto' : '';
    next[modeField(id, 'contextWindowTokens')] = 0;
    next.directory.preferences[id] = { ...config.directory.preferences[id], threshold: 0 };
  }
  return next;
}
