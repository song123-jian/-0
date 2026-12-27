import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { videoIndexTimes } = require('../electron/local-media.cjs');

test('video evidence samples preserve explicit requested timestamps and include regular anchors', () => {
  assert.deepEqual(videoIndexTimes(575_534, [574_000, 574_000]), [0, 300_000, 574_000, 574_534]);
  assert.deepEqual(videoIndexTimes(900, [0, 899, 900, -1]), [0, 899]);
});

test('video evidence rejects durations outside the supported two-hour limit', () => {
  assert.throws(() => videoIndexTimes(0), /1 毫秒至 2 小时/);
  assert.throws(() => videoIndexTimes(7_200_001), /1 毫秒至 2 小时/);
});
