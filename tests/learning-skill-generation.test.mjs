import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createLearningSkillGeneration, learningSourcesBetween } = require('../electron/learning-skill-generation.cjs');
const { readSkillManifest, readPackageMetadata } = require('../electron/skill-package.cjs');

function encryption(key = crypto.randomBytes(32)) {
  return {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([iv, cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]);
    },
    decryptString(value) {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
      decipher.setAuthTag(value.subarray(value.length - 16));
      return Buffer.concat([decipher.update(value.subarray(12, value.length - 16)), decipher.final()]).toString('utf8');
    },
  };
}

const usefulSkill = {
  name: 'release-checklist',
  name_zh: '发布核对',
  description: '按项目证据核对候选包并记录真实发布结果。',
  when_to_use: '准备构建、安装或发布项目时使用。',
  steps: ['先确认实际入口、版本和构建来源。', '核对候选包的文件清单与关键哈希。', '在隔离环境按真实入口走通关键流程。', '记录通过范围、失败证据和补验条件。'],
  boundaries: ['不得把计划写成已完成结果。', '遇到资料保护或回滚条件不足时先暂停依赖操作。'],
  examples: ['记录版本、入口、环境、动作、预期、实际和证据路径。'],
};

async function fixture(t, options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-learning-skills-'));
  const cryptoBox = encryption();
  let clock = Date.parse('2026-12-19T00:00:00.000Z');
  const root = path.join(directory, 'learned-skills');
  const store = createLearningSkillGeneration({
    file: path.join(directory, 'sources.json'),
    skillRootForProject: projectId => path.join(root, projectId),
    encryption: cryptoBox,
    now: () => clock,
    generate: options.generate || (async () => structuredClone(usefulSkill)),
    validatePublished: options.validatePublished || (async ({ packageRoot, manifest, metadata }) => {
      const reread = await readSkillManifest(path.join(packageRoot, 'SKILL.md'), { includeContent: true });
      assert.equal(reread.name, manifest.name);
      assert.equal(metadata.policy.allowImplicitInvocation, false);
    }),
  });
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return { directory, root, store, cryptoBox, setClock(value) { clock = value; } };
}

const longSource = '项目约定：先读取当前版本和规则，按清单执行，逐项回读持久化结果并保存证据。'.repeat(2);

test('saves encrypted, sanitized sources after successful compaction and archive with project isolation', async t => {
  const f = await fixture(t);
  const secret = 'api_key=secret-value C:\\Users\\Alice\\private.txt';
  await f.store.recordCheckpoint({ projectId: 'project-a', sourceId: 'checkpoint-1', sourceRefHash: 'a'.repeat(64), content: longSource + ' ' + secret });
  await f.store.recordArchive({ projectId: 'project-a', sourceId: 'archive-1', sourceRefHash: 'b'.repeat(64), title: '已归档聊天', messages: [
    { role: 'user', content: longSource }, { role: 'assistant', content: '已按规则完成检查。' },
    { role: 'tool', content: 'tool output is excluded' }, { role: 'user', content: 'api_key=secret-value' },
  ] });
  await f.store.recordCheckpoint({ projectId: 'project-b', sourceId: 'checkpoint-2', sourceRefHash: 'c'.repeat(64), content: longSource });
  await f.store.recordCheckpoint({ projectId: 'project-a', sourceId: 'checkpoint-1', sourceRefHash: 'a'.repeat(64), content: longSource + ' ' + secret });

  const a = await f.store.load('project-a');
  const b = await f.store.load('project-b');
  assert.equal(a.sources.length, 2);
  assert.deepEqual(new Set(a.sources.map(row => row.kind)), new Set(['checkpoint', 'archive']));
  assert.equal(b.sources.length, 1);
  const disk = await fs.readFile(path.join(f.directory, 'sources.json'), 'utf8');
  assert.ok(!disk.includes('secret-value'));
  assert.ok(!disk.includes('项目约定'));
  assert.ok(!disk.includes('private.txt'));
});


