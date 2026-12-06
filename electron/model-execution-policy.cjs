const EXECUTION_FIELDS = Object.freeze({
  responseHeaderTimeoutSec: { min: 1, max: 86400, default: 300 },
  responseChunkTimeoutSec: { min: 1, max: 86400, default: 900 },
  sseIdleTimeoutSec: { min: 1, max: 86400, default: 300 },
  requestTotalTimeoutSec: { min: 0, max: 86400, default: 0 },
  subagentStallTimeoutSec: { min: 1, max: 86400, default: 600 },
  sameTaskAttempts: { min: 1, max: 10, default: 10 },
  subagentMaxConcurrent: { min: 1, max: 6, default: 2 },
});

const MODEL_TIMEOUT_LABELS = Object.freeze({
  MODEL_HEADERS_TIMEOUT: '等待响应头超时',
  MODEL_CHUNK_TIMEOUT: '响应数据块间隔超时',
  MODEL_SSE_IDLE: 'SSE 流空闲超时',
  MODEL_REQUEST_TOTAL_TIMEOUT: 'HTTP 请求总时限',
  MODEL_SUBAGENT_STALL: '子任务停滞保护',
});

function executionValue(key, value) {
  const field = EXECUTION_FIELDS[key];
  return Number.isSafeInteger(value) ? Math.max(field.min, Math.min(field.max, value)) : field.default;
}

function normalizeModelExecution(value = {}) {
  return Object.fromEntries(Object.keys(EXECUTION_FIELDS).map(key => [key, executionValue(key, value[key])]));
}

function modelRequestTimeouts(value = {}) {
  return { headersMs: executionValue('responseHeaderTimeoutSec', value.responseHeaderTimeoutSec) * 1000,
    chunkMs: executionValue('responseChunkTimeoutSec', value.responseChunkTimeoutSec) * 1000,
    sseIdleMs: executionValue('sseIdleTimeoutSec', value.sseIdleTimeoutSec) * 1000,
    totalMs: executionValue('requestTotalTimeoutSec', value.requestTotalTimeoutSec) * 1000 };
}

function stopReason(signal) {
  return signal?.reason instanceof Error && signal.reason.name !== 'AbortError' ? signal.reason : new Error('任务已停止。');
}

function abortable(signal, work) {
  if (!signal) return Promise.resolve().then(work);
  if (signal.aborted) return Promise.reject(stopReason(signal));
  return new Promise((resolve, reject) => {
    const stop = () => { signal.removeEventListener('abort', stop); reject(stopReason(signal)); };
    signal.addEventListener('abort', stop, { once: true });
    Promise.resolve().then(() => {
      if (signal.aborted) throw stopReason(signal);
      return work();
    }).then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

function createModelWatchdog(parent) {
  const controller = new AbortController(), timers = new Map();
  const clear = key => { clearTimeout(timers.get(key)); timers.delete(key); };
  const close = () => { for (const key of timers.keys()) clear(key); parent?.removeEventListener('abort', stop); };
  const abort = reason => { close(); controller.abort(reason); };
  const stop = () => abort(stopReason(parent));
  if (parent?.aborted) stop(); else parent?.addEventListener('abort', stop, { once: true });
  function arm(key, ms, error, isPaused) {
    clear(key);
    if (controller.signal.aborted || !Number.isFinite(ms) || ms <= 0) return;
    timers.set(key, setTimeout(() => {
      if (isPaused?.()) arm(key, ms, error, isPaused);
      else abort(error);
    }, ms));
  }
  return { signal: controller.signal, arm, clear, close };
}

const modelTimeout = (code, message) => Object.assign(new Error(message), { code, timeout: true, retryable: true });

function createModelWorkPool(initialLimit) {
  let limit = executionValue('subagentMaxConcurrent', initialLimit), running = 0;
  const queue = new Set();
  const drain = () => {
    for (const waiter of queue) {
      if (running >= limit) break;
      queue.delete(waiter);
      waiter.signal?.removeEventListener('abort', waiter.stop);
      running++;
      let released = false;
      waiter.resolve(() => { if (!released) { released = true; running--; drain(); } });
    }
  };
  return {
    setLimit(value) { limit = executionValue('subagentMaxConcurrent', value); drain(); },
    acquire(signal) {
      if (signal?.aborted) return Promise.reject(stopReason(signal));
      return new Promise((resolve, reject) => {
        const waiter = { resolve, signal, stop: () => { queue.delete(waiter); reject(stopReason(signal)); } };
        queue.add(waiter); signal?.addEventListener('abort', waiter.stop, { once: true }); drain();
      });
    },
  };
}

module.exports = { EXECUTION_FIELDS, MODEL_TIMEOUT_LABELS, executionValue, normalizeModelExecution, modelRequestTimeouts, stopReason, abortable, createModelWatchdog, modelTimeout, createModelWorkPool };
