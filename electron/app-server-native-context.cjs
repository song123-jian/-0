const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');

// Only the pinned CLI in the isolated home owns this rollout. The provider is
// not allowed to nominate a path, a window or the replacement history.
function nativeContext(configDirectory, signal, currentTurn) {
  const sessions = path.join(configDirectory, 'sessions');
  let id, rollout;
  async function find(windowId) {
    if (!rollout) return null;
    let actual;
    try { actual = await fs.realpath(rollout); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    if (path.resolve(actual) !== rollout) throw new Error('App Server: Codex 会话记录路径已变化。');
    const stream = createReadStream(actual, { signal });
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    try {
      let first = true, found;
      for await (const line of lines) {
        let record;
        try { record = JSON.parse(line); } catch { continue; } // writer may not have flushed the trailing line yet
        if (first && (record.type !== 'session_meta' || record.payload?.id !== id)) throw new Error('App Server: Codex 会话记录未绑定。');
        first = false;
        const value = record.payload;
        if (record.type === 'compacted' && typeof value?.message === 'string' && typeof value.window_id === 'string'
          && Number.isSafeInteger(value.window_number) && Array.isArray(value.replacement_history)
          && (!windowId || windowId === id + ':' + value.window_number)) found = value;
      }
      return found;
    } finally { lines.close(); stream.destroy(); }
  }
  return {
    bind(thread) {
      id = thread.id;
      if (typeof thread.path !== 'string') throw new Error('App Server: Codex 未返回隔离会话记录。');
      rollout = path.resolve(thread.path);
      const relative = path.relative(sessions, rollout);
      if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)
        || !path.basename(rollout).endsWith(`-${id}.jsonl`)) throw new Error('App Server: Codex 返回了无效的隔离会话记录。');
    },
    identify(req, body) {
      let value;
      try { value = JSON.parse(req.headers['x-codex-turn-metadata'] || body.client_metadata?.['x-codex-turn-metadata']); }
      catch { throw new Error('App Server: 缺少 Codex 模型请求标识。'); }
      if (value?.thread_id !== id || value?.turn_id !== currentTurn()?.id || typeof value.window_id !== 'string' || !value.window_id) {
        throw new Error('App Server: Codex 模型请求未绑定当前线程、回合与上下文窗口。');
      }
      return value;
    },
    windowOf: record => id + ':' + record.window_number,
    async read(windowId) {
      // The next request and its rollout append are on separate transports.
      // This is a local durability read, not a model or turn deadline.
      for (let attempt = 0; attempt < 40; attempt++) {
        signal.throwIfAborted();
        const record = await find(windowId);
        if (record) return record;
        await delay(25, undefined, { signal });
      }
      throw new Error('App Server: 未能回读 Codex 原生压缩结果。');
    },
  };
}

module.exports = { nativeContext };
