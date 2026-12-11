import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createAgentTools } = require('../electron/agent-tools.cjs');
const { createMoveRecovery, inspectMoves } = require('../electron/project-file-moves.cjs');
const textEdit = (file, oldText = 'old', newText = 'new') => ({ path: file, old_text: oldText, new_text: newText });
const move = (from, to) => ({ from, to });

async function fixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-file-security-matrix-'));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, tools: createAgentTools({ workspaceRoot: root, ...options }) };
}

async function outsideDirectory(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-file-security-outside-'));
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

async function assertMissing(file) {
  await assert.rejects(fs.lstat(file), { code: 'ENOENT' });
}

// 越界与路径规范边界

test('matrix 01: 拒绝盘符绝对路径并且不触碰盘外目标', async t => {
  const { tools } = await fixture(t, { fullAccess: true });
  await assert.rejects(
    tools.execute('preview_file_edits', { edits: [textEdit('C:\\outside\\victim.txt')] }),
    /相对文件路径/,
  );
});

test('matrix 02: 拒绝 UNC 路径并且不访问网络共享', async t => {
  const { tools } = await fixture(t, { fullAccess: true });
  await assert.rejects(
    tools.execute('preview_file_edits', { edits: [textEdit('\\\\server\\share\\victim.txt')] }),
    /相对文件路径/,
  );
});

test('matrix 03: 从嵌套目录反复回退越出项目时保留外部文件', async t => {
  const { root, tools } = await fixture(t);
  const nested = path.join(root, 'nested');
  const external = path.join(path.dirname(root), `${path.basename(root)}-outside.txt`);
  await fs.mkdir(nested);
  await fs.writeFile(external, 'external-owner');
  t.after(() => fs.rm(external, { force: true }));
  await assert.rejects(
    tools.execute('read_file', { path: `nested/../../${path.basename(external)}` }),
    /只能访问当前项目内/,
  );
  assert.equal(await fs.readFile(external, 'utf8'), 'external-owner');
});

test('matrix 04: 拒绝 Windows 保留设备名作为批量修改目标', async t => {
  const { tools } = await fixture(t);
  await assert.rejects(tools.execute('preview_file_edits', { edits: [textEdit('NUL.txt')] }), /相对文件路径/);
});

// 链接、授权目标与保护路径

test('matrix 05: 默认项目读取拒绝文件符号链接并保留链接目标', async t => {
  const { root, tools } = await fixture(t);
  const target = path.join(root, 'actual.txt');
  const alias = path.join(root, 'alias.txt');
  await fs.writeFile(target, 'owner-content');
  if (!(await createFileSymlink(t, target, alias))) return;
  await assert.rejects(tools.execute('read_file', { path: 'alias.txt' }), /符号链接|联接/);
  assert.equal(await fs.readFile(target, 'utf8'), 'owner-content');
});

test('matrix 06: 显式完整访问可读取指向非敏感外部普通文件的链接', async t => {
  const { root, tools } = await fixture(t, { fullAccess: true });
  const outside = await outsideDirectory(t);
  const target = path.join(outside, 'public-note.txt');
  await fs.writeFile(target, 'authorized-external-content');
  if (!(await createFileSymlink(t, target, path.join(root, 'external-note.txt')))) return;
  const result = await tools.execute('read_file', { path: 'external-note.txt' });
  assert.match(result.content, /authorized-external-content/);
});

test('matrix 07: 完整访问也拒绝经链接读取凭据文件', async t => {
  const { root, tools } = await fixture(t, { fullAccess: true });
  const secret = path.join(root, '.env');
  await fs.writeFile(secret, 'TOKEN=do-not-read');
  if (!(await createFileSymlink(t, secret, path.join(root, 'shortcut.txt')))) return;
  await assert.rejects(tools.execute('read_file', { path: 'shortcut.txt' }), /凭据|受保护/);
});

test('matrix 08: 完整访问不扩大项目内批量编辑对外部链接的路径权限', async t => {
  const { root, tools } = await fixture(t, { fullAccess: true });
  const outside = await outsideDirectory(t);
  const target = path.join(outside, 'owned.txt');
  await fs.writeFile(target, 'owner-content');
  if (!(await createFileSymlink(t, target, path.join(root, 'owned.txt')))) return;
  await assert.rejects(
    tools.execute('preview_file_edits', { edits: [textEdit('owned.txt', 'owner-content', 'agent-content')] }),
    /符号链接|联接/,
  );
  assert.equal(await fs.readFile(target, 'utf8'), 'owner-content');
});

test('matrix 09: 批量移动拒绝符号链接源文件', async t => {
  const { root, tools } = await fixture(t, { fullAccess: true });
  const target = path.join(root, 'real.txt');
  await fs.writeFile(target, 'owner-content');
  if (!(await createFileSymlink(t, target, path.join(root, 'linked.txt')))) return;
  await assert.rejects(
    tools.execute('preview_file_moves', { moves: [move('linked.txt', 'moved.txt')] }),
    /符号链接|联接/,
  );
  assert.equal(await fs.readFile(target, 'utf8'), 'owner-content');
  await assertMissing(path.join(root, 'moved.txt'));
});

test('matrix 10: 拒绝从指向项目外的目录联接读取并移动源文件', async t => {
  const { root, tools } = await fixture(t, { fullAccess: true });
  const outside = await outsideDirectory(t);
  await fs.writeFile(path.join(outside, 'source.bin'), Buffer.from([1, 2, 3]));
  await createDirectoryJunction(outside, path.join(root, 'linked'));
  await assert.rejects(
    tools.execute('preview_file_moves', { moves: [move('linked/source.bin', 'moved.bin')] }),
    /符号链接|联接/,
  );
  assert.deepEqual(await fs.readFile(path.join(outside, 'source.bin')), Buffer.from([1, 2, 3]));
  await assertMissing(path.join(root, 'moved.bin'));
});

test('matrix 11: 预览后父目录被替换为外部联接时不写入链接目标', async t => {
  const { root } = await fixture(t);
  const outside = await outsideDirectory(t);
  const parent = path.join(root, 'safe');
  const parked = path.join(root, 'safe-before-swap');
  await fs.mkdir(parent);
  await fs.writeFile(path.join(parent, 'note.txt'), 'old');
  await fs.writeFile(path.join(outside, 'note.txt'), 'outside-owner');
  let swapped = false;
  const tools = createAgentTools({ workspaceRoot: root, authorize: async operation => {
    if (operation !== 'file-write' || swapped) return;
    swapped = true;
    await fs.rename(parent, parked);
    await createDirectoryJunction(outside, parent);
  } });
  const preview = await tools.execute('preview_file_edits', { edits: [textEdit('safe/note.txt')] });
  await assert.rejects(tools.execute('edit_files', { preview_id: preview.preview_id }), /联接|父目录|路径/);
  assert.equal(await fs.readFile(path.join(outside, 'note.txt'), 'utf8'), 'outside-owner');
  assert.equal(await fs.readFile(path.join(parked, 'note.txt'), 'utf8'), 'old');
});

test('matrix 12: 移动预览拒绝指向外部文件的符号链接目标', async t => {
  const { root, tools } = await fixture(t, { fullAccess: true });
  const outside = await outsideDirectory(t);
  await fs.writeFile(path.join(root, 'source.txt'), 'source-owner');
  await fs.writeFile(path.join(outside, 'existing.txt'), 'outside-owner');
  if (!(await createFileSymlink(t, path.join(outside, 'existing.txt'), path.join(root, 'alias.txt')))) return;
  await assert.rejects(
    tools.execute('preview_file_moves', { moves: [move('source.txt', 'alias.txt')] }),
    /符号链接|联接/,
  );
  assert.equal(await fs.readFile(path.join(root, 'source.txt'), 'utf8'), 'source-owner');
  assert.equal(await fs.readFile(path.join(outside, 'existing.txt'), 'utf8'), 'outside-owner');
});

test('matrix 13: 批量移动拒绝有其他硬链接别名的源文件', async t => {
  const { root, tools } = await fixture(t);
  const source = path.join(root, 'source.bin');
  await fs.writeFile(source, Buffer.from([0, 255, 16]));
  await fs.link(source, path.join(root, 'alias.bin'));
  await assert.rejects(
    tools.execute('preview_file_moves', { moves: [move('source.bin', 'moved.bin')] }),
    /硬链接/,
  );
  assert.deepEqual(await fs.readFile(source), Buffer.from([0, 255, 16]));
  await assertMissing(path.join(root, 'moved.bin'));
});

// 预览基线、目标冲突与并发变化

test('matrix 14: 预检后源文件被同内容新文件替换时提交拒绝该身份竞态', async t => {
  const { root } = await fixture(t);
  const source = path.join(root, 'source.txt');
  await fs.writeFile(source, 'same-bytes');
  const tools = createAgentTools({ workspaceRoot: root, beginMoveRecovery: async () => {
    await fs.rename(source, path.join(root, 'preserved-original.txt'));
    await fs.writeFile(source, 'same-bytes');
    return async () => {};
  } });
  const preview = await tools.execute('preview_file_moves', { moves: [move('source.txt', 'moved.txt')] });
  const result = await tools.execute('move_files', { moves: preview.moves });
  assert.equal(result.ok, false);
  assert.equal(result.rollback.complete, true);
  assert.equal(await fs.readFile(source, 'utf8'), 'same-bytes');
  await assertMissing(path.join(root, 'moved.txt'));
});

test('matrix 15: 预览后源文件消失时移动失败且不创建目标', async t => {
  const { root, tools } = await fixture(t);
  const source = path.join(root, 'source.txt');
  await fs.writeFile(source, 'source-owner');
  const preview = await tools.execute('preview_file_moves', { moves: [move('source.txt', 'moved.txt')] });
  await fs.unlink(source);
  await assert.rejects(tools.execute('move_files', { moves: preview.moves }));
  await assertMissing(path.join(root, 'moved.txt'));
});

test('matrix 16: 移动路径含点段别名时在规范化前拒绝', async t => {
  const { root, tools } = await fixture(t);
  await fs.writeFile(path.join(root, 'source.txt'), 'owner-content');
  await fs.mkdir(path.join(root, 'nested'));
  await assert.rejects(
    tools.execute('preview_file_moves', { moves: [move('source.txt', 'nested/../source.txt')] }),
    /相对文件路径/,
  );
  assert.equal(await fs.readFile(path.join(root, 'source.txt'), 'utf8'), 'owner-content');
});

test('matrix 17: 已存在的目录目标名称冲突时不改变目录内容', async t => {
  const { root, tools } = await fixture(t);
  await fs.writeFile(path.join(root, 'source.txt'), 'source-owner');
  await fs.mkdir(path.join(root, 'occupied'));
  await fs.writeFile(path.join(root, 'occupied', 'keep.txt'), 'directory-owner');
  await assert.rejects(
    tools.execute('preview_file_moves', { moves: [move('source.txt', 'occupied')] }),
    /已占用/,
  );
  assert.equal(await fs.readFile(path.join(root, 'source.txt'), 'utf8'), 'source-owner');
  assert.equal(await fs.readFile(path.join(root, 'occupied', 'keep.txt'), 'utf8'), 'directory-owner');
});

test('matrix 18: 预检后并发创建目标时回退暂存项并保留竞争者文件', async t => {
  const { root } = await fixture(t);
  const sourceOne = path.join(root, 'one.txt');
  const sourceTwo = path.join(root, 'two.txt');
  const destinationOne = path.join(root, 'out-one.txt');
  const destinationTwo = path.join(root, 'out-two.txt');
  await fs.writeFile(sourceOne, 'one-owner');
  await fs.writeFile(sourceTwo, 'two-owner');
  const tools = createAgentTools({ workspaceRoot: root, beginMoveRecovery: async () => {
    await fs.writeFile(destinationTwo, 'concurrent-owner');
    return async () => {};
  } });
  const preview = await tools.execute('preview_file_moves', { moves: [
    move('one.txt', 'out-one.txt'), move('two.txt', 'out-two.txt'),
  ] });
  const result = await tools.execute('move_files', { moves: preview.moves });
  assert.equal(result.ok, false);
  assert.equal(result.rollback.complete, true);
  assert.equal(await fs.readFile(sourceOne, 'utf8'), 'one-owner');
  assert.equal(await fs.readFile(sourceTwo, 'utf8'), 'two-owner');
  await assertMissing(destinationOne);
  assert.equal(await fs.readFile(destinationTwo, 'utf8'), 'concurrent-owner');
});

test('matrix 19: 提交前目标父目录身份变化时拒绝移动并保留双方目录', async t => {
  const { root } = await fixture(t);
  const source = path.join(root, 'source.txt');
  const destinationDirectory = path.join(root, 'destination');
  const originalDirectory = path.join(root, 'destination-before-swap');
  await fs.writeFile(source, 'source-owner');
  await fs.mkdir(destinationDirectory);
  await fs.writeFile(path.join(destinationDirectory, 'original.txt'), 'original-directory');
  let swapped = false;
  const tools = createAgentTools({ workspaceRoot: root, beginMoveRecovery: async () => {
    if (!swapped) {
      swapped = true;
      await fs.rename(destinationDirectory, originalDirectory);
      await fs.mkdir(destinationDirectory);
      await fs.writeFile(path.join(destinationDirectory, 'replacement.txt'), 'replacement-directory');
    }
    return async () => {};
  } });
  const preview = await tools.execute('preview_file_moves', { moves: [move('source.txt', 'destination/moved.txt')] });
  const result = await tools.execute('move_files', { moves: preview.moves });
  assert.equal(result.ok, false);
  assert.equal(result.rollback.complete, true);
  assert.equal(await fs.readFile(source, 'utf8'), 'source-owner');
  assert.equal(await fs.readFile(path.join(originalDirectory, 'original.txt'), 'utf8'), 'original-directory');
  assert.equal(await fs.readFile(path.join(destinationDirectory, 'replacement.txt'), 'utf8'), 'replacement-directory');
  await assertMissing(path.join(destinationDirectory, 'moved.txt'));
});

test('matrix 20: 批量修改拒绝内容相同但文件身份已更换的目标', async t => {
  const { root, tools } = await fixture(t);
  const target = path.join(root, 'target.txt');
  await fs.writeFile(target, 'old');
  const preview = await tools.execute('preview_file_edits', { edits: [textEdit('target.txt')] });
  await fs.rename(target, path.join(root, 'preserved-original.txt'));
  await fs.writeFile(target, 'old');
  await assert.rejects(tools.execute('edit_files', { preview_id: preview.preview_id }), /预览后.*变化/);
  assert.equal(await fs.readFile(target, 'utf8'), 'old');
  assert.equal(await fs.readFile(path.join(root, 'preserved-original.txt'), 'utf8'), 'old');
});

test('matrix 21: 批次首项目标陈旧时不修改后续仍匹配的文件', async t => {
  const { root, tools } = await fixture(t);
  const first = path.join(root, 'first.txt');
  const second = path.join(root, 'second.txt');
  await fs.writeFile(first, 'old');
  await fs.writeFile(second, 'old');
  const preview = await tools.execute('preview_file_edits', { edits: [
    textEdit('first.txt'), textEdit('second.txt'),
  ] });
  await fs.writeFile(first, 'user-won-the-race');
  await assert.rejects(tools.execute('edit_files', { preview_id: preview.preview_id }), /预览后.*变化/);
  assert.equal(await fs.readFile(first, 'utf8'), 'user-won-the-race');
  assert.equal(await fs.readFile(second, 'utf8'), 'old');
  assert.deepEqual((await fs.readdir(root)).sort(), ['first.txt', 'second.txt']);
});

test('matrix 22: Windows 大小写别名重复目标不能在同一批次提交两次', { skip: process.platform !== 'win32' }, async t => {
  const { root, tools } = await fixture(t);
  await fs.writeFile(path.join(root, 'Name.txt'), 'old');
  await assert.rejects(tools.execute('preview_file_edits', { edits: [
    textEdit('Name.txt'), textEdit('name.txt'),
  ] }), /重复路径/);
  assert.equal(await fs.readFile(path.join(root, 'Name.txt'), 'utf8'), 'old');
});

test('matrix 23: 批量修改预览编号不能跨独立工具会话复用', async t => {
  const { root, tools: firstTools } = await fixture(t);
  const file = path.join(root, 'target.txt');
  await fs.writeFile(file, 'old');
  const preview = await firstTools.execute('preview_file_edits', { edits: [textEdit('target.txt')] });
  const secondTools = createAgentTools({ workspaceRoot: root });
  await assert.rejects(
    secondTools.execute('edit_files', { preview_id: preview.preview_id }),
    /当前对话没有/,
  );
  assert.equal(await fs.readFile(file, 'utf8'), 'old');
});

// 中断点与失败恢复

test('matrix 24: 首个文件写入前取消批次时不产生部分结果或暂存文件', async t => {
  const { root, tools } = await fixture(t);
  const file = path.join(root, 'target.txt');
  await fs.writeFile(file, 'old');
  const preview = await tools.execute('preview_file_edits', { edits: [textEdit('target.txt')] });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    tools.execute('edit_files', { preview_id: preview.preview_id }, { signal: controller.signal }),
    /已停止/,
  );
  assert.equal(await fs.readFile(file, 'utf8'), 'old');
  assert.deepEqual(await fs.readdir(root), ['target.txt']);
});

