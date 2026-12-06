const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const root = path.resolve(__dirname, '..');
const executable = path.resolve(process.env.SCODEX_BROWSER_ACTIVITY_EXE || path.join(root, 'release/round-1.3.81/candidate-r4/win-unpacked/Scodex工作台.exe'));
const output = path.resolve(process.env.SCODEX_BROWSER_ACTIVITY_OUTPUT || path.join(root, 'release/round-1.3.81/browser-activity-ui'));
const relative = path.relative(path.join(root, 'release'), output);
if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw Error('UI 报告目录必须在项目 release 内。');
const fixture = path.join(output, 'fixture');
const profile = path.join(fixture, 'profile');
const home = path.join(fixture, 'home');
const downloads = path.join(fixture, 'downloads');
const version = require(path.join(root, 'package.json')).version;
const report = { status: '未测试', executable, version, checks: [] };
let app, socket, page, server, fixtureOwned = false;

async function launch(port) {
  app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--disable-gpu'], {
    windowsHide: true, stdio: 'ignore',
    env: { ...process.env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') },
  });
  const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json()))
    .find(item => item.type === 'page' && item.url.startsWith('file:')), 'Electron ready', 45000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket);
  await wait(() => page.evaluate('document.querySelector(".app-menu-trigger") && window.scodex.getAppState().then(state => state.version)'), 'Workbench ready');
  assert.equal(await page.evaluate('window.scodex.getAppState().then(state => state.version)'), version);
}

async function stop() {
  if (page && app?.exitCode === null) await page.evaluate('window.scodex.quitApp()').catch(() => {});
  if (app && app.exitCode === null) await wait(() => app.exitCode !== null || app.signalCode !== null, 'Electron exit', 15000).catch(() => app.kill());
  socket?.close(); socket = null; page = null;
}

const activity = () => page.evaluate('Promise.all([window.scodex.getBrowserHistory(), window.scodex.getBrowserDownloads()]).then(([history, downloads]) => ({ history, downloads }))');
const browserAction = (action) => page.evaluate('window.scodex.browserAction(' + JSON.stringify(action) + ')');

