import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { localMessagePath, parseLocalPaths } from '../src/lib/message-paths.js';
import { parseInline, reviewMessageContent, messageHasSourceReference } from '../src/lib/message-presentation.js';
const require = createRequire(import.meta.url);
const { createMessageFiles } = require('../electron/message-files.cjs');
const { readReferenceSettings } = require('../electron/reference-settings.cjs');

test('message paths preserve Chinese, spaces, markdown, line numbers and reject commands', () => {
  const target = 'E:\\项目 文档\\说明.md';
  assert.equal(localMessagePath(target + ':12:3'), target);
  assert.equal(parseInline('`' + target + '`')[0].path, target);
  assert.equal(parseInline('[说明](<' + target + ':12>)')[0].path, target);
  assert.equal(parseInline('[快捷入口](<' + target + ':12>)')[0].label, '快捷入口');
  assert.equal(parseInline('[快捷入口](/D:/cx/.Scodex/EXE快捷启动.lnk)')[0].label, '快捷入口');
  assert.equal(parseInline('[文件夹](file:///D:/%E4%B8%AD%E6%96%87%20space/)')[0].path, 'D:/中文 space/');
  assert.equal(parseLocalPaths('查看 "' + target + '"。')[1].path, target);
  assert.equal(parseInline('E:\\GDP\\a.txt。')[0].path, 'E:\\GDP\\a.txt');
  for (const input of ['../notes.md', 'cmd /c echo x', 'javascript:alert(1)', 'https://example.com', '\\\\host\\share', 'E:\\file.txt:stream', 'E:\\x\n']) assert.equal(localMessagePath(input), null);
});

test('message directory grants enforce scope, expiry, permissions and UTF-8 previews', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-message-unit-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const folder = path.join(root, '中文 space'), outside = path.join(root, 'outside');
  await fs.mkdir(folder); await fs.mkdir(outside);
  const file = path.join(folder, '说明.md'); await fs.writeFile(file, '# 中文预览\n正文');
  await fs.writeFile(path.join(folder, 'binary.txt'), Buffer.from([0, 1, 2]));
  await fs.symlink(outside, path.join(folder, 'link'), 'junction');
  let time = 1, denied = false; const opened = [];
  const service = createMessageFiles({ now: () => time, authorize: async () => { if (denied) throw Error('denied'); }, revealFile: target => opened.push(target), openDirectory: target => opened.push(target), openFile: async target => target });
  const grant = await service.locate(file); assert.deepEqual(opened, [file]);
  assert.equal((await service.preview(grant.id, file)).kind, 'markdown');
  assert.equal((await service.preview(grant.id, path.join(folder, 'binary.txt'))).kind, 'unsupported');
  const listing = await service.list(grant.id, folder); assert.equal(listing.items.some(item => item.name === 'link'), false);
  const scoped = await service.locate(file, false, folder);
  assert.equal(scoped.selectedPath, grant.selectedPath);
  await assert.rejects(service.locate(outside, false, folder), /当前项目/);
  await assert.rejects(service.locate(path.join(folder, 'link'), false, folder), /链接/);
  await assert.rejects(service.list(grant.id, outside), /本次点击/);
  await assert.rejects(service.list(grant.id, path.join(folder, 'link')), /链接/);
  denied = true; await assert.rejects(service.preview(grant.id, file), /denied/); denied = false;
  time += 31 * 60 * 1000; await assert.rejects(service.preview(grant.id, file), /过期/);
  await assert.rejects(service.locate(path.join(folder, 'missing')), /不存在/);
  await assert.rejects(service.locate('relative.txt'), /绝对/);
});