test('matrix 25: 原子暂存后重命名前取消时清理暂存并保留原文件', async t => {
  const { root } = await fixture(t);
  const controller = new AbortController();
  const file = path.join(root, 'target.txt');
  let dirtyChecks = 0;
  const tools = createAgentTools({ workspaceRoot: root, isDirty(target) {
    if (path.basename(target) === 'target.txt' && ++dirtyChecks === 3) controller.abort();
    return false;
  } });
  await fs.writeFile(file, 'old');
  const preview = await tools.execute('preview_file_edits', { edits: [textEdit('target.txt')] });
  const result = await tools.execute('edit_files', { preview_id: preview.preview_id }, { signal: controller.signal });
  assert.equal(result.ok, false);
  assert.deepEqual(result.files, []);
  assert.deepEqual(result.pending, ['target.txt']);
  assert.equal(await fs.readFile(file, 'utf8'), 'old');
  assert.deepEqual(await fs.readdir(root), ['target.txt']);
});

test('matrix 26: 所有移动目标暂存后取消时恢复所有源并移除暂存目标', async t => {
  let controller;
  let firstTarget;
  let secondTarget;
  const { root, tools } = await fixture(t, { async guard() {
    if (!controller) return;
    const [first, second] = await Promise.all([
      fs.lstat(firstTarget).then(() => true, error => error.code === 'ENOENT' ? false : Promise.reject(error)),
      fs.lstat(secondTarget).then(() => true, error => error.code === 'ENOENT' ? false : Promise.reject(error)),
    ]);
    if (first && second) controller.abort();
  } });
  controller = new AbortController();
  firstTarget = path.join(root, 'out-one.txt');
  secondTarget = path.join(root, 'out-two.txt');
  await fs.writeFile(path.join(root, 'one.txt'), 'one-owner');
  await fs.writeFile(path.join(root, 'two.txt'), 'two-owner');
  const preview = await tools.execute('preview_file_moves', { moves: [
    move('one.txt', 'out-one.txt'), move('two.txt', 'out-two.txt'),
  ] });
  const result = await tools.execute('move_files', { moves: preview.moves }, { signal: controller.signal });
  assert.equal(result.ok, false);
  assert.deepEqual(result.rollback, { complete: true, staged: 2, removed: 0, unresolved: [] });
  assert.equal(await fs.readFile(path.join(root, 'one.txt'), 'utf8'), 'one-owner');
  assert.equal(await fs.readFile(path.join(root, 'two.txt'), 'utf8'), 'two-owner');
  await assertMissing(firstTarget);
  await assertMissing(secondTarget);
});

