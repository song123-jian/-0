const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const root = path.resolve(__dirname, '..');
const executable = path.resolve(process.argv[2]);
const output = path.resolve(process.argv[3]);
const release = path.join(root, 'release');
const relative = path.relative(release, output);
assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'Report directory must be inside release');
const version = require('../package.json').version;
const nativePicker = process.argv.includes('--native-picker');
const fixture = path.join(output, 'fixture');
const profile = path.join(fixture, 'profile');
const isolatedHome = path.join(fixture, 'home');
const extension = path.join(fixture, 'extension');
const registry = path.join(profile, 'browser-extensions.json');
const settingsUrl = '/fixture-page';
const name = 'Scodex local extension test';
const switchSelector = `[aria-label="启用 ${name}"]`;
const removeSelector = `[aria-label="移除扩展 ${name}"]`;
const report = { status: '未测试', executable, version, checks: [], fixture,
  environment: 'Windows x64; isolated profile, two projects, loopback HTTP page and local Manifest V3 fixture',
  nativeDialogs: 'The test supplies the folder selection and confirmation results at Electron dialog boundaries.' };
let child, server, page, rendererSocket, inspectorSocket, main, browserPort;

async function attach(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  return { socket, api: connect(socket) };
}

async function launch(dialogFixture = true) {
  browserPort = await freePort();
  const inspectorPort = dialogFixture ? await freePort() : null;
  const args = [`--remote-debugging-port=${browserPort}`, `--user-data-dir=${profile}`, '--disable-gpu'];
  if (inspectorPort) args.push(`--inspect=127.0.0.1:${inspectorPort}`);
  child = spawn(executable, args, { windowsHide: true, stdio: 'ignore',
    env: { ...process.env, SCODEX_HOME: isolatedHome, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'),
      SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'reference-agents') } });
  const getTargets = port => fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json());
  const target = await wait(async () => (await getTargets(browserPort))
    .find(item => item.type === 'page' && item.url.startsWith('file:')), 'Workbench renderer', 45000);
  ({ socket: rendererSocket, api: page } = await attach(target));
  await wait(() => page.evaluate('window.scodex?.getAppState().then(state => state.version)'), 'Workbench initialized');
  assert.equal(await page.evaluate('window.scodex.getAppState().then(state => state.version)'), version);
  if (!inspectorPort) return;
  const inspector = await wait(async () => (await getTargets(inspectorPort))[0], 'Electron inspector');
  ({ socket: inspectorSocket, api: main } = await attach(inspector));
  await main.evaluate(`(() => {
    const load = process.getBuiltinModule('module').createRequire(process.resourcesPath + '/app.asar/electron/main.cjs');
    const { dialog } = load('electron');
    const state = globalThis.__extensionDialogFixture = { selection: null, answer: 0, events: [] };
    const open = dialog.showOpenDialog.bind(dialog);
    const confirm = dialog.showMessageBox.bind(dialog);
    dialog.showOpenDialog = (...args) => {
      const options = args.at(-1);
      if (options.title !== '选择已解压的浏览器扩展') return open(...args);
      state.events.push({ type: 'picker', properties: options.properties });
      return Promise.resolve({ canceled: state.selection === null, filePaths: state.selection ? [state.selection] : [] });
    };
    dialog.showMessageBox = (...args) => {
      const options = args.at(-1);
      if (!['添加浏览器扩展', '移除浏览器扩展'].includes(options.title)) return confirm(...args);
      const { title, message, detail, defaultId, cancelId } = options;
      state.events.push({ title, message, detail, defaultId, cancelId });
      return Promise.resolve({ response: state.answer });
    };
  })()`);
}

async function stop() {
  if (!child) return;
  inspectorSocket?.close();
  inspectorSocket = main = null;
  if (child.exitCode === null && child.signalCode === null && page) await page.evaluate('window.scodex.quitApp()').catch(() => {});
  try {
    await wait(() => child.exitCode !== null || child.signalCode !== null, 'Workbench process exit', 12000);
  } finally {
    rendererSocket?.close(); inspectorSocket?.close();
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await wait(() => child.exitCode !== null || child.signalCode !== null, 'Test process terminated', 12000);
    }
  }
  assert.equal(child.exitCode, 0);
  child = page = main = rendererSocket = inspectorSocket = null;
}

