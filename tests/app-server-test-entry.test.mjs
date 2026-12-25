import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { resolveAppServerExecutable } = require('./app-server-test-entry.cjs');

async function fixture() {
  const temp = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(temp, 'scodex-app-server-entry-'));
  const root = path.join(directory, 'project');
  await fs.mkdir(root);
  return { root, cleanup: async () => {
    const actual = await fs.realpath(directory);
    assert.equal(path.dirname(actual), temp);
    assert.match(path.basename(actual), /^scodex-app-server-entry-[\w-]+$/);
    await fs.rm(actual, { recursive: true });
  } };
}

test('App Server test entry honors an explicit executable and reports a missing override', async t => {
  const { root, cleanup } = await fixture();
  t.after(cleanup);
  const executable = path.join(root, 'codex.exe');
  await fs.writeFile(executable, 'fixture');
  assert.equal(resolveAppServerExecutable({ projectRoot: root, platform: 'win32', env: { SCODEX_TEST_APP_SERVER: executable } }), executable);
  assert.throws(() => resolveAppServerExecutable({ projectRoot: root, platform: 'win32', env: { SCODEX_TEST_APP_SERVER: path.join(root, 'missing.exe') } }), /SCODEX_TEST_APP_SERVER points to a missing or non-executable CLI/);
});

test('App Server test entry discovers the project binary, local Codex installation, or PATH without a personal hard-coded path', async t => {
  const { root, cleanup } = await fixture();
  t.after(cleanup);
  const projectBinary = path.join(root, 'bin', 'codex.exe');
  await fs.mkdir(path.dirname(projectBinary), { recursive: true });
  await fs.writeFile(projectBinary, 'fixture');
  assert.equal(resolveAppServerExecutable({ projectRoot: root, platform: 'win32', env: { LOCALAPPDATA: path.join(root, 'appdata'), Path: '' } }), projectBinary);

  await fs.unlink(projectBinary);
  const adjacentBinary = path.join(root, '..', 'bin', 'codex.exe');
  await fs.mkdir(path.dirname(adjacentBinary));
  await fs.writeFile(adjacentBinary, 'fixture');
  assert.equal(resolveAppServerExecutable({ projectRoot: root, platform: 'win32', env: {} }), adjacentBinary);
  await fs.unlink(adjacentBinary);
  const localBinary = path.join(root, 'appdata', 'OpenAI', 'Codex', 'bin', 'fixture', 'codex.exe');
  await fs.mkdir(path.dirname(localBinary), { recursive: true });
  await fs.writeFile(localBinary, 'fixture');
  assert.equal(resolveAppServerExecutable({ projectRoot: root, platform: 'win32', env: { LOCALAPPDATA: path.join(root, 'appdata'), Path: '' } }), localBinary);

  await fs.unlink(localBinary);
  const pathBinary = path.join(root, 'path-bin', 'codex.exe');
  await fs.mkdir(path.dirname(pathBinary), { recursive: true });
  const shim = path.join(root, 'shim', 'codex.cmd');
  await fs.mkdir(path.dirname(shim));
  await fs.writeFile(shim, 'fixture');
  const env = { Path: [path.dirname(shim), '"' + path.dirname(pathBinary) + '"'].join(path.delimiter) };
  assert.throws(() => resolveAppServerExecutable({ projectRoot: root, platform: 'win32', env }), /No Codex CLI executable was found/);
  await fs.writeFile(pathBinary, 'fixture');
  assert.equal(resolveAppServerExecutable({ projectRoot: root, platform: 'win32', env }), pathBinary);
});

test('App Server test entry fails fast with an actionable message when no executable is available', async t => {
  const { root, cleanup } = await fixture();
  t.after(cleanup);
  assert.throws(() => resolveAppServerExecutable({ projectRoot: root, platform: 'win32', env: { LOCALAPPDATA: '', Path: '' } }), error => {
    assert.match(error.message, /No Codex CLI executable was found/);
    assert.match(error.message, /SCODEX_TEST_APP_SERVER/);
    return true;
  });
});
