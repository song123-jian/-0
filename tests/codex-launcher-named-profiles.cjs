const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const { createHash } = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');
const toml = require('@iarna/toml');

const project = path.resolve(__dirname, '../..');
const release = path.resolve(__dirname, '../release/round-1.3.81/cli-v0.170.0');
const executable = path.join(release, 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe');
const publishedHash = '8d06dc231dba649c7d48d3eecab239c452a1ac498c41dd6492a6f301b90a22ce';
const launcherFiles = ['start-scodex.ps1', 'Scodex.cmd', 'Scodex-module-2.cmd'];
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(?:CODEX|SCODEX|OPENAI|AZURE_OPENAI|CHATGPT)_|(?:API_KEY|ACCESS_TOKEN)$/i.test(key)));

async function hash(file) {
  const digest = createHash('sha256');
  for await (const data of createReadStream(file)) digest.update(data);
  return digest.digest('hex');
}

async function prepareLauncher(home, binary) {
  await fs.mkdir(path.join(home, 'bin'), { recursive: true });
  await fs.copyFile(binary, path.join(home, 'bin', 'codex.exe'));
  for (const file of launcherFiles) await fs.copyFile(path.join(project, file), path.join(home, file));
}

function launch(launcher, args, cwd) {
  if (launcher.endsWith('.ps1')) {
    return spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', launcher, ...args, 'app-server'], { cwd, env, windowsHide: true });
  }
  return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', launcher, ...args, 'app-server'], { cwd, env, windowsHide: true });
}

async function openThread(launcher, cwd, args) {
  const child = launch(launcher, args, cwd);
  const lines = createInterface({ input: child.stdout });
  const closed = new Promise((resolve, reject) => {
    child.once('close', (code, signal) => resolve({ code, signal }));
    child.once('error', reject);
  });
  const pending = new Map();
  let diagnostic = '', next = 0;
  child.stdin.on('error', () => {});
  child.stderr.setEncoding('utf8').on('data', value => { diagnostic = (diagnostic + value).slice(-3000); });
  lines.on('line', line => {
    let response;
    try { response = JSON.parse(line); } catch { return; }
    pending.get(response.id)?.(response);
  });
  const send = value => child.stdin.write(JSON.stringify(value) + '\n');
  async function rpc(method, params) {
    const id = ++next;
    let timeout;
    try {
      return await Promise.race([
        new Promise(resolve => { pending.set(id, resolve); send({ id, method, params }); }),
        closed.then(exit => ({ error: { message: diagnostic.trim() || `${method}: launcher exited ${exit.code}` } })),
        new Promise((_, reject) => { timeout = setTimeout(() => reject(Error(`${method}: timed out`)), 12000); }),
      ]);
    } finally { clearTimeout(timeout); pending.delete(id); }
  }
  let config, thread, rejection;
  try {
    const initialized = await rpc('initialize', { clientInfo: { name: 'scodex-launcher-profile-verification', version: '1.0.0' }, capabilities: { experimentalApi: true } });
    if (initialized.error) rejection = initialized.error.message;
    else {
      send({ method: 'initialized' });
      config = (await rpc('config/read', { cwd, includeLayers: false })).result?.config;
      const admission = await rpc('thread/start', { cwd, ephemeral: true });
      thread = admission.result;
      rejection = admission.error?.message;
    }
  } finally {
    child.stdin.end();
    const timeout = setTimeout(() => child.kill(), 5000);
    try { await closed; } finally { clearTimeout(timeout); lines.close(); }
  }
  const { code, signal } = await closed;
  assert.equal(signal, null, 'Launcher and app-server exited normally');
  if (thread) assert.equal(code, 0, diagnostic);
  return { config, thread, rejection, code };
}

