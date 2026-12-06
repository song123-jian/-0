'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const executable = path.resolve(process.argv[2] || '');
assert.ok(path.isAbsolute(executable) && /candidate-r93[\\/]win-unpacked[\\/]Scodex工作台\.exe$/i.test(executable), 'Run against isolated candidate-r93');
const temporary = path.join(os.tmpdir(), 'scodex-mcp-app-ui-' + crypto.randomUUID());
const profile = path.join(temporary, 'profile');
const workspace = path.join(temporary, 'workspace');
const scodexRoot = path.join(temporary, 'scodex');
const output = path.resolve(__dirname, '../release/round-1.3.81/mcp-app-data-ui-r93');
const json = JSON.stringify;
const report = { status: 'running', executable, version: require('../package.json').version, checks: [], limitations: ['The packaged app, settings UI, IPC and persistent Electron session are real. The current product has no MCP Apps renderer, so clearing populated app sites is verified with the separate real-Electron session fixture.'] };
let child, socket, cdp;

async function check(name, fn) { const evidence = await fn(); report.checks.push({ name, status: '成功', evidence }); console.log('PASS ' + name); }
async function click(selector, label) {
  const point = await wait(() => cdp.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e||e.disabled||!e.getClientRects().length)return false;e.scrollIntoView({block:'center',behavior:'instant'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`), label || selector);
  await cdp.command('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 });
  await cdp.command('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 });
}
async function textClick(selector, text) {
  const point = await wait(() => cdp.evaluate(`(()=>{const e=[...document.querySelectorAll(${json(selector)})].find(x=>x.textContent.trim()===${json(text)});if(!e||e.disabled||!e.getClientRects().length)return false;e.scrollIntoView({block:'center',behavior:'instant'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`), text);
  await cdp.command('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 });
  await cdp.command('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 });
}
async function navigateToMcp() {
  if (!await cdp.evaluate('Boolean(document.querySelector(".mcp-connections"))')) {
    await click('.activity-rail [aria-label="更多"][aria-expanded="false"]', 'Workbench tools');
    await textClick('.activity-rail .activity-menu button', '插件');
    await textClick('.extension-segment button', 'MCP 连接');
  }
  await wait(() => cdp.evaluate('Boolean(document.querySelector(".mcp-app-data button"))'), 'MCP Apps data setting');
}
async function launch() {
  const port = await freePort();
  child = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--disable-gpu', '--no-proxy-server'], {
    windowsHide: true, cwd: path.dirname(executable), stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, SCODEX_HOME: scodexRoot, SCODEX_REFERENCE_HOME: path.join(temporary, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(temporary, 'agents') },
  });
  let stderr = '';
  child.stderr.on('data', value => { stderr = (stderr + value).slice(-3000); });
  const target = await wait(async () => {
    if (child.exitCode !== null) throw new Error('Candidate exited: ' + stderr);
    const targets = await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json());
    return targets.find(value => value.type === 'page' && value.url.startsWith('file:')) || false;
  }, 'Candidate startup', 45000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  cdp = connect(socket);
  await wait(() => cdp.evaluate('Boolean(window.scodex&&document.querySelector("[aria-label=输入工作内容]"))'), 'Renderer ready', 30000);
  assert.equal(await cdp.evaluate('window.scodex.getAppState().then(value=>value.version)'), report.version);
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  await cdp?.evaluate('window.scodex.quitApp()').catch(() => {});
  await wait(() => Promise.resolve(child.exitCode !== null || child.signalCode !== null), 'Candidate shutdown', 15000);
  socket?.close();
}

async function main() {
  assert.equal(await fs.stat(output).then(() => true, () => false), false, 'Refusing to overwrite existing evidence');
  await fs.mkdir(profile, { recursive: true });
  await fs.mkdir(workspace, { recursive: true });
  await fs.mkdir(scodexRoot, { recursive: true });
  await fs.mkdir(output, { recursive: true });
  await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: workspace, preferences: { browserPanelOpen: false, trayEnabled: false } }));
  await fs.writeFile(path.join(scodexRoot, 'codex-settings.json'), json({ sandboxMode: 'danger-full-access', approvalPolicy: 'never' }));
  try {
    await launch();
    await navigateToMcp();
    await check('reference setting renders inside MCP settings', async () => {
      const values = await cdp.evaluate('(()=>({heading:document.querySelector("#mcp-app-data-title")?.textContent,button:document.querySelector(".mcp-app-data button")?.textContent.trim(),copy:document.querySelector(".mcp-app-data")?.innerText}))()');
      assert.equal(values.heading, 'MCP 应用'); assert.equal(values.button, '清除所有应用数据');
      assert.match(values.copy, /站点数据和缓存/); assert.match(values.copy, /不会删除连接配置/);
      return values;
    });
    const saved = await cdp.evaluate('window.scodex.saveMcpConnection({name:"保留配置",transport:"stdio",command:"node",args:[]})');
    const keep = saved.servers[0];
    assert.ok(keep?.id, 'MCP connection save must return a persisted server snapshot');
    await check('cancel confirmation leaves app data and MCP configuration untouched', async () => {
      await cdp.evaluate('window.confirm=()=>false');
      await click('.mcp-app-data button', 'Clear all app data');
      const values = await cdp.evaluate('window.scodex.listMcpConnections().then(s=>({notice:document.querySelector(".mcp-app-data [role=status]")?.textContent||"",count:s.servers.length,id:s.servers[0]?.id}))');
      assert.equal(values.notice, ''); assert.equal(values.count, 1); assert.equal(values.id, keep.id); return values;
    });
    await check('confirmed action clears the dedicated session and reports completion', async () => {
      await cdp.evaluate('window.confirm=()=>true');
      await click('.mcp-app-data button', 'Clear all app data');
      await wait(() => cdp.evaluate('document.querySelector(".mcp-app-data [role=status]")?.textContent.includes("已清除")'), 'Clear completion status');
      const values = await cdp.evaluate('window.scodex.listMcpConnections().then(s=>({notice:document.querySelector(".mcp-app-data [role=status]")?.textContent,count:s.servers.length,id:s.servers[0]?.id}))');
      assert.equal(values.count, 1); assert.equal(values.id, keep.id);
      return values;
    });
    await cdp.evaluate('window.scodex.quitApp()');
    await wait(() => Promise.resolve(child.exitCode !== null || child.signalCode !== null), 'Candidate restart boundary', 15000);
    socket.close(); socket = null; cdp = null; child = null;
    await launch();
    await navigateToMcp();
    await check('setting and MCP configuration remain available after restart', async () => {
      const values = await cdp.evaluate('window.scodex.listMcpConnections().then(s=>({button:document.querySelector(".mcp-app-data button")?.textContent.trim(),count:s.servers.length,id:s.servers[0]?.id,project:s.workspaceRoot}))');
      assert.equal(values.button, '清除所有应用数据'); assert.equal(values.count, 1); assert.equal(values.id, keep.id);
      return values;
    });
    const screenshot = await cdp.command('Page.captureScreenshot', { format: 'png' });
    report.screenshot = 'mcp-app-data-settings.png';
    await fs.writeFile(path.join(output, report.screenshot), Buffer.from(screenshot.data, 'base64'), { flag: 'wx' });
    report.status = '成功';
    report.executableSha256 = crypto.createHash('sha256').update(await fs.readFile(executable)).digest('hex');
    report.checks.push({ name: 'build identity', status: '成功', evidence: { version: report.version, executableSha256: report.executableSha256 } });
    await fs.writeFile(path.join(output, 'actual-ui.json'), json(report, null, 2) + '\n', { flag: 'wx' });
    console.log(path.join(output, 'actual-ui.json'));
  } catch (error) {
    report.status = '未测试'; report.error = error.stack || String(error); throw error;
  } finally {
    await stop().catch(() => {});
    await fs.rm(temporary, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
