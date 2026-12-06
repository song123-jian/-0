import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { PLAN_TOOL, createImplementationRegistry, createOwnershipReviewGate } = require('../electron/model-ownership.cjs');
const { ROLES, CRITERIA, implementationReviewMessagesForRole, parseImplementationReview } = require('../electron/model-review.cjs');
const { runModelTask } = require('../electron/agent-runtime.cjs');
const { createAgentTools } = require('../electron/agent-tools.cjs');
const { createTaskFileChanges } = require('../electron/task-file-changes.cjs');
const candidates = ROLES.map(id => ({ id, text: id + ' original plan', eligible: true, eliminated: false }));
const scores = value => Object.fromEntries(Object.keys(CRITERIA).map(key => [key, value]));
const ready = () => JSON.stringify({ scores: scores(10), summary: '本人片段符合原方案和实际差异', findings: [] });
const issue = { issueId: 'guard', fragmentId: 'f-mode4', file: 'mode4.js', line: 1, severity: 'major', finding: '缺少边界处理', correction: '补充边界处理' };
const revise = () => JSON.stringify({ scores: scores(8), summary: '本人片段需要修正', findings: [issue] });
const snapshot = (roles = ['mode4'], suffix = '') => ({ complete: true, files: roles.map(role => ({ path: role + '.js', fragmentId: 'f-' + role, beforeHash: null, afterHash: role + suffix, beforeLines: 0, afterLines: 1, diff: '+' + role, reviewable: true })) });
const registryAt = root => {
  const registry = createImplementationRegistry({ candidates, workspaceRoot: root });
  registry.register({ fragments: ROLES.map(owner => ({ id: 'f-' + owner, owner, title: owner, source: owner + ' original plan', files: [owner + '.js'] })) });
  return registry;
};
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-ownership-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('all six owners receive only their own candidate, adopted fragment and actual diff', async t => {
  const root = await fixture(t), registry = registryAt(root), seen = [];
  const gate = createOwnershipReviewGate({ registry, candidates, review: async input => {
    seen.push(input.reviewer);
    assert.ok(input.fragments.every(item => item.owner === input.reviewer));
    assert.deepEqual(input.candidates.map(item => item.id), [input.reviewer]);
    const data = JSON.parse(implementationReviewMessagesForRole({ ...input, task: '目标' })[1].content);
    assert.deepEqual(data.files.map(item => item.path), [input.reviewer + '.js']);
    assert.deepEqual(data.ownCandidates.map(item => item.id), [input.reviewer]);
    return ready();
  } });
  assert.equal((await gate.inspect(snapshot(ROLES))).status, 'approved');
  assert.deepEqual(seen.sort(), [...ROLES].sort());
});

test('registration rejects fabricated attribution, reassignment and mixed file ownership', async t => {
  const root = await fixture(t), registry = registryAt(root);
  const fragment = { id: 'extra', owner: 'mode4', title: 'extra', source: 'fabricated', files: ['extra.js'] };
  assert.throws(() => registry.register({ fragments: [fragment] }), /逐字/);
  assert.throws(() => registry.register({ fragments: [{ ...fragment, source: 'mode4 original plan', files: ['mode5.js'] }] }), /同一文件/);
  assert.throws(() => registry.register({ fragments: [{ ...fragment, id: 'f-mode4', source: 'mode4 original plan' }] }), /重新分配/);
  assert.throws(() => registry.register({ fragments: [{ ...fragment, source: 'mode4 original plan', files: ['../outside.js'] }] }), /路径|项目/);
});

test('invalid plan paths explain the exact file-path requirement and can be corrected in the tool loop', async t => {
  const root = await fixture(t), registry = createImplementationRegistry({ candidates, workspaceRoot: root });
  const description = PLAN_TOOL.function.description;
  assert.match(description, /项目内相对文件路径/);
  assert.match(description, /目录|通配符/);
  let requests = 0, executions = 0;
  const events = [];
  const response = message => new Response(JSON.stringify({ choices: [{ message }] }), { headers: { 'content-type': 'application/json' } });
  const planCall = (id, files) => ({ role: 'assistant', tool_calls: [{ id, type: 'function', function: {
    name: PLAN_TOOL.function.name,
    arguments: JSON.stringify({ fragments: [{ id: 'f-mode4', owner: 'mode4', title: '修复路径反馈', source: 'mode4 original plan', files }] }),
  } }] });

  const result = await runModelTask({
    connection: { endpoint: 'https://fixture.invalid/v1/chat/completions', apiKey: 'fixture', model: 'fixture', toolProtocol: 'native', retryLimit: 0 },
    messages: [], tools: [PLAN_TOOL], emit: event => events.push(event),
    executeTool: async (_name, args) => { executions++; return registry.register(args); },
    fetchImpl: async (_url, init) => {
      requests++;
      if (requests === 1) return response(planCall('invalid-plan', ['src/*.js']));
      if (requests === 2) {
        const history = JSON.parse(init.body).messages;
        const toolResult = JSON.parse(history.findLast(message => message.role === 'tool').content);
        assert.match(toolResult.error, /明确的项目内相对文件路径/);
        assert.match(toolResult.error, /文件名/);
        return response(planCall('corrected-plan', ['src/app.js']));
      }
      return response({ role: 'assistant', content: '路径已更正，方案登记成功。' });
    },
  });

  assert.equal(requests, 3);
  assert.equal(executions, 2);
  assert.equal(registry.summary()[0].files[0], 'src/app.js');
  assert.match(result.text, /方案登记成功/);
  assert.equal(events.filter(event => event.type === 'operation' && event.operation.status === 'failed').length, 1);
});

