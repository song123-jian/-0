import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { runModelTask } = require('../electron/agent-runtime.cjs');
let createModelFetch;
try { ({ createModelFetch } = require('../electron/model-fetch.cjs')); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }

test('model requests use the system network implementation while preserving body, auth and cancellation', async () => {
  assert.equal(typeof createModelFetch, 'function', 'System-network model transport is missing');
  const controller = new AbortController(), response = new Response('ok'); let seen;
  const network = { async fetch(url, options) { assert.equal(this, network); seen = { url, options }; return response; } };
  const request = createModelFetch(network), options = { method: 'POST', body: '{"messages":[]}', headers: { authorization: 'Bearer fixture' }, signal: controller.signal };
  assert.equal(await request('https://service.example/v1/chat/completions', options), response);
  assert.equal(seen.url, 'https://service.example/v1/chat/completions');
  for (const key of ['method', 'body', 'headers', 'signal']) assert.equal(seen.options[key], options[key]);
  assert.equal(options.credentials, undefined);
});

test('model transport omits ambient cookies and refuses redirects even if callers request them', async () => {
  assert.equal(typeof createModelFetch, 'function');
  let seen; const request = createModelFetch({ async fetch(_url, options) { seen = options; return new Response('ok'); } });
  await request('https://service.example/v1/models', { credentials: 'include', redirect: 'follow', cache: 'force-cache' });
  assert.equal(seen.credentials, 'omit'); assert.equal(seen.redirect, 'error'); assert.equal(seen.cache, 'no-store');
});

test('a transient system connection failure before any response uses the direct fallback with identical request', async () => {
  let directCalls = 0; const options = { method: 'POST', body: 'hello', headers: { authorization: 'Bearer fixture' }, signal: new AbortController().signal };
  const request = createModelFetch({ async fetch() { throw Error('net::ERR_CONNECTION_RESET'); } }, { directFetch: async (url, input) => {
    directCalls++; assert.equal(url, 'https://service.example/v1/chat/completions');
    for (const key of ['body','headers','signal']) assert.equal(input[key], options[key]);
    assert.equal(input.redirect, 'error'); assert.equal(input.credentials, 'omit'); return new Response('direct hello');
  } });
  assert.equal(await (await request('https://service.example/v1/chat/completions', options)).text(), 'direct hello'); assert.equal(directCalls, 1);
});

test('HTTP errors, certificates, aborted requests and response-body errors never fall back', async () => {
  for (const kind of ['403','certificate','aborted','partial']) {
    let directCalls = 0; const controller = new AbortController();
    const request = createModelFetch({ async fetch() {
      if (kind === '403') return new Response('', { status: 403 });
      if (kind === 'certificate') throw Error('net::ERR_CERT_AUTHORITY_INVALID');
      if (kind === 'aborted') { controller.abort(); throw Error('net::ERR_CONNECTION_RESET'); }
      return new Response(new ReadableStream({ start(c) { c.error(Error('net::ERR_CONNECTION_RESET')); } }));
    } }, { directFetch: async () => { directCalls++; return new Response('wrong'); } });
    if (kind === '403') assert.equal((await request('https://service.example', { signal: controller.signal })).status, 403);
    else await assert.rejects(async () => (await request('https://service.example', { signal: controller.signal })).text());
    assert.equal(directCalls, 0);
  }
});

test('gateway failures before an upstream timeout fall back to the alternate network transport', async () => {
  for (const status of [502, 503, 504]) {
    const calls = [], fallbacks = [];
    const request = createModelFetch({ async fetch() {
      calls.push('system'); return new Response('', { status });
    } }, { directFetch: async () => { calls.push('direct'); return new Response('recovered'); } });
    const response = await request('https://service.example/v1/chat/completions', { method: 'POST', body: 'same request',
      onTransportFallback: detail => fallbacks.push(detail) });
    assert.equal(await response.text(), 'recovered');
    assert.deepEqual(calls, ['system', 'direct']);
    assert.deepEqual(fallbacks, [{ from: 'system', to: 'direct', code: 'HTTP_' + status }]);
  }
});

test('HTTP 524 is surfaced without replaying the same request over the alternate transport', async () => {
  const calls = [], fallbacks = [];
  const request = createModelFetch({ async fetch() {
    calls.push('system'); return new Response('', { status: 524 });
  } }, { directFetch: async () => { calls.push('direct'); return new Response('duplicate'); } });
  const response = await request('https://service.example/v1/chat/completions', { method: 'POST', body: 'large request',
    onTransportFallback: detail => fallbacks.push(detail) });
  assert.equal(response.status, 524);
  assert.deepEqual(calls, ['system']);
  assert.deepEqual(fallbacks, []);
});

