'use strict';

const fs = require('node:fs/promises');
const { existsSync, mkdtempSync } = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createDecipheriv, createHash } = require('node:crypto');
const { app, net } = require('electron');
const { readFile: readRawFile } = require('original-fs').promises;

const root = path.resolve(__dirname, '../..');
const source = path.resolve(__dirname, '..');
const asar = process.env.SCODEX_BOUND_ASAR || path.join(source, 'release/app-server-diagnostics-preview/win-unpacked/resources/app.asar');
const formalAsar = path.join(root, 'App/resources/app.asar');
if (!path.isAbsolute(asar) || path.basename(asar) !== 'app.asar'
  || (!path.resolve(asar).startsWith(source + path.sep) && path.resolve(asar) !== path.resolve(formalAsar))) throw new Error('invalid bound package');
const cli = path.join(root, 'bin/codex.exe');
const sampleTokens = Number(process.env.SCODEX_BOUND_SAMPLE_TOKENS || 256);
if (![256, 1024].includes(sampleTokens)) throw new Error('invalid sample token budget');
const base = 'https://catbee.online/v1';
const lanes = [
  ['main', 'gpt-6.2-sol'], ['subagent', 'claude-sonnet-5-5'], ['advisor', 'gemini-3-flash'], ['mode4', 'kimi-k3.1-pro'],
  ['mode5', 'glm-5.3'], ['mode6', 'grok-4.6'],
];
const configFile = path.join(process.env.APPDATA || '', 'scodex-workbench/model-connection.json');
const localStateFile = path.join(path.dirname(configFile), 'Local State');
const encryptionSource = '\u0057indows \u52a0\u5bc6\u51ed\u636e';
const hello = '\u4f60\u597d';
const catalogOnly = process.env.SCODEX_BOUND_CATALOG_ONLY === '1';
const nonstreamDiagnostic = process.env.SCODEX_BOUND_DIAGNOSTIC_MODE === 'nonstream';
const repairPlanPath = process.env.SCODEX_BOUND_REPAIR_PLAN || '';
const candidateModels = new Map();
let stage = 'initialization';
let profileKey;

