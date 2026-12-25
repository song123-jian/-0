'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream } = process.versions.electron
  ? require('original-fs')
  : require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const { connect } = require('./agent-workflow-ui.cjs');

async function hashFile(file) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}

// NSIS portable launches Electron as a child from a temporary extraction root.
// The browser CDP endpoint is bound to this launch's unique loopback port.
async function identifyPackagedElectron(port, child, launcher, profile) {
  assert.ok(Number.isSafeInteger(port) && port > 0 && port <= 65535);
  assert.ok(Number.isSafeInteger(child?.pid) && child.pid > 0);
  const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.ok, true, 'Browser debugging endpoint must be available');
  const debuggerUrl = new URL((await response.json()).webSocketDebuggerUrl);
  assert.equal(debuggerUrl.origin, `ws://127.0.0.1:${port}`);
  const socket = new WebSocket(debuggerUrl.href);
  let pid;
  let timer;
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Browser debugging socket did not open')), 5000);
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', () => reject(new Error('Browser debugging socket failed')), { once: true });
    });
    const { processInfo } = await connect(socket).command('SystemInfo.getProcessInfo');
    pid = processInfo.find(process => process.type === 'browser')?.id;
    assert.ok(Number.isSafeInteger(pid) && pid > 0, 'Missing Electron browser PID');
  } finally {
    clearTimeout(timer);
    socket.close();
  }

  let executable = await fs.realpath(launcher);
  if (process.platform === 'win32') {
    const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const query = `[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" | Select-Object ExecutablePath,ParentProcessId,CommandLine | ConvertTo-Json -Compress`;
    const { stdout } = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command', query],
      { encoding: 'utf8', timeout: 10000, windowsHide: true });
    const runtime = JSON.parse(stdout);
    assert.ok(runtime.ExecutablePath && runtime.CommandLine?.includes(`--remote-debugging-port=${port}`)
      && runtime.CommandLine.includes(`--user-data-dir=${profile}`), 'Browser process must belong to the isolated launch');
    const runningPath = await fs.realpath(runtime.ExecutablePath);
    if (pid === child.pid) {
      assert.equal(runningPath.toLowerCase(), executable.toLowerCase(), 'Direct launch executable mismatch');
    } else {
      assert.equal(runtime.ParentProcessId, child.pid, 'Portable Electron must be the launcher child');
    }
    executable = runningPath;
  } else {
    assert.equal(pid, child.pid, 'Unexpected child executable for non-Windows package');
  }
  const asar = path.join(path.dirname(executable), 'resources', 'app.asar');
  return { pid, executable, asar, asarSha256: await hashFile(asar) };
}

module.exports = { hashFile, identifyPackagedElectron };
