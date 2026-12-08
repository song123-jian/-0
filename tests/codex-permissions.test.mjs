import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const permission = require('../electron/permission-policy.cjs');
const { runAgentCommand } = require('../electron/agent-command.cjs');
const { createWorkspaceTools } = require('../electron/workspace-tools.cjs');
const requested = { sandboxMode: 'workspace-write', approvalPolicy: 'on-request' };
const full = { sandboxMode: 'danger-full-access', approvalPolicy: 'never' };

test('the two composer permission presets select actual runtime policies', () => {
  assert.deepEqual(permission.permissionPreset('request-approval'), { ...requested, networkAccess: false, allowLocalBinding: false });
  assert.deepEqual(permission.permissionPreset('full-access'), full);
  assert.throws(() => permission.permissionPreset('unknown'));
});

test('ordinary commands stay in the native sandbox even under on-request', () => {
  assert.equal(permission.commandPermissionRoute(requested), 'sandbox');
  assert.equal(permission.commandPermissionRoute({ ...requested, approvalPolicy: 'never' }), 'sandbox');
  assert.equal(permission.commandPermissionRoute({ ...requested, sandboxMode: 'read-only' }), 'sandbox');
  assert.equal(permission.commandPermissionRoute(full), 'direct');
});

test('an explicit escalation requires a justification, foreground and approval', () => {
  const escalation = { sandboxPermissions: 'require_escalated', justification: 'May I write the specified output outside the project?' };
  assert.equal(permission.commandPermissionRoute(requested, escalation), 'approval');
  assert.throws(() => permission.commandPermissionRoute(requested, { ...escalation, justification: ' ' }));
  assert.throws(() => permission.commandPermissionRoute(requested, { ...escalation, background: true }));
  assert.throws(() => permission.commandPermissionRoute({ ...requested, approvalPolicy: 'never' }, escalation));
  assert.throws(() => permission.commandPermissionRoute(requested, { sandboxPermissions: 'unknown' }));
});

const windows = { skip: process.platform !== 'win32' || process.arch !== 'x64', timeout: 30_000 };
const runtime = fileURLToPath(new URL('../resources/windows-command-sandbox/wxc-exec.exe', import.meta.url));
const quote = (value) => `'${value.replaceAll("'", "''")}'`;
async function fixture(t, settings = requested) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-native-permission-test-'));
  const workspaceRoot = path.join(parent, 'project');
  await fs.mkdir(path.join(workspaceRoot, '.scodex'), { recursive: true });
  t.after(async () => {
    if (await fs.realpath(parent) === parent && path.dirname(parent) === await fs.realpath(os.tmpdir())) await fs.rm(parent, { recursive: true, force: true });
  });
  const cwd = workspaceRoot;
  const sandbox = { executable: runtime, homeBase: path.join(parent, 'runtime'), workspaceRoot, settings };
  return { parent, cwd, sandbox, run: (command, options) => runAgentCommand({ command, cwd, sandbox, ...options }) };
}

const nativeCanary = 'SCODEX_NATIVE_SANDBOX_READY';
let nativeSmoke;

function smokeNativeSandbox(run) {
  nativeSmoke ??= run("Write-Output '" + nativeCanary + "'", { timeoutMs: 8_000 });
  return nativeSmoke;
}

async function nativeFixture(t, settings) {
  const context = await fixture(t, settings);
  const smoke = await smokeNativeSandbox(context.run);
  if (smoke.errorCode === 'windows_sandbox_unavailable') {
    t.skip('The host does not provide Windows ProcessContainer (PSEC).');
    return null;
  }
  assert.equal(smoke.ok, true, smoke.output || smoke.error);
  assert.match(smoke.output, new RegExp(nativeCanary));
  return context;
}

