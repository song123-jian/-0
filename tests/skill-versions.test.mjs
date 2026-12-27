import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { copySkillPackage } from '../electron/skill-package.cjs';
import { createSkillVersionPreviews, listSkillPackageHistory } from '../electron/skill-versions.cjs';

async function fixture(t, { version = '1.0.0', next = '2.0.0' } = {}) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-skill-versions-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const source = path.join(base, 'source'), target = path.join(base, 'active');
  const file = path.join(source, 'SKILL.md'), manifestPath = path.join(target, 'SKILL.md');
  const manifest = value => `---\nname: audit-skill\ndescription: inspect audit documents\n${value ? `metadata:\n  version: '${value}'\n` : ''}---\nRead the audit checklist.\n`;
  await fs.mkdir(path.join(source, 'references'), { recursive: true });
  await fs.writeFile(file, manifest(version));
  await fs.writeFile(path.join(source, 'references', 'checklist.md'), 'old checklist');
  await fs.writeFile(path.join(source, 'old.md'), 'no longer used');
  await copySkillPackage(file, target);
  await fs.writeFile(file, manifest(next));
  await fs.writeFile(path.join(source, 'references', 'checklist.md'), 'new checklist');
  await fs.writeFile(path.join(source, 'new.md'), 'new appendix');
  await fs.unlink(path.join(source, 'old.md'));
  return { base, source, target, file, manifestPath, skill: { id: 'audit', name: 'audit-skill', manifestPath, target }, manager: createSkillVersionPreviews() };
}

test('read-only preview detects references, version, additions and removals before promotion', async t => {
  const { target, file, skill, manager } = await fixture(t);
  const preview = await manager.preview(skill, { sourceManifest: file, scope: 'project-a' });
  assert.equal(preview.current.version, '1.0.0');
  assert.equal(preview.candidate.version, '2.0.0');
  assert.notEqual(preview.current.fingerprint, preview.candidate.fingerprint);
  assert.deepEqual(preview.changes.map(item => [item.path, item.kind]).sort(), [
    ['SKILL.md', 'modified'], ['new.md', 'added'], ['old.md', 'removed'], ['references/checklist.md', 'modified'],
  ]);
  assert.equal(await fs.readFile(path.join(target, 'references', 'checklist.md'), 'utf8'), 'old checklist');
  assert.deepEqual(await listSkillPackageHistory(skill), []);
  await assert.rejects(manager.apply({ ...skill, id: 'another' }, preview.token, { scope: 'project-a' }), /预览/u);
  await assert.rejects(manager.apply(skill, preview.token, { scope: 'project-b' }), /预览/u);
  let validated = false;
  const result = await manager.apply(skill, preview.token, { scope: 'project-a', authorize: async (source, mode) => {
    assert.equal(path.resolve(source), file); assert.equal(mode, 'update'); validated = true;
  } });
  assert.equal(validated, true);
  assert.equal(result.fingerprint, preview.candidate.fingerprint);
  assert.equal(await fs.readFile(path.join(target, 'references', 'checklist.md'), 'utf8'), 'new checklist');
  await assert.rejects(manager.apply(skill, preview.token, { scope: 'project-a' }), /预览/u);
});

test('reference-only changes without version still promote and can be rolled back from persisted history', async t => {
  const { target, file, skill, manager } = await fixture(t, { version: '', next: '' });
  const preview = await manager.preview(skill, { sourceManifest: file });
  assert.equal(preview.current.version, '');
  assert.equal(preview.candidate.version, '');
  assert.equal(preview.changes.some(item => item.path === 'SKILL.md'), false);
  await manager.apply(skill, preview.token);
  const [saved] = await listSkillPackageHistory(skill);
  assert.equal(saved.fingerprint, preview.current.fingerprint);
  const restarted = createSkillVersionPreviews();
  const rollback = await restarted.preview(skill, { historyId: saved.id });
  assert.equal(rollback.mode, 'rollback');
  assert.equal(rollback.candidate.fingerprint, saved.fingerprint);
  await restarted.apply(skill, rollback.token);
  assert.equal(await fs.readFile(path.join(target, 'references', 'checklist.md'), 'utf8'), 'old checklist');
  assert.equal(await fs.readFile(path.join(target, 'old.md'), 'utf8'), 'no longer used');
  await assert.rejects(fs.access(path.join(target, 'new.md')), { code: 'ENOENT' });
  assert.equal((await listSkillPackageHistory(skill)).length, 2);
});

test('rechecking both package fingerprints prevents stale previews from overwriting either version', async t => {
  const { source, target, file, skill, manager } = await fixture(t);
  const candidateChanged = await manager.preview(skill, { sourceManifest: file });
  await assert.rejects(manager.apply(skill, candidateChanged.token, { authorize: async () => {
    await fs.writeFile(path.join(source, 'references', 'checklist.md'), 'changed during permission');
  } }), /来源.*已变化/u);
  assert.equal(await fs.readFile(path.join(target, 'references', 'checklist.md'), 'utf8'), 'old checklist');
  const activeChanged = await manager.preview(skill, { sourceManifest: file });
  await fs.writeFile(path.join(target, 'references', 'checklist.md'), 'user edit');
  await assert.rejects(manager.apply(skill, activeChanged.token), /当前.*已变化/u);
  assert.equal(await fs.readFile(path.join(target, 'references', 'checklist.md'), 'utf8'), 'user edit');
  assert.deepEqual(await listSkillPackageHistory(skill), []);
});

test('concurrent confirmations from the same baseline preserve only one winning package and history entry', async t => {
  const { file, skill, manager } = await fixture(t);
  const first = await manager.preview(skill, { sourceManifest: file });
  const second = await manager.preview(skill, { sourceManifest: file });
  const results = await Promise.allSettled([manager.apply(skill, first.token), manager.apply(skill, second.token)]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(results.filter(item => item.status === 'rejected').length, 1);
  assert.equal((await listSkillPackageHistory(skill)).length, 1);
});

test('a modified history package cannot become a rollback candidate', async t => {
  const { base, file, skill, manager } = await fixture(t);
  const preview = await manager.preview(skill, { sourceManifest: file });
  const receipt = await manager.apply(skill, preview.token);
  const folder = path.join(base, '.scodex-versions');
  const [historyRoot] = await fs.readdir(folder);
  await fs.writeFile(path.join(folder, historyRoot, receipt.historyId, 'references', 'checklist.md'), 'modified archive');
  await assert.rejects(manager.preview(skill, { historyId: receipt.historyId }), /历史技能包内容已变化/u);
});
