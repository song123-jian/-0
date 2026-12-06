const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createInterface } = require('node:readline');
const { StringDecoder } = require('node:string_decoder');
const { isWithin } = require('./permission-policy.cjs');

const OUTPUT_LIMIT = 24_000;

function sandboxArguments(profile, root, cwd, settings, protectedPaths) {
  const files = new Map([[':root', 'read']]);
  if (settings.sandboxMode === 'workspace-write') files.set(root, 'write');
  for (const dir of [root, cwd]) {
    for (const name of ['.git', '.codex', '.agents', '.scodex']) files.set(path.join(dir, name), 'read');
  }
  for (const target of protectedPaths) files.set(target, 'deny');
  const fields = [...files].map(([key, access]) => `${JSON.stringify(key)} = ${JSON.stringify(access)}`).join(', ');
  return [
    'app-server', '--strict-config', '--disable', 'plugins',
    '-c', 'windows.sandbox="mxc"', '-c', 'approval_policy="never"',
    '-c', 'analytics.enabled=false', '-c', 'web_search="disabled"',
    '-c', 'chatgpt_base_url="http://127.0.0.1:1"',
    '-c', `default_permissions="${profile}"`, '-c', `permissions.${profile}.filesystem={ ${fields} }`,
    // Do not turn a narrow allowlist into unrestricted shell egress.
    '-c', `permissions.${profile}.network.enabled=${settings.networkAccess === true && settings.allowLocalBinding === true && settings.networkDomains?.includes('*') === true}`,
  ];
}

async function runCodexSandbox({ executable, homeBase, workspaceRoot, settings, cwd, argv, signal,
  duration, environment, onOutput, input, captureStreams, protectedPaths = [], stopProcessTree }) {
  if (process.platform !== 'win32' || !['read-only', 'workspace-write'].includes(settings.sandboxMode)) {
    throw new Error('当前平台无法启动 Codex Windows 沙箱，命令未执行。');
  }
  signal?.throwIfAborted();
  const [root, directory] = await Promise.all([fs.realpath(workspaceRoot), fs.realpath(cwd)]);
  if (!isWithin(root, directory)) throw new Error('沙箱命令的工作目录必须位于当前项目内。');
  await fs.mkdir(homeBase, { recursive: true });
  const base = await fs.realpath(homeBase);
  if (isWithin(root, base)) throw new Error('沙箱运行目录不能位于模型可写的项目范围内。');
  const runtime = await fs.realpath(executable).catch(() => null);
  if (!runtime) throw new Error('缺少支持 MXC 的 Codex CLI；受限命令未执行。');
  const profile = 'scodex_' + randomUUID().replaceAll('-', '');
  const home = await fs.mkdtemp(path.join(base, 'command-'));
  const options = sandboxArguments(profile, root, directory, settings, protectedPaths);
  const env = Object.fromEntries(Object.entries(environment).filter(([key]) => !/^CODEX_/i.test(key)));
  try {
    signal?.throwIfAborted();
    return await executeCommand(options, { runtime, profile, home, env: { ...env, CODEX_HOME: home }, cwd: directory,
      argv, signal, duration, onOutput, input, captureStreams, stopProcessTree });
  } finally {
    const resolved = await fs.realpath(home).catch(() => null);
    if (resolved === home && path.dirname(resolved) === base) await fs.rm(resolved, { recursive: true, force: true }).catch(() => {});
  }
}