test('takeover tools enforce owner path and prevent shell and junction escapes', async t => {
  const root = await fixture(t), registry = registryAt(root);
  await registry.beforeTool('write_file', { path: 'mode4.js' }, 'mode4');
  await assert.rejects(registry.beforeTool('read_file', { path: 'mode5.js' }, 'mode4'), /本人/);
  await assert.rejects(registry.beforeTool('write_file', { path: 'unknown.js' }), /登记/);
  await assert.rejects(registry.beforeTool('run_command', { command: 'write', plan_fragment: 'f-mode4' }, 'mode4'), /任意命令/);
  await assert.rejects(registry.beforeTool('run_command', { command: 'test' }), /plan_fragment/);
  const outside = await fixture(t);
  await fs.symlink(outside, path.join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  registry.register({ fragments: [{ id: 'link', owner: 'mode4', title: 'link', source: 'mode4 original plan', files: ['linked/test.js'] }] });
  await assert.rejects(registry.beforeTool('write_file', { path: 'linked/test.js' }, 'mode4'), /联接|链接/);
});

test('unregistered files, unreadable diffs and incomplete snapshots cannot pass', async t => {
  const root = await fixture(t), registry = registryAt(root);
  for (const context of [{ complete: false, files: [] }, { complete: true, files: [{ path: 'unknown.js', reviewable: true }] }, { complete: true, files: [{ path: 'mode4.js', reviewable: false }] }]) {
    const gate = createOwnershipReviewGate({ registry, candidates, review: async () => { throw Error('must not review'); } });
    assert.equal((await gate.inspect(context)).blocked, true);
  }
});

test('first issue returns to the sole writer; recurrence takes over once and reviews latest bytes', async t => {
  const root = await fixture(t);
  const registry = createImplementationRegistry({ candidates, workspaceRoot: root });
  registry.register({ fragments: [{ id: 'f-mode4', owner: 'mode4', title: 'guard', source: 'mode4 original plan', files: ['mode4.js'] }] });
  let takeovers = 0, inTakeover = false;
  const hashes = [];
  const gate = createOwnershipReviewGate({ registry, candidates, review: async input => {
    assert.equal(inTakeover, false);
    hashes.push(input.files[0].afterHash);
    return input.files[0].afterHash.endsWith('fixed') ? ready() : revise();
  }, takeover: async input => {
    assert.equal(input.owner, 'mode4');
    takeovers++; inTakeover = true;
    await Promise.resolve(); inTakeover = false;
    return { status: 'succeeded', evidence: [{ path: 'mode4.js', hash: 'fixed' }], context: snapshot(['mode4'], 'fixed') };
  } });
  assert.equal((await gate.inspect(snapshot())).status, 'revise');
  assert.equal(takeovers, 0);
  assert.equal((await gate.inspect(snapshot(['mode4'], 'writer-revision'))).status, 'approved');
  assert.equal(takeovers, 1);
  assert.deepEqual(hashes, ['mode4', 'mode4writer-revision', 'mode4fixed']);
});

test('repeated issue after owner takeover and missing evidence both block completion', async t => {
  const root = await fixture(t), registry = createImplementationRegistry({ candidates, workspaceRoot: root });
  registry.register({ fragments: [{ id: 'f-mode4', owner: 'mode4', title: 'guard', source: 'mode4 original plan', files: ['mode4.js'] }] });
  for (const evidence of [[], [{ path: 'mode4.js' }]]) {
    let takeovers = 0;
    const gate = createOwnershipReviewGate({ registry, candidates, review: async () => revise(), takeover: async () => { takeovers++; return { status: 'succeeded', context: snapshot(['mode4'], 'changed'), evidence }; } });
    assert.equal((await gate.inspect(snapshot())).status, 'revise');
    assert.equal((await gate.inspect(snapshot())).blocked, true);
    assert.equal(takeovers, 1);
  }
});

test('foreign findings and imaginary line numbers are rejected; vague low scores cannot trigger takeover', async t => {
  const root = await fixture(t), registry = createImplementationRegistry({ candidates, workspaceRoot: root });
  registry.register({ fragments: [{ id: 'f-mode4', owner: 'mode4', title: 'guard', source: 'mode4 original plan', files: ['mode4.js'] }] });
  const scope = registry.scopes(snapshot())[0];
  for (const finding of [{ ...issue, file: 'mode5.js' }, { ...issue, fragmentId: 'f-mode5' }, { ...issue, line: 999 }]) assert.throws(() => parseImplementationReview(JSON.stringify({ scores: scores(8), summary: '问题', findings: [finding] }), 'mode4', scope));
  const gate = createOwnershipReviewGate({ registry, candidates, review: async () => JSON.stringify({ scores: scores(8), summary: '没有定位依据', findings: [] }) });
  assert.equal((await gate.inspect(snapshot())).blocked, true);
});

test('real file writes are captured, owner checked and re-read before review, including outside edits', async t => {
  const root = await fixture(t), registry = createImplementationRegistry({ candidates, workspaceRoot: root });
  registry.register({ fragments: [{ id: 'f-mode4', owner: 'mode4', title: 'guard', source: 'mode4 original plan', files: ['mode4.js'] }] });
  const encryption = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => value.toString() };
  const tracker = createTaskFileChanges(path.join(root, 'records'), { encryption }).begin(crypto.randomUUID(), root, 'chat');
  const tools = createAgentTools({ workspaceRoot: root, fullAccess: false, authorize: async (op, input) => { if (op === 'file-write') await registry.beforeTool('write_file', { path: input.path }, 'mode4'); } });
  await tracker.run(() => tools.execute('write_file', { path: 'mode4.js', content: 'const valid = true;\n', expected_hash: 'new' }, {}));
  const actual = await tracker.snapshot();
  assert.equal(actual.complete, true);
  assert.match(actual.files[0].diff, /const valid = true/);
  assert.equal(registry.scopes(actual)[0].reviewer, 'mode4');
  await fs.writeFile(path.join(root, 'mode4.js'), 'changed by another task');
  assert.equal((await tracker.snapshot()).complete, false);
  await tracker.finish();
});

