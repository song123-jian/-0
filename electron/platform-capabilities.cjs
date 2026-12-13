'use strict';

const crypto = require('node:crypto');

const PLATFORM_ADAPTER_CONTRACT = 'scodex.platform-adapter.v1';
const SOURCE_ADAPTER_CONTRACT = 'scodex.source-adapter.v1';
const SOURCE_CHANGE_CONTRACT = 'scodex.source-change.v1';

const ERROR_CODES = Object.freeze([
  'invalid_request',
  'unknown_platform',
  'unsupported',
  'authorization_required',
  'permission_denied',
  'rate_limited',
  'provider_unavailable',
  'schema_unsupported',
  'version_conflict',
  'invalid_cursor',
]);

const clone = value => JSON.parse(JSON.stringify(value));
const cleanText = (value, max = 200) => String(value ?? '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, max);

function stableHash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function stableId(prefix, value) {
  const hex = stableHash(prefix + ':' + value).slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function capability(state, execution, note = '') {
  return { state, execution, note };
}

class CapabilityError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'CapabilityError';
    this.code = ERROR_CODES.includes(code) ? code : 'provider_unavailable';
    this.retryable = Boolean(details.retryable);
    this.retryAfterMs = Number.isSafeInteger(details.retryAfterMs) && details.retryAfterMs >= 0 ? details.retryAfterMs : null;
    this.platform = cleanText(details.platform, 80) || null;
    this.capability = cleanText(details.capability, 80) || null;
    this.providerRequestId = cleanText(details.providerRequestId, 160) || null;
    this.status = Number.isInteger(details.status) ? details.status : null;
  }
}

function capabilityError(code, message, details = {}) {
  return new CapabilityError(code, message, details);
}

function providerErrorToCapabilityError(error = {}, details = {}) {
  if (error instanceof CapabilityError) return error;
  const status = Number(error.status ?? error.statusCode ?? details.status);
  const rawCode = cleanText(error.code, 80).toLowerCase();
  const message = cleanText(error.message || error, 400) || '平台请求失败。';
  let code = '';
  if (['invalid_cursor', 'authorization_required', 'permission_denied', 'rate_limited', 'provider_unavailable', 'schema_unsupported', 'version_conflict', 'unsupported'].includes(rawCode)) code = rawCode;
  else if (status === 401) code = 'authorization_required';
  else if (status === 403) code = 'permission_denied';
  else if (status === 409) code = 'version_conflict';
  else if (status === 429) code = 'rate_limited';
  else if (status === 400 || status === 422) code = /schema|unsupported|unknown field|not supported|invalid parameter/i.test(message) ? 'schema_unsupported' : 'invalid_request';
  else if (/cursor/i.test(message)) code = 'invalid_cursor';
  else if (/unsupported|not supported|unknown capability/i.test(message)) code = 'unsupported';
  else if (status >= 500 || /timeout|econn|network|fetch failed|unavailable/i.test(message)) code = 'provider_unavailable';
  else code = 'provider_unavailable';
  return capabilityError(code, message, {
    ...details,
    status: Number.isInteger(status) ? status : null,
    retryable: code === 'rate_limited' || code === 'provider_unavailable',
    retryAfterMs: error.retryAfterMs,
    providerRequestId: error.providerRequestId || error.requestId,
  });
}