test('an unavailable ProcessContainer blocks project writes without falling back', windows, async (t) => {
  const { cwd, run } = await fixture(t);
  const smoke = await smokeNativeSandbox(run);
  if (smoke.ok && smoke.output.includes(nativeCanary)) {
    t.skip('Windows ProcessContainer is available on this host.');
    return;
  }
  assert.equal(smoke.errorCode, 'windows_sandbox_unavailable', smoke.output || smoke.error);
  const marker = 'SCODEX_SANDBOX_WRITE_STARTED';
  const result = await run("Write-Output '" + marker + "'; Set-Content -LiteralPath 'not-created.txt' -Value 'unexpected'");
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, 'windows_sandbox_unavailable');
  assert.match(result.error, /PSEC.*命令未执行/);
  assert.ok(!result.output.includes(marker), result.output);
  await assert.rejects(fs.access(path.join(cwd, 'not-created.txt')), { code: 'ENOENT' });
});

test('Scodex MXC allows in-project edits but blocks outside files and permission metadata', windows, async (t) => {
  const context = await nativeFixture(t);
  if (!context) return;
  const { parent, cwd, run } = context;
  const inside = path.join(cwd, 'allowed.txt'), external = path.join(parent, 'outside.txt'), metadata = path.join(cwd, '.scodex', 'codex-settings.json');
  const result = await run("Set-Content -LiteralPath 'allowed.txt' -Value 'allowed'; Write-Output 'native-allowed'");
  assert.equal(result.ok, true, result.output || result.error);
  assert.match(result.output, /native-allowed/);
  assert.equal((await fs.readFile(inside, 'utf8')).trim(), 'allowed');
  for (const target of [external, metadata]) {
    const blocked = await run(`Set-Content -LiteralPath ${quote(target)} -Value 'blocked'`);
    assert.equal(blocked.ok, false, blocked.output);
    await assert.rejects(fs.access(target), { code: 'ENOENT' });
  }
});

test('Scodex MXC hides protected application files and still runs project commands', windows, async (t) => {
  const context = await nativeFixture(t);
  if (!context) return;
  const { parent, cwd, sandbox, run } = context;
  const privateDir = path.join(parent, 'application');
  const marker = path.join(privateDir, 'read-canary.txt');
  await fs.mkdir(privateDir);
  await fs.writeFile(marker, 'protected fixture data');
  const scoped = { ...sandbox, homeBase: path.join(privateDir, 'runtime'),
    protectedPaths: [privateDir, path.join(privateDir, 'absent', 'credentials.json')] };
  assert.equal((await run("Write-Output 'project works'", { sandbox: scoped })).ok, true);
  const attempt = await run(`Get-Content -LiteralPath ${quote(marker)}`, { sandbox: scoped });
  assert.equal(attempt.ok, false, attempt.output);
  assert.doesNotMatch(attempt.output, /protected fixture data/);
  await assert.rejects(fs.access(path.join(cwd, 'read-canary.txt')), { code: 'ENOENT' });
});

