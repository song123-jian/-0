import { assignPurpose, boundModes, credentialField, enabled, field, modeField, modes, newServiceId, project, serviceFor } from './model-center.js';

export function readyModes(config) {
  return modes.filter(({ id }) => enabled(config, id) && field(config, id, 'model') && config[credentialField(id)]);
}

export function defaultChoice(config, id) {
  if (!readyModes(config).some(mode => mode.id === id)) throw Error('请选择已启用且有密钥的模型。');
  const next = structuredClone(config);
  assignPurpose(next.directory, 'current', id);
  return project(next, config);
}

// A new account must never overwrite a configured role, even when that role is disabled.
export function startSetup(config, intent = {}) {
  const dir = config.directory;
  const existing = intent.serviceId && dir.services.find(service => service.id === intent.serviceId);
  if (intent.serviceId && !existing) throw Error('这条连接已被移除，请重新选择。');
  const empty = !readyModes(config).length;
  const blank = empty && !modes.some(({ id }) => field(config, id, 'model'));
  const placeholder = !existing && empty && dir.services.length === 1 && !config.serviceRevisions[dir.services[0].id]
    && !dir.services[0].baseUrl && dir.services[0];
  const item = existing || placeholder || { id: newServiceId(), name: '', baseUrl: '', proxyUrl: '', models: [] };
  const linked = existing ? boundModes(dir, item.id) : [];
  const available = modes.find(({ id }) => !field(config, id, 'model') && !enabled(config, id));
  const mode = linked.find(({ id }) => id === intent.mode)?.id
    || linked.find(({ id }) => enabled(config, id) && field(config, id, 'model'))?.id
    || linked.find(({ id }) => field(config, id, 'model'))?.id
    || (blank && !existing ? dir.defaultMode : linked.find(({ id }) => !field(config, id, 'model'))?.id || available?.id || '');
  const bound = !!existing && dir.bindings[mode] === item.id;
  const original = bound ? field(config, mode, 'model') : '';
  return {
    service: { ...item, name: existing ? item.name : '' }, key: '', mode, newAccount: !existing,
    protocol: bound ? field(config, mode, 'apiProtocol') : 'chat',
    alternate: Boolean(intent.error && bound && original && intent.model && intent.model !== original && field(config, mode, 'models').includes(intent.model)),
    model: (bound && intent.model && field(config, mode, 'models').includes(intent.model) ? intent.model : original) || '',
    makeDefault: empty, mustDefault: empty, replace: !mode, original,
  };
}

export function setupService(form) {
  const service = form.service;
  const baseUrl = service.baseUrl.trim();
  let host;
  try { host = new URL(baseUrl).hostname; } catch { throw Error('请填写完整的服务地址。'); }
  if (!host) throw Error('请填写完整的服务地址。');
  return { ...service, name: service.name.trim() || host.slice(0, 80), baseUrl };
}

export function prepareSetup(saved, form) {
  const service = setupService(form);
  const { id } = service;
  const { mode } = form;
  if (!mode) throw Error('六个模型位置均已配置，请明确选择要更换的位置。');
  const model = form.model.trim();
  if (!model || /\s/.test(model) || model.length > 200) throw Error('请填写有效的模型 ID，不能包含空格。');
  const original = saved.directory.services.find(item => item.id === id);
  if (!form.key.trim() && !(original?.baseUrl === service.baseUrl && saved.serviceRevisions[id])) {
    throw Error('请为此连接填写 API 密钥。');
  }
  const draft = structuredClone(saved);
  const dir = draft.directory;
  if (!original && !form.service.name.trim()) {
    const name = service.name.slice(0, 74);
    let index = 1;
    while (dir.services.some(item => item.name === service.name)) service.name = name + ' · ' + (++index);
  }
  if (form.alternate && !service.models.includes(model)) service.models = [...service.models, model];
  if (original) dir.services = dir.services.map(item => item.id === id ? service : item);
  else dir.services.push(service);
  const bound = dir.bindings[mode] === id;
  const changedModel = !bound || (!form.alternate && form.original !== model);
  dir.bindings[mode] = id;
  if (!bound || form.newAccount || !form.original || form.makeDefault) draft[modeField(mode, 'routeEnabled')] = true;
  draft[modeField(mode, 'apiProtocol')] = form.protocol;
  if (changedModel || form.resetEffort) draft[modeField(mode, 'reasoningEffort')] = '';
  if (changedModel) {
    draft[modeField(mode, 'model')] = model;
    if (!bound) {
      dir.preferences[mode] = { alias: '', favorite: false, threshold: 0, inputRate: null, outputRate: null };
      draft[modeField(mode, 'contextWindowTokens')] = 0;
      draft[modeField(mode, 'toolProtocol')] = 'auto';
    }
  }
  if (form.makeDefault) assignPurpose(dir, 'current', mode);
  const serviceKeys = form.key.trim() ? { [id]: form.key.trim() } : {};
  const config = project(draft, saved, serviceKeys);
  return { ...config, modelChannel: mode, serviceKeys, ...(form.alternate && { trialModel: model }) };
}

export function repairableError(message) {
  return Boolean(message?.role === 'assistant' && message.error && !message.cancelled && !message.pending &&
    (['credentials', 'rate-limit', 'endpoint', 'proxy', 'connection', 'unknown-delivery'].includes(message.turnExecution?.usage?.failure?.failureStage) || /HTTP\s*(?:40[01345]|408|429|5\d\d)\b|api[ _-]?key|密钥|网关|服务地址|代理连接|网络连接|模型网络请求失败|模型响应流提前中断|模型(?:连接|服务|请求|配置|接口|通道|列表)|模型.{0,24}(?:不存在|不可用|未配置|未找到)|请求超时|超时未收到|ECONN|ENOTFOUND|ETIMEDOUT|fetch failed|model_not_found|invalid_api_key/i.test(message.error)));
}

export function checkIdentity(config, mode) {
  const service = serviceFor(config.directory, mode);
  return JSON.stringify([mode, service.id, service.baseUrl, service.proxyUrl, config.directory.network,
    config.serviceRevisions[service.id], field(config, mode, 'model'), field(config, mode, 'apiProtocol'),
    field(config, mode, 'reasoningEffort'), field(config, mode, 'toolProtocol')]);
}

export async function tryAndSave(api, config, isCurrent) {
  const result = await api.testModelConnection({ ...config, verifyForSave: true });
  if (!isCurrent()) return null;
  const mode = config.modelChannel;
  const service = serviceFor(config.directory, mode);
  if (result.status !== 'succeeded' || result.model !== (config.trialModel || field(config, mode, 'model')) || !result.reply?.trim()) {
    throw Error('试发未收到有效回复，请检查模型和协议。');
  }
  const verified = await saveAndRead(api, { ...config,
    serviceVerificationTokens: { [service.id]: result.verificationToken } });
  return { verified, mode, model: result.model, latencyMs: result.latencyMs, delivery: result.delivery };
}

export async function saveAndRead(api, input) {
  const result = await api.saveModelConnection(input);
  const verified = await api.getModelConnection();
  if (verified.revision !== result.revision) throw Error('配置已再次更新，请重新载入。');
  return verified;
}
