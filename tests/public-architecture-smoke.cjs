// Windows development-host benchmark. Uses the app's saved gateway configuration and the existing synthetic tasks.
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const gateway = 'https://catbee.online';
const families = [
  ['GPT', /^gpt[-_.]/i],
  ['Claude/Kiro', /(?:^|[/_-])(?:claude|kiro)(?:$|[/_.-])/i],
  ['聚合国模', /(?:^|[/_-])(?:kimi|glm|deepseek|qwen|minimax|doubao)(?:$|[0-9/_.-])/i],
  ['Grok', /^grok[-_.]/i],
  ['Gemini', /^gemini[-_.]/i],
];
const safeModel = /^(?!sk[-_])[a-z0-9][a-z0-9./:_-]{0,79}$/i;
const [outputArg, repetitionsArg = '1'] = process.argv.slice(2);
const repetitions = Number(repetitionsArg);
const comparison = process.argv[4];
const pairedGpt = comparison === '--gpt-paired';
const pairedScodex = comparison === '--scodex-paired';
const paired = pairedGpt || pairedScodex;
const codexExecutable = path.join(__dirname, '../../bin/codex.exe');

async function gatewayFetch(target, init) {
  const address = new URL(target);
  if (address.origin !== gateway || address.username || address.password) throw Error('Unexpected gateway origin');
  return fetch(address, { ...init, redirect: 'error' });
}

async function benchmark() {
  const { app, safeStorage } = require('electron');
  const { createModelConnection } = require('../electron/model-connection.cjs');
  const { modeField, MODEL_MODES } = require('../electron/model-modes.cjs');
  const { benchmarkArchitectureProfile } = require('../electron/model-task-benchmark.cjs');
  const { runStandaloneTask } = require('../electron/standalone-task.cjs');
  const { runAppServerTask } = require('../electron/app-server-engine.cjs');
  const { runScodexAppServerTask } = require('../electron/scodex-app-server.cjs');
  const settings = path.join(process.env.APPDATA, 'scodex-workbench', 'model-connection.json');
  assert.ok(safeStorage.isEncryptionAvailable(), 'The current user cannot use Windows credential encryption.');
  const isolated = path.join(app.getPath('userData'), 'isolated-model-connection.json');
  const saved = JSON.parse(await fs.readFile(settings, 'utf8'));
  for (const { id } of MODEL_MODES) {
    const address = saved.config[modeField(id, 'baseUrl')];
    if (address && new URL(address).origin === gateway) saved.config[modeField(id, 'routeEnabled')] = true;
  }
  saved.config.multiModelEnabled = true;
  await fs.writeFile(isolated, JSON.stringify(saved), { flag: 'wx', mode: 0o600 });
  const service = createModelConnection(isolated, { encryption: safeStorage, fetchImpl: gatewayFetch });
  const config = await service.get();
  const available = MODEL_MODES.map(({ id }) => ({
    id,
    availableModels: [...new Set([config[modeField(id, 'model')], ...(config[modeField(id, 'models')] || [])])]
      .filter(model => typeof model === 'string' && safeModel.test(model)),
    address: config[modeField(id, 'baseUrl')],
  })).filter(entry => entry.address && new URL(entry.address).origin === gateway);
  const results = [];
  const selectedFamilies = pairedGpt ? families.slice(0, 1) : families;
  for (const [family, matches] of selectedFamilies) {
    const slot = available.find(entry => matches.test(entry.availableModels[0] || ''))
      || available.find(entry => entry.availableModels.some(model => matches.test(model)));
    if (!slot) {
      results.push({ family, status: 'no-saved-model', samples: [] });
      continue;
    }
    let model = slot.availableModels.find(item => matches.test(item));
    let catalog;
    if (pairedScodex) {
      try {
        const { models } = await service.models(config, slot.id);
        const listed = slot.availableModels.find(item => matches.test(item) && models.includes(item));
        catalog = listed ? 'saved-model-listed' : 'saved-model-unlisted';
        if (!listed) {
          results.push({ family, model, slot: slot.id, status: catalog, catalog, samples: [] });
          continue;
        }
        model = listed;
      } catch (error) {
        const http = /HTTP ([0-9]{3})/u.exec(error.message)?.[1];
        catalog = http ? 'HTTP ' + http : 'catalog-unavailable';
        if (http === '401' || http === '403') {
          results.push({ family, model, slot: slot.id, status: 'authorization-failed', catalog, samples: [] });
          continue;
        }
      }
    }
    let connection;
    try { connection = await service.request(undefined, undefined, model, slot.id); }
    catch (error) {
      const category = /无法解密|加密不可用/u.test(error.message) ? 'credential-decryption'
        : /凭据|密钥/u.test(error.message) ? 'credential-missing' : 'connection-not-available';
      results.push({ family, model, slot: slot.id, status: category, samples: [] });
      continue;
    }

    const summary = { family, model, slot: slot.id, protocol: connection.apiProtocol, catalog, status: 'sampled', samples: [] };
    const firstRoute = pairedGpt ? 'current' : 'scodex-app-server';
    try {
      for (let sample = 0; sample < repetitions; sample++) {
        const routes = !paired ? ['standalone']
          : sample % 2 === 0 ? [firstRoute, 'standalone'] : ['standalone', firstRoute];
        for (const type of routes) {
          const status = [];
          const fetchImpl = async (target, init) => {
            try {
              const response = await gatewayFetch(target, init);
              status.push(response.status);
              return response;
            } catch (error) {
              status.push(init?.signal?.aborted ? 'cancelled-or-timeout' : 'transport-error');
              throw error;
            }
          };
          let execute = runStandaloneTask;
          if (type === 'scodex-app-server') execute = runScodexAppServerTask;
          if (type === 'current') {
            execute = options => runAppServerTask({ ...options, executable: codexExecutable, tempRoot: app.getPath('userData') });
          }
          const run = options => execute({ ...options, fetchImpl });
          const measured = await benchmarkArchitectureProfile(run, { mode: slot.id, model, type }, connection);
          summary.samples.push({ ...(paired ? { pair: sample + 1 } : {}), http: status, ...measured });
          if (status.includes(401) || status.includes(403)) {
            summary.status = 'authorization-failed';
            break;
          }
          if (pairedScodex && status.length && status.every(code => code === 404)) {
            summary.status = 'request-not-found';
            break;
          }
        }
        if (summary.status !== 'sampled') break;
      }
    } finally { connection.apiKey = null; }
    results.push(summary);
  }
  return {
    status: results.every(item => item.status === 'sampled' && item.samples.length === repetitions * (paired ? 2 : 1) &&
      item.samples.every(sample => sample.resume === 'passed')) ? '成功' : '未测试（已执行，尚未通过验收）',
    target: 'Existing saved HTTPS gateway connections',
    comparison: pairedGpt ? 'Same GPT model through the legacy App Server and the Scodex executor.'
      : pairedScodex ? 'Each saved model through the in-process Scodex App Server and the Scodex executor.'
        : 'Scodex executor and synthetic code fixture.',
    timingScope: 'Execution text events. Cache state is not controlled.',
    repetitions,
    expectedSamplesPerFamily: repetitions * (paired ? 2 : 1),
    results,
  };
}