test('source references retain lines, ranges and columns across Codex and Markdown forms', () => {
  for (const [text, expected] of [
    ['[导出入口](/E:/project/source/ui.py:70:4)', { path: 'E:/project/source/ui.py', line: 70, column: 4 }],
    ['[制单](source/ui.py#L76-L80)', { path: 'source/ui.py', line: 76, endLine: 80, relative: true }],
    ['[详情](file:///E:/%E4%B8%AD%E6%96%87%20space.py#L2)', { path: 'E:/中文 space.py', line: 2 }],
    ['[源码](./src/main.ts)', { path: 'src/main.ts', relative: true }],
    ['`E:\\项目 文档\\说明.md:12`', { path: 'E:\\项目 文档\\说明.md', line: 12 }],
  ]) {
    const { type, ...token } = parseInline(text)[0];
    assert.equal(type, 'path', text);
    for (const [key, value] of Object.entries(expected)) assert.equal(token[key], value, text);
  }
  for (const target of ['../outside.js#L4', 'src/%2e%2e/outside.js#L2', '//host/remote.js#L2', 'file://host/a.js#L2', 'C:temp.js#L2', '/E:/test.js#L0', 'src/code.js#L4-L2', 'src/code.js#L8:bad', 'src/secret.txt:stream:4']) assert.notEqual(parseInline(`[文件](${target})`)[0].type, 'path', target);
  assert.equal(parseInline('[外部](https://example.com/code.js#L4)')[0].type, 'link');
});

test('code comments convert only complete standalone directives outside code and ordinary Markdown', () => {
  const directive = String.raw`::code-comment{title="[P1] 导出错位" body="条件与\"显示\"不一致。" file="E:\项目 文档\报价.py" start=70 end=74 priority=1}`;
  const example = '```text\n' + directive + '\n```';
  const quote = '> ' + directive;
  const invalid = '::code-comment{title="坏输入" body="示例" file="../secret.py" start=1}';
  const accepted = reviewMessageContent(`正文\n\n${example}\n\n${quote}\n\n${directive}\n${directive}\n${invalid}`, { final: true });
  assert.deepEqual(accepted.comments, [{ title: '导出错位', body: '条件与"显示"不一致。', file: 'E:\\项目 文档\\报价.py', line: 70, endLine: 74, priority: 1 }]);
  assert.equal(accepted.text, `正文\n\n${example}\n\n${quote}\n\n${invalid}`);
  assert.deepEqual(reviewMessageContent('从模型接收\n' + directive.slice(0, 52), { pending: true }), { text: '从模型接收', comments: [] });
  assert.deepEqual(reviewMessageContent(directive, { final: false }), { text: directive, comments: [] });
  assert.deepEqual(reviewMessageContent('`' + directive + '`', { final: true }).comments, []);
  assert.deepEqual(reviewMessageContent('    ' + directive, { final: true }).comments, []);
  const message = { role: 'assistant', content: `| 证据 |\n| --- |\n| [链接](src/view.py#L20-L29) |\n\n${directive}` };
  assert.ok(messageHasSourceReference(message, { path: 'src/view.py', line: 20, endLine: 29 }));
  const comment = { path: 'E:\\项目 文档\\报价.py', line: 70, endLine: 74 };
  assert.ok(messageHasSourceReference(message, comment));
  assert.ok(!messageHasSourceReference({ ...message, pending: true }, comment));
  assert.ok(!messageHasSourceReference({ ...message, content: '   ' + directive }, comment));
  assert.ok(!messageHasSourceReference({ ...message, content: example }, comment));
  assert.ok(!messageHasSourceReference(message, { ...comment, endLine: 75 }));
});

test('source reference preview reads exact in-project lines without external opening or writing', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-source-ref-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'project'), other = path.join(dir, 'project-other');
  await fs.mkdir(root); await fs.mkdir(other);
  const file = path.join(root, '源 文件.py'), outside = path.join(other, 'outside.js');
  const content = '#!/usr/bin/env python\r\n' + Array.from({ length: 230 }, (_, i) => `测试 ${i + 2}`).join('\r\n');
  await fs.writeFile(file, content); await fs.writeFile(outside, 'one\ntwo');
  await fs.symlink(other, path.join(root, 'alias'), 'junction');
  const operations = []; let denied = false;
  const service = createMessageFiles({ authorize: async (operation, input) => { operations.push([operation, input.path]); if (denied) throw Error('denied'); }, revealFile: assert.fail, openDirectory: assert.fail, openFile: assert.fail });
  const preview = await service.reference({ path: '源 文件.py', line: 220, endLine: 222, column: 4 }, root);
  assert.deepEqual(preview.lines.filter(row => row.number >= 220 && row.number <= 222).map(row => row.text), ['测试 220', '测试 221', '测试 222']);
  assert.equal(preview.path, file);
  assert.equal(preview.line, 220);
  assert.equal(preview.endLine, 222);
  assert.equal(preview.column, 4);
  assert.equal(await fs.readFile(file, 'utf8'), content);
  for (const target of [outside, '../project-other/outside.js', 'alias/outside.js', '\\\\host\\share\\file.js']) await assert.rejects(service.reference({ path: target, line: 1 }, root), /项目|路径/);
  assert.deepEqual(operations, [['file-read', file]]);
  await assert.rejects(service.reference({ path: file, line: 999 }, root), /超出/);
  await assert.rejects(service.reference({ path: file, line: 0 }, root), /行号/);
  await assert.rejects(service.reference({ path: file, line: 2, column: 999 }, root), /列号/);
  await assert.rejects(service.reference({ path: 'missing.js', line: 1 }, root), /不存在/);
  denied = true;
  await assert.rejects(service.reference({ path: file, line: 1 }, root), /denied/);
});

