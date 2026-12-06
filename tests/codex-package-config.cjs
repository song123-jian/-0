const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const { createInterface } = require('node:readline');
const { promisify } = require('node:util');
const toml = require('@iarna/toml');

const root = path.resolve(__dirname, '..');
const release = path.join(root, 'release', 'round-1.3.81', 'cli-v0.170.0');
const pkg = path.join(release, 'package', 'vendor', 'x86_64-pc-windows-msvc');
const executable = path.join(pkg, 'bin', 'codex.exe');
const expectedHash = '8d06dc231dba649c7d48d3eecab239c452a1ac498c41dd6492a6f301b90a22ce';
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:CODEX|SCODEX|OPENAI|AZURE_OPENAI)_|(?:API_KEY|ACCESS_TOKEN)$/i.test(key)));
const script = path.join(path.dirname(root), 'start-scodex.ps1');

async function hash(file) {
  const sha = createHash('sha256');
  for await (const chunk of createReadStream(file)) sha.update(chunk);
  return sha.digest('hex');
}

async function readConfig(command, args, cwd, home) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: { ...env, CODEX_HOME: home }, windowsHide: true });
    const lines = createInterface({ input: child.stdout });
    const warnings = [];
    let initialized, config, fault, stderr = '';
    const timer = setTimeout(() => {
      child.kill(); child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy(); lines.close();
      reject(new Error('App-server did not complete initialization and configuration before the deadline'));
    }, 20_000);
    function send(...messages) { if (!child.stdin.destroyed) child.stdin.write(messages.map(message => JSON.stringify(message)).join('\n') + '\n'); }
    child.stdin.on('error', () => {});
    child.stderr.setEncoding('utf8').on('data', chunk => { if (stderr.length < 1000) stderr += chunk.slice(0, 1000 - stderr.length); });
    child.once('error', error => { fault = error; });
    lines.on('line', line => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (/config\/?[Ww]arning/.test(message.method || '')) warnings.push(String(message.params?.summary || '').slice(0, 240));
      if (message.id === 1) {
        if (message.error) { fault = new Error('initialize rejected: ' + message.error.message); child.stdin.end(); return; }
        initialized = message.result;
        send({ method: 'initialized' }, { id: 2, method: 'config/read', params: { cwd, includeLayers: false } });
      }
      if (message.id === 2) {
        if (message.error) fault = new Error('config/read rejected: ' + message.error.message);
        config = message.result?.config;
        child.stdin.end();
      }
    });
    child.once('close', code => {
      clearTimeout(timer); lines.close();
      if (fault) return reject(fault);
      if (code !== 0 || !initialized || !config) return reject(new Error('App-server closed without a configuration: ' + code + ' ' + stderr));
      const { sandbox_mode, approval_policy, web_search } = config;
      resolve({ sandbox_mode, approval_policy, web_search, warnings });
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'scodex-package-verification', version: '1.0.0' } } });
  });
}

async function main() {
  assert.equal(await hash(executable), expectedHash, 'Published executable identity');
  const reportPath = path.join(release, 'verification.json');
  await assert.rejects(fs.access(reportPath), { code: 'ENOENT' });
  const fixture = await fs.mkdtemp(path.join(release, 'cli-config-fixture-'));
  const home = path.join(fixture, 'home');
  const parent = path.join(fixture, 'project-a');
  const nested = path.join(parent, 'nested');
  const sibling = path.join(fixture, 'project-b');
  try {
    for (const item of [path.join(home, 'bin'), path.join(parent, '.scodex'), path.join(nested, '.scodex'), path.join(sibling, '.scodex')]) await fs.mkdir(item, { recursive: true });
    await fs.link(executable, path.join(home, 'bin', 'codex.exe'));
    await fs.copyFile(script, path.join(home, 'start-scodex.ps1'));
    const version = (await promisify(execFile)(executable, ['--version'], { env: { ...env, CODEX_HOME: home }, cwd: fixture, windowsHide: true, timeout: 15_000 })).stdout.trim();
    assert.equal(version, 'codex-cli 0.170.0');
    await fs.writeFile(path.join(home, 'config.toml'), toml.stringify({ projects: { [nested]: { trust_level: 'trusted' }, [sibling]: { trust_level: 'trusted' } } }));
    await fs.writeFile(path.join(home, 'codex-settings.json'), JSON.stringify({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', webSearch: 'disabled', workspaceDependencies: false }));
    await fs.writeFile(path.join(parent, '.scodex', 'codex-settings.json'), JSON.stringify({ sandboxMode: 'read-only' }));
    await fs.writeFile(path.join(nested, '.scodex', 'codex-settings.json'), JSON.stringify({ webSearch: 'live' }));
    await fs.writeFile(path.join(sibling, '.scodex', 'codex-settings.json'), JSON.stringify({ sandboxMode: 'workspace-write', approvalPolicy: 'on-request' }));
    const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const checks = [];
    const scenarios = [
      ['direct app-server', executable, ['--config', 'approval_policy="never"', '--config', 'sandbox_mode="read-only"', 'app-server'], nested, 'read-only', 'never', undefined],
      ['default / project A child', powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(home, 'start-scodex.ps1'), '-Profile', 'default', 'app-server'], nested, 'read-only', 'never', 'live'],
      ['aggregator-2 / project B', powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(home, 'start-scodex.ps1'), '-Profile', 'aggregator-2', 'app-server'], sibling, 'workspace-write', 'on-request', 'disabled'],
    ];
    for (const [name, command, args, cwd, sandbox, approval, search] of scenarios) {
      const observed = await readConfig(command, args, cwd, home);
      assert.equal(observed.sandbox_mode, sandbox, name + ': sandbox_mode');
      assert.equal(observed.approval_policy, approval, name + ': approval_policy');
      if (search !== undefined) assert.equal(observed.web_search, search, name + ': web_search');
      checks.push({ name, status: '成功', expected: { sandbox_mode: sandbox, approval_policy: approval, web_search: search }, observed });
      console.log(name + ' 完成');
    }
    await fs.rm(fixture, { recursive: true });
    await assert.rejects(fs.access(fixture), { code: 'ENOENT' });
    const report = { status: '成功', version, executable, sha256: expectedHash, launcherSha256: await hash(script), platform: process.platform, arch: process.arch, environment: 'Independent CODEX_HOME, synthetic parent/child and sibling projects, no model request', checks, fixtureRemoved: true };
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await fs.rm(fixture, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
