import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createAgentTools } = require('../electron/agent-tools.cjs');
const { createMoveRecovery, inspectMoves } = require('../electron/project-file-moves.cjs');
const journalCodec = {
  isEncryptionAvailable: () => true,
  encryptString: text => Buffer.from(text, 'utf8'),
  decryptString: bytes => bytes.toString('utf8'),
};
const move = (from, to) => ({ from, to });
const projectId = 'file-safety-matrix-project';

async function fixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-207-file-safety-'));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, tools: createAgentTools({ workspaceRoot: root, ...options }) };
}

async function outsideDirectory(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-207-file-safety-outside-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

async function createFileSymlink(t, target, alias) {
  try {
    await fs.symlink(target, alias, process.platform === 'win32' ? 'file' : undefined);
    return true;
  } catch (error) {
    if (process.platform === 'win32' && ['EPERM', 'EACCES', 'ENOSYS'].includes(error.code)) {
      t.skip(`当前 Windows 环境不能创建文件符号链接：${error.code}`);
      return false;
    }
    throw error;
  }
}

async function createDirectoryJunction(target, alias) {
  await fs.symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir');
}

async function assertMissing(target) {
  await assert.rejects(fs.lstat(target), { code: 'ENOENT' });
}

async function recoveryFixture(t) {
  const { root: sandbox } = await fixture(t);
  const root = path.join(sandbox, 'project');
  const journal = path.join(sandbox, 'pending-moves');
  await fs.mkdir(root);
  const tools = createAgentTools({ workspaceRoot: root });
  const resolve = (relative, allowMissing = true) => tools.projectFiles.resolveMovePath(relative, allowMissing);
  const recovery = createMoveRecovery(journal, journalCodec);
  return { sandbox, root, journal, tools, resolve, recovery };
}

async function movePlan(f, pairs) {
  const moves = [];
  for (const { from, to } of pairs) {
    moves.push({ from: await f.resolve(from, false), to: await f.resolve(to, true) });
  }
  return (await inspectMoves(moves, { check: async () => {}, isDirty: () => false })).moves;
}

async function seedJournal(f, pairs) {
  const plan = await movePlan(f, pairs);
  await f.recovery.begin(projectId, plan);
  return fs.readdir(f.journal);
}

// 越界、路径规范与授权

test('matrix 01: Windows 保留设备名不能作为移动目标', async t => {
  if (process.platform !== 'win32') return t.skip('Windows 设备名规则仅在 Windows 上验证');
  const { root, tools } = await fixture(t);
  await fs.writeFile(path.join(root, 'source.txt'), 'owner');
  await assert.rejects(
    tools.execute('preview_file_moves', { moves: [move('source.txt', 'NUL.txt')] }),
    /普通相对文件路径/,
  );
  assert.equal(await fs.readFile(path.join(root, 'source.txt'), 'utf8'), 'owner');
});

test('matrix 02: 含点段的规范化别名在解析前拒绝', async t => {
  const { root, tools } = await fixture(t);
  await fs.writeFile(path.join(root, 'source.txt'), 'owner');
  await fs.mkdir(path.join(root, 'nested'));
  await assert.rejects(
    tools.execute('preview_file_moves', { moves: [move('source.txt', 'nested/../renamed.txt')] }),
    /普通相对文件路径/,
  );
  assert.equal(await fs.readFile(path.join(root, 'source.txt'), 'utf8'), 'owner');
  await assertMissing(path.join(root, 'renamed.txt'));
});

test('matrix 03: 移动拒绝文件符号链接源且保留链接目标', async t => {
  const { root, tools } = await fixture(t, { fullAccess: true });
  const target = path.join(root, 'real.txt');
  await fs.writeFile(target, 'owner');
  if (!(await createFileSymlink(t, target, path.join(root, 'alias.txt')))) return;
  await assert.rejects(
    tools.execute('preview_file_moves', { moves: [move('alias.txt', 'moved.txt')] }),
    /符号链接|联接|普通文件/,
  );
  assert.equal(await fs.readFile(target, 'utf8'), 'owner');
  await assertMissing(path.join(root, 'moved.txt'));
});

test('matrix 04: 移动拒绝指向外部文件的符号链接目标', async t => {
  const { root, tools } = await fixture(t, { fullAccess: true });
  const outside = await outsideDirectory(t);
  await fs.writeFile(path.join(root, 'source.txt'), 'source-owner');
  const outsideTarget = path.join(outside, 'existing.txt');
  await fs.writeFile(outsideTarget, 'outside-owner');
  if (!(await createFileSymlink(t, outsideTarget, path.join(root, 'alias.txt')))) return;
  await assert.rejects(
    tools.execute('preview_file_moves', { moves: [move('source.txt', 'alias.txt')] }),
    /名称已占用|符号链接|联接/,
  );
  assert.equal(await fs.readFile(path.join(root, 'source.txt'), 'utf8'), 'source-owner');
  assert.equal(await fs.readFile(outsideTarget, 'utf8'), 'outside-owner');
});

test('matrix 05: 拒绝已有硬链接别名的源文件', async t => {
  const { root, tools } = await fixture(t);
  const source = path.join(root, 'source.bin');
  await fs.writeFile(source, Buffer.from([1, 2, 3]));
  await fs.link(source, path.join(root, 'alias.bin'));
  await assert.rejects(
    tools.execute('preview_file_moves', { moves: [move('source.bin', 'moved.bin')] }),
    /硬链接/,
  );
  assert.deepEqual(await fs.readFile(source), Buffer.from([1, 2, 3]));
  await assertMissing(path.join(root, 'moved.bin'));
});

test('matrix 06: 预览后新增硬链接时执行阶段重新拒绝移动', async t => {
  const { root, tools } = await fixture(t);
  const source = path.join(root, 'source.bin');
  await fs.writeFile(source, Buffer.from([4, 5, 6]));
  const preview = await tools.execute('preview_file_moves', { moves: [move('source.bin', 'moved.bin')] });
  assert.equal(preview.ok, true);
  await fs.link(source, path.join(root, 'late-alias.bin'));
  await assert.rejects(tools.execute('move_files', { moves: preview.moves }), /硬链接/);
  assert.deepEqual(await fs.readFile(source), Buffer.from([4, 5, 6]));
  await assertMissing(path.join(root, 'moved.bin'));
});

test('matrix 07: 预览后源文件被删除时不创建目标', async t => {
  const { root, tools } = await fixture(t);
  const source = path.join(root, 'source.txt');
  await fs.writeFile(source, 'owner');
  const preview = await tools.execute('preview_file_moves', { moves: [move('source.txt', 'moved.txt')] });
  await fs.unlink(source);
  await assert.rejects(tools.execute('move_files', { moves: preview.moves }));
  await assertMissing(path.join(root, 'moved.txt'));
});

test('matrix 08: 已存在的目录目标冲突时保留目录与源文件', async t => {
  const { root, tools } = await fixture(t);
  await fs.writeFile(path.join(root, 'source.txt'), 'source-owner');
  await fs.mkdir(path.join(root, 'occupied'));
  await fs.writeFile(path.join(root, 'occupied', 'keep.txt'), 'directory-owner');
  await assert.rejects(
    tools.execute('preview_file_moves', { moves: [move('source.txt', 'occupied')] }),
    /名称已占用/,
  );
  assert.equal(await fs.readFile(path.join(root, 'source.txt'), 'utf8'), 'source-owner');
  assert.equal(await fs.readFile(path.join(root, 'occupied', 'keep.txt'), 'utf8'), 'directory-owner');
});

test('matrix 09: 检查后目标父目录身份变化时中止且不改动任一目录', async t => {
  const { root } = await fixture(t);
  const source = path.join(root, 'source.txt');
  const destination = path.join(root, 'destination');
  const parked = path.join(root, 'destination-before-swap');
  await fs.writeFile(source, 'source-owner');
  await fs.mkdir(destination);
  await fs.writeFile(path.join(destination, 'original.txt'), 'original-directory');
  let swapped = false;
  const tools = createAgentTools({ workspaceRoot: root, beginMoveRecovery: async () => {
    if (!swapped) {
      swapped = true;
      await fs.rename(destination, parked);
      await fs.mkdir(destination);
      await fs.writeFile(path.join(destination, 'replacement.txt'), 'replacement-directory');
    }
    return async () => {};
  } });
  const preview = await tools.execute('preview_file_moves', { moves: [move('source.txt', 'destination/moved.txt')] });
  const result = await tools.execute('move_files', { moves: preview.moves });
  assert.equal(swapped, true);
  assert.equal(result.ok, false);
  assert.equal(result.rollback.complete, true);
  assert.equal(await fs.readFile(source, 'utf8'), 'source-owner');
  assert.equal(await fs.readFile(path.join(parked, 'original.txt'), 'utf8'), 'original-directory');
  assert.equal(await fs.readFile(path.join(destination, 'replacement.txt'), 'utf8'), 'replacement-directory');
  await assertMissing(path.join(destination, 'moved.txt'));
});

test('matrix 10: 检查后目标父目录换为外部联接时不触及外部文件', async t => {
  const { root } = await fixture(t);
  const outside = await outsideDirectory(t);
  const source = path.join(root, 'source.txt');
  const destination = path.join(root, 'destination');
  const parked = path.join(root, 'destination-before-link');
  await fs.writeFile(source, 'source-owner');
  await fs.mkdir(destination);
  await fs.writeFile(path.join(outside, 'moved.txt'), 'outside-owner');
  let swapped = false;
  const tools = createAgentTools({ workspaceRoot: root, beginMoveRecovery: async () => {
    if (!swapped) {
      swapped = true;
      await fs.rename(destination, parked);
      await createDirectoryJunction(outside, destination);
    }
    return async () => {};
  } });
  const preview = await tools.execute('preview_file_moves', { moves: [move('source.txt', 'destination/moved.txt')] });
  const result = await tools.execute('move_files', { moves: preview.moves });
  assert.equal(swapped, true);
  assert.equal(result.ok, false);
  assert.equal(result.rollback.complete, true);
  assert.equal(await fs.readFile(source, 'utf8'), 'source-owner');
  assert.equal(await fs.readFile(path.join(outside, 'moved.txt'), 'utf8'), 'outside-owner');
  await assertMissing(path.join(parked, 'moved.txt'));
});

test('matrix 11: 任务分配范围不能借移动写入相邻目录', async t => {
  const { root } = await fixture(t);
  await fs.mkdir(path.join(root, 'assigned'));
  await fs.writeFile(path.join(root, 'assigned', 'source.txt'), 'assigned-owner');
  const tools = createAgentTools({ workspaceRoot: root, fullAccess: true, allowedPaths: ['assigned'] });
  await assert.rejects(
    tools.execute('preview_file_moves', { moves: [move('assigned/source.txt', 'sibling/moved.txt')] }),
    /分配范围/,
  );
  assert.equal(await fs.readFile(path.join(root, 'assigned', 'source.txt'), 'utf8'), 'assigned-owner');
  await assertMissing(path.join(root, 'sibling', 'moved.txt'));
});

test('matrix 12: 被篡改的预览哈希不能提交移动', async t => {
  const { root, tools } = await fixture(t);
  const source = path.join(root, 'source.txt');
  await fs.writeFile(source, 'owner');
  const preview = await tools.execute('preview_file_moves', { moves: [move('source.txt', 'moved.txt')] });
  const tampered = preview.moves.map(item => ({ ...item, expected_hash: '0'.repeat(64) }));
  await assert.rejects(tools.execute('move_files', { moves: tampered }), /源文件已变化/);
  assert.equal(await fs.readFile(source, 'utf8'), 'owner');
  await assertMissing(path.join(root, 'moved.txt'));
});

// 中断、冲突与回滚

test('matrix 13: 开始前已取消时不移动源文件也不创建目标', async t => {
  const { root, tools } = await fixture(t);
  const source = path.join(root, 'source.txt');
  await fs.writeFile(source, 'owner');
  const preview = await tools.execute('preview_file_moves', { moves: [move('source.txt', 'moved.txt')] });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    tools.execute('move_files', { moves: preview.moves }, { signal: controller.signal }),
    /已停止/,
  );
  assert.equal(await fs.readFile(source, 'utf8'), 'owner');
  await assertMissing(path.join(root, 'moved.txt'));
});

