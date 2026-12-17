import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { createModelFetch } from '../electron/model-fetch.cjs';
import { createModelRecovery } from '../electron/model-recovery.cjs';
import { createModelSystemTransport } from '../electron/model-system-transport.cjs';

const url = 'https://model.example/v1/responses';
const post = { method: 'POST', body: '{}' };
const proxy = 'http://127.0.0.1:12345';

function fixture(limit) {
  const events = [];
  const releases = [];
  const transport = createModelSystemTransport(index => ({
    async setProxy(value) { events.push([index, 'proxy', value]); },
    async closeAllConnections() { events.push([index, 'close']); },
    async fetch(target) {
      events.push([index, 'send', target]);
      if (target.endsWith('/no-body')) return new Response(null, { status: 204 });
      if (target.endsWith('/failure')) throw new Error('net::ERR_CONNECTION_RESET');
      return new Response(new ReadableStream({ start(controller) { releases.push(() => controller.close()); } }));
    }
  }), limit);
  return { transport, events, releases };
}

test('a protected response owns its session until it is consumed or cancelled', async () => {
  const { transport, events, releases } = fixture(2);
  const first = await transport(url, post);
  const second = await transport(url, post, proxy);
  const queued = transport(url + '/no-body', post);
  await tick();
  assert.deepEqual(events, [[0, 'proxy', { mode: 'system' }], [0, 'send', url],
    [1, 'proxy', { mode: 'fixed_servers', proxyRules: proxy, proxyBypassRules: '<-loopback>' }], [1, 'send', url]]);
  await second.body.cancel();
  assert.equal((await queued).status, 204);
  assert.deepEqual(events.slice(4), [[1, 'proxy', { mode: 'system' }], [1, 'close'], [1, 'send', url + '/no-body']]);
  releases[0]();
  assert.equal(await first.text(), '');
});

test('aborting and rejecting a stale connection never uses the wire or strands a session', async () => {
  const { transport, events } = fixture(1);
  const active = new AbortController(), waiting = new AbortController();
  const first = await transport(url, { ...post, signal: active.signal });
  const pending = transport(url + '/never', { ...post, signal: waiting.signal });
  waiting.abort(new Error('cancel queued'));
  await assert.rejects(pending, /cancel queued/);
  active.abort(new Error('cancel active'));
  await assert.rejects(first.text(), /cancel active/);
  await assert.rejects(transport(url + '/stale', post, '', () => { throw new Error('stale account'); }), /stale account/);
  await assert.rejects(transport(url + '/failure', post), /ERR_CONNECTION_RESET/);
  assert.equal((await transport(url + '/no-body', post)).status, 204);
  assert.deepEqual(events.filter(([, event]) => event === 'send').map(([, , target]) => target),
    [url, url + '/failure', url + '/no-body']);
  assert.ok(events.every(([index]) => index === 0));
});

test('protected Chromium requests use isolated sessions without changing direct, proxy or discovery routing', async () => {
  const events = [];
  const system = { fetch: async () => new Response('system') };
  const isolatedFetch = async (url, options, proxy, beforeSend) => {
    await beforeSend?.();
    events.push({ url, proxy, cookieMode: options.credentials, redirect: options.redirect });
    throw Error('net::ERR_EMPTY_RESPONSE');
  };
  let mode = 'auto';
  const request = createModelFetch(system, { isolatedFetch, strategy: () => mode,
    directFetch: async () => new Response('direct') });
  const verify = () => events.push('verify');
  const recovery = createModelRecovery();
  assert.equal(await (await request(url, { beforeSend: verify })).text(), 'system');
  await assert.rejects(request(url, { ...post, recovery, mayRecover: () => true, beforeSend: verify }), /ERR_EMPTY_RESPONSE/);
  await assert.rejects(request(url, { ...post, allowTransportFallback: false, proxyUrl: proxy, proxyId: 'account' }), /ERR_EMPTY_RESPONSE/);
  mode = 'direct';
  assert.equal(await (await request(url, { ...post, recovery, beforeSend: verify })).text(), 'direct');
  assert.deepEqual(events, ['verify', 'verify', { url, proxy: '', cookieMode: 'omit', redirect: 'error' },
    { url, proxy, cookieMode: 'omit', redirect: 'error' }, 'verify']);
  assert.equal(recovery.available(), true);
});
