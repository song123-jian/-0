'use strict';

const { spawn } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { createLocalKnowledgeFetch, loopbackPort } = require('./local-model-runtime.cjs');
const { abortable } = require('./model-execution-policy.cjs');

const EMBEDDING = Object.freeze({ id: 'bge-m3', file: 'bge-m3-Q4_K_M.gguf', bytes: 437778496,
  hash: '6d39681b26c61279ac1f82db35a04a05009e94c415b51c858ff571489a82fc06',
  route: '/v1/embeddings', flag: '--embedding', pooling: 'cls' });
const RERANK = Object.freeze({ id: 'bge-reranker-v2-m3', file: 'bge-reranker-v2-m3-Q4_K_M.gguf', bytes: 438376864,
  hash: 'e186a244ed455b4ab66ec64339ce7427a6ae13f5c0b5e544de96e50f0f8b3673',
  route: '/v1/rerank', flag: '--reranking', pooling: 'rank' });

function createKnowledgeModels(runtimeDirectory, directories) {
  const executable = path.join(runtimeDirectory, 'llama-server.exe');
  const children = new Set(), sessions = new Map();
  const lifetime = new AbortController();

  async function start(spec, release) {
    if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('本地知识模型需要 Windows x64 推理组件。');
    const weights = await Promise.all(directories.map(async directory => {
      const file = path.join(directory, spec.file);
      return (await fs.stat(file).catch(() => null))?.size === spec.bytes ? file : null;
    }));
    const file = weights.find(Boolean);
    if (!file) throw Error('缺少已校验的本地检索模型 ' + spec.id + '。');
    const digest = createHash('sha256');
    for await (const data of createReadStream(file, { signal: lifetime.signal })) digest.update(data);
    if (digest.digest('hex') !== spec.hash) throw Error('本地检索模型文件校验失败。');
    const port = await loopbackPort();
    lifetime.signal.throwIfAborted();
    const key = randomBytes(24).toString('hex');
    const child = spawn(executable, ['--offline', '--host', '127.0.0.1', '--port', String(port), '--no-webui',
      '--model', spec.file, '--alias', spec.id, '--ctx-size', '2048', '--batch-size', '2048', '--ubatch-size', '2048',
      '--threads', '4', '--threads-batch', '4', '--parallel', '1', '--gpu-layers', '0', '--pooling', spec.pooling, spec.flag],
    { cwd: path.dirname(file), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: {
      SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, LLAMA_API_KEY: key,
      Path: [runtimeDirectory, path.join(process.env.SystemRoot, 'System32'), process.env.SystemRoot].join(path.delimiter),
    } });
    children.add(child);
    let launchError, lowMemory = false, diagnosticTail = '';
    child.stderr.on('data', chunk => {
      const text = diagnosticTail + chunk.toString('utf8');
      lowMemory ||= /failed to allocate|out of memory/iu.test(text);
      diagnosticTail = text.slice(-180);
    });
    child.once('error', error => { launchError = error; });
    child.once('close', () => { children.delete(child); release(); });
    const owned = () => children.has(child) && child.exitCode === null && child.signalCode === null && !lifetime.signal.aborted;
    const fetchLocal = createLocalKnowledgeFetch(port, spec.route, owned);
    const call = async (route, signal, data) => {
      const res = await fetchLocal(route, {
        method: data ? 'POST' : 'GET',
        headers: { authorization: 'Bearer ' + key, ...(data && { 'content-type': 'application/json' }) },
        ...(data && { body: JSON.stringify(data) }),
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(data ? 90_000 : 1200), ...(signal ? [signal] : [])]),
      });
      if (!res.ok) { await res.body?.cancel(); throw Error('本地检索模型请求失败（HTTP ' + res.status + '）。'); }
      return res.json();
    };
    try {
      const startedAt = Date.now();
      while (!lifetime.signal.aborted && Date.now() - startedAt < 45_000) {
        if (launchError || child.exitCode !== null || child.signalCode !== null) break;
        const health = await call('/health').catch(() => null);
        if (health?.status === 'ok') {
          const listed = await call('/v1/models').catch(() => null);
          if (listed?.data?.some(row => row.id === spec.id)) return call;
        }
        await delay(250, undefined, { signal: lifetime.signal });
      }
      const reason = lowMemory ? '内存不足' : launchError?.code ?? child.exitCode ?? child.signalCode ?? '等待就绪超时';
      throw Error('无法启动本地检索模型 ' + spec.id + '（' + reason + '）。');
    } catch (error) {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      throw error;
    }
  }

  async function request(spec, input, signal) {
    lifetime.signal.throwIfAborted();
    signal?.throwIfAborted();
    if (!sessions.has(spec.id)) {
      const release = () => { if (sessions.get(spec.id) === pending) sessions.delete(spec.id); };
      const pending = start(spec, release).catch(error => {
        release();
        throw error;
      });
      sessions.set(spec.id, pending);
    }
    const call = await abortable(signal, () => sessions.get(spec.id));
    return await call(spec.route, signal, { model: spec.id, ...input });
  }

  return {
    version: EMBEDDING.hash,
    async embed(texts, signal) {
      const reply = await request(EMBEDDING, { input: texts, encoding_format: 'float' }, signal);
      const rows = Array.isArray(reply?.data) ? [...reply.data].sort((a, b) => a.index - b.index) : [];
      if (rows.length !== texts.length || rows.some((row, index) => row.index !== index || !Array.isArray(row.embedding)
        || row.embedding.length !== 1024 || row.embedding.some(value => !Number.isFinite(value)))) throw Error('本地向量回报无效。');
      return rows.map(row => row.embedding);
    },
    async rerank(query, texts, signal) {
      const reply = await request(RERANK, { query, documents: texts, top_n: texts.length }, signal);
      const rows = Array.isArray(reply?.results) ? reply.results : [];
      if (rows.length !== texts.length || new Set(rows.map(row => row.index)).size !== texts.length
        || rows.some(row => !Number.isSafeInteger(row.index) || row.index < 0 || row.index >= texts.length
          || !Number.isFinite(row.relevance_score))) throw Error('本地重排回报无效。');
      return rows;
    },
    async close() {
      lifetime.abort();
      await Promise.allSettled([...children].map(async child => {
        const closed = once(child, 'close').catch(() => {});
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await closed;
      }));
    },
  };
}

module.exports = { createKnowledgeModels, EMBEDDING, RERANK };
