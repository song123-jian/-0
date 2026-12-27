import { MAX_QUEUED_MESSAGES } from './conversation-workflow.js';
import chatContinuation from '../../electron/chat-continuation.cjs';
import conversationGoals from '../../electron/conversation-goals.cjs';
import steeringPlan from '../../electron/steering-plan.cjs';

const { normalizeSteeringPlanReceipt } = steeringPlan;

export const { continuationSource, isContinuationCommand } = chatContinuation;

const LABELS = {
  submitting: '运行中补充 · 正在保存',
  queued: '补充已保存 · 等待提交给模型',
  deferred: '本轮未发送 · 将保留在待发送队列',
  accepted: '运行中补充 · 模型已接收',
  dispatching: '运行中补充 · 正在提交给模型',
  unknown: '送达未确认 · 已保留记录，不会自动重发',
  expired: '运行中补充 · 本次未采用',
  failed: '运行中补充 · 未发送',
  rejected: '模型服务拒绝接收 · 已保留记录',
};

export function captureTranscriptAnchor(message) {
  return { requestId: message.id, contentOffset: message.content?.length || 0,
    operationCount: message.operations?.length || 0 };
}

// Only the view interleaves these messages. Model history and checkpoint ownership stay unchanged.
export function transcriptMessageGroups(messages) {
  const owners = new Map(messages.filter(item => item.role === 'assistant').map(item => [item.id, []]));
  const groups = [];
  messages.forEach((message, index) => {
    const entries = message.role === 'user' && owners.get(message.timelineAnchor?.requestId);
    if (entries) entries.push({ message, index });
    else groups.push({ message, index, inline: owners.get(message.id) });
  });
  return groups;
}

// A discarded draft must not move a supplement into the replacement text or tools.
export function rebaseTranscriptAnchors(previous, next, requestId) {
  const before = previous.find(message => message.id === requestId);
  const after = next.find(message => message.id === requestId);
  if (!before || !after || before === after || !next.some(message => message.timelineAnchor?.requestId === requestId)) return next;
  const left = before.content || '', right = after.content || '';
  let common = left.length;
  if (!right.startsWith(left)) {
    common = 0;
    while (common < left.length && common < right.length && left[common] === right[common]) common++;
  }
  const retained = new Set(after.operations?.map(operation => operation.id));
  return next.map(message => {
    const anchor = message.timelineAnchor;
    if (anchor?.requestId !== requestId) return message;
    const contentOffset = Math.min(anchor.contentOffset, common);
    const operationCount = before.operations?.slice(0, anchor.operationCount).filter(operation => retained.has(operation.id)).length || 0;
    return contentOffset === anchor.contentOffset && operationCount === anchor.operationCount ? message
      : { ...message, timelineAnchor: { ...anchor, contentOffset, operationCount } };
  });
}

export function insertSteeringMessage(messages, { requestId, steeringId, text, followUp }) {
  if (messages.some(item => item.steering?.id === steeringId)) return messages;
  const index = messages.findIndex(item => item.id === requestId && item.role === 'assistant');
  if (index < 0) throw Error('当前任务消息已变化，引导未发送。');
  const { images, attachments, fileContext, fileContextMeta, attachmentOrder, scopeProjectId, workspaceRoot, mode, modelMode, model, reasoningEffort, executionEnabled } = followUp || {};
  const entry = { id: steeringId, role: 'user', createdAt: followUp?.createdAt || new Date().toISOString(), content: text,
    timelineAnchor: captureTranscriptAnchor(messages[index]),
    ...(images?.length ? { images } : {}), ...(attachments?.length ? { attachments } : {}), ...(fileContext ? { fileContext } : {}),
    ...(fileContext && fileContextMeta ? { fileContextMeta } : {}),
    ...(attachmentOrder ? { attachmentOrder } : {}),
    ...(followUp ? { mode, modelMode, model, reasoningEffort, executionEnabled } : {}),
    steering: { id: steeringId, requestId, status: 'submitting', ...(followUp ? { scopeProjectId, workspaceRoot } : {}) } };
  // Keep the continuing answer below the user's supplements without changing its identity.
  return [...messages.slice(0, index), entry, ...messages.slice(index)];
}

