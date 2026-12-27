'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setImmediate: yieldToMain } = require('node:timers/promises');
const { normalizeLibrary } = require('./conversations.cjs');
const { readConversationJson } = require('./conversation-json.cjs');
const { MAX_BACKUP_BYTES, MAX_BACKUP_RECORD_BYTES, MAX_CONVERSATIONS, backupConversation, validateBackupConversation, validateBackupEnvelope,
  prepareImportedConversation } = require('./conversation-backup.cjs');

const BACKUP_ARCHIVE_FILE = 'chat-backup-archives.sqlite';
const STREAM_BACKUP_BYTES = 32 * 1024 ** 2;
// Restoring moves selected chats into the editable library, which still travels through IPC.
const INLINE_RESTORE_BYTES = 64 * 1024 ** 2;

async function scanBackup(file, existingIds, { onAddition, stamp = new Date().toISOString() } = {}) {
  const hash = createHash('sha256');
  let bytes = 0, messageCount = 0, conversationCount = 0, importableCount = 0;
  const rawIds = new Set(), normalizedIds = new Set();
  const data = await readConversationJson(file, {
    maxBytes: MAX_BACKUP_BYTES,
    maxRecordBytes: MAX_BACKUP_RECORD_BYTES,
    maxMetadataBytes: 1024 ** 2,
    onBytes(chunk) { bytes += chunk.length; hash.update(chunk); },
    onConversation(source) {
      validateBackupConversation(source, rawIds);
      const { conversations } = normalizeLibrary({ version: 2, conversations: [source] }, stamp);
      for (const chat of conversations) {
        if (normalizedIds.has(chat.id)) throw new Error('备份中包含重复的对话编号，未导入任何记录。');
        normalizedIds.add(chat.id);
        conversationCount++;
        messageCount += chat.messages.length;
        if (existingIds.has(chat.id)) continue;
        importableCount++;
        if (onAddition) onAddition(prepareImportedConversation(chat, stamp));
      }
    },
  });
  validateBackupEnvelope(data);
  return { bytes, digest: hash.digest('hex'), conversationCount, messageCount, importableCount,
    duplicateCount: conversationCount - importableCount };
}

