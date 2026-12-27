import assert from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import controls from '../electron/interaction-control.cjs';
import desktop from '../electron/desktop-handoff.cjs';
import extension from '../electron/extension-handoff.cjs';

const { createInteractionControl } = controls;
const { setTimeout: delay } = await import('node:timers/promises');

test('a shared Windows window cannot overlap the standalone capture route', async () => {
  const control = createInteractionControl();
  const original = { handle: 332, process_id: 12, process_started: '12345678912345', executable: 'C:\\Fixture\\Fixture.exe' };
  const service = desktop.createDesktopHandoff({ control, allowed: () => true, native: async () => ({ window: original }) });
  const captureEnds = Promise.withResolvers();
  const capture = service.outsideHandoff(original, () => captureEnds.promise);
  await assert.rejects(service.offer('chat', original.handle), /仍有操作/);
  captureEnds.resolve(); await capture;
  await service.offer('chat', original.handle);
  await assert.rejects(service.outsideHandoff(original, () => assert.fail('The capture must not start')), /已经共享/);
  assert.equal(service.hasSelection(window => window === original), true);
  await service.command('clear', 'desktop:332', 'chat');
  await delay(0);
  assert.equal(await service.outsideHandoff(original, () => 42), 42);
});

test('a protected desktop window stays paused and an original window that has closed cannot be replaced', async () => {
  const control = createInteractionControl();
  const original = { handle: 332, process_id: 12, process_started: '12345678912345', executable: 'C:\\Fixture\\Fixture.exe' };
  let current = original;
  const task = { owner: 'chat', requestId: 'request', signal: new AbortController().signal };
  const service = desktop.createDesktopHandoff({ control, allowed: () => true, native: async ({ action }) => (
    action === 'resolve' ? { window: current } : { restricted: true }) });
  await service.offer('chat', original.handle);
  const key = 'desktop:332';
  await service.claim(key, task);
  await service.command('take', key, 'chat');
  await assert.rejects(service.command('resume', key, 'chat'), /受保护输入/);
  assert.equal(control.get(key).phase, 'human');
  await assert.rejects(service.adapter(key, task).execute('desktop_list_windows', {}, { signal: AbortSignal.abort() }, () => ({})));
  current = { ...current, process_started: '22222222222222' };
  await assert.rejects(service.command('resume', key, 'chat'), /原应用窗口已关闭或变化/);
  assert.equal(control.entries().length, 0);
});

test('the extension refuses to run concurrently with the old local debugger route', async t => {
  let api, server;
  const control = createInteractionControl({ notify: () => api.publish() });
  api = extension.createExtensionHandoff({ control, allowed: () => true, urlAllowed: () => true, isCurrent: () => true,
    listen: () => (server = net.createServer().listen(0, '127.0.0.1')) });
  t.after(() => api.close());
  const offer = await api.pair('chat');
  const socket = net.createConnection(server.address().port, '127.0.0.1');
  t.after(() => socket.destroy());
  const received = [];
  let buffer = Buffer.alloc(0);
  socket.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE()) {
      const size = buffer.readUInt32LE(); received.push(JSON.parse(buffer.subarray(4, 4 + size).toString())); buffer = buffer.subarray(4 + size);
    }
  });
  await once(socket, 'connect');
  function send(message) {
    const payload = Buffer.from(JSON.stringify({ v: 1, ...message }));
    const length = Buffer.alloc(4); length.writeUInt32LE(payload.length); socket.write(Buffer.concat([length, payload]));
  }
  async function expect(test) {
    for (let i = 0; i < 60; i++) { const found = received.find(test); if (found) return found; await delay(10); }
    assert.fail('No expected bridge message');
  }
  send({ type: 'hello', code: offer.code });
  await expect(row => row.type === 'connected');
  const gate = Promise.withResolvers(), first = randomUUID();
  const old = api.outsideHandoff(() => gate.promise);
  send({ type: 'share', token: first, origin: 'http://example.test' });
  await expect(row => row.token === first && row.phase === 'closed');
  assert.equal(control.entries().length, 0);
  gate.resolve(); await old;
  const second = randomUUID();
  send({ type: 'share', token: second, origin: 'http://example.test' });
  await expect(row => row.token === second && row.phase === 'ready');
  await assert.rejects(api.outsideHandoff(() => assert.fail('Legacy browser action ran')), /浏览器正在接力/);
  send({ type: 'revoked', token: second });
  await expect(row => row.token === second && row.phase === 'closed');
  assert.equal(await api.outsideHandoff(() => true), true);
});
