import test from 'node:test';
import assert from 'node:assert/strict';
import { commandEffect, classifyOperationEffect, successfulWrite, satisfiesToolAction } from '../electron/tool-effects.cjs';

test('commands distinguish observation, verification, mutations and unknown scripts', () => {
  for (const value of ['Get-ChildItem .', 'rg 优化 src', 'Get-Content x | Select-String y', 'git diff --stat']) assert.equal(commandEffect(value), 'read', value);
  for (const value of ['node --test tests/a.test.mjs', 'npm run test:rules', 'python -m unittest', 'node tests/a-ui.cjs']) assert.equal(commandEffect(value), 'verify', value);
  for (const value of ['Set-Content x y', 'Get-Content x | Set-Content y', 'git apply x.patch', 'npm install x', 'Get-Item x; Remove-Item x']) assert.equal(commandEffect(value), 'write', value);
  for (const value of ['node change.cjs', 'Get-Content x > y', 'Get-Item x; node change.cjs', 'Get-Content $(Remove-Item x)', '']) assert.equal(commandEffect(value), 'unknown', value);
  assert.equal(classifyOperationEffect({ name: 'subagent.edit_file' }), 'write');
  assert.equal(successfulWrite({ name: 'edit_file', status: 'failed' }), false);
  assert.equal(successfulWrite({ name: 'edit_file', status: 'succeeded', replayed: true }), false);
  assert.equal(successfulWrite({ name: 'run_command', detail: 'node unknown.cjs', status: 'succeeded', exitCode: 0, trackedWritePaths: ['result.txt'] }), true);
  assert.equal(successfulWrite({ name: 'run_command', status: 'succeeded', exitCode: 1, trackedWritePaths: ['result.txt'] }), false);
});

test('runtime receipts for confirmed plans and project discovery do not count as unknown effects', () => {
  for (const name of ['confirm_implementation', '识别项目源码', 'architecture_route', 'model_adapter', 'model_failover', 'model_failover_probe']) {
    assert.equal(classifyOperationEffect({ name, status: 'succeeded' }), 'read', name);
    assert.equal(successfulWrite({ name, status: 'succeeded' }), false, name);
  }
});

test('skill lifecycle receipts are known non-mutating evidence', () => {
  for (const name of ['skill_applied', 'skill_verified', 'skill_read_instruction']) {
    assert.equal(classifyOperationEffect({ name, status: 'succeeded' }), 'read', name);
    assert.equal(successfulWrite({ name, status: 'succeeded' }), false, name);
  }
});

test('execution receipts require a completed successful non-replayed command of the requested kind', () => {
  const operation = { name: 'run_command', args: { command: 'node --test verify.cjs' }, status: 'succeeded', result: { ok: true, exitCode: 0 } };
  assert.equal(satisfiesToolAction(operation, 'verify'), true);
  assert.equal(satisfiesToolAction(operation, 'write'), false);
  assert.equal(satisfiesToolAction({ ...operation, replayed: true }, 'verify'), false);
  assert.equal(satisfiesToolAction({ ...operation, status: 'failed' }, 'verify'), false);
  for (const result of [{ ok: true }, { ok: false, exitCode: 0 }, { ok: true, exitCode: 1 },
    { ok: true, exitCode: 0, status: 'running' }, { ok: true, exitCode: 0, cancelled: true }]) {
    assert.equal(satisfiesToolAction({ ...operation, result }, 'verify'), false);
  }
  assert.equal(satisfiesToolAction({ ...operation, args: { command: 'Get-ChildItem .' } }, 'verify'), false);
  assert.equal(satisfiesToolAction({ ...operation, args: { command: 'node --version' } }, 'command'), true);
  assert.equal(satisfiesToolAction({ ...operation, name: 'update_plan' }, 'command'), false);
});
