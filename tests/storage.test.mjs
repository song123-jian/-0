import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { normalizeLibrary, createConversation } = require('../electron/conversations.cjs');
const { storageUsage } = require('../electron/storage.cjs');
const { createAgentService } = require('../electron/agents.cjs');
const { createWorktreeService } = require('../electron/worktrees.cjs');
const executeFile = promisify(execFile);
async function temporary(t) { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-storage-unit-')); t.after(() => fs.rm(root, { recursive: true, force: true })); return root; }
const git = (repo, args) => executeFile('git', ['-C', repo, ...args], { windowsHide: true, encoding: 'utf8' });
async function eventually(predicate) { for (let i = 0; i < 150; i++) { if (await predicate()) return; await new Promise((resolve) => setTimeout(resolve, 20)); } throw new Error('Timed out'); }

test('archives survive v2 round trip and never become the active conversation', () => {
  const archived = { ...createConversation('code'), archivedAt: new Date().toISOString(), draft: '中文草稿 🚀' };
  const library = normalizeLibrary({ activeId: archived.id, conversations: [archived] });
  assert.equal(library.conversations.length, 1);
  assert.equal(library.activeId, null);
  assert.equal(library.conversations.find((chat) => chat.id === archived.id).draft, '中文草稿 🚀');
  const roundTrip = normalizeLibrary(JSON.parse(JSON.stringify(library)));
  assert.equal(roundTrip.activeId, library.activeId);
  assert.deepEqual(
    roundTrip.conversations.map(({ id, archivedAt, draft }) => ({ id, archivedAt, draft })),
    library.conversations.map(({ id, archivedAt, draft }) => ({ id, archivedAt, draft })),
  );
  assert.equal(normalizeLibrary({ conversations: [{ id: 'old' }] }).conversations[0].archivedAt, null);
});

test('storage categories sum to actual file bytes, including archives and unknown files', async (t) => {
  const root = await temporary(t);
  const archive = { ...createConversation(), archivedAt: new Date().toISOString(), draft: '归档' };
  const library = normalizeLibrary({ conversations: [createConversation(), archive] });
  const files = { 'conversations.json': JSON.stringify(library), 'agent-runs.json': JSON.stringify({ tasks: [{ result: '独立结果' }] }), 'settings.json': '{"fontSize":16}', 'unknown.bin': Buffer.alloc(90) };
  for (const [name, data] of Object.entries(files)) await fs.writeFile(path.join(root, name), data);
  await fs.mkdir(path.join(root, 'worktrees')); await fs.writeFile(path.join(root, 'worktrees', 'sample.txt'), 'file');
  const result = await storageUsage(root);
  const expected = Object.values(files).reduce((sum, data) => sum + Buffer.byteLength(data), 4);
  assert.equal(result.total, expected);
  assert.equal(result.sizes.worktrees, 4);
  assert.equal(result.sizes.agents, Buffer.byteLength(files['agent-runs.json']));
  assert.equal(result.sizes.archived, Buffer.byteLength(JSON.stringify(library.conversations[1])));
  assert.equal(result.complete, true);
});

test('storage details count registered directories once and skip external links and unrelated content', async (t) => {
  const root = await temporary(t);
  const profile = path.join(root, 'profile');
  const external = path.join(root, 'external-worktrees');
  const chats = path.join(root, 'external-chats');
  const unrelated = path.join(root, 'project');
  const internal = path.join(profile, 'custom-worktrees');
  const ids = ['3b5e7d6b-7894-42a3-ba2e-bd14c84d95cf', 'b46fa6f4-3096-45f7-b149-b1b71e2cd032', 'd26cebc4-c56e-44f3-9b8d-82a924dc05a7'];
  const [a, b, blocked] = [path.join(external, ids[0]), path.join(internal, ids[1]), path.join(external, ids[2])];
  for (const directory of [a, b, unrelated, chats]) await fs.mkdir(directory, { recursive: true });
  const write = (directory, name, bytes) => fs.writeFile(path.join(directory, name), Buffer.alloc(bytes));
  await Promise.all([write(a, 'alpha.bin', 128), write(b, 'beta.bin', 256), write(unrelated, 'project.bin', 4096),
    write(external, 'another-app.bin', 2048), write(chats, 'notes.bin', 1024)]);
  const history = JSON.stringify({ version: 2, conversations: [createConversation()] });
  await fs.writeFile(path.join(chats, 'conversations.json'), history);
  await fs.symlink(unrelated, blocked, process.platform === 'win32' ? 'junction' : 'dir');
  const records = { trees: [a, b, blocked].map((directory, index) => ({ id: ids[index], path: directory, rootDirectory: path.dirname(directory) })) };
  const manifest = JSON.stringify(records);
  await fs.writeFile(path.join(profile, 'worktree-state.json'), manifest);
  const result = await createWorktreeService(profile, () => unrelated).storageDirectories();
  assert.deepEqual(result.paths, await Promise.all([a, b].map(value => fs.realpath(value))));
  assert.equal(result.incomplete, true);
  const usage = await storageUsage(profile, { conversationDirectory: chats, worktreePaths: [...result.paths, result.paths[0]], worktreeUsageIncomplete: result.incomplete });
  assert.equal(usage.complete, false);
  assert.equal(usage.sizes.worktrees, 384);
  assert.equal(usage.total, 384 + Buffer.byteLength(manifest) + Buffer.byteLength(history));
  assert.deepEqual(usage.folders.map(({ kind, path, bytes, files }) => [kind, path, bytes, files]), [
    ['application', profile, 256 + Buffer.byteLength(manifest), 2],
    ['conversations', chats, Buffer.byteLength(history), 1],
    ['worktrees', external, 128, 1],
  ]);
});

test('storage breakdown accounts for chart payloads and unclassified chat files without double counting', async (t) => {
  const parent = await temporary(t);
  const chart = { id: 'chart-test', title: '用量验收', html: '<main>双项目图表</main>', widgetState: { enabled: true } };
  const active = { ...createConversation(), messages: [{ role: 'assistant', content: '图表', operations: [{ name: 'visualize_render', visualization: chart }] }] };
  const archived = { ...createConversation(), archivedAt: '2026-01-01T00:00:00Z', draft: '归档内容' };
  const bytes = Buffer.from(JSON.stringify({ conversations: [active, archived] }));
  const corrupt = Buffer.from('{半截的记录');
  for (const [filename, payload] of [['conversations.json', bytes], ['conversations.json.gz', gzipSync(bytes)]]) {
    const directory = path.join(parent, filename + '-profile');
    await fs.mkdir(directory);
    await fs.writeFile(path.join(directory, filename), payload);
    await fs.writeFile(path.join(directory, 'conversation.json'), corrupt);
    const usage = await storageUsage(directory);
    assert.ok(usage.sizes.visualizations > 0 && usage.sizes.chats > 0 && usage.sizes.archived > 0);
    if (filename.endsWith('.json')) {
      assert.equal(usage.sizes.visualizations, Buffer.byteLength(JSON.stringify(chart)));
      assert.equal(usage.sizes.chats + usage.sizes.visualizations, Buffer.byteLength(JSON.stringify(active)));
    }
    assert.equal(usage.compressedAllocation, filename.endsWith('.gz'));
    assert.equal(usage.chatDetails.unclassified, corrupt.length);
    assert.equal(usage.total, payload.length + corrupt.length);
    assert.equal(usage.chatDetails.envelope + usage.chatDetails.unclassified, usage.sizes.other);
  }
});

test('agent execution persists result; cancellation protects running records and restart marks interruption', async (t) => {
  const root = await temporary(t);
  const agents = createAgentService(root, async (task, controller) => task.prompt === '取消测试' ? new Promise((resolve, reject) => controller.signal.addEventListener('abort', () => reject(new Error('Stopped')), { once: true })) : '测试返回 🚀');
  await agents.initialize();
  const complete = await agents.start({ parentId: 'chat', prompt: '独立测试' });
  await eventually(async () => (await agents.list()).find((task) => task.id === complete.id).status === 'complete');
  assert.equal((await agents.list())[0].result, '测试返回 🚀');
  const pending = await agents.start({ parentId: 'chat', prompt: '取消测试' });
  await eventually(async () => (await agents.list())[0].status === 'running');
  await assert.rejects(agents.remove([pending.id]), /先停止/);
  assert.equal(agents.cancel(pending.id), true);
  await eventually(async () => (await agents.list())[0].status === 'cancelled');
  await agents.remove([pending.id]);
  const file = path.join(root, 'agent-runs.json');
  const state = JSON.parse(await fs.readFile(file, 'utf8')); state.tasks[0].status = 'running'; await fs.writeFile(file, JSON.stringify(state));
  await createAgentService(root, async () => '').initialize();
  assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).tasks[0].status, 'interrupted');
});

