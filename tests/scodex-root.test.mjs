import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const source = await fs.readFile(new URL('../electron/main.cjs', import.meta.url), 'utf8');
const definition = source.match(/function findScodexRoot\(startPath\) \{[\s\S]*?\n\}/)?.[0];
assert.ok(definition, 'Exercise the installed-root discovery used by the real main process');
const discover = vm.runInNewContext('('+definition+')', { path, require });
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-root-discovery-'));
  t.after(() => fs.rm(root, { recursive: true }));
  return root;
}
test('discovers an AGENTS installation without config.toml, secrets or persistent CLI home', async t => {
  const root = await fixture(t);
  await fs.mkdir(path.join(root, 'bin'));
  await fs.writeFile(path.join(root, 'bin', 'codex.exe'), 'fixture CLI marker');
  await fs.writeFile(path.join(root, 'AGENTS.md'), '# Personal rules');
  await fs.mkdir(path.join(root, 'App', 'resources'), { recursive: true });
  assert.equal(discover(path.join(root, 'App', 'resources')), root);
});
test('does not treat an unrelated old configuration or credential folder as an installation', async t => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, 'Scodex.cmd'), 'fixture');
  await fs.writeFile(path.join(root, 'config.toml'), 'model="fixture"');
  assert.equal(discover(root), null);
  await fs.mkdir(path.join(root, 'secrets'));
  await fs.writeFile(path.join(root, 'secrets', 'catbee-module-2.dpapi'), 'fixture-not-a-credential');
  await fs.writeFile(path.join(root, 'Dpapi.ps1'), '# fixture');
  assert.equal(discover(root), null);
});


// Run the startup block through settings-store initialization. The store,
// rather than a separate settings-path variable, now owns the file path.
const startup = source.match(/^  const configuredRoot = [\s\S]*?(?=^  await loadSettings\(\);)/m)?.[0];
async function resolveDataRoot(profile) {
  assert.ok(startup, 'Exercise data-root selection up to the main-process settings load');
  const { codexRoot, settingsStore } = await vm.runInNewContext(
    '(async () => { let codexRoot, settingsStore; '+startup+'; return { codexRoot, settingsStore }; })()', {
      path, fs, require, launchOptions: {}, deviceProfile: { isolatedHome: true },
      process: { env: { CODEX_HOME: 'outside-cli-home', SCODEX_HOME: 'outside-scodex-home' } }, findScodexRoot: () => null,
      app: { getPath: name => { assert.equal(name, 'userData'); return profile; } },
      createSettingsStore: file => ({ file }),
    },
  );
  assert.equal(settingsStore?.file, path.join(profile, 'settings.json'));
  return codexRoot;
}
test('a fresh independent desktop profile does not create a persistent codex-home', async t => {
  const profile = path.join(await fixture(t), 'fresh-profile');
  assert.equal(await resolveDataRoot(profile), profile);
  assert.ok((await fs.stat(profile)).isDirectory());
  await assert.rejects(fs.access(path.join(profile, 'codex-home')), { code: 'ENOENT' });
});
test('existing desktop personal rules and settings are preserved in a legacy data folder', async t => {
  const profile = path.join(await fixture(t), 'profile'), legacy = path.join(profile, 'codex-home');
  await fs.mkdir(legacy, { recursive: true });
  await fs.writeFile(path.join(legacy, 'AGENTS.md'), '# Retain existing personal rules');
  assert.equal(await resolveDataRoot(profile), legacy);
  assert.equal(await fs.readFile(path.join(legacy, 'AGENTS.md'), 'utf8'), '# Retain existing personal rules');
});

test('desktop CLI diagnostics use a disposable runtime, never the rule root or an inherited CLI home', async t => {
  const root = await fixture(t), outside = path.join(root, 'outside-home');
  const config = 'model="fixture-model"\n'; await fs.writeFile(path.join(root, 'config.toml'), config);
  const { EventEmitter } = require('node:events'), { PassThrough } = require('node:stream');
  let launched;
  const body = source.match(/async function runCodexCommand\([\s\S]*?(?=\r?\nasync function loadConversationLibrary)/)?.[0];
  assert.ok(body);
  const runtimePath = new URL('../electron/codex-runtime-home.cjs', import.meta.url);
  const runtime = require('node:fs').existsSync(runtimePath) ? require('../electron/codex-runtime-home.cjs') : {};
  const execute = vm.runInNewContext('('+body+')', {
    require, path, fs, os, __dirname: root, codexRoot: root, codexOperationRunning: false, workspaceTools: null,
    agentSettings: { workspaceDependencies: false }, findScodexRoot: () => root,
    process: { env: { ...process.env, CODEX_HOME: outside } }, ...runtime,
    spawn(file, args, options) {
      launched = { file, args, ...options };
      const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      setImmediate(() => { child.stdout.write('{"schemaVersion":1,"overallStatus":"healthy"}'); child.emit('close', 0); });
      return child;
    }, setTimeout, clearTimeout,
  });
  const result = await execute(['doctor', '--json'], 5000, root);
  assert.equal(result.ok, true);
  assert.notEqual(launched.env.CODEX_HOME, root, 'The AGENTS root is not a persistent CLI home');
  assert.notEqual(launched.env.CODEX_HOME, outside);
  assert.ok(path.isAbsolute(launched.env.CODEX_HOME));
  assert.equal(require('node:fs').existsSync(launched.env.CODEX_HOME), false, 'Runtime removed after confirmed command close');
  assert.equal(await fs.readFile(path.join(root, 'config.toml'), 'utf8'), config);
});
