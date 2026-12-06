// Continue an authorized live test using its existing isolated profile and files.
// The profile contains only proxy credentials; real credentials stay in memory.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'release/loop-recovery-1.3.75/live-grok-resume-ui');
const fixture = path.join(root, 'release/loop-recovery-1.3.75/live-finite-ui/fixture');
const profile = path.join(fixture, 'profile'), home = path.join(fixture, 'home');
const workspace = path.join(fixture, 'project');
const executable = 'E:/GDP/Scodex/App/Scodex工作台.exe';
const marker = 'LIVE_LOOP_OK:grok-4.7', file = 'mode5-live.cjs';
const report = { status: '未测试', version: '1.3.75', executable, service: 'https://catbee.online/v1', model: 'grok-4.7', protocol: 'json',
  limitations: ['真实供应商、EXE与文件；接续同一临时项目已完成的读取/写入，只验执行和回读。此结果不证明强制循环恢复已触发。'] };
let app, page, socket;
async function main() {
  await fs.mkdir(output, { recursive: true });
  const before = await fs.readFile(path.join(workspace, file), 'utf8');
  assert.match(before, /for\s*\(/); assert.ok(before.includes(marker));
  report.scriptSha256 = crypto.createHash('sha256').update(before).digest('hex');
  const port = await freePort();
  try {
    app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--scodex-profile=' + profile, '--disable-gpu'], {
      cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore',
      env: { ...process.env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') },
    });
    const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json())).find(t => t.type === 'page' && t.url.includes('index.html')), 'Resume EXE');
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
    page = connect(socket);
    await wait(() => page.evaluate('Boolean(window.scodex&&document.querySelector(".composer-model-mode"))'), 'Resume ready');
    const state = await page.evaluate('window.scodex.getAppState()');
    assert.equal(state.version, report.version);
    assert.equal(await page.evaluate('document.querySelector(".composer-model-mode").value'), 'mode5');
    const config = await page.evaluate('window.scodex.getModelConnection()');
    assert.equal(config.mode5Model, report.model); assert.equal(config.mode5ToolProtocol, 'json');
    report.exeSha256 = crypto.createHash('sha256').update(await fs.readFile(executable)).digest('hex');
    report.asarSha256 = crypto.createHash('sha256').update(await fs.readFile(path.join(path.dirname(executable), 'resources/app.asar'))).digest('hex');
    const prompt = '继续刚才这个临时项目中已经真实写好的mode5-live.cjs。当前只剩实际执行和回读：请先run_command执行node mode5-live.cjs，核对真实退出码0、输出LIVE_LOOP_OK:grok-4.7及0 1 55；再read_file回读mode5-live.cjs，简短报告实际结果。现有文件保留，不重新写文件或重复之前步骤，请连续调用程序工具完成。';
    await page.evaluate('(()=>{const e=document.querySelector("[aria-label=输入工作内容]");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(e,' + JSON.stringify(prompt) + ');e.dispatchEvent(new Event("input",{bubbles:true}));window.__resumeTerminal=null;window.scodex.onChatEvent(e=>{if(["complete","error","cancelled"].includes(e.type))window.__resumeTerminal=e});})()');
    await wait(() => page.evaluate('(()=>{const e=document.querySelector("[aria-label=发送消息]");if(!e||e.disabled)return false;e.click();return true})()'), 'Resume send');
    const started = Date.now();
    const terminal = await wait(() => page.evaluate('window.__resumeTerminal'), 'Live resume terminal', 600000);
    report.terminal = { type: terminal.type, message: terminal.message };
    assert.equal(terminal.type, 'complete');
    const final = await wait(async () => {
      const s = await page.evaluate('window.scodex.getAppState()');
      const m = s.library.conversations.find(c => c.id === s.library.activeId)?.messages.at(-1);
      return m?.id === terminal.requestId && !m.pending && m.content === terminal.text ? m : null;
    }, 'Resume saved terminal');
    const operations = final.operations || [];
    const command = operations.find(o => o.name === 'run_command' && o.status === 'succeeded' && o.output?.includes(marker));
    const readback = operations.find(o => o.name === 'read_file' && o.status === 'succeeded' && o.detail?.startsWith(file + ' ') && o.output?.includes(marker));
    assert.ok(command); assert.match(command.output, /0\s*[, ]\s*1\s*[, ]\s*55/); assert.ok(readback);
    assert.ok(!operations.some(o => ['write_file', 'edit_file'].includes(o.name)));
    assert.equal(await fs.readFile(path.join(workspace, file), 'utf8'), before);
    report.status = '成功'; report.durationMs = Date.now() - started;
    report.evidence = { actualCommand: command.output, readback: true, originalScriptPreserved: true, operations: operations.map(o => ({ name: o.name, status: o.status, detail: o.detail })) };
    const shot = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    await fs.writeFile(path.join(output, 'final-ui.png'), Buffer.from(shot.data, 'base64'));
    report.screenshot = path.join(output, 'final-ui.png');
    console.log('Grok finite loop execution and readback: 成功');
  } finally {
    if (page && app?.exitCode === null) { await page.evaluate('window.scodex.quitApp()').catch(() => {}); await wait(() => app.exitCode !== null, 'Resume EXE exited'); }
    socket?.close(); report.processExited = !app || app.exitCode !== null;
    report.finishedAt = new Date().toISOString();
    await fs.writeFile(path.join(output, 'actual-live-ui.json'), JSON.stringify(report, null, 2) + '\n');
  }
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
