'use strict';

const DEFAULT_FAILOVER = Object.freeze({
  enabled: false,
  order: [],
  failureThreshold: 9,
  errorRateThreshold: 0.6,
  errorRateWindow: 20,
  minimumSamples: 10,
  cooldownSec: 60,
  probeSuccesses: 3,
});

const FAILOVER_FIELDS = Object.freeze({
  failureThreshold: [1, 10], errorRateWindow: [10, 100], minimumSamples: [10, 100],
  cooldownSec: [5, 3600], probeSuccesses: [1, 3],
});

function validateFailoverPolicy(value = {}) {
  for (const [key, [min, max]] of Object.entries(FAILOVER_FIELDS)) {
    if (value[key] !== undefined && (!Number.isSafeInteger(value[key]) || value[key] < min || value[key] > max)) {
      throw Error('备用线路参数 ' + key + ' 必须是 ' + min + '—' + max + ' 范围内的整数。');
    }
  }
  if (value.errorRateThreshold !== undefined && (typeof value.errorRateThreshold !== 'number'
    || !Number.isFinite(value.errorRateThreshold) || value.errorRateThreshold < 0.1 || value.errorRateThreshold > 1)) {
    throw Error('备用线路错误率阈值必须在 10%—100% 范围内。');
  }
  if ((value.minimumSamples ?? DEFAULT_FAILOVER.minimumSamples) > (value.errorRateWindow ?? DEFAULT_FAILOVER.errorRateWindow)) {
    throw Error('最小样本数不能超过错误率统计窗口。');
  }
}

function bounded(value, min, max, fallback) {
  return Number.isSafeInteger(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

function normalizeFailoverPolicy(input = {}, serviceIds = []) {
  const allowed = new Set(serviceIds.filter(id => typeof id === 'string'));
  const order = Array.isArray(input.order)
    ? [...new Set(input.order.filter(id => typeof id === 'string' && (!allowed.size || allowed.has(id))))]
    : [];
  const errorRateWindow = bounded(input.errorRateWindow, 10, 100, DEFAULT_FAILOVER.errorRateWindow);
  return {
    enabled: input.enabled === true,
    order,
    failureThreshold: bounded(input.failureThreshold, 1, 10, DEFAULT_FAILOVER.failureThreshold),
    errorRateThreshold: typeof input.errorRateThreshold === 'number' && input.errorRateThreshold >= 0.1 && input.errorRateThreshold <= 1
      ? input.errorRateThreshold : DEFAULT_FAILOVER.errorRateThreshold,
    errorRateWindow,
    minimumSamples: bounded(input.minimumSamples, 10, errorRateWindow, Math.min(DEFAULT_FAILOVER.minimumSamples, errorRateWindow)),
    cooldownSec: bounded(input.cooldownSec, 5, 3600, DEFAULT_FAILOVER.cooldownSec),
    probeSuccesses: bounded(input.probeSuccesses, 1, 3, DEFAULT_FAILOVER.probeSuccesses),
  };
}

function isFailoverEligibleFailure(failure = {}) {
  if (failure.cancelled || failure.userCancelled || failure.aborted) return false;
  const status = Number(failure.httpStatus ?? failure.status);
  if ([400, 401, 403, 404, 409, 422].includes(status) || failure.authentication || failure.auth || failure.parameter) return false;
  if (failure.resultUnknown || failure.responseStarted || failure.readingCompletion) return false;
  return Boolean(failure.confirmedNotSent !== false && (failure.transient || failure.code || status >= 500 || status === 429));
}


function createFailoverController(policy = {}, { now = () => Date.now() } = {}) {
  const normalized = normalizeFailoverPolicy(policy);
  const states = new Map();
  const stateFor = id => {
    let state = states.get(id);
    if (!state) {
      state = { failures: 0, outcomes: [], openUntil: 0, probes: 0, probeInFlight: false, generation: 0 };
      states.set(id, state);
    }
    return state;
  };
  const reset = (state, openUntil) => {
    state.failures = state.probes = 0;
    state.probeInFlight = false;
    state.openUntil = openUntil;
    state.generation++;
  };
  const reopen = state => reset(state, now() + normalized.cooldownSec * 1000);
  const allow = state => state.openUntil <= now() && !state.probeInFlight;
  return {
    policy: normalized,
    eligible(serviceId) {
      return Boolean(normalized.enabled && serviceId && allow(stateFor(serviceId)));
    },
    begin(serviceId, { backup = false } = {}) {
      if (!normalized.enabled || !serviceId) return null;
      const state = stateFor(serviceId);
      if (backup && !allow(state)) return null;
      // A directly selected connection does not bypass the backup circuit or count as a probe.
      if (!backup && state.openUntil) return { finish: () => null };
      const probe = backup && state.openUntil !== 0;
      if (probe) state.probeInFlight = true;
      const generation = state.generation;
      let settled = false;
      return {
        finish(outcome) {
          if (settled || generation !== state.generation) return null;
          settled = true;
          if (!probe) {
            if (outcome === 'success' || outcome === 'pre-send-failure' || outcome === 'response-failure') {
              state.outcomes.push(outcome === 'success');
              if (state.outcomes.length > normalized.errorRateWindow) state.outcomes.shift();
            }
            if (outcome === 'success') state.failures = 0;
            if (outcome === 'pre-send-failure' || outcome === 'response-failure') state.failures++;
            const enoughSamples = state.outcomes.length >= normalized.minimumSamples;
            const errorRate = state.outcomes.length
              ? state.outcomes.filter(success => !success).length / state.outcomes.length : 0;
            if (state.failures >= normalized.failureThreshold
              || enoughSamples && errorRate > normalized.errorRateThreshold) reopen(state);
            return null;
          }
          state.probeInFlight = false;
          if (outcome === 'ignored') return null;
          const required = normalized.probeSuccesses;
          if (outcome !== 'success') {
            reopen(state);
            return { state: 'open', successes: 0, required };
          }
          const successes = ++state.probes;
          if (successes < required) return { state: 'half-open', successes, required };
          reset(state, 0);
          state.outcomes = [];
          return { state: 'closed', successes, required };
        },
      };
    },
    next(currentServiceId, candidates = []) {
      if (!normalized.enabled) return null;
      const ordered = [...candidates].filter(candidate => normalized.order.includes(candidate?.id)).sort((a, b) => normalized.order.indexOf(a.id) - normalized.order.indexOf(b.id));
      for (const candidate of ordered) {
        if (!candidate || candidate.id === currentServiceId || !this.eligible(candidate.id)) continue;
        return candidate;
      }
      return null;
    },
    snapshot() { return [...states].map(([serviceId, { failures, openUntil, probes }]) => ({ serviceId, failures, openUntil, probes })); },
  };
}

module.exports = { DEFAULT_FAILOVER, validateFailoverPolicy, normalizeFailoverPolicy, isFailoverEligibleFailure, createFailoverController };



