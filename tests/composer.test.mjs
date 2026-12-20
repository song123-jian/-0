import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { libraryWithComposerDraft } from '../src/lib/composer-draft.js';
import { chatContextExcerpt, chatSearchPattern } from '../src/lib/chat-search.js';
const require = createRequire(import.meta.url);
const { searchWorkspace } = require('../electron/workspace-search.cjs');
const { normalizePreferences, assertContextAccess } = require('../electron/preferences.cjs');
const { normalizeLibrary } = require('../electron/conversations.cjs');
const { goalInstruction } = require('../electron/chat-policy.cjs');

test('composer chat search attaches a bounded sent excerpt, never an unsent draft or operation body', () => {
  const chat = { title: '报价方案', draft: 'draft-private', messages: [
    { role: 'user', content: 'a'.repeat(500) + '报价单核对' + 'b'.repeat(700), operations: [{ output: 'private-output' }] },
    { role: 'assistant', content: 'draft-private', pending: true },
  ] };
  const quote = chatContextExcerpt(chat, chatSearchPattern('报价单核对'));
  assert.equal(quote.kind, 'chat');
  assert.equal(quote.truncated, true);
  assert.match(quote.content, /报价单核对/);
  assert.doesNotMatch(quote.content, /private/);
  assert.ok(quote.content.length < 700);
  assert.equal(chatContextExcerpt(chat, chatSearchPattern('draft-private')), null);
  assert.equal(chatContextExcerpt({ ...chat, archivedAt: '2026-11-28' }, chatSearchPattern('报价单核对')), null);
});

test('permission defaults are compatible and chat-only rejects local context before model requests', () => {
  assert.equal(normalizePreferences({ contextAccess: 'full' }).contextAccess, 'manual');
  assert.equal(normalizePreferences({ contextAccess: 'manual' }).contextAccess, 'manual');
  assert.equal(normalizePreferences({ contextAccess: 'chat-only' }).contextAccess, 'chat-only');
  assert.doesNotThrow(() => assertContextAccess({ contextAccess: 'manual' }, { fileContext: '用户选中的附件' }));
  assert.doesNotThrow(() => assertContextAccess({ contextAccess: 'chat-only' }, { prompt: '问题' }));
  const image = `data:image/jpeg;base64,${Buffer.from('image').toString('base64')}`;
  for (const payload of [{ fileContext: '文件' }, { skill: '指引' }, { images: [{ dataUrl: image }] }]) {
    assert.throws(() => assertContextAccess({ contextAccess: 'chat-only' }, payload), /仅对话/);
  }
});

test('conversation goals survive save/load without silent truncation and default safely', () => {
  const input = { conversations: [{ id: 'goal-chat', goal: '完成本次任务 🚀', messages: [] }] };
  const normalized = normalizeLibrary(input);
  assert.equal(normalized.conversations[0].goal, '完成本次任务 🚀');
  assert.deepEqual(normalizeLibrary(JSON.parse(JSON.stringify(normalized))), normalized);
  assert.equal(normalizeLibrary({ conversations: [{ goal: {} }] }).conversations[0].goal, '');
  for (const goal of ['a'.repeat(2100), '🚀'.repeat(4000), '🚀'.repeat(4001)]) {
    assert.equal(normalizeLibrary({ conversations: [{ goal }] }).conversations[0].goal, goal);
  }
});

test('local snapshots always replace or clear a stale draft without mutating history', () => {
  const stale = { text: '重开时的内容', goal: '旧目标', projectId: 'old' };
  const original = { activeId: null, conversations: [], composerDraft: stale };
  const live = { draft: '保留新草稿', goal: '新目标', projectId: 'alpha', planMode: true,
    attachments: [{ name: 'private' }], goalRun: { status: 'running' } };
  const current = libraryWithComposerDraft(original, live);
  assert.equal(current.conversations, original.conversations);
  assert.equal(original.composerDraft, stale);
  assert.deepEqual(JSON.parse(JSON.stringify(current.composerDraft)), {
    text: live.draft, goal: live.goal, projectId: live.projectId, planMode: true,
  });
  for (const draft of [null, { draft: '  ', goal: '' }]) {
    assert.equal(normalizeLibrary(libraryWithComposerDraft(original, draft)).composerDraft, undefined);
  }
  assert.equal(libraryWithComposerDraft(null, live), null);
});

