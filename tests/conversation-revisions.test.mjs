import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import turns from '../electron/conversation-turns.cjs';
import conversations from '../electron/conversations.cjs';
import storage from '../electron/conversation-storage.cjs';
import bridge from '../electron/workspace-windows.cjs';
import { forkChatAtMessage, forkChatRecord } from '../src/lib/conversation-actions.js';

const require = createRequire(import.meta.url);
const { continuationSource } = require('../electron/chat-continuation.cjs');
const { turnStamp, turnActions, prepareTurnReplay } = turns;
const { normalizeLibrary, recoverQueuedSteering } = conversations;
const now = '2026-11-28T10:00:00.000Z';
const changeId = '6717bfbc-078b-4424-8008-219b1b8bcbca';
const replyTo = { messageId: 'a1', role: 'assistant', excerpt: 'original answer' };
const fixture = () => ({ id: 'origin', title: 'Thread', projectId: 'p', createdAt: now, updatedAt: now,
  draft: 'unsent', replyTo, goal: 'only in source', goalRun: { status: 'paused' },
  messages: [{ id: 'u1', role: 'user', content: 'first prompt' },
    { id: 'a1', role: 'assistant', content: 'original answer', fileChanges: { id: changeId },
      operations: [{ id: 'op', name: 'write_file', status: 'succeeded', detail: 'save result' }] },
    { id: 'u2', role: 'user', content: 'last prompt', replyTo, executionEnabled: false,
      fileContext: 'temporary file', contextName: 'old.txt', images: [{ name: 'old image' }], attachments: [{ name: 'old attachment' }] },
    { id: 'a2', role: 'assistant', content: 'last answer', fileChanges: { id: changeId } }] });
const replay = (chat, input = {}) => ({ type: 'edit-message', messageId: 'u2', stamp: turnStamp(chat), text: ' new prompt ', ...input });

test('edit replaces only the latest turn without new versions or an undo plan and leaves the draft alone', () => {
  const c = fixture(), before = structuredClone(c), prepared = prepareTurnReplay(c, replay(c));
  assert.deepEqual(prepared.messages, c.messages.slice(0, 2));
  assert.equal(prepared.user.content, 'new prompt');
  assert.deepEqual(prepared.user.attachments, c.messages[2].attachments);
  assert.deepEqual(prepared.user.images, c.messages[2].images);
  assert.equal(prepared.user.executionEnabled, false);
  assert.equal(prepared.user.fileContext, undefined);
  assert.equal(prepared.user.contextName, undefined);
  assert.equal(prepared.undoIds, undefined);
  assert.deepEqual(c, before);
  assert.throws(() => prepareTurnReplay(c, replay(c, { messageId: 'u1' })), /最新/);
  assert.throws(() => prepareTurnReplay(c, replay(c, { text: '' , messageId: 'u1' })), /最新/);
  assert.throws(() => prepareTurnReplay(c, replay(c, { text: 'a'.repeat(64001) })), /64000/);
});

test('stale, running, archived and context-only messages are not editable or retryable', () => {
  const c = fixture(), a = replay(c);
  assert.throws(() => prepareTurnReplay({ ...c, id: 'other' }, a), /变化/);
  assert.throws(() => prepareTurnReplay({ ...c, archivedAt: now }, a), /归档/);
  c.messages[3].approval = { id: 'waiting' };
  assert.throws(() => prepareTurnReplay(c, a), /运行/);
  delete c.messages[3].approval;
  c.messages.push({ id: 'compact-u', role: 'user', content: '/compact', contextAction: true },
    { id: 'compact-a', role: 'assistant', content: '', contextAction: true });
  assert.throws(() => prepareTurnReplay(c, a), /变化/);
  assert.equal(turnActions(c).editMessageId, 'u2');
  assert.throws(() => prepareTurnReplay(c, replay(c, { messageId: 'compact-u' })), /最新/);
});

test('retry is only for the last failed or stopped answer, uses its prompt, and does not resume or undo', () => {
  const c = fixture(), retry = () => replay(c, { type: 'retry-message', messageId: 'a2', text: 'ignored' });
  c.messages[1].error = 'old error';
  assert.throws(() => prepareTurnReplay(c, retry()), /失败/);
  c.messages[3].error = 'temporary HTTP error';
  c.messages.splice(3, 0, { id: 'steering', role: 'user', content: 'steering', steering: { status: 'accepted' } });
  assert.equal(turnActions(c).retryMessageId, 'a2');
  const prepared = prepareTurnReplay(c, retry());
  assert.equal(prepared.user.id, 'u2');
  assert.equal(prepared.user.content, 'last prompt');
  assert.equal(prepared.user.fileContext, 'temporary file');
  assert.equal(prepared.undoIds, undefined);
  assert.deepEqual(prepared.messages.map(m => m.id), ['u1', 'a1']);
  assert.throws(() => prepareTurnReplay(c, { ...retry(), messageId: 'a1' }), /失败/);
});

