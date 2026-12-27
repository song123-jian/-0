const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { readConversationJson } = require('./conversation-json.cjs');
const { BACKUP_ARCHIVE_FILE } = require('./conversation-backup-archive.cjs');

function createJsonStore(file, initial) {
  let queue = Promise.resolve();
  async function read() {
    try { return JSON.parse(await fs.readFile(file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return structuredClone(initial); throw new Error(`无法读取 ${path.basename(file)}，原文件已保留。`); }
  }
  return {
    read: () => queue.then(read),
    update(change) {
      const operation = queue.then(async () => {
        const next = await change(await read());
        const temporary = `${file}.${crypto.randomUUID()}.tmp`;
        await fs.mkdir(path.dirname(file), { recursive: true });
        try { await fs.writeFile(temporary, JSON.stringify(next), { flag: 'wx' }); await fs.rename(temporary, file); }
        catch (error) { await fs.rm(temporary, { force: true }).catch(() => {}); throw error; }
        return next;
      });
      queue = operation.catch(() => {});
      return operation;
    },
    flush: () => queue,
  };
}

function visualizationBytes(chat) {
  let bytes = 0;
  for (const message of Array.isArray(chat?.messages) ? chat.messages : []) {
    for (const operation of Array.isArray(message?.operations) ? message.operations : []) {
      if ((operation?.name === 'visualize_render' || operation?.name === 'takeover_visualize_render')
        && typeof operation.visualization?.html === 'string') {
        bytes += Buffer.byteLength(JSON.stringify(operation.visualization));
      }
    }
  }
  return bytes;
}

async function storageUsage(root, options = {}) {
  const primaryRoot = path.resolve(root);
  const conversationRoot = path.resolve(options.conversationDirectory || primaryRoot);
  const conversationFiles = new Set([
    path.join(conversationRoot, 'conversations.json'),
    path.join(conversationRoot, 'conversations.json.gz'),
    path.join(conversationRoot, 'conversation.json'),
  ]);
  const sizes = { chats: 0, agents: 0, archived: 0, worktrees: 0, visualizations: 0, other: 0 };
  const chatDetails = { unclassified: 0, envelope: 0 };
  const warnings = options.worktreeUsageIncomplete ? ['部分已登记工作树不可访问，未计入占用。'] : [];
  const visited = new Set();
  const storageKey = (value) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
  const conversationKeys = new Set([...conversationFiles].map(storageKey));
  const insideApplication = (value) => {
    const relative = path.relative(primaryRoot, value);
    return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
  };
  const application = { kind: 'application', path: primaryRoot, bytes: 0, files: 0 };
  const folders = [application];
  const chatFolder = insideApplication(conversationRoot) ? application : { kind: 'conversations', path: conversationRoot, bytes: 0, files: 0 };
  if (chatFolder !== application) folders.push(chatFolder);
  const worktreePaths = options.worktreePaths || [];
  const registeredTrees = new Set(worktreePaths.map(storageKey));
  const externalRoots = new Map();
  let compressedAllocation = false;
  let entries = 0;
  const deadline = Date.now() + 15_000;
  async function visit(target, category = 'other', depth = 0, folder = application) {
    const visitKey = storageKey(target);
    if (registeredTrees.has(visitKey)) category = 'worktrees';
    if (visited.has(visitKey)) return;
    visited.add(visitKey);
    if (++entries > 150_000 || depth > 80 || Date.now() > deadline) { warnings.push('文件较多，当前仅显示已扫描的占用；请稍后刷新。'); return; }
    let stat;
    try { stat = await fs.lstat(target); }
    catch (error) { if (error.code !== 'ENOENT') warnings.push(`无法读取 ${path.basename(target)}。`); return; }
    if (stat.isSymbolicLink()) { warnings.push('已跳过符号链接指向的外部数据。'); return; }
    if (stat.isDirectory()) {
      let children;
      try { children = await fs.readdir(target); } catch { warnings.push(`无法扫描 ${path.basename(target)}。`); return; }
      for (const name of children) {
        const nextCategory = depth === 0 && folder === application
          ? (name === 'worktrees' ? 'worktrees' : name === 'agent-runs.json' ? 'agents'
            : [BACKUP_ARCHIVE_FILE, BACKUP_ARCHIVE_FILE + '-journal', BACKUP_ARCHIVE_FILE + '-wal', BACKUP_ARCHIVE_FILE + '-shm'].includes(name) ? 'archived' : 'other')
          : category;
        await visit(path.join(target, name), nextCategory, depth + 1, folder);
        if (entries > 150_000 || Date.now() > deadline) break;
      }
    } else if (stat.isFile()) {
      let fileBytes = stat.size;
      const isChatFile = conversationKeys.has(visitKey);
      if (isChatFile) {
        try {
          const compressed = visitKey.endsWith('.gz');
          // For gzip files, preserve the physical byte total while allocating it by logical content.
          let assigned = 0, logicalBytes = 0;
          const categories = { chats: 0, archived: 0 };
          const data = await readConversationJson(target, { compressed,
            onBytes(chunk) { logicalBytes += chunk.length; },
            onConversation(chat) {
              const serializedBytes = Buffer.byteLength(JSON.stringify(chat));
              const chartBytes = visualizationBytes(chat);
              categories[chat?.archivedAt ? 'archived' : 'chats'] += serializedBytes - chartBytes;
              assigned += serializedBytes;
            },
          });
          if (!Array.isArray(data.conversations)) throw new Error('Invalid library');
          const logicalTotal = Math.max(logicalBytes, assigned, 1);
          const physicalAssigned = compressed
            ? Math.min(fileBytes, Math.round(fileBytes * assigned / logicalTotal))
            : Math.min(fileBytes, assigned);
          const allocate = (bytes) => assigned ? Math.round(physicalAssigned * bytes / assigned) : 0;
          const chatBytes = allocate(categories.chats);
          const withoutVisualizations = allocate(categories.chats + categories.archived);
          const envelopeBytes = fileBytes - physicalAssigned;
          sizes.chats += chatBytes;
          sizes.archived += withoutVisualizations - chatBytes;
          sizes.visualizations += physicalAssigned - withoutVisualizations;
          sizes.other += envelopeBytes;
          chatDetails.envelope += envelopeBytes;
          if (compressed) compressedAllocation = true;
        } catch {
          sizes.other += stat.size;
          chatDetails.unclassified += stat.size;
          warnings.push('对话文件无法分类，已计入其他；原文件未改动。');
        }
      } else sizes[category] += fileBytes;
      const countedFolder = isChatFile ? chatFolder : folder;
      countedFolder.bytes += fileBytes;
      countedFolder.files++;
    }
  }
  await visit(primaryRoot);
  for (const worktree of worktreePaths) {
    if (insideApplication(worktree)) continue;
    const directory = path.dirname(worktree);
    const key = storageKey(directory);
    if (!externalRoots.has(key)) {
      const folder = { kind: 'worktrees', path: directory, bytes: 0, files: 0 };
      externalRoots.set(key, folder);
      folders.push(folder);
    }
    await visit(worktree, 'worktrees', 0, externalRoots.get(key));
  }
  // Only known chat files belong to the application in a user-selected directory.
  for (const file of conversationFiles) await visit(file, 'other', 0, chatFolder);
  return { root: primaryRoot, conversationRoot, compressedAllocation, sizes, folders,
    chatDetails: { chats: sizes.chats, agents: sizes.agents, archived: sizes.archived, ...chatDetails }, total: Object.values(sizes).reduce((sum, value) => sum + value, 0), complete: warnings.length === 0,
    warnings: [...new Set(warnings)], scannedAt: new Date().toISOString() };
}

module.exports = { createJsonStore, storageUsage };