test('corrupt agent records are preserved and prompt failures never invoke execution', async (t) => {
  const root = await temporary(t); let calls = 0;
  const agents = createAgentService(root, async () => { calls++; return 'unused'; });
  await assert.rejects(agents.start({ prompt: '' }), /填写/);
  await fs.writeFile(path.join(root, 'agent-runs.json'), '{broken');
  await assert.rejects(agents.start({ prompt: '不要覆盖原文件' }), /原文件已保留/);
  assert.equal(await fs.readFile(path.join(root, 'agent-runs.json'), 'utf8'), '{broken');
  assert.equal(calls, 0);
});

test('real Git worktrees retain modified/ignored/new-commit/current copies and clean only approved IDs', async (t) => {
  const root = await temporary(t); const repo = path.join(root, 'repo'); const data = path.join(root, 'profile');
  await fs.mkdir(repo); await fs.mkdir(data);
  await git(repo, ['init']); await fs.writeFile(path.join(repo, 'readme.txt'), 'initial'); await fs.writeFile(path.join(repo, '.gitignore'), 'ignored.txt\n');
  await git(repo, ['add', '.']); await git(repo, ['-c', 'user.name=Storage Test', '-c', 'user.email=storage@example.invalid', 'commit', '-m', 'fixture']);
  let current = repo, unsaved = false;
  const trees = createWorktreeService(data, () => current, () => unsaved);
  const first = await trees.create(repo); const second = await trees.create(repo);
  assert.equal(await fs.readFile(path.join(first.path, 'readme.txt'), 'utf8'), 'initial');
  unsaved = true; await assert.rejects(trees.remove(second.id), /未保存编辑/); unsaved = false;
  await fs.writeFile(path.join(first.path, 'ignored.txt'), 'do not delete');
  await assert.rejects(trees.remove(first.id), /有修改/);
  assert.equal((await trees.list()).trees.find((item) => item.id === first.id).dirty, true);
  await fs.rm(path.join(first.path, 'ignored.txt'));
  await git(first.path, ['-c', 'user.name=Storage Test', '-c', 'user.email=storage@example.invalid', 'commit', '--allow-empty', '-m', 'unmerged']);
  await assert.rejects(trees.remove(first.id), /创建后的提交/);
  current = second.path; await assert.rejects(trees.remove(second.id), /正在使用/); current = repo;
  await trees.setRetention(1);
  await assert.rejects(trees.cleanup([second.id]), /列表已变化/);
  await trees.setRetention(0);
  const results = await trees.cleanup([first.id, second.id]);
  assert.equal(results[0].removed, false); assert.equal(results[1].removed, true);
  await assert.rejects(fs.access(second.path)); await fs.access(first.path);
  await assert.rejects(trees.setRetention(-1), /0–20/);
});

