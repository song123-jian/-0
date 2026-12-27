import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { bundleCurrentSkills } = require('../build/bundle-current-skills.cjs');
const { bundledSkillRoots } = require('../electron/bundled-skills.cjs');
const { createSkillContext } = require('../electron/skill-context.cjs');
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-bundled-skills-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source'), destination = path.join(root, 'resources', 'bundled-skills');
  await fs.mkdir(path.join(source, 'skills', 'sample', 'references'), { recursive: true });
  await fs.mkdir(path.join(source, 'docs'), { recursive: true });
  await fs.writeFile(path.join(source, 'skills', 'sample', 'SKILL.md'), `---
name: sample
description: Guide
---
Read ../../docs/guide.md`);
  await fs.writeFile(path.join(source, 'skills', 'sample', 'references', 'local.md'), 'Local guide');
  await fs.writeFile(path.join(source, 'docs', 'guide.md'), 'Shared guide 中文');
  return { root, source, destination, config: { destination, sources: [{ source: path.join(source, 'skills/sample/SKILL.md'), manifest: 'plugins/sample/v1/skills/sample/SKILL.md', resourceRoot: 'plugins/sample/v1', sharedSource: source, origin: '插件 sample' }] } };
}
test('legacy bundle discovery remains compatible', async t => {
  const f = await fixture(t), roots = await bundledSkillRoots(path.dirname(f.destination));
  assert.equal(roots.length, 1); assert.equal(roots[0].scope, 'bundled'); assert.equal(roots[0].resourceRoot, undefined);
});
test('complete files and shared references are bundled with unique content indexed once', async t => {
  const f = await fixture(t);
  f.config.sources.push({ ...f.config.sources[0], manifest: 'personal/sample/SKILL.md', resourceRoot: 'personal', sharedSource: undefined, origin: '个人' });
  const result = await bundleCurrentSkills(f.config);
  assert.equal(result.sourceCount, 2); assert.equal(result.skills, 1); assert.equal(result.files, 5);
  const index = JSON.parse(await fs.readFile(path.join(f.destination, 'bundle-index.json'), 'utf8'));
  assert.equal(index.aliases[1].canonical, index.skills[0].manifest);
  const roots = await bundledSkillRoots(path.dirname(f.destination));
  assert.equal(roots.length, 1); assert.match(roots[0].label, /插件 sample/);
  assert.equal(await fs.readFile(path.join(f.destination, 'personal/sample/references/local.md'), 'utf8'), 'Local guide');
  await assert.rejects(bundleCurrentSkills(f.config), /已经存在/);
});
test('indexed bundles read shared files, preserve authorization and reject escaping their resource root', async t => {
  const f = await fixture(t); await bundleCurrentSkills(f.config);
  const [entry] = await bundledSkillRoots(path.dirname(f.destination));
  const skill = { id: 'bundled:sample', name: 'sample', originScope: 'bundled', absolutePath: path.join(entry.path, 'SKILL.md'), resourceRoot: entry.resourceRoot };
  const authorized = [];
  const tool = await createSkillContext({ skillId: skill.id, getSkills: async () => [skill], getPreferences: () => ({ skillsEnabled: true }), authorize: async (_operation, input) => authorized.push(input.path) });
  assert.equal((await tool.execute('skill_read', { path: '../../docs/guide.md' })).content, 'Shared guide 中文');
  assert.ok(authorized.includes(path.join(entry.resourceRoot, 'docs/guide.md')));
  assert.equal((await tool.execute('skill_read', { path: 'references/local.md' })).content, 'Local guide');
  for (const target of ['../../../../private.md', 'C:\\private', '../../docs/.env', '../../docs/guide.md:stream']) await assert.rejects(tool.execute('skill_read', { path: target }), /越出|相对|凭据|保护/);
  skill.resourceRoot = path.dirname(entry.resourceRoot);
  await assert.rejects(tool.execute('skill_list', {}), /更改/);
});
test('index rejects traversal, absolute paths, invalid versions and duplicate manifests', async t => {
  const f = await fixture(t); await bundleCurrentSkills(f.config);
  const file = path.join(f.destination, 'bundle-index.json'), original = JSON.parse(await fs.readFile(file, 'utf8'));
  for (const target of ['../SKILL.md', 'C:\\SKILL.md', 'ok/evil:stream', 'bad\u0000/SKILL.md']) {
    await fs.writeFile(file, JSON.stringify({ ...original, skills: [{ ...original.skills[0], manifest: target }] }));
    await assert.rejects(bundledSkillRoots(path.dirname(f.destination)), /无效|范围/);
  }
  await fs.writeFile(file, JSON.stringify({ ...original, version: 2 })); await assert.rejects(bundledSkillRoots(path.dirname(f.destination)), /版本/);
  await fs.writeFile(file, JSON.stringify({ ...original, skills: [original.skills[0], original.skills[0]] })); await assert.rejects(bundledSkillRoots(path.dirname(f.destination)), /条目/);
});
test('different packages with the same name keep their separate origins', async t => {
  const f = await fixture(t), other = path.join(f.root, 'other'); await fs.mkdir(other);
  await fs.writeFile(path.join(other, 'SKILL.md'), `---
name: sample
description: Other
---
Other contents`);
  f.config.sources.push({ source: path.join(other, 'SKILL.md'), manifest: 'personal/sample/SKILL.md', resourceRoot: 'personal', origin: '个人' });
  const result = await bundleCurrentSkills(f.config); assert.equal(result.skills, 2);
  assert.equal((await bundledSkillRoots(path.dirname(f.destination))).length, 2);
});
test('build input cannot write outside the declared destination', async t => {
  const f = await fixture(t);
  f.config.sources[0].manifest = '../outside/SKILL.md';
  await assert.rejects(bundleCurrentSkills(f.config), /路径|越界/);
  assert.equal(await fs.access(path.join(f.root, 'outside')).then(() => true, () => false), false);
});
