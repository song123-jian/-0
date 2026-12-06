import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createAgentsDocumentStore } = require('../electron/agents-document.cjs');
const { createInstructionContext } = require('../electron/instruction-context.cjs');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-agents-editor-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, file: path.join(root, 'AGENTS.md'), override: path.join(root, 'AGENTS.override.md'), store: createAgentsDocumentStore(root) };
}

test('opening a missing guide is read-only; explicit save creates the real UTF-8 guide used by tasks', async t => {
  const f = await fixture(t), initial = await f.store.read();
  assert.equal(initial.exists, false); assert.equal(initial.content, '');
  assert.deepEqual(await fs.readdir(f.root), []);
  const content = '# 本机规范\n\n1. 使用中文。\n2. 保留用户修改。\n';
  const saved = await f.store.save({ revision: initial.revision, content });
  assert.equal(saved.content, content); assert.equal(saved.exists, true);
  const bytes = await fs.readFile(f.file);
  assert.equal(new TextDecoder('utf-8', { fatal: true }).decode(bytes), content);
  assert.notDeepEqual([...bytes.subarray(0, 3)], [239, 187, 191]);
  const project = path.join(f.root, 'project'); await fs.mkdir(project);
  const context = await createInstructionContext({ workspaceRoot: project, scodexRoot: f.root });
  assert.equal(context.entries.filter(entry => entry.path === f.file).length, 1);
  assert.ok(context.content.includes(content));
  assert.equal((await createAgentsDocumentStore(f.root).read()).content, content);
  assert.deepEqual(await fs.readdir(f.root), ['AGENTS.md', 'project']);
});

test('saving preserves CRLF, removes an imported BOM and rotates exactly one recoverable backup', async t => {
  const f = await fixture(t), original = Buffer.from('\uFEFF# 旧规范\r\n保留编码\r\n');
  await fs.writeFile(f.file, original);
  let snapshot = await f.store.read();
  snapshot = await f.store.save({ revision: snapshot.revision, content: '\uFEFF# 新规范\n中文\n' });
  assert.equal(await fs.readFile(f.file, 'utf8'), '# 新规范\r\n中文\r\n');
  assert.deepEqual(await fs.readFile(snapshot.backupPath), original);
  const previous = await fs.readFile(f.file);
  snapshot = await f.store.save({ revision: snapshot.revision, content: '# 第三版\n' });
  assert.deepEqual(await fs.readFile(snapshot.backupPath), previous);
  assert.deepEqual((await fs.readdir(f.root)).sort(), ['AGENTS.md', 'AGENTS.md.scodex-previous']);
});

test('external writes are preserved and a stale editor never overwrites them', async t => {
  const f = await fixture(t); await fs.writeFile(f.file, 'initial');
  const initial = await f.store.read(); await fs.writeFile(f.file, 'external owner');
  await assert.rejects(f.store.save({ revision: initial.revision, content: 'stale draft' }), /外部修改/);
  assert.equal(await fs.readFile(f.file, 'utf8'), 'external owner');
  assert.deepEqual(await fs.readdir(f.root), ['AGENTS.md']);
});

test('normalized CRLF output also respects the file size limit', async t => {
  const f = await fixture(t); await fs.writeFile(f.file, 'keep\r\n');
  const before = await f.store.read();
  await assert.rejects(f.store.save({ revision: before.revision, content: '\n'.repeat(600000) }), /1 MiB/);
  assert.equal(await fs.readFile(f.file, 'utf8'), 'keep\r\n');
});

test('a newly created file and newly added override invalidate the editor revision', async t => {
  const f = await fixture(t), missing = await f.store.read();
  await fs.writeFile(f.file, 'created outside');
  await assert.rejects(f.store.save({ revision: missing.revision, content: 'draft' }), /外部修改/);
  const beforeOverride = await f.store.read(); await fs.writeFile(f.override, 'active override');
  await assert.rejects(f.store.save({ revision: beforeOverride.revision, content: 'draft' }), /外部修改/);
  const active = await f.store.read(); assert.equal(active.hasOverride, true);
  await f.store.save({ revision: active.revision, content: 'ordinary guide' });
  assert.equal(await fs.readFile(f.override, 'utf8'), 'active override');
  const context = await createInstructionContext({ workspaceRoot: f.root });
  assert.equal(context.entries.at(-1).path, f.override);
  assert.equal(context.entries.at(-1).content, 'active override');
  await fs.writeFile(f.override, ' \n'); assert.equal((await f.store.read()).hasOverride, false);
});

