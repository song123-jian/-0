const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { normalizeLibrary } = require('./conversations.cjs');

const MAX_FILES = 500;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const idFor = (value) => 'claude_' + crypto.createHash('sha256').update(value).digest('hex').slice(0, 32);

function messageText(content) {
  if (typeof content === 'string') return content.trim().slice(0, 100_000);
  if (!Array.isArray(content)) return '';
  return content.filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text.trim()).filter(Boolean).join('\n\n').slice(0, 100_000);
}

function parseClaudeSession(contents, sourceKey, fallbackTime = new Date().toISOString()) {
  const messages = new Map();
  let sessionKey = '';
  let skipped = 0;
  for (const [index, line] of contents.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    let record;
    try { record = JSON.parse(line); } catch { skipped++; continue; }
    if (!sessionKey && typeof record?.sessionId === 'string' && /^[\w-]{1,100}$/.test(record.sessionId)) sessionKey = record.sessionId;
    const role = record?.type;
    if (!['user', 'assistant'].includes(role) || record?.isSidechain === true || record?.message?.role !== role) { skipped++; continue; }
    const content = messageText(record.message.content);
    if (!content) { skipped++; continue; }
    const sourceMessageId = typeof record.message.id === 'string' && record.message.id.length <= 100
      ? record.message.id : typeof record.uuid === 'string' && record.uuid.length <= 100 ? record.uuid : String(index);
    const id = idFor((sessionKey || sourceKey) + ':' + sourceMessageId);
    const createdAt = Number.isFinite(Date.parse(record.timestamp)) ? new Date(record.timestamp).toISOString() : fallbackTime;
    const previous = messages.get(id);
    if (!previous || content.length > previous.content.length) messages.set(id, { id, role, content, createdAt });
  }
  if (!messages.size) return { chat: null, skipped };
  const ordered = [...messages.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const firstUser = ordered.find((message) => message.role === 'user');
  const title = String(firstUser?.content.split(/\r?\n/)[0] || '导入的聊天').replace(/\s+/g, ' ').slice(0, 86);
  return { chat: { id: idFor(sessionKey || sourceKey), title: `[Claude] ${title}`, createdAt: ordered[0].createdAt,
    updatedAt: ordered.at(-1).createdAt, mode: 'answer', draft: '', messages: ordered }, skipped };
}

async function scanClaudeDirectory(directory) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw Error('请选择 Claude Code 历史目录。');
  const root = await fs.realpath(directory);
  if (!(await fs.stat(root)).isDirectory()) throw Error('所选路径不是目录。');
  const files = [];
  async function visit(current, depth) {
    if (depth > 5) return;
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) await visit(target, depth + 1);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.jsonl')) {
        files.push(target);
        if (files.length > MAX_FILES) throw Error(`历史文件超过 ${MAX_FILES} 个，请选择更小的目录。`);
      }
    }
  }
  await visit(root, 0);
  files.sort();
  let totalBytes = 0, skippedFiles = 0, skippedRecords = 0;
  const chats = [];
  for (const file of files) {
    const stat = await fs.stat(file);
    if (stat.size > MAX_FILE_BYTES) { skippedFiles++; continue; }
    totalBytes += stat.size;
    if (totalBytes > MAX_TOTAL_BYTES) throw Error('选中目录超过 100 MB 导入上限，请选择更小的目录。');
    const sourceKey = path.normalize(file).toLowerCase();
    const result = parseClaudeSession(await fs.readFile(file, 'utf8'), sourceKey, stat.mtime.toISOString());
    skippedRecords += result.skipped;
    if (result.chat) chats.push(result.chat); else skippedFiles++;
  }
  return { directory: root, files: files.length, skippedFiles, skippedRecords, chats,
    messages: chats.reduce((sum, chat) => sum + chat.messages.length, 0), titles: chats.slice(0, 5).map((chat) => chat.title) };
}

function mergeImportedChats(library, imported) {
  const existing = normalizeLibrary(library);
  const byId = new Map(existing.conversations.map((chat) => [chat.id, chat]));
  const addedChats = [];
  let added = 0, updated = 0;
  for (const chat of imported) {
    const previous = byId.get(chat.id);
    if (!previous) { byId.set(chat.id, chat); addedChats.push(chat); added++; continue; }
    const positions = new Map(previous.messages.map((message, index) => [message.id, index]));
    const messages = [...previous.messages];
    let changed = false;
    for (const message of chat.messages) {
      const index = positions.get(message.id);
      if (index === undefined) { positions.set(message.id, messages.length); messages.push(message); changed = true; }
      else if (message.content.length > messages[index].content.length && message.content.startsWith(messages[index].content)) {
        messages[index] = { ...messages[index], content: message.content }; changed = true;
      }
    }
    if (changed) {
      const merged = { ...previous, messages: messages.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || ''))),
        updatedAt: [previous.updatedAt, chat.updatedAt].sort().at(-1) };
      byId.set(chat.id, merged);
      updated++;
    }
  }
  const conversations = [...addedChats, ...existing.conversations.map((chat) => byId.get(chat.id))];
  return { library: normalizeLibrary({ ...existing, conversations }), added, updated, skipped: imported.length - added - updated };
}

module.exports = { messageText, parseClaudeSession, scanClaudeDirectory, mergeImportedChats };
