const crypto = require('node:crypto');

const MAX_TOOLS = 24;
const MAX_SCHEMA_BYTES = 8 * 1024;
const MAX_RESULT_BYTES = 48 * 1024;
const DEADLINE_MS = 15000;
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const sizeOf = value => Buffer.byteLength(JSON.stringify(value ?? null), 'utf8');

function toolEntry(value) {
  if (typeof value?.name !== 'string' || !value.name.trim() || value.name.length > 100 || /[\u0000-\u001f\u007f]/.test(value.name)
    || typeof value.description !== 'string' || value.description.length > 1200) return null;
  const inputSchema = value.inputSchema ?? { type: 'object' };
  if (!isObject(inputSchema) || sizeOf(inputSchema) > MAX_SCHEMA_BYTES) return null;
  const entry = { name: value.name, description: value.description, inputSchema };
  const frames = value.stackTrace?.callFrames;
  const source = Array.isArray(frames) ? frames.slice(0, 4).map(frame => [frame.scriptId, frame.lineNumber, frame.columnNumber]) : [];
  return { entry, signature: crypto.createHash('sha256').update(JSON.stringify([entry, source])).digest('hex') };
}

async function queryWebsiteTools({ transport, signal, assertCurrent, call, closeOnInterrupt }) {
  if (signal?.aborted) throw new Error('任务已停止。');
  const entries = new Map();
  let frameId, enabled = false, sent = false, invocationId, interrupted = false, finished = false;
  let rejectStop, resolveResponse;
  const earlyResponses = new Map();
  const stopped = new Promise((_resolve, reject) => { rejectStop = reject; });
  const response = new Promise(resolve => { resolveResponse = resolve; });
  const interrupt = message => { interrupted = true; rejectStop(new Error(message)); };
  const abort = () => interrupt('任务已停止。');
  const detached = () => interrupt('网站工具所在标签已关闭或调试会话已断开。');
  const wait = promise => Promise.race([promise, stopped]);
  const listen = (_event, method, params, sessionId) => {
    if (sessionId) return;
    if (method === 'WebMCP.toolsAdded' && frameId) {
      for (const value of Array.isArray(params?.tools) ? params.tools : []) {
        if (value?.frameId !== frameId) continue;
        const record = toolEntry(value);
        if (record && (entries.has(value.name) || entries.size < MAX_TOOLS)) entries.set(value.name, record);
      }
    } else if (method === 'WebMCP.toolsRemoved') {
      // The registry is read anew after approval; never continue with a partial list.
      entries.clear();
    } else if (sent && method === 'WebMCP.toolResponded' && typeof params?.invocationId === 'string') {
      if (invocationId === params.invocationId) resolveResponse(params);
      else if (!invocationId && earlyResponses.size < 4) earlyResponses.set(params.invocationId, params);
    }
  };
  signal?.addEventListener('abort', abort, { once: true });
  transport.on('detach', detached);
  transport.on('message', listen);
  const timer = setTimeout(() => interrupt('网站工具在 15 秒内没有响应。'), DEADLINE_MS);
  try {
    const current = await wait(transport.sendCommand('Page.getFrameTree'));
    assertCurrent();
    frameId = current?.frameTree?.frame?.id;
    if (!frameId) throw new Error('未找到可使用网站工具的顶层网页。');
    enabled = true;
    await wait(transport.sendCommand('WebMCP.enable'));
    assertCurrent();
    const signature = crypto.createHash('sha256').update(JSON.stringify([frameId, [...entries.values()].map(tool => tool.signature).sort()])).digest('hex');
    if (!call) return { signature, tools: [...entries.values()].map(tool => tool.entry) };
    if (signature !== call.signature || !entries.has(call.name)) throw new Error('网站工具清单已变化，请重新读取后再调用。');
    if (interrupted) throw new Error('网站工具操作已取消。');
    sent = true;
    ({ invocationId } = await wait(transport.sendCommand('WebMCP.invokeTool', { frameId, toolName: call.name, input: call.input })));
    if (typeof invocationId !== 'string' || !invocationId) throw new Error('Chromium 未返回网站工具的调用编号。');
    const result = earlyResponses.get(invocationId) || await wait(response);
    finished = true;
    assertCurrent();
    if (result.status !== 'Completed') throw new Error('网站工具没有完成，状态为 ' + String(result.status || '未知').slice(0, 40) + '。');
    if (sizeOf(result.output) > MAX_RESULT_BYTES) throw new Error('网站工具已经执行，但返回内容超过 48 KiB，未加入对话。');
    return result.output ?? null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    transport.removeListener('detach', detached);
    transport.removeListener('message', listen);
    if (sent && interrupted && !finished) {
      if (invocationId && transport.isAttached()) transport.sendCommand('WebMCP.cancelInvocation', { invocationId }).catch(() => {});
      closeOnInterrupt();
    } else if (enabled && transport.isAttached()) {
      // The debugger queues this before a subsequent enable on the same tab.
      transport.sendCommand('WebMCP.disable').catch(() => {});
    }
  }
}

module.exports = { queryWebsiteTools };