test('matrix 14: 所有目标暂存后取消时恢复完整批次', async t => {
  const { root } = await fixture(t);
  const controller = new AbortController();
  const destinations = ['out-one.txt', 'out-two.txt'].map(name => path.join(root, name));
  let watchStaging = false;
  const tools = createAgentTools({ workspaceRoot: root, async guard() {
    if (!watchStaging) return;
    const staged = await Promise.all(destinations.map(target => fs.lstat(target).then(() => true, error => {
      if (error.code === 'ENOENT') return false;
      throw error;
    })));
    if (staged.every(Boolean)) controller.abort();
  } });
  await fs.writeFile(path.join(root, 'one.txt'), 'one-owner');
  await fs.writeFile(path.join(root, 'two.txt'), 'two-owner');
  const preview = await tools.execute('preview_file_moves', { moves: [
    move('one.txt', 'out-one.txt'), move('two.txt', 'out-two.txt'),
  ] });
  watchStaging = true;
  const result = await tools.execute('move_files', { moves: preview.moves }, { signal: controller.signal });
  assert.equal(result.ok, false);
  assert.deepEqual(result.rollback, { complete: true, staged: 2, removed: 0, unresolved: [] });
  assert.equal(await fs.readFile(path.join(root, 'one.txt'), 'utf8'), 'one-owner');
  assert.equal(await fs.readFile(path.join(root, 'two.txt'), 'utf8'), 'two-owner');
  for (const target of destinations) await assertMissing(target);
});

