'use strict';

const { readCompletion } = require('./agent-runtime.cjs');
const { sendModelRequest } = require('./model-api-channel.cjs');

const TRIALS = 3;
const TIMEOUT_MS = 15000;
const MAX_OUTPUT_TOKENS = 64;
const PROMPT = '请只回复“你好”，不要添加其他内容。';

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

function summarize({ address, model, apiProtocol, effort, samples }) {
  const completed = samples.filter(sample => sample.status === 'succeeded');
  return {
    address, model, apiProtocol, reasoningEffort: effort, samples, succeeded: completed.length,
    firstTextMs: median(completed.map(sample => sample.firstTextMs)),
    durationMs: median(completed.map(sample => sample.durationMs)),
  };
}

async function benchmarkChat({ address, apiKey, apiProtocol = 'chat', model, effort, fetchImpl, runSample, proxyUrl = '', proxyId = '', timeoutMs = TIMEOUT_MS, trials = TRIALS }) {
  const body = { model, stream: true, max_tokens: MAX_OUTPUT_TOKENS, messages: [{ role: 'user', content: PROMPT }], ...(effort ? { reasoning_effort: effort } : {}) };
  const samples = [];
  for (let trial = 0; trial < trials; trial++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const started = performance.now();
    const elapsed = () => Math.max(0, Math.round(performance.now() - started));
    let firstTextMs = null;
    try {
      if (runSample) {
        const { text, metrics } = await runSample({ endpoint: address + '/chat/completions', apiKey, apiProtocol, model, effort,
          prompt: PROMPT, maxOutputTokens: MAX_OUTPUT_TOKENS, fetchImpl, signal: controller.signal, proxyUrl, proxyId });
        samples.push(typeof text === 'string' && text.trim() && metrics?.status === 'succeeded'
          && Number.isFinite(metrics.firstVisibleTextMs) && Number.isFinite(metrics.durationMs)
          ? { status: 'succeeded', firstTextMs: metrics.firstVisibleTextMs, durationMs: metrics.durationMs }
          : { status: 'incomplete' });
        continue;
      }
      const response = await sendModelRequest({ endpoint: address + '/chat/completions', apiKey, apiProtocol, model, proxyUrl, serviceId: proxyId }, body, { fetchImpl, signal: controller.signal });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        samples.push({ status: 'http-error', httpStatus: response.status });
        continue;
      }
      const message = await readCompletion(response, {
        signal: controller.signal,
        apiKey,
        onDelta: value => { if (firstTextMs === null && value.trim()) firstTextMs = elapsed(); },
      });
      if (firstTextMs === null || message.finishReason === 'length' || message.tool_calls?.length) {
        samples.push({ status: 'incomplete' });
      } else {
        samples.push({ status: 'succeeded', firstTextMs, durationMs: elapsed() });
      }
    } catch (error) {
      if (controller.signal.aborted) samples.push({ status: 'timeout' });
      else if (runSample && error.httpStatus >= 300) samples.push({ status: 'http-error', httpStatus: error.httpStatus });
      else if (runSample && error.code === 'APP_SERVER_INCOMPLETE') samples.push({ status: 'incomplete' });
      else samples.push({ status: 'connection-error' });
    } finally {
      clearTimeout(timer);
    }
  }
  return summarize({ address, model, apiProtocol, effort, samples });
}

async function benchmarkApiChannels(options) {
  const samples = { chat: [], responses: [] };
  for (let trial = 0; trial < TRIALS; trial++) {
    const order = trial % 2 === 0 ? ['chat', 'responses'] : ['responses', 'chat'];
    for (const apiProtocol of order) {
      const result = await benchmarkChat({ ...options, apiProtocol, trials: 1 });
      samples[apiProtocol].push(result.samples[0]);
    }
  }
  return {
    address: options.address, model: options.model, reasoningEffort: options.effort, trialsPerProtocol: TRIALS,
    results: ['chat', 'responses'].map(apiProtocol => summarize({ ...options, apiProtocol, samples: samples[apiProtocol] })),
  };
}

module.exports = { benchmarkChat, benchmarkApiChannels };
