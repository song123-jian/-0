import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createConversation, normalizeLibrary } = require('../electron/conversations.cjs');
const { MAX_BACKUP_BYTES, buildConversationBackup, inspectConversationBackup, mergeConversationBackup } = require('../electron/conversation-backup.cjs');
const { continuationSource } = require('../electron/chat-continuation.cjs');

function sourceChat(id = 'backup-chat') {
  return {
    ...createConversation('code'), id,
    projectId: 'project-1',
    teamTask: { projectId: '44444444-4444-4444-8444-444444444444', taskId: '55555555-5555-4555-8555-555555555555', account: 'account-1' },
    parentId: 'parent-chat',
    draft: '未发送草稿',
    queuedMessages: [{ id: 'queued-1', text: '待发送消息', model: 'test-model' }],
    queuePaused: true,
    goal: '继续执行原目标',
    goalRun: { status: 'running' },
    planMode: true,
    model: 'old-device-model',
    modelSelections: { main: 'old-device-model' },
    messages: [
      { id: 'user-1', role: 'user', content: '请修复并检查文件。', resumeCommand: true,
        steering: { id: '11111111-1111-4111-8111-111111111111', requestId: '22222222-2222-4222-8222-222222222222', status: 'queued', workspaceRoot: 'C:\\old-project', scopeProjectId: 'project-1' } },
      { id: 'answer-1', role: 'assistant', content: '已完成部分工作。', error: '响应流中断', cancelled: true, resumable: true,
        fileChanges: { id: '33333333-3333-4333-8333-333333333333' },
        operations: [
          { id: 'write-1', name: 'write_file', title: '写入报告', status: 'succeeded', path: 'reports/result.md' },
          { id: 'command-1', name: 'run_command', title: '检查', status: 'succeeded', path: 'npm test' },
        ] },
    ],
  };
}

test('conversation backup size limit is 8 GiB', () => {
  assert.equal(MAX_BACKUP_BYTES, 8_589_934_592);
});

test('conversation backup contains saved chats without global drafts or workspace/team links', () => {
  const chat = sourceChat();
  const library = normalizeLibrary({ version: 2, activeId: chat.id, composerDraft: { text: '另一个未发送草稿' }, conversations: [chat] });
  const backup = buildConversationBackup(library, { createdAt: '2026-12-26T12:00:00.000Z' });

  assert.equal(backup.format, 'scodex-conversations-backup');
  assert.equal(backup.version, 1);
  assert.equal(backup.conversations.length, 1);
  assert.equal(backup.conversations[0].messages.length, 2);
  assert.equal(backup.conversations[0].draft, '');
  assert.equal(Object.hasOwn(backup, 'composerDraft'), false);
  assert.equal(Object.hasOwn(backup.conversations[0], 'projectId'), false);
  assert.equal(Object.hasOwn(backup.conversations[0], 'teamTask'), false);
  assert.equal(Object.hasOwn(backup.conversations[0], 'queuedMessages'), false);
});

test('backup preview counts duplicate IDs and import adds only new archived chats safely', () => {
  const existing = { ...createConversation(), id: 'already-here', title: '保留现有记录' };
  const incoming = sourceChat();
  const backup = buildConversationBackup(normalizeLibrary({ version: 2, conversations: [existing, incoming] }));
  const current = normalizeLibrary({ version: 2, activeId: existing.id, composerDraft: { text: '保留的输入草稿' }, conversations: [existing] });
  const preview = inspectConversationBackup(backup, current);

  assert.equal(preview.conversationCount, 2);
  assert.equal(preview.importableCount, 1);
  assert.equal(preview.duplicateCount, 1);
  const result = mergeConversationBackup(current, preview.conversations, '2026-12-26T13:00:00.000Z');
  const imported = result.library.conversations.find(chat => chat.id === incoming.id);
  const assistant = imported.messages.at(-1);

  assert.equal(result.added, 1);
  assert.equal(result.skipped, 1);
  assert.equal(result.library.activeId, existing.id);
  assert.equal(result.library.conversations.find(chat => chat.id === existing.id).title, '保留现有记录');
  assert.equal(result.library.composerDraft.text, '保留的输入草稿');
  assert.equal(imported.archivedAt, '2026-12-26T13:00:00.000Z');
  assert.equal(imported.backupImported, true);
  assert.equal(imported.projectId, undefined);
  assert.equal(imported.teamTask, undefined);
  assert.equal(imported.parentId, undefined);
  assert.equal(imported.draft, '');
  assert.equal(imported.queuedMessages, undefined);
  assert.equal(imported.goal, '');
  assert.equal(imported.goalRun, undefined);
  assert.equal(imported.model, undefined);
  assert.equal(imported.planMode, undefined);
  assert.equal(imported.messages[0].resumeCommand, undefined);
  assert.equal(imported.messages[0].steering.workspaceRoot, undefined);
  assert.equal(imported.messages[0].steering.scopeProjectId, undefined);
  assert.equal(assistant.resumeDisabled, true);
  assert.equal(assistant.resumable, undefined);
  assert.equal(assistant.cancelled, undefined);
  assert.equal(assistant.fileChanges, undefined);
  assert.equal(assistant.operations[0].path, '');
  assert.equal(assistant.operations[1].path, 'npm test');
  assert.equal(continuationSource('继续', [incoming.messages[0], assistant]), null);

  const reopened = normalizeLibrary(JSON.parse(JSON.stringify(result.library)));
  const reopenedImported = reopened.conversations.find(chat => chat.id === incoming.id);
  assert.equal(reopenedImported.backupImported, true);
  assert.equal(reopenedImported.messages.at(-1).resumeDisabled, true);
  assert.equal(continuationSource('继续', [reopenedImported.messages[0], reopenedImported.messages.at(-1)]), null);
});

test('malformed and duplicate-ID backups are rejected before import', () => {
  const chat = sourceChat();
  assert.throws(() => inspectConversationBackup({ format: 'other', version: 1, conversations: [] }, normalizeLibrary(null)), /不是受支持/u);
  const duplicate = buildConversationBackup(normalizeLibrary({ version: 2, conversations: [chat] }));
  duplicate.conversations.push({ ...duplicate.conversations[0] });
  assert.throws(() => inspectConversationBackup(duplicate, normalizeLibrary(null)), /重复的对话编号/u);
});