// Read Chromium's user-bound Windows key through DPAPI without seeding a second profile.
function inMemoryWindowsEncryption(localState) {
  const crypt = JSON.parse(localState.toString('utf8')).os_crypt;
  if (typeof crypt?.encrypted_key !== 'string' || crypt.app_bound_encrypted_key) throw new Error('incompatible Windows storage');
  const envelope = Buffer.from(crypt.encrypted_key, 'base64');
  if (envelope.subarray(0, 5).toString('ascii') !== 'DPAPI' || envelope.length > 4096) throw new Error('incompatible Windows storage');
  return {
    isEncryptionAvailable: () => true,
    dispose() { profileKey?.fill(0); profileKey = undefined; },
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

async function main() {
  // Read only the existing matching bindings. Never accept a credential on the command line.
  const [enable, reportArg, ...requested] = process.argv.slice(2);
  if (enable !== '--test-bound-gateway' || !reportArg || !path.isAbsolute(reportArg) || !requested.length
    || new Set(requested).size !== requested.length || requested.some(role => !lanes.some(lane => lane[0] === role))) throw new Error('invalid options');
  if (nonstreamDiagnostic && (catalogOnly || requested.some(role => !['subagent', 'mode6'].includes(role)))) throw new Error('nonstream diagnostic restricted to the two unverified routes');
  const report = path.resolve(reportArg);
  if (existsSync(report)) throw new Error('report exists');
  const profile = mkdtempSync(path.join(path.dirname(report), 'scodex-bound-profile-'));
  app.setPath('userData', profile);
  app.disableHardwareAcceleration();
  await app.whenReady();

  stage = 'load-bound-package';
  const load = name => require(path.join(asar, 'electron', name + '.cjs'));
  const { createModelConnection } = load('model-connection');
  const { runAppServerTask } = load('app-server-engine');
  const { createModelFetch } = load('model-fetch');
  const { modeField } = load('model-modes');
  const { evaluatePermission } = load('permission-policy');
  stage = 'check-local-bindings';
  const hash = async file => createHash('sha256').update(await readRawFile(file)).digest('hex');
  const before = await hash(configFile);
  const storageBaseline = await readRawFile(localStateFile);
  const packageHash = await hash(asar);
  const cliHash = await hash(cli);
  const permissionSettings = JSON.parse(await fs.readFile(path.join(root, 'codex-settings.json'), 'utf8'));
  const gatewayAllowed = evaluatePermission(permissionSettings, { operation: 'network', hostname: new URL(base).hostname }).decision === 'allow';
  const created = () => ({ runs: 0, attempts: 0, http: [], transports: [], protocols: [] });
  const realFetch = createModelFetch(net);
  let roleCase;
  let probe;
  let outcome;
  const connection = createModelConnection(configFile, {
    encryption: inMemoryWindowsEncryption(storageBaseline),
    runConnectionTask: options => {
      outcome.runs++;
      return runAppServerTask({ ...options, connection: { ...options.connection, maxOutputTokens: sampleTokens }, executable: cli, emit: event => {
        if (event.type === 'request-metrics' && ['none', 'native', 'json'].includes(event.toolProtocol)) outcome.protocols.push(event.toolProtocol);
        options.emit?.(event);
      } });
    },
    fetchImpl: async (url, options) => {
      if (catalogOnly) {
        if (!gatewayAllowed || url !== base + '/models' || options.method && options.method !== 'GET' || options.redirect !== 'error' || outcome.attempts >= 1 || !options.headers.authorization.startsWith('Bearer ')) throw new Error('bound catalog request refused');
        outcome.attempts++; const response = await realFetch(url, { ...options, allowTransportFallback: false }); outcome.http.push(response.status); return response;
      }
      const wire = JSON.parse(options.body);
      if (!gatewayAllowed || url !== base + '/chat/completions' || options.method !== 'POST' || options.redirect !== 'error'
        || options.allowTransportFallback !== false || wire.model !== roleCase[1] || wire.stream !== true || wire.max_tokens !== sampleTokens
        || wire.reasoning_effort !== undefined || wire.temperature !== undefined || outcome.attempts >= (probe ? 4 : 1) || !options.headers.authorization.startsWith('Bearer ')
        || (!probe && (wire.tools || wire.messages.length !== 1 || wire.messages[0].role !== 'user' || wire.messages[0].content !== hello))
        || (probe && (!wire.messages[0]?.content.includes('connection_probe') || wire.messages[1]?.content !== hello
          || (wire.tools && (wire.tools.length !== 1 || wire.tools[0].function?.name !== 'connection_probe'))))) throw new Error('bound request refused');
      outcome.attempts++;
      const response = await realFetch(url, { ...options, ...(nonstreamDiagnostic ? { body: JSON.stringify({ ...wire, stream: false }) } : {}), onTransportAttempt: detail => {
        if (['system', 'direct'].includes(detail.transport)) outcome.transports.push(detail.transport);
        options.onTransportAttempt?.(detail);
      } });
      outcome.http.push(response.status);
      const shape = { contentType: (response.headers.get('content-type') || '').split(';')[0], events: 0, contentChars: 0, reasoningChars: 0, toolCalls: 0, finishReasons: [], error: false, errorHints: [] };
      (outcome.shapes ||= []).push(shape);
      if (!response.body) return response;
      let pending = ''; const decoder = new TextDecoder();
      function record(line) {
        const raw = line.startsWith('data:') ? line.slice(5).trim() : line.trim(); if (!raw || raw === '[DONE]') return;
        let item; try { item = JSON.parse(raw); } catch { return; }
        shape.events++; if (item.error) { shape.error = true; const text = JSON.stringify(item.error); shape.errorHints = ['temperature','max_tokens','reasoning','model','quota','budget','permission'].filter(h => text.toLowerCase().includes(h)); }
        for (const choice of item.choices || []) { const delta = choice.delta || choice.message || {}; shape.contentChars += typeof delta.content === 'string' ? delta.content.length : 0; shape.reasoningChars += typeof delta.reasoning_content === 'string' ? delta.reasoning_content.length : 0; shape.toolCalls += (delta.tool_calls || []).length;
          if (choice.finish_reason && ['stop','length','tool_calls','content_filter'].includes(choice.finish_reason)) shape.finishReasons.push(choice.finish_reason); }
      }
      const body = response.body.pipeThrough(new TransformStream({ transform(chunk, target) { pending += decoder.decode(chunk, { stream: true }); const lines = pending.split('\n'); pending = lines.pop(); for (const line of lines) record(line); if (pending.length > 2 * 1024 * 1024) throw new Error('diagnostic body exceeds bound'); target.enqueue(chunk); }, flush() { pending += decoder.decode(); if (pending) record(pending); pending = ''; } }));
      return new Response(body, { status: response.status, headers: response.headers });
    },
  });
  const saved = await connection.get();
  if (repairPlanPath) {
    const evidence = path.resolve(root, 'tests/regression/app-server-formal-migration/evidence');
    if (catalogOnly || (path.dirname(path.resolve(repairPlanPath)) !== evidence || !/^bound-model-repair-plan-119(?:-r[0-9]+)?\.json$/.test(path.basename(repairPlanPath)))) throw new Error('invalid candidate plan');
    const plan = JSON.parse(await fs.readFile(repairPlanPath, 'utf8'));
    if (plan.format !== 'scodex-bound-model-repair-v1' || plan.configSha256 !== before || plan.formalAsarSha256 !== packageHash || !Array.isArray(plan.selections) || plan.selections.length > 6) throw new Error('candidate plan baseline changed');
    for (const selection of plan.selections) {
      if (!lanes.some(lane => lane[0] === selection.role) || candidateModels.has(selection.role) || saved[modeField(selection.role, 'model')] !== selection.currentModel) throw new Error('candidate binding changed');
      const catalogPath = path.resolve(selection.catalog.path);
      const sampling = path.resolve(root, 'tests/regression/model-default-sampling/evidence/bound-catalog-r2.json');
      if (path.dirname(catalogPath) !== evidence && catalogPath !== sampling) throw new Error('candidate catalog outside evidence');
      const catalogBytes = await fs.readFile(catalogPath);
      if (createHash('sha256').update(catalogBytes).digest('hex') !== selection.catalog.sha256 || !['catalogModels', 'familyModels'].includes(selection.catalogField)) throw new Error('candidate catalog changed');
      const row = JSON.parse(catalogBytes).checks?.find(row => row.role === selection.catalogRole);
      const models = row?.[selection.catalogField];
      if (!Array.isArray(models) || !models.includes(selection.model)) throw new Error('candidate model absent from catalog');
      if (selection.credentialSourceRole && (selection.role !== 'mode4' || selection.credentialSourceRole !== 'mode5' || saved.mode4BaseUrl !== base || saved.mode5BaseUrl !== base)) throw new Error('credential donor is not confirmed');
      candidateModels.set(selection.role, { ...selection, models });
    }
  }
  stage = 'exercise-bound-gateway';
  const checks = [];
  async function run(verifyTools) {
    probe = verifyTools;
    outcome = created();
    const [role, model] = roleCase;
    try {
      const candidate = candidateModels.get(role);
      const input = { ...saved, ...(candidate ? { [modeField(role, 'model')]: model, [modeField(role, 'models')]: candidate.models } : {}), [modeField(role, 'reasoningEffort')]: '', verifyTools };
      if (candidate?.credentialSourceRole) {
        const donor = await connection.request('main', '', saved.mode5Model, 'mode5');
        if (donor.endpoint !== base + '/chat/completions') { donor.apiKey = null; throw new Error('credential donor endpoint changed'); }
        input.mode4ApiKey = donor.apiKey; donor.apiKey = null;
      }
      let result;
      try { result = await connection.test(input, role); } finally { if (candidate?.credentialSourceRole) input.mode4ApiKey = null; }
      const ok = result.status === 'succeeded' && result.model === model && outcome.attempts > 0
        && (verifyTools ? result.toolVerified === true : Boolean(result.reply?.trim()));
      return { ...outcome, passed: ok, ...(verifyTools && ['native', 'json'].includes(result.toolProtocol) ? { verifiedProtocol: result.toolProtocol } : {}) };
    } catch (error) {
      const reason = !outcome.attempts ? (/\u89e3\u5bc6/.test(error.message) ? 'windows-decryption-unavailable' : 'no-request') : /\u8d85\u65f6/.test(error.message) ? 'timeout'
        : outcome.http.at(-1) >= 300 ? 'http-error' : outcome.http.length ? 'response-not-verified' : 'transport-no-response';
      return { ...outcome, passed: false, reason, failureCategory: /长度上限/.test(error.message) ? 'output-length-limit' : /未返回正文/.test(error.message) ? 'empty-completion' : /JSON|解析/.test(error.message) ? 'parse-error' : 'other' };
    }
  }
  for (roleCase of lanes.filter(lane => requested.includes(lane[0])).map(lane => candidateModels.has(lane[0]) ? [lane[0], candidateModels.get(lane[0]).model] : lane)) {
    const [role, model] = roleCase;
    const sourceKey = role === 'main' ? 'credentialSource' : role + 'CredentialSource';
    if (!gatewayAllowed || saved.error || saved[modeField(role, 'baseUrl')] !== base || saved[modeField(role, 'model')] !== (candidateModels.get(role)?.currentModel || model)
      || saved[sourceKey] !== encryptionSource) {
      checks.push({ role, model, skipped: gatewayAllowed ? 'binding-not-confirmed' : 'permission-not-confirmed' });
      continue;
    }
    if (catalogOnly) {
      outcome = created();
      try { const result = await connection.models(saved, role); const family = model.split('-')[0].toLowerCase(); checks.push({ role, model, configuredAvailable: result.models.includes(model), catalogCount: result.models.length, catalogModels: result.models, familyModels: result.models.filter(id => id.toLowerCase().startsWith(family)).slice(0, 30), attempts: outcome.attempts, http: outcome.http }); }
      catch { checks.push({ role, model, passed: false, attempts: outcome.attempts, http: outcome.http, reason: 'catalog-not-verified' }); }
      continue;
    }
    const greeting = await run(false);
    const toolProbe = greeting.passed ? await run(true) : { skipped: 'greeting-not-verified' };
    checks.push({ role, model, greeting, toolProbe });
  }
  const configUnchanged = before === await hash(configFile) && storageBaseline.equals(await readRawFile(localStateFile));
  const sameBuild = packageHash === await hash(asar) && cliHash === await hash(cli);
  stage = 'record-results';
  await fs.writeFile(report, JSON.stringify({ status: 'finished', streamMode: nonstreamDiagnostic ? 'diagnostic-nonstream-not-product-acceptance' : 'product-stream', catalogOnly, candidatePlan: repairPlanPath ? path.resolve(repairPlanPath) : null, sampleTokens, packagePath: path.resolve(asar), asarSha256: packageHash, cliSha256: cliHash, origin: new URL(base).origin,
    configUnchanged, sameBuild, checks }, null, 2) + '\n', { flag: 'wx' });
  return configUnchanged && sameBuild ? 0 : 1;
}

function exit(code) { profileKey?.fill(0); app.exit(code); }
if (require.main === module) {
  main().then(exit, () => { console.error('Bound model test stopped at: ' + stage); exit(1); });
}

module.exports = { inMemoryWindowsEncryption };
