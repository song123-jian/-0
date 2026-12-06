'use strict';
// Read-only same-thread credential-label audit. No network, no plaintext credential copies.
const fs = require('node:fs/promises');
const { existsSync, mkdtempSync } = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createDecipheriv, createHash, timingSafeEqual } = require('node:crypto');
const { app } = require('electron');
const { readFile: readRawFile } = require('original-fs').promises;
let profileKey;
let auditStage = 'initialization';
function inMemoryWindowsEncryption(localState) {
  const crypt = JSON.parse(localState.toString('utf8')).os_crypt;
  if (typeof crypt?.encrypted_key !== 'string' || crypt.app_bound_encrypted_key) throw new Error('incompatible Windows storage');
  const envelope = Buffer.from(crypt.encrypted_key, 'base64');
  if (envelope.subarray(0, 5).toString('ascii') !== 'DPAPI' || envelope.length > 4096) throw new Error('incompatible Windows storage');
  return {
    isEncryptionAvailable: () => true,
    decryptString(value) {
      if (!Buffer.isBuffer(value) || value.length <= 31 || value.subarray(0, 3).toString('ascii') !== 'v10') throw new Error('incompatible Windows credential');
      if (!profileKey) {
        const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
        const code = [
          "$ErrorActionPreference = 'Stop'", 'Add-Type -AssemblyName System.Security',
          '$buffer = New-Object IO.MemoryStream', '[Console]::OpenStandardInput().CopyTo($buffer)',
          '$key = [Security.Cryptography.ProtectedData]::Unprotect($buffer.ToArray(), $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)',
          '[Console]::OpenStandardOutput().Write($key, 0, $key.Length)', '[Array]::Clear($key, 0, $key.Length)',
        ].join('; ');
        const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', code],
          { input: envelope.subarray(5), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout: 7000, maxBuffer: 1024 });
        if (result.status !== 0 || result.stdout?.length !== 32) { result.stdout?.fill(0); throw new Error('Windows credential unavailable'); }
        profileKey = result.stdout;
      }
      const decipher = createDecipheriv('aes-256-gcm', profileKey, value.subarray(3, 15));
      decipher.setAuthTag(value.subarray(-16));
      const parts = [decipher.update(value.subarray(15, -16))];
      try { parts.push(decipher.final()); return parts.map(part => part.toString('utf8')).join(''); }
      finally { for (const part of parts) part.fill(0); }
    },
  };
}

