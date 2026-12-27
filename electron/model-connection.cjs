const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { solModel } = require('./app-server-model-context.cjs');
const { normalizeAutoHandoff } = require('./auto-handoff.cjs');
const { metadataCapability, capabilityIdentity } = require('./model-capabilities.cjs');
const { benchmarkChat, benchmarkApiChannels } = require('./model-chat-benchmark.cjs');
const { probeReasoning, requestConnectionSample } = require('./model-reasoning-probe.cjs');
const { redact } = require('./model-team.cjs');
const { normalizeModelExecution, modelRequestTimeouts, normalizeReliability, validateModelExecution } = require('./model-execution-policy.cjs');
const { MODEL_MODES, modeField, modeForRole, modeRoutingError, modeRouteEnabled, singleModeDirectMode, effectiveModelMode } = require('./model-modes.cjs');

const { apiProtocol } = require('./model-api-channel.cjs');
const { normalizeArchitectureSettings, architectureProfiles } = require('./architecture-routing.cjs');
const { benchmarkArchitectureProfile } = require('./model-task-benchmark.cjs');
const { normalizeRoleProfile, normalizeRoleProfiles, validProjectId } = require('./role-collaboration.cjs');
const connectionProtocol = (config, mode = 'main') => apiProtocol(config[modeField(mode, 'apiProtocol')] || 'chat');
const { normalizeDirectory, normalizeProxyAddress, serviceFor, directoryFields, legacyDirectory } = require('./model-directory.cjs');
const { createFailoverController, isFailoverEligibleFailure } = require('./failover-policy.cjs');
const EFFORTS = ['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const EXTRA_MODES = MODEL_MODES.slice(3).map(mode => mode.id);
const DEFAULT_CONNECTION = {
  ...normalizeModelExecution(), ...normalizeReliability(),
  ...Object.fromEntries(MODEL_MODES.flatMap(mode => [[modeField(mode.id, 'apiProtocol'), 'chat'], [modeField(mode.id, 'credentialMode'), '']])),
  name: '聚合模组 2', note: '', website: 'https://catbee.online', baseUrl: 'https://catbee.online/v1', addresses: ['https://catbee.online/v1'], models: ['grok-4.7'], model: 'grok-4.7', reasoningEffort: '', toolProtocol: 'auto', contextWindowTokens: 0,
  subagentReasoningEffort: '', subagentToolProtocol: '', subagentContextWindowTokens: 0, subagentAllowEdits: false,
  advisorEnabled: false, advisorModel: '', advisorReasoningEffort: '', advisorToolProtocol: '', advisorContextWindowTokens: 0,
  mode4BaseUrl: '', mode4Models: [], mode4Model: '', mode4ReasoningEffort: '', mode4ToolProtocol: '', mode4ContextWindowTokens: 0,
  mode5BaseUrl: '', mode5Models: [], mode5Model: '', mode5ReasoningEffort: '', mode5ToolProtocol: '', mode5ContextWindowTokens: 0,
  mode6BaseUrl: '', mode6Models: [], mode6Model: '', mode6ReasoningEffort: '', mode6ToolProtocol: '', mode6ContextWindowTokens: 0,
};
const clean = (value, limit = 200) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
function modelId(value) { const id = clean(value); if (/[\x00-\x20\x7f]/.test(id)) throw new Error('模型 ID 不能包含空格或控制字符。'); return id; }
function normalizeAddress(value, website = false) {
  let url;
  try { url = new URL(clean(value, 2048)); } catch { throw new Error('请填写完整的 HTTP 或 HTTPS 地址。'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) || url.username || url.password || url.search || url.hash) throw new Error('地址须使用 HTTPS（本机调试可用 HTTP），且不能包含账号、查询参数或片段。');
  if (!website) {
    url.pathname = url.pathname.replace(/\/(?:chat\/completions|responses|messages|models)\/?$/, '').replace(/\/+$/, '') || '/v1';
  }
  return url.href.replace(/\/+$/, '');
}
// Version 1.3.157 assigned the same limit to all six slots. A single
// custom window, or a subsequent explicit save, must win over this migration.
function migrateLegacyContextWindows(config) {
  if (!config || config.contextWindowVersion != null
    || !MODEL_MODES.every(({ id }) => config[modeField(id, 'contextWindowTokens')] === 272_000)) return config;
  const migrated = { ...config, contextWindowVersion: 1 };
  for (const { id } of MODEL_MODES) {
    if (config[modeField(id, 'model')] === solModel) migrated[modeField(id, 'contextWindowTokens')] = 0;
  }
  return migrated;
}

function normalizeConnection(input = DEFAULT_CONNECTION, { requireModel = true } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('模型配置格式无效。');
  const value = { ...DEFAULT_CONNECTION, ...input };
  const multiModelEnabled = input.multiModelEnabled === true;
  const independentFlags = Object.fromEntries(MODEL_MODES.map(mode => [modeField(mode.id, 'independentEnabled'), input[modeField(mode.id, 'independentEnabled')] !== false]));
  const judgeFlags = Object.fromEntries(MODEL_MODES.map(mode => {
    const field = modeField(mode.id, 'judgeEnabled');
    return [field, input[field] === true];
  }));
  const legacyDirect = input.singleModeDirectEnabled === true
    ? MODEL_MODES.find(mode => mode.id === input.singleModeDirectMode)?.id || 'main' : '';
  const routeFlags = Object.fromEntries(MODEL_MODES.map(({ id }) => {
    const field = modeField(id, 'routeEnabled');
    const enabled = legacyDirect ? id === legacyDirect
      : input[field] ?? (id === 'main' || Boolean(modelId(input[modeField(id, 'model')])));
    if (typeof enabled !== 'boolean') throw new Error('路由开关无效。');
    return [field, enabled];
  }));
  if (!Object.values(routeFlags).some(Boolean)) throw new Error('至少启用一个模型路由。');
  const collaborationMode = input.collaborationMode === 'roles' ? 'roles' : 'candidates';
  if (multiModelEnabled && collaborationMode === 'roles' && !routeFlags.routeEnabled) throw new Error('角色委派需要启用主控模型1。');
  const implementationMode = input.implementationMode ?? '';
  if (implementationMode !== '' && (!MODEL_MODES.some(mode => mode.id === implementationMode)
    || !routeFlags[modeField(implementationMode, 'routeEnabled')])) throw new Error('实施模型必须是已启用的模型路由。');
  const name = clean(value.name, 80) || (!routeFlags.routeEnabled ? DEFAULT_CONNECTION.name : '');
  if (!name) throw new Error('请填写服务名称。');
  const baseUrl = normalizeAddress(value.baseUrl || (!routeFlags.routeEnabled ? DEFAULT_CONNECTION.baseUrl : ''));
  const subagentBaseUrl = normalizeAddress(input.subagentBaseUrl || baseUrl);
  const advisorBaseUrl = normalizeAddress(input.advisorBaseUrl || baseUrl);
  const model = modelId(value.model); if (requireModel && routeFlags.routeEnabled && !model) throw new Error('请填写默认模型。');
  if (!EFFORTS.includes(value.reasoningEffort) || !EFFORTS.includes(value.subagentReasoningEffort) || !EFFORTS.includes(value.advisorReasoningEffort)) throw new Error('推理强度无效。');
  if (!['auto', 'native', 'json'].includes(value.toolProtocol)) throw new Error('工具执行通道无效。');
  if (!['', 'auto', 'native', 'json'].includes(value.subagentToolProtocol)) throw new Error('子模型工具执行通道无效。');
  if (!['', 'auto', 'native', 'json'].includes(value.advisorToolProtocol)) throw new Error('模型3任务执行通道无效。');
  const models = [...new Set([...(Array.isArray(value.models) ? value.models : []).slice(0, 500).map(modelId).filter(Boolean), ...(model ? [model] : [])])];
  const subagentModels = [...new Set([...(Array.isArray(input.subagentModels) ? input.subagentModels : subagentBaseUrl === baseUrl ? models : []).slice(0, 500).map(modelId).filter(Boolean)])];
  const subagentModel = modelId(input.subagentModel || (!input.directory && subagentBaseUrl === baseUrl ? model : ''));
  if (subagentModel && !subagentModels.includes(subagentModel)) subagentModels.push(subagentModel);
  const advisorModels = [...new Set([...(Array.isArray(input.advisorModels) ? input.advisorModels : advisorBaseUrl === baseUrl ? models : []).slice(0, 500).map(modelId).filter(Boolean)])];
  const advisorModel = modelId(value.advisorModel);
  if (advisorModel && !advisorModels.includes(advisorModel)) advisorModels.push(advisorModel);
  const addresses = [...new Set([baseUrl, ...(Array.isArray(value.addresses) ? value.addresses : []).slice(0, 19).map((item) => normalizeAddress(item))])];
  const reliability = normalizeReliability(value);
  const retryLimit = reliability.retryLimit;
  const maxOutputTokens = Number.isSafeInteger(value.maxOutputTokens) && value.maxOutputTokens >= 128 ? value.maxOutputTokens : 0;
  const contextWindowTokens = Number.isSafeInteger(value.contextWindowTokens) && value.contextWindowTokens > 0 ? value.contextWindowTokens : 0;
  const subagentContextWindowTokens = Number.isSafeInteger(value.subagentContextWindowTokens) && value.subagentContextWindowTokens > 0 ? value.subagentContextWindowTokens : 0;
  const advisorContextWindowTokens = Number.isSafeInteger(value.advisorContextWindowTokens) && value.advisorContextWindowTokens > 0 ? value.advisorContextWindowTokens : 0;
  const extraChannels = {};
  for (const mode of EXTRA_MODES) {
    const baseUrlField = modeField(mode, 'baseUrl'), modelsField = modeField(mode, 'models'), modelField = modeField(mode, 'model');
    const effortField = modeField(mode, 'reasoningEffort'), protocolField = modeField(mode, 'toolProtocol'), contextField = modeField(mode, 'contextWindowTokens');
    const channelBaseUrl = normalizeAddress(input[baseUrlField] || baseUrl);
    const selectedModel = modelId(input[modelField]);
    const channelModels = [...new Set([...(Array.isArray(input[modelsField]) ? input[modelsField] : channelBaseUrl === baseUrl ? models : []).slice(0, 500).map(modelId).filter(Boolean), ...(selectedModel ? [selectedModel] : [])])];
    if (!EFFORTS.includes(input[effortField] ?? '') || !['', 'auto', 'native', 'json'].includes(input[protocolField] ?? '')) throw new Error('扩展模型的推理强度或工具通道无效。');
    extraChannels[baseUrlField] = channelBaseUrl;
    extraChannels[modelsField] = channelModels;
    extraChannels[modelField] = selectedModel;
    extraChannels[effortField] = input[effortField] || '';
    extraChannels[protocolField] = input[protocolField] || '';
    extraChannels[contextField] = Number.isSafeInteger(input[contextField]) && input[contextField] > 0 ? input[contextField] : 0;
  }
  const channelOptions = {};
  for (const mode of MODEL_MODES) {
    const source = input.directory ? '' : input[modeField(mode.id, 'credentialMode')] ?? '';
    if (typeof source !== 'string' || source && !MODEL_MODES.some(item => item.id === source)) throw new Error('凭据来源无效。');
    const address = id => id === 'main' ? baseUrl : id === 'subagent' ? subagentBaseUrl : id === 'advisor' ? advisorBaseUrl : extraChannels[modeField(id, 'baseUrl')];
    if (source && address(source) !== address(mode.id)) throw new Error('共享凭据要求完全相同的服务根地址；不同地址须填写独立凭据。');
    channelOptions[modeField(mode.id, 'apiProtocol')] = connectionProtocol(value, mode.id);
    channelOptions[modeField(mode.id, 'credentialMode')] = source === mode.id ? '' : source;
  }
  const config = { ...channelOptions, ...normalizeAutoHandoff(value), ...normalizeModelExecution(input), ...reliability, ...extraChannels, ...independentFlags, ...judgeFlags, ...routeFlags, multiModelEnabled, implementationMode, independentPreferenceVersion: 1, retryLimit, maxOutputTokens, contextWindowTokens, subagentContextWindowTokens, advisorContextWindowTokens, reportUsage: value.reportUsage === true, imageModel: modelId(value.imageModel), name, note: clean(value.note, 500), website: value.website ? normalizeAddress(value.website, true) : '', baseUrl, addresses, models, model, reasoningEffort: value.reasoningEffort, toolProtocol: value.toolProtocol, subagentBaseUrl, subagentModels, subagentModel, subagentReasoningEffort: value.subagentReasoningEffort, subagentToolProtocol: value.subagentToolProtocol, subagentAllowEdits: true, advisorEnabled: value.advisorEnabled === true, advisorBaseUrl, advisorModels, advisorModel, advisorReasoningEffort: value.advisorReasoningEffort, advisorToolProtocol: value.advisorToolProtocol };
  if (input.directory) {
    config.directory = normalizeDirectory(input.directory, normalizeAddress, modelId);
    directoryFields(config.directory, config, []);
  }
  return { ...config, contextWindowVersion: 1, collaborationMode, ...normalizeArchitectureSettings(input, config) };
}
function requestTiming(metrics) {
  return Object.fromEntries(['responseHeadersMs', 'firstVisibleTextMs', 'durationMs'].filter(key => Number.isFinite(metrics?.[key])).map(key => [key, metrics[key]]));
}
async function runAppServerSample(run, { endpoint, apiKey, apiProtocol, model, effort, prompt, signal, fetchImpl, maxOutputTokens, inspectReasoning, proxyUrl, proxyId }) {
  let metrics;
  const { text } = await run({ connection: { endpoint, apiKey, apiProtocol, model, temperature: null, maxOutputTokens, inspectReasoning,
    ...(effort ? { reasoning_effort: effort } : {}), ...(proxyUrl ? { proxyUrl, serviceId: proxyId } : {}) },
    messages: [{ role: 'user', content: prompt }], signal, fetchImpl, maxRounds: 1,
    emit: event => { if (event.type === 'request-metrics') metrics = event; } });
  return { text, metrics };
}

function createModelConnection(file, { encryption, legacyKey, fetchImpl = fetch, blankOnMissing = false, capabilities, runConnectionTask }) {
  const runSample = runConnectionTask && (options => runAppServerSample(runConnectionTask, options));
  let state; let readError = ''; let queue = Promise.resolve();
  const roleFile = file + '.roles.json';
  let roleProfiles, roleProfilesRevision = 0, roleReadError = '', roleLoading;
  const readRoleProfiles = () => roleLoading ||= (async () => {
    try {
      const saved = JSON.parse(await fs.readFile(roleFile, 'utf8'));
      if (!Number.isSafeInteger(saved.revision) || saved.revision < 0) throw Error('Invalid role revision');
      roleProfiles = normalizeRoleProfiles(saved.profiles);
      roleProfilesRevision = saved.revision;
    } catch (error) {
      if (error.code !== 'ENOENT') roleReadError = '协作默认无法读取，原配置已保留。';
      roleProfiles = normalizeRoleProfiles();
    }
  })();
  let benchmarkRunning = false, architectureBenchmarkRunning = false;
  const verificationSecret = crypto.randomBytes(32);
  const directoryVerifications = new Map();
  const verificationDigest = value => crypto.createHmac('sha256', verificationSecret).update(value).digest('hex');
  const invalidateServiceVerifications = serviceId => {
    for (const [token, entry] of directoryVerifications) if (entry.serviceId === serviceId) directoryVerifications.delete(token);
  }
  let pendingComparison;
  const ensure = async () => {
    if (state) return readRoleProfiles();
    try {
      const saved = JSON.parse(await fs.readFile(file, 'utf8'));
      const savedConfig = migrateLegacyContextWindows(saved.config);
      if (savedConfig?.retryLimit === 6 && !Object.hasOwn(savedConfig, 'autoReconnect')) savedConfig.retryLimit = 5;
      state = { serviceKeys: saved.serviceKeys, revision: saved.revision, config: normalizeConnection(savedConfig), architectureBenchmark: saved.architectureBenchmark, encryptedKey: clean(saved.encryptedKey, 32000), keyOrigin: saved.keyOrigin || '', encryptedSubagentKey: clean(saved.encryptedSubagentKey, 32000), subagentKeyOrigin: saved.subagentKeyOrigin || '', encryptedAdvisorKey: clean(saved.encryptedAdvisorKey, 32000), advisorKeyOrigin: saved.advisorKeyOrigin || '', channelCredentials: Object.fromEntries(EXTRA_MODES.map(mode => [mode, { encryptedKey: clean(saved.channelCredentials?.[mode]?.encryptedKey, 32000), keyOrigin: saved.channelCredentials?.[mode]?.keyOrigin || '', baseUrl: saved.channelCredentials?.[mode]?.baseUrl || '' }])) };
    } catch (error) {
      if (error.code !== 'ENOENT') readError = '模型配置无法读取；原文件已保留，请修正后重启程序。';
      const defaults = normalizeConnection();
      // Migrated settings can exist before a connection file. A preset without a key must not occupy a route.
      const blank = blankOnMissing || (!legacyKey && error.code === 'ENOENT');
      const config = blank ? { ...defaults, name: '', website: '', baseUrl: '', addresses: [], models: [], model: '', subagentBaseUrl: '', subagentModels: [], subagentModel: '', reasoningEffort: '', subagentReasoningEffort: '', subagentToolProtocol: '', advisorToolProtocol: '' } : defaults;
      if (blank) {
        for (const { id } of MODEL_MODES) {
          config[modeField(id, 'baseUrl')] = '';
          config[modeField(id, 'models')] = [];
          config[modeField(id, 'routeEnabled')] = id === 'main';
        }
      }
      state = { config, encryptedKey: '', keyOrigin: '', encryptedSubagentKey: '', subagentKeyOrigin: '', encryptedAdvisorKey: '', advisorKeyOrigin: '', channelCredentials: Object.fromEntries(EXTRA_MODES.map(mode => [mode, { encryptedKey: '', keyOrigin: '', baseUrl: '' }])) };
    }
    await readRoleProfiles();
  };
  const origin = (config) => config.baseUrl ? new URL(config.baseUrl).origin : '';
  const hasMainKey = (config) => (state.encryptedKey && state.keyOrigin === origin(config)) || (!state.encryptedKey && origin(config) === 'https://catbee.online' && Boolean(legacyKey));
  const hasStoredSubagentKey = (config) => state.encryptedSubagentKey && state.subagentKeyOrigin === origin({ baseUrl: config.subagentBaseUrl }) && state.config.subagentBaseUrl === config.subagentBaseUrl;
  const hasSubagentKey = (config) => hasStoredSubagentKey(config) || (config.subagentBaseUrl === config.baseUrl && hasMainKey(config));
  const hasStoredAdvisorKey = (config) => state.encryptedAdvisorKey && state.advisorKeyOrigin === config.advisorBaseUrl;
  const hasAdvisorKey = (config) => hasStoredAdvisorKey(config) || (config.advisorBaseUrl === config.baseUrl && hasMainKey(config));
  const hasStoredChannelKey = (config, mode) => { const credential = state.channelCredentials?.[mode]; return Boolean(credential?.encryptedKey && credential.baseUrl === config[modeField(mode, 'baseUrl')]); };
  const hasChannelKey = (config, mode) => hasStoredChannelKey(config, mode) || (config[modeField(mode, 'baseUrl')] === config.baseUrl && hasMainKey(config));
  const selectedSource = (config, mode) => config[modeField(mode, 'credentialMode')] || '';
  const hasOwnKey = (config, mode) => mode === 'main' ? hasMainKey(config) : mode === 'subagent' ? hasStoredSubagentKey(config) : mode === 'advisor' ? hasStoredAdvisorKey(config) : hasStoredChannelKey(config, mode);
  const sharedCredentialState = config => Object.fromEntries(MODEL_MODES.flatMap(mode => {
    const source = selectedSource(config, mode.id);
    if (!source) return [];
    const present = Boolean(hasOwnKey(config, source));
    const hasField = mode.id === 'main' ? 'hasCredential' : mode.id === 'subagent' ? 'hasSubagentCredential' : mode.id === 'advisor' ? 'hasAdvisorCredential' : 'has' + mode.id[0].toUpperCase() + mode.id.slice(1) + 'Credential';
    return [[hasField, present], [mode.id === 'main' ? 'credentialSource' : mode.id + 'CredentialSource', present ? '使用' + MODEL_MODES.find(item => item.id === source).label + '已保存凭据' : '所选来源未保存独立凭据']];
  }));
  // Legacy slots are read in place until the user explicitly saves the directory.
  const vaultEntry = (service) => {
    const saved = state.serviceKeys?.[service.id];
    if (saved) return saved.baseUrl === service.baseUrl ? saved : null;
    if (state.config.directory || !service.id.startsWith('legacy-')) return null;
    const mode = service.id.slice(7);
    if (state.config[modeField(mode, 'baseUrl')] !== service.baseUrl || !hasOwnKey(state.config, mode)) return null;
    const encryptedKey = mode === 'main' ? state.encryptedKey : mode === 'subagent' ? state.encryptedSubagentKey
      : mode === 'advisor' ? state.encryptedAdvisorKey : state.channelCredentials[mode]?.encryptedKey;
    return { baseUrl: service.baseUrl, encryptedKey, legacy: !encryptedKey && mode === 'main', revision: 'original' };
  };
  const serviceKey = async (service, supplied) => {
    if (supplied?.trim()) {
      if (supplied.length > 8192 || /[\r\n]/.test(supplied)) throw Error('API Key 格式无效。');
      return supplied.trim();
    }
    const entry = vaultEntry(service);
    if (entry?.legacy && legacyKey && service.id === 'legacy-main') return legacyKey();
    if (!entry?.encryptedKey) throw Error('请为此服务地址填写独立密钥。');
    if (!encryption.isEncryptionAvailable()) throw Error('当前 Windows 用户的凭据加密不可用。');
    try { return encryption.decryptString(Buffer.from(entry.encryptedKey, 'base64')); }
    catch { throw Error('当前 Windows 用户无法解密密钥，请重新填写。'); }
  };
  function directoryState(config) {
    if (!config.directory) return {};
    const services = config.directory.services.filter(item => vaultEntry(item));
    const fields = directoryFields(config.directory, config, services.map(item => item.id));
    return { ...fields, serviceRevisions: Object.fromEntries(services.map(item => [item.id, vaultEntry(item).revision])) };
  }
  const verificationIdentity = (service, config, profile, key) => JSON.stringify([
    service.id, service.baseUrl, service.proxyUrl || '', profile, connectionProtocol(config, profile), verificationDigest(key),
  ]);
  function verifyService(service, config, profile, key, model, trialModel) {
    const token = crypto.randomUUID();
    invalidateServiceVerifications(service.id);
    directoryVerifications.set(token, { serviceId: service.id, profile, model, trialModel,
      identity: verificationIdentity(service, config, profile, key.trim()) });
    return token;
  }
  async function saveDirectory(config, input) {
    const { directory } = config;
    const serviceKeys = {};
    for (const item of directory.services) {
      const nextKey = input.serviceKeys?.[item.id];
      const original = vaultEntry(item);
      if (nextKey?.trim() || original?.legacy) {
        const key = await serviceKey(item, nextKey);
        if (nextKey?.trim() && (original?.encryptedKey || original?.legacy || input.serviceVerificationTokens?.[item.id])) {
          const token = input.serviceVerificationTokens?.[item.id];
          const verification = directoryVerifications.get(token);
          const profile = verification?.profile;
          if (verification?.serviceId !== item.id
            || !MODEL_MODES.some(mode => mode.id === profile && directory.bindings[profile] === item.id)
            || (verification.model && (verification.model !== config[modeField(profile, 'model')]
              || verification.trialModel !== (modelId(input.trialModel) || verification.model)
              || !config[modeField(profile, 'models')].includes(verification.trialModel)))
            || verification.identity !== verificationIdentity(item, config, profile, key)) {
            if (token) directoryVerifications.delete(token);
            throw Error('替换密钥尚未通过当前服务与协议的验证，请重新验证后保存。');
          }
          directoryVerifications.delete(token);
        }
        if (!encryption.isEncryptionAvailable()) throw Error('Windows 凭据加密不可用。');
        serviceKeys[item.id] = { baseUrl: item.baseUrl, encryptedKey: encryption.encryptString(key).toString('base64'), revision: crypto.randomUUID() };
      } else if (original) serviceKeys[item.id] = original;
    }
    if (directory.imageService && config.imageModel && !serviceKeys[directory.imageService]) throw Error('请为图像服务填写密钥。');
    if (Object.values(directory.routes).some(id => !modeRouteEnabled(config, id))) throw Error('请修改指向已停用模型的用途。');
    if (!modeRouteEnabled(config, directory.defaultMode)) throw Error('请先选择一个已启用的默认模型。');
    for (const { id, label } of MODEL_MODES) {
      if (!modeRouteEnabled(config, id) && !(id === 'advisor' && config.advisorEnabled)) continue;
      if (!config[modeField(id, 'model')]) throw Error(label + '尚未选择模型。');
      if (!serviceKeys[directory.bindings[id]]) throw Error(label + '对应的服务需要配置密钥。');
    }
    // Project the active credentials into the legacy slot layout for the previous desktop build.
    const assigned = id => serviceKeys[directory.bindings[id]]?.encryptedKey || '';
    const channelCredentials = Object.fromEntries(EXTRA_MODES.map(id => [id, { baseUrl: config[modeField(id, 'baseUrl')], encryptedKey: assigned(id) }]));
    return persistState({ config, serviceKeys, architectureBenchmark: state.architectureBenchmark,
      encryptedKey: assigned('main'), keyOrigin: origin(config),
      encryptedSubagentKey: assigned('subagent'), subagentKeyOrigin: origin({ baseUrl: config.subagentBaseUrl }),
      encryptedAdvisorKey: assigned('advisor'), advisorKeyOrigin: config.advisorBaseUrl, channelCredentials });
  }
  const comparisonKey = (config, profile) => {
    const fields = ['baseUrl', 'apiProtocol', 'toolProtocol', 'reasoningEffort', 'contextWindowTokens', 'credentialMode'];
    const service = config.directory && serviceFor(config.directory, profile.mode);
    return crypto.createHash('sha256').update(JSON.stringify([profile, fields.map(field => config[modeField(profile.mode, field)]),
      config.toolProtocol, state.encryptedKey, state.encryptedSubagentKey, state.encryptedAdvisorKey, state.channelCredentials,
      ...(service ? [service.id, vaultEntry(service)?.revision] : []), ...(service?.proxyUrl ? ['proxy', service.proxyUrl] : [])])).digest('hex');
  };
  const architectureComparison = () => {
    const saved = state.architectureBenchmark;
    if (saved?.version !== 1 || !Array.isArray(saved.entries)) return null;
    const profiles = architectureProfiles(state.config, { requireCredential: false });
    const entries = profiles.flatMap(profile => {
      const result = saved.entries.find(item => item?.mode === profile.mode && item.signature === comparisonKey(state.config, profile));
      // Version 1 records from before the general/office samples remain valid.
      // The core code/text/tool fields are required; newer task metrics are optional.
      if (!result || !result.tools || !result.code || !result.text) return [];
      const { signature, ...entry } = result;
      return [entry];
    });
    return entries.length ? { version: saved.version, finishedAt: saved.finishedAt, entries } : null;
  };
  const verifiedVision = new Map();
  const visionProfile = (config, mode, model) => ({ mode, model,
    type: config.modelArchitectures?.[mode]?.type || 'current' });
  function visionModels() {
    return Object.fromEntries(architectureProfiles(state.config, { requireCredential: false }).flatMap(profile =>
      verifiedVision.get(profile.mode) === comparisonKey(state.config, visionProfile(state.config, profile.mode, profile.model))
        ? [[profile.mode, profile.model]] : []));
  }
  const publicState = () => ({ ...state.config, visionModels: visionModels(), roleProfiles: normalizeRoleProfiles(roleProfiles), roleProfilesRevision, roleProfileError: roleReadError,
    architectureBenchmark: architectureComparison(), ...Object.fromEntries(EXTRA_MODES.map(mode => [
    ['has' + mode[0].toUpperCase() + mode.slice(1) + 'Credential', Boolean(hasChannelKey(state.config, mode))],
    [mode + 'CredentialSource', hasStoredChannelKey(state.config, mode) ? 'Windows 加密凭据' : hasChannelKey(state.config, mode) ? '跟随模型1凭据' : ''],
  ]).flat()), reasoningCapabilities: capabilities?.snapshot() || {}, hasCredential: Boolean(hasMainKey(state.config)), hasSubagentCredential: Boolean(hasSubagentKey(state.config)), subagentCredentialSource: hasStoredSubagentKey(state.config) ? 'Windows 加密凭据' : hasSubagentKey(state.config) ? '跟随主模型凭据' : '', hasAdvisorCredential: Boolean(hasAdvisorKey(state.config)), advisorCredentialSource: hasStoredAdvisorKey(state.config) ? 'Windows 加密凭据' : hasAdvisorKey(state.config) ? '跟随主模型凭据' : '', credentialSource: state.encryptedKey ? 'Windows 加密凭据' : hasMainKey(state.config) ? '原有 DPAPI 凭据' : '', availableCredentialModes: MODEL_MODES.filter(mode => hasOwnKey(state.config, mode.id)).map(mode => mode.id), ...sharedCredentialState(state.config), ...directoryState(state.config), revision: state.revision || 0, error: readError });
  const keyFor = async (config, supplied, profile = 'main', direct = false) => {
    if (config.directory) {
      const service = serviceFor(config.directory, profile);
      if (service.baseUrl !== config[modeField(profile, 'baseUrl')]) throw Error('服务地址已变化，请重新选择连接。');
      return serviceKey(service, supplied);
    }
    const source = !direct && selectedSource(config, profile);
    if (source) {
      if (typeof supplied === 'string' && supplied.trim()) throw new Error('当前使用其他模式的已保存凭据，请先切回独立凭据再填写 API Key。');
      if (config[modeField(source, 'baseUrl')] !== config[modeField(profile, 'baseUrl')] || !hasOwnKey(config, source)) throw new Error('所选凭据来源缺少同地址的已保存独立凭据。');
      return keyFor(config, undefined, source, true);
    }
    if (typeof supplied === 'string' && supplied.trim()) { if (supplied.length > 8192 || /[\r\n]/.test(supplied)) throw new Error('API Key 格式无效。'); return supplied.trim(); }
    if (profile === 'advisor') {
      if (hasStoredAdvisorKey(config)) {
        if (!encryption.isEncryptionAvailable()) throw new Error('当前 Windows 用户的顾问凭据加密不可用。');
        try { return encryption.decryptString(Buffer.from(state.encryptedAdvisorKey, 'base64')); } catch { throw new Error('当前 Windows 用户无法解密顾问 API Key，请重新填写。'); }
      }
      if (config.advisorBaseUrl === config.baseUrl) return keyFor(config, undefined, 'main');
      throw new Error('请为顾问服务地址填写独立密钥（独立 API Key）。');
    }
    if (profile === 'subagent') {
      const childOrigin = origin({ baseUrl: config.subagentBaseUrl });
      if (hasStoredSubagentKey(config)) {
        if (!encryption.isEncryptionAvailable()) throw new Error('当前 Windows 用户的子模型凭据加密不可用。');
        try { return encryption.decryptString(Buffer.from(state.encryptedSubagentKey, 'base64')); } catch { throw new Error('当前 Windows 用户无法解密子模型 API Key，请重新填写。'); }
      }
      if (config.subagentBaseUrl === config.baseUrl) return keyFor(config, undefined, 'main');
      throw new Error('请为子模型服务地址填写独立密钥（独立 API Key）。');
    }
    if (EXTRA_MODES.includes(profile)) {
      const channelUrl = config[modeField(profile, 'baseUrl')];
      const credential = state.channelCredentials?.[profile];
      if (credential?.encryptedKey && credential.baseUrl === channelUrl) {
        if (!encryption.isEncryptionAvailable()) throw new Error('当前 Windows 用户的扩展模型凭据加密不可用。');
        try { return encryption.decryptString(Buffer.from(credential.encryptedKey, 'base64')); } catch { throw new Error('当前 Windows 用户无法解密扩展模型 API Key，请重新填写。'); }
      }
      if (channelUrl === config.baseUrl) return keyFor(config, undefined, 'main');
      throw new Error('请为当前模型通道的服务地址填写独立密钥（独立 API Key）。');
    }
    if (state.encryptedKey && state.keyOrigin === origin(config)) {
      if (!encryption.isEncryptionAvailable()) throw new Error('当前 Windows 用户的凭据加密不可用。');
      try { return encryption.decryptString(Buffer.from(state.encryptedKey, 'base64')); } catch { throw new Error('当前 Windows 用户无法解密 API Key，请重新填写。'); }
    }
    if (!state.encryptedKey && origin(config) === 'https://catbee.online' && legacyKey) return legacyKey();
    throw new Error('请为当前服务地址填写 API Key；更换服务主机不会自动转发旧密钥。');
  };
  function modeCapabilities(config, mode, supplied) {
    if (!config.directory || !capabilities) return capabilities;
    const service = serviceFor(config.directory, mode);
    const revision = !supplied?.trim() && vaultEntry(service)?.revision;
    if (!revision) return undefined;
    const identity = model => capabilityIdentity(config, mode, revision, model);
    return {
      get: (endpoint, model) => capabilities.get(endpoint, identity(model)),
      record: (endpoint, model, result) => capabilities.record(endpoint, identity(model), result),
      flush: () => capabilities.flush(),
    };
  }
  const list = async (config, supplied, credentialConfig = config, profile = 'main') => {
    if (readError) throw new Error(readError);
    let key = await keyFor(credentialConfig, supplied, profile); const started = Date.now();
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const pending = fetchImpl(config.baseUrl + '/models', { ...(config.proxyUrl ? { proxyUrl: config.proxyUrl, proxyId: config.proxyId } : {}), headers: connectionProtocol(credentialConfig, profile) === 'anthropic' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : { authorization: 'Bearer ' + key }, signal: controller.signal, redirect: 'error' }); key = null;
      const response = await pending; if (!response.ok) throw new Error(`模型列表请求失败（HTTP ${response.status}）。`);
      if (!response.body) throw new Error('模型列表响应为空。');
      const reader = response.body.getReader(); const parts = []; let size = 0;
      try { while (true) { const { value, done } = await reader.read(); if (done) break; size += value.byteLength; if (size > 2 * 1024 * 1024) throw new Error('模型列表超过 2 MB，请改用手动添加。'); parts.push(Buffer.from(value)); } } finally { await reader.cancel().catch(() => {}); }
      let body; try { body = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw new Error('服务未返回有效的 JSON 模型列表。'); }
      if (!Array.isArray(body.data)) throw new Error('服务未返回 OpenAI 兼容模型列表，可手动添加模型。');
      for (const item of body.data) { const support = metadataCapability(item); if (support && item?.id) modeCapabilities(credentialConfig, profile, supplied)?.record(config.baseUrl, modelId(item.id), support); }
      const models = [...new Set(body.data.slice(0, 500).map((item) => modelId(item?.id)).filter(Boolean))].sort();
      if (!models.length) throw new Error('服务返回的模型列表为空，可手动添加模型。');
      return { models, latencyMs: Date.now() - started, address: config.baseUrl };
    } catch (error) {
      if (controller.signal.aborted) throw new Error('连接超时（15 秒），请检查地址后重试。');
      if (error instanceof TypeError) throw new Error('无法连接模型服务，请检查地址、网络或重定向配置。');
      throw error;
    } finally { key = null; clearTimeout(timer); }
  };
  const persistState = async next => {
    next.revision = (state.revision || 0) + 1;
    const temporary = file + '.' + crypto.randomUUID() + '.tmp';
    await fs.mkdir(path.dirname(file), { recursive: true });
    try {
      await fs.writeFile(temporary, JSON.stringify(next, null, 2), { flag: 'wx' });
      await fs.rename(temporary, file);
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
    state = next;
    return publicState();
  };
  function connectionOptions(config, id, requestedModel) {
    if (!config.directory) {
      const sameAddress = config[modeField(id, 'baseUrl')] === config.baseUrl;
      const owner = selectedSource(config, id) || (id !== 'main' && sameAddress && !hasOwnKey(config, id) ? 'main' : id);
      return { reliability: { ...normalizeModelExecution(config), ...normalizeReliability(config) }, serviceId: 'legacy-' + owner, configRevision: state.revision || 0 };
    }
    const service = config.directory.services.find(item => item.id === config.directory.bindings[id]);
    const imageService = config.directory.services.find(item => item.id === config.directory.imageService);
    const pref = config.directory.preferences[id];
    const pricing = requestedModel && requestedModel === config[modeField(id, 'model')]
      && Number.isFinite(pref?.inputRate) && Number.isFinite(pref?.outputRate) ? {
        inputRate: pref.inputRate, outputRate: pref.outputRate, cacheReadRate: pref.cacheReadRate, cacheWriteRate: pref.cacheWriteRate,
      } : null;
    return { reliability: { ...normalizeModelExecution(config), ...normalizeReliability(config) }, capabilities: modeCapabilities(config, id), serviceId: service?.id, compactThreshold: pref?.threshold,
      ...(pricing && { pricing }),
      configRevision: state.revision || 0,
      ...(service && { accountBinding: crypto.createHash('sha256').update(JSON.stringify([
        service.id, service.baseUrl, service.proxyUrl || '', vaultEntry(service)?.revision, connectionProtocol(config, id),
      ])).digest('hex') }),
      ...(service?.proxyUrl ? { proxyUrl: service.proxyUrl } : {}),
      ...(imageService && config.imageModel ? { imageEndpoint: imageService.baseUrl + '/images/generations', imageServiceId: imageService.id,
        ...(imageService.proxyUrl ? { imageProxyUrl: imageService.proxyUrl } : {}) } : {}),
      ...(imageService && config.imageModel ? { imageCredential: () => serviceKey(imageService) } : {}) };
  }
  const failoverControllers = new Map();

  const attachFailover = (connection, config, role, model) => {
    if (!connection.serviceId || !config.directory || config.failoverEnabled !== true || config.directory.failover?.enabled !== true) return connection;
    const policy = config.directory.failover;
    const controllerKey = [config.revision || state.revision || 0, role, model].join(':');
    const controller = failoverControllers.get(controllerKey) || createFailoverController(policy);
    failoverControllers.set(controllerKey, controller);
    const candidates = config.directory.services.filter(item => item.id !== connection.serviceId
      && policy.order.includes(item.id) && item.models.includes(model)
      && (!item.apiProtocol || item.apiProtocol === connection.apiProtocol));
    const bind = (target, backup = false) => {
      const serviceId = target.serviceId;
      target.beginFailoverAttempt = () => controller.begin(serviceId, { backup });
      target.onFailover = async ({ failure, signal } = {}) => {
        if (signal?.aborted || !isFailoverEligibleFailure(failure)) return null;
        const candidate = controller.next(serviceId, candidates);
        if (!candidate) return null;
        const apiKey = await serviceKey(candidate);
        return bind(withAccountBinding({ ...target, serviceId: candidate.id,
          endpoint: candidate.baseUrl + '/chat/completions', apiKey,
          proxyUrl: candidate.proxyUrl || '',
          accountBinding: crypto.createHash('sha256').update(JSON.stringify([
            candidate.id, candidate.baseUrl, candidate.proxyUrl || '', vaultEntry(candidate)?.revision, target.apiProtocol,
          ])).digest('hex'),
        }), true);
      };
      return target;
    };
    return bind(connection);
  };
  const withAccountBinding = target => {
    if (!target.accountBinding) target.accountBinding = crypto.createHash('sha256').update(JSON.stringify([
      target.serviceId, target.endpoint, target.apiProtocol, target.apiKey,
    ])).digest('hex');
    return target;
  };
  const service = {
    async get() { await ensure(); return publicState(); },
    async readServiceKey(input = {}) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('连接引用无效，请重新载入后再操作。');
      await ensure();
      await queue;
      if (readError) throw Error(readError);
      const directory = state.config.directory || legacyDirectory(state.config);
      const target = directory.services.find(item => item.id === input.serviceId);
      const entry = target && vaultEntry(target);
      if (!target || target.baseUrl !== input.baseUrl || !entry?.revision
        || entry.revision !== input.keyRevision || input.revision !== (state.revision || 0)) {
        throw Error('连接或密钥已变化，请重新载入后再操作。');
      }
      return serviceKey(target);
    },
    saveRoleProfile({ projectId = '', profile, revision } = {}) {
      const operation = queue.then(async () => {
        await ensure();
        if (roleReadError) throw Error(roleReadError);
        if (revision !== roleProfilesRevision) throw Error('协作默认已更新，请重新载入后再保存。');
        if (projectId !== '' && !validProjectId(projectId)) throw Error('协作配置的项目无效。');
        const value = profile === null ? null : normalizeRoleProfile(profile);
        if (profile !== null && !value) throw Error('协作角色或模型数量无效。');
        const profiles = normalizeRoleProfiles(roleProfiles);
        if (!projectId) profiles.global = value;
        else if (!value) delete profiles.projects[projectId];
        else {
          if (!Object.hasOwn(profiles.projects, projectId) && Object.keys(profiles.projects).length >= 300) throw Error('已达到项目协作配置上限。');
          profiles.projects[projectId] = value;
        }
        const temporary = roleFile + '.' + crypto.randomUUID() + '.tmp';
        await fs.mkdir(path.dirname(roleFile), { recursive: true });
        try {
          await fs.writeFile(temporary, JSON.stringify({ revision: revision + 1, profiles }, null, 2), { flag: 'wx' });
          await fs.rename(temporary, roleFile);
        } catch (error) { await fs.rm(temporary, { force: true }).catch(() => {}); throw error; }
        roleProfiles = profiles;
        roleProfilesRevision = revision + 1;
        return publicState();
      });
      queue = operation.catch(() => {});
      return operation;
    },
    applyComparison(id) {
      const operation = queue.then(async () => {
        if (!pendingComparison || pendingComparison.id !== id || pendingComparison.snapshot !== state) throw Error('配置已变化，请重新对比。');
        const result = await persistState({ ...state, architectureBenchmark: pendingComparison.result });
        pendingComparison = null;
        return result;
      });
      queue = operation.catch(() => {});
      return operation;
    },
    async benchmarkArchitecture({ authorize, signal, previewOnly, modes } = {}) {
      if (!runConnectionTask) throw new Error('当前程序没有可用的 App Server 任务入口。');
      if (architectureBenchmarkRunning) throw new Error('任务对比已在进行。');
      architectureBenchmarkRunning = true;
      try {
        await ensure();
        if (readError) throw new Error(readError);
        const snapshot = state;
        const profiles = architectureProfiles(publicState()).filter(item => !Array.isArray(modes) || modes.includes(item.mode));
        if (profiles.length < 2) throw new Error('请先保存至少两个已启用且有凭据的模型路线。');
        const entries = [];
        for (const profile of profiles) {
          signal?.throwIfAborted();
          if (state !== snapshot) throw new Error('模型配置已变化，请用已保存的配置重新对比。');
          const connection = await service.request(undefined, undefined, profile.model, profile.mode);
          try {
            await authorize?.(connection.endpoint);
            if (state !== snapshot) throw new Error('模型配置已变化，请用已保存的配置重新对比。');
            const result = await benchmarkArchitectureProfile(runConnectionTask, profile, connection, { signal });
            entries.push({ ...result, signature: comparisonKey(snapshot.config, profile) });
          } finally { connection.apiKey = null; }
        }
        const operation = queue.then(async () => {
          signal?.throwIfAborted();
          if (state !== snapshot) throw new Error('模型配置已变化，请用已保存的配置重新对比。');
          const result = { version: 1, finishedAt: new Date().toISOString(), entries };
          if (previewOnly) {
            pendingComparison = { id: crypto.randomUUID(), snapshot, result };
            return { id: pendingComparison.id, entries: entries.map(({ signature, ...entry }) => entry) };
          }
          return persistState({ ...state, architectureBenchmark: result });
        });
        queue = operation.catch(() => {});
        return await operation;
      } finally { architectureBenchmarkRunning = false; }
    },
    async benchmark(input) {
      if (benchmarkRunning) throw new Error('已有聊天测速正在进行。');
      benchmarkRunning = true;
      try {
        await ensure();
        if (readError) throw new Error(readError);
        const address = normalizeAddress(input.address);
        const draftAddress = typeof input.baseUrl === 'string' && input.baseUrl.trim() ? normalizeAddress(input.baseUrl) : '';
        const model = modelId(input.model);
        const effort = input.reasoningEffort ?? '';
        if (!model) throw new Error('请先选择模型1。');
        if (!EFFORTS.includes(effort)) throw new Error('推理强度无效。');
        if (input.modelChannel) {
          const mode = input.modelChannel;
          if (state.config[modeField(mode, 'baseUrl')] !== address || state.config[modeField(mode, 'model')] !== model) throw Error('请先保存当前服务连接。');
          const apiKey = await keyFor(state.config, undefined, mode);
          const connection = connectionOptions(state.config, mode);
          return await benchmarkChat({ address, apiKey, apiProtocol: connectionProtocol(state.config, mode), model, effort, fetchImpl, runSample,
            proxyUrl: connection.proxyUrl, proxyId: connection.serviceId });
        }
        const benchmarkConfig = normalizeConnection({ ...state.config, baseUrl: address, apiProtocol: input.apiProtocol ?? state.config.apiProtocol }, { requireModel: false });
        const apiKey = await keyFor(benchmarkConfig, address === draftAddress ? input.apiKey : undefined, 'main');
        return await benchmarkChat({ address, apiKey, apiProtocol: connectionProtocol(benchmarkConfig, 'main'), model, effort, fetchImpl, runSample });
      } finally {
        benchmarkRunning = false;
      }
    },
    async benchmarkChannels(input) {
      if (benchmarkRunning) throw new Error('已有聊天测速正在进行。');
      benchmarkRunning = true;
      let apiKey = '';
      try {
        await ensure();
        if (readError) throw new Error(readError);
        const address = normalizeAddress(input?.address);
        const model = modelId(input?.model);
        const effort = input?.reasoningEffort ?? '';
        if (!model) throw new Error('请先选择模型1。');
        if (!EFFORTS.includes(effort)) throw new Error('推理强度无效。');
        const config = state.config;
        const mode = input.previewOnly && input.modelChannel || 'main';
        if (address !== normalizeAddress(config[modeField(mode, 'baseUrl')]) || model !== config[modeField(mode, 'model')] || effort !== config[modeField(mode, 'reasoningEffort')]) {
          throw new Error('请先保存当前服务地址、模型和推理强度，再对比协议。');
        }
        const expectedProtocol = connectionProtocol(config, mode);
        const expectedCredentialMode = config.credentialMode || '';
        const proxy = connectionOptions(config, mode);
        apiKey = await keyFor(config, undefined, mode);
        const keyFingerprint = crypto.createHash('sha256').update(apiKey, 'utf8').digest('hex');
        const comparison = await benchmarkApiChannels({ address, apiKey, model, effort, fetchImpl, runSample,
          proxyUrl: proxy.proxyUrl, proxyId: proxy.serviceId });
        const usable = comparison.results.filter(result => result.succeeded > 0 && Number.isFinite(result.durationMs));
        if (!usable.length) return { ...comparison, winningProtocol: null, selectedProtocol: expectedProtocol, autoSaved: false, connection: publicState() };
        const bestDuration = Math.min(...usable.map(result => result.durationMs));
        const tied = usable.filter(result => result.durationMs === bestDuration);
        const winner = tied.find(result => result.apiProtocol === expectedProtocol)?.apiProtocol
          || tied[0].apiProtocol;
        if (input.previewOnly || winner === expectedProtocol) return { ...comparison, winningProtocol: winner, selectedProtocol: expectedProtocol, autoSaved: false, connection: publicState() };
        try {
          const connection = await service.saveBenchmarkProtocol({ address, model, effort, expectedProtocol,
            expectedCredentialMode, keyFingerprint, apiProtocol: winner });
          return { ...comparison, winningProtocol: winner, selectedProtocol: winner, autoSaved: true, connection };
        } catch (error) {
          return { ...comparison, winningProtocol: winner, selectedProtocol: expectedProtocol, autoSaved: false,
            saveError: String(error?.message || '保存通道失败。').slice(0, 240), connection: publicState() };
        }
      } finally {
        apiKey = '';
        benchmarkRunning = false;
      }
    },
    saveBenchmarkProtocol(input) {
      const operation = queue.then(async () => {
        await ensure();
        if (readError) throw new Error(readError);
        if (!['chat', 'responses'].includes(input?.apiProtocol)) throw new Error('测速结果中的 API 通道无效。');
        const current = state.config;
        if (normalizeAddress(current.baseUrl) !== input.address || current.model !== input.model
          || current.reasoningEffort !== input.effort || connectionProtocol(current, 'main') !== input.expectedProtocol
          || (current.credentialMode || '') !== input.expectedCredentialMode) {
          throw new Error('测速期间模型配置已变化，未自动保存通道。');
        }
        let currentKey = await keyFor(current, undefined, 'main');
        const currentFingerprint = crypto.createHash('sha256').update(currentKey, 'utf8').digest('hex');
        currentKey = '';
        if (currentFingerprint !== input.keyFingerprint) throw new Error('测速期间已保存的 API 凭据发生变化，未自动保存通道。');
        const config = normalizeConnection({ ...current, apiProtocol: input.apiProtocol });
        const next = { ...state, config };
        const temporary = file + '.' + crypto.randomUUID() + '.tmp';
        await fs.mkdir(path.dirname(file), { recursive: true });
        try {
          await fs.writeFile(temporary, JSON.stringify(next, null, 2), { flag: 'wx' });
          await fs.rename(temporary, file);
        } catch (error) {
          await fs.rm(temporary, { force: true }).catch(() => {});
          throw error;
        }
        state = next;
        return publicState();
      });
      queue = operation.catch(() => {});
      return operation;
    },
    async networkProbe(address) {
      const targetInput = typeof address === 'string' ? { address } : address;
      const target = normalizeAddress(targetInput?.address);
      const proxyUrl = normalizeProxyAddress(targetInput?.proxyUrl);
      const signal = AbortSignal.timeout(5000);
      let transport = '';
      const started = performance.now();
      try {
        const response = await fetchImpl(target, { method: 'HEAD', credentials: 'omit', cache: 'no-store', redirect: 'error',
          ...(proxyUrl ? { proxyUrl, proxyId: targetInput.proxyId || 'model-network-probe' } : {}), allowTransportFallback: false, signal, onTransportAttempt: detail => { transport = detail.transport; } });
        const responseHeadersMs = Math.max(0, Math.round(performance.now() - started));
        void response.body?.cancel().catch(() => {});
        return { httpStatus: response.status, transport, responseHeadersMs };
      } catch {
        throw new Error(signal.aborted ? '网络探测超时；尚未发送模型问候。' : '网络探测未收到可用的 HTTP 响应；这不等同于模型服务失败。');
      }
    },
    async test(input, profile = 'main') {
      await ensure(); if (readError) throw new Error(readError);
      const config = normalizeConnection(input || state.config, { requireModel: false });
      const child = profile === 'subagent', advisor = profile === 'advisor';
      const extra = EXTRA_MODES.includes(profile);
      if (!['main', 'subagent', 'advisor', ...EXTRA_MODES].includes(profile)) throw new Error('模型通道无效。');
      const baseUrl = child ? config.subagentBaseUrl : advisor ? config.advisorBaseUrl : extra ? config[modeField(profile, 'baseUrl')] : config.baseUrl;
      const configuredModel = child ? config.subagentModel || (baseUrl === config.baseUrl ? config.model : '') : advisor ? config.advisorModel : extra ? config[modeField(profile, 'model')] : config.model;
      const alternate = input?.verifyForSave && config.directory && modelId(input.trialModel);
      if (alternate && !config[modeField(profile, 'models')].includes(alternate)) throw Error('试发模型不属于此连接。');
      const model = alternate || configuredModel;
      if (!model) throw new Error('请先选择要测试的模型。');
      const effort = child ? config.subagentReasoningEffort : advisor ? config.advisorReasoningEffort : extra ? config[modeField(profile, 'reasoningEffort')] : config.reasoningEffort;
      const verifyTools = input?.verifyTools === true, detectEfforts = !verifyTools && input?.probeReasoning === true;
      const timeoutMs = detectEfforts ? 90000 : 30000;
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs), started = Date.now();
      let connection, metrics, transport = '', fallbacks = [];
      try {
        const keyField = profile === 'main' ? 'apiKey' : profile + 'ApiKey';
        const supplied = config.directory ? input.serviceKeys?.[config.directory.bindings[profile]] : input?.[keyField];
        const trial = input?.verifyForSave && config.directory && !verifyTools && !detectEfforts && !input.checkCompact && !input.checkVision
          ? serviceFor(config.directory, profile) : null;
        if (trial) invalidateServiceVerifications(trial.id);
        const visionSignature = input?.checkVision && !supplied?.trim() && comparisonKey(config, visionProfile(config, profile, model));
        if (visionSignature && verifiedVision.get(profile) === visionSignature) verifiedVision.delete(profile);
        const key = await keyFor(config, supplied, profile);
        const endpoint = baseUrl + '/chat/completions';
        const proxyUrl = config.directory ? serviceFor(config.directory, profile).proxyUrl || '' : '';
        const measuredFetch = (url, options) => fetchImpl(url, { ...options, proxyUrl, proxyId: config.directory ? serviceFor(config.directory, profile).id : '', onTransportAttempt: detail => { transport = detail.transport; },
          onTransportFallback: detail => { fallbacks.push(detail); options.onTransportFallback?.(detail); } });
        if (input?.checkCompact || input?.checkVision) {
          if (!runConnectionTask) throw Error('需要桌面任务执行器。');
          let engine;
          const content = input.checkVision ? [
            { type: 'text', text: '只回复图片的主色，红、绿或蓝。' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAb0lEQVR4nO3PAQkAAAyEwO9feoshgnABdLep8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3IPanc8OLDQitxAAAAAElFTkSuQmCC' } },
          ] : '摘要样例：周五交付蓝色样品，数量三件。';
          const result = await runConnectionTask({ connection: { endpoint, model, apiKey: key, apiProtocol: connectionProtocol(config, profile),
            retryLimit: 0, maxOutputTokens: 256 }, messages: [{ role: 'user', content }], maxRounds: 1, signal: controller.signal,
            compactOnly: Boolean(input.checkCompact), onNativeCompaction: event => { engine = event.stage; }, emit: () => {}, fetchImpl: measuredFetch });
          if (input.checkVision) {
            if (!/^(红色?|red)[。.!！]?$/i.test(result.text.trim())) throw Error('图片样例识别结果不符。');
            if (visionSignature && visionSignature === comparisonKey(state.config, visionProfile(state.config, profile, model))) {
              verifiedVision.set(profile, visionSignature);
            }
          }
          if (input.checkCompact && !engine) throw Error('压缩未生成可用检查点。');
          return { status: 'succeeded', engine, latencyMs: Date.now() - started };
        }
        if (!verifyTools) {
          const sample = async (requested, limit) => {
            const options = { endpoint, apiKey: key, apiProtocol: connectionProtocol(config, profile), model, effort: requested,
              signal: AbortSignal.any([controller.signal, AbortSignal.timeout(limit)]), fetchImpl: measuredFetch };
            if (!runSample) return requestConnectionSample(options);
            try {
              const { text, metrics: timing } = await runSample({ ...options, prompt: '你好', maxOutputTokens: 256, inspectReasoning: true });
              return { accepted: true, reply: redact(text.trim(), [key]).slice(0, 300), httpStatus: timing?.httpStatus, latencyMs: timing?.durationMs,
                timing: requestTiming(timing), delivery: timing?.delivery };
            } catch (error) {
              if (error.reasoningSample) return error.reasoningSample;
              if (error.httpStatus) throw Object.assign(new Error('模型连接请求失败（HTTP ' + error.httpStatus + '）。'), { httpStatus: error.httpStatus });
              throw error;
            }
          };
          let applied = effort, greeting = await sample(applied, 30000);
          const samples = new Map([[applied, greeting]]);
          if (!greeting.accepted) {
            if (trial) throw Error('模型拒绝了所选推理强度，请改为服务默认再试。');
            applied = '';
            greeting = await sample(applied, 30000);
            samples.set(applied, greeting);
          }
          if (trial && !greeting.reply?.trim()) throw Error('试发未收到有效回复，原配置未更改。');
          const connectionResult = { status: 'succeeded', model, reply: greeting.reply, httpStatus: greeting.httpStatus,
            latencyMs: greeting.latencyMs, timing: greeting.timing, delivery: greeting.delivery, transport, fallbacks: [...fallbacks], toolVerified: false, reasoningEffort: applied, requestedReasoningEffort: effort };
          if (trial && supplied?.trim()) connectionResult.verificationToken = verifyService(trial, config, profile, supplied, configuredModel, model);
          let reasoningSupport = null, reasoningProbeError = '';
          const reasoningProbe = { status: 'not-run', attempts: 0 };
          if (detectEfforts) {
            const probeStarted = performance.now();
            try {
              reasoningSupport = await probeReasoning(level => { reasoningProbe.attempts++; return sample(level, 10000); }, samples);
              reasoningProbe.status = 'completed';
              modeCapabilities(config, profile, supplied)?.record(endpoint, model, reasoningSupport);
              await capabilities?.flush();
            } catch (error) {
              reasoningProbe.status = reasoningSupport ? 'storage-error' : 'incomplete';
              if (Number.isInteger(error.httpStatus)) reasoningProbe.httpStatus = error.httpStatus;
              reasoningProbeError = reasoningSupport ? '档位已识别，但无法保存识别结果。'
                : controller.signal.aborted || error.name === 'TimeoutError' ? '档位识别超时。'
                : /^模型连接请求失败（HTTP \d{3}）。$/.test(error.message) ? error.message : '档位识别未完成，无法确认完整支持列表。';
            } finally { reasoningProbe.durationMs = Math.max(0, Math.round(performance.now() - probeStarted)); }
          }
          return { ...connectionResult, reasoningSupport, reasoningProbe, reasoningProbeError, reasoningCapabilities: capabilities?.snapshot() || {} };
        }
        connection = { endpoint, apiKey: key, apiProtocol: connectionProtocol(config, profile), model, temperature: null, retryLimit: 0, capabilities: modeCapabilities(config, profile, supplied), toolProtocol: 'auto', maxOutputTokens: 256,
          ...(effort ? { reasoning_effort: effort } : {}) };
        const { runModelTask } = require('./agent-runtime.cjs');
        let toolVerified = false, probeCalls = 0;
        const probe = async () => {
          const run = runConnectionTask || runModelTask;
          const result = await run({ connection, signal: controller.signal, maxRounds: 3, connectionProbe: true,
            messages: [{ role: 'system', content: '这是独立的连接测试。必须先调用一次 connection_probe，收到真实工具结果后仅回复“你好”。不要执行其他任务。' }, { role: 'user', content: '你好' }],
            tools: [{ type: 'function', function: { name: 'connection_probe', description: '只在连接测试中返回你好，无文件或命令操作。', parameters: { type: 'object', properties: {}, additionalProperties: false } } }],
            executeTool: async (name, args) => {
              if (name !== 'connection_probe') throw new Error('连接测试不允许其他操作。');
              if (runConnectionTask && (++probeCalls !== 1 || Object.keys(args).length)) throw new Error('连接测试只接受一次无参数的工具调用。');
              toolVerified = true;
              return { ok: true, content: '你好' };
            },
            requireToolAction: !runConnectionTask, isImplementationEvidence: name => name === 'connection_probe',
            emit: event => { if (event.type === 'request-metrics') metrics = event; },
            fetchImpl: measuredFetch,
          });
          if (runConnectionTask && probeCalls === 0) throw new Error('连接测试未收到真实工具调用。');
          if (runConnectionTask && (probeCalls !== 1 || !toolVerified)) throw new Error('连接测试工具调用无效或重复，尚不能确认执行通道。');
          return result;
        };
        let result;
        try { result = await probe(); }
        catch (error) {
          // Only this side-effect-free probe may try JSON after an ignored native tool contract.
          if (controller.signal.aborted || toolVerified || probeCalls || metrics?.toolProtocol !== 'native'
            || !/连接测试未收到真实工具调用/.test(error.message)) throw error;
          connection.toolProtocol = 'json';
          result = await probe();
        }
        if (!toolVerified) throw new Error('服务未完成测试工具调用，尚不能确认执行通道。');
        await capabilities?.flush();
        return { status: 'succeeded', model, httpStatus: metrics?.httpStatus, latencyMs: Date.now() - started, transport,
          toolProtocol: metrics?.toolProtocol, toolVerified, reasoningEffort: metrics?.reasoningEffort || (runConnectionTask ? connection.reasoning_effort : '') || '', reasoningCapabilities: capabilities?.snapshot() || {},
          fallbacks, reply: redact(result.text.trim(), [key]).slice(0, 300) };
      } catch (error) {
        if (controller.signal.aborted || error.name === 'TimeoutError') throw new Error((verifyTools ? '工具调用验证' : '连接测试') + '超时，请检查服务可用性。');
        throw error;
      } finally { if (connection) connection.apiKey = null; clearTimeout(timer); }
    },
    save(input) {
      const operation = queue.then(async () => {
        await ensure(); if (readError) throw new Error(readError);
        if (state.config.directory && !input?.directory) throw Error('请重新读取服务目录后保存。');
        if (input?.directory && input.revision !== (state.revision || 0)) throw Error('配置已在其他窗口更新，请重新载入后再保存。');
        validateModelExecution(input);
        const config = normalizeConnection(input);
        if (config.directory) return saveDirectory(config, input);
        let encryptedKey = state.encryptedKey; let keyOrigin = state.keyOrigin;
        if (config.subagentBaseUrl !== config.baseUrl && !config.subagentModel
          && (config.subagentRouteEnabled || config.subagentBaseUrl !== state.config.subagentBaseUrl)) throw new Error('请先选择子模型。');
        if (['apiKey', 'subagentApiKey', 'advisorApiKey', ...EXTRA_MODES.map(mode => mode + 'ApiKey')].some(field => input[field] !== undefined && typeof input[field] !== 'string')) throw new Error('API Key 格式无效。');
        for (const mode of MODEL_MODES) { const keyField = mode.id === 'main' ? 'apiKey' : mode.id + 'ApiKey'; if (config[modeField(mode.id, 'credentialMode')] && input[keyField]?.trim()) throw new Error('当前模式已引用其他凭据来源，请清空本模式 API Key 后保存。'); }
        const ownCredentialAvailable = mode => {
          if (mode === 'main') return Boolean(input.apiKey?.trim()) || Boolean(hasMainKey(config));
          if (mode === 'subagent') return Boolean(input.subagentApiKey?.trim()) || Boolean(hasStoredSubagentKey(config));
          if (mode === 'advisor') return Boolean(input.advisorApiKey?.trim()) || Boolean(hasStoredAdvisorKey(config));
          const credential = state.channelCredentials?.[mode];
          const endpoint = config[modeField(mode, 'baseUrl')];
          return Boolean(input[mode + 'ApiKey']?.trim()) || Boolean(credential?.encryptedKey && credential.baseUrl === endpoint);
        };
        const selectedCredentialAvailable = mode => {
          const source = config[modeField(mode, 'credentialMode')];
          if (!source) return ownCredentialAvailable(mode) || mode !== 'main' && config[modeField(mode, 'baseUrl')] === config.baseUrl && ownCredentialAvailable('main');
          return config[modeField(source, 'baseUrl')] === config[modeField(mode, 'baseUrl')] && ownCredentialAvailable(source);
        };
        if (config.routeEnabled && !selectedCredentialAvailable('main')) throw new Error('请为模型1选择一个同地址的已保存 API Key 来源，或填写独立密钥（独立 API Key）。');
        if (input.apiKey?.trim()) {
          const key = await keyFor(config, input.apiKey, 'main', true);
          if (!encryption.isEncryptionAvailable()) throw new Error('Windows 凭据加密不可用，未保存 API Key。');
          encryptedKey = encryption.encryptString(key).toString('base64'); keyOrigin = origin(config);
        }
        let encryptedSubagentKey = state.encryptedSubagentKey; let subagentKeyOrigin = state.subagentKeyOrigin;
        if (input.subagentApiKey?.trim()) {
          const key = await keyFor(config, input.subagentApiKey, 'subagent', true);
          if (!encryption.isEncryptionAvailable()) throw new Error('Windows 凭据加密不可用，未保存子模型 API Key。');
          encryptedSubagentKey = encryption.encryptString(key).toString('base64'); subagentKeyOrigin = origin({ baseUrl: config.subagentBaseUrl });
        }
        const childOrigin = origin({ baseUrl: config.subagentBaseUrl });
        const followsMain = config.subagentBaseUrl === config.baseUrl;
        const hasCandidateMainKey = (encryptedKey && keyOrigin === origin(config)) || (!encryptedKey && origin(config) === 'https://catbee.online' && Boolean(legacyKey));
        const hasCandidateSubagentKey = encryptedSubagentKey && subagentKeyOrigin === childOrigin && (input.subagentApiKey?.trim() || state.config.subagentBaseUrl === config.subagentBaseUrl);
        if ((config.subagentRouteEnabled || !followsMain && config.subagentBaseUrl !== state.config.subagentBaseUrl)
          && !selectedCredentialAvailable('subagent')) throw new Error('请为子模型服务选择同地址的已保存 API Key 来源，或填写独立密钥（独立 API Key）。');
        let encryptedAdvisorKey = state.encryptedAdvisorKey; let advisorKeyOrigin = state.advisorKeyOrigin;
        if (input.advisorApiKey?.trim()) {
          const key = await keyFor(config, input.advisorApiKey, 'advisor', true);
          if (!encryption.isEncryptionAvailable()) throw new Error('Windows 凭据加密不可用，未保存顾问 API Key。');
          encryptedAdvisorKey = encryption.encryptString(key).toString('base64'); advisorKeyOrigin = config.advisorBaseUrl;
        }
        if (config.advisorEnabled) {
          if (!config.advisorModel) throw new Error('请先选择顾问模型。');
          if (!selectedCredentialAvailable('advisor')) throw new Error('请为顾问服务选择同地址的已保存 API Key 来源，或填写独立密钥（独立 API Key）。');
        }
        const channelCredentials = { ...state.channelCredentials };
        for (const mode of EXTRA_MODES) {
          const field = mode + 'ApiKey', endpoint = config[modeField(mode, 'baseUrl')], credential = { ...(channelCredentials[mode] || {}) };
          if (input[field]?.trim()) {
            const key = await keyFor(config, input[field], mode, true);
            if (!encryption.isEncryptionAvailable()) throw new Error('Windows 凭据加密不可用，未保存' + mode + ' API Key。');
            credential.encryptedKey = encryption.encryptString(key).toString('base64'); credential.keyOrigin = origin({ baseUrl: endpoint }); credential.baseUrl = endpoint;
          }
          const followsMain = endpoint === config.baseUrl && hasCandidateMainKey;
          const hasCandidateCredential = credential.encryptedKey && credential.baseUrl === endpoint;
          if (config[modeField(mode, 'model')] && (modeRouteEnabled(config, mode) || endpoint !== state.config[modeField(mode, 'baseUrl')])
            && !selectedCredentialAvailable(mode)) throw new Error('请为' + mode + '选择同地址的已保存 API Key 来源，或填写独立密钥（独立 API Key）。');
          channelCredentials[mode] = credential;
        }
        return persistState({ ...state, config, encryptedKey, keyOrigin, encryptedSubagentKey, subagentKeyOrigin, encryptedAdvisorKey, advisorKeyOrigin, channelCredentials });
      }); queue = operation.catch(() => {}); return operation;
    },
    async models(input, profile = 'main') {
      await ensure(); const config = normalizeConnection(input, { requireModel: false });
      if (config.directory) {
        const service = serviceFor(config.directory, profile);
        const supplied = input.serviceKeys?.[service.id];
        invalidateServiceVerifications(service.id);
        try {
          const result = await list({ ...config, baseUrl: service.baseUrl, proxyUrl: service.proxyUrl || '', proxyId: service.id }, supplied, config, profile);
          if (supplied?.trim()) result.verificationToken = verifyService(service, config, profile, supplied);
          return result;
        } catch (error) {
          invalidateServiceVerifications(service.id);
          throw error;
        }
      }
      if (profile === 'advisor') return list({ ...config, baseUrl: config.advisorBaseUrl }, input.advisorApiKey || (config.advisorBaseUrl === config.baseUrl ? input.apiKey : undefined), config, 'advisor');
      if (EXTRA_MODES.includes(profile)) return list({ ...config, baseUrl: config[modeField(profile, 'baseUrl')] }, input[profile + 'ApiKey'] || (config[modeField(profile, 'baseUrl')] === config.baseUrl ? input.apiKey : undefined), config, profile);
      if (profile !== 'subagent') return list(config, input.apiKey);
      const childConfig = { ...config, baseUrl: config.subagentBaseUrl };
      return list(childConfig, input.subagentApiKey || (config.subagentBaseUrl === config.baseUrl ? input.apiKey : undefined), config, 'subagent');
    },
    async request(kind, selectedEffort, selectedModel, selectedMode, expectedRevision) {
      await ensure(); if (readError) throw new Error(readError); const config = state.config;
      if (Number.isSafeInteger(expectedRevision) && expectedRevision !== (state.revision || 0)) throw new Error('模型设置在确认后已变化，请核对当前连接再发送。');
      const directMode = singleModeDirectMode(config);
      const implicitDelegate = selectedMode === undefined && ['subagent', 'advisor'].includes(kind);
      const role = selectedMode !== undefined ? selectedMode : implicitDelegate ? kind : effectiveModelMode(config, !kind && config.directory ? config.directory.defaultMode : modeForRole(kind));
      const routeError = modeRoutingError(config, role);
      if (routeError) throw new Error(routeError);
      if (directMode && implicitDelegate) throw new Error('单模型直达不允许子模型委派。');
      const explicitMode = selectedMode !== undefined || Boolean(directMode);
      const requestTimeouts = modelRequestTimeouts(config);
      if (selectedEffort !== undefined && !EFFORTS.includes(selectedEffort)) throw new Error('推理强度无效。');
      if (role === 'advisor') {
        if ((!explicitMode && !config.advisorEnabled) || !config.advisorModel) throw new Error('顾问模型尚未配置或启用。');
        const model = explicitMode && selectedModel ? modelId(selectedModel) : config.advisorModel;
        if (!config.advisorModels.includes(model)) throw new Error('所选模型3已不在配置列表中，请重新选择。');
        const effort = explicitMode && selectedEffort !== undefined ? selectedEffort : config.advisorReasoningEffort;
        return attachFailover(withAccountBinding({ capabilities, ...connectionOptions(config, 'advisor', model), imageModel: config.imageModel, requestTimeouts, apiProtocol: connectionProtocol(config, 'advisor'), endpoint: config.advisorBaseUrl + '/chat/completions', apiKey: await keyFor(config, undefined, 'advisor'), model, toolProtocol: config.advisorToolProtocol || config.toolProtocol, retryLimit: config.retryLimit, temperature: null, reportUsage: config.reportUsage, maxOutputTokens: config.maxOutputTokens, contextWindowTokens: config.advisorContextWindowTokens, ...(effort ? { reasoning_effort: effort } : {}) }), config, role, model);
      }
      if (EXTRA_MODES.includes(role)) {
        const modelField = modeField(role, 'model'), modelsField = modeField(role, 'models'), endpoint = config[modeField(role, 'baseUrl')];
        let model = config[modelField];
        if (explicitMode && selectedModel) model = modelId(selectedModel);
        if (!model || !config[modelsField].includes(model)) throw new Error('请先获取或选择' + role + '模型。');
        const effort = explicitMode && selectedEffort !== undefined ? selectedEffort : config[modeField(role, 'reasoningEffort')];
        return attachFailover(withAccountBinding({ capabilities, ...connectionOptions(config, role, model), requestTimeouts, apiProtocol: connectionProtocol(config, role), endpoint: endpoint + '/chat/completions', apiKey: await keyFor(config, undefined, role), model,
          toolProtocol: config[modeField(role, 'toolProtocol')] || config.toolProtocol, retryLimit: config.retryLimit, reportUsage: config.reportUsage,
          maxOutputTokens: config.maxOutputTokens, contextWindowTokens: config[modeField(role, 'contextWindowTokens')], imageModel: config.imageModel,
          ...(effort ? { reasoning_effort: effort } : {}) }), config, role, model);
      }
      const subagent = role === 'subagent';
      const childOwnService = config.subagentBaseUrl !== config.baseUrl;
      let model = subagent ? config.subagentModel || (childOwnService ? '' : config.model) : config.model;
      if (subagent && !model) throw new Error('请先获取或选择子模型。');
      if ((!subagent || explicitMode) && selectedModel !== undefined && selectedModel !== null && selectedModel !== '') {
        model = modelId(selectedModel);
        if (!(subagent ? config.subagentModels : config.models).includes(model)) throw new Error('所选模型已不在已配置列表中，请重新选择模型。');
      }
      const models = subagent ? config.subagentModels : config.models;
      if (subagent && !models.includes(model)) throw new Error('所选子模型已不在子模型列表中，请重新获取模型列表。');
      const effort = subagent ? (explicitMode && selectedEffort !== undefined ? selectedEffort : config.subagentReasoningEffort)
        : selectedEffort !== undefined ? selectedEffort : config.reasoningEffort;
      const target = subagent ? { ...config, baseUrl: config.subagentBaseUrl } : config;
      return attachFailover(withAccountBinding({ capabilities, ...connectionOptions(config, role, model), requestTimeouts, apiProtocol: connectionProtocol(config, subagent ? 'subagent' : 'main'), endpoint: target.baseUrl + '/chat/completions', apiKey: await keyFor(config, undefined, subagent ? 'subagent' : 'main'), model, toolProtocol: subagent ? config.subagentToolProtocol || config.toolProtocol : config.toolProtocol, retryLimit: config.retryLimit, reportUsage: config.reportUsage, maxOutputTokens: config.maxOutputTokens, contextWindowTokens: subagent ? config.subagentContextWindowTokens : config.contextWindowTokens, imageModel: config.imageModel, ...(effort ? { reasoning_effort: effort } : {}) }), config, role, model);
    },
    flush: () => queue,
  };
  return service;
}
module.exports = { DEFAULT_CONNECTION, EFFORTS, normalizeAddress, normalizeConnection, migrateLegacyContextWindows, createModelConnection };

