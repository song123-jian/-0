import { applyReasoningSummary, applyTranscriptOperation, rebaseOperationOffsets, recordMessageOperation, replaceTranscriptDraft, settledTiming } from './message-presentation.js';

export const isChatItemEvent = ({ type }) => type === 'turn/started' || type === 'turn/completed'
  || type === 'turn/textRevised' || type === 'reasoning-summary' || type.startsWith('item/');

// Project ordered live items onto the existing transcript snapshot. History,
// search and continuation keep using the same persisted content and anchors.
export function applyChatItemEvent(message, event) {
  if (!message.pending || message.id !== event.requestId) return message;
  const { type, runId, sequence, item, itemId } = event;
  const prior = message.chatItemState;
  if (type === 'turn/started') {
    return prior ? message : { ...message, chatItemState: { runId, sequence, items: {}, textId: null, resuming: event.resuming === true } };
  }
  if (!prior || prior.runId !== runId || sequence <= prior.sequence) return message;
  if (type === 'turn/completed') return settleChatItemTurn(message, event);
  const chatItemState = { ...prior, sequence };
  const next = { ...message, chatItemState };
  if (type === 'turn/textRevised') return replaceTranscriptDraft(next, event.text);
  if (type === 'reasoning-summary') return applyReasoningSummary(next, event);
  if (type === 'item/started') {
    if (item.type === 'agentMessage') return { ...next, chatItemState: { ...chatItemState, textId: item.id } };
    if (Object.hasOwn(prior.items, item.id)) return message;
    chatItemState.items = { ...prior.items, [item.id]: { type: item.type, offset: message.content.length } };
    return item.operation ? applyTranscriptOperation(next, item.operation) : next;
  }
  if (type === 'item/agentMessage/delta') return prior.textId === itemId ? { ...next, content: message.content + event.delta } : message;
  if (type === 'item/completed') {
    if (item.type === 'agentMessage') return prior.textId === item.id ? { ...next, chatItemState: { ...chatItemState, textId: null } } : message;
    const active = Object.hasOwn(prior.items, item.id) && prior.items[item.id];
    if (!active || active.type !== item.type) return message;
    chatItemState.items = { ...prior.items };
    delete chatItemState.items[item.id];
    return applyTranscriptOperation(next, item.operation, active.offset);
  }
  const active = Object.hasOwn(prior.items, itemId) && prior.items[itemId];
  if (!active) return message;
  if (type === 'item/commandExecution/outputDelta' && active.type === 'commandExecution') {
    const output = message.operations?.find(operation => operation.id === itemId)?.output || '';
    return applyTranscriptOperation(next, { id: itemId, status: 'running',
      output: event.replace ? event.delta : output + event.delta,
      ...(event.truncated !== undefined ? { truncated: event.truncated } : {}) });
  }
  if (type === 'item/' + active.type + '/progress') return applyTranscriptOperation(next, { ...event.patch, id: itemId, status: 'running' });
  return message;
}

export function settleChatItemTurn(message, event) {
  const { chatItemState, ...snapshot } = message;
  const complete = event.outcome === 'complete';
  const cancelled = event.outcome === 'cancelled';
  const operations = cancelled && Number.isFinite(snapshot.compactionStartedAt)
    ? recordMessageOperation(snapshot, { id: snapshot.compactionId || message.id + '-context-compaction',
      name: 'context_compaction', status: 'cancelled', title: '上下文压缩已停止', detail: '原聊天和已有摘要已保留。', endedAt: event.finishedAt })
    : complete ? rebaseOperationOffsets(snapshot.operations, event.omittedContentRanges) : snapshot.operations;
  return { ...snapshot, pending: false, approval: null, inputQuestion: null, phase: '',
    compactionId: undefined, compactionProgress: undefined, compactionStage: undefined,
    reasoningSummaries: snapshot.reasoningSummaries?.filter(item => item.status === 'completed'),
    operations: operations?.map(operation => operation.status === 'running' ? { ...operation,
      status: cancelled ? 'cancelled' : 'interrupted', ...(event.finishedAt ? { endedAt: event.finishedAt } : {}) } : operation),
    ...settledTiming(message, Date.parse(event.finishedAt), event.elapsedMs),
    ...(event.fileChanges ? { fileChanges: event.fileChanges } : {}),
    ...(event.delivery ? { delivery: event.delivery } : {}),
    ...(event.memoryReferenceIds ? { memoryReferenceIds: event.memoryReferenceIds } : {}),
    ...(complete ? { content: event.text, finalContentOffset: event.finalContentOffset,
      ...(event.goalStatus === 'blocked' || snapshot.resumable ? { resumable: event.goalStatus === 'blocked' } : {}) } : cancelled ? { cancelled: true }
      : { error: event.message, ...(event.resumable === true ? { resumable: true } : {}) }),
  };
}