test('matrix 15: 后续目标暂存失败时清除之前的暂存项', async t => {
  const { root, tools } = await fixture(t);
  const first = path.join(root, 'first.txt');
  const second = path.join(root, 'second.txt');
  const secondTarget = path.join(root, 'two.txt');
  await fs.writeFile(first, 'first-owner');
  await fs.writeFile(second, 'second-owner');
  const preview = await tools.execute('preview_file_moves', { moves: [
    move('first.txt', 'one.txt'), move('second.txt', 'two.txt'),
  ] });
  const link = fs.link;
  let failed = false;
  t.mock.method(fs, 'link', async (source, target) => {
    if (target === secondTarget && !failed) {
      failed = true;
      throw Object.assign(Error('injected second destination link failure'), { code: 'EACCES' });
    }
    return link(source, target);
  });
  const result = await tools.execute('move_files', { moves: preview.moves });
  assert.equal(failed, true);
  assert.equal(result.ok, false);
  assert.equal(result.rollback.complete, true);
  assert.equal(await fs.readFile(first, 'utf8'), 'first-owner');
  assert.equal(await fs.readFile(second, 'utf8'), 'second-owner');
  await assertMissing(path.join(root, 'one.txt'));
  await assertMissing(secondTarget);
});

test('matrix 16: 后续源删除失败时恢复已经删除的前项', async t => {
  const { root, tools } = await fixture(t);
  const first = path.join(root, 'first.txt');
  const second = path.join(root, 'second.txt');
  const preview = await (async () => {
    await fs.writeFile(first, 'first-owner');
    await fs.writeFile(second, 'second-owner');
    return tools.execute('preview_file_moves', { moves: [
      move('first.txt', 'one.txt'), move('second.txt', 'two.txt'),
    ] });
  })();
  const unlink = fs.unlink;
  let failed = false;
  t.mock.method(fs, 'unlink', async target => {
    if (target === second && !failed) {
      failed = true;
      throw Object.assign(Error('injected second source unlink failure'), { code: 'EACCES' });
    }
    return unlink(target);
  });
  const result = await tools.execute('move_files', { moves: preview.moves });
  assert.equal(failed, true);
  assert.equal(result.ok, false);
  assert.equal(result.rollback.complete, true);
  assert.equal(result.rollback.removed, 1);
  assert.equal(await fs.readFile(first, 'utf8'), 'first-owner');
  assert.equal(await fs.readFile(second, 'utf8'), 'second-owner');
  await assertMissing(path.join(root, 'one.txt'));
  await assertMissing(path.join(root, 'two.txt'));
});

