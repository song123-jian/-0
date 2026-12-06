const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const asar = require('@electron/asar');

const root = path.resolve(__dirname, '..');
const version = require('../package.json').version;
const build = path.resolve(process.env.SCODEX_VERIFY_BUILD || path.join(root, 'release-final'));
const expectedPayloadCount = Number(process.env.SCODEX_VERIFY_PAYLOAD_COUNT || 79);
assert.ok(Number.isSafeInteger(expectedPayloadCount) && expectedPayloadCount > 0);
const unpacked = path.join(build, 'win-unpacked');
const previous = path.resolve(root, '../App/resources/app.asar');
const sevenZip = path.join(root, 'node_modules/electron-winstaller/vendor/7z-x64.exe');
const scratch = path.resolve(process.argv[2]);
assert.equal(path.dirname(scratch), path.resolve(root, '../.tmp'));
fs.mkdirSync(scratch);
assert.equal(fs.realpathSync(scratch), scratch);
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
const list = directory => Object.fromEntries(fs.readdirSync(directory, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => {
  const filename = path.join(entry.parentPath, entry.name);
  return [path.relative(directory, filename).replaceAll('\\', '/'), digest(filename)];
}));
const payloads = list(unpacked);
assert.equal(Object.keys(payloads).length, expectedPayloadCount);
const packages = {};
for (const [key, name] of [['portable', `Scodex-Workbench-${version}-x64.exe`], ['installer', `Scodex-Workbench-Setup-${version}-x64.exe`]]) {
  const outer = path.join(scratch, key), inner = path.join(outer, 'payload');
  fs.mkdirSync(outer);
  const archive = path.join(build, name);
  const extract = (input, out, ...filters) => execFileSync(sevenZip, ['x', '-y', '-o' + out, input, ...filters], { windowsHide: true, stdio: 'pipe' });
  extract(archive, outer, '$PLUGINSDIR/app-64.7z');
  extract(path.join(outer, '$PLUGINSDIR', 'app-64.7z'), inner);
  assert.deepEqual(list(inner), payloads, key + ' payload differs from win-unpacked');
  packages[name] = digest(archive);
}

const packaged = path.join(unpacked, 'resources', 'app.asar');
const stat = (archive, file) => asar.statFile(archive, file);
const archiveFiles = archive => asar.listPackage(archive).map(item => item.slice(1)).filter(file => !stat(archive, file).files);
const diskHash = (archive, file) => stat(archive, file).integrity?.hash || digest(path.join(archive + '.unpacked', file));
const dependencyFiles = archive => archiveFiles(archive).filter(file => file.startsWith('node_modules' + path.sep));
const dependencies = dependencyFiles(packaged);
assert.deepEqual(dependencies.sort(), dependencyFiles(previous).sort(), 'Dependency manifest changed');
for (const file of dependencies) assert.equal(diskHash(packaged, file), diskHash(previous, file), file);
const archiveEntries = archiveFiles(packaged).filter(file => file.startsWith('electron' + path.sep) || file.startsWith('dist' + path.sep));
for (const file of archiveEntries) assert.deepEqual(asar.extractFile(packaged, file), fs.readFileSync(path.join(root, file)), file);
assert.equal(JSON.parse(asar.extractFile(packaged, 'package.json').toString()).version, version);
const verification = { status:'passed', version, previousAsar:digest(previous), asarSha256:digest(packaged), dependencyFiles:dependencies.length, packages, payloads };
fs.writeFileSync(path.join(scratch, 'packages.json'), JSON.stringify(verification, null, 2) + '\n', { flag:'wx' });
console.log(JSON.stringify({ version, packages, asarSha256:verification.asarSha256, dependencies:dependencies.length, payloads:Object.keys(payloads).length }));
