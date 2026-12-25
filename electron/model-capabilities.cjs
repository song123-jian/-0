// Pure helpers shared by the main process and renderer. No credentials or prompts.
const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const { modeField } = require('./model-modes.cjs');
const MESSAGES_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const protocolAllowsEffort = (protocol, effort) => protocol !== 'anthropic' || MESSAGES_EFFORTS.has(effort);
function capabilityKey(endpoint, model) {
  return JSON.stringify([String(endpoint || '').replace(/\/(?:chat\/completions|models)\/?$/, '').replace(/\/+$/, ''), model || '']);
}
function normalizeCapability(value) {
  if (!value || typeof value !== 'object') return null;
  const efforts = EFFORT_ORDER.filter(effort => value.efforts?.includes(effort));
  if (value.supported !== false && !efforts.length) return null;
  return { supported: value.supported !== false, efforts: value.supported === false ? [] : efforts,
    complete: value.complete === true || value.supported === false, source: value.source === 'metadata' ? 'metadata' : 'response' };
}
function modelCapability(endpoint, model, records = {}) {
  const saved = normalizeCapability(records[capabilityKey(endpoint, model)]);
  if (saved) return saved;
  // These exact non-reasoning families do not accept reasoning_effort. Gateway
  // metadata or an actual response always takes precedence over the built-in hint.
  if (/^gpt-(?:4o(?:-mini)?|4\.1(?:-mini|-nano)?)(?:-\d{4}-\d{2}-\d{2})?$/i.test(model || '')) {
    return { supported: false, efforts: [], complete: true, source: 'model' };
  }
  return { supported: null, efforts: [], complete: false, source: 'unknown' };
}
function selectableEfforts(capability, allowedEfforts = EFFORT_ORDER, protocol = 'chat') {
  if (capability?.supported === false) return [];
  // An accepted value confirms only that value. Only an exhaustive provider record narrows the menu.
  const candidates = capability?.complete === true ? capability.efforts || [] : allowedEfforts;
  return allowedEfforts.filter(effort => candidates.includes(effort) && protocolAllowsEffort(protocol, effort));
}
function compatibleEffort(requested, capability) {
  if (!requested || capability.supported === false) return '';
  if (!capability.efforts.length || !capability.complete || capability.efforts.includes(requested)) return requested;
  const lower = capability.efforts.filter(e => EFFORT_ORDER.indexOf(e) <= EFFORT_ORDER.indexOf(requested));
  return lower.at(-1) || capability.efforts[0] || '';
}
// Preserve an explicit user choice until the selected service has positively
// reported that reasoning is unsupported. Unknown capability is not the same
// as an unsupported parameter and must not silently erase the request.
function resolveRequestedEffort(requested, capability = { supported: null, efforts: [], complete: false }) {
  return capability?.supported === false ? '' : compatibleEffort(requested, capability);
}
// Share observations only within the same service, credential revision and wire protocol.
function capabilityIdentity(config, mode, revision, model) {
  const service = config.directory?.bindings?.[mode];
  if (!service) return model;
  const proxy = config.directory.services?.find(item => item.id === service)?.proxyUrl;
  return JSON.stringify([service, revision || 'pending', config[modeField(mode, 'apiProtocol')] || 'chat', model, ...(proxy ? [proxy] : [])]);
}
function connectionCapability(connection, role = 'main', model) {
  const endpoint = connection?.[modeField(role, 'baseUrl')] || connection?.baseUrl;
  const id = model ?? (connection?.[modeField(role, 'model')] || (role === 'subagent' ? connection?.model : ''));
  const service = connection?.directory?.bindings?.[role];
  const identity = capabilityIdentity(connection || {}, role, connection?.serviceRevisions?.[service], id);
  const record = connection?.reasoningCapabilities?.[capabilityKey(endpoint, identity)];
  return normalizeCapability(record) || modelCapability(endpoint, id);
}
function reasoningSupport(error, requested) {
  if (![400, 422].includes(error?.httpStatus) || !EFFORT_ORDER.includes(requested)) return null;
  let detail = String(error.providerDetail || '');
  if (!/reasoning[_ -]?effort/i.test(detail)) {
    const generic = detail.match(/^(?:(?:invalid_value|invalid_request_error)\s*[·:|\-]\s*)*Invalid value:\s*['"]([^'"]+)['"]\.\s*Supported values are:\s*(.+)$/i);
    if (!generic || generic[1] !== requested) return null;
    const values = generic[2].toLowerCase().replace(/['".,]/g, ' ').split(/\s+/).filter(v => v && !['and', 'or'].includes(v));
    if (!values.every(v => EFFORT_ORDER.includes(v)) || !['low', 'medium', 'high'].every(v => values.includes(v))) return null;
    detail = 'reasoning_effort ' + detail;
  }
  if (/unsupported\s+parameter\s*[:=]?\s*["']?reasoning_effort\b/i.test(detail)
    || /\breasoning[_ -]?effort["']?\s+(?:(?:is|are)\s+)?(?:not supported|unsupported)(?:\s*[.!]|$)/i.test(detail)) {
    return { supported: false, efforts: [], complete: true };
  }
  const advertised = detail.match(/(?:;\s*use\b|\b(?:supported|allowed|valid)\s+(?:values?|efforts?|options?)\s*(?:are|include)?\s*[:=]?)([^\r\n]+)/i);
  if (!advertised) return null;
  const rejected = detail.slice(0, advertised.index);
  if (!/does not support|not supported|unsupported|invalid/i.test(rejected)) return null;
  const values = /\b(?:none|minimal|low|medium|high|xhigh|max|ultra)\b/gi;
  if ([...rejected.matchAll(values)].at(-1)?.[0].toLowerCase() !== requested) return null;
  const efforts = EFFORT_ORDER.filter(e => [...advertised[1].matchAll(values)].some(m => m[0].toLowerCase() === e));
  return efforts.length && !efforts.includes(requested) ? { supported: true, efforts, complete: true } : null;
}
function metadataCapability(model) {
  const efforts = model?.supported_reasoning_efforts ?? model?.reasoning_efforts ?? model?.capabilities?.reasoning_efforts;
  if (Array.isArray(efforts)) return normalizeCapability({ supported: efforts.length > 0, efforts, complete: true, source: 'metadata' });
  if (model?.supports_reasoning === false || model?.capabilities?.reasoning === false) return normalizeCapability({ supported: false, efforts: [], source: 'metadata' });
  return null;
}
module.exports = { capabilityIdentity, EFFORT_ORDER, capabilityKey, normalizeCapability, modelCapability, compatibleEffort, resolveRequestedEffort, selectableEfforts, connectionCapability, protocolAllowsEffort, reasoningSupport, metadataCapability };
