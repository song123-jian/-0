'use strict';

const { normalizeLibrary } = require('./conversations.cjs');

const FORMAT = 'scodex-conversations-backup';
const VERSION = 1;
const MAX_BACKUP_BYTES = 8 * 1024 ** 3;
const MAX_BACKUP_SIZE_LABEL = '8 GiB';
const MAX_CONVERSATIONS = 50_000;
const MAX_BACKUP_RECORD_BYTES = 128 * 1024 ** 2;
const VALID_ID = /^[a-zA-Z0-9_-]{1,100}$/u;
const RESULT_WRITE_TOOLS = new Set(['write_file', 'edit_file', 'artifact_write', 'artifact_patch', 'artifact_image', 'spreadsheet_edit', 'image_edit']);

function requireLibrary(library) {
  if (library?.version !== 2 || !Array.isArray(library.conversations)) throw new Error('聊天快照无效。');
}

function messageCount(conversations) {
  return conversations.reduce((count, chat) => count + chat.messages.length, 0);
}

function buildConversationBackup(library, { createdAt = new Date().toISOString() } = {}) {
  requireLibrary(library);
  if (library.conversations.length > MAX_CONVERSATIONS) throw new Error(`备份超过 ${MAX_CONVERSATIONS} 个对话的上限。`);
  const normalized = normalizeLibrary(library);
  return {
    format: FORMAT,
    version: VERSION,
    createdAt,
    conversations: normalized.conversations.map(backupConversation),
  };
}

function backupConversation(chat) {
  const backup = { ...chat, draft: '' };
  for (const key of ['projectId', 'teamTask', 'parentId', 'queuedMessages', 'queuePaused']) delete backup[key];
  return backup;
}

function validateBackupEnvelope(value) {
  if (value?.format !== FORMAT || value.version !== VERSION || !Array.isArray(value.conversations)) {
    throw new Error('文件不是受支持的 Scodex 聊天备份。');
  }
}

function validateBackupConversation(chat, ids) {
  if (!chat || typeof chat.id !== 'string' || !VALID_ID.test(chat.id) || !Array.isArray(chat.messages)) {
    throw new Error('备份中包含格式无效的对话记录。');
  }
  if (ids.has(chat.id)) throw new Error('备份中包含重复的对话编号，未导入任何记录。');
  if (ids.size >= MAX_CONVERSATIONS) throw new Error(`备份超过 ${MAX_CONVERSATIONS} 个对话的上限。`);
  ids.add(chat.id);
}

function parseConversationBackup(value) {
  validateBackupEnvelope(value);
  const ids = new Set();
  for (const chat of value.conversations) validateBackupConversation(chat, ids);
  return normalizeLibrary({ version: 2, conversations: value.conversations }).conversations;
}

function inspectConversationBackup(value, existingLibrary) {
  const conversations = parseConversationBackup(value);
  requireLibrary(existingLibrary);
  const existingIds = new Set(normalizeLibrary(existingLibrary).conversations.map((chat) => chat.id));
  const importable = conversations.filter((chat) => !existingIds.has(chat.id));
  return {
    conversations,
    conversationCount: conversations.length,
    messageCount: messageCount(conversations),
    importableCount: importable.length,
    duplicateCount: conversations.length - importable.length,
  };
}

function prepareImportedConversation(chat, importedAt) {
  const imported = {
    ...chat,
    draft: '',
    goal: '',
    modelMode: 'main',
    pinned: false,
    unreadResult: false,
    archivedAt: importedAt,
    backupImported: true,
    messages: chat.messages.map((message) => {
      const safe = { ...message };
      for (const key of ['pending', 'cancelled', 'resumable', 'resumeCommand', 'resumeWhileRunning', 'timelineAnchor', 'contextCheckpoint', 'fileChanges']) {
        delete safe[key];
      }
      if (safe.role === 'assistant') safe.resumeDisabled = true;
      if (Array.isArray(safe.operations)) {
        safe.operations = safe.operations.map((operation) => {
          const name = String(operation.name || '').replace(/^(?:subagent\.|takeover_|independent_)+/u, '');
          if (!RESULT_WRITE_TOOLS.has(name)) return operation;
          const copy = { ...operation };
          delete copy.path;
          return copy;
        });
      }
      if (safe.role === 'user' && safe.steering && typeof safe.steering === 'object') {
        safe.steering = { ...safe.steering,
          status: ['accepted', 'failed', 'rejected', 'unknown', 'expired'].includes(safe.steering.status) ? safe.steering.status : 'expired' };
        delete safe.steering.workspaceRoot;
        delete safe.steering.scopeProjectId;
      }
      return safe;
    }),
  };
  for (const key of ['projectId', 'teamTask', 'parentId', 'queuedMessages', 'queuePaused', 'planMode', 'draftOutputKind',
    'summaryPage', 'summaryPageOpen', 'replyTo', 'goalRun', 'executionEnabled', 'model', 'modelSelections', 'modelSelection',
    'modelArchitecture', 'reasoningEffort']) delete imported[key];
  return imported;
}

function mergeConversationBackup(library, incoming, importedAt = new Date().toISOString()) {
  requireLibrary(library);
  if (!Array.isArray(incoming)) throw new Error('聊天备份导入预览已失效，请重新选择文件。');
  const current = normalizeLibrary(library);
  const ids = new Set(current.conversations.map((chat) => chat.id));
  const additions = [];
  for (const chat of incoming) {
    if (!chat || !VALID_ID.test(chat.id || '') || ids.has(chat.id)) continue;
    ids.add(chat.id);
    additions.push(prepareImportedConversation(chat, importedAt));
  }
  const merged = normalizeLibrary({ ...current, conversations: [...current.conversations, ...additions] });
  return { library: merged, added: additions.length, skipped: incoming.length - additions.length };
}

module.exports = { FORMAT, VERSION, MAX_BACKUP_BYTES, MAX_BACKUP_SIZE_LABEL, MAX_BACKUP_RECORD_BYTES, MAX_CONVERSATIONS, buildConversationBackup,
  backupConversation, validateBackupEnvelope, validateBackupConversation, prepareImportedConversation,
  parseConversationBackup, inspectConversationBackup, mergeConversationBackup };