test('legacy 520 and successful-write failures accepted by the UI also resolve to a real continuation', () => {
  for (const failure of [
    { error: '模型请求失败（HTTP 520）' },
    { error: 'connection closed', operations: [{ name: 'write_file', path: 'example.txt', status: 'succeeded' }] },
  ]) {
    const chat = fixture(), answer = chat.messages.at(-1);
    Object.assign(answer, failure);
    const id = turnActions(chat).resumeMessageId;
    assert.equal(id, answer.id);
    const continuation = continuationSource('继续', chat.messages, id);
    assert.equal(continuation?.interrupted.id, answer.id);
    assert.equal(continuation.source.id, 'u2');
    assert.equal(continuation.interruptions.length, 1);
  }
});

test('an uncertain model failure or an interrupted write only offers continuation, never raw replay', () => {
  const chat = fixture(), answer = chat.messages.at(-1);
  const retry = replay(chat, { type: 'retry-message', messageId: answer.id });
  answer.error = '模型请求失败（HTTP 520）';
  assert.equal(turnActions(chat).resumeMessageId, answer.id);
  assert.equal(turnActions(chat).retryMessageId, undefined);
  assert.throws(() => prepareTurnReplay(chat, retry), /继续/);
  answer.error = 'other error';
  answer.operations = [{ name: 'write_file', path: 'example.txt', status: 'succeeded' }];
  assert.equal(turnActions(chat).resumeMessageId, answer.id);
  assert.throws(() => prepareTurnReplay(chat, retry), /继续/);
  answer.operations = [{ name: 'read_file', path: 'example.txt', status: 'succeeded' }];
  assert.equal(turnActions(chat).retryMessageId, answer.id);
});

test('answer and whole-chat forks have new IDs, no live state, and visible operation evidence', () => {
  const c = fixture(); c.revisions = [{ id: 'old', messages: c.messages }];
  c.queuedMessages = [{ id: 'q' }];
  c.messages[3] = { ...c.messages[3], pending: true, approval: {}, inputQuestion: {},
    operations: [{ name: 'run_command', status: 'running' }] };
  const before = structuredClone(c), cut = forkChatAtMessage(c, 'a1'), all = forkChatRecord(c);
  assert.deepEqual(c, before);
  assert.equal(cut.parentId, c.id);
  assert.deepEqual(cut.messages.map(m => m.content), ['first prompt', 'original answer']);
  for (const f of [cut, all]) {
    assert.notEqual(f.id, c.id);
    assert.notEqual(f.messages[1].id, 'a1');
    assert.equal(f.messages[1].operations[0].status, 'succeeded');
    assert.equal(f.messages[1].fileChanges, undefined);
    assert.equal(f.draft, '');
    for (const key of ['revisions', 'queuedMessages', 'replyTo', 'goalRun', 'goal']) assert.equal(f[key], undefined);
  }
  assert.equal(all.messages[2].replyTo.messageId, all.messages[1].id);
  assert.equal(all.messages[3].pending, false);
  assert.equal(all.messages[3].approval, undefined);
  assert.equal(all.messages[3].inputQuestion, undefined);
  assert.equal(all.messages[3].operations[0].status, 'interrupted');
  assert.throws(() => forkChatAtMessage(c, 'a2'), /回答/);
  assert.throws(() => forkChatAtMessage(c, 'unavailable'), /回答/);
});

test('a fork copies only valid context checkpoints and rebinds their end message', () => {
  const c = fixture();
  c.messages[1].contextCheckpoint = { throughId: 'u1', summary: 'summary' };
  c.messages[3].contextCheckpoint = { throughId: 'out-of-scope' };
  const f = forkChatRecord(c);
  assert.equal(f.messages[1].contextCheckpoint.throughId, f.messages[0].id);
  assert.equal(f.messages[3].contextCheckpoint, undefined);
});

test('detached actions are scoped to the subscribed turn and discard unrelated fields', () => {
  const c = fixture(), snapshot = { available: true, chat: c };
  const record = { kind: 'chat', snapshot };
  const { validateWindowAction } = bridge;
  const a = replay(c);
  assert.deepEqual(validateWindowAction(record, { ...a, executionEnabled: true, versionId: 'outside', source: c }), a);
  assert.throws(() => validateWindowAction(record, { ...a, messageId: 'u1' }), /最新/);
  assert.throws(() => validateWindowAction(record, { ...a, stamp: turnStamp({ ...c, id: 'other' }) }), /变化/);
  assert.throws(() => validateWindowAction(record, { type: 'revision' }), /不允许/);
  assert.throws(() => validateWindowAction(record, { type: 'revise' }), /不允许/);
  assert.throws(() => validateWindowAction(record, { type: 'retry-message', messageId: 'a2', stamp: turnStamp(c) }), /失败/);
  assert.deepEqual(validateWindowAction(record, { type: 'fork', messageId: 'a1', conversationId: 'other' }), { type: 'fork', messageId: 'a1' });
  assert.deepEqual(validateWindowAction(record, { type: 'reply', messageId: 'a1' }), { type: 'reply', messageId: 'a1' });
  assert.throws(() => validateWindowAction(record, { type: 'reply', messageId: 'outside' }), /变化/);
});

