import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import models from '../electron/model-modes.cjs';
import configStore from '../electron/model-connection.cjs';
import setup from '../electron/role-collaboration.cjs';
import runtime from '../electron/role-collaboration-runtime.cjs';
import policy from '../electron/model-execution-policy.cjs';
import routing from '../electron/architecture-routing.cjs';
import appServer from '../electron/scodex-app-server.cjs';
import conversations from '../electron/conversations.cjs';

const { MODEL_MODES, modeField, credentialField } = models;
const { rolePreset, roleTargets, normalizeRoleProfile, resolveRolePlan, roleConfirmationKey, savedRoleProfile, normalizeRoleExecution } = setup;
const { createRoleCollaboration, roleMaterials } = runtime;
const lead = { mode: 'main', model: 'fixture-1', serviceId: 'svc-one', protocol: 'chat' };

function configFor(bits = 63) {
  const directory = { bindings: {} }, config = { revision: 5, directory };
  MODEL_MODES.forEach(({ id }, i) => {
    config[modeField(id, 'model')] = 'fixture-' + (i + 1);
    config[modeField(id, 'models')] = ['fixture-' + (i + 1)];
    config[modeField(id, 'apiProtocol')] = i === 5 ? 'responses' : 'chat';
    config[modeField(id, 'routeEnabled')] = Boolean(bits & (1 << i));
    config[credentialField(id)] = true;
    directory.bindings[id] = i === 4 ? 'svc-two' : 'svc-one';
  });
  return config;
}

test('all 64 enabled-slot combinations respect every preset, caps and a selected non-main leader', () => {
  for (let mask = 0; mask < 64; mask++) {
    const config = configFor(mask);
    const active = roleTargets(config);
    const primary = active.at(-1) || lead;
    for (const count of [1, 2, 3, 4, 5, 6, 'auto']) {
      const cap = count === 'auto' ? 2 : count - 1;
      const plan = resolveRolePlan(config, primary, rolePreset(count));
      const assigned = plan.assignments.filter(item => item.status === 'planned');
      const distinctEligible = active.filter(item => item.model !== primary.model && (count !== 'auto' || item.serviceId === primary.serviceId));
      assert.equal(assigned.length, Math.min(distinctEligible.length, cap), 'mask ' + mask + ', tier ' + count);
      assert.equal(new Set(assigned.map(item => item.target.model)).size, assigned.length);
      assert.equal(plan.maxRequests, cap);
      assert.ok(assigned.every(item => item.target.model !== primary.model));
    }
  }
});

test('manual assignments reserve their model, flag duplicates across accounts and protocols, and never replace stale targets', () => {
  const config = configFor();
  config.mode4Model = 'FIXTURE-1';
  config.mode4Models = ['FIXTURE-1'];
  config.mode5Model = config.subagentModel;
  config.mode5Models = [config.subagentModel];
  const targets = roleTargets(config);
  const target = mode => targets.find(item => item.mode === mode);
  const profile = rolePreset(5);
  Object.assign(profile.roles.review, { target: target('mode4') });
  Object.assign(profile.roles.documents, { target: target('mode5'), required: true });
  Object.assign(profile.roles.counterexample, { target: { ...target('mode6'), serviceId: 'svc-gone' } });
  const plan = resolveRolePlan(config, lead, profile);
  assert.deepEqual(plan.assignments.map(entry => [entry.role, entry.detail, entry.target?.model]), [
    ['review', 'duplicate', 'FIXTURE-1'], ['evidence', '', 'fixture-3'], ['documents', '', 'fixture-2'],
    ['counterexample', 'unavailable', 'fixture-6'],
  ]);
  assert.equal(plan.crossAccount, true);
  assert.equal(plan.needsConfirmation, true);
  const key = roleConfirmationKey(plan, lead, 5, ['file.txt']);
  assert.notEqual(key, roleConfirmationKey(plan, lead, 6, ['file.txt']));
  assert.notEqual(key, roleConfirmationKey(plan, lead, 5, []));
  profile.roles.source_check = { enabled: true, required: true };
  assert.equal(normalizeRoleProfile(profile), null);
  assert.equal(normalizeRoleProfile({ count: 2, roles: { review: { enabled: true, target: { ...lead, model: 'https://example.test' } } } }), null);
  const auto = resolveRolePlan(config, lead, rolePreset('auto'));
  assert.ok(auto.assignments.every(item => !item.target || item.target.serviceId === lead.serviceId));
});

test('a profile keeps the chat selection as the only writer even when legacy routing is enabled', () => {
  const config = { ...configFor(), multiModelEnabled: true, implementationMode: 'main', architectureRoutingEnabled: true };
  const options = { selectedMode: 'mode5', model: 'fixture-5', modelSelection: 'auto', taskInput: { prompt: '检查' },
    options: { toolsEnabled: true, turnRoles: true } };
  const route = routing.resolveTurnRoute(config, options);
  assert.equal(route.mode, 'mode5');
  assert.equal(route.model, 'fixture-5');
  assert.equal(route.forcedImplementation, false);
  assert.equal(route.automatic, false);
});

