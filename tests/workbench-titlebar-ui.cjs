// Launch the real main process with a built renderer and an isolated profile.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');

const root = path.resolve(__dirname, '..');
const version = require('../package.json').version;
const packagedExe = process.env.SCODEX_TITLEBAR_EXE && path.resolve(process.env.SCODEX_TITLEBAR_EXE);
const expectedVersion = process.env.SCODEX_TITLEBAR_VERSION || version;
const q = JSON.stringify;
const output = process.argv.slice(2).find(arg => !arg.startsWith('--'));
const native = process.argv.includes('--native');
const bar = '.app-menu-bar';
const top = label => `${bar} button[aria-label=${q(label)}]`;
const rail = label => `.reference-shell > .activity-rail button[aria-label=${q(label)}]`;
const menu = id => `[data-app-menu-id=${q(id)}]`;
const sockets = [], checks = [];
let app, exited, fixture, preview, page;

async function attach(port, select) {
  const target = await wait(async () => (await fetch(`http://127.0.0.1:${port}/json/list`).then(res => res.json())).find(select), 'Electron debug target', 30000);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  sockets.push(socket);
  await once(socket, 'open');
  return connect(socket);
}
const evaluate = code => page.evaluate(code);
const until = (code, label) => wait(() => evaluate(code), label);
const ready = () => until('Boolean(window.scodex && document.querySelector(".reference-new-chat:not(:disabled)"))', 'Workbench ready');
const active = label => until(`document.querySelector(${q(rail(label))})?.getAttribute('aria-current') === 'page'`, `View: ${label}`);
const history = () => evaluate(`[${q(top('后退'))},${q(top('前进'))}].map(s => document.querySelector(s)?.disabled)`);
const sidebar = expanded => until(`document.querySelector(${q(top(expanded ? '收起侧栏' : '展开侧栏'))})?.getAttribute('aria-expanded') === '${expanded}' && document.querySelector('#workbench-sidebar').offsetWidth ${expanded ? '>= 180' : '=== 0'}`, 'Project sidebar state: ' + expanded);
const record = (name, evidence) => { checks.push({ name, evidence }); console.log('PASS ' + name); };

async function click(selector) {
  const point = await until(`(() => {
    const el = document.querySelector(${q(selector)});
    if (!el || el.disabled || !el.getClientRects().length) return false;
    const { x, y, width, height } = el.getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  })()`, `Clickable: ${selector}`);
  for (const type of ['mousePressed', 'mouseReleased']) await page.command('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
}
async function key(key, windowsVirtualKeyCode, modifiers = 0) {
  for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode, modifiers,
    ...(type === 'keyDown' && key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) });
}

async function layout() {
  const value = await evaluate(`(() => {
    const box = el => el?.getBoundingClientRect().toJSON();
    const bar = document.querySelector(${q(bar)}), drag = bar.querySelector('.app-menu-drag-region');
    const overlay = navigator.windowControlsOverlay;
    return { viewport: [innerWidth, innerHeight], bar: box(bar), rail: box(document.querySelector('.reference-shell > .activity-rail')),
      sidebar: box(document.querySelector('.reference-shell > .rail')), home: box(document.querySelector(${q(rail('主页'))})),
      buttons: [...bar.querySelectorAll('button')].map(el => ({ label: el.getAttribute('aria-label') || el.textContent, ...box(el) })),
      drag: box(drag), dragRegion: drag && getComputedStyle(drag).webkitAppRegion,
      overlay: overlay?.visible && overlay.getTitlebarAreaRect().toJSON(),
      historyInRail: Boolean(document.querySelector(${q(rail('后退'))})), brand: document.querySelector('.reference-app-menu strong').textContent,
      sidebarContent: [...document.querySelectorAll('.brand-row strong, .reference-new-chat span, .project-section-heading span, .recent-section-heading span')]
        .map(el => [el.textContent, el.getBoundingClientRect().width, el.getBoundingClientRect().height]),
      sidebarClip: document.querySelector('#workbench-sidebar').clientWidth < document.querySelector('#workbench-sidebar').scrollWidth };
  })()`);
  assert.deepEqual(value.buttons.map(el => el.label), ['收起侧栏', '后退', '前进', '文件', '编辑', '视图', '帮助']);
  assert.equal(value.bar.top, 0);
  assert.equal(value.rail.top, value.bar.bottom);
  assert.equal(value.sidebar.top, value.bar.bottom);
  assert.ok(value.home.top >= value.bar.bottom + 8);
  assert.deepEqual([value.home.width, value.home.height], [36, 36]);
  assert.equal(value.historyInRail, false);
  assert.equal(value.brand, 'Scodex');
  assert.ok(value.sidebar.width >= 180 && !value.sidebarClip);
  assert.deepEqual(value.sidebarContent.map(([text]) => text), ['Scodex', '新聊天', '项目', '最近']);
  assert.ok(value.sidebarContent.every(([,width,height]) => width > 24 && height > 0 && height <= 30), q(value.sidebarContent));
  assert.ok(value.overlay?.right < value.viewport[0] && value.bar.bottom >= value.overlay.bottom);
  assert.ok(value.buttons.every((el,i,all) => el.y === all[0].y && (!i || el.left >= all[i-1].right) && el.right <= value.overlay.right));
  assert.equal(value.dragRegion, 'drag');
  assert.ok(value.drag.width > 0 && value.drag.left >= value.buttons.at(-1).right && value.drag.right <= value.overlay.right + 1);
  return { viewport: value.viewport, barHeight: value.bar.height, captionLeft: value.overlay.right, homeY: value.home.y, sidebarWidth: value.sidebar.width,
    controls: value.buttons.map(({ label, x, y }) => [label, x, y]) };
}

