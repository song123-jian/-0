// Both renderers and the detached-window bridge use the same transcript rules.
function turnStamp(chat) {
  const messages = chat.messages || [];
  return JSON.stringify([chat.id, messages.length, messages.at(-1)?.id]);
}

function turnActions(chat) {
  const messages = chat?.messages || [];
  const index = messages.findLastIndex(message => message.role === 'user' && !message.steering && !message.contextAction);
  const last = messages.findLast(message => !message.contextAction && !message.steering);
  const queueItemId = messages[index]?.queueItemId;
  const awaitingQueue = queueItemId && chat.queuedMessages?.some(item => item.id === queueItemId);
  if (awaitingQueue) return { index };
  return {
    index, editMessageId: messages[index]?.id,
    retryMessageId: index >= 0 && last?.role === 'assistant' && !last.pending && (last.error || last.cancelled) ? last.id : undefined,
  };
}

function assertReplayTarget(chat, action) {
  if (!chat || chat.archivedAt) throw Error('请先恢复已归档的聊天。');
  if (chat.messages.some(message => message.pending || message.approval || message.inputQuestion
    || message.operations?.some(operation => operation.status === 'running'))) throw Error('请等待当前任务结束或停止运行。');
  if (action.stamp !== turnStamp(chat)) throw Error('聊天已变化，请重新打开消息。');
  const { index, editMessageId, retryMessageId } = turnActions(chat);
  if (action.type === 'edit-message') {
    if (!editMessageId || action.messageId !== editMessageId) throw Error('只能编辑最新的用户消息。');
  } else if (action.type === 'retry-message') {
    if (!retryMessageId || action.messageId !== retryMessageId) throw Error('只能重试最新一轮失败或停止的回答。');
  } else throw Error('不支持此消息操作。');
  return index;
}

const FOLDER_REPLAY_MESSAGE = '历史只保留文件夹名称，请在输入框重新添加文件夹后发送原任务。';

function needsFolderReattachment(user, messages = []) {
  return Boolean(user?.folderAttachments?.length || (user?.attachmentClarification === 'reference'
    && messages.find(item => item.id === user.replyTo?.messageId)?.folderAttachments?.length));
}

function prepareTurnReplay(chat, action) {
  const index = assertReplayTarget(chat, action);
  const user = structuredClone(chat.messages[index]);
  if (needsFolderReattachment(user, chat.messages)) throw Error(FOLDER_REPLAY_MESSAGE);
  if (action.type === 'edit-message') {
    user.content = action.text;
    delete user.mode;
    delete user.fileContext;
    delete user.fileContextMeta;
    delete user.contextName;
  }
  if (typeof user.content !== 'string' || user.content.length > 64000 || user.content.includes('\0')
    || (!user.content.trim() && !user.images?.length && !user.attachments?.length && !user.fileContext)) throw Error('请输入64000字符以内的有效消息。');
  user.content = user.content.trim();
  return { messages: chat.messages.slice(0, index), user };
}

function isForkableAnswer(message) {
  return message?.role === 'assistant' && !message.contextAction && !message.pending && !message.approval && !message.inputQuestion
    && !message.error && !message.cancelled && !message.operations?.some(operation => operation.status === 'running');
}

// Copy transcript evidence, not executable state belonging to another chat.
function cloneHistoricalMessages(messages, chatId) {
  const ids = new Map(messages.map((message, index) => [message.id, `${chatId}-m-${index}`]));
  return messages.map((item, index) => {
    const { fileChanges, approval, inputQuestion, pending, phase, resumable, startedAt, elapsedBeforeResume, contextCycle, ...message } = structuredClone(item);
    const id = `${chatId}-m-${index}`;
    if (message.replyTo) {
      const reference = ids.get(message.replyTo.messageId);
      if (reference) message.replyTo.messageId = reference;
      else delete message.replyTo;
    }
    if (message.contextCheckpoint) {
      const throughId = ids.get(message.contextCheckpoint.throughId);
      if (throughId) message.contextCheckpoint.throughId = throughId;
      else delete message.contextCheckpoint;
    }
    if (message.steering) {
      const { status, id: steeringId, requestId } = message.steering;
      message.steering = { id: steeringId, requestId, status: ['submitting', 'queued'].includes(status) ? 'expired' : status };
    }
    for (const operation of message.operations || []) {
      if (operation.status === 'running') operation.status = 'interrupted';
      delete operation.completedEffectKey;
    }
    return { ...message, id, pending: false, ...(pending ? { cancelled: true } : {}) };
  });
}

module.exports = { turnStamp, turnActions, assertReplayTarget, prepareTurnReplay, needsFolderReattachment, FOLDER_REPLAY_MESSAGE, isForkableAnswer, cloneHistoricalMessages };
