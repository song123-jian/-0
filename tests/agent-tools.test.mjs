import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createAgentTools, MAX_FILE_BYTES } = require('../electron/agent-tools.cjs');
async function fixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-agent-tools-'));
  t.after(async () => { assert.equal(path.dirname(root), path.resolve(os.tmpdir())); await fs.rm(root, { recursive: true, force: true }); });
  return { root, tools: createAgentTools({ workspaceRoot: root, ...options }) };
}

test('precise edits preserve CRLF, read back and emit a file difference', async (t) => {
  const changed = []; const { root, tools } = await fixture(t, { onFileChanged: (p) => changed.push(p) });
  await fs.writeFile(path.join(root, 'a.js'), 'const 中文 = 1;\r\nconsole.log(中文);\r\n');
  const before = await tools.execute('read_file', { path: 'a.js' });
  const result = await tools.execute('edit_file', { path: 'a.js', expected_hash: before.hash, old_text: 'const 中文 = 1;\nconsole.log(中文);', new_text: 'const 中文 = 2;\nconsole.log(中文);' });
  assert.equal(await fs.readFile(path.join(root, 'a.js'), 'utf8'), 'const 中文 = 2;\r\nconsole.log(中文);\r\n');
  assert.notEqual(result.hash, before.hash); assert.match(result.activity.diff, /-const 中文 = 1;\n\+const 中文 = 2;/); assert.equal(changed.length, 1);
});

test('stale, unobserved or ambiguous edits cannot replace user changes', async (t) => {
  const { root, tools } = await fixture(t); const file = path.join(root, 'file.txt');
  await fs.writeFile(file, 'repeat repeat'); const before = await tools.execute('read_file', { path: 'file.txt' });
  await assert.rejects(tools.execute('edit_file', { path: 'file.txt', expected_hash: before.hash, old_text: 'repeat', new_text: 'x' }), /多次/);
  await fs.writeFile(file, '用户的新内容');
  await assert.rejects(tools.execute('write_file', { path: 'file.txt', expected_hash: before.hash, content: '旧候选' }), /基线/);
  await assert.rejects(tools.execute('write_file', { path: 'file.txt', expected_hash: 'new', content: '覆盖' }), /基线/);
  assert.equal(await fs.readFile(file, 'utf8'), '用户的新内容');
});

