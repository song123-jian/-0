// Explicit opt-in only. One short generation against the user's configured
// endpoint; no history, workspace files or copied plaintext credentials.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
if (process.argv[2] === '--advisor-key-stdin') {
  process.env.SCODEX_EXTERNAL_LATENCY = '1'; process.env.SCODEX_EXTERNAL_ADVISOR_KEY = 'stdin';
  process.env.SCODEX_EXTERNAL_INDIVIDUAL = '1'; process.env.SCODEX_EXTERNAL_MODES = 'advisor'; process.env.SCODEX_EXTERNAL_PROMPT = '你好';
  process.env.SCODEX_PERF_EXE = process.argv[3]; process.env.SCODEX_EXTERNAL_OUTPUT = process.argv[4];
}
if (process.env.SCODEX_EXTERNAL_LATENCY !== '1') { console.log('Skipped: SCODEX_EXTERNAL_LATENCY=1 is required.'); process.exit(0); }
const root = path.resolve(__dirname, '..');
const output = process.env.SCODEX_EXTERNAL_OUTPUT ? path.resolve(process.env.SCODEX_EXTERNAL_OUTPUT) : path.join(root, 'release/delivery-1.3.36/external');
const fixture = path.join(output, 'fixture-' + crypto.randomUUID()), profile = path.join(fixture, 'profile'), home = path.join(fixture, 'home');
const source = path.join(process.env.APPDATA, 'scodex-workbench/model-connection.json');
const copied = path.join(profile, 'model-connection.json');
const executable = process.env.SCODEX_PERF_EXE || path.join(root, 'release/win-unpacked/Scodex工作台.exe');
const prompt = process.env.SCODEX_EXTERNAL_PROMPT || '这是连接速度检查。请仅回复“连接正常”，不要解释，不调用任何工具。';
const modes = process.env.SCODEX_EXTERNAL_MODES === 'all' ? ['main', 'subagent', 'advisor'] : [process.env.SCODEX_EXTERNAL_MODES || 'main'];
const withTools = process.env.SCODEX_EXTERNAL_TOOLS === '1';
const report = { status: 'running', executable, fixture, request: prompt === '你好' ? '你好' : 'configured smoke prompt', scope: 'One short prompt, configured service/model/default reasoning; isolated chat-only profile; no previous chats or workspace content sent.' };
let child, socket, cdp, sourceHash; const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
async function main() {
  let overrideKey = '';
  if (process.env.SCODEX_EXTERNAL_ADVISOR_KEY === 'stdin') {
    for await (const bytes of process.stdin) overrideKey += bytes.toString('utf8');
    overrideKey = overrideKey.trim(); if (!overrideKey || overrideKey.includes('\n')) throw Error('Invalid stdin credential');
  }
  await fs.mkdir(profile, { recursive: true }); await fs.mkdir(home, { recursive: true });
  const config = await fs.readFile(source); sourceHash = digest(config);
  const isolatedConfig = JSON.parse(config);
  if ((modes.length > 1 || process.env.SCODEX_EXTERNAL_INDIVIDUAL === '1') && !withTools) { isolatedConfig.config.advisorEnabled = false; report.individualProbesWithoutTeam = true; }
  await fs.writeFile(copied, JSON.stringify(isolatedConfig), { flag: 'wx' });
  // Windows safeStorage's encrypted key context belongs to the Chromium
  // profile. Copy that encrypted context without decrypting or logging it.
  await fs.copyFile(path.join(path.dirname(source), 'Local State'), path.join(profile, 'Local State'));
  const publicConfig = JSON.parse(config).config; report.model = publicConfig.model; report.reasoningEffort = publicConfig.reasoningEffort;
  await fs.writeFile(path.join(home, 'codex-settings.json'), JSON.stringify({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, networkDomains: ['*'], allowLocalBinding: true }));
  const workspace = path.join(fixture, 'hello-project');
  if (withTools) { await fs.mkdir(workspace); await fs.writeFile(path.join(workspace, 'hello.txt'), '你好'); }
  await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ projects: withTools ? [{ id: 'hello-project', name: '短连接测试', path: workspace }] : [], activeProjectId: withTools ? 'hello-project' : '', preferences: { contextAccess: withTools ? 'full' : 'chat-only', closeConfirmation: 'never', closeToTray: false } }));
  const port = await freePort();
  child = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--disable-gpu'], { cwd: output, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') } });
  child.stderr.resume();
  const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json())).find(page => page.type === 'page' && page.url.startsWith('file:')), 'Actual EXE startup', 45000);
  socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); }); cdp = connect(socket);
  await wait(() => cdp.evaluate('Boolean(document.querySelector("[aria-label=输入工作内容]"))'), 'Renderer ready');
  const s = await cdp.evaluate('window.scodex.getAppState()'); report.version = s.version; assert.equal(s.version, require('../package.json').version);
  if (overrideKey) {
    await cdp.evaluate('window.scodex.saveModelConnection(' + JSON.stringify({ ...isolatedConfig.config, advisorApiKey: overrideKey }) + ').then(()=>true)');
    report.providedAdvisorCredentialTested = true; overrideKey = '';
  }
  report.scope = withTools ? 'Short probe against the actual EXE with an isolated hello.txt file; no user history or real project files sent. Three independent models may inspect only test data.' : report.scope;
  report.checks = [];
  for (const modelMode of modes) {
  await cdp.evaluate('window.__externalEvents=[];window.__externalOperations=[];window.__externalText="";window.__externalEnd=null;window.__externalOff?.();window.__externalOff=window.scodex.onChatEvent(e=>{if(e.type==="request-metrics")window.__externalEvents.push(e);if(e.type==="operation")window.__externalOperations.push({name:e.operation.name,title:e.operation.title,status:e.operation.status,...(e.operation.status==="failed"?{detail:e.operation.detail}: {})});if(e.type==="delta")window.__externalText+=typeof e.text==="string"?e.text:"";if(["complete","error","cancelled"].includes(e.type))window.__externalEnd={type:e.type,message:e.message};});true');
  const requestId = crypto.randomUUID();
  await cdp.evaluate('window.scodex.sendMessage(' + JSON.stringify({ requestId, conversationId: s.library.activeId, ...(withTools ? { projectId: 'hello-project' } : {}), prompt, executionEnabled: withTools, modelMode, mode: withTools ? 'code' : 'answer', messages: [] }) + ').catch(e=>window.__externalEnd={type:"invoke-error",message:e.message});true');
  let timedOut = false;
  try { await wait(() => cdp.evaluate('window.__externalEnd'), 'Configured service generation terminal event', 180000); }
  catch { timedOut = true; await cdp.evaluate('window.scodex.cancelMessage(' + JSON.stringify(requestId) + ')'); await wait(() => cdp.evaluate('window.__externalEnd'), 'Probe cancellation terminal event', 30000); }
  const terminal = await cdp.evaluate('window.__externalEnd');
  const responseText = String(await cdp.evaluate('window.__externalText || ""')).trim();
  report.terminal = { type: terminal?.type || '', requestIdPresent: Boolean(requestId), ...(terminal?.message ? { message: String(terminal.message).replace(/sk-[a-zA-Z0-9_-]+/g, '[REDACTED]') } : {}) };
  report.response = { received: Boolean(responseText), contentLength: responseText.length, ...(prompt === '你好' ? { responseExactlyHello: responseText === '你好' } : {}) };
  report.requests = await cdp.evaluate('window.__externalEvents');
  const check = { modelMode, terminal: report.terminal, response: report.response, requests: report.requests, operations: await cdp.evaluate('window.__externalOperations'), usage: await cdp.evaluate('window.scodex.getModelUsage().then(u=>u.records.map(({model,role,stage,status,httpStatus})=>({model,role,stage,status,httpStatus})))'), timedOut };
  check.status = report.terminal.type === 'complete' && report.response.received && !timedOut ? 'passed' : 'failed'; report.checks.push(check);
  console.log(JSON.stringify({ modelMode, status: check.status, requests: check.requests.length, terminal: check.terminal }));
  }
  report.status = report.checks.every(check => check.status === 'passed') ? 'passed' : 'failed';
}
main().catch(error => { report.status = 'failed'; report.error = error.stack; process.exitCode = 1; }).finally(async () => {
  try { if (child?.exitCode === null && cdp) { await cdp.evaluate('window.scodex.quitApp()'); await wait(() => child.exitCode !== null, 'Normal application exit', 30000); } } catch (error) { report.shutdownError = error.stack; process.exitCode = 1; }
  socket?.close(); report.applicationExitCode = child?.exitCode;
  if (sourceHash) report.originalConnectionUnchanged = digest(await fs.readFile(source)) === sourceHash;
  if (child?.exitCode !== null && path.dirname(copied) === profile && profile.startsWith(output + path.sep)) { await fs.rm(copied, { force: true }); await fs.rm(path.join(profile, 'Local State'), { force: true }); report.copiedEncryptedCredentialRemoved = true; }
  await fs.mkdir(output, { recursive: true }); await fs.writeFile(path.join(output, 'external-latency.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ status: report.status, terminal: report.terminal, requests: report.requests, output }));
});
