'use strict';

const { randomUUID } = require('node:crypto');
const { createChatRuns } = require('./chat-runs.cjs');
const { createChatItemStream } = require('./chat-item-events.cjs');
const { createSteeringQueue } = require('./steering-queue.cjs');
const { runStandaloneTask } = require('./standalone-task.cjs');

function createPauseGate() {
  let paused = false;
  const waiters = new Set();
  return {
    get paused() { return paused; },
    setPaused(value) {
      if (paused === value) return false;
      paused = value;
      if (!paused) for (const resume of waiters) resume();
      return true;
    },
    async wait(signal) {
      signal.throwIfAborted();
      if (!paused) return;
      let resume;
      const resumed = new Promise(resolve => { resume = resolve; waiters.add(resolve); });
      signal.addEventListener('abort', resume, { once: true });
      try {
        await resumed;
        signal.throwIfAborted();
      } finally {
        waiters.delete(resume);
        signal.removeEventListener('abort', resume);
      }
    },
  };
}

function approvalError(message) {
  return Object.assign(new Error(message), { code: 'SCODEX_TOOL_APPROVAL_DENIED' });
}

// The desktop IPC is the transport for this in-process server. requestId is
// the persisted task key. A fresh turn id identifies each attempt on its thread.
function createScodexAppServer({ execute, onApprovalState = () => {} }) {
  const runs = createChatRuns();
  const auxiliary = new Map();
  let approvalCount = 0;

  function startTurn({ requestId, conversationId = '', receiver, input, desktop = false, controller = new AbortController() }) {
    const turn = runs.begin(requestId, desktop ? conversationId : '');
    const prior = auxiliary.get(requestId);
    if (prior) {
      auxiliary.delete(requestId);
      prior.cancel();
    }
    const id = randomUUID(), threadId = conversationId || requestId;
    const started = performance.now();
    const { signal } = controller;
    const approvals = new Map();
    const steering = createSteeringQueue();
    const pauseGate = createPauseGate();
    const publish = event => {
      if (!receiver.isDestroyed() && !receiver.isCrashed?.()) receiver.send('chat:event', event);
    };
    const stream = desktop ? createChatItemStream(requestId, publish, {
      runId: id, threadId, resuming: input.resumeMessageId !== undefined,
    }) : null;
    const send = stream ? stream.accept : event => publish({ ...event, requestId });
    let ended = false;

    Object.assign(turn, {
      id, threadId, receiver, controller, steering, pauseGate, approvals, scope: null, executor: null, finishing: false,
      emit(event) { if (!ended) send(event); },
      emitExecution(execution) {
        const event = { type: 'turn-execution', execution };
        if (!ended) send(event);
        else if (desktop && auxiliary.get(requestId)?.turn === turn) {
          publish({ ...event, requestId, runId: id, threadId, turnId: id, auxiliaryUpdate: true });
        }
      },
      deferExecution(done, cancel) {
        if (ended || !desktop) return false;
        const lane = { turn, cancel, done: Promise.resolve(done).catch(() => {}).finally(() => {
          if (auxiliary.get(requestId) === lane) auxiliary.delete(requestId);
        }) };
        auxiliary.set(requestId, lane);
        return true;
      },
      requestApproval,
    });

    function showNextApproval() {
      const next = approvals.values().next().value;
      turn.emit({ type: 'approval', approval: next?.prompt ?? null });
    }

    function requestApproval(input, toolSignal = signal, method = 'item/toolCall/requestApproval') {
      if (!desktop || receiver.isDestroyed() || receiver.isCrashed?.()) {
        throw approvalError('当前没有可用的审批窗口，操作未执行。');
      }
      if (turn.finishing || ended) throw new Error('回合已结束，操作未执行。');
      turn.assertTeamAccess?.();
      const approvalSignal = toolSignal === signal ? signal : AbortSignal.any([signal, toolSignal]);
      approvalSignal.throwIfAborted();
      const approvalId = randomUUID();
      return new Promise((resolve, reject) => {
        const prompt = { ...input, id: approvalId, method };
        const abort = () => finish(false);
        const finish = allowed => {
          const visible = approvals.keys().next().value === approvalId;
          if (!approvals.delete(approvalId)) return;
          approvalSignal.removeEventListener('abort', abort);
          if (approvalSignal.aborted) reject(new Error('任务已停止。'));
          else if (allowed === true || (allowed === 'always' && prompt.allowAlways === true)) resolve(allowed);
          else reject(approvalError('用户拒绝了本次操作。请调整方案，不要原样重试。'));
          if (--approvalCount === 0) onApprovalState(false);
          if (visible) showNextApproval();
        };
        approvals.set(approvalId, { prompt, finish });
        approvalSignal.addEventListener('abort', abort, { once: true });
        if (++approvalCount === 1) onApprovalState(true);
        if (approvals.size === 1) showNextApproval();
      });
    }

    turn.done = Promise.resolve().then(async () => {
      let outcome;
      try {
        stream?.start();
        signal.throwIfAborted();
        outcome = await execute(turn, input);
      } catch (error) {
        outcome = signal.aborted
          ? { type: 'cancelled', message: '任务已停止；已完成的文件修改仍然保留，请查看操作记录。' }
          : { type: 'error', message: String(error?.message || '请求失败。').slice(0, 1000) };
      } finally {
        turn.finishing = true;
        steering.close();
        for (const approval of approvals.values()) approval.finish(false);
        ended = true;
        runs.finish(requestId, turn);
      }
      const terminal = { ...outcome, elapsedMs: performance.now() - started, finishedAt: new Date().toISOString() };
      send(terminal);
      return terminal;
    });
    return turn.done;
  }

  function ownedTurn(receiver, requestId) {
    const turn = runs.get(requestId);
    if (turn?.receiver === receiver && !turn.finishing && !turn.controller.signal.aborted) return turn;
  }

  function interrupt(receiver, requestId) {
    const turn = ownedTurn(receiver, requestId);
    if (!turn) {
      const lane = auxiliary.get(requestId);
      if (lane?.turn.receiver !== receiver) return false;
      lane.cancel();
      return true;
    }
    turn.controller.abort();
    return true;
  }

  function setPaused(receiver, requestId, paused) {
    const turn = ownedTurn(receiver, requestId);
    if (!turn) return false;
    if (!paused) turn.assertTeamAccess?.();
    if (turn.pauseGate.setPaused(paused)) turn.emit({ type: paused ? 'paused' : 'resumed' });
    return true;
  }

  function respondApproval(receiver, id, allowed) {
    for (const turn of runs.values()) {
      const pending = turn.approvals.values().next().value;
      if (turn.receiver === receiver && pending?.prompt.id === id && !turn.finishing && !turn.controller.signal.aborted) {
        turn.assertTeamAccess?.();
        pending.finish(allowed);
        return true;
      }
    }
    throw new Error('此审批已结束或不属于当前回合。');
  }

  function interruptWindow(receiver) {
    for (const turn of runs.values()) if (turn.receiver === receiver) turn.controller.abort();
    for (const lane of auxiliary.values()) if (lane.turn.receiver === receiver) lane.cancel();
  }

  async function stopAll() {
    const active = [...runs.values()];
    for (const turn of active) turn.controller.abort();
    const lanes = [...auxiliary.values()];
    for (const lane of lanes) lane.cancel();
    await Promise.allSettled([...active.map(turn => turn.done), ...lanes.map(lane => lane.done)]);
  }

  return {
    startTurn, ownedTurn, interrupt, setPaused, respondApproval, interruptWindow, stopAll,
    assertRetained: runs.assertRetained, isActive: id => Boolean(runs.get(id)), hasPendingAuxiliary: id => auxiliary.has(id), size: runs.size,
    hasProjectTurn: (projectId, excluding) => [...runs.values()].some(turn =>
      turn.requestId !== excluding && (!turn.scope || turn.scope.projectId === projectId)),
  };
}

// Headless entry used by the architecture comparison runner.
async function runScodexAppServerTask({ signal, emit = () => {}, sessionId, turnId, ...request }) {
  const controller = new AbortController();
  const forwardAbort = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', forwardAbort, { once: true });
  if (signal?.aborted) forwardAbort();
  let result, failure;
  try {
    const server = createScodexAppServer({ execute: async turn => {
      try {
        result = await runStandaloneTask({ ...request, signal: turn.controller.signal, executionRoute: 'app-server', emit });
        return { type: 'complete' };
      } catch (error) {
        failure = error;
        throw error;
      }
    } });
    const outcome = await server.startTurn({ requestId: turnId || randomUUID(), conversationId: sessionId,
      receiver: { isDestroyed: () => false, send() {} }, input: {}, controller });
    if (outcome.type !== 'complete') throw failure || signal?.reason || new Error(outcome.message);
    return result;
  } finally { signal?.removeEventListener('abort', forwardAbort); }
}

module.exports = { createScodexAppServer, runScodexAppServerTask };