const state = () => page.evaluate('window.scodex.getBrowserExtensions()');
const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
const enabled = selector => page.evaluate(`Boolean(${query(selector)} && !${query(selector)}.disabled)`);
const persisted = async () => JSON.parse(await fs.readFile(registry, 'utf8')).entries;
const check = name => report.checks.push({ name, status: '成功' });
const addButton = '[data-extension-test-add]';
const selectAddButton = `(() => {
  const button = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === '添加扩展');
  if (!button) return false;
  button.dataset.extensionTestAdd = 'true';
  return true;
})()`;
async function click(selector) {
  await wait(() => enabled(selector), selector);
  await page.evaluate(`${query(selector)}.click()`);
}
async function openSettings() {
  await click('.settings-activity');
  await wait(() => page.evaluate(`Boolean([...document.querySelectorAll('.settings-category')]
    .find(item => item.textContent.trim() === '浏览器'))`), 'Browser category');
  await page.evaluate(`[...document.querySelectorAll('.settings-category')].find(item => item.textContent.trim() === '浏览器').click()`);
  await wait(() => page.evaluate(selectAddButton), 'Extensions settings');
}
async function useDialog(selection, answer, selector = addButton) {
  await main.evaluate(`Object.assign(globalThis.__extensionDialogFixture, ${JSON.stringify({ selection, answer, events: [] })})`);
  await click(selector);
  await wait(() => main.evaluate('globalThis.__extensionDialogFixture.events.length'), 'Main process reached dialog');
  await wait(() => enabled(addButton), 'Browser settings idle');
  return main.evaluate('globalThis.__extensionDialogFixture.events');
}
async function home() {
  await click('.activity-rail [aria-label="主页"]');
}
async function pickProject(id) {
  const selector = `[data-project-id="${id}"]`;
  await click(selector);
  await wait(() => page.evaluate(`${query(selector)}?.getAttribute('aria-current') === 'true'`), `Selected project ${id}`);
}
async function openPage(project, marker) {
  const url = `http://127.0.0.1:${server.address().port}${settingsUrl}?case=${project}`;
  await page.evaluate(`window.scodex.browserAction(${JSON.stringify({ type: 'new', url })})`);
  const target = await wait(async () => (await fetch(`http://127.0.0.1:${browserPort}/json/list`).then(response => response.json()))
    .find(tab => tab.type === 'page' && tab.url === url), 'Local browser page');
  const { socket, api } = await attach(target);
  try {
    await wait(() => api.evaluate('document.readyState === "complete" && document.body.textContent.includes("Scodex extension fixture")'), 'Local page loaded');
    const readMarker = () => api.evaluate('document.documentElement.dataset.scodexTestExtension || ""');
    if (marker) await wait(async () => (await readMarker()) === marker, 'Content script marker');
    assert.equal(await readMarker(), marker);
  } finally { socket.close(); }
}

