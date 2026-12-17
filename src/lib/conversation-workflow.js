import chatContinuation from '../../electron/chat-continuation.cjs';
export const { findPlanProposal, resolvePlanTurn } = chatContinuation;

export const MAX_QUEUED_MESSAGES = 20;

export function queueText(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 64000 || value.includes('\0')) throw Error('请输入64000字符以内的有效消息。');
  return value.trim();
}

function queuedContent(text, materials) {
  return (materials.images?.length || materials.attachments?.length || materials.fileContext)
    && typeof text === 'string' && !text.trim() && !text.includes('\0') ? '' : queueText(text);
}

export function createQueuedMessage(text, selection, materials = {}) {
  const { images, attachments, fileContext, fileContextMeta, attachmentOrder } = materials;
  return { id: crypto.randomUUID(), text: queuedContent(text, materials), createdAt: new Date().toISOString(),
    ...(images?.length ? { images } : {}), ...(attachments?.length ? { attachments } : {}), ...(fileContext ? { fileContext } : {}),
    ...(fileContext && fileContextMeta ? { fileContextMeta } : {}),
    ...(attachmentOrder ? { attachmentOrder } : {}),
    mode: selection.mode, modelMode: selection.modelMode, model: selection.model,
    ...(selection.modelSelection && { modelSelection: selection.modelSelection }),
    ...(selection.modelArchitecture && { modelArchitecture: selection.modelArchitecture }),
    reasoningEffort: selection.reasoningEffort, executionEnabled: selection.executionEnabled === true,
    scopeProjectId: selection.scopeProjectId || '', workspaceRoot: selection.workspaceRoot || '' };
}

export function changeQueuedMessages(queue = [], id, action, value) {
  const index = queue.findIndex(item => item.id === id);
  if (index < 0) throw Error('待发送消息已变化，请重新操作。');
  if (action === 'remove') return queue.filter(item => item.id !== id);
  if (action === 'edit') return queue.map(item => item.id === id ? { ...item, text: queuedContent(value, item) } : item);
  if (action !== 'up' && action !== 'down') throw Error('不支持此队列操作。');
  const target = index + (action === 'up' ? -1 : 1);
  if (target < 0 || target >= queue.length) return queue;
  const next = [...queue];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

// Retain each attempt for recovery, but show the same queued input only once.
export function conversationDisplayMessages(messages, queuedMessages = []) {
  if (!messages.some(message => message.queueItemId)) return messages;
  const seen = new Map(queuedMessages.map(item => [item.id, new Set([item.text])]));
  const display = [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === 'user' && message.queueItemId) {
      const previous = seen.get(message.queueItemId) || new Set();
      if (previous.has(message.content)) continue;
      previous.add(message.content);
      seen.set(message.queueItemId, previous);
    }
    display.push(message);
  }
  return display.reverse();
}

export function describePlan(plan, workspaceRoot) {
  const messages = [plan.source, ...plan.supplements];
  const names = messages.flatMap(item => [
    ...(item.attachments || []).map(file => file.name),
    ...(item.images || []).map(file => file.name),
    ...(item.folderAttachments || []).map(folder => folder.name),
    ...(item.fileContext ? [item.fileContextMeta?.name || '附加上下文'] : []),
  ]);
  const outputPattern = /[\p{L}\p{N}_-][\p{L}\p{N}._-]{0,95}\.(?:docx|xlsx|pptx|pdf|csv|txt|md)\b/giu;
  const outputNames = messages.concat(plan.proposal).flatMap(item => Array.from(String(item.content || '').matchAll(outputPattern), match => match[0]));
  const sourceKeys = new Set(names.filter(Boolean).map(name => name.toLowerCase()));
  return {
    workspaceRoot,
    sources: [...new Set(names.filter(Boolean))],
    outputs: [...new Set(outputNames.filter(name => !sourceKeys.has(name.toLowerCase())))].slice(0, 12),
  };
}

export function canImplementPlan(chat, messageId) {
  return Boolean(messageId && findPlanProposal(chat?.messages)?.proposal.id === messageId);
}

export const IMPLEMENT_PLAN_PROMPT = '按上面的计划执行。先核对当前项目、已完成结果和最新文件，保留已有修改；在当前授权范围内实施，完成实际验证后报告结果与未完成项。';
