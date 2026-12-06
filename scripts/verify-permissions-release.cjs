const assert = require('node:assert/strict');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const asar = require('@electron/asar');

const source = path.resolve(__dirname, '..');
const root = path.dirname(source);
const release = path.join(source, 'release-final');
const sevenZip = process.argv[2];
const output = process.argv[3] && path.resolve(process.argv[3]);
const sha = async target => {
  const hash = createHash('sha256');
  for await (const block of createReadStream(target)) hash.update(block);
  return hash.digest('hex').toUpperCase();
};
async function manifest(directory, base = directory, result = {}) {
  for (const item of await fs.readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, item.name);
    if (item.isDirectory()) await manifest(file, base, result);
    else if (item.isFile()) result[path.relative(base, file).replaceAll(path.sep, '/')] = await sha(file);
    else throw Error('Unexpected payload entry: ' + file);
  }
  return result;
}

function extract(file, destination) {
  const result = spawnSync(sevenZip, ['x', '-y', '-o' + destination, file], { windowsHide: true, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  assert.equal(result.status, 0, String(result.error || result.stderr || result.stdout));
}

async function main() {
  assert.ok(sevenZip && path.isAbsolute(sevenZip) && output, 'Pass absolute 7za.exe and evidence path');
  const version = '1.3.115';
  const read = async file => JSON.parse(await fs.readFile(file, 'utf8'));
  const prior = await read(path.join(root, '.tmp/editor-assist-1.3.114/package-verification-final.json'));
  assert.equal(prior.status, 'passed');
  assert.equal(prior.version, '1.3.114');
  const oldAsar = path.join(root, 'App/resources/app.asar');
  assert.equal(await sha(oldAsar), prior.payloadManifest['resources/app.asar']);
  const build = path.join(release, 'win-unpacked'), newAsar = path.join(build, 'resources/app.asar');
  assert.equal(JSON.parse(asar.extractFile(newAsar, 'package.json')).version, version);
  const lock = await read(path.join(source, 'package-lock.json'));
  assert.equal(lock.version, version); assert.equal(lock.packages[''].version, version);
  const fileEntries = (archive, prefix) => asar.listPackage(archive).filter(file => file.startsWith('\\' + prefix + '\\') && !asar.statFile(archive, file.slice(1)).files).map(file => file.slice(1)).sort();
  const dependencies = fileEntries(newAsar, 'node_modules');
  assert.deepEqual(dependencies, fileEntries(oldAsar, 'node_modules'));
  for (const file of dependencies) assert.deepEqual(asar.extractFile(newAsar, file), asar.extractFile(oldAsar, file), file);
  for (const prefix of ['dist', 'electron']) {
    const files = fileEntries(newAsar, prefix);
    assert.equal(files.length, Object.keys(await manifest(path.join(source, prefix))).length, prefix);
    for (const file of files) assert.deepEqual(asar.extractFile(newAsar, file), await fs.readFile(path.join(source, file)), file);
  }

  const payloads = await manifest(build);
  assert.deepEqual(Object.keys(payloads).sort(), Object.keys(prior.payloadManifest).sort());
  assert.deepEqual(Object.keys(payloads).filter(key => payloads[key] !== prior.payloadManifest[key]).sort(), ['Scodex工作台.exe', 'resources/app.asar'].sort());
  const packages = {};
  const tempRoot = await fs.realpath(os.tmpdir());
  for (const name of [`Scodex-Workbench-${version}-x64.exe`, `Scodex-Workbench-Setup-${version}-x64.exe`]) {
    const file = path.join(release, name), target = await fs.mkdtemp(path.join(tempRoot, 'scodex-permission-package-'));
    try {
      extract(file, target);
      const embedded = path.join(target, '$PLUGINSDIR', 'app-64.7z');
      const inner = await fs.stat(embedded).then(stat => stat.isFile(), error => { if (error.code === 'ENOENT') return false; throw error; });
      const contents = inner ? path.join(target, 'payload') : target;
      if (inner) extract(embedded, contents);
      assert.deepEqual(await manifest(contents), payloads, name);
      packages[name] = await sha(file);
    } finally {
      const actual = await fs.realpath(target);
      assert.equal(actual, target); assert.equal(path.dirname(actual), tempRoot);
      await fs.rm(actual, { recursive: true });
    }
  }
  const report = { status: 'passed', version, previousAsar: prior.payloadManifest['resources/app.asar'], dependencyFiles: dependencies.length, payloads, packages };
  await fs.writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  assert.deepEqual(await read(output), report);
  console.log(JSON.stringify({ version, dependencyFiles: dependencies.length, payloadCount: Object.keys(payloads).length, packages, output }));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