test('invalid input and damaged encoding cannot replace an existing guide', async t => {
  const f = await fixture(t); await fs.writeFile(f.file, 'keep'); const snapshot = await f.store.read();
  for (const content of ['bad\0text', '\uD800', 'x'.repeat(1024 * 1024 + 1)]) {
    await assert.rejects(f.store.save({ revision: snapshot.revision, content }), /UTF-8|1 MiB/);
  }
  await assert.rejects(f.store.save({ revision: 'invalid', content: 'bad' }), /版本无效/);
  assert.equal(await fs.readFile(f.file, 'utf8'), 'keep');
  await fs.writeFile(f.file, Buffer.from([255, 254]));
  await assert.rejects(f.store.read(), /不是有效 UTF-8/);
  assert.deepEqual(await fs.readFile(f.file), Buffer.from([255, 254]));
});

test('a linked directory is rejected and the external guide remains untouched', async t => {
  const f = await fixture(t), outside = path.join(f.root, 'outside'), link = path.join(f.root, 'linked');
  await fs.mkdir(outside); await fs.writeFile(path.join(outside, 'AGENTS.md'), 'outside rules');
  await fs.symlink(outside, link, 'junction');
  await assert.rejects(createAgentsDocumentStore(link).read(), /符号链接|目录联接/);
  assert.equal(await fs.readFile(path.join(outside, 'AGENTS.md'), 'utf8'), 'outside rules');
});

test('hard linked targets and backups are replaced without modifying their original sources', async t => {
  const f = await fixture(t), original = path.join(f.root, 'original.txt'), prior = path.join(f.root, 'prior.txt');
  await fs.writeFile(original, 'shared source'); await fs.link(original, f.file);
  await fs.writeFile(prior, 'prior source'); await fs.link(prior, f.file + '.scodex-previous');
  await f.store.save({ revision: (await f.store.read()).revision, content: 'new guide' });
  assert.equal(await fs.readFile(original, 'utf8'), 'shared source');
  assert.equal(await fs.readFile(prior, 'utf8'), 'prior source');
  assert.equal(await fs.readFile(f.file + '.scodex-previous', 'utf8'), 'shared source');
  assert.equal(await fs.readFile(f.file, 'utf8'), 'new guide');
});

test('busy guards protect both entry and final commit while editor reads remain available', async t => {
  const f = await fixture(t); await fs.writeFile(f.file, 'keep'); let busy = true;
  const guarded = createAgentsDocumentStore(f.root, { guard: async () => { if (busy) throw Error('任务正在运行'); } });
  const snapshot = await guarded.read();
  await assert.rejects(guarded.save({ revision: snapshot.revision, content: 'draft' }), /任务正在运行/);
  busy = false; let calls = 0;
  const interrupted = createAgentsDocumentStore(f.root, { guard: async () => { if (++calls === 2) throw Error('任务已开始'); } });
  await assert.rejects(interrupted.save({ revision: snapshot.revision, content: 'draft' }), /任务已开始/);
  assert.equal(await fs.readFile(f.file, 'utf8'), 'keep');
  assert.ok(!(await fs.readdir(f.root)).some(file => file.endsWith('.tmp')));
});

test('concurrent saves have a single writer and renderer paths cannot change the fixed target', async t => {
  const f = await fixture(t), initial = await f.store.read();
  const attempts = await Promise.allSettled(['one', 'two'].map(content => f.store.save({ revision: initial.revision, content, path: path.join(f.root, 'unrelated.txt') })));
  assert.equal(attempts.filter(value => value.status === 'fulfilled').length, 1);
  assert.match(attempts.find(value => value.status === 'rejected').reason.message, /另一个任务|外部修改/);
  assert.ok(['one', 'two'].includes(await fs.readFile(f.file, 'utf8')));
  assert.deepEqual(await fs.readdir(f.root), ['AGENTS.md']);
});
