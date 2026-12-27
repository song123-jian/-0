// A task holds a revocable lease on one live browser tab or Windows window.
function createInteractionControl({ notify = () => {}, now = Date.now, offerMs = 300000 } = {}) {
  const targets = new Map();
  const stopped = () => new Error('当前交接已结束或不属于此任务。');
  const stale = () => Object.assign(new Error('操作权或页面状态已变化。请重新观察，已发出的提交需先核对结果。'), { code: 'INTERACTION_STALE' });
  const cancelled = () => new Error('任务已停止。');
  const publicState = row => row && ({ key: row.key, surface: row.surface, owner: row.owner, requestId: row.task?.requestId || '',
    phase: row.phase, reason: row.reason, label: row.label, shared: row.shared, epoch: row.epoch });
  const actor = (row, task) => Boolean(task && row?.task === task);
  function changed(row) {
    for (const wake of row.listeners) wake();
    row.listeners.clear();
    notify(publicState(row));
  }
  function requireRow(key, task) {
    const row = targets.get(key);
    if (!actor(row, task) || row.phase === 'closed') throw stopped();
    return row;
  }
  function makeRow({ key, surface, owner, identity, label, invalidate }, shared) {
    return { key, surface, owner, identity, label, invalidate, shared, epoch: 0, listeners: new Set(),
      expires: now() + offerMs, reason: '', phase: 'ready', lease: new AbortController(), tail: Promise.resolve() };
  }
  function replaceLease(row) {
    row.epoch++;
    row.lease.abort(stale());
    row.lease = new AbortController();
  }
  function release(key, task) {
    const row = targets.get(key);
    if (!row || (task && !actor(row, task)) || row.phase === 'closed') return false;
    const held = ['pausing', 'human', 'checking'].includes(row.phase);
    row.phase = 'closed';
    replaceLease(row);
    row.task?.signal?.removeEventListener('abort', row.onAbort);
    row.invalidate?.();
    if (held) row.task?.onHold?.(false, key);
    changed(row);
    row.tail.finally(() => { if (targets.get(key) === row) targets.delete(key); }).catch(() => {});
    return true;
  }
  function offer(input) {
    const prior = targets.get(input.key);
    if (prior?.phase === 'ready' && prior.expires <= now()) targets.delete(input.key);
    else if (prior) throw new Error('此目标已有任务或交接，等待结束后再选择。');
    // One outstanding offer per conversation. Changing the selection revokes the old offer.
    for (const row of targets.values()) if (row.owner === input.owner && row.phase === 'ready') release(row.key);
    const row = makeRow(input, true);
    targets.set(row.key, row);
    changed(row);
    return publicState(row);
  }
  function claim(key, task, identity) {
    const row = targets.get(key);
    if (task.signal?.aborted) throw cancelled();
    if (actor(row, task) && row.phase !== 'closed') return publicState(row);
    if (!row || row.owner !== task.owner || row.phase !== 'ready' || row.expires <= now() || row.identity !== identity)
      throw new Error('目标已变化或交接已过期，请重新选择。');
    row.task = task;
    row.onAbort = () => release(key, task);
    task.signal?.addEventListener('abort', row.onAbort, { once: true });
    row.phase = 'ai';
    changed(row);
    return publicState(row);
  }
  function track(input, task) {
    const existing = targets.get(input.key);
    if (existing) {
      if (actor(existing, task) && existing.phase !== 'closed') return publicState(existing);
      throw new Error('此目标正在由另一任务使用。');
    }
    const row = makeRow(input, false);
    targets.set(row.key, row);
    try { return claim(row.key, task, input.identity); }
    catch (error) { targets.delete(row.key); throw error; }
  }
  function waitForChange(row, signal) {
    if (signal?.aborted) return Promise.reject(cancelled());
    return new Promise((resolve, reject) => {
      const clean = () => { row.listeners.delete(wake); signal?.removeEventListener('abort', abort); };
      const wake = () => { clean(); resolve(); };
      const abort = () => { clean(); reject(cancelled()); };
      row.listeners.add(wake);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }
  async function wait(key, task, signal = task.signal) {
    const row = requireRow(key, task);
    for (;;) {
      if (signal?.aborted) throw cancelled();
      if (requireRow(key, task) !== row) throw stopped();
      if (row.phase === 'ai') return publicState(row);
      await waitForChange(row, signal);
    }
  }
  async function run(key, task, signal, work) {
    const row = requireRow(key, task);
    const epoch = row.epoch;
    if (row.phase !== 'ai') throw stale();
    const scoped = AbortSignal.any([row.lease.signal, signal, task.signal].filter(Boolean));
    const assert = () => {
      if (row.epoch !== epoch || row.phase !== 'ai' || targets.get(key) !== row) throw stale();
      if (scoped.aborted) throw cancelled();
    };
    const operation = row.tail.then(async () => {
      assert();
      const result = await work({ signal: scoped, assert, epoch });
      assert();
      return result;
    });
    row.tail = operation.then(() => {}, () => {});
    return operation;
  }
  async function take(key, task, reason = 'manual') {
    const row = requireRow(key, task);
    if (row.phase === 'pausing' || row.phase === 'human') return publicState(row);
    if (row.phase !== 'ai' && row.phase !== 'checking') throw stale();
    row.shared = true;
    row.phase = 'pausing'; row.reason = reason;
    replaceLease(row);
    const epoch = row.epoch;
    changed(row);
    await row.tail;
    if (row.epoch !== epoch || targets.get(key) !== row || row.phase !== 'pausing') return publicState(row);
    row.invalidate?.();
    row.phase = 'human';
    row.task.onHold?.(true, key);
    changed(row);
    return publicState(row);
  }
  async function resume(key, task, verify) {
    const row = requireRow(key, task);
    if (row.phase !== 'human') return { resumed: false, state: publicState(row) };
    row.phase = 'checking';
    const epoch = row.epoch;
    changed(row);
    try {
      await verify(row.identity);
      if (row.phase !== 'checking' || row.epoch !== epoch || targets.get(key) !== row) throw stale();
      row.invalidate?.();
      row.phase = 'ai'; row.reason = '';
      row.task.onHold?.(false, key);
      changed(row);
      return { resumed: true, state: publicState(row) };
    } catch (error) {
      if (row.phase === 'checking' && row.epoch === epoch) { row.phase = 'human'; changed(row); }
      throw error;
    }
  }
  return { offer, claim, track, run, wait, take, resume, release,
    get: key => publicState(targets.get(key)),
    task: key => targets.get(key)?.task,
    releaseTask(task) { for (const row of targets.values()) release(row.key, task); },
    entries: () => [...targets.values()].map(publicState).filter(row => row.phase !== 'closed'),
  };
}

module.exports = { createInteractionControl };
