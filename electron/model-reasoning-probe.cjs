const { performance } = require('node:perf_hooks');
const { readCompletion, serviceErrorDetail, isAuthenticationFailure } = require('./agent-runtime.cjs');
const { sendModelRequest } = require('./model-api-channel.cjs');
const { EFFORT_ORDER, reasoningSupport } = require('./model-capabilities.cjs');
const { redact } = require('./model-team.cjs');

function rejectsEffort(detail, effort) {
  return /\breasoning[_ -]?effort\b/i.test(detail) && /\b(?:invalid|unsupported|not (?:supported|allowed)|does not support)\b/i.test(detail)
    && new RegExp('\\b' + effort + '\\b', 'i').test(detail);
}

function rejectedReasoningSample(httpStatus, detail, effort) {
  if (![400, 422].includes(httpStatus) || !EFFORT_ORDER.includes(effort) || isAuthenticationFailure(detail)) return null;
  const support = reasoningSupport({ httpStatus, providerDetail: detail }, effort);
  return support || rejectsEffort(detail, effort) ? { accepted: false, support } : null;
}

async function requestConnectionSample({ endpoint, model, apiKey, apiProtocol = 'chat', signal, fetchImpl, effort = '' }) {
  signal.throwIfAborted();
  const started = performance.now();
  const response = await sendModelRequest({ endpoint, model, apiKey, apiProtocol }, { model, stream: true, max_tokens: 256, messages: [{ role: 'user', content: '你好' }], ...(effort ? { reasoning_effort: effort } : {}) }, { fetchImpl, signal });
  const elapsed = () => Math.max(0, Math.round(performance.now() - started));
  if (response.ok) {
    const responseHeadersMs = elapsed();
    let reply, firstVisibleTextMs;
    const onDelta = text => { if (text.trim()) firstVisibleTextMs ??= elapsed(); };
    try { reply = await readCompletion(response, { signal, apiKey, onDelta }); }
    catch (error) { signal.throwIfAborted(); throw new Error('模型连接未收到有效完整正文。', { cause: error }); }
    signal.throwIfAborted();
    if (!reply.content?.trim() || reply.tool_calls?.length || reply.finishReason === 'length') throw new Error('模型连接未收到有效完整正文。');
    const durationMs = elapsed();
    return { accepted: true, httpStatus: response.status, reply: redact(reply.content.trim(), [apiKey]).slice(0, 300), latencyMs: durationMs,
      timing: { responseHeadersMs, ...(firstVisibleTextMs !== undefined && { firstVisibleTextMs }), durationMs } };
  }
  if (effort && [400, 422].includes(response.status)) {
    const detail = await serviceErrorDetail(response, apiKey, { signal });
    const rejected = rejectedReasoningSample(response.status, detail, effort);
    if (rejected) return rejected;
  } else void response.body?.cancel().catch(() => {});
  throw Object.assign(new Error('模型连接请求失败（HTTP ' + response.status + '）。'), { httpStatus: response.status });
}

// The ordinary greeting has already succeeded. Sweep only the remaining
// candidate values; an interrupted sweep must not replace stored evidence.
async function probeReasoning(attempt, samples) {
  const accepted = new Set([...samples].filter(([effort, result]) => effort && result.accepted).map(([effort]) => effort));
  const rejected = new Set([...samples].filter(([effort, result]) => effort && !result.accepted).map(([effort]) => effort));
  let advertised = null;
  function applyReport(reported) {
    if (reported?.supported === false) {
      if (accepted.size) throw new Error('服务返回的推理档位结果不一致。');
      advertised = [];
    } else if (reported && reported.efforts.every(level => !rejected.has(level)) && [...accepted].every(level => reported.efforts.includes(level))) {
      advertised = reported.efforts;
    }
  }
  for (const result of samples.values()) applyReport(result.support);
  for (const effort of EFFORT_ORDER.toReversed()) {
    if (samples.has(effort) || (advertised && !advertised.includes(effort))) continue;
    const result = await attempt(effort);
    if (result.accepted) { accepted.add(effort); continue; }
    rejected.add(effort);
    applyReport(result.support);
  }
  return { supported: accepted.size > 0, efforts: EFFORT_ORDER.filter(effort => accepted.has(effort)), complete: true };
}

module.exports = { probeReasoning, requestConnectionSample, rejectedReasoningSample };
