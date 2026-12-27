import { recentTaskRows, recentTaskState } from './recent-tasks.js';

export function workspaceWebAddress(value) {
  const text = String(value || '').trim();
  if (!text || /\s/.test(text)) return null;
  const explicit = /^https?:\/\//i.test(text);
  if (!explicit && !/^(?:localhost|(?:[\p{L}\d](?:[\p{L}\d-]*[\p{L}\d])?\.)+[\p{L}\d-]{2,})(?::\d+)?(?:[/?#]|$)/u.test(text)) return null;
  try {
    const url = new URL(explicit ? text : `https://${text}`);
    return ['http:', 'https:'].includes(url.protocol) && url.hostname && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function workspaceHomeTasks(conversations = [], projects = [], activeProjectId = '', requests = []) {
  const rows = recentTaskRows(conversations, { projects, activeProjectId, requests,
    archived: false, scope: 'current', state: 'all', pattern: '' });
  const priority = { attention: 0, running: 1, recoverable: 2, queued: 3, draft: 4, replied: 5 };
  return {
    continuing: rows.filter(({ chat, status }) => status.id !== 'replied'
      && (status.id !== 'draft' || chat.draft?.trim() || chat.messages?.length))
      .sort((a, b) => priority[a.status.id] - priority[b.status.id]).slice(0, 4),
    results: rows.filter(row => row.hasResult).slice(0, 3),
  };
}

export function workspaceTaskProgress(chat, request) {
  if (!chat?.messages?.length) return null;
  const answer = chat.messages.findLast(message => message.role === 'assistant' && !message.contextAction);
  const status = recentTaskState(chat, request);
  const operations = (answer?.operations || []).slice(-3).map(operation => ({
    id: operation.id, label: operation.label || operation.name || '工具操作', status: operation.status,
  }));
  return { chatId: chat.id, title: chat.title || '未命名任务', status, operations,
    summary: answer?.error || (answer?.approval ? '此任务需要你批准下一步操作。'
      : answer?.inputQuestion ? '此任务有待回答的问题。' : String(answer?.content || '').slice(-600))
      || (request ? '任务正在准备，进展会在这里同步。' : '打开原对话查看任务上下文。'),
    decision: Boolean(answer?.approval || answer?.inputQuestion), error: Boolean(answer?.error),
  };
}