async function main() {
  await fs.mkdir(output, { recursive: true });
  await fs.mkdir(fixture);
  fixtureOwned = true;
  await fs.mkdir(profile, { recursive: true });
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(downloads, { recursive: true });
  await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ projects: [], activeProjectId: '', preferences: {
    contextAccess: 'chat-only', closeConfirmation: 'never', closeToTray: false, browserAskBeforeDownload: false, browserDownloadDirectory: downloads,
  } }));
  await fs.writeFile(path.join(home, 'codex-settings.json'), JSON.stringify({ sandboxMode: 'danger-full-access', approvalPolicy: 'never' }));
  server = http.createServer((request, response) => {
    if (request.url === '/page') { response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); response.end('<title>Example page</title><h1>Browser history test</h1>'); return; }
    if (request.url === '/download') { response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="report.txt"' }); response.end('downloaded report'); return; }
    response.writeHead(404); response.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const port = await freePort();
  await launch(port);

  await browserAction({ type: 'new', url: base + '/page' });
  await wait(async () => (await activity()).history.some(item => item.url === base + '/page'), 'Page entered history');
  await browserAction({ type: 'new', url: base + '/download' });
  await wait(async () => (await activity()).downloads.some(item => item.filename === 'report.txt'), 'Download entered history', 20000);
  assert.equal(await fs.readFile(path.join(downloads, 'report.txt'), 'utf8'), 'downloaded report');
  report.checks.push({ name: 'real-navigation-and-download', status: '成功' });

  await stop();
  await launch(port);
  const restored = await activity();
  assert.ok(restored.history.some(item => item.url === base + '/page'));
  assert.equal(restored.downloads.length, 1);
  report.checks.push({ name: 'restart-restores-records', status: '成功' });

  await page.evaluate('[...document.querySelectorAll(".app-menu-trigger")].find(item => item.textContent === "编辑").click()');
  await page.evaluate('[...document.querySelectorAll(".app-menu-popover [role=menuitem]")].find(item => item.textContent.trim().startsWith("设置")).click()');
  await wait(() => page.evaluate('Boolean(document.querySelector(".settings-category-list"))'), 'Settings opened');
  await page.evaluate('[...document.querySelectorAll(".settings-category")].find(item => item.textContent.trim() === "浏览器").click()');
  await wait(() => page.evaluate('document.querySelector(".settings-detail-heading h1")?.textContent === "浏览器"'), 'Browser settings opened');
  await page.evaluate('document.querySelector("[aria-label=\\"下载前询问保存位置\\"]").click()');
  await wait(() => page.evaluate('window.scodex.getAppState().then(state => state.preferences.browserAskBeforeDownload === true)'), 'Download dialog preference enabled');
  assert.equal(JSON.parse(await fs.readFile(path.join(profile, 'settings.json'), 'utf8')).preferences.browserAskBeforeDownload, true);
  await page.evaluate('document.querySelector("[aria-label=\\"下载前询问保存位置\\"]").click()');
  await wait(() => page.evaluate('window.scodex.getAppState().then(state => state.preferences.browserAskBeforeDownload === false)'), 'Download dialog preference disabled');
  assert.equal(JSON.parse(await fs.readFile(path.join(profile, 'settings.json'), 'utf8')).preferences.browserAskBeforeDownload, false);
  report.checks.push({ name: 'manual-download-dialog-toggle-persists', status: '成功' });
  const rowButton = (label) => '[...document.querySelectorAll(".settings-row")].find(item => item.querySelector(".settings-row-copy strong")?.textContent === ' + JSON.stringify(label) + ').querySelector("button").click()';
  await page.evaluate(rowButton('浏览历史'));
  await wait(() => page.evaluate('Boolean(document.querySelector("[aria-label^=\\"移除浏览记录 \\"]"))'), 'Browser history visible');
  await page.evaluate(rowButton('下载历史记录'));
  await wait(() => page.evaluate('Boolean(document.querySelector("[aria-label=\\"移除下载记录 report.txt\\"]"))'), 'Download history visible');
  assert.equal(await page.evaluate('Boolean(document.querySelector("[aria-label^=\\"移除浏览记录 \\"]"))'), true);
  await page.command('Emulation.setDeviceMetricsOverride', { width: 1064, height: 660, deviceScaleFactor: 1, mobile: false });
  assert.equal(await page.evaluate('document.documentElement.scrollWidth > innerWidth + 1'), false);
  await page.evaluate('document.querySelector("[aria-label=\\"移除下载记录 report.txt\\"]").scrollIntoView({ block: "center" })');
  const capture = await page.command('Page.captureScreenshot', { format: 'png' });
  report.screenshot = path.join(output, 'browser-settings.png');
  await fs.writeFile(report.screenshot, Buffer.from(capture.data, 'base64'));
  await page.command('Emulation.clearDeviceMetricsOverride');
  report.checks.push({ name: 'settings-lists-persisted-records', status: '成功' });

  await page.evaluate('document.querySelector("[aria-label^=\\"移除浏览记录 \\"]").click()');
  await wait(async () => (await activity()).history.length === restored.history.length - 1, 'History record removed');
  await page.evaluate('document.querySelector("[aria-label=\\"移除下载记录 report.txt\\"]").click()');
  await wait(async () => (await activity()).downloads.length === 0, 'Download record removed');
  assert.equal(await fs.readFile(path.join(downloads, 'report.txt'), 'utf8'), 'downloaded report');
  report.checks.push({ name: 'settings-removes-records-but-keeps-file', status: '成功' });

  await browserAction({ type: 'new', url: base + '/page' });
  await wait(async () => (await activity()).history.length > 0, 'History recreated');
  await browserAction({ type: 'clear-data' });
  const cleared = await activity();
  assert.equal(cleared.history.length, 0);
  assert.equal(cleared.downloads.length, 0);
  const disk = JSON.parse(await fs.readFile(path.join(profile, 'browser-activity.json'), 'utf8'));
  assert.deepEqual([disk.visits.length, disk.downloads.length], [0, 0]);
  report.checks.push({ name: 'clear-browser-data-removes-records', status: '成功' });
  report.status = '成功';
}

(async () => {
  try { await main(); }
  catch (error) { console.error(error); process.exitCode = 1; }
  finally {
    await stop();
    server?.closeAllConnections();
    if (server) await new Promise(resolve => server.close(resolve));
    if (fixtureOwned && (!app || app.exitCode !== null || app.signalCode !== null)) {
      await fs.rm(fixture, { recursive: true, force: true });
      report.fixtureRemoved = true;
    }
    if (report.status === '成功') await fs.writeFile(path.join(output, 'actual-ui.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ status: report.status, checks: report.checks.map(item => item.name), fixtureRemoved: report.fixtureRemoved }));
  }
})();
