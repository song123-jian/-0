import { MAX_QUEUED_MESSAGES } from './conversation-workflow.js';
import chatContinuation from '../../electron/chat-continuation.cjs';
import conversationGoals from '../../electron/conversation-goals.cjs';

export const { continuationSource } = chatContinuation;

const LABELS = {
  submitting: '运行中补充 · 正在发送',
  queued: '运行中补充 · 等待模型接收',
  accepted: '运行中补充 · 模型已接收',
  expired: '运行中补充 · 本次未采用',
  failed: '运行中补充 · 未发送',
};

export function insertSteeringMessage(messages, { requestId, steeringId, text, followUp }) {
  if (messages.some(item => item.steering?.id === steeringId)) return messages;
  const index = messages.findIndex(item => item.id === requestId && item.role === 'assistant');
  if (index < 0) throw Error('当前任务消息已变化，引导未发送。');
  const { images, attachments, fileContext, fileContextMeta, attachmentOrder, scopeProjectId, workspaceRoot, mode, modelMode, model, reasoningEffort, executionEnabled } = followUp || {};
  const entry = { id: steeringId, role: 'user', createdAt: followUp?.createdAt || new Date().toISOString(), content: text,
    ...(images?.length ? { images } : {}), ...(attachments?.length ? { attachments } : {}), ...(fileContext ? { fileContext } : {}),
    ...(fileContext && fileContextMeta ? { fileContextMeta } : {}),
    ...(attachmentOrder ? { attachmentOrder } : {}),
    ...(followUp ? { mode, modelMode, model, reasoningEffort, executionEnabled } : {}),
    steering: { id: steeringId, requestId, status: 'submitting', ...(followUp ? { scopeProjectId, workspaceRoot } : {}) } };
  // Keep the continuing answer below the user's supplements without changing its identity.
  return [...messages.slice(0, index), entry, ...messages.slice(index)];
}

export function updateSteeringStatus(messages, requestId, steeringId, status) {
  if (!Object.hasOwn(LABELS, status)) return messages;
  return messages.map(item => {
    const current = item.steering;
    if (current?.requestId !== requestId || current.id !== steeringId) return item;
    // Receipt events and the IPC reply may arrive in either order.
    if (['accepted', 'expired', 'failed'].includes(current.status) || current.status === 'queued' && status === 'submitting') return item;
    return { ...item, steering: { ...current, status } };
  });
}

export function settleSteeringMessages(messages, requestId) {
  return messages.map(item => item.steering?.requestId === requestId && ['submitting', 'queued'].includes(item.steering.status)
    ? { ...item, steering: { ...item.steering, status: 'expired' } } : item);
}

export function settleSteeringChat(chat, requestId, followUps, runNext) {
  const queuedMessages = [...(chat.queuedMessages || [])];
  const queuedIds = new Set(queuedMessages.map(item => item.id));
  const moved = new Set();
  for (const item of followUps) {
    const message = chat.messages.find(entry => entry.steering?.id === item.id && entry.steering.requestId === requestId);
    if (!message || ['accepted', 'failed'].includes(message.steering.status)) continue;
    if (!queuedIds.has(item.id)) {
      if (queuedMessages.length >= MAX_QUEUED_MESSAGES) continue;
      queuedMessages.push(item);
      queuedIds.add(item.id);
    }
    moved.add(item.id);
  }
  const messages = settleSteeringMessages(chat.messages.filter(item => !moved.has(item.steering?.id)), requestId);
  return moved.size ? { messages, queuedMessages, queuePaused: Boolean(chat.queuePaused || !runNext) } : { messages, queuedMessages };
}

export function steeringLabel(message, entry) {
  if (message.steering?.status === 'queued') {
    if (entry?.deferred) return '本轮未能接收 · 将转入待发送队列';
    if (entry?.dispatching) return '运行中补充 · 正在提交给模型';
  }
  return LABELS[message.steering?.status] || '';
}

export function includesModelHistory(message) {
  return !message.contextAction && !message.resumeCommand && (!message.steering || message.steering.status === 'accepted');
}

// Only the interrupted answer belonging to this saved goal may reuse its durable checkpoint.
export function goalResumeMessageId(chat, goal) {
  if (typeof goal !== 'string' || !goal.trim() || chat?.goal !== goal
    || !['paused', 'blocked'].includes(chat.goalRun?.status)) return undefined;
  const answerId = chat.messages?.at(-1)?.id;
  if (typeof answerId !== 'string' || !answerId || (chat.goalRun.messageId && chat.goalRun.messageId !== answerId)) return undefined;
  const continuation = continuationSource('', chat.messages, answerId);
  if (!conversationGoals.matchesGoalPrompt(continuation?.task, goal)) return undefined;
  return continuation.interrupted.id;
}