async function main() {
  assert.equal(await hash(executable), publishedHash, 'Versioned candidate identity');
  const output = path.join(release, 'launcher-profile-final-verification.json');
  await assert.rejects(fs.access(output), { code: 'ENOENT' });
  const fixture = await fs.mkdtemp(path.join(release, 'launcher-profile-fixture-'));
  const home = path.join(fixture, 'scodex-home');
  const legacy = path.join(fixture, 'legacy-home');
  const cases = [
    { folder: 'project-a', command: 'Scodex.cmd', profile: 'review_alpha', parent: ':workspace', sandbox: 'workspaceWrite', search: 'cached' },
    { folder: 'project-b', command: 'Scodex-module-2.cmd', profile: 'audit_beta', parent: ':read-only', sandbox: 'readOnly', search: 'disabled' },
  ];
  const report = { status: '成功', version: '0.170.0', executable, executableSha256: publishedHash, environment: 'Windows x64; original cmd entry points; isolated homes and two trusted Git projects; no model requests', checks: [] };
  const record = (name, evidence) => { report.checks.push({ name, status: '成功', evidence }); console.log('PASS ' + name); };
  try {
    await prepareLauncher(home, executable);
    report.launcherHashes = Object.fromEntries(await Promise.all(launcherFiles.map(async file => [file, await hash(path.join(home, file))])));
    assert.equal(execFileSync(path.join(home, 'bin/codex.exe'), ['--version'], { cwd: fixture, env: { ...env, CODEX_HOME: home }, encoding: 'utf8', windowsHide: true, timeout: 12000 }).trim(), 'codex-cli 0.170.0');
    const projects = {};
    for (const project of cases) {
      project.cwd = path.join(fixture, project.folder);
      projects[project.cwd] = { trust_level: 'trusted' };
      await fs.mkdir(path.join(project.cwd, '.codex'), { recursive: true });
      await fs.mkdir(path.join(project.cwd, '.scodex'));
      execFileSync('git.exe', ['init', '-q'], { cwd: project.cwd, env, windowsHide: true, timeout: 12000 });
      await fs.writeFile(path.join(project.cwd, '.codex/config.toml'), toml.stringify({ default_permissions: project.profile, permissions: { [project.profile]: { extends: project.parent } } }));
      await fs.writeFile(path.join(project.cwd, '.scodex/codex-settings.json'), JSON.stringify({ sandboxMode: 'read-only', approvalPolicy: 'on-request', webSearch: project.search, workspaceDependencies: false }));
    }
    await fs.writeFile(path.join(home, 'config.toml'), toml.stringify({ sandbox_mode: 'danger-full-access', projects }));
    for (const project of cases) {
      const launcher = path.join(home, project.command);
      for (const named of [false, true]) {
        const args = named ? ['-PermissionProfile', project.profile] : [];
        const { config, thread, rejection } = await openThread(launcher, project.cwd, args);
        assert.ok(thread, rejection);
        assert.equal(path.normalize(thread.cwd).toLowerCase(), project.cwd.toLowerCase());
        assert.equal(thread.approvalPolicy, 'on-request');
        assert.equal(config?.web_search, project.search);
        const profile = thread.activePermissionProfile ?? null;
        assert.deepEqual(profile, named ? { id: project.profile, extends: project.parent } : null);
        assert.equal(thread.sandbox?.type, named ? project.sandbox : 'readOnly');
        record(`${project.folder}: ${named ? 'named' : 'existing'} permission selection`, { launcher: project.command, profile, sandbox: thread.sandbox.type, approval: thread.approvalPolicy, webSearch: config.web_search });
      }
    }
    const beta = cases[1], betaLauncher = path.join(home, beta.command);
    const positional = await openThread(path.join(home, 'start-scodex.ps1'), beta.cwd, ['aggregator-2']);
    assert.ok(positional.thread, positional.rejection);
    assert.equal(positional.thread.sandbox?.type, 'readOnly');
    assert.equal(positional.config?.web_search, beta.search);
    record('Direct PowerShell invocation retains the positional profile argument', { launcher: 'start-scodex.ps1', project: beta.folder, sandbox: positional.thread.sandbox.type });

    const unknown = await openThread(betaLauncher, beta.cwd, ['-PermissionProfile', cases[0].profile]);
    assert.ok(!unknown.thread);
    assert.match(unknown.rejection, /permission|profile/i);
    record('A profile defined only in the other project is refused', { launcher: beta.command, project: beta.folder, threadCreated: false });
    const conflict = await openThread(betaLauncher, beta.cwd, ['-PermissionProfile', beta.profile, '--sandbox', 'workspace-write']);
    assert.equal(conflict.code, 2);
    assert.match(conflict.rejection, /Cannot combine -PermissionProfile/);
    record('An explicit competing sandbox flag is refused', { launcher: beta.command, exit: conflict.code });

    await prepareLauncher(legacy, path.join(project, 'bin/codex.exe'));
    const unsupported = await openThread(path.join(legacy, 'Scodex.cmd'), cases[0].cwd, ['-PermissionProfile', cases[0].profile]);
    assert.equal(unsupported.code, 2);
    assert.match(unsupported.rejection, /requires a stable Codex CLI 0\.170\.0 or newer/);
    record('The installed older CLI cannot enter named mode', { launcher: 'Scodex.cmd', exit: unsupported.code });
  } finally {
    const actual = await fs.realpath(fixture);
    assert.equal(path.dirname(actual), await fs.realpath(release));
    assert.match(path.basename(actual), /^launcher-profile-fixture-/);
    await fs.rm(actual, { recursive: true });
    await assert.rejects(fs.access(actual), { code: 'ENOENT' });
    report.fixtureRemoved = true;
  }
  await fs.writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(`${report.status} ${report.checks.length} checks`);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
