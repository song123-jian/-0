const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { version } = require('../package.json');

const programFiles = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
const vswhere = path.join(programFiles, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
const installation = execFileSync(vswhere, ['-latest', '-products', '*', '-requires',
  'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'], { encoding: 'utf8' }).trim();
if (!installation) throw new Error('Visual Studio C++ x64 and the Windows SDK are required to build desktop capture.');
const output = path.join(__dirname, '..', 'release', 'offline-installer-' + version, 'desktop-capture-build');
fs.mkdirSync(output, { recursive: true });
const command = [
  'call "%SCODEX_CAPTURE_BUILD_ENV%" >nul',
  'cl /nologo /std:c++20 /EHsc /O2 /MT /utf-8 /DWIN32_LEAN_AND_MEAN /DNOMINMAX "%SCODEX_CAPTURE_BUILD_SOURCE%"' +
    ' /Foscodex-desktop-capture.obj /Fescodex-desktop-capture.exe /link d3d11.lib dwmapi.lib windowsapp.lib windowscodecs.lib ole32.lib user32.lib',
].join(' && ');
const result = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + command + '"'], {
  cwd: output,
  env: {
    ...process.env,
    SCODEX_CAPTURE_BUILD_ENV: path.join(installation, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat'),
    SCODEX_CAPTURE_BUILD_SOURCE: path.join(__dirname, 'desktop-capture.cpp'),
  },
  stdio: 'inherit', windowsVerbatimArguments: true, windowsHide: true,
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
