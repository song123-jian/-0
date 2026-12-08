import test from 'node:test';
import assert from 'node:assert/strict';
import { chatSearchPattern, findChatSearchMatch, findPaletteChatMatches } from '../src/lib/chat-search.js';

test('chat snippets match whitespace before display normalization and keep literal punctuation', () => {
  const text = '开头 "验收"  alpha\n\tC:\\work\\[report].md  结尾';
  const chat = { title: '项目报告', messages: [{ id: 'found', content: text }, { id: 'latest', content: '无关的最近消息' }] };
  for (const query of ['"验收"  alpha', 'alpha\nC:\\work', 'alpha\tC:\\work\\[report].md']) {
    assert.deepEqual(findChatSearchMatch(chat, chatSearchPattern(query)), {
      snippet: '开头 "验收" alpha C:\\work\\[report].md 结尾', messageId: 'found',
    });
  }
  assert.equal(findChatSearchMatch(chat, chatSearchPattern('[absent].md')), null);
  assert.deepEqual(findChatSearchMatch(chat, chatSearchPattern('项目报告')), { snippet: '' });
});

test('recent search prefers the title, then the newest displayed message, then the draft', () => {
  const pattern = chatSearchPattern('验收');
  const chat = { title: '项目验收', messages: [
    { id: 'earliest', content: '第一条验收' }, { id: 'newest', content: '最后一条验收' },
  ], draft: '验收草稿' };
  assert.deepEqual(findChatSearchMatch(chat, pattern), { snippet: '' });
  const untitledMatch = { ...chat, title: '项目记录' };
  assert.deepEqual(findChatSearchMatch(untitledMatch, pattern), { snippet: '最后一条验收', messageId: 'newest' });
  assert.deepEqual(findChatSearchMatch(untitledMatch, pattern, chat.messages.slice(0, 1)), { snippet: '第一条验收', messageId: 'earliest' });
  assert.deepEqual(findChatSearchMatch(untitledMatch, pattern, []), { snippet: '验收草稿' });
  assert.deepEqual(findChatSearchMatch(untitledMatch, chatSearchPattern('  ')), { snippet: '' });
});

test('body excerpts preserve the actual match even when the surrounding text is long', () => {
  const pattern = chatSearchPattern('字面 [path]');
  const message = { content: `${'前'.repeat(100)}字面\n[PATH]${'后'.repeat(100)}` };
  const match = findChatSearchMatch({ messages: [message] }, pattern);
  assert.equal(match.messageId, undefined);
  assert.equal(match.snippet, `…${'前'.repeat(44)}字面 [PATH]${'后'.repeat(64)}…`);
});

test('palette searches projects and archives, ranking titles before recent body and draft matches', () => {
  const conversations = [
    { id: 'older-body', projectId: 'nested', title: '回顾', updatedAt: '2026-12-04', messages: [{ id: 'hit', content: '关键 字面 [路径]' }] },
    { id: 'newer-draft', title: '备忘', updatedAt: '2026-12-05', draft: '草稿的 [路径]' },
    { id: 'archived-title', projectId: 'sibling', title: '归档 [路径]', updatedAt: '2026-12-03', archivedAt: '2026-12-04' },
    { id: 'unmatched', title: '别的聊天', updatedAt: '2026-12-06' },
  ];
  const results = findPaletteChatMatches(conversations, chatSearchPattern('[路径]'));
  assert.deepEqual(results.map(result => [result.chat.id, result.snippet, result.messageId]), [
    ['archived-title', '', undefined], ['newer-draft', '草稿的 [路径]', undefined], ['older-body', '关键 字面 [路径]', 'hit'],
  ]);
  assert.deepEqual(findPaletteChatMatches(conversations, chatSearchPattern('  ')), []);
  assert.equal(conversations[0].id, 'older-body');
});

test('palette does not return hidden queue echoes as active message targets', () => {
  const chat = {
    id: 'queue', title: '后续安排',
    messages: [{ id: 'hidden', role: 'user', queueItemId: 'q1', content: '等待发送的关键字' }],
    queuedMessages: [{ id: 'q1', text: '等待发送的关键字' }],
  };
  const pattern = chatSearchPattern('等待发送');
  assert.deepEqual(findPaletteChatMatches([chat], pattern), []);
  assert.equal(findPaletteChatMatches([{ ...chat, archivedAt: '2026-12-06' }], pattern)[0].messageId, 'hidden');
});

test('palette shows up to 20 matches with the most recent titles first', () => {
  const chats = Array.from({ length: 25 }, (_, index) => ({
    id: `chat-${index}`, title: `重复标题 ${index}`, updatedAt: `2026-12-${String(index + 1).padStart(2, '0')}`,
  }));
  const results = findPaletteChatMatches(chats, chatSearchPattern('重复标题'));
  assert.deepEqual(results.map(result => result.chat.id), chats.slice(-20).reverse().map(chat => chat.id));
});
