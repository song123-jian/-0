import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import atomicFile from '../electron/atomic-file.cjs';
import fileCommit from '../electron/file-commit.cjs';

const { atomicWrite } = atomicFile;
const { withFileCommit } = fileCommit;

async function fixture(t) {
  const parent = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(parent, 'scodex-file-save-'));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(directory)), parent);
    await fs.rm(directory, { recursive: true, force: true });
  });
  return { directory, file: path.join(directory, 'fixture.csv') };
}

test('a version conflict vetoes replacement after staging and preserves disk bytes', async t => {
  const { directory, file } = await fixture(t);
  await fs.writeFile(file, '其他程序的修改');
  await assert.rejects(atomicWrite(file, '本地草稿', { beforeReplace: async () => {
    assert.equal((await fs.readdir(directory)).length, 2, 'the draft is staged');
    assert.equal(await fs.readFile(file, 'utf8'), '其他程序的修改');
    throw new Error('stale version');
  } }), /stale version/);
  assert.equal(await fs.readFile(file, 'utf8'), '其他程序的修改');
  assert.deepEqual(await fs.readdir(directory), ['fixture.csv']);
});

test('publishing a new file never replaces an existing target', async t => {
  const { directory, file } = await fixture(t);
  await atomicWrite(file, Buffer.from('新文件'), { createOnly: true });
  await assert.rejects(atomicWrite(file, '重复写入', { createOnly: true }), { code: 'EEXIST' });
  assert.equal(await fs.readFile(file, 'utf8'), '新文件');
  assert.deepEqual(await fs.readdir(directory), ['fixture.csv']);
});

test('concurrent guarded saves allow only one commit for the same path', async t => {
  const { file } = await fixture(t);
  let release, notify;
  const gate = new Promise(resolve => { release = resolve; });
  const atCommit = new Promise(resolve => { notify = resolve; });
  const first = withFileCommit(file, () => atomicWrite(file, '第一个保存', {
    async beforeReplace() { notify(); await gate; },
  }));
  try {
    await atCommit;
    await assert.rejects(withFileCommit(file, () => atomicWrite(file, '第二个保存')), /另一个任务正在保存/);
  } finally { release(); await first; }
  assert.equal(await fs.readFile(file, 'utf8'), '第一个保存');
});
