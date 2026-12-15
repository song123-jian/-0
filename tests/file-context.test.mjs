import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { normalizeFileContextMeta, hasQualifiedFileContextText, hasQualifiedAttachmentText, hasQualifiedTextSource } = require('../electron/file-context.cjs');
const { onlineArchitectureTask } = require('../electron/architecture-routing.cjs');

const meta = (kind, sourceResolved = true, truncated = false) => ({ kind, sourceResolved, truncated });

test('complete non-empty file, chat, table, and conversation contexts qualify as source text', () => {
  for (const kind of ['file', 'chat', 'table', 'conversation']) {
    const value = normalizeFileContextMeta(meta(kind), '完整原文');
    assert.deepEqual(value, { kind, sourceResolved: true, truncated: false });
    assert.equal(hasQualifiedFileContextText('完整原文', value), true);
  }
});

test('missing, malformed, empty, nul-containing, or truncated context metadata is conservative', () => {
  assert.equal(normalizeFileContextMeta(undefined, '旧版历史正文'), null);
  assert.equal(normalizeFileContextMeta({ kind: 'file', sourceResolved: true }, '正文'), null);
  assert.equal(hasQualifiedFileContextText('   ', meta('file')), false);
  assert.equal(hasQualifiedFileContextText('正文\0残缺', meta('file')), false);
  assert.equal(hasQualifiedFileContextText('正文', meta('file', true, true)), false);
  assert.equal(hasQualifiedFileContextText('正文', meta('chat', false)), false);
});

test('directory listings and workbench state never qualify as source text', () => {
  for (const kind of ['folder', 'workbench']) {
    assert.deepEqual(normalizeFileContextMeta(meta(kind), '状态内容'), { kind, sourceResolved: false, truncated: false });
    assert.equal(hasQualifiedFileContextText('状态内容', meta(kind)), false);
  }
  assert.equal(normalizeFileContextMeta(meta('unknown'), '正文'), null);
});

test('only successfully parsed, non-empty, complete attachments qualify', () => {
  const valid = { parsed: true, parseStatus: 'parsed', truncated: false, text: '附件原文' };
  assert.equal(hasQualifiedAttachmentText([valid]), true);
  for (const invalid of [
    { ...valid, parsed: false },
    { ...valid, parseStatus: 'failed' },
    { ...valid, truncated: true },
    { ...valid, text: '  ' },
  ]) assert.equal(hasQualifiedAttachmentText([invalid]), false);
  assert.equal(hasQualifiedTextSource({ attachments: [{ ...valid, truncated: true }], fileContext: '正文', fileContextMeta: meta('file') }), true);
  assert.equal(hasQualifiedTextSource({ attachments: [{ ...valid, truncated: true }], fileContext: '目录', fileContextMeta: meta('folder') }), false);
});

test('qualified context metadata selects online translation and incomplete context stays general', () => {
  const classify = value => onlineArchitectureTask({ prompt: '总结附件中的会议纪要。', mode: 'answer', attached: true,
    sourceResolved: hasQualifiedTextSource(value) });
  assert.equal(classify({ fileContext: '完整文件原文', fileContextMeta: meta('file') }), 'text');
  assert.equal(classify({ fileContext: '截断聊天片段', fileContextMeta: meta('chat', true, true) }), 'general');
  assert.equal(classify({ fileContext: '目录清单', fileContextMeta: meta('folder') }), 'general');
  assert.equal(classify({ fileContext: '工作台状态', fileContextMeta: meta('workbench') }), 'general');
});
