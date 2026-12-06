const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');

async function hasAppServer(pid, minimum = 1) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid test process ID');
  const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const { stdout } = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    `Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid} AND Name = 'codex.exe'" | Where-Object {$_.CommandLine -like '* app-server *'} | Select-Object -ExpandProperty ExecutablePath`],
  { windowsHide: true, timeout: 5000 });
  const executable = path.resolve(__dirname, '../../bin/codex.exe').toLowerCase();
  return stdout.split(/\r?\n/u).filter(line => line.trim().toLowerCase() === executable).length >= minimum;
}

module.exports = { hasAppServer };