test('matrix 17: 恢复日志路径被文件占用时拒绝开始并保留源文件', async t => {
  const { sandbox, root, resolve } = await recoveryFixture(t);
  const journalFile = path.join(sandbox, 'journal-is-a-file');
  await fs.writeFile(journalFile, 'owner');
  const recovery = createMoveRecovery(journalFile, journalCodec);
  const source = path.join(root, 'source.txt');
  await fs.writeFile(source, 'source-owner');
  const tools = createAgentTools({ workspaceRoot: root, beginMoveRecovery: moves => recovery.begin(projectId, moves) });
  const preview = await tools.execute('preview_file_moves', { moves: [move('source.txt', 'moved.txt')] });
  await assert.rejects(tools.execute('move_files', { moves: preview.moves }));
  assert.equal(await fs.readFile(source, 'utf8'), 'source-owner');
  assert.equal(await fs.readFile(journalFile, 'utf8'), 'owner');
  await assertMissing(path.join(root, 'moved.txt'));
  assert.equal(typeof resolve, 'function');
});

// 恢复日志作用域、冲突与重入

test('matrix 18: 启动恢复可回滚部分移动并且重复恢复无副作用', async t => {
  const f = await recoveryFixture(t);
  const first = path.join(f.root, 'first.txt');
  const second = path.join(f.root, 'second.txt');
  await fs.writeFile(first, 'first-owner');
  await fs.writeFile(second, 'second-owner');
  await seedJournal(f, [move('first.txt', 'one.txt'), move('second.txt', 'two.txt')]);
  await fs.rename(first, path.join(f.root, 'one.txt'));

  const resolveScope = async (id, root) => {
    assert.equal(id, projectId);
    assert.equal(root, f.root);
    return relative => f.resolve(relative, true);
  };
  assert.deepEqual(await f.recovery.recover(resolveScope), { restored: 1, blocked: 0 });
  assert.deepEqual(await f.recovery.recover(resolveScope), { restored: 0, blocked: 0 });
  assert.equal(await fs.readFile(first, 'utf8'), 'first-owner');
  assert.equal(await fs.readFile(second, 'utf8'), 'second-owner');
  await assertMissing(path.join(f.root, 'one.txt'));
  await assertMissing(path.join(f.root, 'two.txt'));
  assert.deepEqual(await fs.readdir(f.journal), []);
});

