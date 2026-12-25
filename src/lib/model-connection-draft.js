import modeDefinitions from '../../electron/model-modes.cjs';
import { boundModes, field, project, validateModelExecution } from './model-center.js';
import { saveAndRead } from './model-setup.js';

export function validModelId(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!id || id.length > 200 || /[\s\x00-\x1f\x7f]/.test(id)) {
    throw Error('请填写有效的模型 ID，不能包含空格或控制字符，最多 200 个字符。');
  }
  return id;
}

// The caller owns one draft for all cards. Keys never become part of the saved public configuration.
export function changeConnection(draft, serviceId, patch) {
  const service = draft.directory.services.find(item => item.id === serviceId);
  if (!service) throw Error('这条连接已被移除，请重新载入。');
  if (Object.hasOwn(patch, 'baseUrl') && patch.baseUrl !== service.baseUrl) {
    draft.serviceKeys = { ...draft.serviceKeys, [serviceId]: '' };
    service.models = [];
  }
  if (Object.hasOwn(patch, 'key') && patch.key !== (draft.serviceKeys?.[serviceId] || '')) service.models = [];
  for (const name of ['name', 'baseUrl', 'proxyUrl', 'models']) {
    if (Object.hasOwn(patch, name)) service[name] = patch[name];
  }
  if (Object.hasOwn(patch, 'key')) draft.serviceKeys = { ...draft.serviceKeys, [serviceId]: patch.key };
}

export function addConnectionModel(draft, serviceId, value) {
  const id = validModelId(value);
  const service = draft.directory.services.find(item => item.id === serviceId);
  if (!service) throw Error('这条连接已被移除，请重新载入。');
  if (!service.models.includes(id) && service.models.length >= 500) throw Error('模型目录最多保留 500 个 ID。');
  service.models = [...new Set([...service.models, id])];
  return id;
}

export function connectionTrials(config, saved, selected) {
  return config.directory.services.filter(service => {
    const original = saved.directory.services.find(item => item.id === service.id);
    return !original || original.baseUrl !== service.baseUrl || (original.proxyUrl || '') !== (service.proxyUrl || '')
      || Boolean(config.serviceKeys?.[service.id]?.trim());
  }).map(service => {
    const linked = boundModes(config.directory, service.id).filter(({ id }) => field(config, id, 'model'));
    const mode = linked.find(item => item.id === selected) || linked[0];
    return { service, mode: mode?.id };
  });
}

export async function saveConnectionDraft(api, draft, saved, selected, isCurrent = () => true) {
  const config = project(draft, saved, draft.serviceKeys || {});
  validateModelExecution(config);
  const serviceVerificationTokens = {};
  const trials = [];
  const pending = connectionTrials(config, saved, selected);
  // Validate every changed connection before any potentially billable trial.
  for (const { service, mode } of pending) {
    if (!mode) throw Error('请先为“' + service.name + '”绑定一个模型，再试发保存。');
    let address;
    try { address = new URL(service.baseUrl); } catch {}
    if (!address || !['https:', 'http:'].includes(address.protocol) || address.username || address.password) {
      throw Error('请为“' + service.name + '”填写有效的 HTTP 或 HTTPS 服务地址。');
    }
    const key = config.serviceKeys?.[service.id]?.trim();
    if (!key && !config.serviceRevisions[service.id]) throw Error('请为“' + service.name + '”填写 API 密钥。');
    validModelId(field(config, mode, 'model'));
  }
  for (const { service, mode } of pending) {
    if (!isCurrent()) return null;
    const key = config.serviceKeys?.[service.id]?.trim();
    const result = await api.testModelConnection({ ...config, modelChannel: mode, verifyForSave: true });
    if (!isCurrent()) return null;
    if (result.status !== 'succeeded' || result.model !== field(config, mode, 'model').trim() || !result.reply?.trim()) {
      throw Error('“' + service.name + '”试发未收到有效回复，请检查模型和协议。');
    }
    if (key) {
      if (!result.verificationToken) throw Error('服务验证已失效，请重新试发后保存。');
      serviceVerificationTokens[service.id] = result.verificationToken;
    }
    trials.push({ mode, ...result });
  }
  if (!isCurrent()) return null;
  const verified = await saveAndRead(api, { ...config, serviceVerificationTokens });
  return isCurrent() ? { verified, trials } : null;
}

// Keep the existing per-role helpers for callers that still edit the legacy slot layout.
const ROLE_FIELDS = {
  main: ['name', 'note', 'website', 'baseUrl', 'addresses', 'models', 'model', 'reasoningEffort', 'toolProtocol', 'contextWindowTokens', 'retryLimit', 'maxOutputTokens', 'reportUsage', 'imageModel'],
  subagent: ['subagentBaseUrl', 'subagentModels', 'subagentModel', 'subagentReasoningEffort', 'subagentToolProtocol', 'subagentContextWindowTokens', 'subagentAllowEdits'],
  advisor: ['advisorEnabled', 'advisorBaseUrl', 'advisorModels', 'advisorModel', 'advisorReasoningEffort', 'advisorToolProtocol', 'advisorContextWindowTokens'],
};
for (const mode of modeDefinitions.MODEL_MODES.slice(3)) {
  ROLE_FIELDS[mode.id] = ['baseUrl', 'models', 'model', 'reasoningEffort', 'toolProtocol', 'contextWindowTokens'].map(field => modeDefinitions.modeField(mode.id, field));
}
for (const mode of modeDefinitions.MODEL_MODES) {
  ROLE_FIELDS[mode.id].push(...['apiProtocol', 'credentialMode'].map(field => modeDefinitions.modeField(mode.id, field)));
  ROLE_FIELDS[mode.id].push(...['independentEnabled', 'judgeEnabled'].map(field => modeDefinitions.modeField(mode.id, field)));
}

export function roleFields(role) {
  if (!ROLE_FIELDS[role]) throw new Error('未知模型角色。');
  return ROLE_FIELDS[role];
}

export const roleKey = role => role === 'main' ? 'apiKey' : role + 'ApiKey';

// Start with the latest persisted connection so another role's draft is never saved.
export function roleSavePayload(saved, draft, role, key) {
  const payload = { ...saved };
  for (const field of roleFields(role)) payload[field] = draft[field];
  payload[roleKey(role)] = key;
  return payload;
}

export function mergeConnectionDraft(draft, saved, dirtyFields) {
  const next = { ...saved };
  for (const field of dirtyFields) if (Object.hasOwn(draft, field)) next[field] = draft[field];
  return next;
}