// Observe the final async read by its staging file, not by counting checks.
function observeStagedRead(t, target, onRead) {
  const open = fs.open;
  let staged = false;
  t.mock.method(fs, 'open', async (file, flags, ...rest) => {
    if (staged && file === target && flags === 'r') onRead();
    const handle = await open(file, flags, ...rest);
    if (flags === 'wx' && path.dirname(file) === path.dirname(target)
        && /^\.scodex-.+\.tmp$/.test(path.basename(file))) staged = true;
    return handle;
  });
}

test('matrix 27: 最终编辑检查时发现磁盘修改，保留用户内容', async t => {
  const { root } = await fixture(t);
  const target = path.join(root, 'target.txt');
  let readingAfterStage = false, injected = false;
  observeStagedRead(t, target, () => { readingAfterStage = true; });
  const tools = createAgentTools({ workspaceRoot: root, isDirty(candidate) {
    if (candidate === target && readingAfterStage && !injected) {
      fsSync.writeFileSync(target, 'external-user-edit');
      injected = true;
    }
    return false;
  } });
  await fs.writeFile(target, 'old');
  const preview = await tools.execute('preview_file_edits', { edits: [textEdit('target.txt')] });
  const result = await tools.execute('edit_files', { preview_id: preview.preview_id });
  assert.equal(result.ok, false);
  assert.equal(injected, true);
  assert.match(result.error, /保存前文件已变化/);
  assert.deepEqual(result.files, []);
  assert.deepEqual(result.pending, ['target.txt']);
  assert.equal(await fs.readFile(target, 'utf8'), 'external-user-edit');
  assert.deepEqual(await fs.readdir(root), ['target.txt']);
});