test('role defaults persist separately from connector revisions and fall back from project to global', async t => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'scodex-role-profiles-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const file = path.join(temporary, 'model-connection.json');
  const open = () => configStore.createModelConnection(file, { blankOnMissing: true });
  let store = open();
  assert.equal((await store.get()).roleProfilesRevision, 0);
  const two = await store.saveRoleProfile({ profile: rolePreset(2), revision: 0 });
  await store.saveRoleProfile({ projectId: 'project-x', profile: rolePreset(6), revision: 1 });
  await assert.rejects(store.saveRoleProfile({ projectId: 'project-y', profile: rolePreset(6), revision: 1 }), /重新载入/);
  assert.equal(two.revision, 0);
  store = open();
  const loaded = await store.get();
  assert.equal(loaded.revision, 0);
  assert.equal(loaded.roleProfilesRevision, 2);
  assert.equal(savedRoleProfile(loaded, 'project-x').count, 6);
  assert.equal(savedRoleProfile(loaded, 'project-y').count, 2);
  assert.equal(savedRoleProfile(await store.saveRoleProfile({ projectId: 'project-x', profile: null, revision: 2 }), 'project-x').count, 2);
  assert.doesNotMatch(await readFile(file + '.roles.json', 'utf8'), /apiKey|fixture-secret/);
  await assert.rejects(readFile(file, 'utf8'), { code: 'ENOENT' });
});

const commonRuntime = (plan, profile, extra = {}) => {
  const controller = new AbortController(), states = [], requests = [];
  const role = createRoleCollaboration({ plan, profile, revision: 5, materials: { question: '问题' },
    confirmed: true, signal: controller.signal, pool: policy.createModelWorkPool(6), check: async () => {},
    open: async target => ({ ...target, apiProtocol: target.protocol, apiKey: 'fixture-secret', maxOutputTokens: 1200 }),
    authorize: async () => {}, fetchFor: (_target, check) => async () => check(), reserve: () => {}, wait: async () => {},
    run: async ({ messages, tools, connection, fetchImpl, maxRounds }) => {
      assert.deepEqual(tools, []);
      assert.equal(maxRounds, 1);
      assert.equal(connection.maxOutputTokens, 512);
      requests.push(JSON.parse(messages.at(-1).content));
      await fetchImpl();
      await assert.rejects(fetchImpl(), /预算/);
      return { text: JSON.stringify({ verdict: 'pass', summary: '复核回执' }) };
    },
    emitUsage: () => {}, publish: snapshot => states.push(snapshot), ...extra,
  });
  return { role, states, requests, controller };
};

test('required stages gate independently and both reviewers receive the identical immutable version', async () => {
  const profile = rolePreset(6);
  profile.roles.review.required = true;
  profile.roles.counterexample.required = true;
  const plan = resolveRolePlan(configFor(), lead, profile);
  const { role, requests } = commonRuntime(plan, profile);
  await role.start('before');
  assert.equal(role.snapshot().requiredReview, true);
  await role.start('after', { answer: '同一份主回复', artifactVersion: 'fixture-sha', changedFiles: 1 });
  await role.done();
  const reviewers = requests.filter(item => item.answer);
  assert.equal(reviewers.length, 2);
  assert.deepEqual(reviewers[0], reviewers[1]);
  assert.equal(role.snapshot().requiredReview, false);
  assert.equal(role.snapshot().requests, 5);
  assert.ok(role.snapshot().roles.every(item => item.status === 'succeeded'));
});

test('no consent prevents cross-account requests, an explicit denial has no fallback, and missing required verdict stays pending', async () => {
  const profile = rolePreset(2);
  profile.roles.review = { ...profile.roles.review, required: true, target: roleTargets(configFor()).find(item => item.mode === 'mode5') };
  const plan = resolveRolePlan(configFor(), lead, profile);
  const denied = commonRuntime(plan, profile, { confirmed: false });
  await denied.role.start('after', { answer: '答案' });
  assert.equal(denied.role.snapshot().requests, 0);
  assert.equal(denied.role.snapshot().roles[0].detail, 'unconfirmed');
  assert.equal(denied.role.snapshot().requiredReview, true);
  const permission = commonRuntime(plan, profile, { authorize: async () => { throw Error('denied'); } });
  await permission.role.start('after', { answer: '答案' });
  assert.equal(permission.role.snapshot().roles[0].detail, 'permission');
  assert.equal(permission.role.snapshot().requests, 0);
  const incomplete = commonRuntime(plan, profile, { run: async ({ fetchImpl }) => {
    await fetchImpl();
    return { text: JSON.stringify({ verdict: 'needs_attention', summary: '证据不足' }) };
  } });
  await incomplete.role.start('after', { answer: '答案' });
  assert.equal(incomplete.role.snapshot().requiredReview, true);
  assert.equal(incomplete.role.snapshot().roles[0].verdict, 'needs_attention');
  const changed = commonRuntime(plan, profile, { verifyArtifact: async () => { throw Error('changed'); } });
  await changed.role.start('after', { answer: '答案' });
  assert.equal(changed.role.snapshot().requiredReview, true);
  assert.equal(changed.role.snapshot().roles[0].detail, 'artifact-changed');
});