const PLATFORM_DEFINITIONS = [
  {
    id: 'scodex',
    label: 'Scodex 本机执行',
    product: 'Scodex',
    adapterId: 'scodex-local',
    apiVersion: 'internal-v1',
    status: 'native',
    auth: { mode: 'local-user', state: 'available', note: '沿用当前 Scodex 本机权限和现有执行器。' },
    capabilities: {
      session: capability('verified', 'local', 'SQLite 会话和重开续接'),
      context: capability('verified', 'local', '项目、附件和上下文预算'),
      tools: capability('verified', 'local', '文件、办公、终端、浏览器和电脑操控'),
      knowledge: capability('compatible', 'local', 'MCP 按需读取和 Claude Code JSONL 导入'),
      streaming: capability('verified', 'local', 'App Server 事件流'),
      approval: capability('verified', 'local', '统一权限策略和人工批准'),
      cancellation: capability('verified', 'local', '停止、暂停和续接'),
      plan: capability('verified', 'local', 'Plan 只读退出和持续 Goal 生命周期'),
      automation: capability('verified', 'local', '本机定时任务和运行记录'),
      remote: capability('unsupported', 'none', '没有把本机执行声明为供应商远端运行'),
    },
  },
  {
    id: 'openai-codex',
    label: 'OpenAI Codex',
    product: 'OpenAI Codex',
    adapterId: 'scodex-codex-runtime',
    apiVersion: 'codex-compatible-local-v1',
    status: 'compatible',
    auth: { mode: 'local-codex-runtime', state: 'compatible', note: '复用本机 Codex CLI/App Server 兼容路径，未声明已连接官方 Codex App 或 Remote 租户。' },
    capabilities: {
      session: capability('compatible', 'local', 'Scodex Codex 兼容会话'),
      context: capability('compatible', 'local', '本机工作区、附件和上下文压缩'),
      tools: capability('compatible', 'local', 'Codex 工具和 Scodex 工具目录'),
      knowledge: capability('compatible', 'local', 'MCP、Skills 和本机资料'),
      streaming: capability('compatible', 'local', '兼容 App Server 事件流'),
      approval: capability('compatible', 'local', '沿用 Scodex 权限和审批'),
      cancellation: capability('compatible', 'local', '停止、暂停、补充和恢复'),
      plan: capability('compatible', 'local', 'Plan、Goal 和执行状态'),
      automation: capability('compatible', 'local', '本机定时自动化契约'),
      remote: capability('unverified', 'external', '官方 Codex App、Remote 或云端租户尚未连接'),
    },
  },
  {
    id: 'claude-cowork',
    label: 'Claude Cowork',
    product: 'Claude Cowork',
    adapterId: 'desktop-reference-claude-cowork',
    apiVersion: 'desktop-reference-v1',
    status: 'desktop-reference',
    desktopSurface: '本机任务、项目、连接器和计划任务',
    mappedFeatures: ['项目与上下文', '长任务与结果审阅', '计划任务', '本机文件授权'],
    auth: { mode: 'reference-only', state: 'not-applicable', note: '仅用于桌面交互和内容组织参考，不进行 Cowork 账号或连接器授权。' },
    capabilities: {
      session: capability('reference', 'desktop', '以 Scodex 本机聊天和会话重开承载'),
      context: capability('reference', 'desktop', '以项目、文件夹和附件上下文承载'),
      tools: capability('reference', 'desktop', '以本机文件、办公、浏览器和电脑操控承载'),
      knowledge: capability('reference', 'desktop', '以 MCP 按需读取和本机历史导入承载'),
      streaming: capability('reference', 'desktop', '以 App Server 状态流承载'),
      approval: capability('reference', 'desktop', '以 Scodex 权限策略和人工批准承载'),
      cancellation: capability('reference', 'desktop', '以停止、暂停和续接承载'),
      plan: capability('reference', 'desktop', '以 Plan、Goal 和定时任务承载'),
      automation: capability('reference', 'desktop', '以本机定时任务承载'),
      remote: capability('unsupported', 'none', '不在电脑端参考层模拟 Cowork 云端运行'),
    },
  },
  {
    id: 'chatgpt-work',
    label: 'OpenAI ChatGPT Work',
    product: 'ChatGPT Work',
    adapterId: 'desktop-reference-chatgpt-work',
    apiVersion: 'desktop-reference-v1',
    status: 'desktop-reference',
    desktopSurface: '工作模式、任务进度、成品和项目入口',
    mappedFeatures: ['工作模式', '任务进度与结果', '项目和最近记录', '审批与恢复'],
    auth: { mode: 'reference-only', state: 'not-applicable', note: '仅用于桌面交互和内容组织参考，不进行工作区、Connected Apps 或 API 授权。' },
    capabilities: {
      session: capability('reference', 'desktop', '以 Scodex 最近记录和聊天会话承载'),
      context: capability('reference', 'desktop', '以项目、文件和工作区上下文承载'),
      tools: capability('reference', 'desktop', '以本机工具目录和受控连接承载'),
      knowledge: capability('reference', 'desktop', '以 MCP、本机搜索和已授权资料承载'),
      streaming: capability('reference', 'desktop', '以 App Server 状态流承载'),
      approval: capability('reference', 'desktop', '以本机审批和权限策略承载'),
      cancellation: capability('reference', 'desktop', '以停止、暂停和恢复承载'),
      plan: capability('reference', 'desktop', '以任务面板、Goal 和结果入口承载'),
      automation: capability('reference', 'desktop', '以本机定时任务承载'),
      remote: capability('unsupported', 'none', '不在电脑端参考层模拟 ChatGPT Work 云端运行'),
    },
  },
  {
    id: 'workbuddy',
    label: '腾讯 WorkBuddy',
    product: 'WorkBuddy',
    adapterId: 'desktop-reference-workbuddy',
    apiVersion: 'desktop-reference-v1',
    status: 'desktop-reference',
    desktopSurface: '任务创建、任务管理、结果和权限页',
    mappedFeatures: ['任务创建与筛选', '结果和产物', '本机权限提示', '待处理与恢复'],
    auth: { mode: 'reference-only', state: 'not-applicable', note: '仅用于桌面交互和内容组织参考，不进行 WorkBuddy 账号或服务授权。' },
    capabilities: {
      session: capability('reference', 'desktop', '以 Scodex 聊天和项目会话承载'),
      context: capability('reference', 'desktop', '以本机工作区和附件承载'),
      tools: capability('reference', 'desktop', '以任务工具目录和产物入口承载'),
      knowledge: capability('reference', 'desktop', '以本机搜索、MCP 和导入历史承载'),
      streaming: capability('reference', 'desktop', '以任务状态流承载'),
      approval: capability('reference', 'desktop', '以本机权限策略承载'),
      cancellation: capability('reference', 'desktop', '以停止、暂停和续做承载'),
      plan: capability('reference', 'desktop', '以最近、定时任务和 Goal 承载'),
      automation: capability('reference', 'desktop', '以本机定时任务承载'),
      remote: capability('unsupported', 'none', '不在电脑端参考层模拟 WorkBuddy 云端运行'),
    },
  },
];

