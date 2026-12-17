const { app, net, session } = require('electron');
const fs = require('node:fs/promises'), path = require('node:path'), http = require('node:http'), assert = require('node:assert/strict');
const { createModelFetch } = require('../electron/model-fetch.cjs');
const { createModelRecovery } = require('../electron/model-recovery.cjs');
const { createModelSystemTransport } = require('../electron/model-system-transport.cjs');
const { X509Certificate } = require('node:crypto');
const http2 = require('node:http2');
const output = path.resolve(process.env.SCODEX_MODEL_FETCH_OUTPUT || 'release/retry-network-1.3.70/system-boundaries');
app.setPath('userData', path.join(output, 'profile'));
async function verifyFreshConnection({ tls } = {}) {
  const events = [], sockets = new Map();
  let hasDropped = false;
  const listener = async (req, res) => {
    const socket = req.stream?.session || req.socket;
    if (!sockets.has(socket)) sockets.set(socket, sockets.size + 1);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    events.push({ path: req.url, httpVersion: req.httpVersion, socket: sockets.get(socket), body: Buffer.concat(chunks).toString() });
    if (req.url === '/drop' && !hasDropped) { hasDropped = true; socket.destroy(); return; }
    res.end('ok');
  };
  const server = tls ? http2.createSecureServer(tls, listener) : http.createServer(listener);
  const fingerprint = tls && new X509Certificate(tls.cert).fingerprint256;
  const isolatedFetch = createModelSystemTransport(index => {
    const lane = session.fromPartition('fetch-validation-' + (tls ? 'tls-' : '') + index, { cache: false });
    if (tls) lane.setCertificateVerifyProc(({ hostname, certificate }, done) => {
      const matches = hostname === '127.0.0.1' && new X509Certificate(certificate.data).fingerprint256 === fingerprint;
      done(matches ? 0 : -3);
    });
    return lane;
  }, 1);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http' + (tls ? 's' : '') + '://127.0.0.1:' + server.address().port;
  const request = createModelFetch(net, { isolatedFetch });
  const send = endpoint => request(base + endpoint, { method: 'POST', body: 'fixture request',
    recovery: createModelRecovery(), mayRecover: () => true, signal: AbortSignal.timeout(5000) });
  try {
    assert.equal(await (await send('/prime')).text(), 'ok');
    await assert.rejects(send('/drop'), /ERR_(EMPTY_RESPONSE|CONNECTION_CLOSED|CONNECTION_RESET)/);
    assert.equal(await (await send('/following')).text(), 'ok');
    assert.deepEqual(events.map(({ path }) => path), ['/prime', '/drop', '/following']);
    assert.ok(events.every(item => item.body === 'fixture request' && item.httpVersion === (tls ? '2.0' : '1.1')));
    assert.equal(new Set(events.map(({ socket }) => socket)).size, 3);
    return { name: 'unknown-delivery-not-replayed-http-' + (tls ? '2' : '1.1'), status: 'passed', requests: events };
  } finally {
    for (const socket of sockets.keys()) if (!socket.destroyed) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  }
}

app.whenReady().then(async () => {
  const report = { status: 'running', environment: 'Electron ' + process.versions.electron, checks: [] }; let server;
  try {
    let leaked = 0, headers, held; const waiting = new Promise(resolve => { held = resolve; });
    server = http.createServer((req, res) => {
      if (req.url === '/check') { headers = req.headers; res.end('ok'); }
      else if (req.url === '/redirect') { res.writeHead(302, { location: '/leak' }); res.end(); }
      else if (req.url === '/leak') { leaked++; res.end('leaked'); }
      else if (req.url === '/wait') held();
      else res.end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port, request = createModelFetch(net);
    await session.defaultSession.cookies.set({ url: base, name: 'ambient', value: 'must-not-send' });
    const response = await request(base + '/check', { headers: { authorization: 'Bearer controlled-fixture' }, credentials: 'include' });
    assert.equal(await response.text(), 'ok'); assert.equal(headers.authorization, 'Bearer controlled-fixture'); assert.equal(headers.cookie, undefined);
    report.checks.push({ name: 'explicit-auth-preserved-ambient-cookie-omitted', status: 'passed' });
    await assert.rejects(request(base + '/redirect', { headers: { authorization: 'Bearer controlled-fixture' }, redirect: 'follow' })); assert.equal(leaked, 0);
    report.checks.push({ name: 'redirect-refused-before-auth-can-be-forwarded', status: 'passed' });
    const controller = new AbortController(), pending = request(base + '/wait', { signal: controller.signal });
    await waiting; controller.abort(); await assert.rejects(pending);
    report.checks.push({ name: 'cancellation-aborts-pending-system-request', status: 'passed' }); report.status = 'passed';
    let fallback;
    const combined = createModelFetch({ async fetch() { throw Error('net::ERR_CONNECTION_RESET'); } });
    const direct = await combined(base + '/check', { headers: { authorization: 'Bearer controlled-fixture' }, onTransportFallback: detail => { fallback = detail; } });
    assert.equal(await direct.text(), 'ok'); assert.equal(fallback.to, 'direct'); assert.equal(headers.cookie, undefined); assert.equal(headers.authorization, 'Bearer controlled-fixture');
    report.checks.push({ name: 'controlled-system-reset-reaches-real-node-fallback', status: 'passed', limitation: 'Only system failure is injected; Node loopback HTTP is real.' });
    report.checks.push(await verifyFreshConnection());
    if (process.env.SCODEX_MODEL_FETCH_TLS_DIRECTORY) {
      const directory = process.env.SCODEX_MODEL_FETCH_TLS_DIRECTORY;
      report.checks.push(await verifyFreshConnection({ tls: {
        key: await fs.readFile(path.join(directory, 'transport-fixture-key.pem')),
        cert: await fs.readFile(path.join(directory, 'transport-fixture-cert.pem')),
      } }));
    }
  } catch (error) { report.status = 'failed'; report.error = error.message; }
  finally {
    server?.closeAllConnections(); if (server) await new Promise(resolve => server.close(resolve));
    await fs.mkdir(output, { recursive: true }); await fs.writeFile(path.join(output, 'model-fetch-electron.json'), JSON.stringify(report, null, 2)); app.exit(report.status === 'passed' ? 0 : 1);
  }
});