test('new files are UTF8 without BOM; dirty files and cancel guard remain protected', async (t) => {
  let dirty = false; const { root, tools } = await fixture(t, { isDirty: () => dirty });
  const result = await tools.execute('write_file', { path: '子目录/新文件.txt', expected_hash: 'new', content: '\uFEFF新建中文\n' });
  assert.equal((await fs.readFile(path.join(root, '子目录', '新文件.txt'))).toString('hex').startsWith('efbbbf'), false);
  dirty = true;
  await assert.rejects(tools.execute('write_file', { path: result.path, expected_hash: result.hash, content: '覆盖' }), /未保存/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(tools.execute('write_file', { path: 'cancel.txt', expected_hash: 'new', content: '' }, { signal: controller.signal }), /停止/);
  await assert.rejects(fs.access(path.join(root, 'cancel.txt')));
});

test('ordinary text tools reject binary and oversized files for reads and writes', async (t) => {
  const { root, tools } = await fixture(t);
  await fs.writeFile(path.join(root, 'binary.bin'), Buffer.from([0, 1, 2, 3]));
  await fs.writeFile(path.join(root, 'oversized.txt'), Buffer.alloc(MAX_FILE_BYTES + 1, 65));
  await assert.rejects(tools.execute('read_file', { path: 'binary.bin' }), /二进制/);
  await assert.rejects(tools.execute('read_file', { path: 'oversized.txt' }), /2 MB|大小限制/);
  await assert.rejects(tools.execute('write_file', { path: 'binary-output.txt', expected_hash: 'new', content: '可见文本\u0000不可见二进制' }), /2 MB|二进制/);
  await assert.rejects(tools.execute('write_file', { path: 'oversized-output.txt', expected_hash: 'new', content: 'A'.repeat(MAX_FILE_BYTES + 1) }), /2 MB/);
  await assert.rejects(fs.access(path.join(root, 'binary-output.txt')));
  await assert.rejects(fs.access(path.join(root, 'oversized-output.txt')));
});

test('path traversal, secrets, reference configuration and directory junctions are blocked', async (t) => {
  const { root, tools } = await fixture(t);
  for (const file of ['../outside', '.env', 'secrets/key.dpapi', '.codex/config.toml', '.scodex/codex-settings.json', '.git/config']) await assert.rejects(tools.execute('read_file', { path: file }), /项目|保护|Git/);
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-agent-outside-'));
  t.after(() => fs.rm(outside, { recursive: true, force: true }));
  await fs.symlink(outside, path.join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(tools.execute('write_file', { path: 'link/out.txt', expected_hash: 'new', content: 'no' }), /符号链接|联接/);
  await assert.rejects(fs.access(path.join(outside, 'out.txt')));
});

test('read-only review can batch related excerpts, merge overlaps and keeps each permission boundary', async t => {
  const authorized = [];
  const { root, tools } = await fixture(t, { readOnly: true, batchReads: true,
    authorize: async (action, { path: file }) => authorized.push([action, path.basename(file)]) });
  await fs.writeFile(path.join(root, 'one.txt'), 'one\ntwo\nthree\nfour\nfive');
  await fs.writeFile(path.join(root, 'two.txt'), 'independent evidence');
  assert.ok(tools.definitions.some(item => item.function.name === 'read_files'));
  const result = await tools.execute('read_files', { files: [
    { path: 'one.txt', start_line: 2, max_lines: 2 }, { path: 'one.txt', start_line: 3, max_lines: 2 },
    { path: 'two.txt' }, { path: '.env' },
  ] });
  assert.equal(result.reads.length, 3);
  assert.equal(result.reads[0].content, '2: two\n3: three\n4: four');
  assert.match(result.reads[1].content, /independent evidence/);
  assert.equal(result.reads[2].ok, false);
  assert.deepEqual(authorized, [['file-read', 'one.txt'], ['file-read', 'two.txt']]);
  const normal = createAgentTools({ workspaceRoot: root, batchReads: true });
  assert.ok(!normal.definitions.some(item => item.function.name === 'read_files'));
  await assert.rejects(normal.execute('read_files', { files: [{ path: 'one.txt' }] }), /未开放/);
});

test('assigned agents can only read and edit within their declared paths', async (t) => {
  const { root, tools } = await fixture(t, { allowedPaths: ['src/owned.js'], allowedTools: ['read_file', 'write_file', 'edit_file'] });
  await fs.mkdir(path.join(root, 'src'));
  await fs.writeFile(path.join(root, 'src', 'owned.js'), 'owned');
  await fs.writeFile(path.join(root, 'src', 'other.js'), 'other');
  const read = await tools.execute('read_file', { path: 'src/owned.js' });
  const edit = await tools.execute('edit_file', { path: 'src/owned.js', expected_hash: read.hash, old_text: 'owned', new_text: 'updated' });
  assert.equal(edit.ok, true);
  await assert.rejects(tools.execute('read_file', { path: 'src/other.js' }), /分配范围/);
  await assert.rejects(tools.execute('write_file', { path: 'new.js', expected_hash: 'new', content: 'no' }), /分配范围/);
  assert.equal(tools.definitions.some((item) => item.function.name === 'run_command'), false);
  assert.equal(await fs.readFile(path.join(root, 'src', 'owned.js'), 'utf8'), 'updated');
  assert.equal(await fs.readFile(path.join(root, 'src', 'other.js'), 'utf8'), 'other');
});

test('planning tools inspect project instructions and search while rejecting writes and commands', async (t) => {
  const { root, tools } = await fixture(t, { readOnly: true });
  await fs.writeFile(path.join(root, 'AGENTS.md'), '请保留中文。'); await fs.mkdir(path.join(root, 'src'));
  await fs.writeFile(path.join(root, 'src', 'AGENTS.md'), '本目录需要验证。'); await fs.writeFile(path.join(root, 'src', 'app.js'), '查找目标\n');
  await fs.mkdir(path.join(root, 'node_modules')); await fs.writeFile(path.join(root, 'node_modules', 'hidden'), '查找目标'); await fs.writeFile(path.join(root, '.env'), '查找目标');
  const result = await tools.execute('read_file', { path: 'src/app.js' }); assert.equal(result.instructions.length, 2);
  const found = await tools.execute('search_text', { path: '.', query: '查找目标' }); assert.equal(found.matches.length, 1); assert.equal(found.matches[0].path, 'src/app.js');
  assert.equal(tools.definitions.some((tool) => tool.function.name === 'run_command'), false);
  await assert.rejects(tools.execute('write_file', { path: 'no.txt', content: '', expected_hash: 'new' }), /只读/);
  await assert.rejects(tools.execute('run_command', { command: 'echo no' }), /规划/);
  await assert.rejects(fs.access(path.join(root, 'no.txt')));
});

test('directory listing reports missing and non-directory paths with actionable guidance', async (t) => {
  const { root, tools } = await fixture(t);
  await fs.writeFile(path.join(root, 'README.md'), '项目说明');

  await assert.rejects(tools.execute('list_directory', { path: 'work/missing-package' }), error => {
    assert.match(error.message, /目录不存在/);
    assert.match(error.message, /项目相对路径|父目录/);
    assert.doesNotMatch(error.message, /ENOENT/);
    return true;
  });
  await assert.rejects(tools.execute('list_directory', { path: 'README.md' }), error => {
    assert.match(error.message, /不是目录/);
    assert.match(error.message, /文件夹路径/);
    assert.doesNotMatch(error.message, /ENOTDIR/);
    return true;
  });
});

test('path guidance is consistent for missing files and invalid command directories', async (t) => {
  const { root, tools } = await fixture(t);
  await fs.writeFile(path.join(root, 'README.md'), '项目说明');

  await assert.rejects(tools.execute('read_file', { path: 'work/missing.txt' }), error => {
    assert.match(error.message, /目标路径不存在/);
    assert.ok(error.message.includes('list_directory，参数为 {"path":"."}'));
    assert.equal(error.code, 'ENOENT');
    assert.doesNotMatch(error.message, /ENOENT/);
    return true;
  });
  await assert.rejects(tools.execute('run_command', { cwd: 'README.md', command: 'echo no' }), error => {
    assert.match(error.message, /命令目录不是文件夹/);
    return true;
  });
});

test('user changes occurring during permission approval remain intact', async (t) => {
  let root; const fixtureData = await fixture(t, { authorize: async (op) => { if (op === 'file-write') await fs.writeFile(path.join(root, 'a.txt'), 'concurrent'); } });
  root = fixtureData.root; await fs.writeFile(path.join(root, 'a.txt'), 'baseline');
  const before = await fixtureData.tools.execute('read_file', { path: 'a.txt' });
  await assert.rejects(fixtureData.tools.execute('write_file', { path: 'a.txt', expected_hash: before.hash, content: 'candidate' }), /基线/);
  assert.equal(await fs.readFile(path.join(root, 'a.txt'), 'utf8'), 'concurrent');
});

test('move previews preserve the original state and execute in a later toolbox', async t => {
  const { root, tools } = await fixture(t, { readOnly: true, fullAccess: true });
  await fs.mkdir(path.join(root, '归档'));
  const content = Buffer.from([0x00, 0xff, 0x20]);
  await fs.writeFile(path.join(root, '材料.bin'), content);
  const paths = [{ from: '材料.bin', to: '归档/已归档.bin' }];
  const preview = await tools.execute('preview_file_moves', { moves: paths });
  assert.equal(preview.total_bytes, content.length);
  assert.deepEqual(await fs.readFile(path.join(root, '材料.bin')), content);
  await assert.rejects(fs.lstat(path.join(root, paths[0].to)), { code: 'ENOENT' });
  assert.ok(!tools.definitions.some(item => item.function.name === 'move_files'));
  await assert.rejects(tools.execute('move_files', { moves: preview.moves }), /只读/);
  const writer = createAgentTools({ workspaceRoot: root });
  assert.equal((await writer.execute('move_files', { moves: preview.moves })).ok, true);
  await assert.rejects(fs.lstat(path.join(root, '材料.bin')), { code: 'ENOENT' });
  assert.deepEqual(await fs.readFile(path.join(root, paths[0].to)), content);
});

test('file move validation and authorization finish before any path changes', async t => {
  let denied = false, dirty = false;
  const { root, tools } = await fixture(t, {
    isDirty: target => dirty && path.basename(target) === 'second.txt',
    authorize(operation, input) {
      if (denied && operation === 'file-write' && path.basename(input.path) === 'second.txt') throw Error('操作被拒绝');
    },
    fullAccess: true,
  });
  const move = (from, to) => ({ from, to });
  const moves = [move('first.txt', 'one.txt'), move('second.txt', 'two.txt')];
  const first = path.join(root, 'first.txt'), second = path.join(root, 'second.txt'), destination = path.join(root, 'two.txt');
  await fs.writeFile(first, 'one');
  await fs.writeFile(second, 'two');
  await assert.rejects(tools.execute('preview_file_moves', { moves: [moves[0], move('second.txt', 'one.txt')] }), /重复/);
  await assert.rejects(tools.execute('preview_file_moves', { moves: [move('first.txt', '../outside.txt')] }), /相对文件路径/);
  await fs.mkdir(path.join(root, 'real'));
  await fs.symlink(path.join(root, 'real'), path.join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(tools.execute('preview_file_moves', { moves: [move('first.txt', 'linked/one.txt')] }), /目录联接/);
  const preview = await tools.execute('preview_file_moves', { moves });
  denied = true;
  await assert.rejects(tools.execute('move_files', { moves: preview.moves }), /被拒绝/);
  denied = false;
  dirty = true;
  await assert.rejects(tools.execute('move_files', { moves: preview.moves }), /未保存编辑/);
  dirty = false;
  await fs.writeFile(destination, 'later user content');
  await assert.rejects(tools.execute('move_files', { moves: preview.moves }), /名称已占用/);
  assert.equal(await fs.readFile(destination, 'utf8'), 'later user content');
  await fs.unlink(destination);
  await fs.writeFile(second, 'updated after preview');
  await assert.rejects(tools.execute('move_files', { moves: preview.moves }), /源文件已变化/);
  assert.equal(await fs.readFile(first, 'utf8'), 'one');
  assert.equal(await fs.readFile(second, 'utf8'), 'updated after preview');
  await assert.rejects(fs.lstat(path.join(root, 'one.txt')), { code: 'ENOENT' });
});

test('cancellation after the first source is removed restores both files and allows a retry', async t => {
  let first, stopDuringMove = false;
  const controller = new AbortController();
  const { root, tools } = await fixture(t, {
    async guard() {
      if (!stopDuringMove) return;
      try { await fs.lstat(first); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        controller.abort();
      }
    },
  });
  first = path.join(root, 'a.txt');
  await fs.writeFile(first, 'first');
  await fs.writeFile(path.join(root, 'b.txt'), 'second');
  const preview = await tools.execute('preview_file_moves', { moves: [
    { from: 'a.txt', to: 'one.txt' }, { from: 'b.txt', to: 'two.txt' },
  ] });
  stopDuringMove = true;
  const stopped = await tools.execute('move_files', { moves: preview.moves }, { signal: controller.signal });
  assert.equal(stopped.ok, false);
  assert.match(stopped.error, /已停止/);
  assert.deepEqual(stopped.rollback, { complete: true, staged: 2, removed: 1, unresolved: [] });
  assert.equal(await fs.readFile(first, 'utf8'), 'first');
  assert.equal(await fs.readFile(path.join(root, 'b.txt'), 'utf8'), 'second');
  for (const name of ['one.txt', 'two.txt']) await assert.rejects(fs.lstat(path.join(root, name)), { code: 'ENOENT' });
  stopDuringMove = false;
  assert.equal((await tools.execute('move_files', { moves: preview.moves })).count, 2);
  assert.equal(await fs.readFile(path.join(root, 'one.txt'), 'utf8'), 'first');
  assert.equal(await fs.readFile(path.join(root, 'two.txt'), 'utf8'), 'second');
});

test('full access includes ancestor instructions for an outside target', async t => {
  const { tools } = await fixture(t, { fullAccess: true });
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-outside-rules-'));
  t.after(() => fs.rm(outside, { recursive: true, force: true }));
  await fs.mkdir(path.join(outside, 'child'));
  await fs.writeFile(path.join(outside, 'AGENTS.md'), '外部目录规则');
  await fs.writeFile(path.join(outside, 'child/a.txt'), '内容');
  const result = await tools.execute('read_file', { path: path.join(outside, 'child/a.txt') });
  assert.ok(result.instructions.some(i => i.content === '外部目录规则'));
});

test('full access reads and edits an outside file and runs a command in its directory', async (t) => {
  const { tools } = await fixture(t, { fullAccess: true });
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-full-access-'));
  t.after(() => fs.rm(outside, { recursive: true, force: true }));
  const file = path.join(outside, '中文.txt'); await fs.writeFile(file, '原内容');
  const before = await tools.execute('read_file', { path: file });
  await tools.execute('edit_file', { path: file, expected_hash: before.hash, old_text: '原内容', new_text: '完整访问' });
  assert.equal(await fs.readFile(file, 'utf8'), '完整访问');
  const command = process.platform === 'win32' ? '(Get-Location).Path' : 'pwd';
  const result = await tools.execute('run_command', { cwd: outside, command });
  assert.equal(result.exitCode, 0); assert.ok(result.output.toLowerCase().includes(outside.toLowerCase()));
  await tools.execute('write_file', { path: path.join(outside, 'nested/new.txt'), expected_hash: 'new', content: '新增' });
  assert.equal(await fs.readFile(path.join(outside, 'nested/new.txt'), 'utf8'), '新增');
  await fs.writeFile(path.join(outside, '.env'), 'fixture-secret');
  await assert.rejects(tools.execute('read_file', { path: path.join(outside, '.env') }), /保护/);
  await fs.symlink(outside, path.join(outside, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(tools.execute('read_file', { path: path.join(outside, 'link/中文.txt') }), /符号链接|联接/);
});
test('command capture does not run for rejected permissions or invalid input', async t => {
  let captures = 0;
  const { tools } = await fixture(t, { commandCapture: async action => { captures++; return action(); }, authorize: async () => { throw Error('denied'); } });
  await assert.rejects(tools.execute('run_command', { command: 'echo hello' }), /denied/);
  await assert.rejects(tools.execute('run_command', { command: 'echo hello', cwd: 123 }), /路径/);
  assert.equal(captures, 0);
});

test('assigned edit agents expose run_command with real output and shared command capture', async t => {
  let captures = 0; const authorized = [];
  const { root, tools } = await fixture(t, {
    fullAccess: true,
    allowedPaths: ['assigned'],
    allowedTools: ['list_directory', 'read_file', 'search_text', 'write_file', 'edit_file', 'run_command', 'update_plan'],
    commandCapture: async action => { captures += 1; return action(); },
    authorize: async operation => { authorized.push(operation); },
  });
  await fs.mkdir(path.join(root, 'assigned'));
  await fs.writeFile(path.join(root, 'outside.txt'), '外部内容');
  await fs.writeFile(path.join(root, 'assigned', 'inside.txt'), '分配内容');
  assert.match((await tools.execute('read_file', { path: 'assigned/inside.txt' })).content, /分配内容/);
  await assert.rejects(tools.execute('read_file', { path: 'outside.txt' }), /分配范围/);
  await assert.rejects(tools.execute('write_file', { path: 'unassigned.txt', content: '不能写入', expected_hash: 'new' }), /分配范围/);
  await assert.rejects(tools.execute('run_command', { cwd: '.', command: 'echo blocked' }), /分配范围/);
  const link = path.join(root, 'assigned', 'link');
  await fs.symlink(root, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(tools.execute('read_file', { path: 'assigned/link/outside.txt' }), /符号链接|目录联接/);
  const result = await tools.execute('run_command', { cwd: 'assigned', command: process.platform === 'win32' ? "Write-Output '子模型命令证据'" : "printf '子模型命令证据'" });
  assert.equal(result.exitCode, 0); assert.match(result.output, /子模型命令证据/);
  assert.equal(captures, 1); assert.deepEqual(authorized, ['file-read', 'agent-command']);
  assert.ok(tools.definitions.some(item => item.function.name === 'run_command'));
});


test('full access reads only the designated procedure appendix in the reference home', async t => {
  const { root } = await fixture(t);
  const referenceHome = path.join(root, 'personal', '.codex');
  const directory = path.join(referenceHome, 'AGENTS-配套');
  const procedure = path.join(directory, '专项流程.md');
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(procedure, '# 专项流程\n先核对实际结果。');
  await fs.writeFile(path.join(directory, '其他文档.md'), '邻居文件');
  await fs.writeFile(path.join(referenceHome, 'AGENTS.md'), '不可作为目录规则附带读取');
  const checked = [];
  const tools = createAgentTools({ workspaceRoot: root, fullAccess: true, referenceHome, protectedPaths: [referenceHome],
    authorize: async (op, input) => checked.push([op, input.path]) });
  const result = await tools.execute('read_file', { path: procedure.replaceAll(path.sep, '/'), start_line: 2, max_lines: 1 });
  assert.equal(result.content, '2: 先核对实际结果。');
  assert.deepEqual(result.instructions, []);
  assert.equal(result.truncated, true);
  for (const denied of [directory, path.join(directory, '其他文档.md'), path.join(referenceHome, 'AGENTS.md'),
    path.join(referenceHome, 'config.toml'), path.join(referenceHome, 'auth.json')]) {
    await assert.rejects(tools.execute('read_file', { path: denied }), /受保护目录/);
  }
  for (const [name, args] of [['list_directory', { path: directory }], ['search_text', { path: procedure, query: '核对' }],
    ['write_file', { path: procedure, content: '禁止', expected_hash: result.hash }],
    ['edit_file', { path: procedure, old_text: '核对', new_text: '修改', expected_hash: result.hash }]]) {
    await assert.rejects(tools.execute(name, args), /受保护目录/);
  }
  assert.deepEqual(checked, [['file-read', procedure]]);
  await assert.rejects(createAgentTools({ workspaceRoot: root, referenceHome }).execute('read_file', { path: procedure }), /受保护目录/);
  await assert.rejects(createAgentTools({ workspaceRoot: root, fullAccess: true, allowedPaths: ['personal'], referenceHome })
    .execute('read_file', { path: procedure }), /受保护目录/);

  const linkedDirectory = path.join(root, 'linked-content');
  await fs.rename(directory, linkedDirectory);
  await fs.symlink(linkedDirectory, directory, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(tools.execute('read_file', { path: procedure }), /符号链接|目录联接/);
});


test('small review index lists only authorized project metadata without loading file contents', async (t) => {
  const calls = [];
  const { root, tools } = await fixture(t, { fullAccess: true, authorize: (op, input) => calls.push([op, input.path]) });
  await fs.writeFile(path.join(root, 'delegate.js'), 'private fixture content');
  await fs.mkdir(path.join(root, 'src'));
  await fs.mkdir(path.join(root, 'node_modules'));
  await fs.writeFile(path.join(root, '.env'), 'not part of the index');
  await fs.writeFile(path.join(root, '密钥.txt'), 'not part of the index');
  await fs.symlink(path.join(root, 'src'), path.join(root, 'alias'), 'junction');
  const index = await tools.reviewDirectory();
  assert.deepEqual(calls, [['file-read', await fs.realpath(root)]]);
  assert.deepEqual(index, { items:[{ name:'delegate.js', directory:false }, { name:'src', directory:true }], truncated:false });
  assert.ok(!JSON.stringify(index).includes('private fixture content'));
  for (let i = 0; i < 50; i++) await fs.writeFile(path.join(root, 'entry-'+i+'.js'), '');
  const bounded = await tools.reviewDirectory();
  assert.ok(bounded.truncated && bounded.items.length <= 24);
  const forbidden = createAgentTools({ workspaceRoot:root, authorize: () => { throw new Error('denied'); } });
  await assert.rejects(forbidden.reviewDirectory(), /denied/);
});

const textEdit = (path, old_text, new_text) => ({ path, old_text, new_text });

test('batch text preview is read-only, applies exact replacements across turns and cannot replay', async t => {
  const changes = [], checked = [], editPreviewScope = 'batch-test-chat';
  const { root, tools } = await fixture(t, { readOnly: true, editPreviewScope,
    authorize: async (operation, { path }) => checked.push([operation, path]) });
  const second = path.join(root, 'nested'); await fs.mkdir(second);
  const targets = [path.join(root, '计划.txt'), path.join(second, 'notes.md')];
  const before = ['头\r\n词条\r\n旧文\n尾\r\n', '原内容\n其他资料\n'];
  await Promise.all(targets.map((target, index) => fs.writeFile(target, before[index])));
  const preview = await tools.execute('preview_file_edits', { edits: [
    textEdit('计划.txt', '词条\n旧文', '词条\n新文'), textEdit('nested/notes.md', '原内容', '新内容'),
  ] });
  assert.deepEqual(await Promise.all(targets.map(p => fs.readFile(p, 'utf8'))), before);
  assert.deepEqual(checked, targets.map(p => ['file-read', p]));
  assert.match(preview.activity.diff, /-旧文\n\+新文/);
  assert.match(preview.activity.diff, /-原内容\n\+新内容/);
  assert(!tools.definitions.some(tool => tool.function.name === 'edit_files'));
  await assert.rejects(tools.execute('edit_files', { preview_id: preview.preview_id }), /只读/);
  const otherChat = createAgentTools({ workspaceRoot: root, editPreviewScope: 'other-chat' });
  await assert.rejects(otherChat.execute('edit_files', { preview_id: preview.preview_id }), /当前对话没有/);
  const nextTurn = createAgentTools({ workspaceRoot: root, editPreviewScope,
    authorize: async (operation, { path }) => checked.push([operation, path]), onFileChanged: target => changes.push(target) });
  const result = await nextTurn.execute('edit_files', { preview_id: preview.preview_id });
  assert.deepEqual(await Promise.all(targets.map(p => fs.readFile(p, 'utf8'))), ['头\r\n词条\r\n新文\n尾\r\n', '新内容\n其他资料\n']);
  assert.deepEqual(result.files, preview.files.map(file => ({ path: file.path, hash: file.after_hash, verified: true })));
  assert.deepEqual(checked.slice(2), targets.map(p => ['file-write', p]));
  assert.deepEqual(changes, targets);
  await assert.rejects(nextTurn.execute('edit_files', { preview_id: preview.preview_id }), /当前对话没有/);
});

test('batch text edits reject a denied, dirty or stale second file before changing the first', async t => {
  let denied = false, dirty = false;
  const { root, tools } = await fixture(t, { authorize: async (operation, { path: target }) => {
    if (denied && operation === 'file-write' && target.endsWith('second.txt')) throw Error('已拒绝');
  }, isDirty: target => dirty && target.endsWith('second.txt') });
  const first = path.join(root, 'first.txt'), second = path.join(root, 'second.txt');
  await fs.writeFile(first, '旧值'); await fs.writeFile(second, '旧值');
  const preview = await tools.execute('preview_file_edits', { edits: [textEdit('first.txt', '旧值', '新值'), textEdit('second.txt', '旧值', '新值')] });
  const apply = () => tools.execute('edit_files', { preview_id: preview.preview_id });
  denied = true; await assert.rejects(apply(), /已拒绝/);
  denied = false; dirty = true; await assert.rejects(apply(), /未保存编辑/);
  dirty = false; await fs.writeFile(second, '用户修改');
  await assert.rejects(apply(), /预览后文件或目录已变化/);
  assert.equal(await fs.readFile(first, 'utf8'), '旧值');
  assert.equal(await fs.readFile(second, 'utf8'), '用户修改');
  assert.deepEqual((await fs.readdir(root)).sort(), ['first.txt', 'second.txt']);
});

test('batch edit preview rejects ambiguous, binary, duplicate, linked and out-of-scope paths', async t => {
  const { root, tools } = await fixture(t, { fullAccess: true });
  const file = path.join(root, 'text.txt');
  await fs.writeFile(file, 'aaa');
  await fs.writeFile(path.join(root, 'bytes.txt'), Buffer.from([0xff]));
  const preview = (...edits) => tools.execute('preview_file_edits', { edits });
  await assert.rejects(preview(textEdit('text.txt', 'aa', 'b')), /出现多次/);
  await assert.rejects(preview(textEdit('text.txt', 'aaa', 'aaa')), /原文件相同/);
  await assert.rejects(preview(textEdit('bytes.txt', 'a', 'b')), /UTF-8/);
  await assert.rejects(preview(textEdit('text.txt', 'aaa', 'b'), textEdit('text.txt', 'aaa', 'b')), /重复路径/);
  await assert.rejects(preview(textEdit('../outside.txt', 'a', 'b')), /相对文件路径/);
  await assert.rejects(preview(textEdit(file, 'aaa', 'b')), /相对文件路径/);
  await assert.rejects(preview(textEdit('.git/index', 'a', 'b')), /相对文件路径/);
  await fs.link(file, path.join(root, 'alias.txt'));
  await assert.rejects(preview(textEdit('text.txt', 'aaa', 'b')), /其他硬链接/);
});

test('interrupted batch records the saved file and leaves remaining files and no staging output', async t => {
  const controller = new AbortController();
  const { root, tools } = await fixture(t, { onFileChanged: () => controller.abort() });
  const first = path.join(root, 'first.txt'), second = path.join(root, 'second.txt');
  await fs.writeFile(first, 'old'); await fs.writeFile(second, 'old');
  const preview = await tools.execute('preview_file_edits', { edits: [textEdit('first.txt', 'old', 'new'), textEdit('second.txt', 'old', 'new')] });
  const result = await tools.execute('edit_files', { preview_id: preview.preview_id }, { signal: controller.signal });
  assert.equal(result.ok, false);
  assert.deepEqual(result.files, [{ path: 'first.txt', hash: preview.files[0].after_hash, verified: true }]);
  assert.deepEqual(result.pending, ['second.txt']);
  assert.equal(await fs.readFile(first, 'utf8'), 'new');
  assert.equal(await fs.readFile(second, 'utf8'), 'old');
  await assert.rejects(tools.execute('edit_files', { preview_id: preview.preview_id }), /当前对话没有/);
  assert.deepEqual((await fs.readdir(root)).sort(), ['first.txt', 'second.txt']);
});
