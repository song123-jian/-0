const { networkFailure, GATEWAY_FALLBACK_HTTP_STATUSES } = require('./model-network-errors.cjs');
// Each service reuses its working transport; no prompts, credentials or bodies
// are cached. A switch is allowed only before a usable response is received.
function createModelFetch(network, { directFetch = fetch } = {}) {
  const preferred = new Map();
  return async (url, options = {}) => {
    const { onTransportFallback, onTransportAttempt, onSystemResponse, allowTransportFallback = true, fallbackOnGatewayError = true, ...input } = options;
    const request = { ...input, credentials: 'omit', redirect: 'error', cache: 'no-store' };
    const service = new URL(url).origin, first = preferred.get(service) || 'system';
    const channels = allowTransportFallback ? [first, first === 'system' ? 'direct' : 'system'] : [first];
    const errors = [];
    for (const [index, channel] of channels.entries()) {
      const fallback = channels[index + 1];
      request.signal?.throwIfAborted(); onTransportAttempt?.({ transport: channel });
      let response;
      try { response = await (channel === 'system' ? network.fetch(url, request) : directFetch(url, request)); }
      catch (error) {
        errors.push(error);
        const failure = networkFailure(error);
        if (request.signal?.aborted || !failure?.transient || !allowTransportFallback) throw error;
        if (fallback) { onTransportFallback?.({ from: channel, to: fallback, code: failure.code }); continue; }
        throw new Error('系统网络与直连通道均未连接，请检查网络与服务。', { cause: new AggregateError(errors) });
      }
      if (fallback && fallbackOnGatewayError && GATEWAY_FALLBACK_HTTP_STATUSES.has(response.status)) {
        await response.body?.cancel().catch(() => {});
        onTransportFallback?.({ from: channel, to: fallback, code: 'HTTP_' + response.status }); continue;
      }
      if (response.ok && allowTransportFallback) {
        // Don't overwrite a newer failover with headers from an older request.
        if ((preferred.get(service) || 'system') === first) preferred.set(service, channel);
        if (channel === 'system') onSystemResponse?.(() => preferred.set(service, 'direct'));
      }
      return response;
    }
  };
}
module.exports = { createModelFetch };
