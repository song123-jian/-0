'use strict';

const PRE_SEND_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETDOWN', 'ENETUNREACH', 'EHOSTUNREACH',
  'ERR_NAME_NOT_RESOLVED', 'ERR_CONNECTION_REFUSED', 'ERR_INTERNET_DISCONNECTED', 'ERR_PROXY_CONNECTION_FAILED', 'UND_ERR_CONNECT_TIMEOUT']);

function confirmedNotSent(code) {
  return typeof code === 'string' && code.split(', ').every(item => PRE_SEND_CODES.has(item));
}

function createModelRecovery() {
  let used = false;
  return {
    available: () => !used,
    claim(kind, code) {
      if (used || (kind === 'pre-send' ? !confirmedNotSent(code) : kind !== 'rejected')) return false;
      used = true;
      return true;
    },
  };
}

function modelFailureStage({ status, httpStatus, networkErrorCode, transport, responseStarted } = {}) {
  if (status === 'cancelled' || status === 'steered' || status === 'succeeded') return '';
  if ([401, 403].includes(httpStatus)) return 'credentials';
  if (httpStatus === 429) return 'rate-limit';
  if (httpStatus === 404) return 'endpoint';
  if (transport === 'proxy' && (!httpStatus && confirmedNotSent(networkErrorCode) || httpStatus === 407)) return 'proxy';
  if (confirmedNotSent(networkErrorCode)) return 'connection';
  if (responseStarted || networkErrorCode || httpStatus >= 500) return 'unknown-delivery';
  return httpStatus >= 400 ? 'rejected' : 'request';
}

function parseRetryAfter(header, now = Date.now()) {
  if (typeof header !== 'string' || !header.trim()) return null;
  const seconds = /^\d+$/.test(header) ? Number(header) : Math.ceil((Date.parse(header) - now) / 1000);
  return Number.isSafeInteger(seconds) && seconds >= 0 ? seconds : null;
}

module.exports = { confirmedNotSent, createModelRecovery, modelFailureStage, parseRetryAfter };