test('matrix 19: 恢复检测用户改写的目标并保留原内容与待处理日志', async t => {
  const f = await recoveryFixture(t);
  const source = path.join(f.root, 'source.txt');
  const destination = path.join(f.root, 'moved.txt');
  await fs.writeFile(source, 'baseline');
  const journalNames = await seedJournal(f, [move('source.txt', 'moved.txt')]);
  await fs.rename(source, destination);
  await fs.writeFile(destination, 'user-edit');

  assert.deepEqual(await f.recovery.recover(async () => relative => f.resolve(relative, true)), { restored: 0, blocked: 1 });
  assert.equal(await fs.readFile(destination, 'utf8'), 'user-edit');
  await assertMissing(source);
  assert.deepEqual(await fs.readdir(f.journal), journalNames);
});

test('matrix 20: 恢复拒绝绑定到另一项目的同名相对路径', async t => {
  const f = await recoveryFixture(t);
  const source = path.join(f.root, 'source.txt');
  const destination = path.join(f.root, 'moved.txt');
  await fs.writeFile(source, 'original-owner');
  await seedJournal(f, [move('source.txt', 'moved.txt')]);
  await fs.rename(source, destination);

  const otherRoot = path.join(f.sandbox, 'other-project');
  await fs.mkdir(otherRoot);
  const otherDestination = path.join(otherRoot, 'moved.txt');
  await fs.writeFile(otherDestination, 'other-owner');
  const otherTools = createAgentTools({ workspaceRoot: otherRoot });
  assert.deepEqual(await f.recovery.recover(async () => relative => otherTools.projectFiles.resolveMovePath(relative, true)), { restored: 0, blocked: 1 });
  assert.equal(await fs.readFile(destination, 'utf8'), 'original-owner');
  assert.equal(await fs.readFile(otherDestination, 'utf8'), 'other-owner');
  await assertMissing(source);
});