const SOURCE_DEFINITIONS = [
  {
    id: 'scodex-local-workspace', provider: 'scodex', label: 'Scodex 本机工作区', authMode: 'local-user', status: 'verified',
    capabilities: { discoverCapabilities: 'verified', listChanges: 'poll', getObject: 'verified', getAcl: 'local-filesystem', fullScan: 'verified', renewAuthorization: 'not-applicable', delete: 'local-file-policy' },
    implementation: 'electron/workspace-search.cjs',
  },
  {
    id: 'claude-code-jsonl', provider: 'claude-code', label: 'Claude Code JSONL 历史', authMode: 'local-directory', status: 'compatible',
    capabilities: { discoverCapabilities: 'compatible', listChanges: 'poll', getObject: 'verified', getAcl: 'local-filesystem', fullScan: 'verified', renewAuthorization: 'not-applicable', delete: 'unsupported' },
    implementation: 'electron/chat-import.cjs',
  },
  {
    id: 'claude-cowork-remote', provider: 'anthropic-cowork', label: 'Claude Cowork 桌面参考', authMode: 'reference-only', status: 'desktop-reference',
    capabilities: { discoverCapabilities: 'unverified', listChanges: 'unverified', getObject: 'unverified', getAcl: 'unverified', fullScan: 'unverified', renewAuthorization: 'unverified', delete: 'unverified' },
    implementation: null,
  },
  {
    id: 'chatgpt-work-connected-apps', provider: 'openai-workspace', label: 'ChatGPT Work 桌面参考', authMode: 'reference-only', status: 'desktop-reference',
    capabilities: { discoverCapabilities: 'unverified', listChanges: 'unverified', getObject: 'unverified', getAcl: 'unverified', fullScan: 'unverified', renewAuthorization: 'unverified', delete: 'unverified' },
    implementation: null,
  },
  {
    id: 'workbuddy-source', provider: 'workbuddy', label: 'WorkBuddy 桌面参考', authMode: 'reference-only', status: 'desktop-reference',
    capabilities: { discoverCapabilities: 'unverified', listChanges: 'unverified', getObject: 'unverified', getAcl: 'unverified', fullScan: 'unverified', renewAuthorization: 'unverified', delete: 'unverified' },
    implementation: null,
  },
];