test('a goal-only composer draft survives reload without creating a chat or restoring a running task', () => {
  for (const text of ['', '  待发送的正文 🚀  ']) {
    const goal = '保存项目目标，等我继续';
    const library = normalizeLibrary({ activeId: null, conversations: [], composerDraft: {
      text, goal, projectId: 'alpha', goalRun: { status: 'running' }, attachments: ['not persisted'],
    } });
    assert.equal(library.composerDraft.text, text);
    assert.equal(library.composerDraft.goal, goal);
    assert.equal(library.composerDraft.projectId, 'alpha');
    assert.equal(library.composerDraft.goalRun, undefined);
    assert.equal(library.composerDraft.attachments, undefined);
    assert.deepEqual(library.conversations, []);
    assert.deepEqual(normalizeLibrary(JSON.parse(JSON.stringify(library))), library);
  }
  for (const goal of [null, {}, '   ', '']) {
    assert.equal(normalizeLibrary({ conversations: [], composerDraft: { text: '', goal } }).composerDraft, undefined);
  }
});

test('Codex goal validation trims whitespace and counts Unicode scalar values without truncation', () => {
  const { validateConversationGoal } = require('../electron/conversation-goals.cjs');
  const atLimit = '🚀'.repeat(3999) + '完';
  assert.deepEqual(validateConversationGoal('\u0085' + atLimit + ' \n'), { objective: atLimit, error: '' });
  assert.match(validateConversationGoal(' \n').error, /目标不能为空/);
  assert.deepEqual(validateConversationGoal(atLimit + 'X'), { objective: atLimit + 'X', error: '目标最多 4000 个字符。' });
});

test('goals use a separate instruction without consuming the message limit', () => {
  assert.equal(goalInstruction(null), '');
  assert.equal(goalInstruction({ goal: 'invalid' }), '');
  assert.equal(goalInstruction('   '), '');
  assert.match(goalInstruction('  交付目标 🚀  '), /目标：\n交付目标 🚀\n/);
  const instruction = goalInstruction('g'.repeat(2100));
  assert.ok(instruction.includes('g'.repeat(2100)));
  assert.match(instruction, /不宣称在后台持续执行/);
});

test('file search includes nested names, skips hidden/generated paths and does not follow junctions', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-search-'));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-search-outside-'));
  try {
    for (const directory of ['sub', '.private', 'node_modules']) await fs.mkdir(path.join(root, directory));
    await fs.writeFile(path.join(root, 'sub', '中文-Search.txt'), 'not read by filename search');
    await fs.writeFile(path.join(root, '.private', 'Search.txt'), 'hidden');
    await fs.writeFile(path.join(root, 'node_modules', 'Search.txt'), 'generated');
    await fs.writeFile(path.join(outside, 'Search-secret.txt'), 'outside');
    await fs.symlink(outside, path.join(root, 'Search-link'), process.platform === 'win32' ? 'junction' : 'dir');
    const result = await searchWorkspace(root, 'search');
    assert.deepEqual(result.items.map((item) => item.name), ['中文-Search.txt']);
    assert.equal((await searchWorkspace(root, '')).items.length, 0);
    for (let index = 0; index < 45; index++) await fs.writeFile(path.join(root, `limit-${index}.txt`), '');
    const limited = await searchWorkspace(root, 'limit-');
    assert.equal(limited.items.length, 40);
    assert.equal(limited.truncated, true);
  } finally {
    for (const target of [root, outside]) assert.equal(path.dirname(path.resolve(target)), path.resolve(os.tmpdir()), 'Cleanup remains inside the test temp directory');
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  }
});
