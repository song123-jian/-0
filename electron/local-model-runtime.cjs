'use strict';

const { spawn } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const { request: requestLoopback } = require('node:http');
const { createServer } = require('node:net');
const { Readable } = require('node:stream');
const path = require('node:path');
const { freemem } = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { privateModelFetch } = require('./local-skill-privacy.cjs');

const MODEL = Object.freeze({
  id: 'Qwen3-4B',
  filename: 'Qwen3-4B-Q4_K_M.gguf',
  size: 2497280256,
  sha256: '7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5',
  contextWindowTokens: 32768,
});

// Verified with the bundled runtime: 16K with q8 KV uses 1224 MiB, compared with 1152 MiB at 8K with f16.
// Preserve the original small/full profiles at the extremes; report only the window we actually pass to the server.
function selectLocalModelContext(availableBytes = freemem()) {
  const GiB = 1024 ** 3;
  if (availableBytes >= 10 * GiB) return { tokens: MODEL.contextWindowTokens, batch: 2048, microBatch: 512 };
  if (availableBytes >= 4 * GiB) return { tokens: 16384, batch: 512, microBatch: 128, quantizedCache: true };
  return { tokens: 8192, batch: 512, microBatch: 128 };
}

async function loopbackPort() {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}

function fetchLocalModel(url, { method, headers, body, signal }) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const req = requestLoopback(url, { method, headers, signal, agent: false }, res => {
      const status = res.statusCode;
      if (status >= 300 && status < 400) {
        res.destroy(); reject(Error('随附本机模型不允许重新跳转。')); return;
      }
      try {
        const empty = status === 204 || status === 205;
        if (empty) { res.on('error', () => {}); res.resume(); }
        resolve(new Response(empty ? null : Readable.toWeb(res), { status, headers: res.headers }));
      } catch (error) { res.destroy(); reject(error); }
    });
    req.once('error', error => reject(signal?.aborted ? signal.reason : error));
    req.end(body);
  });
}

// Use the workbench watchdog as the only body deadline for the pinned, authenticated loopback route.
function createLocalModelFetch(endpoint, stillOwned) {
  return privateModelFetch(endpoint, stillOwned, fetchLocalModel);
}

function createLocalKnowledgeFetch(port, modelRoute, stillOwned) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !['/v1/embeddings', '/v1/rerank'].includes(modelRoute)) {
    throw Error('本地知识模型路由无效。');
  }
  return async (route, options) => {
    if (!stillOwned() || !['/health', '/v1/models', modelRoute].includes(route)) throw Error('本地知识模型连接已失效。');
    return fetchLocalModel('http://127.0.0.1:' + port + route, options);
  };
}