test('matrix 21: 恢复期间目标父目录换成外部联接时不触及外部文件', async t => {
  const f = await recoveryFixture(t);
  const parent = path.join(f.root, 'target');
  const savedParent = path.join(f.root, 'saved-target');
  const neighbor = path.join(f.sandbox, 'neighbor');
  const source = path.join(f.root, 'source.txt');
  await fs.mkdir(parent);
  await fs.mkdir(neighbor);
  await fs.writeFile(source, 'original-owner');
  await fs.writeFile(path.join(neighbor, 'moved.txt'), 'neighbor-owner');
  const journalNames = await seedJournal(f, [move('source.txt', 'target/moved.txt')]);
  await fs.rename(source, path.join(parent, 'moved.txt'));
  await fs.rename(parent, savedParent);
  await createDirectoryJunction(neighbor, parent);

  assert.deepEqual(await f.recovery.recover(async () => relative => f.resolve(relative, true)), { restored: 0, blocked: 1 });
  assert.equal(await fs.readFile(path.join(savedParent, 'moved.txt'), 'utf8'), 'original-owner');
  assert.equal(await fs.readFile(path.join(neighbor, 'moved.txt'), 'utf8'), 'neighbor-owner');
  await assertMissing(source);
  assert.deepEqual(await fs.readdir(f.journal), journalNames);
});

test('matrix 22: 损坏的恢复日志阻塞恢复且不触碰项目文件', async t => {
  const f = await recoveryFixture(t);
  const source = path.join(f.root, 'source.txt');
  await fs.writeFile(source, 'owner');
  await fs.mkdir(f.journal);
  const journalName = `${crypto.randomUUID()}.bin`;
  await fs.writeFile(path.join(f.journal, journalName), 'not-json');
  assert.deepEqual(await f.recovery.recover(async () => relative => f.resolve(relative, true)), { restored: 0, blocked: 1 });
  assert.equal(await fs.readFile(source, 'utf8'), 'owner');
  assert.deepEqual(await fs.readdir(f.journal), [journalName]);
});

test('matrix 23: 待恢复批次占用的路径不能被新批次复用', async t => {
  const f = await recoveryFixture(t);
  await fs.writeFile(path.join(f.root, 'source.txt'), 'owner');
  const firstPlan = await movePlan(f, [move('source.txt', 'first-target.txt')]);
  const secondPlan = await movePlan(f, [move('source.txt', 'second-target.txt')]);
  await f.recovery.begin(projectId, firstPlan);
  await assert.rejects(f.recovery.begin(projectId, secondPlan), /尚待恢复/);
  assert.equal(await fs.readFile(path.join(f.root, 'source.txt'), 'utf8'), 'owner');
  await assertMissing(path.join(f.root, 'first-target.txt'));
  await assertMissing(path.join(f.root, 'second-target.txt'));
  assert.equal((await fs.readdir(f.journal)).length, 1);
});
