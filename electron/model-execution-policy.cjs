const EXECUTION_FIELDS = Object.freeze({
  responseHeaderTimeoutSec: { min: 1, max: 86400, default: 300 },
  responseChunkTimeoutSec: { min: 1, max: 86400, default: 900 },
  // Keep the legacy idle-window default. A stream heartbeat is not model progress, so the watchdog still distinguishes SSE-idle from chunk gaps.
  sseIdleTimeoutSec: { min: 1, max: 86400, default: 300 },
  initialResponseTimeoutSec: { min: 1, max: 86400, default: 300 },
  reconnectInitialDelaySec: { min: 1, max: 300, default: 1 },
  reconnectMaxDelaySec: { min: 1, max: 3600, default: 30 },
  requestTotalTimeoutSec: { min: 0, max: 86400, default: 0 },
  subagentStallTimeoutSec: { min: 1, max: 86400, default: 600 },
  sameTaskAttempts: { min: 1, max: 10, default: 10 },
  subagentMaxConcurrent: { min: 1, max: 6, default: 2 },
});

const RELIABILITY_DEFAULTS = Object.freeze({ retryLimit: 5, autoReconnect: true, failoverEnabled: false, reconnectStrategy: 'exponential' });

// Loading old settings is additive and never rewrites credentials or explicit timeouts.
function normalizeReliability(value = {}) {
  return { ...RELIABILITY_DEFAULTS,
    retryLimit: Number.isSafeInteger(value.retryLimit) ? Math.max(0, Math.min(5, value.retryLimit)) : 5,
    failoverEnabled: value.failoverEnabled === true,
    autoReconnect: typeof value.autoReconnect === 'boolean' ? value.autoReconnect : true,
    reconnectStrategy: ['exponential', 'fixed'].includes(value.reconnectStrategy) ? value.reconnectStrategy : 'exponential' };
}

// Explicit saves/imports must not silently normalize an invalid draft.
function validateModelExecution(value = {}) {
  for (const [key, field] of Object.entries({ ...EXECUTION_FIELDS, retryLimit: { min: 0, max: 5 } })) {
    if (value[key] !== undefined && (!Number.isSafeInteger(value[key]) || value[key] < field.min || value[key] > field.max)) {
      throw Error('参数 ' + key + ' 必须是 ' + field.min + '—' + field.max + ' 范围内的整数。');
    }
  }
  if (value.failoverEnabled !== undefined && typeof value.failoverEnabled !== 'boolean') throw Error('备用线路参数必须是布尔值。');
  if (value.autoReconnect !== undefined && typeof value.autoReconnect !== 'boolean') throw Error('自动重连参数必须是布尔值。');
  if (value.reconnectStrategy !== undefined && !['exponential', 'fixed'].includes(value.reconnectStrategy)) throw Error('重连间隔策略参数无效。');
  const initial = value.reconnectInitialDelaySec ?? EXECUTION_FIELDS.reconnectInitialDelaySec.default;
  const maximum = value.reconnectMaxDelaySec ?? EXECUTION_FIELDS.reconnectMaxDelaySec.default;
  if (maximum < initial) throw Error('最大重连等待不能小于首次重连等待。');
  return value;
}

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
  return { initialSseIdleMs: executionValue('initialResponseTimeoutSec', value.initialResponseTimeoutSec) * 1000, headersMs: executionValue('responseHeaderTimeoutSec', value.responseHeaderTimeoutSec) * 1000,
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

const PRIORITY_ADVANCE_MS = 60_000;

function createModelWorkPool(initialLimit, { maxWaiting = Infinity, now = () => performance.now() } = {}) {
  let limit = executionValue('subagentMaxConcurrent', initialLimit), running = 0;
  const queue = new Set();
  function drain() {
    while (running < limit) {
      let next;
      for (const waiter of queue) {
        if (waiter.ready && !waiter.ready()) continue;
        if (!next || waiter.rank < next.rank) next = waiter;
      }
      if (!next) return;
      queue.delete(next);
      next.signal?.removeEventListener('abort', next.stop);
      running++;
      let released = false;
      next.resolve(() => {
        if (released) return;
        released = true;
        running--;
        drain();
      });
    }
  }
  return {
    drain,
    setLimit(value) { limit = executionValue('subagentMaxConcurrent', value); drain(); },
    acquire(signal, { priority, ready } = {}) {
      if (signal?.aborted) return Promise.reject(stopReason(signal));
      if (queue.size >= maxWaiting) return Promise.reject(new Error('等待执行的任务过多，请稍后重试。'));
      return new Promise((resolve, reject) => {
        // Fixed ordering keys let a normal task aged by one minute outrank later high-priority tasks.
        const rank = now() - (priority === 'high' ? PRIORITY_ADVANCE_MS : 0);
        const waiter = { resolve, signal, rank, ready, stop: () => {
          queue.delete(waiter);
          reject(stopReason(signal));
        } };
        queue.add(waiter);
        signal?.addEventListener('abort', waiter.stop, { once: true });
        drain();
      });
    },
  };
}

module.exports = { RELIABILITY_DEFAULTS, normalizeReliability, validateModelExecution, EXECUTION_FIELDS, MODEL_TIMEOUT_LABELS, executionValue, normalizeModelExecution, modelRequestTimeouts, stopReason, abortable, createModelWatchdog, modelTimeout, createModelWorkPool };