function createLocalModelRuntime(runtimeDirectory, roots) {
  const runtime = path.join(runtimeDirectory, 'llama-server.exe');
  let child, starting, activeConnection, closed = false;

  async function weights() {
    if (process.platform !== 'win32' || process.arch !== 'x64') return null;
    const executable = await fs.stat(runtime).catch(() => null);
    if (!executable?.isFile()) return null;
    for (const root of roots) {
      if (!root) continue;
      const model = path.join(root, 'models', MODEL.filename);
      const entry = await fs.stat(model).catch(() => null);
      if (entry?.isFile() && entry.size === MODEL.size) return model;
    }
    return null;
  }

  async function start() {
    const model = await weights();
    if (!model) throw Error('没有找到随附的本地推理组件和模型文件。');
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(model)) {
      if (closed) throw Error('Scodex 正在退出。');
      hash.update(chunk);
    }
    if (hash.digest('hex') !== MODEL.sha256) throw Error('本地模型文件校验失败。');
    if (closed) throw Error('Scodex 正在退出。');
    const port = await loopbackPort();
    const apiKey = randomBytes(24).toString('hex');
    const address = 'http://127.0.0.1:' + port + '/v1';
    const context = selectLocalModelContext();
    if (closed) throw Error('Scodex 正在退出。');
    // Node passes the working directory to Windows separately from the native argv encoding.
    const proc = spawn(runtime, ['--offline', '--host', '127.0.0.1', '--port', String(port),
      '--model', MODEL.filename, '--alias', MODEL.id, '--ctx-size', String(context.tokens),
      '--batch-size', String(context.batch), '--ubatch-size', String(context.microBatch),
      ...(context.quantizedCache ? ['--flash-attn', 'on', '--cache-type-k', 'q8_0', '--cache-type-v', 'q8_0'] : []),
      '--parallel', '1', '--no-webui', '--jinja', '--chat-template-kwargs', '{"enable_thinking":false}'], {
      windowsHide: true, cwd: path.dirname(model), stdio: ['ignore', 'ignore', 'pipe'],
      env: { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
        Path: [runtimeDirectory, path.join(process.env.SystemRoot, 'System32'), process.env.SystemRoot].join(path.delimiter),
        LLAMA_API_KEY: apiKey },
    });
    child = proc;
    let launchError, lowMemory = false, diagnosticTail = '';
    proc.stderr.on('data', chunk => {
      // Inspect only known startup failure shapes; never log raw model output or prompts.
      const text = diagnosticTail + chunk.toString('utf8');
      lowMemory ||= /failed to allocate|out of memory|failed to allocate buffer for kv cache/iu.test(text);
      diagnosticTail = text.slice(-180);
    });
    proc.once('error', error => { launchError = error; });
    proc.once('close', () => {
      if (child === proc) { activeConnection = null; child = null; }
    });
    try {
      const started = Date.now();
      while (!closed && Date.now() - started < 90000) {
        if (launchError || proc.exitCode !== null || proc.signalCode !== null) {
          if (lowMemory) throw Error('本机模型内存不足。请先关闭占用内存的程序，再重新发送；未改用线上模型。');
          const failure = launchError?.code ?? proc.exitCode ?? proc.signalCode;
          throw Error('无法启动本地推理组件' + (failure != null ? '（' + failure + '）' : '。'));
        }
        let listed;
        try {
          const headers = { authorization: 'Bearer ' + apiKey };
          const health = await fetch('http://127.0.0.1:' + port + '/health', {
            headers, redirect: 'error', signal: AbortSignal.timeout(1200),
          });
          if ((await health.json())?.status === 'ok') {
            const response = await fetch(address + '/models', {
              headers, redirect: 'error', signal: AbortSignal.timeout(1200),
            });
            if (response.ok) listed = await response.json();
          }
        } catch {}
        if (listed?.data?.some(row => row.id === MODEL.id)) {
          const endpoint = address + '/chat/completions';
          activeConnection = {
            endpoint, model: MODEL.id, apiKey, apiProtocol: 'chat', toolProtocol: 'native',
            fetchImpl: createLocalModelFetch(endpoint, () => !closed && child === proc && activeConnection?.endpoint === endpoint),
            maxOutputTokens: 2048, retryLimit: 0, temperature: 0, contextWindowTokens: context.tokens,
            // CPU prefill of long inputs can exceed the ordinary idle limit; only the first output gets extra time.
            requestTimeouts: Object.freeze({ initialSseIdleMs: 600_000 }),
            localModel: MODEL.sha256,
          };
          return activeConnection;
        }
        await delay(350);
      }
      throw Error(closed ? 'Scodex 正在退出。' : '本地模型加载超时。');
    } catch (error) {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill();
      throw error;
    }
  }

  return {
    async available() { return Boolean(await weights()); },
    ownsConnection(connection) {
      return Boolean(activeConnection && connection && connection.endpoint === activeConnection.endpoint
        && connection.localModel === MODEL.sha256 && connection.apiKey === activeConnection.apiKey && !connection.proxyUrl);
    },
    async request() {
      if (closed) throw Error('Scodex 正在退出。');
      if (!activeConnection) {
        starting ||= start().finally(() => { starting = null; });
        await starting;
      }
      if (!activeConnection) throw Error('本地推理组件已退出，请重新发送。');
      return { ...activeConnection };
    },
    async close() {
      closed = true;
      const proc = child;
      if (!proc) return;
      await new Promise(resolve => {
        proc.once('close', resolve);
        if (proc.exitCode === null && proc.signalCode === null) proc.kill();
      });
    },
  };
}

module.exports = { createLocalModelRuntime, createLocalModelFetch, createLocalKnowledgeFetch, selectLocalModelContext, loopbackPort, LOCAL_MODEL: MODEL };
