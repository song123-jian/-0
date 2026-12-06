import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import turns from '../electron/conversation-turns.cjs';
const { prepareTurnReplay, turnStamp } = turns;
const require = createRequire(import.meta.url);
const { createTaskFileChanges } = require('../electron/task-file-changes.cjs');
const { withFileCommit } = require('../electron/file-commit.cjs');
const { prepareContext, normalizeCheckpoint } = require('../electron/context-compaction.cjs');
const encryption = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-automatic-workflow-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'project'); await fs.mkdir(workspace);
  return { root, workspace, changes: createTaskFileChanges(path.join(root, 'records'), { encryption }) };
}
const chat = () => ({ id: 'chat', messages: [
  { id: 'u1', role: 'user', content: '修改项目', executionEnabled: true },
  { id: 'a1', role: 'assistant', content: '已修改', fileChanges: { id: '11111111-1111-4111-8111-111111111111', files: [{ path: 'a.js' }] } },
  { id: 'u2', role: 'user', content: '继续修改', executionEnabled: true },
  { id: 'a2', role: 'assistant', content: '已继续', fileChanges: { id: '22222222-2222-4222-8222-222222222222', files: [{ path: 'a.js' }] } },
] });

test('a recorded file write survives retry preparation and remains separately undoable', async t => {
  const { workspace, changes } = await fixture(t), target = path.join(workspace, 'a.js');
  await fs.writeFile(target, 'user baseline');
  const change = changes.begin(crypto.randomUUID(), workspace, 'chat');
  await change.run(() => withFileCommit(target, () => fs.writeFile(target, 'answer wrote this')));
  const record = await change.finish();
  const original = chat();
  Object.assign(original.messages.at(-1), { fileChanges: record, error: 'temporary' });
  const result = prepareTurnReplay(original, { type: 'retry-message', messageId: 'a2', stamp: turnStamp(original) });
  assert.deepEqual(result.messages.map(item => item.id), ['u1', 'a1']);
  assert.equal(await fs.readFile(target, 'utf8'), 'answer wrote this');
  assert.equal((await changes.details(record.id, 'chat')).undone, false);
  await changes.undoMany([record.id], { conversationId: 'chat', validate: async () => {}, withCommit: withFileCommit });
  assert.equal(await fs.readFile(target, 'utf8'), 'user baseline');
});

test('explicit conversation-only requests stay without execution access after persistence and retry', () => {
  const { normalizeLibrary } = require('../electron/conversations.cjs');
  const original = chat(); original.messages[2].executionEnabled = false; original.messages[3].error = 'temporary';
  const restored = normalizeLibrary({ activeId: original.id, conversations: [original] }).conversations[0];
  assert.equal(prepareTurnReplay(restored, { type: 'retry-message', messageId: 'a2', stamp: turnStamp(restored) }).user.executionEnabled, false);
});

test('batch undo restores overlapping successive answers from newest to oldest', async t => {
  const { workspace, changes } = await fixture(t), target = path.join(workspace, 'a.js');
  await fs.writeFile(target, 'user baseline');
  const first = changes.begin(crypto.randomUUID(), workspace, 'chat');
  await first.run(() => withFileCommit(target, () => fs.writeFile(target, 'first answer')));
  const a = await first.finish();
  const second = changes.begin(crypto.randomUUID(), workspace, 'chat');
  await second.run(() => withFileCommit(target, () => fs.writeFile(target, 'second answer')));
  const b = await second.finish();
  assert.equal(typeof changes.undoMany, 'function', 'Batch undo needs a grouped preflight before writing');
  const result = await changes.undoMany([b.id, a.id], { conversationId: 'chat', validate: async () => {}, withCommit: withFileCommit });
  assert.ok(result.every(record => record.undone));
  assert.equal(await fs.readFile(target, 'utf8'), 'user baseline');
  assert.ok((await changes.details(a.id, 'chat')).undone);
});

