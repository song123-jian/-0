'use strict';
// Diagnostic-only: no saved configuration writes, no host file/command tools.
const fs = require('node:fs/promises');
const rawFs = require('original-fs').promises;
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createDecipheriv, createHash } = require('node:crypto');
const { app, net } = require('electron');
const root = path.resolve(__dirname, '../..');
const archive = path.join(root, 'App/resources/app.asar');
const cli = path.join(root, 'bin/codex.exe');
const endpoint = 'https://catbee.online/v1/chat/completions';
const configFile = path.join(process.env.APPDATA, 'scodex-workbench/model-connection.json');
const localState = path.join(path.dirname(configFile), 'Local State');
const roles = new Map([['subagent', 'claude-sonnet-5-5'], ['mode6', 'grok-4.6']]);
const [enable, reportArg, ...requested] = process.argv.slice(2);
const followup = enable === '--test-grok-followup';
assert.ok(followup || enable === '--test-bound-gateway');
if (followup) assert.deepEqual(requested, ['mode6']);
assert.ok(path.isAbsolute(reportArg || '') && requested.length && new Set(requested).size === requested.length);
assert.ok(requested.every(role => roles.has(role)));
const report = path.resolve(reportArg);
assert.equal(path.dirname(report), path.join(root, 'tests/regression/standalone-agents/evidence'));
const hash = async file => createHash('sha256').update(await rawFs.readFile(file)).digest('hex');
let profileKey;
let step = 'initialization';
const clean = (value, key) => String(value ?? '').replaceAll(key || '\x00', '[credential]')
  .replace(/sk-[\w-]{12,}/gi, '[credential]').replace(/Bearer\s+[^\s"\\]+/gi, 'Bearer [credential]')
  .replace(/([?&](?:token|key|api_key)=)[^\s&"\\]+/gi, '$1[credential]').slice(0, 1200);
function encryptedStore(bytes) {
  const crypt = JSON.parse(bytes.toString('utf8')).os_crypt;
  assert.ok(crypt?.encrypted_key && !crypt.app_bound_encrypted_key);
  const envelope = Buffer.from(crypt.encrypted_key, 'base64');
  assert.equal(envelope.subarray(0, 5).toString('ascii'), 'DPAPI');
  assert.ok(envelope.length <= 4096);
  return {
    isEncryptionAvailable: () => true,
    decryptString(value) {
      assert.ok(Buffer.isBuffer(value) && value.length > 31 && value.subarray(0, 3).toString() === 'v10');
      if (!profileKey) {
        const script = "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$b=New-Object IO.MemoryStream;[Console]::OpenStandardInput().CopyTo($b);$k=[Security.Cryptography.ProtectedData]::Unprotect($b.ToArray(),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::OpenStandardOutput().Write($k,0,$k.Length);[Array]::Clear($k,0,$k.Length)";
        const result = spawnSync(path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], { input: envelope.subarray(5), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, timeout: 7000, maxBuffer: 1024 });
        assert.equal(result.status, 0);
        assert.equal(result.stdout.length, 32);
        profileKey = result.stdout;
      }
      const decipher = createDecipheriv('aes-256-gcm', profileKey, value.subarray(3, 15));
      decipher.setAuthTag(value.subarray(-16));
      const parts = [decipher.update(value.subarray(15, -16))];
      try { parts.push(decipher.final()); return Buffer.concat(parts).toString('utf8'); }
      finally { parts.forEach(part => part.fill(0)); }
    },
  };
}
async function localCapture(runner, options) {
  const bodies = [];
  try {
    await runner({ ...options, connection: { ...options.connection, apiKey: 'diagnostic-local-only', toolProtocol: 'native', retryLimit: 0, maxOutputTokens: 256 },
      signal: AbortSignal.timeout(15000), executable: cli, maxRounds: 2,
      executeTool: () => { throw new Error('No tools in local capture'); },
      fetchImpl: async (url, input) => { assert.equal(url, endpoint); bodies.push(JSON.parse(input.body)); throw new Error('DIAGNOSTIC_CAPTURE_NO_NETWORK'); }, emit: () => {},
    });
  } catch { /* A capture intentionally aborts before any network request. */ }
  assert.equal(bodies.length, 1, 'Expected one local request body per engine');
  return bodies[0];
}
function inspect(raw, type, key) {
  const records = [];
  if (/event-stream/.test(type)) {
    for (const line of raw.split(/\r?\n/)) { if (!line.startsWith('data:')) continue; const data = line.slice(5).trim(); if (!data || data === '[DONE]') continue; try { records.push(JSON.parse(data)); } catch { /* reported by product parser separately */ } }
  } else { try { records.push(JSON.parse(raw)); } catch { return { nonJson: clean(raw, key), rawNativeCalls: 0, protocol: 'non-json' }; } }
  let text = ''; const calls = new Map(); const finishes = new Set(); const errors = [];
  for (const record of records) {
    if (record.error) errors.push(clean(JSON.stringify(record.error), key));
    for (const choice of record.choices || []) {
      if (choice.index && choice.index !== 0) continue;
      const message = choice.delta || choice.message || {};
      if (typeof message.content === 'string') text += message.content;
      if (choice.finish_reason) finishes.add(choice.finish_reason);
      for (const call of message.tool_calls || []) {
        const index = call.index ?? 0, prior = calls.get(index) || { id: '', name: '', args: '' };
        if (call.id) prior.id = call.id;
        if (call.function?.name) prior.name += call.function.name;
        if (call.function?.arguments) prior.args += call.function.arguments;
        calls.set(index, prior);
      }
    }
  }
  const native = [...calls.values()].map(call => ({ id: clean(call.id, key), name: clean(call.name, key), arguments: clean(call.args, key) }));
  return { protocol: /event-stream/.test(type) ? 'sse' : 'json', records: records.length, text: clean(text, key), nativeCalls: native, rawNativeCalls: native.length, finishes: [...finishes], errors };
}
async function main() {
  assert.equal(require('node:fs').existsSync(report), false, 'Report already exists');
  const profile = require('node:fs').mkdtempSync(path.join(path.dirname(report), 'attribution-profile-'));
  app.setPath('userData', profile); app.disableHardwareAcceleration(); await app.whenReady();
  const load = name => require(path.join(archive, 'electron', `${name}.cjs`));
  const { createModelConnection } = load('model-connection');
  const { runAppServerTask } = load('app-server-engine');
  const { runModelTask, readCompletion } = load('agent-runtime');
  const { createModelFetch } = load('model-fetch');
  const { modeField } = load('model-modes');
  const { evaluatePermission } = load('permission-policy');
  const settings = JSON.parse(await fs.readFile(path.join(root, 'codex-settings.json'), 'utf8'));
  assert.equal(evaluatePermission(settings, { operation: 'network', hostname: new URL(endpoint).hostname }).decision, 'allow');
  const configHash = await hash(configFile), stateBytes = await rawFs.readFile(localState), asarHash = await hash(archive), cliHash = await hash(cli);
  assert.equal(asarHash, '842cbd3addd323d76fb70ea8f57e4947fd820ef8b12959d0264186e2c71f1d80');
  let captured;
  const connection = createModelConnection(configFile, { encryption: encryptedStore(stateBytes),
    runConnectionTask: async options => { captured = { ...options, connection: { ...options.connection } }; throw new Error('DIAGNOSTIC_CREDENTIAL_CAPTURE_NO_REQUEST'); },
    fetchImpl: () => { throw new Error('No implicit requests permitted'); },
  });
  step = 'read-saved-bindings';
  const saved = await connection.get(); assert.ok(!saved.error);
  const priorEvidence = followup ? JSON.parse(await fs.readFile(path.join(path.dirname(report), 'protocol-attribution-120-r3.json'), 'utf8')) : null;
  if (followup) { assert.equal(priorEvidence.asarSha256, asarHash); assert.ok(priorEvidence.configUnchanged && priorEvidence.sameBuild); }
  const realFetch = createModelFetch(net), checks = [];
  for (const role of requested) {
    const model = roles.get(role); step = `${role}:bindings`;
    assert.equal(saved[modeField(role, 'baseUrl')], 'https://catbee.online/v1');
    assert.equal(saved[modeField(role, 'model')], model);
    assert.equal(saved[role + 'CredentialSource'], 'Windows 加密凭据');
    captured = null;
    try { await connection.test({ ...saved, verifyTools: true, [modeField(role, 'reasoningEffort')]: '' }, role); } catch { /* Expected local-only capture. */ }
    assert.ok(captured?.connection?.apiKey); const key = captured.connection.apiKey;
    assert.equal(captured.connection.endpoint, endpoint); assert.equal(captured.connection.model, model);
    assert.equal(captured.tools.length, 1); assert.equal(captured.tools[0].function.name, 'connection_probe');
    const current = await localCapture(runAppServerTask, captured), legacy = await localCapture(runModelTask, captured);
    let wireEqual = true; try { assert.deepEqual(current, legacy); } catch { wireEqual = false; }
    const result = { role, model, localWireEqual: wireEqual, currentWire: current, legacyWire: legacy, requests: [] };
    const priorCheck = priorEvidence?.checks.find(check => check.role === role);
    if (followup) { assert.ok(priorCheck?.localWireEqual); assert.deepEqual(priorCheck.currentWire, current); }
    const fingerprints = new Set((priorCheck?.requests || []).map(row => JSON.stringify(row.request))); let attempts = 0;
    async function send(label, body) {
      assert.equal(body.model, model); assert.ok(body.max_tokens <= 1024); assert.ok(++attempts <= (followup ? 4 : 7));
      assert.equal(body.reasoning_effort, undefined); assert.equal(body.temperature, undefined);
      assert.ok(body.messages.every(message => ['system', 'user', 'assistant', 'tool'].includes(message.role)));
      const fingerprint = JSON.stringify(body); assert.ok(!fingerprints.has(fingerprint), 'Do not repeat identical request'); fingerprints.add(fingerprint);
      const row = { label, request: body, startedAt: new Date().toISOString() }; result.requests.push(row);
      const abort = AbortSignal.timeout(30000), started = Date.now();
      try {
        const response = await realFetch(endpoint, { method: 'POST', redirect: 'error', allowTransportFallback: false, signal: abort,
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key }, body: JSON.stringify(body) });
        row.http = response.status; row.contentType = response.headers.get('content-type') || ''; row.headersMs = Date.now() - started;
        const reader = response.body?.getReader(); let raw = '', size = 0; const decoder = new TextDecoder();
        if (reader) try { while (true) { const { value, done } = await reader.read(); if (done) break; size += value.length; assert.ok(size <= 512 * 1024, 'Response limit'); raw += decoder.decode(value, { stream: true }); if (/^data:\s*\[DONE\]\s*$/m.test(raw)) break; } raw += decoder.decode(); } finally { await reader.cancel().catch(() => {}); }
        row.raw = inspect(raw, row.contentType, key); row.bytes = size;
        if (response.ok) try {
          const parsed = await readCompletion(new Response(raw, { headers: { 'content-type': row.contentType } }), { signal: AbortSignal.timeout(1000), apiKey: key });
          row.productParser = { ok: true, content: clean(parsed.content, key), calls: (parsed.tool_calls || []).map(call => ({ name: clean(call.function?.name, key), arguments: clean(call.function?.arguments, key) })), finishReason: parsed.finishReason };
        } catch (error) { row.productParser = { ok: false, error: clean(error.message, key) }; }
        return row;
      } catch (error) { row.failure = abort.aborted ? 'timeout-30000ms' : clean(error.message, key); return row; }
      finally { row.elapsedMs = Date.now() - started; }
    }
    const toolValid = row => row.raw?.nativeCalls?.length === 1 && row.raw.nativeCalls[0].name === 'connection_probe' && /^\s*\{\s*\}\s*$/.test(row.raw.nativeCalls[0].arguments);
    if (followup) {
      step = `${role}:grok-followup`;
      const minimal = { ...current }; delete minimal.parallel_tool_calls;
      const auto = await send('followup-auto-without-parallel-only-difference', minimal);
      const text = await send('followup-independent-text-compliance', { model, stream: false, max_tokens: 256, messages: [{ role: 'user', content: 'This is an independent connectivity check. Reply with exactly SCODEX-DIRECT-OK and nothing else.' }] });
      result.textCompliant = text.http === 200 && text.raw?.text?.trim() === 'SCODEX-DIRECT-OK' && !text.raw?.rawNativeCalls && !text.raw?.errors?.length && text.raw?.finishes?.includes('stop');
      const candidate = toolValid(auto) ? auto : priorCheck.requests.find(row => row.label === priorCheck.validToolRequest);
      assert.ok(toolValid(candidate) && candidate.raw.nativeCalls[0].id);
      const call = candidate.raw.nativeCalls[0];
      const messages = [...candidate.request.messages, { role: 'assistant', content: null, tool_calls: [{ id: call.id, type: 'function', function: { name: 'connection_probe', arguments: '{}' } }] }, { role: 'tool', tool_call_id: call.id, content: '{"ok":true,"content":"你好"}' }];
      // A prior response is reused only as a synthetic transcript, never as execution evidence.
      const finalBody = { ...candidate.request, stream: toolValid(auto), tool_choice: 'auto', messages };
      if (toolValid(auto)) await send('followup-auto-stream-tool-result', finalBody);
      await send('followup-none-tool-result-only-choice-difference', { ...finalBody, tool_choice: 'none' });
      result.validToolRequest = toolValid(auto) ? auto.label : null;
      result.completeRoundtrip = toolValid(auto) && result.requests.some(row => row.label === 'followup-auto-stream-tool-result' && row.http === 200 && row.raw?.text?.trim() === '你好' && !row.raw?.rawNativeCalls && !row.raw?.errors?.length && row.raw?.finishes?.includes('stop'));
      result.classification = result.completeRoundtrip ? 'auto-without-parallel-roundtrip-succeeded; client-compatibility-investigation-required' : 'direct-wire-still-not-compliant; not-a-complete-tool-roundtrip';
    } else {
    step = `${role}:direct-current`;
    let row = await send('direct-current-auto-native-stream', current);
    if (!wireEqual) await send('direct-legacy-auto-native-stream', legacy);
    if (!toolValid(row)) {
      const forced = { ...current, tool_choice: { type: 'function', function: { name: 'connection_probe' } } };
      row = await send('direct-forced-tool-only-difference', forced);
      if (!toolValid(row)) {
        const minimal = { ...forced }; delete minimal.parallel_tool_calls;
        row = await send('direct-forced-without-parallel-field', minimal);
        if (!toolValid(row)) row = await send('direct-forced-without-parallel-nonstream', { ...minimal, stream: false });
      }
    }
    result.validToolRequest = result.requests.find(row => toolValid(row))?.label || null;
    if (result.validToolRequest) {
      const prior = result.requests.find(row => row.label === result.validToolRequest), call = prior.raw.nativeCalls[0];
      if (call.id) await send('direct-tool-result-roundtrip', { ...prior.request, stream: false, tool_choice: 'auto', messages: [...prior.request.messages, { role: 'assistant', content: null, tool_calls: [{ id: call.id, type: 'function', function: { name: 'connection_probe', arguments: '{}' } }] }, { role: 'tool', tool_call_id: call.id, content: '{"ok":true,"content":"你好"}' }] });
    }
    if (!result.validToolRequest) await send('direct-independent-text-compliance', { model, stream: false, max_tokens: 256, messages: [{ role: 'user', content: 'This is an independent connectivity check. Reply with exactly SCODEX-DIRECT-OK and nothing else.' }] });
    result.classification = result.validToolRequest ? 'tool-capable-on-at-least-one-wire-check-protocol-differences' : wireEqual ? 'same-wire-fails-outside-both-engines; inspect-external-error-and-compliance' : 'wire-diff-not-yet-attributed';
    }
    checks.push(result); captured.connection.apiKey = null; captured = null;
  }
  step = 'preservation'; const configUnchanged = configHash === await hash(configFile) && stateBytes.equals(await rawFs.readFile(localState));
  const sameBuild = asarHash === await hash(archive) && cliHash === await hash(cli); assert.ok(configUnchanged && sameBuild);
  const output = { status: '成功', purpose: 'Root-cause diagnosis only, not product acceptance', diagnosticMode: followup ? 'grok-followup' : 'initial', priorEvidenceSha256: followup ? await hash(path.join(path.dirname(report), 'protocol-attribution-120-r3.json')) : null, version: '1.3.120', asarSha256: asarHash, cliSha256: cliHash, origin: new URL(endpoint).origin, configUnchanged, sameBuild, profile, checks, limits: ['Only the saved authorized model and endpoint are contacted; no alternate service', 'Raw excerpts include only synthetic prompt output and redacted service errors', 'Identical request bodies are never repeated', 'Gateway versus underlying model cannot be separated without upstream evidence'], recordedAt: new Date().toISOString() };
  await fs.writeFile(report, JSON.stringify(output, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ status: output.status, purpose: output.purpose, checks: checks.map(check => ({ role: check.role, wireEqual: check.localWireEqual, requests: check.requests.length, validToolRequest: check.validToolRequest })), report }));
}
main().then(() => { profileKey?.fill(0); app.exit(0); }, error => { profileKey?.fill(0); console.error('Attribution stopped at: ' + step + ' [' + error.name + ']' + (step === 'initialization' ? ' ' + clean(error.message) : '')); app.exit(1); });
