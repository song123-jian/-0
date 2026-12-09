const { execFile } = require('node:child_process');
const path = require('node:path');

const prefix = Buffer.from('ScodexMoveDPAPI1\0');

function runDpapi(operation, data) {
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows',
    'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const command = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Security',
    '$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd())',
    "$purpose=[Text.Encoding]::UTF8.GetBytes('Scodex file move recovery v1')",
    'try {',
    '  $output=[Security.Cryptography.ProtectedData]::' + operation +
      '($bytes,$purpose,[Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '  [Console]::Out.Write([Convert]::ToBase64String($output))',
    '} finally {',
    '  [Array]::Clear($bytes,0,$bytes.Length)',
    '  if ($null -ne $output) { [Array]::Clear($output,0,$output.Length) }',
    '}',
  ].join('\n');
  const input = data.toString('base64');
  return new Promise((resolve, reject) => {
    const arg = Buffer.from(command, 'utf16le').toString('base64');
    const child = execFile(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', arg],
      { windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
        const output = stdout.trim();
        if (error || !output || !/^[A-Za-z0-9+/]+={0,2}$/.test(output)) {
          reject(Error('Windows 无法' + (operation === 'Protect' ? '保护' : '读取') + '批量移动恢复记录。'));
        } else resolve(Buffer.from(output, 'base64'));
      });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

function moveJournalEncryption(platformStorage) {
  if (process.platform !== 'win32') return platformStorage;
  // Protect each intent independently of Chromium writing its profile key.
  return {
    isEncryptionAvailable: () => true,
    async encryptString(value) {
      return Buffer.concat([prefix, await runDpapi('Protect', Buffer.from(value))]);
    },
    async decryptString(value) {
      if (!value.subarray(0, prefix.length).equals(prefix)) return platformStorage.decryptString(value);
      return (await runDpapi('Unprotect', value.subarray(prefix.length))).toString('utf8');
    },
  };
}

module.exports = { moveJournalEncryption };
