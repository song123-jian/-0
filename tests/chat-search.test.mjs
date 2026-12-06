import test from 'node:test';
import assert from 'node:assert/strict';
import { chatSearchExcerpt, chatSearchPattern } from '../src/lib/chat-search.js';

test('chat snippets match whitespace before display normalization and keep literal punctuation', () => {
  const text = '开头 "验收"  alpha\n\tC:\\work\\[report].md  结尾';
  const chat = { title: '项目报告', messages: [{ content: text }, { content: '无关的最近消息' }] };
  for (const query of ['"验收"  alpha', 'alpha\nC:\\work', 'alpha\tC:\\work\\[report].md']) {
    assert.equal(chatSearchExcerpt(chat, chatSearchPattern(query)), '开头 "验收" alpha C:\\work\\[report].md 结尾');
  }
  assert.equal(chatSearchExcerpt(chat, chatSearchPattern('[absent].md')), null);
  assert.equal(chatSearchExcerpt(chat, chatSearchPattern('项目报告')), '');
});
