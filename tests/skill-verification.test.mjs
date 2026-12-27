import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import tracker from '../electron/skill-verification.cjs';

const directory = path.resolve('workspace');
const passed = { ok: true, exitCode: 0, output: '# pass 1\n# fail 0\n', activity: { path: directory } };
const failed = { ...passed, ok: false, exitCode: 1 };
const first = 'node --test first.cjs', second = 'node --test second.cjs';
const hash = input => createHash('sha256').update(input).digest('hex');
function fixture() {
  const loaded = new Map(['a', 'b', 'only-loaded'].map(id => [id, { skillId: id, skillVersion: hash(id), skillName: id }]));
  return { loaded, proof: tracker.createSkillVerification(id => loaded.get(id)) };
}

test('only individually attributed successful checks produce records', () => {
  const { proof } = fixture();
  proof.prepare({ command: second })(passed);
  assert.deepEqual(proof.records(), []);
  proof.prepare({ command: first, skill_id: 'a' })(passed);
  proof.prepare({ command: second, skill_id: 'b' })(passed);
  const resolved = process.platform === 'win32' ? directory.toLowerCase() : directory;
  assert.deepEqual(proof.records().map(item => [item.skillId, item.verification.commandHash, item.verification.assertions]),
    [['a', hash(resolved + '\0' + first), 1], ['b', hash(resolved + '\0' + second), 1]]);
  proof.prepare({ command: first, skill_id: 'a' })(failed);
  assert.deepEqual(proof.records().map(item => item.skillId), ['b']);
});

test('reassigning the same command and resolved location cannot credit multiple skills', () => {
  const { proof } = fixture();
  proof.prepare({ command: first, skill_id: 'a' })(passed);
  proof.prepare({ command: first, cwd: './.', skill_id: 'b' })(passed);
  proof.prepare({ command: first, skill_id: 'a' })(passed);
  assert.deepEqual(proof.records(), []);
  proof.prepare({ command: first, skill_id: 'b' })({ ...passed, activity: { path: path.join(directory, 'independent') } });
  assert.deepEqual(proof.records().map(item => item.skillId), ['b']);
});

test('stale, failed, and skipped results cannot be recorded', () => {
  const { loaded, proof } = fixture();
  const inFlight = proof.prepare({ command: first, skill_id: 'a' });
  proof.invalidate();
  inFlight(passed);
  proof.prepare({ command: first, skill_id: 'a' })({ ok: false, requires_instruction_review: true });
  proof.prepare({ command: second, skill_id: 'b' })({ ...passed, exitCode: 2 });
  assert.deepEqual(proof.records(), []);
  proof.prepare({ command: first, skill_id: 'a' })(passed);
  proof.prepare({ command: second, skill_id: 'b' })(passed);
  loaded.set('a', { ...loaded.get('a'), skillVersion: hash('new version') });
  assert.deepEqual(proof.records().map(item => item.skillId), ['b']);
  assert.equal(proof.prepare({ command: 'Set-Content second.cjs invalid' }), null);
  assert.deepEqual(proof.records(), []);
});

test('unknown skill IDs and compound verification cannot be passed as attributable checks', () => {
  const { proof } = fixture();
  assert.throws(() => proof.prepare({ command: first, skill_id: 'not-loaded' }), /本轮已读取的精确技能标识/u);
  assert.throws(() => proof.prepare({ command: first, skill_id: ['a', 'b'] }), /本轮已读取的精确技能标识/u);
  assert.throws(() => proof.prepare({ command: 'npm test; exit 0', skill_id: 'a' }), /独立核对退出码/u);
  assert.throws(() => proof.prepare({ command: 'Get-ChildItem', skill_id: 'a' }), /独立核对退出码/u);
  proof.prepare({ command: first, skill_id: 'a' })({ ...passed, activity: { path: '.' } });
  assert.deepEqual(proof.records(), []);
});


test('exit code alone cannot certify a skill, and spacing variants do not yield two proofs', () => {
  const { proof: verification } = fixture();
  verification.prepare({ skill_id: 'a', command: 'node --test alpha-test.cjs' })({ ok: true, exitCode: 0, output: '', activity: { path: directory } });
  assert.equal(verification.records().length, 0);
  const completed = { ok: true, exitCode: 0, output: '# tests 1\n# pass 1\n# fail 0\n', activity: { path: directory } };
  verification.prepare({ skill_id: 'a', command: 'node --test alpha-test.cjs' })(completed);
  assert.equal(verification.records().length, 1);
  verification.prepare({ skill_id: 'b', command: 'node   --test  alpha-test.cjs ' })(completed);
  assert.equal(verification.records().length, 0);
});

test('a declared verification requires the exact command, real working directory and minimum assertions', () => {
  const loaded = { skillId: 'a', skillVersion: hash('a-with-checks'), skillName: 'a',
    skillChecks: { verification: { command: first, cwd: 'child', minAssertions: 2 } } };
  const proof = tracker.createSkillVerification(() => loaded, { workspaceRoot: directory });
  const inChild = { ...passed, activity: { path: path.join(directory, 'child') } };
  const twoPassing = { ...inChild, output: '# pass 2\n# fail 0\n' };
  proof.prepare({ skill_id: 'a', command: second })?.(twoPassing);
  proof.prepare({ skill_id: 'a', command: first, cwd: 'child' })(passed);
  proof.prepare({ skill_id: 'a', command: first, cwd: 'child' })(inChild);
  assert.deepEqual(proof.records(), []);
  proof.prepare({ skill_id: 'a', command: first, cwd: 'child' })(twoPassing);
  assert.equal(proof.records()[0]?.verification.assertions, 2);
  proof.invalidate();
  assert.deepEqual(proof.records(), []);
});