test('result attachment reads full bytes inside the project and checks limits and live scope', async t => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-result-attachment-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'project');
  await fs.mkdir(root);
  const file = path.join(root, '本轮 结果.md');
  const outside = path.join(dir, 'out.md');
  const bytes = Buffer.from('本轮产物\n' + '行\n'.repeat(130_000));
  await fs.writeFile(file, bytes);
  await fs.writeFile(outside, 'outside');
  await fs.symlink(dir, path.join(root, 'other'), 'junction');
  let allowed = true;
  let scopeCurrent = true;
  let switchOnAuthorize = false;
  const service = createMessageFiles({
    authorize: async (operation, input) => {
      assert.equal(operation, 'file-read');
      assert.ok(input.path.startsWith(root + path.sep));
      if (!allowed) throw Error('denied');
      if (switchOnAuthorize) scopeCurrent = false;
    },
    openDirectory: assert.fail, revealFile: assert.fail, openFile: assert.fail,
  });
  const assertCurrent = () => { if (!scopeCurrent) throw Error('stale project'); };
  const read = target => service.readAttachment(target, root, assertCurrent);
  assert.deepEqual(await read(file), { path: file, content: bytes });
  await assert.rejects(read(outside), /当前项目/);
  await assert.rejects(read(path.join(root, 'other', 'out.md')), /链接/);
  await assert.rejects(read(path.join(root, 'missing.md')), /不存在/);
  const folder = path.join(root, 'subfolder');
  await fs.mkdir(folder);
  await assert.rejects(read(folder), /请选择文件/);
  for (const [name, limit] of [['too-big.txt', 8], ['too-big.png', 24]]) {
    const oversized = path.join(root, name);
    await fs.writeFile(oversized, '');
    await fs.truncate(oversized, limit * 1024 * 1024 + 1);
    await assert.rejects(read(oversized), new RegExp(`${limit} MB`));
  }
  allowed = false;
  await assert.rejects(read(file), /denied/);
  allowed = true;
  switchOnAuthorize = true;
  await assert.rejects(read(file), /stale project/);
});

test('registered project videos use scoped streaming hashes without loading the video body', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-project-video-source-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = path.join(root, 'project'), outside = path.join(root, 'outside');
  await Promise.all([fs.mkdir(project), fs.mkdir(outside)]);
  const file = path.join(project, '录屏.mp4'), outsideFile = path.join(outside, '外部.mp4');
  const bytes = Buffer.alloc(9 * 1024 * 1024, 71);
  await Promise.all([fs.writeFile(file, bytes), fs.writeFile(outsideFile, bytes.subarray(0, 32))]);
  await fs.symlink(outside, path.join(project, 'alias'), 'junction');
  const service = createMessageFiles({ authorize: async operation => assert.equal(operation, 'file-read') });
  const assertCurrent = () => {};

  const media = await service.readMediaSource(file, project, assertCurrent);
  assert.equal(media.path, file);
  assert.equal(media.size, bytes.length);
  assert.equal(media.hash, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(Object.hasOwn(media, 'content'), false);
  await assert.rejects(service.readAttachment(file, project, assertCurrent), /8 MB/);
  await assert.rejects(service.readMediaSource(outsideFile, project, assertCurrent), /当前项目/);
  await assert.rejects(service.readMediaSource(path.join(project, 'alias', '外部.mp4'), project, assertCurrent), /链接/);
  const unsupported = path.join(project, 'unsupported.mov');
  await fs.writeFile(unsupported, Buffer.from('fixture'));
  await assert.rejects(service.readMediaSource(unsupported, project, assertCurrent), /只支持 MP4 或 WebM/);
  let guardCalls = 0;
  await assert.rejects(service.readMediaSource(file, project, () => {
    if (++guardCalls > 2) throw Error('stale project');
  }), /stale project/);
});

