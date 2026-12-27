const fs = require('node:fs/promises');
const path = require('node:path');
const { normalizeServiceLimits } = require('./service-limits.cjs');
const crypto = require('node:crypto');
const { MODEL_MODES } = require('./model-modes.cjs');
const { MODEL_TIMEOUT_LABELS } = require('./model-execution-policy.cjs');
const { isTransientNetworkCode } = require('./model-network-errors.cjs');
const { safeServiceError } = require('./model-read-error.cjs');
const { inputBudget } = require('./context-budget.cjs');
const USAGE_ROLES = new Set(MODEL_MODES.map(mode => mode.role));
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const isUsageId = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const groups = ['primary', 'collaboration', 'compact'];
const failureStages = ['credentials', 'quota', 'rate-limit', 'endpoint', 'proxy', 'connection', 'unknown-delivery', 'rejected', 'response-format', 'stream-interrupted', 'response-service', 'request'];
const transports = ['proxy', 'direct', 'system'];
const cost = value => Number.isFinite(value) && value >= 0 ? value : null;
const tokens = ['inputTokens', 'outputTokens', 'totalTokens'];
const numbers = ['requests', 'succeeded', 'reported', 'estimated', 'retries', 'transportSwitches', 'cachedInputTokens',
  'cacheWriteInputTokens', 'cacheMeasuredInputTokens', 'inputComparisons', 'estimatedComparedInputTokens', 'reportedComparedInputTokens', ...tokens];