test('worktree settings preserve old roots and recovery refs restore clean copies', async (t) => {
  const root = await temporary(t), repo = path.join(root, 'repo'), data = path.join(root, 'profile'), custom = path.join(root, 'custom');
  await fs.mkdir(repo); await fs.mkdir(data); await fs.mkdir(custom);
  await git(repo, ['init']); await fs.writeFile(path.join(repo, 'readme.txt'), 'recoverable');
  await git(repo, ['add', '.']); await git(repo, ['-c', 'user.name=Storage Test', '-c', 'user.email=storage@example.invalid', 'commit', '-m', 'fixture']);
  const trees = createWorktreeService(data, () => repo);
  const first = await trees.create(repo);
  await trees.setSettings({ rootDirectory: custom, fetchBeforeCreate: true });
  const second = await trees.create(repo);
  assert.equal(second.rootDirectory, await fs.realpath(custom));
  assert.equal((await trees.list()).trees.length, 2);
  const snapshot = await trees.remove(first.id);
  assert.equal((await trees.list()).snapshots[0].id, snapshot.id);
  assert.equal((await git(repo, ['rev-parse', `refs/scodex/worktree-snapshots/${snapshot.id}`])).stdout.trim(), first.head);
  const restored = await trees.restoreSnapshot(snapshot.id);
  assert.equal(await fs.readFile(path.join(restored.path, 'readme.txt'), 'utf8'), 'recoverable');
  assert.equal(restored.rootDirectory, await fs.realpath(custom));
  await trees.removeSnapshot(snapshot.id);
  assert.equal((await trees.list()).snapshots.length, 0);
  await trees.setRetention(1);
  await trees.setSettings({ autoCleanup: true, confirmDelete: false });
  const newest = await trees.create(repo);
  assert.equal(newest.autoCleanupResults.length, 2);
  assert.ok(newest.autoCleanupResults.every(item => item.removed));
  assert.deepEqual((await trees.list()).trees.map(item => item.id), [newest.id]);
  assert.equal((await trees.list()).snapshots.length, 2);
  await assert.rejects(fs.access(second.path));
  await assert.rejects(fs.access(restored.path));
});

