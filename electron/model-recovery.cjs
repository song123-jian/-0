'use strict';

const { randomUUID } = require('node:crypto');
const { setTimeout: sleepTimer } = require('node:timers/promises');
const { normalizeReliability, normalizeModelExecution, stopReason } = require('./model-execution-policy.cjs');

const PRE_SEND_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETDOWN', 'ENETUNREACH', 'EHOSTUNREACH',
  'ERR_NAME_NOT_RESOLVED', 'ERR_CONNECTION_REFUSED', 'ERR_INTERNET_DISCONNECTED', 'ERR_PROXY_CONNECTION_FAILED', 'UND_ERR_CONNECT_TIMEOUT']);

const STREAM_INTERRUPTION_CODES = new Set(['MODEL_STREAM_INTERRUPTED', 'UND_ERR_SOCKET', 'ECONNRESET',
  'ERR_INCOMPLETE_CHUNKED_ENCODING', 'ERR_CONTENT_LENGTH_MISMATCH', 'ERR_CONNECTION_RESET', 'ERR_CONNECTION_CLOSED',
  'ERR_HTTP2_PROTOCOL_ERROR', 'MODEL_CHUNK_TIMEOUT', 'MODEL_SSE_IDLE']);

const codesMatch = (code, allowed) => typeof code === 'string' && code.split(', ').every(item => allowed.has(item));
const confirmedNotSent = code => codesMatch(code, PRE_SEND_CODES);
// Callers must also verify that successful headers were received and no complete reply or tool batch was committed.
const streamInterrupted = code => codesMatch(code, STREAM_INTERRUPTION_CODES);

function recoveryStop(snapshot) {
  return snapshot?.retryLimit ? 'budget-exhausted' : 'disabled';
}

function streamRecoveryMessage(code, snapshot, reason) {
  const end = reason === 'budget-exhausted' ? `自动重连已用完 ${snapshot.retryIndex}/${snapshot.retryLimit} 次。`
    : reason === 'disabled' ? '未启用自动重连。' : '本轮未继续自动重连。';
  return `模型响应流中断（${code}）。${end}已收到的内容和已完成的操作保留，未完整返回的工具调用没有执行。可发送“继续”接续。`;
}

function createModelRecovery(options = {}) {
  const policy = { ...normalizeModelExecution(options), ...normalizeReliability(options) };
  const { signal: parent, sleep = (ms, signal) => sleepTimer(ms, undefined, { signal }) } = options;
  const recoveryId = randomUUID();
  let retryIndex = 0, lastKind = '', lastCode = '';
  const adaptations = new Set();
  const limit = policy.autoReconnect ? policy.retryLimit : 0;
  const available = () => !parent?.aborted && retryIndex < limit;
  const snapshot = () => ({ recoveryId, retryIndex, retryLimit: limit, lastKind, lastCode,
    reconnectStrategy: policy.reconnectStrategy, cancelled: Boolean(parent?.aborted) });
  return {
    available, snapshot,
    adapt(key) {
      if (parent?.aborted || !key || adaptations.has(key)) return false;
      adaptations.add(key);
      return true;
    },
    claim(kind, code) {
      const safe = kind === 'pre-send' ? confirmedNotSent(code) : kind === 'stream' ? streamInterrupted(code) : kind === 'rejected';
      if (!available() || !safe) return false;
      retryIndex++; lastKind = kind; lastCode = code || '';
      return true;
    },
    async wait({ signal, retryAfter, emit = () => {}, ticket = snapshot() } = {}) {
      const scope = parent && signal ? AbortSignal.any([parent, signal]) : parent || signal;
      if (scope?.aborted) throw stopReason(scope);
      if (ticket.recoveryId !== recoveryId || !ticket.retryIndex || ticket.retryIndex > retryIndex) throw Error('无效的重连预算凭据。');
      const factor = policy.reconnectStrategy === 'fixed' ? 1 : 2 ** (ticket.retryIndex - 1);
      const delayMs = Math.max(Math.min(policy.reconnectMaxDelaySec, policy.reconnectInitialDelaySec * factor),
        Number.isSafeInteger(retryAfter) && retryAfter >= 0 ? retryAfter : 0) * 1000;
      emit({ type: 'phase', phase: 'retry', ...ticket, delayMs, retryAfter: retryAfter ?? null });
      try {
        // Long Retry-After values must not overflow a platform timer into a 1ms wait.
        for (let remaining = delayMs; remaining > 0; remaining -= Math.min(remaining, 2147483647)) {
          await sleep(Math.min(remaining, 2147483647), scope);
          if (scope?.aborted) throw stopReason(scope);
        }
      } catch (error) { if (scope?.aborted) throw stopReason(scope); throw error; }
    },
  };
}

function modelFailureStage({ status, httpStatus, networkErrorCode, transport, responseStarted, streamIncomplete } = {}) {
  if (status === 'cancelled' || status === 'steered' || status === 'succeeded') return '';
  if ([401, 403].includes(httpStatus)) return 'credentials';
  if (httpStatus === 429) return 'rate-limit';
  if (streamIncomplete) return 'stream-interrupted';
  if (httpStatus === 404) return 'endpoint';
  if (transport === 'proxy' && (!httpStatus && confirmedNotSent(networkErrorCode) || httpStatus === 407)) return 'proxy';
  if (confirmedNotSent(networkErrorCode)) return 'connection';
  if (responseStarted || networkErrorCode || httpStatus >= 500) return 'unknown-delivery';
  return httpStatus >= 400 ? 'rejected' : 'request';
}

function modelRequestResult({ status, httpStatus, networkErrorCode, failureStage } = {}) {
  if (status === 'succeeded') return 'completed';
  if (failureStage === 'stream-interrupted' || failureStage === 'response-format' || failureStage === 'response-service') return 'incomplete';
  if (!httpStatus && confirmedNotSent(networkErrorCode)) return 'not-sent';
  if (httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408) return 'rejected';
  return 'unknown';
}

function parseRetryAfter(header, now = Date.now()) {
  if (typeof header !== 'string' || !header.trim()) return null;
  const seconds = /^\d+$/.test(header) ? Number(header) : Math.ceil((Date.parse(header) - now) / 1000);
  return Number.isSafeInteger(seconds) && seconds >= 0 ? seconds : null;
}

module.exports = { confirmedNotSent, streamInterrupted, recoveryStop, streamRecoveryMessage,
  createModelRecovery, modelFailureStage, modelRequestResult, parseRetryAfter };
