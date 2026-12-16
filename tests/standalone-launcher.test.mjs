import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const legacyRoot = process.env.SCODEX_LEGACY_ROOT?.trim();
const root = legacyRoot ? path.resolve(legacyRoot) : fileURLToPath(new URL('../../', import.meta.url));
const cli = path.join(root, 'bin', 'codex.exe');
const launcherSource = path.join(root, 'start-scodex.ps1');
const missingLauncher = !existsSync(launcherSource) && 'Legacy launcher is unavailable. Set SCODEX_LEGACY_ROOT to its directory.';
const missingCli = !existsSync(cli) && 'Legacy Codex CLI binary is unavailable in the specified launcher directory.';

test('the real PowerShell launcher uses only a disposable CLI runtime and keeps AGENTS/config sources intact', { timeout: 30_000, skip: missingLauncher || missingCli }, async t => {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-launcher-agents-'));
  const launcher = path.join(fixture, 'start-scodex.ps1');
  // Use the actual signed CLI without copying a 334 MB binary into each fixture.
  const original = await fs.readFile(launcherSource, 'utf8');
  const marker = "$codexPath = Join-Path $root 'bin\\codex.exe'";
  assert.ok(original.includes(marker));
  await fs.writeFile(launcher, original.replace(marker, "$codexPath = '"+cli.replaceAll("'", "''")+"'"));
  const config = 'model="fixture-launcher-marker"\nweb_search="disabled"\n';
  const agents = '# Exact launcher AGENTS rule\n仅本地夹具，不联网。\n';
  await fs.writeFile(path.join(fixture, 'config.toml'), config);
  await fs.writeFile(path.join(fixture, 'AGENTS.md'), agents);
  await fs.writeFile(path.join(fixture, 'codex-settings.json'), JSON.stringify({ workspaceDependencies: false }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:CODEX|SCODEX|OPENAI|AZURE_OPENAI|CHATGPT)_|(?:API_KEY|ACCESS_TOKEN)$/i.test(key)));
  env.CODEX_HOME = path.join(fixture, 'nonexistent-parent-home');
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', launcher, '-Profile', 'default', '-CodexArgs', 'app-server'], { cwd: fixture, env, windowsHide: true, stdio: ['pipe','pipe','pipe'] });
  let errorOutput = '', response, copiedRule;
  const lines = createInterface({ input: child.stdout });
  child.stderr.setEncoding('utf8').on('data', text => { errorOutput = (errorOutput + text).slice(-3000); });
  child.stdin.on('error', () => {});
  const closed = new Promise((resolve, reject) => { child.once('close', resolve); child.once('error', reject); });
  const send = message => child.stdin.write(JSON.stringify(message)+'\n');
  lines.on('line', line => {
    let message; try { message = JSON.parse(line); } catch { return; }
    if (message.id === 1) { assert.equal(message.error, undefined); send({ method: 'initialized' }); send({ id: 2, method: 'config/read', params: { cwd: fixture, includeLayers: true } }); }
    if (message.id === 2) { response = message; const runtime = message.result?.layers.map(layer => layer.name?.file).filter(Boolean).find(file => path.basename(path.dirname(file)).startsWith('scodex-launcher-runtime-')); if (runtime) copiedRule = readFileSync(path.join(path.dirname(runtime), 'AGENTS.md'), 'utf8'); child.stdin.end(); }
  });
  const timer = setTimeout(() => child.kill(), 20_000);
  send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'scodex-agents-launcher-test', version: '1.0.0' }, capabilities: { experimentalApi: true } } });
  let code; try { code = await closed; } finally { clearTimeout(timer); lines.close(); }
  t.after(() => fs.rm(fixture, { recursive: true }));
  assert.equal(code, 0, errorOutput);
  assert.equal(response?.error, undefined);
  assert.equal(response?.result?.config.model, 'fixture-launcher-marker');
  const paths = response.result.layers.map(layer => layer.name?.file).filter(Boolean).map(file => path.resolve(file));
  const runtimeConfig = paths.find(file => path.basename(file) === 'config.toml' && file !== path.join(fixture, 'config.toml') && path.basename(path.dirname(file)).startsWith('scodex-launcher-runtime-'));
  assert.ok(runtimeConfig, 'Do not point CODEX_HOME at the persistent launcher/rule directory');
  assert.ok(copiedRule.includes(path.join(fixture, 'AGENTS.md')), 'Relative rule links retain their original source base');
  assert.ok(copiedRule.endsWith(agents), 'Keep the full authored AGENTS text');
  await assert.rejects(fs.access(runtimeConfig), { code: 'ENOENT' });
  await assert.rejects(fs.access(path.join(path.dirname(runtimeConfig), 'AGENTS.md')), { code: 'ENOENT' });
  let leftovers = []; try { leftovers = await fs.readdir(path.dirname(runtimeConfig)); } catch (error) { assert.equal(error.code, 'ENOENT'); }
  assert.deepEqual(leftovers, [], 'No persistent configuration, rule or credential remains');
  if (errorOutput.includes('temporary runtime was preserved:')) assert.match(errorOutput, /temporary runtime was preserved:/);

  assert.equal(await fs.readFile(path.join(fixture, 'AGENTS.md'), 'utf8'), agents);
  assert.equal(await fs.readFile(path.join(fixture, 'config.toml'), 'utf8'), config);
});


test('launcher cleanup refuses a reparse runtime root before enumerating or removing anything', { timeout: 10_000, skip: missingLauncher }, async t => {
  const original = await fs.readFile(launcherSource, 'utf8');
  const cleanup = original.slice(original.lastIndexOf('    if ($runtimeRoot) {'), original.lastIndexOf('\n}'));
  assert.ok(cleanup.includes('Remove-Item'));
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-launcher-root-guard-'));
  t.after(() => fs.rm(folder, { recursive: true }));
  const script = path.join(folder, 'guard.ps1');
  await fs.writeFile(script, '$ErrorActionPreference="Stop"\n$global:removed=$false; $global:enumerated=$false\n$runtimeParent=[IO.Path]::GetTempPath().TrimEnd("\\")\n$runtimeRoot=Join-Path $runtimeParent "scodex-launcher-runtime-linked-fixture"\nfunction Get-Item { [pscustomobject]@{Attributes=[IO.FileAttributes]::ReparsePoint} }\nfunction Get-ChildItem { $global:enumerated=$true }\nfunction Remove-Item { $global:removed=$true }\n'+cleanup+'\n[Console]::Out.WriteLine((@{removed=$global:removed;enumerated=$global:enumerated}|ConvertTo-Json -Compress))');
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { windowsHide: true });
  let output=''; child.stdout.on('data', bytes => { output+=bytes; }); child.stderr.resume();
  const code = await new Promise((resolve,reject) => {child.once('close',resolve);child.once('error',reject);});
  assert.equal(code,0);
  assert.deepEqual(JSON.parse(output), {removed:false,enumerated:false}, 'A linked root must never be traversed or removed');
});
