import { findChatSearchMatch } from './chat-search.js';
import { hasTaskResultEvidence } from './task-results.js';

export const recentTaskStates = [
  ['all', '全部状态'],
  ['running', '运行中'],
  ['attention', '待处理'],
  ['recoverable', '可继续'],
  ['queued', '排队中'],
  ['replied', '已回复'],
  ['draft', '未发送'],
  ['unread', '未读'],
];

export function recentTaskState(chat, request) {
  const messages = chat.messages || [];
  if (request) {
    const active = messages.findLast(item => item.id === request.requestId && item.role === 'assistant' && item.pending);
    if (active?.approval) return { id: 'attention', label: '等待批准' };
    if (active?.inputQuestion) return { id: 'attention', label: '等待回复' };
    if (request.paused) return { id: 'attention', label: '已暂停' };
    return { id: 'running', label: '运行中' };
  }
  const answer = messages.findLast(item => item.role === 'assistant' && !item.contextAction);
  if (answer?.error) return { id: 'attention', label: '处理失败' };
  if (answer?.cancelled) return { id: 'recoverable', label: '已停止，可继续' };
  if (answer?.resumable || answer?.pending) return { id: 'recoverable', label: '等待继续' };
  if (chat.queuedMessages?.length) {
    return chat.queuePaused ? { id: 'attention', label: '队列已暂停' } : { id: 'queued', label: '排队中' };
  }
  return answer ? { id: 'replied', label: '已回复' } : { id: 'draft', label: '未发送' };
}

export function canManageRecentTask(chat, archived, request) {
  return Boolean(chat.archivedAt) === archived && !request && (archived || !chat.queuedMessages?.length);
}

export function recentTaskRows(conversations, { projects, activeProjectId, requests, archived, scope, state, pattern }) {
  const projectsById = new Map(projects.filter(project => !project.archivedAt).map(project => [project.id, project.name]));
  const requestsByChat = new Map(requests.map(request => [request.conversationId, request]));
  return conversations.flatMap(chat => {
    if (Boolean(chat.archivedAt) !== archived) return [];
    if (chat.projectId && (!projectsById.has(chat.projectId) || (scope !== 'all' && chat.projectId !== activeProjectId))) return [];
    const request = requestsByChat.get(chat.id);
    const status = archived ? null : recentTaskState(chat, request);
    if (status && state === 'unread' && !chat.unreadResult) return [];
    if (status && state !== 'unread' && state !== 'all' && status.id !== state) return [];
    const match = findChatSearchMatch(chat, pattern);
    if (!match) return [];
    return [{ chat, ...match, status, projectName: projectsById.get(chat.projectId) || '普通对话',
      canManage: canManageRecentTask(chat, archived, request),
      hasResult: !archived && !chat.backupImported && hasTaskResultEvidence(chat.messages || []) }];
  }).sort((a, b) => Number(Boolean(b.chat.pinned)) - Number(Boolean(a.chat.pinned))
    || String(b.chat.updatedAt).localeCompare(String(a.chat.updatedAt)));
}

function countStates(chats, requestsByChat) {
  const counts = { running: 0, attention: 0, recoverable: 0, queued: 0 };
  for (const chat of chats) {
    const state = recentTaskState(chat, requestsByChat.get(chat.id));
    if (Object.hasOwn(counts, state.id)) counts[state.id]++;
  }
  return counts;
}

export function taskOverviewStats({ conversations = [], requests = [], scheduledState = {} } = {}) {
  const requestsByChat = new Map(requests.map(request => [request.conversationId, request]));
  const activeChats = conversations.filter(chat => !chat.archivedAt);
  const teamChats = activeChats.filter(chat => chat.teamTask);
  const scheduledTasks = Array.isArray(scheduledState.tasks) ? scheduledState.tasks : [];
  const scheduledRuns = Array.isArray(scheduledState.runs) ? scheduledState.runs : [];
  const enabledTasks = scheduledTasks.filter(task => task.enabled);
  const nextScheduled = enabledTasks.filter(task => Number.isFinite(Date.parse(task.nextRunAt || '')))
    .sort((a, b) => Date.parse(a.nextRunAt) - Date.parse(b.nextRunAt))[0] || null;
  return {
    local: countStates(activeChats, requestsByChat),
    team: { linked: teamChats.length, ...countStates(teamChats, requestsByChat) },
    scheduled: {
      enabled: enabledTasks.length,
      running: scheduledRuns.filter(run => run.status === 'running').length,
      failed: scheduledRuns.filter(run => run.status === 'failed').length,
      nextRunAt: nextScheduled?.nextRunAt || null,
    },
  };
}
