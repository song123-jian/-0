import turns from '../../electron/conversation-turns.cjs';
const { cloneHistoricalMessages, isForkableAnswer } = turns;

export function newChatRecord(projectId = '', mode = 'answer', now = new Date().toISOString()) {
  return { id: crypto.randomUUID(), title: '新对话', projectId, mode, draft: '', pinned: false, unreadResult: false, archivedAt: null, createdAt: now, updatedAt: now, messages: [] };
}

function createFork(source, messages, projectId, now) {
  if (source.teamTask) throw Error('请在原团队聊天中继续任务。');
  const id = crypto.randomUUID();
  return { id, title: `${(source.title || '新对话').slice(0, 95)} · 分支`, projectId, parentId: source.id,
    createdAt: now, updatedAt: now, pinned: false, unreadResult: false, archivedAt: null, draft: '', queuePaused: true,
    mode: source.mode, planMode: source.planMode, modelMode: source.modelMode, model: source.model,
    modelSelection: source.modelSelection, modelArchitecture: source.modelArchitecture,
    modelSelections: source.modelSelections ? { ...source.modelSelections } : undefined, reasoningEffort: source.reasoningEffort,
    messages: cloneHistoricalMessages(messages, id) };
}

export function forkChatRecord(source, projectId = source.projectId || '', now = new Date().toISOString()) {
  return createFork(source, source.messages, projectId, now);
}

export function forkChatAtMessage(source, messageId, projectId = source.projectId || '', now = new Date().toISOString()) {
  const index = source.messages.findIndex(message => message.id === messageId);
  if (index < 0 || !isForkableAnswer(source.messages[index])) throw Error('请选择一条已完成的回答。');
  return createFork(source, source.messages.slice(0, index + 1), projectId, now);
}

export function applyConversationAction(library, action, { runningIds = [], projects = [], activeProjectId = '' } = {}) {
  const source = library?.conversations.find(c => c.id === action.id);
  if (!source) throw Error('聊天已变化，请重新打开菜单。');
  const structural = ['move', 'archive', 'delete'].includes(action.type);
  if (structural && runningIds.includes(source.id)) throw Error('此聊天仍在运行，请先停止对应任务。');
  const now = new Date().toISOString();
  let conversations = library.conversations, created;
  const patch = fields => { conversations = conversations.map(c => c.id === source.id ? { ...c, ...fields, updatedAt: now } : c); };
  if (action.type === 'rename') {
    const title = String(action.value || '').replace(/[\r\n\u0000-\u001f]+/g, ' ').trim().slice(0, 100);
    if (!title) throw Error('请输入聊天名称。'); patch({ title });
  } else if (action.type === 'pin') patch({ pinned: !source.pinned });
  else if (action.type === 'unread') patch({ unreadResult: !source.unreadResult });
  else if (['move', 'fork'].includes(action.type)) {
    const projectId = action.value || '';
    if (projectId && !projects.some(p => p.id === projectId && !p.archivedAt)) throw Error('目标项目不可用。');
    if (action.type === 'move') {
      if (source.teamTask) throw Error('团队聊天保留首次选择的本地项目。');
      if ((source.projectId || '') === projectId) return { library, changed: false };
      patch({ projectId });
    } else { created = forkChatRecord(source, projectId, now); conversations = [created, ...conversations]; }
  } else if (action.type === 'archive') patch({ archivedAt: now });
  else if (action.type === 'restore') patch({ archivedAt: null });
  else if (action.type === 'delete') conversations = conversations.filter(c => c.id !== source.id);
  else throw Error('不支持此聊天操作。');
  let activeId = library.activeId;
  const active = conversations.find(c => c.id === activeId);
  if (activeId && (!active || active.archivedAt || action.type === 'move' && activeId === source.id && action.value !== activeProjectId)) {
    activeId = conversations.find(c => !c.archivedAt && (!c.projectId || c.projectId === activeProjectId))?.id || null;
  }
  if (created && (!created.projectId || created.projectId === activeProjectId)) activeId = created.id;
  return { library: { ...library, activeId, conversations }, created, changed: true };
}

export function mergeConversationAction(current, before, result) {
  if (current === before) return result.library;
  const old = new Map(before.conversations.map(chat => [chat.id, chat]));
  const next = new Map(result.library.conversations.map(chat => [chat.id, chat]));
  const created = result.library.conversations.filter(chat => !old.has(chat.id));
  return { ...current, activeId: current.activeId === before.activeId ? result.library.activeId : current.activeId,
    conversations: [...created, ...current.conversations.filter(chat => !old.has(chat.id) || next.has(chat.id)).map(chat => {
      const previous = old.get(chat.id), updated = next.get(chat.id);
      if (!previous || !updated || previous === updated) return chat;
      const fields = Object.fromEntries(Object.entries(updated).filter(([key, value]) => value !== previous[key]));
      return { ...chat, ...fields };
    })] };
}

const CONVERSATION_TEXT_LIMIT = 4 * 1024 * 1024;
const CONVERSATION_TEXT_TRUNCATION = '\n\n[聊天记录超出4 MiB，后续内容已省略]';

function utf8Prefix(value, maxBytes) {
  let index = 0, bytes = 0;
  while (index < value.length) {
    const point = value.codePointAt(index);
    const size = point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    if (bytes + size > maxBytes) break;
    bytes += size;
    index += point > 0xffff ? 2 : 1;
  }
  return value.slice(0, index);
}

export function conversationText(chat, project, plain = false) {
  const lines = [plain ? chat.title : '# ' + chat.title, '', '项目：' + (project?.name || '未分组'), '聊天标识：' + chat.id,
    ...(chat.parentId ? ['分叉来源：' + chat.parentId] : []), ''];
  for (const m of chat.messages || []) {
    lines.push(plain ? (m.role === 'user' ? '用户' : '助手') + '：' : '## ' + (m.role === 'user' ? '用户' : '助手'), '', m.content || '');
    if (m.attachments?.length) lines.push('', '附件：' + m.attachments.map(a => a.name).join('、'));
    if (m.images?.length) lines.push('', '图片：' + m.images.map(i => i.name).join('、'));
    if (m.operations?.length) lines.push('', '操作记录：', ...m.operations.map(o => '- ' + [o.title || o.name, o.status, o.detail || ''].join(' · ')));
    if (m.error) lines.push('', '错误：' + m.error);
    if (m.cancelled) lines.push('', '此回复已停止。');
    lines.push('');
  }
  const text = lines.join('\n');
  if (new TextEncoder().encode(text).byteLength <= CONVERSATION_TEXT_LIMIT) return text;
  const markerBytes = new TextEncoder().encode(CONVERSATION_TEXT_TRUNCATION).byteLength;
  return utf8Prefix(text, CONVERSATION_TEXT_LIMIT - markerBytes) + CONVERSATION_TEXT_TRUNCATION;
}