test('matrix 28: 最终快照读取期间出现未保存编辑，拒绝替换磁盘文件', async t => {
  const { root } = await fixture(t);
  const target = path.join(root, 'target.txt');
  let dirty = false;
  observeStagedRead(t, target, () => { dirty = true; });
  const tools = createAgentTools({ workspaceRoot: root, isDirty: candidate => candidate === target && dirty });
  await fs.writeFile(target, 'old');
  const preview = await tools.execute('preview_file_edits', { edits: [textEdit('target.txt')] });
  const result = await tools.execute('edit_files', { preview_id: preview.preview_id });
  assert.equal(dirty, true);
  assert.equal(result.ok, false);
  assert.match(result.error, /未保存编辑/);
  assert.deepEqual(result.files, []);
  assert.deepEqual(result.pending, ['target.txt']);
  assert.equal(await fs.readFile(target, 'utf8'), 'old');
  assert.deepEqual(await fs.readdir(root), ['target.txt']);
});

test('matrix 29: 移动执行权限收窄后拒绝写入相邻目录', async t => {
  const { root, tools } = await fixture(t);
  const source = 'assigned/source.txt';
  const destination = 'assigned-sibling/moved.txt';
  await fs.mkdir(path.join(root, 'assigned'));
  await fs.mkdir(path.join(root, 'assigned-sibling'));
  await fs.writeFile(path.join(root, source), 'source-owner');
  const preview = await tools.execute('preview_file_moves', { moves: [move(source, destination)] });
  assert.equal(preview.ok, true);

  const assigned = createAgentTools({ workspaceRoot: root, fullAccess: true, allowedPaths: ['assigned'] });
  await assert.rejects(assigned.execute('move_files', { moves: preview.moves }), /不在主模型分配范围内/);
  assert.equal(await fs.readFile(path.join(root, source), 'utf8'), 'source-owner');
  await assertMissing(path.join(root, destination));
});

