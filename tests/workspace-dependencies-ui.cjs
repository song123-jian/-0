const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { connect, wait } = require('./agent-workflow-ui.cjs');

const [candidate, reportDirectory] = process.argv.slice(2);
assert.ok(candidate, 'Pass the absolute path of the candidate executable');
const executable = path.resolve(candidate);
const version = require('../package.json').version;
const round = path.resolve(reportDirectory || path.join(__dirname, '../release/round-1.3.81'));
const bundledGitOnly = process.env.SCODEX_TEST_SYSTEM_PATH === '1';
const report = { executable, version, environment: `${os.platform()} ${os.release()} ${os.arch()}`, checks: [] };
const quote = JSON.stringify;
const scopeSelect = '[aria-label="配置范围"]';
const sharedSwitch = '[role="switch"][aria-label="Scodex 依赖项"]';
const projectSwitch = '[role="switch"][aria-label="环境 Scodex 依赖项"]';
const terminal = '.workbench-bottom-dock:not([hidden]) .terminal-panel';
const command = `${terminal} [aria-label="PowerShell 命令"]`;
let fixture, profile, home, app, socket, page;
const projectRoot = id => path.join(fixture, id);
const projectFile = id => path.join(projectRoot(id), '.scodex', 'codex-settings.json');
const sharedFile = () => path.join(home, 'codex-settings.json');
const read = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const note = (name, evidence) => { report.checks.push({ name, status: '成功', evidence }); console.log(`PASS ${name}`); };
const state = key => page.evaluate(`window.scodex.getAppState().then(state => state[${quote(key)}])`);
const visible = selector => page.evaluate(`Boolean(document.querySelector(${quote(selector)})?.getClientRects().length)`);
const checked = selector => page.evaluate(`document.querySelector(${quote(selector)})?.getAttribute('aria-checked')`);

async function click(selector, text) {
  const point = await wait(() => page.evaluate(`(() => {
    const item = [...document.querySelectorAll(${quote(selector)})].find(element => ${text === undefined ? 'true' : `element.textContent.trim() === ${quote(text)}`});
    if (!item || item.disabled || !item.getClientRects().length) return null;
    item.scrollIntoView({ behavior: 'instant', block: 'nearest', inline: 'nearest' });
    const { x, y, width, height } = item.getBoundingClientRect();
    const point = { x: x + width / 2, y: y + height / 2 };
    const hit = document.elementFromPoint(point.x, point.y);
    if (!item.contains(hit)) throw Error('Hit ' + (hit?.closest('.toast') ? 'toast' : hit?.nodeName || 'nothing'));
    return point;
  })()`), `Unavailable control: ${text || selector}`, 6000);
  for (const type of ['mousePressed', 'mouseReleased']) await page.command('Input.dispatchMouseEvent', { ...point, type, button: 'left', clickCount: 1 });
}

async function key(key, code, windowsVirtualKeyCode, modifiers = 0) {
  for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', { key, code, windowsVirtualKeyCode, modifiers, type });
}

async function launch() {
  const portFile = path.join(profile, 'DevToolsActivePort');
  await fs.rm(portFile, { force: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^SCODEX_(NODE|PYTHON|GIT)$/i.test(key) && (!bundledGitOnly || !/^path$/i.test(key))));
  if (bundledGitOnly) {
    const windows = process.env.SystemRoot || 'C:\\Windows';
    env.Path = [path.join(windows, 'System32'), windows].join(path.delimiter);
  }
  app = spawn(executable, ['--remote-debugging-port=0', `--user-data-dir=${profile}`, '--disable-gpu'], {
    windowsHide: true, stdio: 'ignore',
    env: { ...env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'rules') },
  });
  await new Promise((resolve, reject) => { app.once('spawn', resolve); app.once('error', reject); });
  const port = await wait(async () => Number((await fs.readFile(portFile, 'utf8')).split(/\r?\n/, 1)[0]), 'Candidate debug port');
  const target = await wait(async () => (await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json()))
    .find(item => item.type === 'page' && item.url.startsWith('file:')), 'Candidate main window with installed tools', 120_000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket);
  await wait(() => visible('[data-project-id="alpha"]'), 'Workbench project list');
  assert.equal(await state('version'), version);
  assert.equal((await state('workspaceTools')).installed, true);
}

async function stop() {
  const exited = () => app.exitCode !== null || app.signalCode !== null;
  try {
    if (app?.pid && !exited()) {
      if (page) await page.evaluate('window.scodex.quitApp()').catch(() => {});
      try { await wait(exited, 'Candidate exit', 12_000); }
      catch (error) { app.kill(); await wait(exited, 'Candidate stopped', 5_000); throw error; }
    }
  } finally { socket?.close(); socket = null; page = null; }
}