test('normal replies and goal_finish both obey the same completion gate', async () => {
  for (const goal of [null, {}]) {
    let calls = 0, reviews = 0;
    const result = await runModelTask({ connection: { endpoint: 'https://fixture.invalid/v1/chat/completions', apiKey: 'fixture', model: 'fixture', toolProtocol: 'native', retryLimit: 0 },
      messages: [], tools: [], goal, team: { beforeFinal: async () => ++reviews === 1 ? { status: 'revise', message: '补齐本人片段' } : null }, executeTool: async () => ({ ok: true }),
      fetchImpl: async () => { calls++; return new Response(JSON.stringify({ choices: [{ message: goal ? { role: 'assistant', tool_calls: [{ id: 'finish-' + calls, type: 'function', function: { name: 'goal_finish', arguments: JSON.stringify({ status: 'completed', summary: '完成', evidence: '实际结果' }) } }] } : { role: 'assistant', content: '完成' } }] }), { headers: { 'content-type': 'application/json' } }); },
    });
    assert.equal(calls, 2); assert.equal(reviews, 2);
    if (goal) assert.equal(result.goalStatus, 'completed');
  }
});

test('blocked review escapes the tool loop without submitting successful goal completion', async () => {
  let calls = 0;
  await assert.rejects(runModelTask({ connection: { endpoint: 'https://fixture.invalid/v1/chat/completions', apiKey: 'fixture', model: 'fixture', toolProtocol: 'native', retryLimit: 0 },
    messages: [], tools: [], goal: {}, executeTool: async () => ({ ok: true }), team: { beforeFinal: async () => ({ blocked: true, message: '实际差异不完整' }) },
    fetchImpl: async () => { calls++; return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', tool_calls: [{ id: 'finish', type: 'function', function: { name: 'goal_finish', arguments: JSON.stringify({ status: 'completed', summary: '完成', evidence: '实际结果' }) } }] } }] }), { headers: { 'content-type': 'application/json' } }); },
  }), /实际差异不完整/);
  assert.equal(calls, 1);
});
