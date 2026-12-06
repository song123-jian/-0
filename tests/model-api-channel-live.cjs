'use strict';
// Live, synthetic App Server tool-roundtrip only. Never writes saved config or prints credentials.
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const rawFs = require('original-fs').promises;
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createDecipheriv, createHash } = require('node:crypto');
const { app, net } = require('electron');
async function main() {
const root = path.resolve(__dirname, '../..');
const source = path.join(root, 'Scodex-source-app-server-1.3.115');
const evidence = path.join(root, 'tests/regression/model-api-channels/evidence');
const report = path.resolve(process.argv[2] || '');
assert.equal(path.dirname(report), evidence);
assert.equal(require('node:fs').existsSync(report), false);
const configFile = path.join(process.env.APPDATA, 'scodex-workbench/model-connection.json');
const localStateFile = path.join(process.env.APPDATA, 'scodex-workbench/Local State');
const configBytes = await rawFs.readFile(configFile), stateBytes = await rawFs.readFile(localStateFile);
const configHash = createHash('sha256').update(configBytes).digest('hex');
const stateHash = createHash('sha256').update(stateBytes).digest('hex');
const cli = path.join(root, 'bin/codex.exe'), archive = path.join(root, 'App/resources/app.asar');
const asarHash = createHash('sha256').update(await rawFs.readFile(archive)).digest('hex');
const cliHash = createHash('sha256').update(await rawFs.readFile(cli)).digest('hex');
assert.equal(asarHash, '842cbd3addd323d76fb70ea8f57e4947fd820ef8b12959d0264186e2c71f1d80');
const crypt = JSON.parse(stateBytes.toString('utf8')).os_crypt;
assert.ok(crypt?.encrypted_key && !crypt.app_bound_encrypted_key);
const envelope = Buffer.from(crypt.encrypted_key, 'base64');
assert.equal(envelope.subarray(0, 5).toString('ascii'), 'DPAPI');
let profileKey;
const clean = value => String(value ?? '').replace(/sk-[\w-]{12,}/gi, '[credential]').replace(/Bearer\s+[^\s"\\]+/gi, 'Bearer [credential]').slice(0, 500);
const encryption = {
  isEncryptionAvailable: () => true,
  decryptString(value) {
    assert.ok(Buffer.isBuffer(value) && value.length > 31 && value.subarray(0, 3).toString() === 'v10');
    if (!profileKey) {
      const script = "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$b=New-Object IO.MemoryStream;[Console]::OpenStandardInput().CopyTo($b);$k=[Security.Cryptography.ProtectedData]::Unprotect($b.ToArray(),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::OpenStandardOutput().Write($k,0,$k.Length);[Array]::Clear($k,0,$k.Length)";
      const result = spawnSync(path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], { input: envelope.subarray(5), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, timeout: 7000, maxBuffer: 1024 });
      assert.equal(result.status, 0); assert.equal(result.stdout.length, 32); profileKey = result.stdout;
    }
    const decipher = createDecipheriv('aes-256-gcm', profileKey, value.subarray(3, 15));
    decipher.setAuthTag(value.subarray(-16)); const parts = [decipher.update(value.subarray(15, -16))];
    try { parts.push(decipher.final()); return Buffer.concat(parts).toString('utf8'); }
    finally { parts.forEach(part => part.fill(0)); }
  },
};
const profiles = new Map([['mode6', { mode: 'mode6', model: 'grok-4.6', protocol: 'responses' }], ['subagent', { mode: 'subagent', model: 'claude-sonnet-5-5', protocol: 'anthropic' }]]);
const requested = process.argv.slice(3);
assert.ok(requested.length && new Set(requested).size === requested.length && requested.every(mode => profiles.has(mode)));
const profile = fsSync.mkdtempSync(path.join(evidence, 'api-channel-profile-'));
app.setPath('userData', profile); await app.whenReady();
const { createModelConnection } = require(path.join(source, 'electron/model-connection.cjs'));
const { runAppServerTask } = require(path.join(source, 'electron/app-server-engine.cjs'));
const { createModelFetch } = require(path.join(source, 'electron/model-fetch.cjs'));
const { modeField } = require(path.join(source, 'electron/model-modes.cjs'));
const fetchImpl = createModelFetch(net);
const connection = createModelConnection(configFile, { encryption, fetchImpl, runConnectionTask: options => runAppServerTask({ ...options, executable: cli, fetchImpl }) });
const saved = await connection.get(); assert.ok(!saved.error);
const checks = [];
let step = 'initialization';
try {
  for (const role of requested) {
    const spec = profiles.get(role); step = role + ':preflight';
    assert.equal(saved[modeField(role, 'baseUrl')], 'https://catbee.online/v1');
    assert.equal(saved[modeField(role, 'model')], spec.model);
    assert.equal(saved[role + 'CredentialSource'], 'Windows 加密凭据');
    const input = { ...saved, verifyTools: true, [modeField(role, 'apiProtocol')]: spec.protocol, [modeField(role, 'reasoningEffort')]: '' };
    step = role + ':app-server-tool-roundtrip';
    const result = await connection.test(input, role);
    const check = { role, model: spec.model, apiProtocol: spec.protocol, httpStatus: result.httpStatus || null,
      toolVerified: result.toolVerified === true, replyExact: result.reply === '你好', reply: clean(result.reply),
      passed: result.status === 'succeeded' && result.toolVerified === true && result.reply === '你好', transport: result.transport || '' };
    checks.push(check);
  }
  const configUnchanged = configHash === createHash('sha256').update(await rawFs.readFile(configFile)).digest('hex') && stateHash === createHash('sha256').update(await rawFs.readFile(localStateFile)).digest('hex');
  const sameBuild = asarHash === createHash('sha256').update(await rawFs.readFile(archive)).digest('hex') && cliHash === createHash('sha256').update(await rawFs.readFile(cli)).digest('hex');
  assert.ok(configUnchanged && sameBuild);
  await fs.writeFile(report, JSON.stringify({ status: '成功', purpose: 'Live API-channel diagnostic through actual App Server; exact connection-probe effect and final message', version: '1.3.120', asarSha256: asarHash, cliSha256: cliHash, configUnchanged, sameBuild, checks, note: 'No user prompt, business tool, route enable, credential write, or automatic fallback. Failed checks remain failures.', recordedAt: new Date().toISOString() }, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ status: '成功', checks: checks.map(({ role, model, apiProtocol, httpStatus, toolVerified, replyExact, passed }) => ({ role, model, apiProtocol, httpStatus, toolVerified, replyExact, passed })), configUnchanged, sameBuild, report }));
  if (checks.some(check => !check.passed)) process.exitCode = 2;
} catch (error) {
  const configUnchanged = configHash === createHash('sha256').update(await rawFs.readFile(configFile)).digest('hex') && stateHash === createHash('sha256').update(await rawFs.readFile(localStateFile)).digest('hex');
  await fs.writeFile(report, JSON.stringify({ status: '未测试（已执行，尚未通过验收）', purpose: 'Live API-channel diagnostic failed at boundary; no credentials or response body stored', version: '1.3.120', asarSha256: asarHash, cliSha256: cliHash, configUnchanged, sameBuild: asarHash === createHash('sha256').update(await rawFs.readFile(archive)).digest('hex') && cliHash === createHash('sha256').update(await rawFs.readFile(cli)).digest('hex'), failure: { step, name: error.name, message: clean(error.message) }, checks, recordedAt: new Date().toISOString() }, null, 2) + '\n', { flag: 'wx' });
  console.error('LIVE_CHANNEL_STOPPED=' + step + ' [' + error.name + '] ' + clean(error.message)); process.exitCode = 2;
} finally { profileKey?.fill(0); }
}
main().then(() => app.exit(process.exitCode || 0), error => { const detail = String(error?.message || '').replace(/sk-[\w-]{12,}/gi, '[credential]').replace(/Bearer\s+[^\s"\\]+/gi, 'Bearer [credential]').slice(0, 500); console.error('LIVE_CHANNEL_SETUP_FAILED [' + error.name + '] ' + detail); app.exit(1); });
