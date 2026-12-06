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
const knownCodes = new Set(['context_length_exceeded', 'insufficient_quota', 'usage_not_included', 'usage_limit_reached',
  'server_is_overloaded', 'invalid_prompt', 'rate_limit_exceeded', 'retryable_error', 'flex_unavailable', 'server_error']);
const codeFor = value => knownCodes.has(value) ? value : value === 'overloaded_error' ? 'server_is_overloaded' : undefined;
function safeServiceError(error) {
  const code = codeFor(error?.code) || codeFor(error?.type);
  const delay = code === 'rate_limit_exceeded' && typeof error?.message === 'string'
    ? /try again in (\d{1,8}(?:\.\d{1,6})?)(ms|s|m)\b/i.exec(error.message.slice(0, 4096)) : null;
  return { code, ...(codeFor(error?.type) && { type: codeFor(error.type) }),
    ...(delay && { retryHint: 'Please try again in ' + delay[1] + delay[2].toLowerCase() + '.' }) };
}
module.exports = { ModelReadError, invalidModelResponse, safeServiceError };