test('matrix 30: 预览后新增硬链接时拒绝批量文本修改', async t => {
  const { root, tools } = await fixture(t);
  const target = path.join(root, 'target.txt');
  const alias = path.join(root, 'alias.txt');
  await fs.writeFile(target, 'old');
  const preview = await tools.execute('preview_file_edits', { edits: [textEdit('target.txt')] });
  assert.equal(preview.ok, true);
  await fs.link(target, alias);

  await assert.rejects(tools.execute('edit_files', { preview_id: preview.preview_id }), /其他硬链接/);
  assert.equal(await fs.readFile(target, 'utf8'), 'old');
  assert.equal(await fs.readFile(alias, 'utf8'), 'old');
  assert.equal((await fs.stat(target)).nlink, 2);
  assert.deepEqual((await fs.readdir(root)).sort(), ['alias.txt', 'target.txt']);
});

test('matrix 31: 同一文件的两份预览并发提交时只有一份生效', async t => {
  const changes = [];
  const onFileChanged = file => changes.push(file);
  const { root, tools: first } = await fixture(t, { onFileChanged });
  const second = createAgentTools({ workspaceRoot: root, onFileChanged });
  const target = path.join(root, 'target.txt');
  await fs.writeFile(target, 'old');
  const beforeFirst = await first.execute('preview_file_edits', { edits: [textEdit('target.txt', 'old', 'first edit')] });
  const beforeSecond = await second.execute('preview_file_edits', { edits: [textEdit('target.txt', 'old', 'second edit')] });
  assert.ok(beforeFirst.ok && beforeSecond.ok);

  const rename = fs.rename;
  const reachedRename = Promise.withResolvers();
  const releaseRename = Promise.withResolvers();
  let renameIntercepted = false;
  t.mock.method(fs, 'rename', async (source, destination) => {
    if (destination === target && !renameIntercepted) {
      renameIntercepted = true;
      reachedRename.resolve();
      await releaseRename.promise;
    }
    return rename(source, destination);
  });
  const firstCommit = first.execute('edit_files', { preview_id: beforeFirst.preview_id });
  const submitSecond = () => second.execute('edit_files', { preview_id: beforeSecond.preview_id });
  let committed;
  try {
    await Promise.race([reachedRename.promise, firstCommit]);
    assert.equal(renameIntercepted, true);
    await assert.rejects(submitSecond, /另一个任务正在保存/);
    assert.equal(await fs.readFile(target, 'utf8'), 'old');
  } finally {
    releaseRename.resolve();
    committed = await firstCommit;
  }

  assert.equal(committed.ok, true);
  assert.deepEqual(committed.files, [{ path: 'target.txt', hash: beforeFirst.files[0].after_hash, verified: true }]);
  await assert.rejects(submitSecond, /预览后.*变化/);
  assert.equal(await fs.readFile(target, 'utf8'), 'first edit');
  assert.deepEqual(changes, [target]);
  assert.deepEqual(await fs.readdir(root), ['target.txt']);
});