function legacyFixture() {
  const c = fixture();
  const tracked = { id: '87734510-9cd1-4ce6-b65c-adeab95ef980', requestId: '0dfe0c2e-e256-4e7e-8c32-a0b598b90ac8', status: 'queued', workspaceRoot: 'C:/fixture' };
  c.revisionId = 'working';
  c.revisions = [{ id: 'empty', label: 'Placeholder', messages: [{ id: 'blank', role: 'assistant', content: ' ' }] },
    ...Array.from({ length: 23 }, (_, i) => ({ id: `old-${i}`, label: `Existing history ${i + 1}`, createdAt: now,
      messages: [{ ...c.messages[0], content: `saved prompt ${i + 1}` }, c.messages[1],
        { ...c.messages[2], steering: tracked }, { ...c.messages[3], pending: true, approval: { id: 'old-approval' } }] }))];
  return { version: 2, activeId: c.id, conversations: [c] };
}

test('legacy histories become ordinary archives, preserve evidence and the original selection, and never recover a copied queue', () => {
  const input = legacyFixture(), copy = structuredClone(input), normalized = normalizeLibrary(input, now);
  assert.deepEqual(input, copy);
  assert.equal(normalized.version, 2);
  assert.equal(normalized.activeId, 'origin');
  const [current, ...archives] = normalized.conversations;
  assert.equal(current.draft, 'unsent');
  assert.equal(current.messages[3].content, 'last answer');
  assert.equal(current.messages[3].fileChanges.id, changeId);
  assert.equal(current.revisions, undefined);
  assert.equal(archives.length, 23);
  assert.equal(new Set(archives.map(a => a.id)).size, 23);
  for (const a of archives) {
    assert.equal(a.parentId, 'origin'); assert.equal(a.projectId, 'p'); assert.equal(a.archivedAt, now);
    assert.equal(a.draft, ''); assert.equal(a.goal, ''); assert.equal(a.queuedMessages, undefined);
    assert.equal(a.messages[1].operations[0].detail, 'save result');
    assert.equal(a.messages[1].fileChanges, undefined);
    assert.equal(a.messages[2].steering.status, 'expired');
    assert.equal(a.messages[2].replyTo.messageId, a.messages[1].id);
    assert.equal(a.messages[3].approval, undefined);
  }
  assert.deepEqual(recoverQueuedSteering(normalized), normalized);
  assert.deepEqual(normalizeLibrary(normalized, now), normalized);
  assert.deepEqual(normalizeLibrary(input, now), normalized);
  const mixed = normalizeLibrary({ ...input, conversations: [input.conversations[0], ...archives] }, now);
  assert.deepEqual(mixed, normalized);
});

test('legacy archives round-trip via JSON and gzip, with no eager rewrite or repeat creation', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-archived-turn-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const json = path.join(root, 'conversations.json'), raw = JSON.stringify(legacyFixture());
  await fs.writeFile(json, raw, { flag: 'wx' });
  const loaded = await storage.readConversationLibrary(root);
  assert.equal(await fs.readFile(json, 'utf8'), raw);
  assert.equal(loaded.conversations.length, 24);
  await storage.writeConversationLibrary(root, loaded, { compressed: true, removeAlternate: true });
  assert.deepEqual(await storage.readConversationLibrary(root, { compressed: true }), loaded);
  assert.deepEqual(storage.mergeConversationLibraries(loaded, loaded), loaded);
});


test('a failed turn with a folder cannot retry without attaching its directory again', () => {
  const chat = { id: 'folder-replay', messages: [
    { id: 'u-folder', role: 'user', content: '只读检查目录', folderAttachments: [{ name: 'fixture' }] },
    { id: 'a-folder', role: 'assistant', content: '局部结果', cancelled: true },
  ] };
  assert.throws(() => prepareTurnReplay(chat, { type: 'retry-message', messageId: 'a-folder', stamp: turnStamp(chat) }), /重新添加文件夹/);
  assert.throws(() => prepareTurnReplay(chat, { type: 'edit-message', messageId: 'u-folder', stamp: turnStamp(chat), text: '继续核对' }), /重新添加文件夹/);
});
