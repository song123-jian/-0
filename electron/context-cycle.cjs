'use strict';

// Persist decimal strings so a pending count remains exact even across long
// runs or when one complete tool exchange spans several thresholds.
function normalizePendingTokens(value) {
  return typeof value === 'string' && /^(?:0|[1-9]\d*)$/.test(value) ? value : '0';
}

function normalizeContextCycle(value) {
  if (!/^[a-f0-9]{64}$/.test(value?.scope || '') || typeof value.pendingTokens !== 'string') return null;
  const pendingTokens = normalizePendingTokens(value.pendingTokens);
  const failedAt = normalizePendingTokens(value.failedAt);
  return { scope: value.scope, pendingTokens, ...(failedAt !== '0' && { failedAt }) };
}

function createContextCycle({ pending, initialTokens = 0, failedAt }) {
  let tokens = BigInt(normalizePendingTokens(pending));
  let failedCount = BigInt(normalizePendingTokens(failedAt));
  const due = threshold => Number.isSafeInteger(threshold) && threshold > 0 && tokens >= BigInt(threshold);
  const add = count => {
    if (!Number.isSafeInteger(count) || count < 0) throw Error('Invalid new context token count');
    tokens += BigInt(count);
  };
  add(initialTokens);
  return {
    add,
    snapshot: () => ({ pendingTokens: String(tokens), ...(failedCount && { failedAt: String(failedCount) }) }),
    ready: threshold => due(threshold) && tokens > failedCount,
    failed() { failedCount = tokens; },
    reset(threshold) {
      if (!due(threshold)) return null;
      const cycles = tokens / BigInt(threshold);
      tokens %= BigInt(threshold);
      failedCount = 0n;
      return { startTokens: 0, peakTokens: threshold, remainderTokens: Number(tokens),
        cycles: String(cycles), resetAt: new Date().toISOString() };
    },
  };
}

module.exports = { createContextCycle, normalizeContextCycle };