test('matrix 32: 第二项重命名失败后清理暂存并从余项继续', async t => {
  const changes = [];
  const { root, tools } = await fixture(t, { onFileChanged: file => changes.push(file) });
  const first = path.join(root, 'first.txt');
  const second = path.join(root, 'second.txt');
  await fs.writeFile(first, 'old');
  await fs.writeFile(second, 'old');
  const preview = await tools.execute('preview_file_edits', { edits: [textEdit('first.txt'), textEdit('second.txt')] });
  assert.equal(preview.ok, true);

  const rename = fs.rename;
  let denied = false;
  t.mock.method(fs, 'rename', async (source, destination) => {
    if (destination === second && !denied) {
      denied = true;
      throw Object.assign(Error('模拟文件占用导致重命名失败'), { code: 'EACCES' });
    }
    return rename(source, destination);
  });
  const result = await tools.execute('edit_files', { preview_id: preview.preview_id });
  assert.equal(denied, true);
  assert.equal(result.ok, false);
  assert.match(result.error, /模拟文件占用导致重命名失败/);
  assert.equal(result.failed_path, 'second.txt');
  assert.deepEqual(result.files, [{ path: 'first.txt', hash: preview.files[0].after_hash, verified: true }]);
  assert.deepEqual(result.pending, ['second.txt']);
  assert.equal(await fs.readFile(first, 'utf8'), 'new');
  assert.equal(await fs.readFile(second, 'utf8'), 'old');
  assert.deepEqual((await fs.readdir(root)).sort(), ['first.txt', 'second.txt']);
  await assert.rejects(tools.execute('edit_files', { preview_id: preview.preview_id }), /当前对话没有/);

  const retry = await tools.execute('preview_file_edits', { edits: [textEdit(result.pending[0])] });
  const resumed = await tools.execute('edit_files', { preview_id: retry.preview_id });
  assert.equal(resumed.ok, true);
  assert.deepEqual(resumed.files, [{ path: 'second.txt', hash: retry.files[0].after_hash, verified: true }]);
  assert.equal(await fs.readFile(first, 'utf8'), 'new');
  assert.equal(await fs.readFile(second, 'utf8'), 'new');
  assert.deepEqual(changes, [first, second]);
  assert.deepEqual((await fs.readdir(root)).sort(), ['first.txt', 'second.txt']);
});