test('an old default root keeps its registered tree and uses the sibling root for new trees', async (t) => {
  const root = await temporary(t);
  const repo = path.join(root, 'repo'), profile = path.join(root, 'profile');
  const legacyRoot = path.join(profile, 'worktrees');
  await fs.mkdir(repo);
  await fs.mkdir(legacyRoot, { recursive: true });
  await git(repo, ['init']);
  await fs.writeFile(path.join(repo, 'readme.txt'), 'original');
  await git(repo, ['add', '.']);
  await git(repo, ['-c', 'user.name=Storage Test', '-c', 'user.email=storage@example.invalid', 'commit', '-m', 'fixture']);
  const head = (await git(repo, ['rev-parse', 'HEAD'])).stdout.trim();
  const id = 'd87d5bfb-80b2-4587-a010-83d3b979a8ea';
  const oldPath = path.join(legacyRoot, id);
  await git(repo, ['worktree', 'add', '--detach', '--', oldPath, head]);
  await fs.writeFile(path.join(oldPath, 'uncommitted.txt'), 'preserve me');
  const oldTree = { id, path: oldPath, repository: repo, head };
  const stateFile = path.join(profile, 'worktree-state.json');
  await fs.writeFile(stateFile, JSON.stringify({ version: 2, retainCount: 5, rootDirectory: legacyRoot, trees: [oldTree] }));

  const service = createWorktreeService(profile, () => repo);
  assert.equal((await service.list()).rootDirectory, profile + '-worktrees');
  await assert.rejects(service.setSettings({ rootDirectory: legacyRoot }), /旧默认根目录/);
  assert.equal(await service.isManagedWorkspace(oldPath), true);
  const added = await service.create(repo);
  assert.equal(added.rootDirectory, await fs.realpath(profile + '-worktrees'));
  assert.deepEqual(await service.projectAccess(added.path, [profile]), { managed: true, paths: [profile] });
  const reopened = createWorktreeService(profile, () => repo);
  assert.equal(await reopened.isManagedWorkspace(added.path), true);
  const listed = (await reopened.list()).trees.find(tree => tree.id === id);
  assert.equal(listed.path, oldPath);
  assert.equal(listed.dirty, true);
  assert.equal(await fs.readFile(path.join(oldPath, 'uncommitted.txt'), 'utf8'), 'preserve me');
});

test('automatic worktree cleanup waits when deletion confirmation is enabled', async (t) => {
  const root = await temporary(t), repo = path.join(root, 'repo'), data = path.join(root, 'profile');
  await fs.mkdir(repo); await fs.mkdir(data);
  await git(repo, ['init']); await fs.writeFile(path.join(repo, 'readme.txt'), 'initial');
  await git(repo, ['add', '.']); await git(repo, ['-c', 'user.name=Storage Test', '-c', 'user.email=storage@example.invalid', 'commit', '-m', 'fixture']);
  const trees = createWorktreeService(data, () => repo);
  await trees.setRetention(1);
  await trees.setSettings({ autoCleanup: true });
  const older = await trees.create(repo);
  const newer = await trees.create(repo);
  assert.equal(newer.autoCleanupResults, undefined);
  assert.equal((await trees.list()).trees.length, 2);
  await fs.access(older.path);
});

test('worktree root junction cannot redirect deletion outside the managed directory', async (t) => {
  const root = await temporary(t); const profile = path.join(root, 'profile'); const outside = path.join(root, 'outside');
  await fs.mkdir(profile); await fs.mkdir(outside);
  const id = 'd87d5bfb-80b2-4587-a010-83d3b979a8ea';
  await fs.mkdir(path.join(outside, id)); await fs.writeFile(path.join(outside, id, 'keep.txt'), 'preserved');
  await fs.symlink(outside, path.join(profile, 'worktrees'), process.platform === 'win32' ? 'junction' : 'dir');
  await fs.writeFile(path.join(profile, 'worktree-state.json'), JSON.stringify({ retainCount: 0, trees: [{ id, path: path.join(profile, 'worktrees', id), repository: root }] }));
  await assert.rejects(createWorktreeService(profile, () => root).remove(id), /根目录不能是符号链接/);
  assert.equal(await fs.readFile(path.join(outside, id, 'keep.txt'), 'utf8'), 'preserved');
});