test('collects only newly persisted project checkpoints and newly archived chats', () => {
  const checkpoint = { throughId: 'm1', sourceHash: 'a'.repeat(64), summary: longSource,
    createdAt: '2026-12-19T00:00:00.000Z' };
  const previous = { conversations: [
    { id: 'chat-a', projectId: 'project-a', archivedAt: null, messages: [{ id: 'm1', role: 'assistant' }] },
    { id: 'chat-b', projectId: 'project-b', archivedAt: null, messages: [] },
  ] };
  const next = { conversations: [
    { id: 'chat-a', title: '项目聊天', projectId: 'project-a', archivedAt: null,
      messages: [{ id: 'm1', role: 'assistant', contextCheckpoint: checkpoint }] },
    { id: 'chat-b', title: '归档聊天', projectId: 'project-b', archivedAt: '2026-12-19T01:00:00.000Z',
      messages: [{ id: 'm2', role: 'user', content: longSource }, { id: 'm3', role: 'assistant', content: longSource }] },
    { id: 'chat-standalone', projectId: '', archivedAt: '2026-12-19T01:00:00.000Z', messages: [{ id: 'm4', role: 'user', content: longSource }] },
  ] };
  const events = learningSourcesBetween(previous, next);
  assert.deepEqual(events.map(event => event.kind), ['checkpoint', 'archive']);
  assert.equal(events[0].projectId, 'project-a');
  assert.equal(events[0].content, longSource);
  assert.equal(events[1].projectId, 'project-b');
  assert.deepEqual(learningSourcesBetween(next, next), []);
});

test('splits large saved sources and consumes only the sources returned by the generator', async t => {
  const f = await fixture(t, { generate: async input => ({ skillSpec: usefulSkill, sourceIds: [input[0].id] }) });
  const large = longSource.repeat(80);
  await f.store.recordArchive({ projectId: 'project-a', sourceId: 'archive-large', sourceRefHash: '2'.repeat(64), messages: [
    { role: 'user', content: large }, { role: 'assistant', content: longSource },
  ] });
  const initial = await f.store.load('project-a');
  assert.ok(initial.sources.length > 1);
  assert.ok(initial.sources.every(row => row.excerpt.length > 0));
  const result = await f.store.generateForProject({ projectId: 'project-a', mode: 'manual', provider: 'local' });
  assert.equal(result.status, 'generated');
  assert.equal(result.movedToRecovery, 1);
  assert.equal(result.remainingSources, initial.sources.length - 1);
  assert.equal(result.snapshot.recycle.length, 1);
});

test('publishes a project-scoped Skill with implicit invocation disabled and moves sources to seven-day recovery', async t => {
  const f = await fixture(t);
  await f.store.recordCheckpoint({ projectId: 'project-a', sourceId: 'checkpoint-1', sourceRefHash: 'd'.repeat(64), content: longSource });
  const result = await f.store.generateForProject({ projectId: 'project-a', mode: 'manual' });
  assert.equal(result.status, 'generated');
  assert.equal(result.movedToRecovery, 1);
  assert.equal(result.snapshot.sources.length, 0);
  assert.equal(result.snapshot.recycle.length, 1);
  assert.equal(result.snapshot.recycle[0].reason, 'generated');
  assert.equal(Date.parse(result.snapshot.recycle[0].expiresAt) - Date.parse(result.snapshot.recycle[0].removedAt), 7 * 86_400_000);
  assert.equal(result.snapshot.generated.length, 1);
  const folder = result.generated.skillId.slice(result.generated.skillId.lastIndexOf(':') + 1);
  const skillFile = path.join(f.root, 'project-a', folder, 'SKILL.md');
  const manifest = await readSkillManifest(skillFile, { includeContent: true });
  const metadata = await readPackageMetadata(skillFile);
  assert.equal(manifest.name, usefulSkill.name);
  assert.equal(manifest.displayName, usefulSkill.name_zh);
  assert.equal(metadata.policy.allowImplicitInvocation, false);
  assert.ok(manifest.content.includes('来源说明'));
  await assert.rejects(fs.access(path.join(f.root, 'project-b', folder)));
});

