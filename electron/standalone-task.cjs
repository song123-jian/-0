'use strict';

const { randomUUID } = require('node:crypto');
const { createContextCycle } = require('./context-cycle.cjs');
const { runModelTask } = require('./agent-runtime.cjs');
const { prepareContext, summarizeHistory, responsesBinding, restoreResponsesCheckpoint, compactionFailureDetails, normalizeCheckpoint, historyHash } = require('./context-compaction.cjs');
const { requestResponsesCompaction } = require('./model-api-channel.cjs');
const { abortable } = require('./model-execution-policy.cjs');
const { redact } = require('./model-team.cjs');
const { modelOutputReservation } = require('./app-server-model-context.cjs');

function resolveTaskExecutionRoute(requested) {
  if (!requested || requested === 'current') return 'app-server';
  if (!['app-server', 'standalone', 'decoder-only', 'encoder-decoder'].includes(requested)) throw Error('任务执行路线无效。');
  return requested;
}

async function runStandaloneTask({ executionRoute, compactOnly, onNativeCompaction, contextHistory, contextCycle, resolveContextPolicy, emit = () => {}, ...options }) {
  const report = event => emit(event.type === 'request-metrics' || event.type === 'context-budget'
    ? { ...event, executionRoute: resolveTaskExecutionRoute(executionRoute), configuredRoute: executionRoute || 'current' }
    : event);
  const binding = responsesBinding(options.connection);
  const restored = binding && contextHistory ? restoreResponsesCheckpoint(
    contextHistory.messages.slice(contextHistory.historyStart, contextHistory.historyStart + contextHistory.historyIds.length),
    contextHistory.historyIds, contextHistory.checkpoint, contextHistory.scope, binding
  ) : null;
  const summarize = async ({ messages, maxOutputTokens, capacityTokens, signal, onHeaders, onText, connection: target = options.connection }) => {
    const contextWindowTokens = capacityTokens ?? target.contextWindowTokens;
    const configuredOutputLimit = modelOutputReservation(target, contextWindowTokens);
    const summaryOutputTokens = configuredOutputLimit > 0 ? Math.min(maxOutputTokens, configuredOutputLimit) : maxOutputTokens;
    const connection = { ...target, maxOutputTokens: summaryOutputTokens, contextWindowTokens, retryLimit: 0,
      recovery: undefined, onFailover: undefined, beginFailoverAttempt: undefined, fallbackOnGatewayError: false };
    const result = await runModelTask({ connection, messages, signal, fetchImpl: options.fetchImpl, singleCompletion: true, preserveInput: true,
      requestTimeouts: { headersMs: 0, streamFirstByteMs: 0, chunkMs: 0, initialSseIdleMs: 0, sseIdleMs: 0, totalMs: 0 },
      onModelRequest: onHeaders, onPartialText: text => { if (text.trim()) onText?.(); },
      emit: item => { if (item.type === 'request-metrics') report({ ...item, requestKind: 'compact' }); } });
    return redact(result.text, [target.apiKey].filter(Boolean));
  };
  if (!compactOnly) {
    if (!resolveContextPolicy) return runModelTask({ ...options, emit: report });
    const started = performance.now();
    const policy = await resolveContextPolicy(options.connection);
    const policyMs = performance.now() - started;
    const cycle = contextCycle && createContextCycle(contextCycle);
    const useTextHistory = contextHistory && (!binding || (contextHistory.checkpoint && contextHistory.checkpoint.engine !== 'responses'));
    options.signal?.throwIfAborted();
    const prepared = useTextHistory && await prepareContext({ ...contextHistory, policy, capacityTokens: policy.capacity,
      reserveOutputTokens: modelOutputReservation(options.connection, policy.capacity), tools: options.tools,
      summarize, signal: options.signal, emit: report, cycle, autoCompactionTimeoutMs: options.autoCompactionTimeoutMs,
      summaryTimeouts: options.summaryTimeouts });
    const messages = prepared?.messages || options.messages;
    const start = contextHistory?.historyStart ?? 1;
    const history = contextHistory?.messages.slice(start, start + contextHistory.historyIds.length);
    const tail = contextHistory?.messages.slice(start + contextHistory.historyIds.length);
    const end = messages.length - (tail?.length || 0);
    // A turn-local summary is reusable only when it covers precisely the saved chat prefix.
    // Preserve the trailing request and attachments, and never bind an executor's new scope to the old route.
    const historyBinding = !restored && history?.length && tail?.length && end > start
      && tail.length === (options.preserveTailMessages ?? tail.length)
      && tail.every((item, i) => item === messages[end + i]) && contextHistory.persist !== false
      ? { end, checkpoint: summary => normalizeCheckpoint({ summary, scope: contextHistory.scope,
        throughId: contextHistory.historyIds.at(-1), sourceHash: historyHash(history), createdAt: new Date().toISOString() }) }
      : null;
    return runModelTask({ ...options, messages, emit: report,
      activeCompaction: { summarize, policy, policyMs, resolveContextPolicy, autoCompactionTimeoutMs: options.autoCompactionTimeoutMs,
        summaryTimeouts: options.summaryTimeouts, historyStart: contextHistory?.historyStart, historyBinding,
        initialFailure: prepared?.failed, summaryUnavailable: prepared?.httpStatus === 404, cycle, bindHistory: contextHistory?.messages.length === options.messages.length, restoredReplacement: contextCycle?.replacement,
        onResponsesCompaction: onNativeCompaction,
        responsesCycle: (target, messages, window, signal) => requestResponsesCompaction(target, messages, { fetchImpl: options.fetchImpl, window, signal, onMetrics: report }),
        responsesCheckpoint: restored ? { window: restored.window, start: contextHistory.historyStart, through: contextHistory.historyStart + restored.covered }
          : binding && contextCycle?.responses?.binding === binding ? contextCycle.responses : null } });
  }

  const history = options.messages.filter(message => message.role !== 'system');
  if (!history.length) return { text: '没有可压缩的聊天记录。', operations: 0, rounds: 0 };
  const compactionId = randomUUID();
  let event = { stage: binding ? 'responses' : 'scodex', mode: 'manual', compactionId };
  emit({ type: 'context-compacting', ...event });
  try {
    if (binding) {
      const deadline = AbortSignal.timeout(90_000);
      const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
      try {
        const window = await abortable(signal, () => requestResponsesCompaction(options.connection, history.slice(restored?.covered || 0),
          { fetchImpl: options.fetchImpl, signal, window: restored?.window, onMetrics: report }));
        signal.throwIfAborted();
        if (onNativeCompaction) await onNativeCompaction({ ...event, id: compactionId, binding, window });
        else emit({ type: 'context-compacted', ...event });
        return { text: '已压缩当前聊天的上下文。', operations: 0, rounds: 0 };
      } catch (error) {
        if (!error.unsupported || signal.aborted) throw error;
        event = { ...event, stage: 'scodex' };
      }
    }
    const summary = await summarizeHistory(history, {
      signal: options.signal, capacityTokens: options.connection.contextWindowTokens, emit: item => emit({ ...item, ...event }),
      summarize,
    });
    await onNativeCompaction?.({ ...event, id: compactionId, messages: [{ role: 'user', content: summary }], summary });
    return { text: '已压缩当前聊天的上下文。', operations: 0, rounds: 0 };
  } catch (error) {
    if (event.stage !== 'responses' || !options.signal?.aborted) emit({ type: 'context-compaction-failed', ...event,
      message: event.stage === 'responses' ? '未收到新的加密压缩项。已保留原聊天和已有检查点。' : '未生成新摘要。已保留原聊天和已有摘要。',
      ...compactionFailureDetails(error) });
    throw error;
  }
}

module.exports = { resolveTaskExecutionRoute, runStandaloneTask };
