'use strict';

const { MODEL_MODES, modeField, credentialField, modeRouteEnabled } = require('./model-modes.cjs');
const { normalizeFailoverPolicy } = require('./failover-policy.cjs');
const modeIds = MODEL_MODES.map(mode => mode.id);
const purposes = ['current', 'app-server', 'decoder-only', 'encoder-decoder'];
const text = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const rate = value => Number.isFinite(value) && value >= 0 ? value : null;

// A credential owner identifies an account. Two accounts may have identical URLs.
function legacyDirectory(config) {
  const owners = new Set(config.availableCredentialModes || []);
  const services = new Map();
  const bindings = {};
  for (const { id } of MODEL_MODES) {
    const address = config[modeField(id, 'baseUrl')];
    const source = config[modeField(id, 'credentialMode')];
    const follows = !owners.has(id) && (!address || address === config.baseUrl);
    const owner = source || (follows ? 'main' : id);
    bindings[id] = 'legacy-' + owner;
    if (address || id === 'main' || owners.has(id) || source) {
      for (const key of new Set([owner, ...(owners.has(id) ? [id] : [])])) {
        const serviceId = 'legacy-' + key;
        const name = key === 'main' ? config.name || '主服务' : '服务 ' + (modeIds.indexOf(key) + 1);
        const service = services.get(serviceId) || { id: serviceId, name,
          baseUrl: config[modeField(key, 'baseUrl')] || '', models: [] };
        if (key === owner) service.models = [...new Set([...service.models, ...(config[modeField(id, 'models')] || [])])].slice(0, 500);
        services.set(serviceId, service);
      }
    }
  }
  const defaultMode = modeIds.find(id => modeRouteEnabled(config, id)) || 'main';
  // Blank installations are editable. Require a valid address only on submission.
  return normalizeDirectory({ services: [...services.values()], bindings, defaultMode }, value => value, value => value);
}

function normalizeProxyAddress(value) {
  const input = text(value, 2048);
  if (!input) return '';
  let proxy;
  try { proxy = new URL(input); } catch { throw Error('代理地址必须是完整的 HTTP、HTTPS、SOCKS4 或 SOCKS5 地址。'); }
  if (!['http:', 'https:', 'socks4:', 'socks5:'].includes(proxy.protocol) || !proxy.hostname
    || proxy.username || proxy.password || (proxy.pathname !== '/' && proxy.pathname !== '') || proxy.search || proxy.hash) {
    throw Error('代理仅接受无账号密码的 HTTP、HTTPS、SOCKS4 或 SOCKS5 主机地址。');
  }
  if (proxy.port && (!Number.isInteger(Number(proxy.port)) || Number(proxy.port) < 1 || Number(proxy.port) > 65535)) {
    throw Error('代理端口必须在 1 至 65535 之间。');
  }
  if (proxy.protocol.startsWith('socks') && !proxy.port) throw Error('SOCKS 代理必须填写端口。');
  return proxy.protocol + '//' + proxy.host;
}

function normalizeDirectory(value, normalizeAddress, modelId) {
  if (!Array.isArray(value?.services) || !value.services.length || value.services.length > 100) throw Error('请保留 1 至 100 个服务连接。');
  const ids = new Set();
  const services = value.services.map(item => {
    const id = item?.id;
    if (typeof id !== 'string' || !/^(legacy-(main|subagent|advisor|mode[456])|svc-[a-z0-9-]{1,64})$/.test(id) || ids.has(id)) throw Error('服务标识无效或重复。');
    ids.add(id);
    const name = text(item.name, 100);
    if (!name) throw Error('请填写服务名称。');
    const models = Array.isArray(item.models) ? [...new Set(item.models.map(modelId).filter(Boolean))] : [];
    if (models.length > 500) throw Error('单个服务最多保存 500 个模型。');
    const proxyUrl = normalizeProxyAddress(item.proxyUrl);
    return { id, name, baseUrl: normalizeAddress(item.baseUrl), models, proxyUrl, apiProtocol: ['chat', 'responses', 'anthropic'].includes(item.apiProtocol) ? item.apiProtocol : 'chat' };
  });
  const bindings = {}, preferences = {}, routes = {};
  for (const id of modeIds) {
    const key = value.bindings?.[id];
    if (!ids.has(key)) throw Error('请为每个模型选择有效的服务连接。');
    bindings[id] = key;
    const item = value.preferences?.[id] || {};
    const cacheReadRate = rate(item.cacheReadRate), cacheWriteRate = rate(item.cacheWriteRate);
    preferences[id] = { alias: text(item.alias, 80), favorite: item.favorite === true,
      inputRate: rate(item.inputRate), outputRate: rate(item.outputRate),
      ...(cacheReadRate !== null && { cacheReadRate }), ...(cacheWriteRate !== null && { cacheWriteRate }),
      threshold: Number.isSafeInteger(item.threshold) && item.threshold > 0 ? item.threshold : 0 };
  }
  for (const key of purposes) {
    if (modeIds.includes(value.routes?.[key])) routes[key] = value.routes[key];
  }
  const defaultMode = modeIds.includes(value.defaultMode) ? value.defaultMode : routes.current || 'main';
  const failover = normalizeFailoverPolicy(value.failover, services.map(item => item.id));
  if (routes.current) routes.current = defaultMode;
  return { version: 1, services, bindings, preferences, routes, failover,
    imageService: ids.has(value.imageService) ? value.imageService : '',
    network: ['system', 'direct'].includes(value.network) ? value.network : 'auto',
    defaultMode };
}

function serviceFor(directory, mode) {
  return directory?.services.find(service => service.id === directory.bindings[mode]);
}

function directoryFields(directory, config, savedServices) {
  const fields = {};
  for (const { id } of MODEL_MODES) {
    const service = serviceFor(directory, id);
    const available = savedServices.includes(service.id);
    fields[credentialField(id)] = available;
    fields[id === 'main' ? 'credentialSource' : id + 'CredentialSource'] = available ? service.name : '';
    if (service.baseUrl !== config[modeField(id, 'baseUrl')]) throw Error('模型地址与服务连接不一致，请重新选择服务。');
  }
  return fields;
}

module.exports = { legacyDirectory, normalizeDirectory, normalizeProxyAddress, serviceFor, directoryFields, purposes };