async function launch() {
  assert.ok(outputArg && Number.isInteger(repetitions) && repetitions >= 1 && repetitions <= 3 &&
    (!comparison || paired),
  'Usage: node tests/public-architecture-smoke.cjs <new-report.json> [1-3 samples] [--gpt-paired|--scodex-paired]');
  if (pairedGpt) await fs.access(codexExecutable);
  const output = path.resolve(outputArg);
  await assert.rejects(fs.access(output), { code: 'ENOENT' });
  const profileState = path.join(process.env.APPDATA, 'scodex-workbench', 'Local State');
  const original = JSON.parse(await fs.readFile(profileState, 'utf8'));
  const encrypted_key = original.os_crypt?.encrypted_key;
  assert.ok(typeof encrypted_key === 'string' && encrypted_key, 'The default profile has no encrypted Windows key metadata.');
  const temporary = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'scodex-public-task-'));
  const localState = path.join(temporary, 'Local State');
  try {
    // Reuse only the encrypted Chromium key metadata in an isolated Electron profile.
    await fs.writeFile(localState, JSON.stringify({ os_crypt: { encrypted_key } }), { flag: 'wx', mode: 0o600 });
    const electron = path.join(__dirname, '../node_modules/electron/dist/electron.exe');
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      !/(?:^ELECTRON_RUN_AS_NODE$|^CODEX_|^SCODEX_|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|ACCESS_KEY|PRIVATE_KEY)/i.test(name)));
    const child = spawn(electron, [__filename, output, String(repetitions), ...(comparison ? [comparison] : []),
      '--user-data-dir=' + temporary, '--disable-gpu'],
      { env, stdio: 'ignore', windowsHide: true });
    const [code] = await once(child, 'close');
    assert.equal(code, 0, 'Isolated benchmark process did not complete.');
    const report = JSON.parse(await fs.readFile(output, 'utf8'));
    process.stdout.write(JSON.stringify({ status: report.status, results: report.results?.map(({ family, status, samples }) =>
      ({ family, status, samples: samples.length })) }) + '\n');
  } finally {
    await fs.rm(path.join(temporary, 'isolated-model-connection.json'), { force: true });
    await fs.rm(localState, { force: true });
    const real = await fs.realpath(temporary);
    if (path.relative(temporary, real) === '' && path.basename(real).startsWith('scodex-public-task-')) {
      await fs.rm(real, { recursive: true, force: true });
    }
  }
}

if (process.versions.electron) {
  const { app } = require('electron');
  app.whenReady().then(async () => {
    try {
      const report = await benchmark();
      await fs.writeFile(path.resolve(outputArg), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
      app.exit(0);
    } catch {
      app.exit(2);
    }
  });
} else {
  launch().catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
}
