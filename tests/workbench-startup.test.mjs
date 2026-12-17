import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { watchWorkbenchStartup } from '../electron/workbench-startup.cjs';

test('navigation completion is not readiness; timeout offers a safe reload', async () => {
  let timeout, loads = 0;
  const failures = [];
  const watch = watchWorkbenchStartup({
    load: async () => { loads++; },
    schedule: callback => { timeout = callback; return 1; }, cancel() {},
    report: ({ reason }) => { failures.push(reason); return 'retry'; }, quit: () => assert.fail('must not quit'),
  });
  watch.start();
  await delay(0);
  assert.equal(loads, 1);
  timeout();
  await delay(0);
  assert.deepEqual(failures, ['timeout']);
  assert.equal(loads, 2);
  assert.equal(watch.ready(), true);
  timeout();
  await delay(0);
  assert.deepEqual(failures, ['timeout']);
  watch.dispose();
});

test('a late old load failure cannot interrupt a retry; a crashed ready renderer can close normally', async () => {
  let rejectOld, loads = 0, quit = 0;
  const failures = [];
  const watch = watchWorkbenchStartup({
    load: () => ++loads === 1 ? new Promise((_, reject) => { rejectOld = reject; }) : Promise.resolve(),
    report: ({ reason }) => { failures.push(reason); return reason === 'preload' ? 'retry' : 'quit'; },
    quit: () => { quit++; },
  });
  watch.start();
  await delay(0);
  watch.fail('preload');
  await delay(0);
  assert.equal(loads, 2);
  assert.equal(watch.ready(), true);
  rejectOld(new Error('old async result'));
  watch.fail('preload');
  await delay(0);
  assert.deepEqual(failures, ['preload']);
  watch.fail('renderer');
  watch.fail('renderer');
  await delay(0);
  assert.equal(quit, 1);
  assert.deepEqual(failures, ['preload', 'renderer']);
  watch.dispose();
});

test('closing or recovering makes in-flight native dialog responses inert', async () => {
  for (const recover of [true, false]) {
    let resolveResponse, aborted = false;
    const watch = watchWorkbenchStartup({ load() {}, quit: () => assert.fail('stale quit'), report: ({ signal }) => {
      signal.addEventListener('abort', () => { aborted = true; });
      return new Promise(resolve => { resolveResponse = resolve; });
    } });
    watch.start();
    watch.fail('timeout');
    await delay(0);
    if (recover) assert.equal(watch.ready(), true); else watch.dispose();
    assert.ok(aborted);
    resolveResponse('quit');
    await delay(0);
    watch.dispose();
  }
});