// 批量移动恢复日志

const recoveryProject = 'matrix-project';
const testJournalCodec = {
  isEncryptionAvailable: () => true,
  encryptString: text => Buffer.from(text, 'utf8'),
  decryptString: bytes => bytes.toString('utf8'),
};

async function recoveryFixture(t) {
  const { root: sandbox } = await fixture(t);
  const root = path.join(sandbox, 'project');
  const journal = path.join(sandbox, 'pending-moves');
  await fs.mkdir(root);
  const { projectFiles } = createAgentTools({ workspaceRoot: root });
  const resolve = relative => projectFiles.resolveMovePath(relative, true);
  const openRecovery = () => createMoveRecovery(journal, testJournalCodec);
  const recover = (resolveScope = () => resolve) => openRecovery().recover(resolveScope);
  return { sandbox, root, journal, resolve, openRecovery, recover };
}

async function leaveMoveJournal(f, pairs) {
  const moves = [];
  for (const { from, to } of pairs) {
    moves.push({ from: await f.resolve(from), to: await f.resolve(to) });
  }
  const plan = await inspectMoves(moves, { check: () => {}, isDirty: () => false });
  await f.openRecovery().begin(recoveryProject, plan.moves);
  const names = await fs.readdir(f.journal);
  assert.equal(names.length, 1);
  assert.match(names[0], /^[a-f0-9-]{36}\.bin$/);
  return names;
}

test('matrix 33: 无法建立恢复日志时拒绝开始批量移动', async t => {
  const { root, journal } = await recoveryFixture(t);
  const recovery = createMoveRecovery(journal, { isEncryptionAvailable: () => false });
  const changes = [];
  const tools = createAgentTools({
    workspaceRoot: root,
    beginMoveRecovery: moves => recovery.begin(recoveryProject, moves),
    onFileChanged: file => changes.push(file),
  });
  const source = path.join(root, 'source.txt');
  await fs.writeFile(source, 'original');
  const preview = await tools.execute('preview_file_moves', { moves: [move('source.txt', 'moved.txt')] });

  await assert.rejects(tools.execute('move_files', { moves: preview.moves }), /系统加密不可用/);
  assert.equal(await fs.readFile(source, 'utf8'), 'original');
  assert.deepEqual(await fs.readdir(root), ['source.txt']);
  await assertMissing(journal);
  assert.deepEqual(changes, []);
});

test('matrix 34: 恢复时禁止使用另一项目的同名路径', async t => {
  const f = await recoveryFixture(t);
  const originalSource = path.join(f.root, 'source.txt');
  const originalDestination = path.join(f.root, 'moved.txt');
  await fs.writeFile(originalSource, 'original');
  const journals = await leaveMoveJournal(f, [move('source.txt', 'moved.txt')]);
  await fs.rename(originalSource, originalDestination);

  const otherRoot = path.join(f.sandbox, 'other-project');
  await fs.mkdir(otherRoot);
  const otherDestination = path.join(otherRoot, 'moved.txt');
  await fs.writeFile(otherDestination, 'other owner');
  const { projectFiles } = createAgentTools({ workspaceRoot: otherRoot });
  const scopeCalls = [];
  const result = await f.recover((projectId, root) => {
    scopeCalls.push([projectId, root]);
    return relative => projectFiles.resolveMovePath(relative, true);
  });

  assert.deepEqual(scopeCalls, [[recoveryProject, f.root]]);
  assert.deepEqual(result, { restored: 0, blocked: 1 });
  assert.equal(await fs.readFile(originalDestination, 'utf8'), 'original');
  assert.equal(await fs.readFile(otherDestination, 'utf8'), 'other owner');
  await assertMissing(originalSource);
  await assertMissing(path.join(otherRoot, 'source.txt'));
  assert.deepEqual(await fs.readdir(f.journal), journals);
});