function normalizeUsageGroup(value) {
  return { ...Object.fromEntries(numbers.map(key => [key, count(value?.[key]) ?? 0])), estimatedCost: cost(value?.estimatedCost) };
}
function recoveryDetails(value) {
  const out = {};
  if (['completed', 'incomplete', 'not-sent', 'rejected', 'unknown'].includes(value.requestResult)) out.requestResult = value.requestResult;
  if (['budget-exhausted', 'disabled', 'cancelled', 'deadline', 'wait-limit', 'retry-unsafe', 'non-retryable', 'circuit-open'].includes(value.recoveryStopReason)) out.recoveryStopReason = value.recoveryStopReason;
  if (typeof value.responseHeadersReceived === 'boolean') out.responseHeadersReceived = value.responseHeadersReceived;
  for (const key of ['lastChunkMs', 'lastProgressMs', 'responseHeadersMs']) if (count(value[key]) !== null) out[key] = value[key];
  if (typeof value.lastChunkAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.lastChunkAt) && Number.isFinite(Date.parse(value.lastChunkAt))) out.lastChunkAt = value.lastChunkAt;
  if (count(value.retryLimit) !== null && value.retryLimit <= 10 && count(value.retryIndex) !== null && value.retryIndex <= value.retryLimit) {
    out.retryIndex = value.retryIndex; out.retryLimit = value.retryLimit;
    if (count(value.retriesStarted) !== null && value.retriesStarted <= value.retryIndex) out.retriesStarted = value.retriesStarted;
  }
  const serviceCode = safeServiceError({ code: value.serviceErrorCode }).code;
  if (serviceCode) out.serviceErrorCode = serviceCode;
  const code = value.networkErrorCode;
  if (typeof code === 'string' && (Object.hasOwn(MODEL_TIMEOUT_LABELS, code) || code === 'MODEL_STREAM_INTERRUPTED'
    || code.length <= 512 && code.split(', ').every(isTransientNetworkCode))) out.networkErrorCode = code;
  return out;
}
function normalizeFailure(value) {
  if (!failureStages.includes(value?.failureStage)) return null;
  return { failureStage: value.failureStage, httpStatus: count(value.httpStatus), retryAfter: count(value.retryAfter), ...recoveryDetails(value) };
}
function normalizeTurnUsage(value) {
  if (!value || typeof value !== 'object') return null;
  return { ...normalizeUsageGroup(value), groups: Object.fromEntries(groups.map(key => [key, normalizeUsageGroup(value.groups?.[key])])),
    firstTextMs: count(value.firstTextMs), failure: normalizeFailure(value.failure) };
}
function normalizePricing(value) {
  const inputRate = cost(value?.inputRate), outputRate = cost(value?.outputRate);
  const cacheReadRate = cost(value?.cacheReadRate), cacheWriteRate = cost(value?.cacheWriteRate);
  return inputRate !== null && outputRate !== null ? { inputRate, outputRate,
    ...(cacheReadRate !== null && { cacheReadRate }), ...(cacheWriteRate !== null && { cacheWriteRate }) } : null;
}
function priceUsage(usage, pricing) {
  if (!usage || !pricing) return null;
  const { cacheReadRate, cacheWriteRate, inputRate, outputRate } = pricing;
  const cached = cacheReadRate === undefined ? 0 : usage.cachedInputTokens;
  const written = cacheWriteRate === undefined ? 0 : usage.cacheWriteInputTokens;
  if (cached === undefined || written === undefined || cached + written > usage.inputTokens) return null;
  const ordinary = usage.inputTokens - cached - written;
  return cost((ordinary * inputRate + cached * (cacheReadRate ?? 0) + written * (cacheWriteRate ?? 0)
    + usage.outputTokens * outputRate) / 1e6);
}
function normalizeUsage(value) {
  if (!value || typeof value !== 'object') return null;
  const inputTokens = count(value.prompt_tokens ?? value.input_tokens ?? value.inputTokens);
  const outputTokens = count(value.completion_tokens ?? value.output_tokens ?? value.outputTokens);
  if (inputTokens === null || outputTokens === null) return null;
  const details = {
    cachedInputTokens: value.prompt_tokens_details?.cached_tokens ?? value.input_tokens_details?.cached_tokens ?? value.cachedInputTokens,
    cacheWriteInputTokens: value.prompt_tokens_details?.cache_write_tokens ?? value.input_tokens_details?.cache_write_tokens ?? value.cacheWriteInputTokens,
    reasoningOutputTokens: value.completion_tokens_details?.reasoning_tokens ?? value.output_tokens_details?.reasoning_tokens ?? value.reasoningOutputTokens,
  };
  if ((details.cachedInputTokens || 0) + (details.cacheWriteInputTokens || 0) > inputTokens) {
    delete details.cachedInputTokens;
    delete details.cacheWriteInputTokens;
  }
  return { inputTokens, outputTokens, totalTokens: count(value.total_tokens ?? value.totalTokens) ?? inputTokens + outputTokens,
    ...Object.fromEntries(Object.entries(details).filter(([key, tokens]) => count(tokens) !== null && (key !== 'cachedInputTokens' || tokens <= inputTokens))) };
}
function createTurnUsage(previous) {
  const seen = new Set();
  const summary = normalizeTurnUsage(previous) || normalizeTurnUsage({});
  return {
    add(input) {
      if (!isUsageId(input.callId) || seen.has(input.callId) || !groups.includes(input.kind)) return false;
      seen.add(input.callId);
      const usage = normalizeUsage(input.usage), amount = priceUsage(usage, normalizePricing(input.pricing));
      for (const group of [summary, summary.groups[input.kind]]) {
        group.requests++;
        if (input.status === 'succeeded') group.succeeded++;
        if (input.retry) group.retries++;
        if (input.transportFallback) group.transportSwitches++;
        if (usage) {
          group.reported++;
          for (const key of tokens) group[key] += usage[key];
          if (Number.isSafeInteger(usage.cachedInputTokens)) {
            group.cacheMeasuredInputTokens += usage.inputTokens;
            group.cachedInputTokens += usage.cachedInputTokens;
          }
          if (Number.isSafeInteger(usage.cacheWriteInputTokens)) group.cacheWriteInputTokens += usage.cacheWriteInputTokens;
          const estimate = count(input.contextCompression?.sentTokens);
          if (input.kind !== 'compact' && estimate > 0 && usage.inputTokens > 0 && input.status === 'succeeded') {
            group.inputComparisons++;
            group.estimatedComparedInputTokens += estimate;
            group.reportedComparedInputTokens += usage.inputTokens;
          }
        }
        if (amount !== null) { group.estimated++; group.estimatedCost = (group.estimatedCost ?? 0) + amount; }
      }
      if (input.kind === 'primary') {
        summary.firstTextMs ??= count(input.firstVisibleTextMs ?? input.firstTextMs);
        summary.failure = normalizeFailure(input);
      }
      return true;
    },
    snapshot: () => normalizeTurnUsage(summary),
  };
}
function createUsageLedger(file) {
  let records; let queue = Promise.resolve();
  const ensure = async () => { if (records) return; try { const value = JSON.parse(await fs.readFile(file, 'utf8')); if (!Array.isArray(value)) throw Error('Invalid usage ledger'); records = value.slice(-1000); } catch (e) { if (e.code !== 'ENOENT') throw new Error('用量记录无法读取，原文件已保留。'); records = []; } };
  return {
    record(input) {
      const operation = queue.then(async () => {
        await ensure();
        const linked = isUsageId(input.turnId) && isUsageId(input.callId);
        if (linked && records.some(row => row.turnId === input.turnId && row.callId === input.callId)) return false;
        const localBudget = input.type === 'context-budget' && input.requestResult === 'not-sent' && input.contextCompression?.overBudget === true;
        const record = { at: new Date().toISOString(), model: String(input.model || '').slice(0, 200), status: ['succeeded', 'failed', 'cancelled', 'steered'].includes(input.status) ? input.status : 'failed', durationMs: count(Math.round(input.durationMs)) ?? 0, firstTokenMs: count(input.firstTokenMs), httpStatus: count(input.httpStatus), usage: normalizeUsage(input.usage) };
        if (linked) { record.turnId = input.turnId; record.callId = input.callId; }
        if (localBudget) Object.assign(record, { localBudget: true, status: 'blocked', requestResult: 'not-sent', usage: null });
        if (groups.includes(input.kind)) record.kind = input.kind;
        if (input.retry === true) record.retry = true;
        if (input.transportFallback) record.transportFallback = true;
        if (transports.includes(input.transport)) record.transport = input.transport;
        const limits = normalizeServiceLimits(input.serviceLimits);
        if (limits) record.serviceLimits = limits;
        const failure = normalizeFailure(input);
        if (failure) Object.assign(record, failure);
        const pricing = normalizePricing(input.pricing);
        record.estimatedCost = priceUsage(record.usage, pricing);
        if (pricing) {
          record.pricing = pricing;
          if (record.estimatedCost !== null) record.costBasis = pricing.cacheReadRate !== undefined || pricing.cacheWriteRate !== undefined
            ? 'cache-rates' : 'input-rate';
        }
        record.role = USAGE_ROLES.has(input.role) ? input.role : 'main';
        if (['model', 'compact'].includes(input.requestKind)) record.requestKind = input.requestKind;
        if (typeof input.serviceId === 'string' && /^(legacy-|svc-)[a-z0-9-]{1,64}$/.test(input.serviceId)) record.serviceId = input.serviceId;
        if (['stream', 'buffered'].includes(input.delivery)) record.delivery = input.delivery;
        if (input.contextCompression) {
          record.budget = {};
          for (const field of ['windowTokens', 'sentTokens', 'capacityTokens', 'reservedOutputTokens', 'autoCompactTokens', 'compressedUnits']) {
            record.budget[field] = count(input.contextCompression[field]);
          }
          if (record.budget.sentTokens !== null) record.budget.overByTokens = inputBudget(record.budget.sentTokens, record.budget.capacityTokens).overByTokens;
        }
        if (!failure) Object.assign(record, recoveryDetails(input));
        if (['plan', 'debate-proposal', 'debate-review', 'independent-work', 'candidate-scoring', 'implementation-review', 'owner-takeover', 'delegation', 'repeated-error', 'completion', 'quick-review', 'quick-compare'].includes(input.stage)) record.stage = input.stage;
        for (const key of ['preparationMs', 'responseHeadersMs', 'firstByteMs', 'firstToolCallMs', 'firstTextMs', 'firstVisibleTextMs']) record[key] = count(input[key]);
        const next = [...records, record].slice(-1000); const temporary = file + '.' + crypto.randomUUID() + '.tmp';
        await fs.mkdir(path.dirname(file), { recursive: true });
        try { await fs.writeFile(temporary, JSON.stringify(next), { flag: 'wx' }); await fs.rename(temporary, file); records = next; }
        finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
      }); queue = operation.catch(() => {}); return operation;
    },
    async get({ all = false, turnId, serviceId, model, since } = {}) {
      await queue; await ensure();
      const filtered = records.filter(row => (turnId == null || isUsageId(turnId) && row.turnId === turnId)
        && (serviceId === undefined || row.serviceId === serviceId) && (model === undefined || row.model === model)
        && (since === undefined || Date.parse(row.at) >= since));
      const selected = filtered.filter(row => !row.localBudget);
      const blockedContexts = filtered.filter(row => row.localBudget).slice(all ? 0 : -30).reverse();
      const summary = { requests: selected.length, succeeded: 0, unknownUsage: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0,
        records: selected.slice(all ? 0 : -30).reverse(), blockedContexts };
      for (const record of selected) { if (record.status === 'succeeded') summary.succeeded++; const usage = normalizeUsage(record.usage); if (usage) for (const key of ['inputTokens', 'outputTokens', 'totalTokens']) summary[key] += usage[key]; else summary.unknownUsage++; }
      const cache = { inputTokens: 0, cachedInputTokens: 0, reportedRequests: 0, requests: selected.length };
      for (const row of selected) {
        const usage = normalizeUsage(row.usage);
        if (usage?.cachedInputTokens === undefined) continue;
        cache.reportedRequests++;
        cache.inputTokens += usage.inputTokens;
        cache.cachedInputTokens += usage.cachedInputTokens;
      }
      summary.cache = { ...cache, rate: cache.inputTokens > 0 ? cache.cachedInputTokens / cache.inputTokens : null };
      summary.serviceLimits = selected.map(row => normalizeServiceLimits(row.serviceLimits)).findLast(Boolean) || null;
      summary.range = { from: selected[0]?.at || null, to: selected.at(-1)?.at || null, retainedLimit: 1000 };
      return summary;
    },
    flush: () => queue,
  };
}
module.exports = { isUsageId, normalizeUsage, normalizeTurnUsage, normalizeFailure, createTurnUsage, createUsageLedger };
