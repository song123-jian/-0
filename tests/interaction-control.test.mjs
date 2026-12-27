import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createInteractionControl } from '../electron/interaction-control.cjs';

const deferred = () => { let done; const promise = new Promise(resolve => { done = resolve; }); return { promise, done }; };
const choice = { key: 'browser:tab-1', owner: 'root\0chat-1', surface: 'browser', label: 'https://example.test', identity: '42:https://example.test' };
const actor = (requestId = 'request-1') => ({ owner: choice.owner, requestId, signal: new AbortController().signal });

test('only the selected original surface can be claimed, with one task at a time', async () => {
  const service = createInteractionControl(); const task = actor();
  service.offer(choice);
  assert.throws(() => service.claim(choice.key, { ...task, owner: 'other-chat' }, choice.identity), /重新选择/);
  assert.throws(() => service.claim(choice.key, task, 'different-document'), /重新选择/);
  service.claim(choice.key, task, choice.identity);
  assert.throws(() => service.claim(choice.key, actor('request-2'), choice.identity), /重新选择/);
  assert.throws(() => service.track(choice, { ...task }), /另一任务/);
  assert.equal(await service.run(choice.key, task, task.signal, () => 'observed'), 'observed');
});

test('takeover revokes approvals, drains active work and drops queued writes', async () => {
  const events = []; const service = createInteractionControl({ notify: row => events.push(row.phase) });
  const task = actor(), approval = deferred(), started = deferred();
  let effects = 0;
  service.track(choice, task);
  const earlier = service.run(choice.key, task, task.signal, async lease => {
    started.done(); await approval.promise; lease.assert(); effects++;
  });
  const queued = service.run(choice.key, task, task.signal, () => ++effects);
  const failures = Promise.allSettled([earlier, queued]);
  await started.promise;
  const handoff = service.take(choice.key, task);
  assert.equal(service.get(choice.key).phase, 'pausing');
  await assert.rejects(service.run(choice.key, task, task.signal, () => ++effects), /操作权/);
  approval.done();
  await handoff;
  assert.equal(service.get(choice.key).phase, 'human');
  assert.deepEqual((await failures).map(result => result.status), ['rejected', 'rejected']);
  assert.equal(effects, 0);
  assert.deepEqual(events, ['ai','pausing','human']);
});

test('double continue resumes once after identity verification and clears observations', async () => {
  const service = createInteractionControl(); const task = actor(), verified = deferred();
  let invalidations = 0, verifies = 0;
  service.track({ ...choice, invalidate() { invalidations++; } }, task);
  await service.take(choice.key, task, 'sign-in');
  const waiting = service.wait(choice.key, task);
  const first = service.resume(choice.key, task, async identity => {
    verifies++;
    assert.equal(identity, choice.identity);
    await verified.promise;
  });
  assert.equal((await service.resume(choice.key, task, () => verifies++)).resumed, false);
  assert.equal(service.get(choice.key).phase, 'checking');
  verified.done();
  assert.equal((await first).resumed, true);
  assert.equal((await waiting).phase, 'ai');
  assert.equal(verifies, 1);
  assert.equal(invalidations, 2);
});

test('failed verification stays private and stopping rejects pending handback', async () => {
  const service = createInteractionControl(); const controller = new AbortController(), task = { ...actor(), signal: controller.signal };
  service.track(choice, task);
  await service.take(choice.key, task);
  await assert.rejects(service.resume(choice.key, task, () => { throw Error('different origin'); }), /different origin/);
  assert.equal(service.get(choice.key).phase, 'human');
  const pending = assert.rejects(service.wait(choice.key, task), /停止|交接/);
  controller.abort();
  await pending;
  assert.equal(service.entries().length, 0);
});

test('expired offers require a fresh user selection', async () => {
  let time = 0;
  const service = createInteractionControl({ now: () => time, offerMs: 5 });
  service.offer(choice);
  time = 5;
  assert.throws(() => service.claim(choice.key, actor(), choice.identity), /过期/);
  service.offer(choice);
  assert.equal(service.claim(choice.key, actor(), choice.identity).phase, 'ai');
});
