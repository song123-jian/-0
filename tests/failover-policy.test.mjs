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
  assert.equal(policy.failureThreshold, 5);
  assert.equal(normalizeFailoverPolicy().enabled, false);
});

test('authentication, cancellation, parameter and unknown-result failures never switch', () => {
  for (const failure of [{ httpStatus: 401 }, { httpStatus: 422 }, { cancelled: true }, { resultUnknown: true }, { responseStarted: true }]) {
    assert.equal(isFailoverEligibleFailure(failure), false);
  }
  assert.equal(isFailoverEligibleFailure({ code: 'ECONNRESET', transient: true, confirmedNotSent: true }), true);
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
  const controller = createFailoverController({ enabled: true, failureThreshold: 1, cooldownSec: 5 }, { now: () => time });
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