function createPlatformCapabilityRegistry({ appVersion = 'unknown' } = {}) {
  const platforms = PLATFORM_DEFINITIONS.map(item => clone(item));
  const sources = SOURCE_DEFINITIONS.map(item => clone(item));
  const platformMap = new Map(platforms.map(item => [item.id, item]));
  const sourceMap = new Map(sources.map(item => [item.id, item]));

  const getPlatform = id => platformMap.get(cleanText(id, 80)) || null;
  const getCapability = (platformId, capabilityId) => getPlatform(platformId)?.capabilities?.[cleanText(capabilityId, 80)] || null;
  const getSource = id => sourceMap.get(cleanText(id, 120)) || null;
  const snapshot = () => ({
    contractVersion: PLATFORM_ADAPTER_CONTRACT,
    sourceContractVersion: SOURCE_ADAPTER_CONTRACT,
    sourceChangeVersion: SOURCE_CHANGE_CONTRACT,
    appVersion: cleanText(appVersion, 40),
    generatedAt: new Date().toISOString(),
    platforms: clone(platforms),
    sources: clone(sources),
    errorCodes: [...ERROR_CODES],
    runContract: {
      version: 'scodex.run.v1',
      required: ['platform', 'capability', 'taskId', 'revision', 'runId', 'idempotencyKey', 'inputSnapshot', 'permissionSnapshot', 'budget'],
      statuses: ['prepared', 'queued', 'running', 'succeeded', 'partial', 'failed', 'paused', 'cancelled'],
    },
  });
  return { snapshot, getPlatform, getCapability, getSource, platformIds: () => platforms.map(item => item.id), sourceIds: () => sources.map(item => item.id) };
}

function normalizeSourceChange(input = {}, now = new Date()) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw capabilityError('invalid_request', '来源变更必须是对象。');
  const sourceId = cleanText(input.sourceId, 160);
  const objectId = cleanText(input.objectId, 400);
  const operation = ['upsert', 'delete', 'acl_update'].includes(input.operation) ? input.operation : '';
  const sourceRevision = cleanText(input.sourceRevision, 200);
  if (!sourceId || !objectId || !operation || !sourceRevision) throw capabilityError('invalid_request', '来源变更缺少 sourceId、objectId、operation 或 sourceRevision。');
  const observedAt = typeof input.observedAt === 'string' && Number.isFinite(Date.parse(input.observedAt)) ? new Date(input.observedAt).toISOString() : new Date(now).toISOString();
  const contentHash = typeof input.contentHash === 'string' && /^[a-f0-9]{64}$/i.test(input.contentHash) ? input.contentHash.toLowerCase() : null;
  const aclRevision = cleanText(input.aclRevision, 200) || null;
  const eventId = cleanText(input.eventId, 200) || stableHash([sourceId, objectId, sourceRevision, operation].join('\0'));
  return { contractVersion: SOURCE_CHANGE_CONTRACT, sourceId, objectId, operation, sourceRevision, contentHash, aclRevision, observedAt, eventId, idempotencyKey: `${sourceId}:${objectId}:${sourceRevision}` };
}

function createSourceAdapterRegistry({ registry = createPlatformCapabilityRegistry(), now = () => new Date() } = {}) {
  const adapters = new Map(registry.sourceIds().map(id => {
    const descriptor = registry.getSource(id);
    const unsupported = method => { throw capabilityError('unsupported', `来源适配器未实现 ${method}。`, { capability: method }); };
    return [id, {
      descriptor: clone(descriptor),
      discoverCapabilities: async () => clone(descriptor),
      listChanges: async () => unsupported('listChanges'),
      getObject: async () => unsupported('getObject'),
      getAcl: async () => unsupported('getAcl'),
      fullScan: async () => unsupported('fullScan'),
      renewAuthorization: async () => unsupported('renewAuthorization'),
      normalizeChange: input => normalizeSourceChange({ ...input, sourceId: input?.sourceId || id }, now()),
    }];
  }));
  return { get: id => adapters.get(cleanText(id, 120)) || null, list: () => [...adapters.values()].map(adapter => clone(adapter.descriptor)) };
}

module.exports = {
  CapabilityError,
  ERROR_CODES,
  PLATFORM_ADAPTER_CONTRACT,
  SOURCE_ADAPTER_CONTRACT,
  SOURCE_CHANGE_CONTRACT,
  createPlatformCapabilityRegistry,
  createSourceAdapterRegistry,
  normalizeSourceChange,
  providerErrorToCapabilityError,
  stableHash,
  stableId,
};