test('batch undo detects an older conflicting file before undoing a newer answer', async t => {
  const { workspace, changes } = await fixture(t), a = path.join(workspace, 'a'), b = path.join(workspace, 'b');
  await fs.writeFile(a, 'old a'); await fs.writeFile(b, 'old b');
  const first = changes.begin(crypto.randomUUID(), workspace, 'chat');
  await first.run(() => withFileCommit(a, () => fs.writeFile(a, 'answer a'))); const one = await first.finish();
  const second = changes.begin(crypto.randomUUID(), workspace, 'chat');
  await second.run(() => withFileCommit(b, () => fs.writeFile(b, 'answer b'))); const two = await second.finish();
  await fs.writeFile(a, 'later user edit');
  assert.equal(typeof changes.undoMany, 'function');
  await assert.rejects(changes.undoMany([two.id, one.id], { conversationId: 'chat', validate: async () => {}, withCommit: withFileCommit }), /后续修改/);
  assert.equal(await fs.readFile(a, 'utf8'), 'later user edit');
  assert.equal(await fs.readFile(b, 'utf8'), 'answer b');
  assert.equal((await changes.details(two.id, 'chat')).undone, false);
});

test('long history with unknown provider capacity stays intact until the provider reports pressure', async () => {
  const history = Array.from({ length: 8 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: '历史已确认资料。'.repeat(400) }));
  const system = { role: 'system', content: '系统约束保持原文。' }, current = { role: 'user', content: '本轮需求：核对 D:/project/main.js 和错误 E123。' };
  let calls = 0;
  const result = await prepareContext({ messages: [system, ...history, current], historyStart: 1, historyIds: history.map((_, i) => 'turn-' + i), capacityTokens: 0,
    summarize: async () => { calls++; return '已完成历史检查；保留用户约束；下一步核对 D:/project/main.js 与错误 E123。'; } });
  assert.equal(result.compacted, false); assert.equal(calls, 0);
  assert.deepEqual(result.messages, [system, ...history, current]);
});

test('valid summaries are not discarded by a fixed character ceiling', () => {
  const checkpoint = { summary: '保留关键证据。'.repeat(4000), throughId: 'message-1', sourceHash: 'a'.repeat(64), createdAt: new Date().toISOString() };
  assert.ok(normalizeCheckpoint(checkpoint));
});

test('automatic project discovery recognizes nested source roots and excludes credentials and dependencies', async t => {
  const { workspace } = await fixture(t), moduleFile = path.resolve('electron/project-context.cjs');
  assert.equal(await fs.stat(moduleFile).then(() => true, () => false), true, 'Project source discovery is missing');
  const { discoverProjectContext } = require(moduleFile);
  await fs.mkdir(path.join(workspace, 'frontend/src'), { recursive: true });
  await fs.writeFile(path.join(workspace, 'frontend/package.json'), JSON.stringify({ name: 'source-fixture', scripts: { build: 'vite build' }, dependencies: { react: '19' } }));
  await fs.writeFile(path.join(workspace, 'frontend/src/main.jsx'), 'export default function App() { return null; }');
  await fs.writeFile(path.join(workspace, '.env'), 'DO-NOT-SHARE-SOURCE-SECRET');
  await fs.mkdir(path.join(workspace, 'node_modules/fake'), { recursive: true });
  await fs.writeFile(path.join(workspace, 'node_modules/fake/package.json'), '{"name":"dependency-not-a-project"}');
  const result = await discoverProjectContext({ workspaceRoot: workspace });
  assert.ok(result.roots.some(root => root.path === 'frontend' && root.manifests.includes('package.json')));
  assert.ok(JSON.stringify(result).includes('src/main.jsx'));
  assert.ok(JSON.stringify(result).includes('react'));
  assert.ok(!JSON.stringify(result).includes('DO-NOT-SHARE-SOURCE-SECRET'));
  assert.ok(!JSON.stringify(result).includes('dependency-not-a-project'));
});
