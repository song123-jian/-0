// Classify read failures without treating response content as a transport error.
class ModelReadError extends Error {
  constructor(kind, message, { cause, networkCode, service } = {}) {
    super(message, { cause });
    this.kind = kind;
    this.service = service;
    this.networkCode = networkCode;
  }
}
const invalidModelResponse = message => new ModelReadError('format', message);
// Relay only structured, public error classifications to the request-local Codex provider.
// The original provider message can contain credentials, URLs, or untrusted control text.
const permanentFailures = new Map([
  ['invalid_api_key', 'credentials'], ['authentication_error', 'credentials'], ['permission_denied', 'credentials'],
  ['model_not_found', 'endpoint'],
  ['insufficient_quota', 'quota'], ['usage_not_included', 'quota'], ['usage_limit_reached', 'quota'],
  ['billing_hard_limit_reached', 'quota'], ['account_deactivated', 'credentials'],
  ['invalid_prompt', 'rejected'], ['invalid_request_error', 'rejected'], ['invalid_parameter', 'rejected'],
  ['context_length_exceeded', 'rejected'],
]);
const temporaryRejections = new Set(['server_is_overloaded', 'rate_limit_exceeded', 'flex_unavailable']);
const UPSTREAM_STREAM_RESET = 'upstream_stream_reset';
const knownCodes = new Set([...permanentFailures.keys(), ...temporaryRejections, 'retryable_error', 'server_error', UPSTREAM_STREAM_RESET]);
const codeFor = value => knownCodes.has(value) ? value : value === 'overloaded_error' ? 'server_is_overloaded' : undefined;
function safeServiceError(error) {
  const explicit = codeFor(error?.code), type = codeFor(error?.type);
  const reset = typeof error?.message === 'string' && /(?:upstream connection reset by peer[^\r\n]{0,35}HTTP\/2\s+INTERNAL_ERROR)/i.test(error.message.slice(0, 4096));
  const code = permanentFailures.has(explicit) ? explicit : permanentFailures.has(type) ? type
    : reset ? UPSTREAM_STREAM_RESET : explicit || type;
  const delay = code === 'rate_limit_exceeded' && typeof error?.message === 'string'
    ? /try again in (\d{1,8}(?:\.\d{1,6})?)(ms|s|m)\b/i.exec(error.message.slice(0, 4096)) : null;
  return { code, ...(codeFor(error?.type) && { type: codeFor(error.type) }),
    ...(delay && { retryHint: 'Please try again in ' + delay[1] + delay[2].toLowerCase() + '.' }) };
}
// Only explicit admission rejections can be replayed across this boundary.
function modelServiceRecovery(service, { httpStatus, inResponse = false, responseProgressed = false, authentication = false } = {}) {
  const code = codeFor(service?.code);
  const fixed = authentication || [401, 403].includes(httpStatus) ? 'credentials'
    : httpStatus === 404 ? 'endpoint' : permanentFailures.get(code);
  if (fixed) return { code, stage: fixed, stop: 'non-retryable' };
  if (inResponse && code === UPSTREAM_STREAM_RESET) return { code, stage: 'stream-interrupted', stop: 'retry-unsafe' };

  const rejected = !responseProgressed && (inResponse
    ? temporaryRejections.has(code)
    : httpStatus === 429 || [500, 502, 503, 529].includes(httpStatus) && temporaryRejections.has(code));
  if (rejected) return { code, stage: httpStatus === 429 || code === 'rate_limit_exceeded' ? 'rate-limit' : 'response-service',
    retryCode: temporaryRejections.has(code) ? code : 'HTTP_429' };

  return { code, stage: inResponse ? 'response-service' : undefined, stop: 'retry-unsafe' };
}

function serviceRetryAfter(headerSeconds, service) {
  const hint = /^Please try again in (\d+(?:\.\d+)?)(ms|s|m)\.$/.exec(service?.retryHint || '');
  const seconds = hint ? Math.ceil(Number(hint[1]) * ({ ms: 0.001, s: 1, m: 60 })[hint[2]]) : null;
  const delay = Math.max(headerSeconds ?? -1, seconds ?? -1);
  return delay >= 0 ? delay : null;
}
module.exports = { UPSTREAM_STREAM_RESET, ModelReadError, invalidModelResponse, safeServiceError, modelServiceRecovery, serviceRetryAfter, temporaryRejections };