async function category(name) {
  if (!await visible('.settings-category')) await click('.settings-activity');
  await wait(() => visible('.settings-category'), 'Settings navigation');
  await click('.settings-category', name);
}

async function selectProject(id) {
  if (await visible('.settings-category')) await click('[aria-label="主页"]');
  const item = `[data-project-id=${quote(id)}]`;
  await click(item);
  await wait(() => visible(`${item}[aria-current="true"]`), `Selected project ${id} in the renderer`);
  assert.equal(await state('activeProjectId'), id);
}

async function terminalProbe(id, enabled) {
  if (await visible('.settings-category')) await click('[aria-label="主页"]');
  if (!await visible(terminal)) await key('j', 'KeyJ', 74, 2);
  await wait(() => page.evaluate(`document.querySelector(${quote(command)})?.disabled === false`), 'Actual PowerShell ready');
  const gitProbe = bundledGitOnly ? "Write-Output ('SCO_GIT|' + (Get-Command git -ErrorAction SilentlyContinue).Source + '|' + $env:SCODEX_GIT); if ($env:SCODEX_GIT) { git --version }; " : '';
  const probe = "Write-Output ('SCO_DEP|' + (Get-Location).Path + '|' + $env:SCODEX_NODE + '|' + $env:SCODEX_PYTHON); if ($env:SCODEX_NODE -and $env:SCODEX_PYTHON) { & $env:SCODEX_NODE --version; & $env:SCODEX_PYTHON --version }; " + gitProbe + "Write-Output 'SCO_DEP_DONE'";
  const submit = `${terminal} [aria-label="执行命令"]`;
  await page.evaluate(`(() => {
    const item = document.querySelector(${quote(command)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(item, ${quote(probe)});
    item.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await wait(() => page.evaluate(`document.querySelector(${quote(submit)})?.disabled === false`), 'Terminal submit enabled');
  assert.equal(await page.evaluate(`(() => {
    const button = document.querySelector(${quote(submit)});
    if (button?.disabled || !button?.getClientRects().length) return false;
    button.click();
    return true;
  })()`), true);
  await wait(() => page.evaluate(`document.querySelector(${quote(command)})?.value === ''`), 'Terminal accepted command');
  const lines = await wait(async () => {
    const text = await page.evaluate(`document.querySelector(${quote(terminal + ' .terminal-output pre')})?.textContent`);
    const error = await page.evaluate(`document.querySelector(${quote(terminal + ' [role=alert]')})?.textContent`);
    if (error) throw Error(error);
    const parts = text?.split(/\r?\n/).map(line => line.trim()) || [];
    return parts.includes('SCO_DEP_DONE') && parts;
  }, 'Tool probe output');
  const [, directory, node, python] = lines.find(line => line.startsWith('SCO_DEP|')).split('|');
  assert.equal(path.resolve(directory).toLowerCase(), path.resolve(projectRoot(id)).toLowerCase());
  let gitVersion;
  if (enabled) {
    const installed = (await state('workspaceTools')).directory;
    const executables = [node, python];
    if (bundledGitOnly) {
      const [, git, managed] = lines.find(line => line.startsWith('SCO_GIT|')).split('|');
      assert.ok(git && managed);
      assert.equal(path.win32.normalize(git).toLowerCase(), path.win32.normalize(managed).toLowerCase());
      gitVersion = (await state('workspaceTools')).gitVersion;
      assert.ok(gitVersion && lines.includes('git version ' + gitVersion));
      executables.push(git);
    }
    for (const executable of executables) {
      const relative = path.relative(installed, executable);
      assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
    }
    assert.ok(lines.includes('v24.11.0'));
    assert.ok(lines.includes('Python 3.13.9'));
  } else {
    assert.equal(node, ''); assert.equal(python, '');
    if (bundledGitOnly) assert.ok(lines.includes('SCO_GIT||'));
  }
  return { project: id, bundled: enabled, ...(enabled ? { node: '24.11.0', python: '3.13.9' } : {}), ...(gitVersion ? { git: gitVersion } : {}) };
}

async function main() {
  await fs.access(executable);
  const base = await fs.realpath(os.tmpdir());
  fixture = await fs.mkdtemp(path.join(base, 'scodex-workspace-dependencies-'));
  profile = path.join(fixture, 'profile'); home = path.join(fixture, 'home');
  await Promise.all([profile, home, path.dirname(projectFile('alpha')), projectRoot('beta')].map(directory => fs.mkdir(directory, { recursive: true })));
  const defaults = { workspaceDependencies: true, sandboxMode: 'workspace-write', approvalPolicy: 'on-request', webSearch: 'disabled' };
  await fs.writeFile(sharedFile(), quote(defaults));
  await fs.writeFile(projectFile('alpha'), quote({ workspaceDependencies: false, webSearch: 'cached' }));
  await fs.writeFile(path.join(profile, 'settings.json'), quote({
    workspaceRoot: projectRoot('alpha'), activeProjectId: 'alpha',
    projects: ['alpha', 'beta'].map(id => ({ id, name: id, path: projectRoot(id) })),
    preferences: { trayEnabled: false, browserPanelOpen: false, closeConfirmation: 'keyboardOnly', terminalPlacement: 'bottom', showBottomPanelControl: true },
  }));
  try {
    await launch();
    await category('配置');
    await wait(() => visible(scopeSelect), 'Configuration scope');
    assert.equal(await page.evaluate(`document.querySelector(${quote(scopeSelect)}).value`), 'shared');
    assert.equal(await checked(sharedSwitch), 'true');
    await category('环境');
    assert.equal(await checked(projectSwitch), 'false');
    await page.evaluate(`document.querySelector(${quote(projectSwitch)}).focus()`);
    await key(' ', 'Space', 32);
    await wait(async () => await checked(projectSwitch) === 'true' && (await read(projectFile('alpha'))).workspaceDependencies === true, 'Project A persists enabled state');
    assert.deepEqual(await read(projectFile('alpha')), { workspaceDependencies: true, webSearch: 'cached' });
    assert.deepEqual(await read(sharedFile()), defaults);

    await selectProject('beta');
    await category('环境');
    assert.equal(await checked(projectSwitch), 'true');
    await click(projectSwitch);
    await wait(async () => await checked(projectSwitch) === 'false' && (await read(projectFile('beta'))).workspaceDependencies === false, 'Project B persists disabled state');
    assert.deepEqual(await read(projectFile('beta')), { workspaceDependencies: false });
    assert.equal((await read(projectFile('alpha'))).workspaceDependencies, true);
    assert.deepEqual(await read(sharedFile()), defaults);
    // Switches configure new shells. Open the dock only after both saves so that
    // switching projects cannot prestart a shell with the old dependency value.
    note('乙项目从共享默认继承，关闭后不加载内置工具且甲项目不变', await terminalProbe('beta', false));
    await selectProject('alpha');
    note('甲项目读取自己的覆盖项，键盘开启后实际加载内置工具', await terminalProbe('alpha', true));

    await stop(); await launch();
    assert.equal(await state('activeProjectId'), 'alpha');
    await category('环境');
    assert.equal(await checked(projectSwitch), 'true');
    const alpha = await terminalProbe('alpha', true);
    await selectProject('beta');
    await category('环境');
    assert.equal(await checked(projectSwitch), 'false');
    const beta = await terminalProbe('beta', false);
    await category('配置');
    assert.equal(await checked(sharedSwitch), 'true');
    assert.deepEqual(await read(sharedFile()), defaults);
    note('完整退出后恢复两个项目不同的界面值及实际终端环境', { alpha, beta, shared: true });
  } finally {
    try { await stop(); }
    finally {
      if (!app?.pid || app.exitCode !== null || app.signalCode !== null) {
        const resolved = await fs.realpath(fixture);
        assert.equal(path.dirname(resolved), base);
        assert.ok(path.basename(resolved).startsWith('scodex-workspace-dependencies-'));
        await fs.rm(resolved, { recursive: true });
        report.fixtureCleaned = true;
      }
    }
  }
  const hash = async file => {
    const sha = createHash('sha256');
    for await (const chunk of createReadStream(file)) sha.update(chunk);
    return sha.digest('hex');
  };
  const adjacentAsar = path.join(path.dirname(executable), 'resources', 'app.asar');
  const asar = await hash(adjacentAsar).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null; // A single-file portable executable embeds the ASAR.
  });
  report.hashes = { exe: await hash(executable), ...(asar ? { asar } : {}) };
  report.status = '成功';
  const output = await fs.mkdtemp(path.join(round, 'workspace-dependencies-ui-'));
  const evidence = path.join(output, 'actual-ui.json');
  await fs.writeFile(evidence, quote(report, null, 2) + '\n', { flag: 'wx' });
  console.log(evidence);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