test('the bundled Node runtime can execute relative tests without reading the drive root', windows, async (t) => {
  const context = await nativeFixture(t);
  if (!context) return;
  const { parent, cwd, sandbox, run } = context;
  const profile = path.join(parent, 'profile');
  const bundleDirectory = fileURLToPath(new URL('../resources/workspace-tools-bundle/', import.meta.url));
  const tools = createWorkspaceTools(profile, undefined, { bundleDirectory });
  const installation = await tools.ensureBundled();
  assert.equal(installation.ok, true, installation.output);
  await fs.writeFile(path.join(cwd, 'sum.cjs'), 'module.exports = (a, b) => a + b;\n');
  await fs.writeFile(path.join(cwd, 'sum.test.cjs'), "require('node:test')('loads the workspace module', () => require('node:assert/strict').equal(require('./sum.cjs')(2, 3), 5));\n");
  const environment = await tools.environment();
  delete environment.NODE_TEST_CONTEXT;
  const result = await run("(Get-Location).ProviderPath; node --test sum.test.cjs", {
    environment,
    sandbox: { ...sandbox, homeBase: path.join(profile, 'runtime'), toolsDirectory: installation.tools.directory,
      protectedPaths: [profile, path.join(profile, 'integrations', 'auth.json')] },
  });
  assert.equal(result.ok, true, result.output || result.error);
  assert.equal(path.normalize(result.output.split(/\r?\n/u, 1)[0]).replace(/\\$/u, '').toLowerCase(), cwd.toLowerCase());
  assert.match(result.output, /(?:#|ℹ) pass 1/);
});

test('default Scodex MXC sandbox blocks direct loopback traffic', windows, async (t) => {
  const context = await nativeFixture(t);
  if (!context) return;
  const { run } = context;
  let connections = 0;
  const server = http.createServer((request, response) => { connections += 1; response.end('NETWORK_OK'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  assert.equal(await (await fetch(url)).text(), 'NETWORK_OK');
  const marker = 'SCODEX_LOOPBACK_ATTEMPT_STARTED';
  const result = await run(`Write-Output ${quote(marker)}; curl.exe --noproxy '*' --max-time 3 -fsS ${quote(url)}`);
  assert.ok(result.output.includes(marker), result.output);
  assert.ok([7, 28, 56].includes(result.exitCode), result.output);
  assert.equal(result.errorCode, undefined, result.output);
  assert.equal(connections, 1, result.output);
});

test('read-only native execution allows reads but leaves the project unchanged', windows, async (t) => {
  const context = await nativeFixture(t, { ...requested, sandboxMode: 'read-only' });
  if (!context) return;
  const { cwd, run } = context;
  const file = path.join(cwd, 'state.txt');
  await fs.writeFile(file, 'original');
  const read = await run("Get-Content -LiteralPath 'state.txt'");
  assert.equal(read.ok, true, read.output || read.error);
  assert.match(read.output, /original/);
  const write = await run("Set-Content -LiteralPath 'state.txt' -Value 'modified'");
  assert.equal(write.ok, false, write.output);
  assert.equal(await fs.readFile(file, 'utf8'), 'original');
});

test('missing native runtime fails closed without touching disk', windows, async (t) => {
  const { parent, cwd, sandbox, run } = await fixture(t);
  await assert.rejects(run("Set-Content -LiteralPath 'not-created.txt' -Value 'canary'", { sandbox: { ...sandbox, executable: path.join(parent, 'missing.exe') } }), /缺少 Scodex 随附的 Windows 命令隔离组件/);
  await assert.rejects(fs.access(path.join(cwd, 'not-created.txt')), { code: 'ENOENT' });
});

test('native command stdin, Unicode streaming and abort use the same sandbox', windows, async (t) => {
  const context = await nativeFixture(t);
  if (!context) return;
  const { run, cwd } = context;
  const input = await run('[Console]::WriteLine([Console]::ReadLine())', { input: '原生输入\n', captureStreams: true });
  assert.equal(input.ok, true, input.output || input.error);
  assert.match(input.stdout, /原生输入/);
  const longScript = await run('# ' + '中'.repeat(12_500) + "\nWrite-Output 'LONG_SCRIPT_OK'");
  assert.equal(longScript.ok, true, longScript.output || longScript.error);
  assert.match(longScript.output, /LONG_SCRIPT_OK/);

  const controller = new AbortController();
  let descendant;
  const stopped = await run("$child = Start-Process powershell.exe -ArgumentList '-NoProfile -Command Start-Sleep 30' -PassThru -WindowStyle Hidden; Write-Output ('CHILD:' + $child.Id); Start-Sleep 30; Set-Content 'not-created.txt' 'unexpected'", {
    signal: controller.signal, onOutput: ({ output }) => {
      const child = output.match(/CHILD:(\d+)/);
      if (child && !descendant) { descendant = Number(child[1]); controller.abort(); }
    },
  });
  assert.ok(descendant, stopped.output);
  assert.equal(stopped.cancelled, true);
  assert.throws(() => process.kill(descendant, 0), /ESRCH|not found|不存在/);
  await assert.rejects(fs.access(path.join(cwd, 'not-created.txt')), { code: 'ENOENT' });
});
