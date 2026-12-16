const { networkFailure, GATEWAY_FALLBACK_HTTP_STATUSES } = require('./model-network-errors.cjs');
// Each service reuses its working transport; no prompts, credentials or bodies
// are cached. A switch is allowed only before a usable response is received.
function createModelFetch(network, { directFetch = fetch, strategy = () => 'auto', proxyFetch } = {}) {
  const preferred = new Map();
  const preferenceRevision = new Map();
  const updatePreference = (service, channel) => {
    preferred.set(service, channel);
    preferenceRevision.set(service, (preferenceRevision.get(service) || 0) + 1);
  };
  return async (url, options = {}) => {
    const { onTransportFallback, onTransportAttempt, onSystemResponse, allowTransportFallback = true, fallbackOnGatewayError = true,
      proxyUrl = '', proxyId = '', ...input } = options;
    const request = { ...input, credentials: 'omit', redirect: 'error', cache: 'no-store' };
    if (proxyUrl) {
      if (!proxyFetch) throw new Error('尚未配置独立代理传输。');
      if (!proxyId) throw new Error('独立代理缺少服务标识。');
      onTransportAttempt?.({ transport: 'proxy' });
      return proxyFetch(url, request, proxyUrl, proxyId);
    }
    const service = new URL(url).origin, first = preferred.get(service) || 'system';
    const revisionAtStart = preferenceRevision.get(service) || 0;
    const fixed = strategy();
    const channels = fixed === 'direct' || fixed === 'system' ? [fixed] : allowTransportFallback ? [first, first === 'system' ? 'direct' : 'system'] : [first];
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
      if (response.ok && fixed === 'auto') {
        const ownsPreference = (preferenceRevision.get(service) || 0) === revisionAtStart
          && (preferred.get(service) || 'system') === first;
        if (ownsPreference) updatePreference(service, channel);
        if (channel === 'system' && ownsPreference) {
          const responseRevision = preferenceRevision.get(service) || 0;
          onSystemResponse?.(() => {
            if ((preferenceRevision.get(service) || 0) === responseRevision) updatePreference(service, 'direct');
          });
        }
      }
      return response;
    }
  };
}
module.exports = { createModelFetch };
