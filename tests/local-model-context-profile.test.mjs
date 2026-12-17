import test from 'node:test';
import assert from 'node:assert/strict';
import { selectLocalModelContext, LOCAL_MODEL } from '../electron/local-model-runtime.cjs';

test('selects the constrained, quantized mid-range, and full verified profiles', () => {
  const GiB = 1024 ** 3;
  assert.deepEqual(selectLocalModelContext(4 * GiB - 1), { tokens: 8192, batch: 512, microBatch: 128 });
  const midRange = { tokens: 16384, batch: 512, microBatch: 128, quantizedCache: true };
  assert.deepEqual(selectLocalModelContext(4 * GiB), midRange);
  assert.deepEqual(selectLocalModelContext(10 * GiB - 1), midRange);
  assert.deepEqual(selectLocalModelContext(10 * GiB), { tokens: LOCAL_MODEL.contextWindowTokens, batch: 2048, microBatch: 512 });
});
