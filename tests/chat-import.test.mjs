import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { scanClaudeDirectory, mergeImportedChats, parseClaudeSession } = require('../electron/chat-import.cjs');
const { normalizeLibrary } = require('../electron/conversations.cjs');

test('Claude JSONL preview imports text, skips tool results, and keeps existing chats on repeat', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-chat-import-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = path.join(root, 'projects', 'sample');
  await fs.mkdir(project, { recursive: true });
  const lines = [
    { type: 'user', uuid: 'u1', timestamp: '2026-01-01T10:00:00Z', message: { role: 'user', content: '请检查项目' } },
    { type: 'assistant', uuid: 'a1', timestamp: '2026-01-01T10:01:00Z', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hidden' }, { type: 'text', text: '已检查。' }, { type: 'tool_use', name: 'Bash' }] } },
    { type: 'user', uuid: 'tool', timestamp: '2026-01-01T10:02:00Z', message: { role: 'user', content: [{ type: 'tool_result', content: 'secret' }] } },
  ];
  await fs.writeFile(path.join(project, 'session.jsonl'), lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
  const preview = await scanClaudeDirectory(root);
  assert.equal(preview.files, 1);
  assert.equal(preview.chats.length, 1);
  assert.equal(preview.messages, 2);
  assert.equal(preview.skippedRecords, 1);
  assert.deepEqual(preview.chats[0].messages.map((message) => message.content), ['请检查项目', '已检查。']);
  const existing = normalizeLibrary(null);
  const once = mergeImportedChats(existing, preview.chats);
  assert.equal(once.added, 1);
  assert.equal(once.library.conversations.length, existing.conversations.length + 1);
  const twice = mergeImportedChats(once.library, preview.chats);
  assert.equal(twice.added, 0);
  assert.equal(twice.skipped, 1);
  assert.deepEqual(twice.library.conversations, once.library.conversations);
  const nestedPreview = await scanClaudeDirectory(project);
  const fromNestedRoot = mergeImportedChats(once.library, nestedPreview.chats);
  assert.equal(fromNestedRoot.added, 0);
  assert.equal(fromNestedRoot.skipped, 1);
  await fs.appendFile(path.join(project, 'session.jsonl'), JSON.stringify({ type: 'user', uuid: 'u2',
    timestamp: '2026-01-01T10:03:00Z', message: { role: 'user', content: '继续检查' } }) + '\n');
  const expanded = (await scanClaudeDirectory(root)).chats[0];
  const continued = mergeImportedChats(once.library, [expanded]);
  assert.equal(continued.updated, 1);
  assert.deepEqual(continued.library.conversations.find((chat) => chat.id === expanded.id).messages.map((message) => message.content),
    ['请检查项目', '已检查。', '继续检查']);
  assert.equal(mergeImportedChats(continued.library, [expanded]).updated, 0);
});

test('session ids and message ids keep copied and repeated Claude snapshots stable', () => {
  const lines = [
    { type: 'user', sessionId: 'session-1', uuid: 'u1', timestamp: '2026-01-01T10:00:00Z', message: { role: 'user', content: 'Hello' } },
    { type: 'assistant', sessionId: 'session-1', uuid: 'a1', timestamp: '2026-01-01T10:01:00Z', message: { id: 'msg-1', role: 'assistant', content: [{ type: 'text', text: 'First' }] } },
    { type: 'assistant', sessionId: 'session-1', uuid: 'a2', timestamp: '2026-01-01T10:01:01Z', message: { id: 'msg-1', role: 'assistant', content: [{ type: 'text', text: 'First and second' }] } },
  ].map((line) => JSON.stringify(line)).join('\n');
  const first = parseClaudeSession(lines, 'C:/one/session.jsonl');
  const copy = parseClaudeSession(lines, 'D:/copy/session.jsonl');
  assert.equal(first.chat.id, copy.chat.id);
  assert.equal(first.chat.messages.length, 2);
  assert.equal(first.chat.messages[1].content, 'First and second');
  assert.equal(mergeImportedChats(normalizeLibrary(null), [first.chat, copy.chat]).library.conversations.filter((chat) => chat.id === first.chat.id).length, 1);
});