test('auto budget caps actual calls and pending optional work does not block, cancels and times out', async () => {
  const profile = rolePreset('auto');
  const plan = resolveRolePlan(configFor(), lead, profile);
  let visited = 0;
  const args = { deadlineMs: 45, run: async ({ signal, fetchImpl }) => {
    await fetchImpl();
    visited++;
    await delay(10_000, undefined, { signal });
  } };
  const timed = commonRuntime(plan, profile, args);
  await timed.role.start('before');
  await timed.role.start('after', { answer: '答案' });
  assert.equal(timed.role.snapshot().pending, true);
  await Promise.all([timed.role.done(), delay(60)]);
  assert.equal(visited, 2);
  assert.deepEqual(timed.role.snapshot().roles.map(item => item.detail), ['timeout', 'timeout']);
  const cancelled = commonRuntime(plan, profile, args);
  await cancelled.role.start('before');
  cancelled.role.cancel('different-primary');
  await cancelled.role.done();
  assert.equal(cancelled.role.snapshot().pending, false);
  assert.ok(cancelled.role.snapshot().roles.every(item => item.detail === 'different-primary'));
});

test('recovery reuses matching evidence and never replays already sent or unknown requests', async () => {
  const profile = rolePreset(4);
  const plan = resolveRolePlan(configFor(), lead, profile);
  const materials = roleMaterials({ prompt: '问题 Bearer fixture-secret', secrets: ['fixture-secret'], attachments: [{ parsed: true, name: 'file.txt', text: '资料' }], profile });
  assert.deepEqual(materials, { question: '问题 Bearer [已隐藏]' });
  const original = normalizeRoleExecution({ count: 4, profile, revision: 5, roles: plan.assignments.map(entry => ({ ...entry,
    status: entry.role === 'evidence' ? 'succeeded' : entry.role === 'documents' ? 'planned' : 'running',
    sent: entry.role !== 'documents', text: '原取证', version: runtime.versionFor(materials) })) });
  const restored = conversations.recoverPendingCollaborations({ conversations: [{ messages: [{ id: 'id', turnExecution: { roleCollaboration: original } }] }] });
  assert.equal(restored.conversations[0].messages[0].turnExecution.roleCollaboration.pending, false);
  const attempt = commonRuntime(plan, profile, { previous: original, sameConnection: true, materials });
  await attempt.role.start('before');
  await attempt.role.start('after', { answer: '答案' });
  await attempt.role.done();
  assert.equal(attempt.requests.length, 1);
  assert.equal(attempt.role.findings().find(item => item.role === '事实取证').text, '原取证');
  assert.equal(attempt.role.snapshot().roles.find(item => item.role === 'review').status, 'interrupted');
});

test('desktop app server completes the primary turn before publishing optional updates and guards superseded generations', async () => {
  const events = [], pending = [];
  const receiver = { isDestroyed: () => false, send: (_name, event) => events.push(event) };
  const server = appServer.createScodexAppServer({ execute: async turn => {
    let finish;
    const done = new Promise(resolve => { finish = resolve; });
    pending.push({ finish, turn, cancelled: false });
    turn.deferExecution(done, () => { pending.find(item => item.turn === turn).cancelled = true; finish(); });
    return { type: 'complete', text: '主回复' };
  } });
  const run = () => server.startTurn({ requestId: 'id', conversationId: 'chat', input: {}, desktop: true, receiver });
  await run();
  assert.equal(events.at(-1).type, 'turn/completed');
  assert.equal(server.size(), 0);
  assert.equal(server.hasPendingAuxiliary('id'), true);
  pending[0].turn.emitExecution({ name: 'first-late' });
  assert.equal(events.at(-1).auxiliaryUpdate, true);
  assert.equal(events.at(-1).threadId, 'chat');
  await run();
  assert.equal(pending[0].cancelled, true);
  pending[0].turn.emitExecution({ name: 'superseded' });
  assert.ok(!events.some(event => event.execution?.name === 'superseded'));
  assert.equal(server.interrupt({}, 'id'), false);
  assert.equal(server.interrupt(receiver, 'id'), true);
  await server.stopAll();
});
