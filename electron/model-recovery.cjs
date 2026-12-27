'use strict';

const { randomUUID } = require('node:crypto');
const { setTimeout: sleepTimer } = require('node:timers/promises');
const { normalizeReliability, normalizeModelExecution, stopReason } = require('./model-execution-policy.cjs');

const { temporaryRejections, UPSTREAM_STREAM_RESET } = require('./model-read-error.cjs');

const PRE_SEND_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETDOWN', 'ENETUNREACH', 'EHOSTUNREACH',
  'ERR_NAME_NOT_RESOLVED', 'ERR_CONNECTION_REFUSED', 'ERR_INTERNET_DISCONNECTED', 'ERR_PROXY_CONNECTION_FAILED', 'UND_ERR_CONNECT_TIMEOUT']);

const STREAM_INTERRUPTION_CODES = new Set(['MODEL_STREAM_INTERRUPTED', 'UND_ERR_SOCKET', 'ECONNRESET',
  'ERR_INCOMPLETE_CHUNKED_ENCODING', 'ERR_CONTENT_LENGTH_MISMATCH', 'ERR_CONNECTION_RESET', 'ERR_CONNECTION_CLOSED',
  'ERR_HTTP2_PROTOCOL_ERROR', 'MODEL_FIRST_BYTE_TIMEOUT', 'MODEL_CHUNK_TIMEOUT', 'MODEL_SSE_IDLE']);

const codesMatch = (code, allowed) => typeof code === 'string' && code.split(', ').every(item => allowed.has(item));
const confirmedNotSent = code => codesMatch(code, PRE_SEND_CODES);
// Callers must also verify that successful headers were received and no complete reply or tool batch was committed.
const streamInterrupted = code => codesMatch(code, STREAM_INTERRUPTION_CODES);

function recoveryStop(snapshot) {
  return snapshot?.retryLimit ? 'budget-exhausted' : 'disabled';
}

function recoveryNotice(snapshot, reason) {
  if (reason === 'budget-exhausted') return `自动重连额度已用完（已发起 ${snapshot.retriesStarted}/${snapshot.retryLimit} 次）。`;
  if (reason === 'disabled') return '未启用自动重连。';
  if (reason === 'wait-limit') return '服务要求的等待超过最大重连等待，本轮已停止自动重连。请按服务建议等待后继续原任务。';
  if (reason === 'circuit-open') return '线路处于熔断冷却，本轮未继续重连。';
  if (reason === 'non-retryable') return '本轮未自动重试，请先解决上述问题。';
  return '请求结果未确认，本轮未自动重发。';
}

function streamRecoveryMessage(code, snapshot, reason, message) {
  const detail = code === UPSTREAM_STREAM_RESET ? '上游 HTTP/2 连接被重置，模型响应中断。' : message || '模型响应流中断（' + code + '）。';
  return detail + ' ' + recoveryNotice(snapshot, reason) + '已收到的内容和已完成的操作保留，未完整返回的工具调用没有执行。可点击“继续原任务”从停止处接续。';
}

function createModelRecovery(options = {}) {
  const policy = { ...normalizeModelExecution(options), ...normalizeReliability(options) };
  const { signal: parent, sleep = (ms, signal) => sleepTimer(ms, undefined, { signal }), random = Math.random } = options;
  const recoveryId = randomUUID();
  let retryIndex = 0, lastKind = '', lastCode = '';
  const adaptations = new Set(), started = new Set();
  const limit = policy.autoReconnect ? policy.retryLimit : 0;
  const available = () => !parent?.aborted && retryIndex < limit;
  const retryAfterExceedsLimit = seconds => typeof seconds === 'number' && seconds > policy.reconnectMaxDelaySec;
  const snapshot = () => ({ recoveryId, retryIndex, retryLimit: limit, retriesStarted: started.size, lastKind, lastCode,
    reconnectStrategy: policy.reconnectStrategy, cancelled: Boolean(parent?.aborted) });
  return {
    available, snapshot, retryAfterExceedsLimit,
    startRetry(ticket) {
      if (!parent?.aborted && ticket?.recoveryId === recoveryId && ticket.retryIndex > 0 && ticket.retryIndex <= retryIndex) {
        started.add(ticket.retryIndex);
      }
    },
    adapt(key) {
      if (parent?.aborted || !key || adaptations.has(key)) return false;
      adaptations.add(key);
      return true;
    },
    claim(kind, code) {
      const safe = kind === 'pre-send' ? confirmedNotSent(code) : kind === 'stream' ? streamInterrupted(code) : kind === 'rejected' || kind === 'service' && temporaryRejections.has(code);
      if (!available() || !safe) return false;
      retryIndex++; lastKind = kind; lastCode = code || '';
      return true;
    },
    async wait({ signal, retryAfter, emit = () => {}, ticket = snapshot() } = {}) {
      const scope = parent && signal ? AbortSignal.any([parent, signal]) : parent || signal;
      if (scope?.aborted) throw stopReason(scope);
      if (ticket.recoveryId !== recoveryId || !ticket.retryIndex || ticket.retryIndex > retryIndex) throw Error('无效的重连预算凭据。');
      if (retryAfterExceedsLimit(retryAfter)) {
        throw Object.assign(new Error(recoveryNotice(snapshot(), 'wait-limit')), { code: 'MODEL_RETRY_WAIT_LIMIT', resumable: true });
      }
      const factor = policy.reconnectStrategy === 'fixed' ? 1 : 2 ** (ticket.retryIndex - 1);
      const baseMs = Math.min(policy.reconnectMaxDelaySec, policy.reconnectInitialDelaySec * factor) * 1000;
      const jitter = Math.max(0, Math.min(1, Number(random()) || 0));
      const jitteredMs = Math.min(policy.reconnectMaxDelaySec * 1000, Math.round(baseMs * (0.9 + jitter * 0.2)));
      const delayMs = Math.max(jitteredMs, Number.isSafeInteger(retryAfter) && retryAfter >= 0 ? retryAfter * 1000 : 0);
      emit({ type: 'phase', phase: 'retry', ...ticket, delayMs, retryAfter: retryAfter ?? null });
      try {
        await sleep(delayMs, scope);
        if (scope?.aborted) throw stopReason(scope);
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
  if (responseStarted || networkErrorCode || httpStatus === 408 || httpStatus >= 500) return 'unknown-delivery';
  return httpStatus >= 400 ? 'rejected' : 'request';
}

function modelRequestResult({ status, httpStatus, networkErrorCode, failureStage } = {}) {
  if (status === 'succeeded') return 'completed';
  if (failureStage === 'stream-interrupted' || failureStage === 'response-format' || failureStage === 'response-service') return 'incomplete';
  if (['credentials', 'quota', 'endpoint', 'rejected', 'rate-limit'].includes(failureStage)) return 'rejected';
  if (!httpStatus && confirmedNotSent(networkErrorCode)) return 'not-sent';
  if (httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408) return 'rejected';
  return 'unknown';
}

function parseRetryAfter(header, now = Date.now()) {
  const raw = typeof header === 'string' ? header.trim() : '';
  if (!raw) return null;
  if (/^\d+$/.test(raw)) return Math.min(Number(raw), Number.MAX_SAFE_INTEGER);
  const seconds = Math.ceil((Date.parse(raw) - now) / 1000);
  return /[a-z]{3}/i.test(raw) && Number.isSafeInteger(seconds) ? Math.max(0, seconds) : null;
}

module.exports = { confirmedNotSent, streamInterrupted, recoveryStop, recoveryNotice, streamRecoveryMessage,
  createModelRecovery, modelFailureStage, modelRequestResult, parseRetryAfter };
