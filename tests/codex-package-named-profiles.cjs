const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { createInterface } = require('node:readline');
const toml = require('@iarna/toml');

const release = path.resolve(__dirname, '../release/round-1.3.81/cli-v0.170.0');
const executable = path.join(release, 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe');
const sha256 = '8d06dc231dba649c7d48d3eecab239c452a1ac498c41dd6492a6f301b90a22ce';
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:CODEX|SCODEX|OPENAI|AZURE_OPENAI|CHATGPT)_|(?:API_KEY|ACCESS_TOKEN)$/i.test(key)));
const review = {
  extends: ':workspace', description: 'Project A review workspace',
  filesystem: { ':workspace_roots': { '.': 'write', reference: 'read', private: 'deny' } },
};
const audit = { extends: ':read-only', description: 'Project B audit workspace' };

async function withServer(cwd, home, check, overrides = []) {
  const child = spawn(executable, [...overrides, 'app-server'], { cwd, env: { ...env, CODEX_HOME: home }, windowsHide: true });
  const lines = createInterface({ input: child.stdout });
  const done = new Promise((resolve, reject) => {
    child.once('close', code => resolve(code));
    child.once('error', reject);
  });
  if (typeof child.pid !== 'number') { await done; throw new Error('App-server did not spawn'); }
  let active, id = 0, diagnostics = '';
  child.stdin.on('error', () => {});
  child.stderr.setEncoding('utf8').on('data', text => { if (diagnostics.length < 700) diagnostics += text.slice(0, 700 - diagnostics.length); });
  lines.on('line', line => {
    let response;
    try { response = JSON.parse(line); } catch { return; }
    if (response.id === active?.id) active?.resolve(response);
  });
  const send = message => child.stdin.write(JSON.stringify(message) + '\n');
  const rpc = async (method, params) => {
    let timer;
    const requestId = ++id;
    try {
      const response = await Promise.race([
        new Promise(resolve => { active = { id: requestId, resolve }; send({ id: requestId, method, params }); }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(Error(method + ' timed out')), 12000); }),
        done.then(code => { throw Error(method + ': app-server exited ' + code + ' ' + diagnostics); }),
      ]);
      if (response.error) throw Error(method + ': ' + response.error.message);
      return response.result;
    } finally { clearTimeout(timer); active = null; }
  };
  let result;
  try {
    await rpc('initialize', { clientInfo: { name: 'scodex-named-permissions-verification', version: '1.0.0' }, capabilities: { experimentalApi: true } });
    send({ method: 'initialized' });
    result = await check(rpc);
  } finally {
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 4500);
    try { await done; } finally { clearTimeout(timer); lines.close(); }
  }
  assert.equal(await done, 0, 'App-server exited cleanly');
  return result;
}

async function main() {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(executable)) hash.update(bytes);
  assert.equal(hash.digest('hex'), sha256, 'Candidate identity');
  const output = path.join(release, 'named-profile-verification.json');
  await assert.rejects(fs.access(output), { code: 'ENOENT' });
  const fixture = await fs.mkdtemp(path.join(release, 'named-profile-fixture-'));
  const home = path.join(fixture, 'home');
  const a = path.join(fixture, 'project-a');
  const b = path.join(fixture, 'project-b');
  const cases = [[a, 'review_workspace', review, 'audit_workspace'], [b, 'audit_workspace', audit, 'review_workspace']];
  const report = { status: '成功', version: '', executable, executableSha256: sha256, environment: 'Windows x64, named TOML profiles in two trusted isolated projects, direct candidate app-server, no model request or tool execution', checks: [] };
  try {
    await fs.mkdir(home);
    for (const [cwd, id, profile] of cases) {
      const dir = path.join(cwd, '.codex');
      await fs.mkdir(dir, { recursive: true });
      execFileSync('git.exe', ['init', '-q'], { cwd, env, windowsHide: true });
      await fs.writeFile(path.join(dir, 'config.toml'), toml.stringify({ default_permissions: id, permissions: { [id]: profile } }));
    }
    await fs.mkdir(path.join(a, 'reference'));
    await fs.mkdir(path.join(a, 'private'));
    await fs.writeFile(path.join(home, 'config.toml'), toml.stringify({ approval_policy: 'never', projects: { [a]: { trust_level: 'trusted' }, [b]: { trust_level: 'trusted' } } }));
    report.version = execFileSync(executable, ['--version'], { cwd: fixture, env: { ...env, CODEX_HOME: home }, windowsHide: true, timeout: 12000 }).toString().trim();
    assert.equal(report.version, 'codex-cli 0.170.0');
    for (const [cwd, id, profile, sibling] of cases) {
      await withServer(cwd, home, async rpc => {
        const { config } = await rpc('config/read', { cwd, includeLayers: false });
        const { data } = await rpc('permissionProfile/list', { cwd });
        assert.equal(config.default_permissions, id);
        const loaded = config.permissions[id];
        assert.equal(loaded.extends, profile.extends);
        assert.equal(loaded.description, profile.description);
        assert.deepEqual(loaded.filesystem?.[':workspace_roots'] ?? null, profile.filesystem?.[':workspace_roots'] ?? null);
        assert.equal(Object.hasOwn(config.permissions, sibling), false);
        assert.ok(data.some(item => item.id === id && item.allowed && item.description === profile.description));
        assert.ok(!data.some(item => item.id === sibling));
        const summarize = ({ extends: parent, description, filesystem }) => ({ extends: parent, description, rules: filesystem?.[':workspace_roots'] ?? null });
        report.checks.push({ name: path.basename(cwd) + ' project config and profile list', status: '成功', expected: { defaultPermissions: id, profile: summarize(profile), siblingAbsent: true }, actual: { defaultPermissions: config.default_permissions, profile: summarize(loaded), siblingAbsent: true } });
        if (cwd === a) {
          await assert.rejects(rpc('thread/start', { cwd, ephemeral: true }), /windows unelevated restricted-token sandbox cannot enforce deny-read restrictions directly; refusing to run unsandboxed/);
          report.checks.push({ name: 'unsupported deny rule fails closed', status: '成功', expected: 'refuse admission without enforceable deny-read', actual: 'Windows restricted-token sandbox rejected thread creation' });
        } else {
          const start = await rpc('thread/start', { cwd, ephemeral: true });
          assert.equal(start.cwd.toLowerCase(), cwd.toLowerCase());
          assert.deepEqual(start.activePermissionProfile, { id, extends: profile.extends });
          assert.equal(start.sandbox?.type, 'readOnly');
          report.checks.push({ name: 'admit named read-only profile', status: '成功', expected: { id, extends: ':read-only', sandbox: 'readOnly' }, actual: { ...start.activePermissionProfile, sandbox: start.sandbox.type }, project: path.basename(cwd) });
        }
      });
      console.log('Verified project isolation for ' + id);
    }
  } finally {
    const [actual, parent] = await Promise.all([fs.realpath(fixture), fs.realpath(release)]);
    assert.equal(path.dirname(actual), parent);
    assert.match(path.basename(actual), /^named-profile-fixture-/);
    await fs.rm(actual, { recursive: true });
    await assert.rejects(fs.access(actual), { code: 'ENOENT' });
    report.fixtureRemoved = true;
  }
  await fs.writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(`${report.status} ${report.checks.length} checks`);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