function executeCommand(options, { runtime, profile, home, env, cwd, argv, signal, duration, onOutput, input, captureStreams, stopProcessTree }) {
  return new Promise((resolve, reject) => {
    const child = spawn(runtime, options, { cwd: home, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const lines = createInterface({ input: child.stdout });
    const id = randomUUID(), streams = { stdout: '', stderr: '' };
    const decoding = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
    let output = '', total = 0, clipped = false, ready = false, launched = false, cancelled = false, timedOut = false;
    let failure, result, deadline, force, stopping, update;
    child.stderr.resume(); child.stdin.on('error', () => {});

    function publish() { update = null; onOutput({ output, truncated: clipped || total > OUTPUT_LIMIT }); }
    function append(stream, chunk) {
      if (!chunk) return;
      total += chunk.length;
      streams[stream] = (streams[stream] + chunk).slice(-OUTPUT_LIMIT);
      output = (output + chunk).slice(-OUTPUT_LIMIT);
      if (!update) update = setTimeout(publish, 80);
    }
    const send = (message) => { if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.write(JSON.stringify(message) + '\n'); };
    const forceClose = () => { stopping ||= stopProcessTree(child); };
    const close = () => { clearTimeout(deadline); child.stdin.end(); force ||= setTimeout(forceClose, 1500); };
    const fail = (message) => { failure ||= new Error(message); close(); };
    const stop = (timeout) => {
      if (result || failure || cancelled || timedOut) return;
      timedOut = timeout; cancelled = !timeout;
      clearTimeout(deadline);
      if (!launched) { close(); return; }
      send({ id: 5, method: 'command/exec/terminate', params: { processId: id } });
      force ||= setTimeout(forceClose, 4000);
    };
    const abort = () => stop(false);
    signal?.addEventListener('abort', abort, { once: true });
    deadline = setTimeout(() => fail('Codex Windows 沙箱初始化超时；命令未执行。'), 15_000);

    lines.on('line', (line) => {
      if (result || failure || line.length > 2_000_000) return;
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (message.id === 1 && !ready && !cancelled) {
        if (message.error || message.result?.platformOs !== 'windows') return fail('无法初始化 Codex Windows 沙箱，命令未执行。');
        send({ method: 'initialized' });
        send({ id: 2, method: 'windowsSandbox/readiness' });
      } else if (message.id === 2 && !launched && !cancelled) {
        if (message.result?.status !== 'ready') return fail('Codex MXC 沙箱不可用，命令未执行。请检查本机 Codex 和 Windows 支持。');
        ready = launched = true;
        clearTimeout(deadline); deadline = setTimeout(() => stop(true), duration);
        send({ id: 3, method: 'command/exec', params: { command: argv, cwd, permissionProfile: profile, processId: id,
          timeoutMs: duration + 1000, outputBytesCap: OUTPUT_LIMIT * 4, streamStdoutStderr: true, streamStdin: input !== undefined } });
        if (input !== undefined) send({ id: 4, method: 'command/exec/write', params: { processId: id, deltaBase64: Buffer.from(input).toString('base64'), closeStdin: true } });
      } else if (message.method === 'command/exec/outputDelta' && message.params?.processId === id) {
        const { stream, deltaBase64, capReached } = message.params;
        if (Object.hasOwn(decoding, stream) && typeof deltaBase64 === 'string') append(stream, decoding[stream].write(Buffer.from(deltaBase64, 'base64')));
        clipped ||= capReached === true;
      } else if (message.id === 3) {
        if (!Number.isInteger(message.result?.exitCode) && !cancelled && !timedOut) {
          return fail('Codex MXC 无法运行此命令，未降级执行。' + (message.error?.message ? ` ${String(message.error.message).slice(0, 400)}` : ''));
        }
        result = message.result || {};
        close();
      }
    });
    child.once('error', () => fail('无法启动 Codex CLI，受限命令未执行。'));
    child.once('close', async () => {
      clearTimeout(deadline); clearTimeout(force); clearTimeout(update); lines.close();
      signal?.removeEventListener('abort', abort);
      if (stopping) await stopping;
      append('stdout', decoding.stdout.end()); append('stderr', decoding.stderr.end());
      if (result?.stdout) append('stdout', result.stdout);
      if (result?.stderr) append('stderr', result.stderr);
      clearTimeout(update); publish();
      if (failure || !result && !cancelled && !timedOut) return reject(failure || new Error('Codex 沙箱提前退出；命令未改用普通 Shell。'));
      const exitCode = result?.exitCode ?? null;
      resolve({ ok: exitCode === 0 && !cancelled && !timedOut, exitCode, output, truncated: clipped || total > OUTPUT_LIMIT,
        cancelled, timedOut, ...(captureStreams ? streams : {}),
        ...(timedOut ? { error: `命令超过 ${duration / 1000} 秒，已停止。` } : cancelled ? { error: '命令已停止。已完成的文件修改仍然保留。' }
          : exitCode !== 0 ? { error: `沙箱内命令退出码：${exitCode}。未在沙箱外重试。` } : {}),
      });
    });
    if (signal?.aborted) abort();
    else send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'scodex_command_sandbox', version: '1.0.0' }, capabilities: { experimentalApi: true } } });
  });
}

module.exports = { runCodexSandbox };