const digest = data => createHash('sha256').update(data).digest('hex');
const expectedThread = '01a222b4-daf0-7a30-9774-479ce53508d8';
const authorizationPath = path.join('C:/Users/Administrator/.codex/sessions/2026/11/28', 'rollout-2026-11-28T23-10-07-' + expectedThread + '.jsonl');
const authorizationHash = 'a723d6d613ddebbdad7bc9be288f9fd20c143fc4e3746a2fc9da22a72be304ad';
const formalAsar = 'E:/GDP/Scodex/App/resources/app.asar';
const evidenceRoot = 'E:/GDP/Scodex/tests/regression/app-server-formal-migration/evidence';
// This scoped audit reads the confirmed user's binding file; never fall back to a relative path.
const configFile = path.resolve('C:/Users/Administrator/AppData/Roaming/scodex-workbench/model-connection.json');
const localStateFile = path.join(path.dirname(configFile), 'Local State');
const labels = ['GPT', 'Claude kiro', '聚合国模', 'Grok', 'Gemini'];
async function authorizedKeys() {
  let text;
  for (const line of (await fs.readFile(authorizationPath, 'utf8')).split('\n')) {
    if (!line.includes('sk-') || !line.includes('可以用真实密钥测试')) continue;
    let entry; try { entry = JSON.parse(line); } catch { continue; }
    const payload = entry.payload || {};
    const candidate = entry.type === 'event_msg' && payload.type === 'user_message' ? payload.message
      : entry.type === 'response_item' && payload.type === 'message' && payload.role === 'user'
        ? (payload.content || []).filter(part => part.type === 'input_text').map(part => part.text || '').join('\n') : null;
    if (typeof candidate === 'string' && digest(candidate) === authorizationHash) text = candidate;
  }
  if (!text) throw Error('authorization-not-confirmed');
  const matches = [...text.matchAll(/(sk-[a-f0-9]{64})\s+模型\s*([^\r\n\\]+)/g)];
  const keys = new Map(matches.map(match => [match[2].trim(), match[1]]));
  if (keys.size !== labels.length || labels.some(label => !keys.has(label))) throw Error('authorization-labels-not-confirmed');
  return keys;
}
async function main() {
  const [mode, reportArg] = process.argv.slice(2);
  if (mode !== '--audit-existing-bindings' || !reportArg || !path.isAbsolute(reportArg) || path.dirname(path.resolve(reportArg)).toLowerCase() !== path.resolve(evidenceRoot).toLowerCase()) throw Error('invalid-options');
  // Keep startup synchronous until the Electron flags and isolated profile are set.
  if (existsSync(reportArg)) throw Error('report-already-exists');
  const profile = mkdtempSync(path.join(evidenceRoot, 'scodex-key-label-audit-'));
  app.setPath('userData', profile); app.disableHardwareAcceleration(); await app.whenReady();
  auditStage = 'load-authorization-and-stored-bindings';
  const [rawConfig, localState, keys] = await Promise.all([fs.readFile(configFile), fs.readFile(localStateFile), authorizedKeys()]);
  const saved = JSON.parse(rawConfig.toString('utf8'));
  const encryption = inMemoryWindowsEncryption(localState);
  auditStage = 'load-formal-model-descriptors';
  const { MODEL_MODES, modeField } = require(path.join(formalAsar, 'electron/model-modes.cjs'));
  const rows = [];
  function equal(a, b) { const left = Buffer.from(a); const right = Buffer.from(b); try { return left.length === right.length && timingSafeEqual(left, right); } finally { left.fill(0); right.fill(0); } }
  for (const { id } of MODEL_MODES) {
    auditStage = 'compare-bound-' + id;
    const baseUrl = saved.config[modeField(id, 'baseUrl')];
    const origin = baseUrl ? new URL(baseUrl).origin : '';
    let encrypted = id === 'main' ? saved.encryptedKey : id === 'subagent' ? saved.encryptedSubagentKey : id === 'advisor' ? saved.encryptedAdvisorKey : saved.channelCredentials?.[id]?.encryptedKey;
    let keyOrigin = id === 'main' ? saved.keyOrigin : id === 'subagent' ? saved.subagentKeyOrigin : id === 'advisor' ? saved.advisorKeyOrigin : saved.channelCredentials?.[id]?.keyOrigin;
    let inherited = false;
    if (!encrypted && baseUrl === saved.config.baseUrl) { encrypted = saved.encryptedKey; keyOrigin = saved.keyOrigin; inherited = true; }
    if (!encrypted || keyOrigin !== (id === 'advisor' && !inherited ? baseUrl : origin)) throw Error('stored-origin-not-confirmed');
    let plain = encryption.decryptString(Buffer.from(encrypted, 'base64'));
    const matched = labels.filter(label => equal(plain, keys.get(label)));
    plain = null;
    rows.push({ route: id, baseUrl, model: saved.config[modeField(id, 'model')], enabled: saved.config[modeField(id, 'routeEnabled')] !== false, inheritedCredential: inherited, matchedUserLabels: matched });
  }
  keys.clear(); auditStage = 'verify-and-write-metadata';
  const configUnchanged = digest(rawConfig) === digest(await fs.readFile(configFile)) && digest(localState) === digest(await fs.readFile(localStateFile));
  const result = { status: configUnchanged ? '成功' : '未测试', scope: 'Read-only credential-label equivalence; zero HTTP requests; not provider availability acceptance.', formalAsarSha256: digest(await readRawFile(formalAsar)), authorizationMessageSha256: authorizationHash, configUnchanged, httpRequests: 0, plaintextCopiedToDisk: false, profile, routes: rows, recordedAt: new Date().toISOString() };
  await fs.writeFile(reportArg, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  return configUnchanged ? 0 : 1;
}
main().then(code => { profileKey?.fill(0); app.exit(code); }, error => { profileKey?.fill(0); const allowedReasons = ['invalid-options', 'report-already-exists', 'authorization-not-confirmed', 'authorization-labels-not-confirmed', 'stored-origin-not-confirmed', 'incompatible Windows storage', 'incompatible Windows credential', 'Windows credential unavailable']; console.error(JSON.stringify({ stage: auditStage, reason: allowedReasons.includes(error.message) ? error.message : 'unclassified', errorName: error.name, code: error.code || null })); app.exit(1); });
