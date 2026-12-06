const assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { promisify } = require('node:util');

const release = path.resolve(__dirname, '../release/round-1.3.81/cli-v0.170.0');
const executable = path.join(release, 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe');
const expectedHash = '8d06dc231dba649c7d48d3eecab239c452a1ac498c41dd6492a6f301b90a22ce';

async function withAppServer(cwd, env, run) {
  const child = spawn(executable, ['app-server'], { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  const lines = createInterface({ input: child.stdout });
  let sequence = 0;
  let pending = null;
  const failPending = error => {
    if (!pending) return;
    const { reject, timer } = pending;
    pending = null;
    clearTimeout(timer);
    reject(error);
  };
  child.on('error', failPending);
  child.stdin.on('error', failPending);
  child.once('close', () => failPending(new Error('App server closed before its response')));
  lines.on('line', line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (!pending || message.id !== pending.id) return;
    if (message.error) {
      failPending(new Error(pending.method + ': ' + message.error.message));
      return;
    }
    const { resolve, timer } = pending;
    pending = null;
    clearTimeout(timer);
    resolve(message.result);
  });
  const send = message => child.stdin.write(JSON.stringify(message) + '\n');
  const request = (method, params) => new Promise((resolve, reject) => {
    assert.equal(pending, null, 'Requests must be sent one at a time');
    const id = ++sequence;
    const timer = setTimeout(() => failPending(new Error(method + ' did not reply before the deadline')), 20_000);
    pending = { id, method, timer, resolve, reject };
    send({ id, method, params });
  });
  let stopDeadline;
  try {
    await once(child, 'spawn');
    const result = await run(request, send);
    child.stdin.end();
    stopDeadline = setTimeout(() => child.kill(), 15_000);
    assert.deepEqual(await closed, { code: 0, signal: null }, 'App server closes normally after stdin EOF');
    return result;
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
    lines.close();
    clearTimeout(stopDeadline);
  }
}

async function seedThread(home, cwd, timestamp, text) {
  const id = randomUUID();
  const [year, month, day] = timestamp.slice(0, 10).split('-');
  const directory = path.join(home, 'sessions', year, month, day);
  const filename = 'rollout-' + timestamp.slice(0, 19).replaceAll(':', '-') + '-' + id + '.jsonl';
  const records = [
    {
      type: 'session_meta',
      payload: { id, session_id: id, timestamp, cwd, originator: 'codex', cli_version: '0.170.0', source: 'cli', model_provider: 'openai', history_mode: 'legacy' },
    },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } },
    { type: 'event_msg', payload: { type: 'user_message', message: text, kind: 'plain' } },
  ];
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, filename), records.map(record => JSON.stringify({ timestamp, ...record })).join('\n') + '\n');
  return id;
}

async function main() {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(executable)) hash.update(chunk);
  assert.equal(hash.digest('hex'), expectedHash, 'Published executable identity');
  const output = path.join(release, 'search-verification.json');
  await assert.rejects(fs.access(output), { code: 'ENOENT' });
  const fixture = await fs.mkdtemp(path.join(release, 'cli-search-fixture-'));
  const home = path.join(fixture, 'codex-home');
  const parent = path.join(fixture, 'project-a');
  const nested = path.join(parent, 'nested');
  const sibling = path.join(fixture, 'project-b');
  const query = 'find  "needle"\nunder\tC:\\docs';
  const env = { SystemRoot: process.env.SystemRoot, TEMP: fixture, TMP: fixture, USERPROFILE: home, CODEX_HOME: home };
  let version, checks;
  let testError;
  try {
    await Promise.all([home, nested, sibling].map(directory => fs.mkdir(directory, { recursive: true })));
    await fs.writeFile(path.join(home, 'config.toml'), 'approval_policy = "never"\nsandbox_mode = "read-only"\n');
    const started = await promisify(execFile)(executable, ['--version'], { cwd: parent, env, windowsHide: true, timeout: 10_000 });
    version = started.stdout.trim();
    assert.equal(version, 'codex-cli 0.170.0');
    await Promise.all([parent, nested, sibling].map(directory => fs.writeFile(path.join(directory, 'target.txt'), 'search fixture')));
    const matchingId = await seedThread(home, parent, '2025-01-02T10:00:00Z', query);
    const otherId = await seedThread(home, sibling, '2025-01-03T10:00:00Z', 'second project reference');
    checks = await withAppServer(parent, env, async (request, send) => {
      const initialized = await request('initialize', { clientInfo: { name: 'scodex-search-verification', version: '1.0.0' }, capabilities: { experimentalApi: true } });
      assert.equal(path.resolve(initialized.codexHome), home);
      send({ method: 'initialized' });
      const checks = [];
      const searchFiles = async (name, roots, expected) => {
        const { files } = await request('fuzzyFileSearch', { roots, query: 'target' });
        const observed = files.map(file => path.relative(fixture, path.resolve(file.root, file.path)).replaceAll('\\', '/')).sort();
        assert.deepEqual(observed, expected);
        checks.push({ name, status: '成功', expected, observed });
      };
      const scoped = ['project-a/nested/target.txt', 'project-a/target.txt'];
      await searchFiles('repeated parent and nested roots', [parent, nested, parent], scoped);
      await searchFiles('repeated nested and parent roots', [nested, parent, nested], scoped);
      await searchFiles('independent second project', [sibling], ['project-b/target.txt']);
      const searchThreads = async (name, searchTerm, threadId, cwd, snippet) => {
        const { data } = await request('thread/search', { searchTerm, limit: 10 });
        assert.deepEqual(data.map(item => [item.thread.id, path.resolve(item.thread.cwd), item.snippet]), [[threadId, cwd, snippet]]);
        checks.push({ name, status: '成功', searchTerm, observed: { snippet: data[0].snippet, project: path.basename(data[0].thread.cwd), total: data.length } });
      };
      await searchThreads('snippet for repeated spaces, newline and tab', query, matchingId, parent, 'find "needle" under C:\\docs');
      await searchThreads('separate matching thread in second project', 'second project reference', otherId, sibling, 'second project reference');
      return checks;
    });
  } catch (error) {
    testError = error;
    throw error;
  } finally {
    const [actual, allowed] = await Promise.all([fs.realpath(fixture), fs.realpath(release)]);
    assert.equal(path.dirname(actual), allowed);
    assert.ok(path.basename(actual).startsWith('cli-search-fixture-'));
    try {
      await fs.rm(actual, { recursive: true });
      await assert.rejects(fs.access(actual), { code: 'ENOENT' });
    } catch (error) {
      if (!testError) throw error;
      console.error('Synthetic fixture cleanup requires attention:', error.message);
    }
  }
  const result = { status: '成功', version, executable, sha256: expectedHash, platform: process.platform, arch: process.arch, environment: 'Isolated CODEX_HOME and two synthetic projects. No model calls.', checks, fixtureRemoved: true };
  await fs.writeFile(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ status: result.status, checks: checks.map(item => item.name), fixtureRemoved: result.fixtureRemoved }));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
