'use strict';
(async () => {
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');
const root = path.resolve(__dirname, '..');
const evidence = path.resolve(process.argv[2] || path.join(root, 'release', 'verification', 'reliability-20261221', 'effort-ui-verified.json'));
const packagedExecutable = process.argv[3] ? path.resolve(process.argv[3]) : '';
if (require('node:fs').existsSync(evidence)) throw Error('Refuse to overwrite prior UI evidence');
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-effort-ui-'));
const dirs = Object.fromEntries(['profile','home','workspace','reference','agents','launcher'].map(name => [name, path.join(temp, name)]));
for (const dir of Object.values(dirs)) await fs.mkdir(dir, { recursive: true });
const json = JSON.stringify; let child, socket, page, server;
const requests = [];
const result = { status: 'running', version: require('../package.json').version, temp, checks: [], requests };
const write = (file, value) => fs.writeFile(file, json(value, null, 2) + '\n', { flag: 'wx' });
try {
  await write(path.join(dirs.profile, 'settings.json'), { workspaceRoot: dirs.workspace, projects: [{ id: 'effort', name: '推理强度验收', path: dirs.workspace }], activeProjectId: 'effort', preferences: { contextAccess: 'full', trayEnabled: false, closeConfirmation: 'never' } });
  await write(path.join(dirs.home, 'codex-settings.json'), { sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, networkDomains: ['127.0.0.1'], workspaceDependencies: false });
  const dist = path.join(root, 'dist');
  await fs.writeFile(path.join(dirs.launcher, 'package.json'), json({ name: 'scodex-effort-ui', version: result.version, main: 'start.cjs' }), { flag: 'wx' });
  await fs.writeFile(path.join(dirs.launcher, 'start.cjs'), `
    const { BrowserWindow } = require('electron');
    const loadURL = BrowserWindow.prototype.loadURL;
    BrowserWindow.prototype.loadURL = function(url, ...args) {
      if (url === 'http://127.0.0.1:4178') url = ${json('file://' + dist.replace(/\\/g, '/') + '/index.html')};
      return loadURL.call(this, url, ...args);
    };
    require(${json(path.join(root, 'electron', 'main.cjs'))});
  `, { flag: 'wx' });
  server = http.createServer(async (req, res) => {
    if (req.url.endsWith('/models')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(json({ data: [{ id: 'unknown-effort-model' }] })); }
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}'); requests.push({ url: req.url, body });
    if (req.url.endsWith('/chat/completions')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('data: ' + json({ choices: [{ delta: { content: '回环响应' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
    } else { res.writeHead(404); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = await freePort();
  const executable = packagedExecutable || require('electron');
  const launchArgs = packagedExecutable ? ['--remote-debugging-port=' + port, '--user-data-dir=' + dirs.profile, '--scodex-profile=' + dirs.profile, '--scodex-home=' + dirs.home, '--disable-gpu'] : [dirs.launcher, '--remote-debugging-port=' + port, '--user-data-dir=' + dirs.profile, '--scodex-profile=' + dirs.profile, '--scodex-home=' + dirs.home, '--disable-gpu'];
  child = spawn(executable, launchArgs, { cwd: packagedExecutable ? path.dirname(packagedExecutable) : temp, env: { ...process.env, CODEX_HOME: dirs.home, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', CATBEE_API_KEY: '', SCODEX_LIVE_API_KEY: '', SCODEX_HOME: dirs.home, SCODEX_REFERENCE_HOME: dirs.reference, SCODEX_REFERENCE_AGENTS_HOME: dirs.agents, APPDATA: path.join(temp, 'appdata'), LOCALAPPDATA: path.join(temp, 'localappdata') }, windowsHide: true, stdio: ['ignore','ignore','pipe'] });
  const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json())).find(item => item.type === 'page' && item.url.startsWith('file:')), 'Electron renderer', 45000);
  socket = new WebSocket(target.webSocketDebuggerUrl); await once(socket, 'open'); page = connect(socket);
  await wait(() => page.evaluate('Boolean(window.scodex && document.querySelector("[aria-label=输入工作内容]"))'), 'Composer ready', 45000);
  const connection = { name: '未知能力回环', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', model: 'unknown-effort-model', models: ['unknown-effort-model'], apiKey: 'effort-fixture-key', toolProtocol: 'native', apiProtocol: 'chat', reasoningEffort: 'high', retryLimit: 0, routeEnabled: true };
  await page.evaluate('window.scodex.saveModelConnection(' + json(connection) + ')');
  await page.command('Page.reload');
  await wait(() => page.evaluate('Boolean(window.scodex && document.querySelector("[aria-label=输入工作内容]"))'), 'Reloaded composer', 45000);
  const state = await page.evaluate('window.scodex.getAppState()');
  const bodyText = await page.evaluate('document.body.innerText');
  assert.ok(bodyText.includes('unknown-effort-model'), 'Configured model is visible');
  await page.evaluate('document.querySelector("[aria-label=模型与执行选项]")?.click()');
  await wait(() => page.evaluate('Boolean(document.querySelector("[aria-label=回答深度]"))'), 'Reasoning strength control', 15000);
  const effortControls = await page.evaluate('Array.from(document.querySelectorAll("[aria-label*=回答深度]"), node => ({label: node.getAttribute("aria-label"), text: node.getAttribute("aria-valuetext"), min: node.min, max: node.max, value: node.value}))');
  assert.equal(effortControls.length, 1);
  assert.ok(Number(effortControls[0].max) >= 3, JSON.stringify(effortControls));
  const key = async (key, code, virtualKey) => {
    await page.evaluate('document.querySelector("[aria-label=回答深度]").focus()');
    await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: virtualKey, nativeVirtualKeyCode: virtualKey });
    await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: virtualKey, nativeVirtualKeyCode: virtualKey });
  };
  await key('Home', 'Home', 36);
  await wait(() => page.evaluate('document.querySelector("[aria-label=回答深度]")?.value === "0"'), 'Native range reset');
  for (let value = 1; value <= 3; value++) {
    await key('ArrowRight', 'ArrowRight', 39);
    await wait(() => page.evaluate('document.querySelector("[aria-label=回答深度]")?.value === ' + json(String(value))), 'Native range step ' + value);
  }
  const selected = await page.evaluate('(()=>{const e=document.querySelector("[aria-label=回答深度]");return {value:e.value,text:e.getAttribute("aria-valuetext"),summary:document.querySelector("[aria-label=模型与执行选项]")?.getAttribute("aria-description")}})()');
  assert.equal(selected.text, '高');
  assert.ok(selected.summary.includes('高'));
  assert.equal(state.workspaceRoot, dirs.workspace, 'Only the isolated workspace is used');
  result.checks.push({ name: '未知能力模型通过原生键盘选择高推理强度', effortControls, selected });
  await page.evaluate('document.querySelector("[aria-label=模型与执行选项]").click()');
  const composer = '[aria-label="输入工作内容"]';
  await page.evaluate(`(()=>{const e=document.querySelector(${json(composer)});const s=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;s.call(e,'请回答回环验收');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await page.evaluate('document.querySelector("[aria-label=发送消息]")?.click()');
  await wait(() => requests.some(item => item.url.endsWith('/chat/completions') && item.body.messages?.some(m => m.role === 'user' && String(m.content).includes('请回答回环验收'))), 'Actual model request received', 45000);
  await wait(() => page.evaluate('document.querySelector(".message-list")?.innerText.includes("回环响应") && !document.querySelector("[aria-label=停止生成]")'), 'Message complete', 45000);
  const sent = requests.find(item => item.url.endsWith('/chat/completions') && item.body.messages?.some(m => m.role === 'user' && String(m.content).includes('请回答回环验收')));
  assert.ok(sent, 'Fixture received the task request');
  assert.equal(sent.body.reasoning_effort, 'high');
  result.checks.push({ name: '未知能力模型仍按用户选择发送推理强度', wireReasoningEffort: sent.body.reasoning_effort, requests: requests.length });
  result.status = 'passed';
} catch (error) { result.status = 'failed'; result.error = error.stack; process.exitCode = 1; }
finally {
  try { if (page && child?.exitCode === null) await page.evaluate('window.scodex.quitApp()').catch(() => {}); } catch {}
  if (child?.exitCode === null) {
    await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 5000))]);
    if (child.exitCode === null) { child.kill(); await once(child, 'exit'); }
  }
  result.processExited = !child || child.exitCode !== null || child.signalCode !== null;
  socket?.close(); server?.closeAllConnections(); if (server?.listening) await new Promise(resolve => server.close(resolve));
  result.finishedAt = new Date().toISOString(); await fs.writeFile(evidence, json(result, null, 2) + '\n', { flag: 'wx' });
  console.log(json({ status: result.status, evidence, checks: result.checks.length, error: result.error }));
}

})();







