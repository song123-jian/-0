import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { finalizeTaskDelivery } = require('../electron/task-finalization.cjs');

test('delivery is evaluated before a completed reply can clear its continuation checkpoint', async () => {
  const order = [];
  const terminal = { type: 'complete', text: '测试已写，仍待补验' };
  const result = await finalizeTaskDelivery({ terminal, kind: 'implementation',
    buildDelivery: async () => { order.push('delivery'); return { version: 1, kind: 'implementation', status: 'pending' }; },
    saveContinuation: async () => order.push('save'),
    removeContinuation: async () => order.push('remove'),
  });
  assert.equal(result.delivery.status, 'pending');
  assert.deepEqual(order, ['delivery', 'save']);
});

test('only a ready completed delivery clears its checkpoint', async () => {
  const order = [];
  const terminal = { type: 'complete', text: '交付已核验' };
  await finalizeTaskDelivery({ terminal, kind: 'implementation',
    buildDelivery: async () => { order.push('delivery'); return { version: 1, kind: 'implementation', status: 'ready' }; },
    saveContinuation: async () => order.push('save'),
    removeContinuation: async () => order.push('remove'),
  });
  assert.deepEqual(order, ['delivery', 'remove']);
});

test('blocked and failed turns keep the checkpoint while non-ready deliveries preserve it', async () => {
  for (const terminal of [
    { type: 'error' },
    { type: 'complete', goalStatus: 'blocked' },
  ]) {
    const order = [];
    await finalizeTaskDelivery({ terminal, kind: 'answer', buildDelivery: async () => null,
      saveContinuation: async () => order.push('save'), removeContinuation: async () => order.push('remove') });
    assert.deepEqual(order, ['save']);
  }
  for (const status of ['partial', 'pending', 'incomplete']) {
    const order = [];
    await finalizeTaskDelivery({ terminal: { type: 'complete' }, kind: 'implementation',
      buildDelivery: async () => ({ version: 1, kind: 'implementation', status }),
      saveContinuation: async () => order.push('save'), removeContinuation: async () => order.push('remove') });
    assert.deepEqual(order, ['save']);
  }
  const buildError = { type: 'complete' }, order = [];
  await finalizeTaskDelivery({ terminal: buildError, kind: 'artifact', buildDelivery: async () => { throw Error('broken evidence'); },
    saveContinuation: async () => order.push('save'), removeContinuation: async () => order.push('remove') });
  assert.equal(buildError.delivery.status, 'pending');
  assert.deepEqual(order, ['save']);
});
