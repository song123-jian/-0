const HTTP2_PROTOCOL_ERROR = 'ERR_HTTP2_PROTOCOL_ERROR';
const TRANSIENT_HTTP_STATUSES = new Set([429, 502, 503, 504, 524]);
const GATEWAY_FALLBACK_HTTP_STATUSES = new Set([502, 503, 504]);
const TRANSIENT_NETWORK_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', HTTP2_PROTOCOL_ERROR,
  'ERR_INCOMPLETE_CHUNKED_ENCODING', 'ERR_CONTENT_LENGTH_MISMATCH', 'ENETDOWN', 'ENETUNREACH', 'EHOSTUNREACH', 'ERR_INTERNET_DISCONNECTED', 'ERR_NAME_NOT_RESOLVED',
  'ERR_CONNECTION_RESET', 'ERR_CONNECTION_CLOSED', 'ERR_CONNECTION_REFUSED', 'ERR_EMPTY_RESPONSE', 'ERR_CONNECTION_TIMED_OUT', 'ERR_TIMED_OUT', 'ERR_PROXY_CONNECTION_FAILED']);
const isTransientNetworkCode = code => TRANSIENT_NETWORK_CODES.has(code);
function networkFailure(error) {
  const codes = new Set(), seen = new Set(), pending = [error];
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== 'object' || seen.has(item)) continue;
    seen.add(item);
    if (typeof item.code === 'string' && /^[A-Z][A-Z0-9_]+$/.test(item.code)) codes.add(item.code);
    const chromiumCode = typeof item.message === 'string' ? item.message.match(/\bnet::(ERR_[A-Z0-9_]+)\b/)?.[1] : null;
    if (chromiumCode) codes.add(chromiumCode);
    if (item.cause) pending.push(item.cause);
    if (Array.isArray(item.errors)) pending.push(...item.errors);
  }
  const transient = codes.size > 0 && [...codes].every(isTransientNetworkCode);
  if (!codes.size && !(error instanceof TypeError && /fetch failed/i.test(error.message || ''))) return null;
  const detail = codes.size ? [...codes].join(', ') : 'fetch failed';
  return { transient, code: detail, message: `模型网络请求失败（${detail}）。请检查网络、代理和服务可用性；已完成的操作与工具结果保留。` };
}
function isLegacyRecoverableNetworkMessage(message) {
  if (message === '模型响应流提前中断；尚未执行本轮未完整返回的操作。') return true;
  if (typeof message !== 'string') return false;
  const codes = /^模型网络请求失败（([A-Z0-9_, ]+)）。请检查网络、代理和服务可用性；已完成的操作与工具结果保留。$/u.exec(message)?.[1];
  return Boolean(codes && codes.split(', ').every(isTransientNetworkCode));
}

module.exports = { networkFailure, isTransientNetworkCode, isLegacyRecoverableNetworkMessage, HTTP2_PROTOCOL_ERROR, TRANSIENT_HTTP_STATUSES, GATEWAY_FALLBACK_HTTP_STATUSES };
