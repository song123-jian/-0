const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

// Auxiliary CLI operations must settle only after their child has exited.
// This is runtime state, not a persistent rules/configuration home.
async function withCodexRuntime({ configurationPath, environment = process.env }, operation) {
  const tempRoot = await fs.realpath(os.tmpdir());
  const home = await fs.mkdtemp(path.join(tempRoot, 'scodex-cli-runtime-'));
  try {
    const cliHome = path.join(home, '.codex');
    await fs.mkdir(cliHome);
    if (configurationPath) {
      let handle;
      try { handle = await fs.open(configurationPath, 'r'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (handle) {
        try {
          const stat = await handle.stat();
          if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw new Error('Scodex CLI 配置不是受支持的文本文件。');
          await fs.writeFile(path.join(cliHome, 'config.toml'), await handle.readFile(), { flag: 'wx', mode: 0o600 });
        } finally { await handle.close(); }
      }
    }
    const env = Object.fromEntries(Object.entries(environment).filter(([key]) => key.toUpperCase() !== 'CODEX_HOME'));
    Object.assign(env, { CODEX_HOME: cliHome, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: home, TMP: home });
    return await operation(env);
  } finally {
    const target = await fs.realpath(home);
    if (path.dirname(target) !== tempRoot || !path.basename(target).startsWith('scodex-cli-runtime-')) throw new Error('CLI 临时目录已变化，未执行清理。');
    await fs.rm(target, { recursive: true });
  }
}

module.exports = { withCodexRuntime };
