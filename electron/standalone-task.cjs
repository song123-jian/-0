'use strict';

const { randomUUID } = require('node:crypto');
const { createContextCycle } = require('./context-cycle.cjs');
const { runModelTask } = require('./agent-runtime.cjs');
const { prepareContext, summarizeHistory, responsesBinding, restoreResponsesCheckpoint, compactionFailureDetails } = require('./context-compaction.cjs');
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
  const summarize = async ({ messages, maxOutputTokens, capacityTokens, signal, connection: target = options.connection }) => {
    const contextWindowTokens = capacityTokens ?? target.contextWindowTokens;
    const configuredOutputLimit = modelOutputReservation(target, contextWindowTokens);
    const summaryOutputTokens = configuredOutputLimit > 0 ? Math.min(maxOutputTokens, configuredOutputLimit) : maxOutputTokens;
    const connection = { ...target, maxOutputTokens: summaryOutputTokens, contextWindowTokens };
    const result = await runModelTask({ connection, messages, signal, fetchImpl: options.fetchImpl, maxRounds: 1, preserveInput: true,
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
      summarize, signal: options.signal, emit: report, cycle });
    return runModelTask({ ...options, messages: prepared?.messages || options.messages, emit: report,
      activeCompaction: { summarize, policy, policyMs, resolveContextPolicy, historyStart: contextHistory?.historyStart,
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
