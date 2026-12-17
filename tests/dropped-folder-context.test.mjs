import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { prepareDroppedFolderContexts } = require('../electron/dropped-folder-context.cjs');
test('dropped folders are authorized, bounded, current-level snapshots without file reads or paths', async () => {
  const calls = [];
  const ctx = await prepareDroppedFolderContexts([{ path: 'C:/project/docs' }], {
    realpath: async value => value,
    stat: async () => ({ isDirectory: () => true }),
    readdir: async () => [
      { name: 'readme.md', isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false },
      { name: 'src', isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false },
      { name: '.secret', isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false },
      { name: 'escape', isFile: () => false, isDirectory: () => true, isSymbolicLink: () => true },
    ],
    authorize: async value => calls.push(value),
  });
  assert.deepEqual(calls, ['C:/project/docs']);
  assert.match(ctx, /readme\.md/);
  assert.match(ctx, /src/);
  assert.doesNotMatch(ctx, /\.secret|escape|C:\/project/);
  assert.match(ctx, /不读取文件正文/);
});
test('dropped-folder context rejects paths that are not absolute directories and caps the entry count', async () => {
  await assert.rejects(prepareDroppedFolderContexts([{ path: 'relative' }]), /绝对路径/);
  await assert.rejects(prepareDroppedFolderContexts([{ path: 'C:/file.txt' }], {
    realpath: async value => value, stat: async () => ({ isDirectory: () => false }),
  }), /文件夹/);
});
test('folder access is checked before resolution and again for a resolved target', async () => {
  const calls = [];
  await assert.rejects(prepareDroppedFolderContexts([{ path: 'C:/private' }], {
    authorize: async () => { calls.push('authorize'); throw new Error('拒绝读取'); },
    realpath: async value => { calls.push('resolve'); return value; },
  }), /拒绝/);
  assert.deepEqual(calls, ['authorize']);
  const approved = [];
  await prepareDroppedFolderContexts([{ path: 'C:/link' }], {
    authorize: async value => approved.push(value), realpath: async () => 'D:/actual',
    stat: async () => ({ isDirectory: () => true }), readdir: async () => [],
  });
  assert.deepEqual(approved, ['C:/link', 'D:/actual']);
});
test('folder root labels omit paths and a changed access guard stops a snapshot', async () => {
  let current = true, listed = false;
  const dependencies = { realpath: async value => value, stat: async () => ({ isDirectory: () => true }), readdir: async () => [] };
  const root = await prepareDroppedFolderContexts([{ path: 'C:/' }], dependencies);
  assert.doesNotMatch(root, /C:/);
  assert.match(root, /根目录/);
  await assert.rejects(prepareDroppedFolderContexts([{ path: 'C:/docs' }], {
    ...dependencies, guard: async () => { if (!current) throw new Error('访问设置已变化'); },
    realpath: async value => { current = false; return value; },
    readdir: async () => { listed = true; return []; },
  }), /访问设置/);
  assert.equal(listed, false);
});

test('a deleted target is reported without exposing its local path', async () => {
  const privatePath = 'C:/scodex-private/待发送';
  await assert.rejects(prepareDroppedFolderContexts([{ path: privatePath }], {
    realpath: async () => { throw Object.assign(new Error('ENOENT: ' + privatePath), { code: 'ENOENT' }); },
  }), error => /已不存在/.test(error.message) && !error.message.includes(privatePath));
});
test('a folder replaced after authorization cannot deliver another folder listing', async () => {
  const directory = 'C:/project/notes';
  let moved = false;
  await assert.rejects(prepareDroppedFolderContexts([{ path: directory }], {
    realpath: async value => moved ? 'D:/private' : value,
    stat: async () => ({ isDirectory: () => true }),
    readdir: async () => { moved = true; return []; },
  }), /路径已变化/);
});
