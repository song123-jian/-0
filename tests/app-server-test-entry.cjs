'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function resolveAppServerExecutable({ env = process.env, projectRoot = process.cwd(), platform = process.platform } = {}) {
  const windows = platform === 'win32';
  const name = windows ? 'codex.exe' : 'codex';
  const valid = file => {
    // The engine spawns the CLI directly; npm's Windows .cmd shim requires a shell.
    if (windows && path.extname(file).toLowerCase() !== '.exe') return false;
    try {
      if (!fs.statSync(file).isFile()) return false;
      if (!windows) fs.accessSync(file, fs.constants.X_OK);
      return true;
    } catch { return false; }
  };
  const explicit = String(env.SCODEX_TEST_APP_SERVER || '').trim();
  if (explicit) {
    const resolved = path.resolve(explicit);
    if (!valid(resolved)) {
      throw new Error(`SCODEX_TEST_APP_SERVER points to a missing or non-executable CLI: ${resolved}. Use the native ${name} binary.`);
    }
    return resolved;
  }

  const candidates = [path.join(projectRoot, 'bin', name), path.resolve(projectRoot, '..', 'bin', name)];
  if (windows) {
    const localAppData = String(env.LOCALAPPDATA || '').trim();
    const installRoot = localAppData && path.join(localAppData, 'OpenAI', 'Codex', 'bin');
    if (installRoot) {
      try {
        const entries = fs.readdirSync(installRoot, { withFileTypes: true })
          .filter(entry => entry.isDirectory())
          .map(entry => entry.name)
          .sort()
          .reverse();
        for (const entry of entries) candidates.push(path.join(installRoot, entry, name));
      } catch { /* The installation root is optional. */ }
    }
  }

  const pathValue = String(env.Path || env.PATH || '');
  const pathEntries = pathValue.split(path.delimiter).map(entry => entry.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
  for (const directory of pathEntries) candidates.push(path.join(directory, name));
  const resolved = candidates.find(valid);
  if (resolved) return path.resolve(resolved);
  const searched = [path.join(projectRoot, 'bin', name), path.resolve(projectRoot, '..', 'bin', name),
    ...(windows ? ['<LOCALAPPDATA>\\OpenAI\\Codex\\bin\\<installation>\\codex.exe'] : []), '<PATH>/' + name];
  throw new Error(`No Codex CLI executable was found for the App Server tests. Set SCODEX_TEST_APP_SERVER to an existing executable or install codex on PATH. Searched: ${searched.join('; ')}`);
}

function checkAppServerExecutable(executable) {
  try {
    execFileSync(executable, ['--version'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
  } catch (error) {
    throw new Error(`Codex CLI preflight did not run successfully: ${executable} (${error.code ?? error.status ?? 'unknown'}). Set SCODEX_TEST_APP_SERVER to a working native binary.`, { cause: error });
  }
}

module.exports = { resolveAppServerExecutable, checkAppServerExecutable };
