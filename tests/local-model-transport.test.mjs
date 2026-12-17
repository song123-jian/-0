import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import runtime from '../electron/local-model-runtime.cjs';

async function loopback(t, handler) {
  const server = createServer(handler);
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}/v1/chat/completions`;
}

test('the bundled connection streams its authenticated local reply after headers', async t => {
  let request, body = '';
  const endpoint = await loopback(t, (req, res) => {
    request = { method: req.method, authorization: req.headers.authorization, path: req.url };
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.flushHeaders();
      setTimeout(() => res.end('data: 就绪\n\n'), 80).unref(); });
  });
  const fetchLocal = runtime.createLocalModelFetch(endpoint, () => true);
  const response = await fetchLocal(endpoint, { method: 'POST', headers: { authorization: 'Bearer fixture' }, body: '{}' });
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  assert.equal(await response.text(), 'data: 就绪\n\n');
  assert.deepEqual(request, { method: 'POST', authorization: 'Bearer fixture', path: '/v1/chat/completions' });
  assert.equal(body, '{}');
});

test('the socket is stopped by the application signal after headers, even without a chunk', async t => {
  let onClose;
  const closed = new Promise(resolve => { onClose = resolve; });
  const endpoint = await loopback(t, (_req, res) => {
    res.once('close', onClose);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.flushHeaders();
  });
  const fetchLocal = runtime.createLocalModelFetch(endpoint, () => true);
  const controller = new AbortController();
  const response = await fetchLocal(endpoint, { method: 'POST', signal: controller.signal });
  const pending = response.body.getReader().read();
  const rejection = assert.rejects(pending);
  controller.abort(new Error('用户停止'));
  await rejection;
  await Promise.race([closed, delay(1500, null, { ref: false }).then(() => { throw Error('本机套接字未关闭'); })]);
});

test('the bundled transport rejects route changes, proxy parameters and redirects without forwarding', async t => {
  let requests = 0, owned = true;
  const endpoint = await loopback(t, (_req, res) => { requests++; res.writeHead(307, { Location: '/wrong' }); res.end(); });
  const fetchLocal = runtime.createLocalModelFetch(endpoint, () => owned);
  await assert.rejects(fetchLocal(endpoint + '?wrong', { method: 'POST' }), /阻止发送/);
  await assert.rejects(fetchLocal(endpoint, { method: 'POST', proxyUrl: 'http://proxy.invalid' }), /阻止发送/);
  owned = false;
  await assert.rejects(fetchLocal(endpoint, { method: 'POST' }), /阻止发送/);
  assert.equal(requests, 0);
  owned = true;
  await assert.rejects(fetchLocal(endpoint, { method: 'POST' }), /重新跳转/);
  assert.equal(requests, 1);
});
