import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const { CATALOG, copyBundledVerified, createWorkspaceTools, downloadVerified, extractZip } = createRequire(import.meta.url)('../electron/workspace-tools.cjs');

test('missing, corrupt and escaping tool manifests do not load external executables', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-tools-unit-'));
  try {
    const service = createWorkspaceTools(root);
    assert.deepEqual(await service.status(), { installed: false });
    assert.deepEqual(await service.environment({ PATH: 'original' }), { PATH: 'original' });
    await fs.mkdir(path.join(root, 'workspace-tools'));
    const manifest = path.join(root, 'workspace-tools', 'active.json');
    await fs.writeFile(manifest, '{');
    assert.match((await service.status()).error, /清单损坏/);
    await fs.writeFile(manifest, JSON.stringify({ version: 1, directory: '../outside' }));
    await assert.rejects(service.environment(), /路径无效/);
    const directory = 'runtime-' + crypto.randomUUID();
    await fs.symlink(os.tmpdir(), path.join(root, 'workspace-tools', directory), 'junction');
    await fs.writeFile(manifest, JSON.stringify({ version: 1, directory }));
    await assert.rejects(service.environment(), /外部目录/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('download integrity rejects altered bytes before tool extraction', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-tools-unit-'));
  const originalFetch = global.fetch;
  try {
    // Only the download transport is substituted; real filesystem/hash verification is exercised.
    global.fetch = async () => new Response('altered archive', { headers: { 'content-length': '15' } });
    await assert.rejects(downloadVerified({ url: 'https://example.invalid/archive', sha256: '0'.repeat(64) }, path.join(root, 'bad.zip')), /校验失败/);
    global.fetch = async () => new Response('known archive');
    const sha256 = crypto.createHash('sha256').update('known archive').digest('hex');
    assert.equal(await downloadVerified({ url: 'https://example.invalid/archive', sha256 }, path.join(root, 'good.zip')), 13);
  } finally { global.fetch = originalFetch; await fs.rm(root, { recursive: true, force: true }); }
});

test('MinGit downloads follow only a single redirect to the pinned release asset host', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-git-download-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const bytes = 'test archive';
  const item = { ...CATALOG.git, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
  const target = path.join(root, 'git.zip');
  const releaseAsset = 'https://release-assets.githubusercontent.com/fixture';
  let redirect = 'https://example.invalid/fixture';
  const fetchMock = t.mock.method(global, 'fetch', async request =>
    String(request) === item.url ? Response.redirect(redirect, 302) : new Response(bytes));
  await assert.rejects(downloadVerified(item, target), /重定向目标无效/);
  assert.equal(fetchMock.mock.callCount(), 1);
  await assert.rejects(fs.access(target), { code: 'ENOENT' });
  redirect = releaseAsset;
  assert.equal(await downloadVerified(item, target), bytes.length);
  assert.deepEqual(fetchMock.mock.calls.slice(1).map(call =>
    [String(call.arguments[0]), call.arguments[1].redirect]), [[item.url, 'manual'], [releaseAsset, 'error']]);
});

test('legacy workspaces keep Node and Python and managed Git is preferred after upgrade', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-legacy-tools-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const directory = 'runtime-' + crypto.randomUUID();
  const runtime = path.join(root, 'workspace-tools', directory);
  const node = path.join(runtime, CATALOG.node.directory, 'node.exe');
  const python = path.join(runtime, 'python', 'python.exe');
  const git = path.join(runtime, CATALOG.git.directory, 'cmd', 'git.exe');
  for (const executable of [node, python, git]) {
    await fs.mkdir(path.dirname(executable), { recursive: true });
    await fs.writeFile(executable, '');
  }
  const manifest = path.join(root, 'workspace-tools', 'active.json');
  const previous = JSON.stringify({ version: 1, directory });
  await fs.writeFile(manifest, previous);
  const tools = createWorkspaceTools(root);
  assert.equal(await tools.gitExecutable(), 'git');
  assert.equal((await tools.environment({ PATH: 'system' })).SCODEX_NODE, node);
  if (process.platform === 'win32' && process.arch === 'x64') {
    const failed = await tools.ensureBundled();
    assert.equal(failed.ok, false);
    assert.equal(failed.tools.installed, true);
    assert.equal(await fs.readFile(manifest, 'utf8'), previous);
  }
  await fs.writeFile(manifest, JSON.stringify({ version: 1, directory, gitVersion: CATALOG.git.version }));
  const env = await tools.environment({ PATH: 'system' });
  assert.equal(env.SCODEX_GIT, git);
  assert.equal(await tools.gitExecutable(), git);
  assert.ok(env.PATH.split(path.delimiter).indexOf(path.dirname(git)) < env.PATH.split(path.delimiter).indexOf('system'));
});

test('bundled tools are copied only after the pinned archive digest matches', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-tools-bundle-'));
  const bundle = path.join(root, 'bundle');
  await fs.mkdir(bundle);
  const contents = Buffer.from('known bundled archive');
  const item = { filename: 'node.zip', sha256: crypto.createHash('sha256').update(contents).digest('hex') };
  try {
    await fs.writeFile(path.join(bundle, item.filename), contents);
    const target = path.join(root, 'runtime-node.zip');
    assert.equal(await copyBundledVerified(item, bundle, target), contents.length);
    assert.deepEqual(await fs.readFile(target), contents);
    await fs.writeFile(path.join(bundle, item.filename), 'tampered archive');
    await assert.rejects(copyBundledVerified(item, bundle, path.join(root, 'rejected.zip')), /SHA-256/);
    await assert.rejects(fs.access(path.join(root, 'rejected.zip')));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('bundled archives extract to paths longer than the Win32 limit', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-tools-long-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const JSZip = createRequire(import.meta.url)('jszip');
  const zip = new JSZip();
  const name = 'node_modules/' + 'package/'.repeat(36) + 'index.cjs';
  const archive = path.join(root, 'fixture.zip');
  const destination = path.join(root, 'workspace-tools');
  zip.file(name, 'module.exports = true;');
  await fs.writeFile(archive, await zip.generateAsync({ type: 'nodebuffer' }), { flag: 'wx' });
  const target = path.join(destination, name);
  assert.ok(target.length > 260);
  await extractZip(archive, destination);
  assert.equal(await fs.readFile(target, 'utf8'), 'module.exports = true;');
  await assert.rejects(extractZip(archive, destination), { code: 'EEXIST' });
});
