const { createModelWorkPool, EXECUTION_FIELDS } = require('./model-execution-policy.cjs');

// Chromium can silently replay a POST when a reused HTTP connection dies
// before response headers. Give each in-flight protected call a private
// session and clear its idle connections before that session is reused.
function createModelSystemTransport(createSession, limit = EXECUTION_FIELDS.subagentMaxConcurrent.max) {
  const pool = createModelWorkPool(limit);
  const idle = [];
  let nextIndex = 0;
  return async (url, options, proxyUrl = '', beforeSend) => {
    const { signal } = options;
    const release = await pool.acquire(signal);
    let entry;
    const finish = () => {
      if (entry) { idle.push(entry); entry = undefined; }
      release();
    };
    try {
      signal?.throwIfAborted();
      entry = idle.pop() || { session: createSession(nextIndex++) };
      const { session } = entry;
      if (entry.proxyUrl !== proxyUrl) {
        await session.setProxy(proxyUrl ? { mode: 'fixed_servers', proxyRules: proxyUrl, proxyBypassRules: '<-loopback>' }
          : { mode: 'system' });
        entry.proxyUrl = proxyUrl;
      }
      if (entry.used) await session.closeAllConnections();
      if (beforeSend) await beforeSend();
      signal?.throwIfAborted();
      entry.used = true;
      const response = await session.fetch(url, options);
      if (!response.body) { finish(); return response; }
      return releaseWithBody(response, signal, finish);
    } catch (error) {
      finish();
      throw error;
    }
  };
}

function releaseWithBody(response, signal, release) {
  const reader = response.body.getReader();
  const finish = () => { signal?.removeEventListener('abort', abort); release(); };
  const abort = () => {
    void reader.cancel(signal.reason).catch(() => {});
    finish();
  };
  const body = new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        signal?.throwIfAborted();
        if (done) { controller.close(); finish(); } else controller.enqueue(value);
      } catch (error) { controller.error(error); finish(); }
    },
    async cancel(reason) {
      try { await reader.cancel(reason); } finally { finish(); }
    },
  });
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

module.exports = { createModelSystemTransport };
