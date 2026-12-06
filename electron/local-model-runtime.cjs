'use strict';

const { spawn } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const { createServer } = require('node:net');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const MODEL = Object.freeze({
  id: 'Qwen3-4B',
  filename: 'Qwen3-4B-Q4_K_M.gguf',
  size: 2497280256,
  sha256: '7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5',
  contextWindowTokens: 32768,
});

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
    if (closed) throw Error('Scodex 正在退出。');
    // Node passes the working directory to Windows separately from the native argv encoding.
    const proc = spawn(runtime, ['--offline', '--host', '127.0.0.1', '--port', String(port),
      '--model', MODEL.filename, '--alias', MODEL.id, '--ctx-size', String(MODEL.contextWindowTokens),
      '--parallel', '1', '--no-webui', '--jinja', '--chat-template-kwargs', '{"enable_thinking":false}'], {
      windowsHide: true, cwd: path.dirname(model), stdio: 'ignore',
      env: { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
        Path: [runtimeDirectory, path.join(process.env.SystemRoot, 'System32'), process.env.SystemRoot].join(path.delimiter),
        LLAMA_API_KEY: apiKey },
    });
    child = proc;
    let launchError;
    proc.once('error', error => { launchError = error; });
    proc.once('close', () => {
      if (child === proc) { activeConnection = null; child = null; }
    });
    try {
      const started = Date.now();
      while (!closed && Date.now() - started < 90000) {
        if (launchError || proc.exitCode !== null || proc.signalCode !== null) {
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
          activeConnection = {
            endpoint: address + '/chat/completions', model: MODEL.id, apiKey, apiProtocol: 'chat', toolProtocol: 'native',
            maxOutputTokens: 2048, retryLimit: 0, temperature: 0, contextWindowTokens: MODEL.contextWindowTokens,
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

module.exports = { createLocalModelRuntime, LOCAL_MODEL: MODEL };