function createBackupArchives(directory) {
  const file = path.join(directory, BACKUP_ARCHIVE_FILE);
  async function open(write = false) {
    if (!write) {
      try { await fs.access(file); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    }
    // Load only when the separately stored archive is first used.
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(file, { readOnly: !write });
    try {
      db.exec('PRAGMA busy_timeout=3000');
      if (write) db.exec(`PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS chats (
          id TEXT PRIMARY KEY, summary TEXT NOT NULL, body TEXT NOT NULL, bytes INTEGER NOT NULL, message_count INTEGER NOT NULL
        )`);
      return db;
    } catch (error) { db.close(); throw error; }
  }

  async function use(write, empty, run) {
    const db = await open(write);
    if (!db) return empty;
    try { return await run(db); }
    finally { db.close(); }
  }

  const idSet = ids => new Set(ids);
  function readSummaries(db, excluded, onShadow) {
    const entries = [];
    for (const row of db.prepare('SELECT id, summary FROM chats ORDER BY rowid').iterate()) {
      if (excluded.has(row.id)) onShadow?.(row.id);
      else entries.push(JSON.parse(row.summary));
    }
    return entries;
  }
  const list = (existingIds, onShadow) => use(false, [], db => readSummaries(db, idSet(existingIds), onShadow));

  return {
    list,
    async search(query, signal) {
      return use(false, [], async db => {
        const matches = [];
        for (const row of db.prepare('SELECT id, body FROM chats ORDER BY rowid').iterate()) {
          if (signal.aborted) return [];
          const chat = JSON.parse(row.body);
          if (chat.title.toLowerCase().includes(query) || chat.messages.some(message => message.content.toLowerCase().includes(query))) matches.push(row.id);
          await yieldToMain();
        }
        return matches;
      });
    },
    async preview(file, existingIds) {
      const present = new Set(existingIds);
      for (const chat of await list(present)) present.add(chat.id);
      return scanBackup(file, present);
    },
    async import(file, expected, existingIds) {
      const inline = new Set(existingIds);
      const present = new Set(inline);
      return use(true, null, async db => {
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const { id } of db.prepare('SELECT id FROM chats').iterate()) present.add(id);
          const insert = db.prepare('INSERT INTO chats(id, summary, body, bytes, message_count) VALUES(?, ?, ?, ?, ?)');
          const scanned = await scanBackup(file, present, { onAddition(chat) {
            const { id, title, createdAt, updatedAt, archivedAt, mode, messages } = chat;
            const summary = { id, title, createdAt, updatedAt, archivedAt, mode, draft: '', messages: [],
              backupImported: true, backupArchive: true, archivedMessageCount: messages.length };
            const body = JSON.stringify(chat);
            const bytes = Buffer.byteLength(body);
            if (bytes > MAX_BACKUP_RECORD_BYTES) throw new Error('备份中的单个对话超过 128 MiB，未导入任何记录。');
            insert.run(id, JSON.stringify(summary), body, bytes, messages.length);
          } });
          if (scanned.digest !== expected.digest || scanned.bytes !== expected.bytes) {
            throw new Error('预览后备份文件发生变化，未导入任何记录。请重新选择文件。');
          }
          const archiveEntries = readSummaries(db, inline);
          db.exec('COMMIT');
          return { added: scanned.importableCount, skipped: scanned.duplicateCount, archiveEntries };
        } catch (error) { if (db.isTransaction) db.exec('ROLLBACK'); throw error; }
      });
    },
    async read(id, { preview = false } = {}) {
      return use(false, null, db => {
        const row = db.prepare('SELECT bytes FROM chats WHERE id=?').get(id);
        if (!row) return null;
        if (row.bytes > INLINE_RESTORE_BYTES) throw new Error(preview
          ? '此对话过大，无法在工作台预览。完整正文可随备份导出。'
          : '此对话过大，无法一次恢复到可编辑聊天。完整正文仍保留在归档。');
        const chat = JSON.parse(db.prepare('SELECT body FROM chats WHERE id=?').get(id).body);
        if (!preview) return chat;
        return { id, messages: chat.messages.slice(0, 50).map(({ id, role, content }) => ({ id, role,
          content: content.slice(0, 2048), truncated: content.length > 2048 })), hasMoreMessages: chat.messages.length > 50 };
      });
    },
    async readForRestore(ids, inlineChats = []) {
      if (!ids.length) return [];
      return use(false, [], db => {
        let total = 0;
        for (const chat of inlineChats) {
          total += Buffer.byteLength(JSON.stringify(chat));
          if (total >= INLINE_RESTORE_BYTES) throw new Error('可编辑聊天的正文已达 64 MiB，大备份聊天仍可在归档中查看或导出。');
        }
        const bytes = db.prepare('SELECT bytes FROM chats WHERE id=?');
        const records = db.prepare('SELECT body FROM chats WHERE id=?');
        for (const id of ids) {
          const info = bytes.get(id);
          if (!info) throw new Error('归档聊天已变化，请刷新后重试。');
          total += info.bytes;
          if (total > INLINE_RESTORE_BYTES) throw new Error('恢复后可编辑聊天的正文将超过 64 MiB，请减少本次恢复的对话数量。');
        }
        return ids.map(id => JSON.parse(records.get(id).body));
      });
    },
    async remove(ids, { allowMissing = false } = {}) {
      if (!ids.length) return 0;
      try { await fs.access(file); }
      catch (error) { if (allowMissing && error.code === 'ENOENT') return 0; throw error; }
      return use(true, 0, db => {
        const remove = db.prepare('DELETE FROM chats WHERE id=?');
        db.exec('BEGIN IMMEDIATE');
        try {
          const deleted = ids.reduce((count, id) => count + Number(remove.run(id).changes), 0);
          if (!allowMissing && deleted !== ids.length) throw new Error('归档聊天已变化，请刷新后重试。');
          db.exec('COMMIT');
          return deleted;
        } catch (error) { if (db.isTransaction) db.exec('ROLLBACK'); throw error; }
      });
    },
    async *export(existingIds, totals) {
      const db = await open();
      if (!db) return;
      try {
        const excluded = idSet(existingIds);
        for (const row of db.prepare('SELECT id, body, message_count FROM chats ORDER BY rowid').iterate()) {
          if (excluded.has(row.id)) continue;
          if (totals.conversations >= MAX_CONVERSATIONS) throw new Error(`备份超过 ${MAX_CONVERSATIONS} 个对话的上限。`);
          totals.conversations++;
          totals.messages += row.message_count;
          yield backupConversation(JSON.parse(row.body));
        }
      } finally { db.close(); }
    },
  };
}

module.exports = { BACKUP_ARCHIVE_FILE, STREAM_BACKUP_BYTES, createBackupArchives };
