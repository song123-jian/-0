import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { normalizeFailoverPolicy, isFailoverEligibleFailure, createFailoverController } = require('../electron/failover-policy.cjs');
const { normalizeDirectory } = require('../electron/model-directory.cjs');
const { MODEL_MODES } = require('../electron/model-modes.cjs');

test('failover defaults off and only explicitly ordered services are eligible', () => {
  const policy = normalizeFailoverPolicy({ enabled: true, order: ['svc-b', 'svc-b', 'unknown'], failureThreshold: 9 }, ['svc-a', 'svc-b']);
  assert.deepEqual(policy.order, ['svc-b']);
  assert.equal(policy.failureThreshold, 9);
  assert.equal(normalizeFailoverPolicy().enabled, false);
});

test('authentication, cancellation, parameter and unknown-result failures never switch', () => {
  for (const failure of [{ httpStatus: 401 }, { httpStatus: 422 }, { cancelled: true }, { resultUnknown: true }, { responseStarted: true }]) {
    assert.equal(isFailoverEligibleFailure(failure), false);
  }
  assert.equal(isFailoverEligibleFailure({ code: 'ECONNRESET', transient: true, confirmedNotSent: true }), true);
});

test('rolling error rate opens strictly above sixty percent after at least ten samples', () => {
  const measured = createFailoverController({ enabled: true, order: ['svc-b'] });
  const fail = 'response-failure', ok = 'success';
  const attempt = outcome => measured.begin('svc-b', { backup: true }).finish(outcome);
  for (const outcome of [fail, fail, ok, fail, fail, ok, fail, fail, ok]) attempt(outcome);
  assert.equal(measured.eligible('svc-b'), true, 'Six of nine exceeds the rate but does not meet the sample floor');
  attempt(ok);
  assert.equal(measured.eligible('svc-b'), true, 'Six of ten equals the threshold');
  attempt(fail);
  assert.equal(measured.begin('svc-b', { backup: true }), null, 'Seven of eleven exceeds the threshold');
});

test('the recommended circuit opens on failure nine, waits sixty seconds, and closes after three probe successes', () => {
  let time = 0;
  const controller = createFailoverController({ enabled: true, order: ['svc-b'] }, { now: () => time });
  const begin = () => controller.begin('svc-b', { backup: true });
  for (let index = 0; index < 9; index++) begin().finish('response-failure');
  assert.equal(begin(), null);
  time = 59999; assert.equal(begin(), null);
  time++;
  for (let index = 1; index <= 3; index++) assert.deepEqual(begin().finish('success'),
    { state: index === 3 ? 'closed' : 'half-open', successes: index, required: 3 });
  assert.equal(begin().finish('response-failure'), null);
  assert.equal(controller.eligible('svc-b'), true, 'The old failure window cannot immediately reopen a recovered circuit');
});


test('a failed half-open attempt reopens immediately; two consecutive complete probes close the circuit', () => {
  let time = 0;
  const controller = createFailoverController({ enabled: true, order: ['svc-b', 'svc-c'], failureThreshold: 2, cooldownSec: 10, probeSuccesses: 2 }, { now: () => time });
  const candidates = [{ id: 'svc-b' }, { id: 'svc-c' }];
  const begin = () => controller.begin('svc-b', { backup: true });
  begin().finish('pre-send-failure');
  assert.equal(controller.next('svc-a', candidates).id, 'svc-b');
  begin().finish('pre-send-failure');
  assert.equal(begin(), null);
  assert.equal(controller.next('svc-a', candidates).id, 'svc-c');
  time = 10_000;
  assert.deepEqual(begin().finish('success'), { state: 'half-open', successes: 1, required: 2 });
  assert.deepEqual(begin().finish('failure'), { state: 'open', successes: 0, required: 2 });
  assert.equal(begin(), null, 'A probe failure must not wait for the regular failure threshold');
  time = 20_000;
  assert.deepEqual(begin().finish('success'), { state: 'half-open', successes: 1, required: 2 });
  assert.deepEqual(begin().finish('success'), { state: 'closed', successes: 2, required: 2 });
  assert.equal(begin().finish('success'), null, 'No probe after reaching the success threshold');
});

test('only one half-open request is admitted; cancellation releases it and old completions cannot affect its generation', () => {
  let time = 0;
  const controller = createFailoverController({ enabled: true, failureThreshold: 1, cooldownSec: 5, probeSuccesses: 1 }, { now: () => time });
  const select = () => controller.begin('svc-b', { backup: true });
  const old = select();
  select().finish('pre-send-failure');
  time = 5000;
  const cancelled = select();
  assert.equal(select(), null, 'No concurrent probe for the same service');
  assert.equal(old.finish('success'), null);
  assert.equal(select(), null, 'An old result did not release another request’s lease');
  assert.equal(cancelled.finish('ignored'), null);
  const current = select();
  assert.equal(cancelled.finish('success'), null, 'A cancelled request cannot commit a late success');
  assert.equal(select(), null);
  assert.deepEqual(current.finish('success'), { state: 'closed', successes: 1, required: 1 });
});

test('next never returns current or a service outside the explicit order', () => {
  const controller = createFailoverController({ enabled: true, order: ['svc-c', 'svc-b'] });
  assert.equal(controller.next('svc-a', [{ id: 'svc-a' }, { id: 'svc-b' }, { id: 'svc-c' }]).id, 'svc-c');
});


test('directory persists failover order and strips unknown services while preserving protocol metadata', () => {
  const services = [{ id: 'svc-a', name: 'A', baseUrl: 'https://a.example/v1', models: ['fixture'], apiProtocol: 'chat' }, { id: 'svc-b', name: 'B', baseUrl: 'https://b.example/v1', models: ['fixture'], apiProtocol: 'responses' }];
  const bindings = Object.fromEntries(MODEL_MODES.map(mode => [mode.id, 'svc-a']));
  const directory = normalizeDirectory({ services, bindings, failover: { enabled: true, order: ['svc-b', 'missing'], failureThreshold: 3, cooldownSec: 30, probeSuccesses: 2 } }, value => value, value => value);
  assert.deepEqual(directory.failover.order, ['svc-b']);
  assert.equal(directory.failover.enabled, true);
  assert.equal(directory.services[1].apiProtocol, 'responses');
});

test('recommended circuit thresholds are configurable within the rolling window and default to three probes', () => {
  const defaults = normalizeFailoverPolicy({}, ['svc-a', 'svc-b']);
  assert.equal(defaults.errorRateThreshold, 0.6);
  assert.equal(defaults.errorRateWindow, 20);
  assert.equal(defaults.minimumSamples, 10);
  assert.equal(defaults.probeSuccesses, 3);
  const configured = normalizeFailoverPolicy({ errorRateThreshold: 0.75, errorRateWindow: 30, minimumSamples: 24, probeSuccesses: 2 }, ['svc-a']);
  assert.deepEqual([configured.errorRateThreshold, configured.errorRateWindow, configured.minimumSamples, configured.probeSuccesses], [0.75, 30, 24, 2]);
  assert.equal(normalizeFailoverPolicy({ errorRateWindow: 10, minimumSamples: 20 }, ['svc-a']).minimumSamples, 10);
});
