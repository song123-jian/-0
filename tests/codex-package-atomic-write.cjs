const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createInterface } = require('node:readline');
const toml = require('@iarna/toml');

const release = path.resolve(__dirname, '../release/round-1.3.81/cli-v0.170.0');
const executable = path.join(release, 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe');
const expectedHash = '8d06dc231dba649c7d48d3eecab239c452a1ac498c41dd6492a6f301b90a22ce';
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CODEX|SCODEX|OPENAI|AZURE_OPENAI)_|(?:API_KEY|ACCESS_TOKEN)$/i.test(key)));

async function withProcess(command, args, options, run) {
  const child = spawn(command, args, { ...options, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const readable = lines[Symbol.asyncIterator]();
  let timeout;
  const deadline = new Promise((_, reject) => {
    timeout = setTimeout(() => { child.kill(); reject(Error(path.basename(command) + ' did not complete before the deadline')); }, 22000);
  });
  let error;
  child.on('error', caught => { error = caught; });
  child.stdin.on('error', caught => { error = caught; });
  const nextLine = async () => {
    const { value, done } = await readable.next();
    if (done) throw error || Error(path.basename(command) + ' closed before sending its response');
    return value;
  };
  try {
    return await Promise.race([(async () => {
      const result = await run(nextLine, child.stdin);
      child.stdin.end();
      assert.deepEqual(await closed, { code: 0, signal: null });
      return result;
    })(), deadline]);
  } finally {
    clearTimeout(timeout);
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
    lines.close();
  }
}

async function appServer(cwd, home, use) {
  return withProcess(executable, ['app-server'], { cwd, env: { ...env, CODEX_HOME: home } }, async (read, stdin) => {
    let id = 0;
    const send = message => stdin.write(JSON.stringify(message) + '\n');
    const request = async (method, params) => {
      const target = ++id;
      send({ id: target, method, params });
      for (;;) {
        const reply = JSON.parse(await read());
        if (reply.id === target) return reply;
      }
    };
    const init = await request('initialize', { clientInfo: { name: 'scodex-atomic-write-verification', version: '1.0.0' } });
    assert.ok(init.result, init.error?.message);
    send({ method: 'initialized' });
    return use(request);
  });
}

async function heldReader(file, allowReplace, use) {
  const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const sharing = allowReplace ? '[IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete' : '[IO.FileShare]::Read';
  const script = '$ErrorActionPreference="Stop"; $f=[IO.File]::Open($env:SCODEX_FIXTURE_CONFIG,[IO.FileMode]::Open,[IO.FileAccess]::Read,(' + sharing + ')); try {[Console]::WriteLine("ready"); [void][Console]::ReadLine(); $reader=[IO.StreamReader]::new($f); [Console]::WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($reader.ReadToEnd())))} finally {$f.Dispose()}';
  return withProcess(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { cwd: path.dirname(file), env: { ...env, SCODEX_FIXTURE_CONFIG: file } }, async (read, stdin) => {
    assert.equal(await read(), 'ready');
    await use();
    stdin.write('read\n');
    return Buffer.from(await read(), 'base64').toString('utf8');
  });
}

async function main() {
  assert.equal(process.platform, 'win32');
  const sha = createHash('sha256');
  for await (const chunk of createReadStream(executable)) sha.update(chunk);
  assert.equal(sha.digest('hex'), expectedHash, 'Verify published CLI executable');
  const parent = await fs.realpath(release);
  assert.equal(path.normalize(parent).toLowerCase(), path.normalize(release).toLowerCase());
  const reportFile = path.join(parent, 'atomic-write-verification.json');
  await assert.rejects(fs.access(reportFile), { code: 'ENOENT' });
  const fixture = await fs.mkdtemp(path.join(parent, 'cli-atomic-write-fixture-'));
  const cwd = path.join(fixture, 'project');
  const home = path.join(fixture, 'home');
  const config = path.join(home, 'config.toml');
  const original = '# Retained comment\napproval_policy = "on-request"\n';
  const checks = [];
  try {
    await fs.mkdir(cwd); await fs.mkdir(home);
    await fs.writeFile(config, original, { flag: 'wx' });
    await appServer(cwd, home, async request => {
      const write = value => request('config/value/write', { keyPath: 'approval_policy', value, mergeStrategy: 'replace' });
      assert.equal(await heldReader(config, true, async () => {
        const reply = await write('never');
        assert.ok(reply.result, reply.error?.message);
        const current = await fs.readFile(config, 'utf8');
        assert.equal(toml.parse(current).approval_policy, 'never');
        assert.ok(current.includes('# Retained comment'));
      }), original, 'Already open handle must still read the entire old configuration');
      checks.push({ name: 'replace-while-reader-open', status: '成功', oldHandle: 'on-request', newPath: 'never' });
      const before = await fs.readFile(config, 'utf8');
      const temporaryFiles = async () => (await fs.readdir(home)).filter(name => name.startsWith('.tmp')).sort();
      const entries = await temporaryFiles();
      assert.equal(await heldReader(config, false, async () => {
        const reply = await write('on-request');
        assert.ok(reply.error, 'Replacing a target without delete sharing must be rejected');
        assert.equal(await fs.readFile(config, 'utf8'), before);
        assert.deepEqual(await temporaryFiles(), entries, 'No staged tempfile is left by the failed replacement');
      }), before);
      checks.push({ name: 'deny-delete-sharing-preserves-original', status: '成功', newPath: 'never', temporaryFilesRemoved: true });
    });
    const restarted = await appServer(cwd, home, request => request('config/read', { cwd, includeLayers: false }));
    assert.equal(restarted.result?.config?.approval_policy, 'never', restarted.error?.message);
    checks.push({ name: 'restart-loads-published-config', status: '成功', approvalPolicy: 'never' });
  } finally {
    const verified = await fs.realpath(fixture);
    assert.equal(path.dirname(verified), parent);
    assert.ok(path.basename(verified).startsWith('cli-atomic-write-fixture-'));
    await fs.rm(verified, { recursive: true });
  }
  await assert.rejects(fs.access(fixture), { code: 'ENOENT' });
  const result = { status: '成功', version: '0.170.0', executable, sha256: expectedHash, checks, fixtureRemoved: true };
  await fs.writeFile(reportFile, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(result));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