test('reference import only exposes compatible public settings, never credentials', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-reference-unit-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'browser')); await fs.mkdir(path.join(root, 'computer-use'));
  await fs.writeFile(path.join(root, 'config.toml'), 'approval_policy = "never"\nsandbox_mode = "danger-full-access"\nweb_search = "live"\napi_key = "private-test-value"\n[model_providers.custom]\napproval_policy = "on-request"\n[plugins."browser@openai-bundled"]\nenabled = true\n');
  await fs.writeFile(path.join(root, 'browser/config.toml'), 'approval_mode = "never_ask"\nfull_cdp_access_enabled = true\ndownload_approval_mode = "never_ask"');
  await fs.writeFile(path.join(root, 'computer-use/config.json'), JSON.stringify({ accentColor: '#339cff', locale: 'zh-CN', secret: 'private-test-value' }));
  const result = await readReferenceSettings(root);
  assert.equal(result.categories.browser.browserCdpEnabled, true);
  assert.equal(result.categories.browser.browserAskBeforeDownload, false);
  assert.equal(result.categories.agent.approvalPolicy, 'never');
  assert.equal(result.categories.computer.computerAccentColor, '#339cff');
  assert.ok(!JSON.stringify(result).includes('private-test-value'));
  await fs.writeFile(path.join(root, 'computer-use/config.json'), '{');
  await assert.rejects(readReferenceSettings(root), /有效 JSON/);
});

test('saving a result copy respects the project, grant, destination authorization and exclusive creation', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-result-copy-unit-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const root = await fs.realpath(directory);
  const project = path.join(root, 'project'), other = path.join(root, 'other');
  await Promise.all([fs.mkdir(project), fs.mkdir(other)]);
  const source = path.join(project, '成果.png'), destination = path.join(other, '交付副本.png');
  const bytes = Buffer.from([0, 12, 34, 255]);
  await fs.writeFile(source, bytes);
  let current = true, denyWrite = false;
  const writes = [];
  const service = createMessageFiles({ authorize: async (operation, input) => {
    if (operation !== 'file-write') return;
    writes.push(input.path);
    if (denyWrite) throw Error('write denied');
  } });
  const grant = await service.locate(source, false, project);
  const guard = () => { if (!current) throw Error('workspace changed'); };
  const save = (chooser, workspace = project) => service.saveCopy(grant.id, source, workspace, guard, chooser);
  const choose = async () => destination;
  assert.equal(await save(async () => null), null);
  assert.deepEqual(writes, []);
  await assert.rejects(save(choose, other), /当前项目/);
  await assert.rejects(save(async () => { current = false; return destination; }), /workspace changed/);
  current = true;
  denyWrite = true;
  await assert.rejects(save(choose), /write denied/);
  await assert.rejects(fs.access(destination), { code: 'ENOENT' });
  denyWrite = false;
  assert.deepEqual(await save(choose), { path: destination });
  assert.deepEqual(await fs.readFile(destination), bytes);
  assert.deepEqual(await fs.readFile(source), bytes);
  await assert.rejects(save(choose), /目标文件已存在/);
  assert.deepEqual(await fs.readFile(destination), bytes);
  await assert.rejects(save(async () => {
    await fs.writeFile(source, Buffer.from([43, 70]));
    return path.join(other, 'changed.png');
  }), /已变化/);
  await assert.rejects(fs.access(path.join(other, 'changed.png')), { code: 'ENOENT' });
  await assert.rejects(save(async () => { service.clear(); return path.join(other, 'expired.png'); }), /授权已过期/);
  await assert.rejects(fs.access(path.join(other, 'expired.png')), { code: 'ENOENT' });
});
