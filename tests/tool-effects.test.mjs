import test from 'node:test';
import assert from 'node:assert/strict';
import { commandEffect, classifyOperationEffect, successfulWrite } from '../electron/tool-effects.cjs';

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
  for (const name of ['confirm_implementation', '识别项目源码', 'architecture_route', 'model_adapter']) {
    assert.equal(classifyOperationEffect({ name, status: 'succeeded' }), 'read', name);
    assert.equal(successfulWrite({ name, status: 'succeeded' }), false, name);
  }
});
