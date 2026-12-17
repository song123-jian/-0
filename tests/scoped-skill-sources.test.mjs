import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { listScopedSkillSources, assertDiscoveredSkill, availabilityForSkill } from '../electron/scoped-skill-sources.cjs';

async function workspace(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-scoped-skills-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  return base;
}

test('only expressly given safe roots are scanned; manifests alone produce metadata', async t => {
  const base = await workspace(t);
  const folder = path.join(base, '目录附件');
  const pkg = path.join(folder, '.agents', 'skills', 'only-this-turn');
  const outside = path.join(base, 'secret');
  await fs.mkdir(pkg, { recursive: true });
  await fs.mkdir(outside);
  const document = '---\nname: only-this-turn\nname_zh: 专属检查\ndescription: 核对临时编号\nmcp: [fixture-tool]\n---\nPRIVATE-BODY';
  await fs.writeFile(path.join(pkg, 'SKILL.md'), document);
  await fs.writeFile(path.join(outside, 'SKILL.md'), document.replace('only-this-turn', 'outside'));
  await fs.writeFile(path.join(folder, 'AGENTS.md'), document);
  await fs.symlink(outside, path.join(folder, 'linked'), 'junction');
  await fs.link(path.join(outside, 'SKILL.md'), path.join(folder, 'SKILL.md'));
  const rows = await listScopedSkillSources([{ path: folder, scope: 'temporary' }]);
  assert.deepEqual(rows.map(row => row.name), ['only-this-turn']);
  assert.equal(rows[0].displayName, '专属检查');
  assert.equal(rows[0].requiredMcp, 'fixture-tool');
  assert.equal(Object.hasOwn(rows[0], 'content'), false);
  assert.equal((await listScopedSkillSources([])).length, 0);
  assert.notEqual((await listScopedSkillSources([{ path: folder, scope: 'workspace', projectId: 'one' }]))[0].id,
    (await listScopedSkillSources([{ path: folder, scope: 'workspace', projectId: 'two' }]))[0].id);
});

test('installed, disconnected, denied and connected dependencies are distinct', () => {
  const skill = { requiredMcp: 'fixture-tool' };
  assert.match(availabilityForSkill(skill, [{ name: 'fixture-tool', status: 'disconnected', tools: [] }]), /未连接/);
  const online = [{ name: 'fixture-tool', status: 'connected', tools: [{ name: 'run', allowedInPlan: false }] }];
  assert.match(availabilityForSkill(skill, online, { readOnly: true }), /没有可用且获准/);
  assert.match(availabilityForSkill(skill, online, { allowed: false }), /权限/);
  assert.equal(availabilityForSkill(skill, online), '');
});

test('a replaced manifest or folder is not the source authorized for this turn', async t => {
  const base = await workspace(t);
  const root = path.join(base, '登记目录');
  await fs.mkdir(root);
  const manifest = path.join(root, 'SKILL.md');
  await fs.writeFile(manifest, '初始技能说明');
  const opts = [{ path: root, scope: 'workspace', projectId: 'project' }];
  const [first] = await listScopedSkillSources(opts);
  await assertDiscoveredSkill(first);
  await fs.writeFile(manifest, '改动说明，需重新提交');
  await assert.rejects(assertDiscoveredSkill(first), /来源已变化/);
  const [updated] = await listScopedSkillSources(opts);
  await assertDiscoveredSkill(updated);
  await fs.rename(root, path.join(base, '原目录'));
  await fs.mkdir(root);
  await fs.writeFile(manifest, '改动说明，需重新提交');
  await assert.rejects(assertDiscoveredSkill(updated), /来源已变化/);
});
