import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createSkillRegistry } = require('../electron/skill-registry.cjs');

test('skill registry preserves source identity and lifecycle state across refreshes', () => {
  const skill = { id: 'agents:code/SKILL.md', name: 'code', originScope: 'personal', sourceRoot: 'C:/skills' };
  const registry = createSkillRegistry([skill], { isAvailable: item => !item.unavailableReason });
  assert.equal(registry.get(skill.id).status, 'available');
  assert.equal(registry.get(skill.id).sourceScope, 'personal');
  assert.match(registry.get(skill.id).sourceId, /^path:/);

  registry.mark(skill.id, 'loaded');
  registry.refresh([{ ...skill, description: 'updated metadata' }]);
  assert.equal(registry.get(skill.id).status, 'loaded');
  assert.equal(registry.get(skill.id).description, 'updated metadata');

  registry.refresh([{ ...skill, unavailableReason: '依赖未连接' }]);
  assert.equal(registry.get(skill.id).status, 'blocked');
  assert.equal(registry.get(skill.id).statusReason, '依赖未连接');
});

test('removed skills disappear from the live registry', () => {
  const registry = createSkillRegistry([{ id: 'a', name: 'a' }, { id: 'b', name: 'b' }]);
  registry.refresh([{ id: 'a', name: 'a' }]);
  assert.deepEqual(registry.list().map(item => item.id), ['a']);
});