async function run() {
  await fs.mkdir(output);
  const first = path.join(fixture, 'first');
  const second = path.join(fixture, 'second');
  await fs.mkdir(fixture);
  await Promise.all([profile, isolatedHome, first, second, extension].map(directory => fs.mkdir(directory)));
  const manifest = { manifest_version: 3, name, version: '1.0.0',
    content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['mark.js'], run_at: 'document_end' }] };
  await fs.writeFile(path.join(extension, 'manifest.json'), JSON.stringify(manifest));
  await fs.writeFile(path.join(extension, 'mark.js'), 'document.documentElement.dataset.scodexTestExtension = "loaded";\n');
  const now = new Date().toISOString();
  await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ workspaceRoot: first, activeProjectId: 'first', projects: [
    { id: 'first', name: '扩展验收 A', path: first, createdAt: now, updatedAt: now },
    { id: 'second', name: '扩展验收 B', path: second, createdAt: now, updatedAt: now },
  ], preferences: { contextAccess: 'manual', closeConfirmation: 'never', closeToTray: false, browserPanelOpen: true } }));
  const sha256 = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
  [report.executableSha256, report.asarSha256] = await Promise.all([
    sha256(executable), sha256(path.join(path.dirname(executable), 'resources/app.asar')),
  ]);
  server = http.createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<!doctype html><title>Scodex extension fixture</title><p>Scodex extension fixture</p>');
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  await launch(!nativePicker);
  await openSettings();
  assert.deepEqual(await state(), []);
  if (nativePicker) {
    report.nativeDialogs = 'Windows folder selection and cancellation of the actual extension warning are driven from the isolated window.';
    await click(addButton);
    await wait(async () => !(await enabled(addButton)), 'The native picker is pending');
    console.log(JSON.stringify({ nativePickerReady: true, fixtureExtension: extension, mainProcessId: child.pid }));
    await wait(() => enabled(addButton), 'Return from native folder selection and confirmation', 150000);
    assert.deepEqual(await state(), []);
    await assert.rejects(fs.access(registry), { code: 'ENOENT' });
    assert.equal(await page.evaluate('Boolean(document.querySelector(".integration-error"))'), false);
    check('native-dialog-returns-without-installing-extension');
    await stop();
    report.status = '成功';
    return;
  }
  assert.deepEqual(await useDialog(null, 0), [{ type: 'picker', properties: ['openDirectory'] }]);
  assert.deepEqual(await state(), []);
  const canceled = await useDialog(extension, 0);
  assert.equal(canceled[1].title, '添加浏览器扩展');
  assert.match(canceled[1].message, /Scodex local extension test 1\.0\.0/);
  assert.ok(canceled[1].detail.includes(extension));
  assert.match(canceled[1].detail, /网页脚本匹配范围 http:\/\/127\.0\.0\.1\/\*/);
  assert.equal(canceled[1].defaultId, 0);
  assert.equal(canceled[1].cancelId, 0);
  assert.deepEqual(await state(), []);
  check('folder-picker-and-add-cancel');
  await useDialog(first, 1);
  await wait(() => page.evaluate('document.querySelector(".integration-error")?.textContent.includes("manifest.json")'), 'Invalid directory reported');
  assert.deepEqual(await state(), []);
  check('invalid-directory-leaves-registry-empty');
  await useDialog(extension, 1);
  await wait(() => page.evaluate(`${query(switchSelector)}?.getAttribute('aria-checked') === 'true'`), 'Added extension row');
  const [entry] = await persisted();
  assert.equal(entry.path, await fs.realpath(extension));
  assert.equal(entry.enabled, true);
  assert.equal((await state())[0].loaded, true);
  await useDialog(extension, 1);
  await wait(() => page.evaluate('document.querySelector(".integration-error")?.textContent.includes("此扩展已添加")'), 'Duplicate reported');
  assert.equal((await persisted()).length, 1);
  await home();
  await openPage('first', 'loaded');
  await pickProject('second');
  await openPage('second', 'loaded');
  check('ui-add-and-deduplicate-with-live-content-script-in-both-projects');
  await stop();
  await launch();
  await openSettings();
  await wait(() => page.evaluate(`${query(switchSelector)}?.getAttribute('aria-checked') === 'true'`), 'Restored extension row');
  await home();
  await pickProject('second');
  await openPage('after-restart', 'loaded');
  check('restored-setting-and-script-after-restart');
  await openSettings();
  const removal = await useDialog(null, 0, removeSelector);
  assert.equal(removal[0].title, '移除浏览器扩展');
  assert.equal(removal[0].cancelId, 0);
  assert.equal((await state())[0].loaded, true);
  await useDialog(null, 1, removeSelector);
  await wait(() => page.evaluate(`!${query(removeSelector)}`), 'Removed extension row');
  assert.deepEqual(await state(), []);
  assert.deepEqual(await persisted(), []);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(extension, 'manifest.json'), 'utf8')), manifest);
  await home();
  await openPage('after-removal', '');
  check('remove-unloads-the-script-and-preserves-source');
  await stop();
  await launch(false);
  await openSettings();
  assert.deepEqual(await state(), []);
  assert.equal(await page.evaluate(`Boolean(${query(removeSelector)})`), false);
  await home();
  await pickProject('first');
  await openPage('after-removal-restart', '');
  check('removal-survives-restart-without-dialog-fixtures');
  await stop();
  report.status = '成功';
}

(async () => {
  try { await run(); }
  catch (error) { process.exitCode = 1; console.error(error); }
  finally {
    await stop().catch(error => { process.exitCode = 1; console.error(error); report.status = '未测试'; });
    if (server) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    if (report.status === '成功') await fs.writeFile(path.join(output, 'actual-ui.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ status: report.status, checks: report.checks }));
  }
})();