const h2Error = () => Error('net::ERR_HTTP2_PROTOCOL_ERROR');
test('a successful short probe does not prevent failover for an HTTP/2 error before headers', async () => {
  const url = 'https://service.example/v1/chat/completions';
  const calls = [], fallbacks = [];
  const request = createModelFetch({ async fetch(_url, { body }) {
    calls.push(['system', body]);
    if (body === 'work') throw h2Error();
    return new Response('probe ok');
  } }, { directFetch: async (address, { body, redirect, credentials }) => {
    calls.push(['direct', body]);
    assert.equal(address, url);
    assert.equal(redirect, 'error');
    assert.equal(credentials, 'omit');
    return new Response('work ok');
  } });
  assert.equal(await (await request(url, { method: 'POST', body: 'probe' })).text(), 'probe ok');
  assert.equal(await (await request(url, { method: 'POST', body: 'work', fallbackOnGatewayError: false,
    onTransportFallback: detail => fallbacks.push(detail) })).text(), 'work ok');
  assert.equal(await (await request(url, { method: 'POST', body: 'later' })).text(), 'work ok');
  assert.deepEqual(calls, [['system', 'probe'], ['system', 'work'], ['direct', 'work'], ['direct', 'later']]);
  assert.deepEqual(fallbacks, [{ from: 'system', to: 'direct', code: 'ERR_HTTP2_PROTOCOL_ERROR' }]);
});

test('an HTTP/2 body error retries over the alternate transport and withdraws the interrupted draft', async () => {
  const endpoint = 'https://service.example/v1/chat/completions';
  const calls = [], partials = [], events = [];
  const fetchImpl = createModelFetch({ async fetch() {
    calls.push('system');
    let sent = false;
    const body = new ReadableStream({ pull(controller) {
      if (sent) { controller.error(h2Error()); return; }
      sent = true;
      controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"partial output"}}]}\n\n'));
    } });
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  } }, { directFetch: async () => {
    calls.push('direct');
    return Response.json({ choices: [{ message: { content: 'completed' } }] });
  } });
  const options = { connection: { endpoint, apiKey: 'fixture', model: 'fixture', retryLimit: 2 }, messages: [], tools: [], fetchImpl,
    onPartialText: text => partials.push(text), emit: event => events.push(event), retryDelayMs: 1 };
  assert.equal((await runModelTask(options)).text, 'completed');
  assert.deepEqual(calls, ['system', 'direct']);
  assert.deepEqual(partials, ['partial output', '', 'completed']);
  assert.ok(events.some(event => event.type === 'replace-content' && event.text === ''));
  assert.ok(events.some(event => event.type === 'request-metrics' && event.httpStatus === 200
    && event.networkErrorCode === 'ERR_HTTP2_PROTOCOL_ERROR' && event.status === 'failed'));
});

test('a delayed response callback cannot overwrite a newer transport preference', async () => {
  const url = 'https://service.example/v1/chat/completions';
  const calls = [];
  const request = createModelFetch({ async fetch(_url, { body }) {
    calls.push('system:' + body);
    return body === 'prefer-direct' ? new Response('', { status: 502 }) : new Response('system');
  } }, { directFetch: async (_url, { body }) => {
    calls.push('direct:' + body);
    if (body === 'prefer-system') throw Error('net::ERR_CONNECTION_RESET');
    return new Response('direct');
  } });
  let delayedPreference;
  await request(url, { method: 'POST', body: 'capture', onSystemResponse: callback => { delayedPreference = callback; } });
  await request(url, { method: 'POST', body: 'prefer-direct' });
  await request(url, { method: 'POST', body: 'prefer-system' });
  delayedPreference();
  await request(url, { method: 'POST', body: 'inspect' });
  assert.deepEqual(calls, ['system:capture', 'system:prefer-direct', 'direct:prefer-direct',
    'direct:prefer-system', 'system:prefer-system', 'system:inspect']);
});

test('an explicitly configured per-service proxy is isolated and never falls back to direct transport', async () => {
  const calls = [], attempts = [];
  const response = new Response('proxy response');
  const request = createModelFetch({ async fetch() { calls.push('system'); throw Error('unexpected'); } }, {
    directFetch: async () => { calls.push('direct'); throw Error('must not bypass proxy'); },
    proxyFetch: async (url, options, proxyUrl, proxyId) => {
      calls.push('proxy');
      assert.equal(url, 'https://service.example/v1/models');
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'error');
      assert.equal(proxyUrl, 'socks5://127.0.0.1:1080');
      assert.equal(proxyId, 'svc-account-a');
      return response;
    },
  });
  assert.equal(await request('https://service.example/v1/models', { proxyUrl: 'socks5://127.0.0.1:1080',
    proxyId: 'svc-account-a', onTransportAttempt: event => attempts.push(event.transport) }), response);
  assert.deepEqual(calls, ['proxy']);
  assert.deepEqual(attempts, ['proxy']);
});
