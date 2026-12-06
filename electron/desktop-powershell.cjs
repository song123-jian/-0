const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

// The bundled script occupies one stdin line. The rest of the stream is request
// data (or the lifetime pipe for the Escape watcher). Keep it off the Windows
// process command line, whose length is limited even for a trusted script.
const bootstrap = Buffer.from([
  "$ErrorActionPreference = 'Stop'",
  '[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)',
  '[Console]::OutputEncoding = [Console]::InputEncoding',
  '$source = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadLine()))',
  '& ([ScriptBlock]::Create($source))',
].join('\n'), 'utf16le').toString('base64');

function startDesktopPowerShell(...files) {
  const source = files.map(file => fs.readFileSync(path.join(__dirname, file), 'utf8').replace(/^\uFEFF/, '')).join('\n');
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', bootstrap],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.on('error', () => {});
  child.stdin.write(Buffer.from(source, 'utf8').toString('base64') + '\n');
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  return child;
}

module.exports = { startDesktopPowerShell };