export function updateSteeringStatus(messages, requestId, steeringId, status, plan) {
  if (!Object.hasOwn(LABELS, status)) return messages;
  return messages.map(item => {
    const current = item.steering;
    if (current?.requestId !== requestId || current.id !== steeringId) return item;
    // Receipt events and the IPC reply may arrive in either order.
    if (['accepted', 'expired', 'failed', 'rejected', 'unknown'].includes(current.status)
      || current.status === 'dispatching' && ['submitting', 'queued'].includes(status)
      || current.status === 'deferred' && ['submitting', 'queued', 'dispatching'].includes(status)
      || current.status === 'queued' && status === 'submitting') return item;
    const receipt = status === 'accepted' && normalizeSteeringPlanReceipt(plan);
    return { ...item, steering: { ...current, status, ...(receipt?.status === 'pending' && { plan: receipt }) } };
  });
}

export function applySteeringPlanOperation(messages, requestId, operation, { resumed = false } = {}) {
  if (operation?.name !== 'update_plan' || operation.status !== 'succeeded' || !operation.steeringPlanReceipts?.length) return messages;
  const receipts = new Map(operation.steeringPlanReceipts.map(receipt => [receipt.id, receipt]));
  return messages.map(message => {
    const entry = message.steering;
    if (entry?.requestId !== requestId || entry.status !== 'accepted'
      || !(entry.plan?.status === 'pending' || resumed && entry.plan?.status === 'unconfirmed')) return message;
    const receipt = normalizeSteeringPlanReceipt(receipts.get(entry.id));
    if (!receipt || receipt.taskId !== entry.plan.taskId || receipt.taskId !== operation.taskId
      || receipt.revision !== operation.planRevision || receipt.revision < entry.plan.revision) return message;
    if (!(receipt.status === 'unchanged' || receipt.status === 'applied' && receipt.revision > entry.plan.revision
      && operation.plan?.some(step => step.text === receipt.step))) return message;
    return { ...message, steering: { ...entry, plan: receipt } };
  });
}

export function settleSteeringMessages(messages, requestId) {
  return messages.map(item => {
    const entry = item.steering;
    if (entry?.requestId !== requestId) return item;
    if (entry.status === 'accepted' && entry.plan?.status === 'pending') {
      return { ...item, steering: { ...entry, plan: { ...entry.plan, status: 'unconfirmed' } } };
    }
    return ['submitting', 'queued', 'dispatching'].includes(entry.status)
      ? { ...item, steering: { ...entry, status: entry.status === 'dispatching' ? 'unknown' : 'expired' } } : item;
  });
}

export function settleSteeringChat(chat, requestId, followUps, runNext) {
  const queuedMessages = [...(chat.queuedMessages || [])];
  const queuedIds = new Set(queuedMessages.map(item => item.id));
  const moved = new Set();
  for (const item of followUps) {
    const message = chat.messages.find(entry => entry.steering?.id === item.id && entry.steering.requestId === requestId);
    if (!message || ['accepted', 'failed', 'rejected', 'unknown'].includes(message.steering.status)) continue;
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

export function steeringLabel(message) {
  return LABELS[message.steering?.status] || '';
}

export function steeringPlanLabel({ steering }) {
  const plan = steering?.plan;
  if (steering?.status !== 'accepted' || !plan) return '';
  if (plan.status === 'applied') return '已纳入计划 · 第 ' + plan.revision + ' 版';
  if (plan.status === 'unchanged') return '已核对 · 无需修改计划';
  if (plan.status === 'pending') return '等待计划更新';
  return '未确认纳入计划';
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
