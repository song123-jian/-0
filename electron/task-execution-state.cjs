'use strict';

const phases = Object.freeze({
  approval: '等待本次批准',
  queued: '等待执行槽位',
  generating: '生成并校验正文',
  retrying: '暂时失败，正在重试',
  waiting_network: '等待网络恢复',
  committing: '保存并核对摘要',
  succeeded: '已完成',
  failed: '执行失败',
  cancelled: '已停止',
  interrupted: '执行已中断',
  recovery_required: '保存回执待核对',
});
const terminal = new Set(['succeeded', 'failed', 'cancelled', 'interrupted', 'recovery_required', 'waiting_network']);
const maxEvents = 24;
const validId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;

function validTaskExecution(execution) {
  return execution?.version === 1 && Array.isArray(execution.events)
    && execution.events.length > 0 && execution.events.length <= maxEvents
    && execution.events.every((event, index, events) =>
      event && typeof event.attemptId === 'string' && validId.test(event.attemptId)
      && Object.hasOwn(phases, event.phase)
      && (event.reason === undefined || (event.phase === 'failed' && event.reason === 'network'))
      && ['normal', 'high'].includes(event.priority)
      && Number.isSafeInteger(event.at) && event.at > 0
      && Number.isSafeInteger(event.sequence) && event.sequence > 0
      && (index === 0 || event.sequence === events[index - 1].sequence + 1));
}

function appendExecutionEvent(execution, attemptId, phase, priority) {
  const events = execution?.events ?? [];
  const last = events.at(-1);
  // A 1.3.188 reader recognizes the stored failure phase and can retry the plan.
  const phaseFields = phase === 'waiting_network' ? { phase: 'failed', reason: 'network' } : { phase };
  const event = { attemptId, ...phaseFields, priority, at: Date.now(), sequence: (last?.sequence ?? 0) + 1 };
  const next = { version: 1, events: [...events.slice(1 - maxEvents), event] };
  if (!validTaskExecution(next)) throw new Error('办公执行事件状态无效。');
  return next;
}

module.exports = { phases, terminal, validTaskExecution, appendExecutionEvent };
