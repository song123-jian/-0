const { randomUUID } = require('node:crypto');
const { FILE_WRITES } = require('./model-ownership.cjs');

const outcomes = new Set(['complete', 'cancelled', 'error']);

function operationType(name = '') {
  const tool = name.split('.').at(-1).replace(/^(?:(?:takeover|independent)_)+/, '');
  return tool === 'run_command' ? 'commandExecution' : FILE_WRITES.has(tool) ? 'fileChange' : 'toolCall';
}

// Only this boundary publishes renderer events. The executor's operation and
// text callbacks remain independent, including for background/headless runs.
function createChatItemStream(requestId, send, { resuming = false, runId = randomUUID(), threadId } = {}) {
  const active = new Map();
  const closed = new Set();
  let sequence = 0;
  let ended = false;
  let textItem = null;
  let sawText = false;
  const publish = event => send({ ...event, requestId, runId, sequence: ++sequence,
    ...(threadId ? { threadId, turnId: runId } : {}) });

  function start() {
    if (!sequence) publish({ type: 'turn/started', ...(resuming ? { resuming } : {}) });
  }

  function closeText(status = 'completed') {
    if (!textItem) return;
    const item = { ...textItem, status };
    textItem = null;
    publish({ type: 'item/completed', item });
  }

  function append(delta) {
    if (typeof delta !== 'string' || !delta) return;
    sawText = true;
    if (!textItem) {
      textItem = { id: randomUUID(), type: 'agentMessage', text: '' };
      publish({ type: 'item/started', item: { ...textItem } });
    }
    textItem.text += delta;
    publish({ type: 'item/agentMessage/delta', itemId: textItem.id, delta });
  }

  function finishOperation(id, type, operation) {
    active.delete(id);
    closed.add(id);
    publish({ type: 'item/completed', item: { id, type, status: operation.status, operation } });
  }

  function updateOperation(operation) {
    const { id, status } = operation;
    if (!id || closed.has(id)) return;
    const prior = active.get(id);
    const type = prior?.type || operationType(operation.name);
    if (!prior) {
      closeText();
      // Some producers report a result atomically. Start its item without
      // inventing a running state that was never observed.
      publish({ type: 'item/started', item: { id, type, ...(status === 'running' ? { operation } : {}) } });
      if (status === 'running') active.set(id, { type, operation });
      else finishOperation(id, type, operation);
      return;
    }
    const snapshot = { ...prior.operation, ...operation };
    if (status !== 'running') { finishOperation(id, type, snapshot); return; }
    active.set(id, { type, operation: snapshot });
    const patch = Object.fromEntries(Object.entries(operation).filter(([key, value]) => key !== 'id' && value !== prior.operation[key]));
    if (type === 'commandExecution' && typeof patch.output === 'string') {
      const output = prior.operation.output || '';
      // Executor progress is a bounded trailing window. A clipped or revised
      // window is replaced, never concatenated with already-visible output.
      const replace = !patch.output.startsWith(output);
      const delta = replace ? patch.output : patch.output.slice(output.length);
      delete patch.output;
      publish({ type: 'item/commandExecution/outputDelta', itemId: id, delta, replace,
        ...(Object.hasOwn(patch, 'truncated') ? { truncated: patch.truncated } : {}) });
      delete patch.truncated;
    }
    if (Object.keys(patch).length) publish({ type: 'item/' + type + '/progress', itemId: id, patch });
  }

  function accept(event) {
    if (ended) return;
    start();
    const { type, ...data } = event;
    if (type === 'delta') { append(event.text); return; }
    if (type === 'replace-content') {
      closeText('superseded');
      publish({ type: 'turn/textRevised', text: event.text });
      return;
    }
    if (type === 'operation') { updateOperation(event.operation); return; }
    if (outcomes.has(type)) {
      if (type === 'complete' && !sawText && !resuming) append(event.text);
      closeText(type === 'complete' ? 'completed' : type === 'cancelled' ? 'cancelled' : 'interrupted');
      for (const [id, current] of active) finishOperation(id, current.type, { ...current.operation,
        status: type === 'cancelled' ? 'cancelled' : 'interrupted', endedAt: event.finishedAt });
      ended = true;
      publish({ ...data, type: 'turn/completed', outcome: type });
      return;
    }
    if (type === 'phase' && ['model', 'retry', 'steering'].includes(event.phase)) closeText();
    publish(event);
  }
  return { start, accept };
}

module.exports = { createChatItemStream };