test('matrix 35: 恢复时拒绝目标父目录被替换为联接', async t => {
  const f = await recoveryFixture(t);
  const parent = path.join(f.root, 'target');
  const savedParent = path.join(f.root, 'saved-target');
  const neighbor = path.join(f.sandbox, 'neighbor');
  const source = path.join(f.root, 'source.txt');
  await fs.mkdir(parent);
  await fs.mkdir(neighbor);
  await fs.writeFile(source, 'original');
  await fs.writeFile(path.join(neighbor, 'moved.txt'), 'neighbor owner');
  const journals = await leaveMoveJournal(f, [move('source.txt', 'target/moved.txt')]);
  await fs.rename(source, path.join(parent, 'moved.txt'));
  await fs.rename(parent, savedParent);
  await createDirectoryJunction(neighbor, parent);

  assert.deepEqual(await f.recover(), { restored: 0, blocked: 1 });
  assert.equal((await fs.lstat(parent)).isSymbolicLink(), true);
  assert.equal(await fs.readFile(path.join(savedParent, 'moved.txt'), 'utf8'), 'original');
  assert.equal(await fs.readFile(path.join(neighbor, 'moved.txt'), 'utf8'), 'neighbor owner');
  await assertMissing(source);
  assert.deepEqual(await fs.readdir(f.journal), journals);
});

test('matrix 36: 发现末项内容变更时不回退本可恢复的首项', async t => {
  const f = await recoveryFixture(t);
  const first = path.join(f.root, 'first.txt');
  const second = path.join(f.root, 'second.txt');
  const movedFirst = path.join(f.root, 'moved-first.txt');
  const movedSecond = path.join(f.root, 'moved-second.txt');
  await fs.writeFile(first, 'first baseline');
  await fs.writeFile(second, 'second baseline');
  const journals = await leaveMoveJournal(f, [move('first.txt', 'moved-first.txt'), move('second.txt', 'moved-second.txt')]);
  await fs.rename(first, movedFirst);
  await fs.rename(second, movedSecond);
  await fs.writeFile(movedSecond, 'user edit');

  assert.deepEqual(await f.recover(), { restored: 0, blocked: 1 });
  await assertMissing(first);
  await assertMissing(second);
  assert.equal(await fs.readFile(movedFirst, 'utf8'), 'first baseline');
  assert.equal(await fs.readFile(movedSecond, 'utf8'), 'user edit');
  assert.deepEqual(await fs.readdir(f.journal), journals);
});

test('matrix 37: 恢复已移除和仍保留源路径的混合状态且重复恢复无副作用', async t => {
  const f = await recoveryFixture(t);
  const first = path.join(f.root, 'first.txt');
  const second = path.join(f.root, 'second.txt');
  const movedFirst = path.join(f.root, 'moved-first.txt');
  const movedSecond = path.join(f.root, 'moved-second.txt');
  await fs.writeFile(first, 'first baseline');
  await fs.writeFile(second, 'second baseline');
  const firstIdentity = (await fs.stat(first, { bigint: true })).ino;
  const secondIdentity = (await fs.stat(second, { bigint: true })).ino;
  await leaveMoveJournal(f, [move('first.txt', 'moved-first.txt'), move('second.txt', 'moved-second.txt')]);
  await fs.rename(first, movedFirst);
  await fs.link(second, movedSecond);

  assert.deepEqual(await f.recover(), { restored: 1, blocked: 0 });
  assert.deepEqual(await f.recover(), { restored: 0, blocked: 0 });
  assert.equal(await fs.readFile(first, 'utf8'), 'first baseline');
  assert.equal(await fs.readFile(second, 'utf8'), 'second baseline');
  const restoredFirst = await fs.stat(first, { bigint: true });
  const restoredSecond = await fs.stat(second, { bigint: true });
  assert.deepEqual([restoredFirst.ino, restoredSecond.ino], [firstIdentity, secondIdentity]);
  assert.deepEqual([restoredFirst.nlink, restoredSecond.nlink], [1n, 1n]);
  assert.deepEqual((await fs.readdir(f.root)).sort(), ['first.txt', 'second.txt']);
  assert.deepEqual(await fs.readdir(f.journal), []);
});
