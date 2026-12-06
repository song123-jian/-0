import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createLocalEnvironments, selected } = require('../electron/local-environments.cjs');
const { createWorktreeService } = require('../electron/worktrees.cjs');
const execute = promisify(execFile);
const git = (root, ...args) => execute('git', ['-C', root, ...args], { windowsHide: true, encoding: 'utf8' });

test('project environment saves scripts with revision protection and runs selected platform action', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-environment-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const service = createLocalEnvironments(path.join(root, 'profile'));
  const first = await service.read(root);
  const config = { ...first.config, name: 'Test', actions: [{ id: 'build', name: 'Build', scripts: { default: 'node -e "process.stdout.write(process.env.CODEX_SOURCE_TREE_PATH)"', win32: '', darwin: '', linux: '' } }] };
  const saved = await service.save(root, first.revision, config);
  assert.equal(saved.config.name, 'Test');
  assert.equal(saved.trusted, true);
  assert.equal(selected({ default: 'base', win32: 'windows' }, 'win32'), 'windows');
  await assert.rejects(service.save(root, first.revision, config), /已被其他操作修改/);
  const result = await service.run(root, root, 'action', 'build', process.env);
  assert.equal(result.ok, true);
  assert.equal(result.output, await fs.realpath(root));
  const changedConfig = { ...saved.config, name: 'Changed elsewhere' };
  await fs.writeFile(saved.path, JSON.stringify(changedConfig));
  assert.equal((await service.read(root)).trusted, false);
  await assert.rejects(service.run(root, root, 'action', 'build', process.env), /尚未在本机确认/);
  assert.equal((await fs.readFile(saved.path))[0], 123);
});

test('project environments remain independent across two projects', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-environment-projects-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const firstPath = path.join(root, 'first'), secondPath = path.join(root, 'second');
  await fs.mkdir(firstPath); await fs.mkdir(secondPath);
  const service = createLocalEnvironments(path.join(root, 'profile'));
  const first = await service.read(firstPath), second = await service.read(secondPath);
  await service.save(firstPath, first.revision, { ...first.config, name: 'First', actions: [
    { id: 'run', name: 'Run', scripts: { default: 'node -e "process.stdout.write(\'first\')"' } },
  ] });
  await service.save(secondPath, second.revision, { ...second.config, name: 'Second', actions: [
    { id: 'run', name: 'Run', scripts: { default: 'node -e "process.stdout.write(\'second\')"' } },
  ] });
  assert.equal((await service.read(firstPath)).config.name, 'First');
  assert.equal((await service.read(secondPath)).config.name, 'Second');
  assert.equal((await service.run(firstPath, firstPath, 'action', 'run', process.env)).output, 'first');
  assert.equal((await service.run(secondPath, secondPath, 'action', 'run', process.env)).output, 'second');
});

test('worktree setup and cleanup use project scripts, then preserve a clean recovery point', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-environment-tree-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo'), profile = path.join(root, 'profile');
  await fs.mkdir(repo); await fs.mkdir(profile);
  await git(repo, 'init'); await fs.writeFile(path.join(repo, 'readme.txt'), 'base');
  await git(repo, 'add', '.'); await git(repo, '-c', 'user.name=Environment Test', '-c', 'user.email=env@example.invalid', 'commit', '-m', 'fixture');
  const service = createLocalEnvironments(profile);
  const state = await service.read(repo);
  const marker = 'node -e "process.stdout.write(process.env.CODEX_WORKTREE_PATH)"';
  await service.save(repo, state.revision, { ...state.config, setup: { ...state.config.setup, default: marker }, cleanup: { ...state.config.cleanup, default: marker } });
  const trees = createWorktreeService(profile, () => repo, () => false, {
    afterCreate: (source, target) => service.run(source, target, 'setup', null, process.env),
    beforeRemove: async (source, target) => { const result = await service.run(source, target, 'cleanup', null, process.env); assert.equal(result.ok, true); },
  });
  const tree = await trees.create(repo);
  assert.equal(tree.setupResult.ok, true);
  assert.equal(tree.setupResult.output, tree.path);
  const snapshot = await trees.remove(tree.id);
  assert.equal((await trees.list()).snapshots[0].id, snapshot.id);
  await assert.rejects(fs.access(tree.path));
});
