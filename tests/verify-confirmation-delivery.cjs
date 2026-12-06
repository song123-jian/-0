const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const asar = require('@electron/asar');

const project = path.resolve(__dirname, '..');
const version = require('../package.json').version;
const [buildArg, baselineArg, reportArg] = process.argv.slice(2);
assert.ok(buildArg && baselineArg && reportArg, 'Usage: node tests/verify-confirmation-delivery.cjs <build-dir> <baseline-asar> <report.json>');
const build = path.resolve(project, buildArg);
const baseline = path.resolve(project, baselineArg);
const reportPath = path.resolve(project, reportArg);
const unpacked = path.join(build, 'win-unpacked');
const archive = path.join(unpacked, 'resources', 'app.asar');
const sevenZip = path.join(project, 'node_modules', 'electron-winstaller', 'vendor', '7z-x64.exe');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const hashFile = file => hash(fs.readFileSync(file));
const sorted = value => Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));

function fileMap(directory) {
  const entries = fs.readdirSync(directory, { recursive: true, withFileTypes: true });
  return Object.fromEntries(entries.filter(entry => entry.isFile()).map(entry => {
    const file = path.join(entry.parentPath, entry.name);
    return [path.relative(directory, file).split(path.sep).join('/'), hashFile(file)];
  }));
}

function dependencyMap(asarPath) {
  const files = asar.listPackage(asarPath).map(item => item.replace(/^[/\\]/u, ''));
  const result = {};
  for (const file of files) {
    const normalized = file.split(path.sep).join('/');
    if (!normalized.startsWith('node_modules/')) continue;
    const stat = asar.statFile(asarPath, normalized.split('/').join(path.sep));
    if (stat.files) continue;
    const digest = stat.integrity?.hash || hashFile(path.join(asarPath + '.unpacked', normalized));
    result[normalized] = digest.toLowerCase();
  }
  return sorted(result);
}

function compareArchiveSources() {
  const index = fs.readFileSync(path.join(project, 'dist', 'index.html'), 'utf8');
  const sourceFiles = [
    'electron/model-chat-benchmark.cjs',
    'electron/chat-continuation.cjs',
    'electron/chat-policy.cjs',
    'electron/main.cjs',
    'dist/index.html',
    ...[...index.matchAll(/(?:src|href)="(?:\/|\.\/)([^"\s]+\.(?:js|css))"/gu)].map(match => `dist/${match[1]}`),
  ];
  for (const file of sourceFiles) {
    const packaged = Buffer.from(asar.extractFile(archive, file.split('/').join(path.sep)));
    assert.deepEqual(packaged, fs.readFileSync(path.join(project, file)), `ASAR source mismatch: ${file}`);
  }
  const manifest = JSON.parse(asar.extractFile(archive, 'package.json').toString('utf8'));
  assert.equal(manifest.version, version);
  assert.equal(manifest.main, 'electron/main.cjs');
  return sourceFiles;
}

async function main() {
  assert.equal(path.basename(build), `app-server-formal-${version}`);
  assert.ok(fs.existsSync(sevenZip), `Missing 7-Zip: ${sevenZip}`);
  assert.ok(fs.existsSync(baseline), `Missing dependency baseline: ${baseline}`);
  const expectedRuntime = fileMap(unpacked);
  const electronDist = path.join(project, 'node_modules', 'electron', 'dist');
  const electronRuntimeFiles = ['resources/default_app.asar', 'version'];
  assert.equal(Object.keys(expectedRuntime).length, 81, 'Unexpected win-unpacked runtime file count');
  for (const file of electronRuntimeFiles) {
    assert.equal(expectedRuntime[file], hashFile(path.join(electronDist, file)), `Electron runtime file mismatch: ${file}`);
  }
  const dependencyFiles = dependencyMap(archive);
  const baselineDependencies = dependencyMap(baseline);
  assert.deepEqual(dependencyFiles, baselineDependencies, 'ASAR dependency manifest or content changed');
  const sourceFiles = compareArchiveSources();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'scodex-confirmation-delivery-'));
  const packages = {};
  try {
    for (const [kind, name] of [
      ['portable', `Scodex-Workbench-${version}-x64.exe`],
      ['installer', `Scodex-Workbench-Setup-${version}-x64.exe`],
    ]) {
      const packagePath = path.join(build, name);
      const outer = path.join(scratch, kind);
      const inner = path.join(outer, 'payload');
      fs.mkdirSync(outer);
      const extract = (input, output, ...filters) => execFileSync(sevenZip, ['x', '-y', '-mmt=off', '-o' + output, input, ...filters], { windowsHide: true, stdio: 'pipe' });
      extract(packagePath, outer, '$PLUGINSDIR/app-64.7z');
      const packedPayload = path.join(outer, '$PLUGINSDIR', 'app-64.7z');
      assert.ok(fs.existsSync(packedPayload), `${kind} payload missing`);
      fs.mkdirSync(inner);
      extract(packedPayload, inner);
      const actualRuntime = fileMap(inner);
      assert.deepEqual(sorted(actualRuntime), sorted(expectedRuntime), `${kind} payload differs from win-unpacked`);
      packages[kind] = { name, sha256: hashFile(packagePath), embeddedFiles: Object.keys(actualRuntime).length };
      fs.rmSync(outer, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  const report = {
    status: 'verified',
    version,
    executableSha256: hashFile(path.join(unpacked, 'Scodex工作台.exe')),
    asarSha256: hashFile(archive),
    runtimeFiles: Object.keys(expectedRuntime).length,
    electronRuntimeFiles,
    sourceFiles,
    dependencyFiles: Object.keys(dependencyFiles).length,
    dependencyManifestSha256: hash(Buffer.from(JSON.stringify(dependencyFiles))),
    packages,
    extractionCleanup: 'passed',
  };
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(report));
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; });