test('generation failure keeps source records and manual clear supports preview, recovery, and expiry', async t => {
  const f = await fixture(t, { generate: async () => { throw new Error('local model unavailable'); } });
  await f.store.recordArchive({ projectId: 'project-a', sourceId: 'archive-1', sourceRefHash: 'e'.repeat(64), messages: [
    { role: 'user', content: longSource }, { role: 'assistant', content: longSource },
  ] });
  await assert.rejects(f.store.generateForProject({ projectId: 'project-a' }), /local model unavailable/);
  assert.equal((await f.store.load('project-a')).sources.length, 1);
  const preview = await f.store.previewClear('project-a');
  assert.equal(preview.archiveCount, 1);
  assert.equal(preview.sources.length, preview.count);
  assert.deepEqual(preview.sources.map(source => source.id), preview.ids);
  assert.equal(preview.sources[0].kind, 'archive');
  assert.ok(preview.sources[0].excerpt.length > 0);
  assert.ok(preview.sources[0].excerpt.length <= 180);
  assert.equal(Object.hasOwn(preview.sources[0], 'content'), false);
  assert.match(preview.note, /不删除聊天/);
  const cleared = await f.store.clearSources({ projectId: 'project-a', ids: preview.ids });
  assert.equal(cleared.sources.length, 0);
  assert.equal(cleared.recycle.length, 1);
  const restored = await f.store.restoreSources({ projectId: 'project-a', ids: preview.ids });
  assert.equal(restored.sources.length, 1);
  assert.equal(restored.recycle.length, 0);

  const secondPreview = await f.store.previewClear('project-a');
  await f.store.clearSources({ projectId: 'project-a', ids: secondPreview.ids });
  f.setClock(Date.parse('2026-12-27T00:00:00.001Z'));
  assert.equal((await f.store.load('project-a')).recycle.length, 0);
});

test('daily eligibility is per project and a failed automatic attempt is not retried until the next day', async t => {
  const start = Date.parse('2026-12-19T00:00:00.000Z');
  const f = await fixture(t, { generate: async () => { throw new Error('local model unavailable'); } });
  await f.store.recordCheckpoint({ projectId: 'project-a', sourceId: 'a', sourceRefHash: 'f'.repeat(64), content: longSource });
  await f.store.recordCheckpoint({ projectId: 'project-b', sourceId: 'b', sourceRefHash: '1'.repeat(64), content: longSource });
  assert.deepEqual(await f.store.eligibleProjects(['project-a', 'project-b']), ['project-a', 'project-b']);
  await assert.rejects(f.store.generateForProject({ projectId: 'project-a', mode: 'auto' }), /local model unavailable/);
  assert.deepEqual(await f.store.eligibleProjects(['project-a', 'project-b']), ['project-b']);
  f.setClock(start + 24 * 60 * 60_000 + 1);
  assert.deepEqual(await f.store.eligibleProjects(['project-a', 'project-b']), ['project-a', 'project-b']);
});

test('project automatic switches survive restart, preserve legacy defaults and do not block manual generation', async t => {
  const f = await fixture(t);
  for (const projectId of ['alpha', 'beta']) await f.store.recordCheckpoint({ projectId, sourceId: 'one', content: longSource });
  await f.store.configure({ autoEnabled: false }, 'alpha');
  const reopen = () => createLearningSkillGeneration({ file: path.join(f.directory, 'sources.json'), encryption: f.cryptoBox,
    skillRootForProject: id => path.join(f.root, id), generate: async () => usefulSkill });
  const store = reopen();
  assert.equal((await store.load('alpha')).auto.enabled, false);
  assert.equal((await store.load('beta')).auto.enabled, true);
  assert.deepEqual(await store.eligibleProjects(['alpha', 'beta']), ['beta']);
  assert.equal((await store.generateForProject({ projectId: 'alpha', mode: 'auto' })).status, 'skipped');
  assert.equal((await store.generateForProject({ projectId: 'beta', mode: 'auto' })).status, 'generated');
  assert.equal((await store.generateForProject({ projectId: 'alpha', mode: 'manual' })).status, 'generated');
  assert.equal((await store.load('beta')).recycle.length, 1);
  await store.configure({ autoEnabled: false });
  await store.configure({ autoEnabled: true }, 'beta');
  const restored = reopen();
  assert.equal((await restored.load('beta')).auto.enabled, true);
  assert.equal((await restored.load('new-project')).auto.enabled, false);
});

test('automatic generation enforces its project cooldown even when called directly and keeps new material', async t => {
  const f = await fixture(t);
  const projectId = 'alpha';
  const run = () => f.store.generateForProject({ projectId, mode: 'auto' });
  await f.store.recordCheckpoint({ projectId, sourceId: 'one', content: longSource });
  assert.equal((await run()).status, 'generated');
  await f.store.recordCheckpoint({ projectId, sourceId: 'two', content: longSource });
  assert.equal((await run()).status, 'skipped');
  assert.equal((await f.store.load(projectId)).sources.length, 1);
  f.setClock(Date.parse('2026-12-20T00:00:00.000Z'));
  const next = await run();
  assert.equal(next.status, 'generated');
  assert.equal(next.snapshot.generated.length, 2);
  assert.equal(next.snapshot.recycle.length, 2);
});