async function main() {
  assert.equal(process.platform, 'win32');
  if (output) await assert.rejects(fs.access(output), { code: 'ENOENT' });
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-titlebar-ui-'));
  const dir = name => path.join(fixture, name);
  const [profile, home, workspace, launcher, outDir] = ['profile', 'home', 'workspace', 'launcher', 'dist'].map(dir);
  await Promise.all(['profile', 'home', 'workspace', 'launcher', 'reference', 'agents', 'appdata', 'localappdata'].map(name => fs.mkdir(dir(name))));
  const settings = path.join(profile, 'settings.json');
  await fs.writeFile(settings, q({ workspaceRoot: workspace, activeProjectId: 'fixture', projects: [{ id: 'fixture', name: '标题栏验收', path: workspace }],
    preferences: { railCollapsed: false, showNavigationPanel: true, browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'never', themeMode: 'light' } }), { flag: 'wx' });
  let origin;
  if (!packagedExe) {
    const { build, preview: serve } = await import('vite');
    await build({ root, build: { outDir, emptyOutDir: false } });
    preview = await serve({ root, preview: { host: '127.0.0.1', port: 0, strictPort: true }, build: { outDir } });
    origin = 'http://127.0.0.1:' + preview.httpServer.address().port + '/';
    await fs.writeFile(path.join(launcher, 'package.json'), q({ name: 'scodex-titlebar-test', version, main: 'start.cjs' }), { flag: 'wx' });
    await fs.writeFile(path.join(launcher, 'start.cjs'), `
      const { BrowserWindow } = require('electron');
      const load = BrowserWindow.prototype.loadURL;
      BrowserWindow.prototype.loadURL = function (url, ...args) {
        return load.call(this, url === 'http://127.0.0.1:4178' ? ${q(origin)} : url, ...args);
      };
      require(${q(path.join(root, 'electron', 'main.cjs'))});
    `, { flag: 'wx' });
  }
  const port = await freePort(), inspectPort = await freePort();
  app = spawn(packagedExe || require('electron'), [...(packagedExe ? [] : [launcher]), '--user-data-dir=' + profile, '--scodex-home=' + home, '--remote-debugging-port=' + port,
    '--inspect=127.0.0.1:' + inspectPort, '--disable-gpu', '--no-proxy-server'], {
    cwd: root, windowsHide: true, stdio: 'ignore', env: { ...process.env, CODEX_HOME: home, SCODEX_HOME: home,
      SCODEX_REFERENCE_HOME: dir('reference'), SCODEX_REFERENCE_AGENTS_HOME: dir('agents'), APPDATA: dir('appdata'), LOCALAPPDATA: dir('localappdata') },
  });
  exited = once(app, 'exit');
  page = await attach(port, t => t.type === 'page' && t.url.startsWith(origin || 'file:') && !t.url.includes('workspaceWindow='));
  const inspector = await attach(inspectPort, t => t.type === 'node');
  assert.equal(await inspector.evaluate('process.pid'), app.pid);
  const windowCommand = body => inspector.evaluate(`(() => {
    const win = process.mainModule.require('electron').BrowserWindow.getAllWindows().find(win => win.webContents.getURL().startsWith(${q(origin || 'file:')}) && !win.webContents.getURL().includes('workspaceWindow='));
    if (!win) throw new Error('Test window not found');
    ${body}
  })()`);
  await ready();
  assert.equal(path.normalize(await evaluate('window.scodex.getAppState().then(state => state.userDataPath)')), profile);
  if (packagedExe) assert.equal(await evaluate('window.scodex.getAppState().then(state => state.version)'), expectedVersion);
  await page.command('Page.bringToFront');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll(${q(bar + ' button')})].map(el => el.getAttribute('aria-label') || el.textContent)`),
    ['收起侧栏', '后退', '前进', '文件', '编辑', '视图', '帮助'], 'Sidebar and history controls belong in the top row');
  const standard = await layout();
  assert.equal(await windowCommand('return win.isMenuBarVisible()'), false);
  assert.deepEqual(await history(), [true, true]);
  record('Single top row with native caption controls', standard);

  await click(top('收起侧栏')); await sidebar(false);
  await wait(async () => JSON.parse(await fs.readFile(settings, 'utf8')).preferences.railCollapsed === true, 'Saved collapsed sidebar');
  await page.command('Page.reload'); await ready(); await sidebar(false);
  await evaluate(`document.querySelector(${q(top('展开侧栏'))}).focus()`);
  await key('Enter', 13); await sidebar(true);
  record('Sidebar persists on reload and reopens with Enter');

  await click(rail('最近')); await active('最近');
  await click(rail('定时任务')); await active('定时任务');
  assert.deepEqual(await history(), [false, true]);
  await click(top('后退')); await active('最近');
  assert.deepEqual(await history(), [false, false]);
  await click(top('前进')); await active('定时任务');
  await key('ArrowLeft', 37, 1); await active('最近');
  await key('ArrowRight', 39, 1); await active('定时任务');
  await click(rail('主页')); await active('主页');
  record('History bounds, mouse and Alt shortcuts');

  await click(menu('file'));
  await until('Boolean(document.querySelector(\'.app-menu-popover[aria-label="文件"]\'))', 'File menu opens');
  await key('Escape', 27);
  await evaluate(`document.querySelector(${q(menu('help'))}).focus()`);
  await key('ArrowDown', 40);
  await until('document.activeElement.matches(\'.app-menu-popover[aria-label="帮助"] [role="menuitem"]\')', 'Menu keyboard focus');
  await key('Escape', 27);
  assert.equal(await evaluate('document.activeElement.dataset.appMenuId'), 'help');
  await key('F11', 122); await wait(() => windowCommand('return win.isFullScreen()'), 'Fullscreen entered');
  await key('F11', 122); await wait(async () => !await windowCommand('return win.isFullScreen()'), 'Fullscreen exited');
  record('Menu pointer and keyboard focus, Escape and F11');

  await windowCommand('win.setSize(1080, 700); return true');
  await until('innerWidth <= 1080', 'Resized window');
  const narrow = await layout();
  await windowCommand('win.webContents.setZoomFactor(2); return true');
  await until('innerWidth <= 540', 'Zoomed window');
  const zoomed = await layout();
  await click(menu('help'));
  assert.equal(await evaluate(`document.querySelector('.app-menu-popover')?.getBoundingClientRect().right <= innerWidth`), true);
  await key('Escape', 27);
  await windowCommand('win.webContents.setZoomFactor(1); return true');
  record('Minimum-size window and 200% zoom', { narrow, zoomed });
  sockets[1].close(); // An attached Node inspector can hold the app open during shutdown.
  if (native) {
    console.log(`READY ${app.pid}: isolated workbench ready for native input; finish by closing the window.`);
    await wait(() => app.exitCode !== null, 'Native close', 300000);
    assert.equal(app.exitCode, 0);
  }
}

async function cleanup() {
  sockets[1]?.close();
  try {
    if (app && app.exitCode === null && app.signalCode === null) {
      try {
        await page?.evaluate('window.scodex.quitApp()');
        await wait(() => app.exitCode !== null || app.signalCode !== null, 'Isolated app exit', 8000);
      } finally { if (app.exitCode === null && app.signalCode === null) app.kill(); }
    }
    await exited;
  } finally {
    sockets.forEach(socket => socket.close());
    await preview?.close();
    if (fixture) {
      const actual = await fs.realpath(fixture);
      assert.equal(path.dirname(actual).toLowerCase(), (await fs.realpath(os.tmpdir())).toLowerCase());
      assert.match(path.basename(actual), /^scodex-titlebar-ui-[a-zA-Z0-9]+$/);
      await fs.rm(actual, { recursive: true, maxRetries: 3, retryDelay: 150 });
    }
  }
}

(async () => {
  try { await main(); }
  catch (error) { console.error(error.stack); process.exitCode = 1; }
  finally { await cleanup(); }
  if (process.exitCode) return;
  if (output) await fs.writeFile(output, JSON.stringify({ version: expectedVersion, packagedExe, electron: require('electron/package.json').version,
    environment: `${os.platform()} ${os.release()} ${os.arch()} / Node ${process.version}`, checks, nativeClose: native }, null, 2) + '\n', { flag: 'wx' });
  console.log(`Verified ${checks.length} title-bar scenarios.`);
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
