// Explicit opt-in: one paid public model turn, using only the two synthetic review files.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { lookup } = require('node:dns/promises');
const { BlockList, isIP } = require('node:net');
const fs = require('node:fs/promises');
const path = require('node:path');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');

const root = path.resolve(__dirname, '..');
const exe = path.resolve(process.env.SCODEX_PUBLIC_EXE || path.join(root, 'App', 'Scodex工作台.exe'));
const workRoot = path.resolve(process.env.SCODEX_PUBLIC_WORK_ROOT || path.join(root, '.tmp'));
const endpoint = new URL('https://catbee.online/v1');
const version = require('../package.json').version;
const model = 'gpt-6.2-sol', effort = 'low';
const prompt = '检查一遍代码质量给出合理方案，只读取证，不要修改项目文件。';
const files = { 'delegate.js': 'function quote() {\n  return 42;\n}\n', 'verify.js': 'assert.equal(quote(), 42);\n' };
const now = new Date().toISOString();
const id = 'public-review-' + version.replaceAll('.', '-') + '-' + randomUUID().slice(0, 12);
const fixture = path.join(workRoot, id);
const profile = path.join(fixture, 'profile'), home = path.join(fixture, 'home'), project = path.join(fixture, 'project');
const report = { status: 'not-verified', version, id, startedAt: now, model, effort, protocol: 'chat', submissions: 0 };
const json = JSON.stringify;
let child, socket, page, phase = 'inputs';
const checksum = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
const write = (file, value) => fs.writeFile(file, json(value) + '\n', { encoding: 'utf8', flag: 'wx' });

async function run(output) {
  assert.equal(process.argv[2], '--one-public-review');
  assert.ok(output && (process.env.SCODEX_PUBLIC_KEY || process.env.SCODEX_PUBLIC_KEY_FILE), 'Explicit evidence output and in-memory GPT key required');
  await assert.rejects(fs.access(output), { code: 'ENOENT' });
  assert.equal((await fs.realpath(workRoot)).toLowerCase(), workRoot.toLowerCase());
  // A different credential label or destination never inherits this test authorization.
  const entry = process.env.SCODEX_PUBLIC_KEY_FILE
    ? (await fs.readFile(process.env.SCODEX_PUBLIC_KEY_FILE, 'utf8')).split(/\r?\n/).filter(line => /\bGPT\b/i.test(line))
    : [];
  const keys = process.env.SCODEX_PUBLIC_KEY ? [process.env.SCODEX_PUBLIC_KEY]
    : entry.length === 1 ? entry[0].match(/\bsk-[A-Za-z0-9_-]{12,}\b/g) : null;
  assert.ok(keys?.length === 1 && /^sk-[A-Za-z0-9_-]{12,}$/.test(keys[0]), 'The GPT credential must be one valid key');
  phase = 'public-address';
  const denied = new BlockList();
  for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 4], ['240.0.0.0', 4]]) denied.addSubnet(address, prefix, 'ipv4');
  const resolved = await lookup(endpoint.hostname, { family: 4, all: true });
  assert.ok(resolved.length && resolved.every(entry => isIP(entry.address) === 4 && !denied.check(entry.address, 'ipv4')), 'Expected a public IPv4 service address');
  report.publicDnsValidated = true;
  phase = 'isolated-setup';
  await fs.mkdir(fixture);
  for (const name of ['profile', 'home', 'project', 'reference', 'agents', 'appdata', 'localappdata', 'temp']) await fs.mkdir(path.join(fixture, name));
  const liveConfig = path.join(process.env.APPDATA, 'scodex-workbench', 'model-connection.json');
  const liveHash = await checksum(liveConfig).catch(() => null);
  for (const [name, content] of Object.entries(files)) await fs.writeFile(path.join(project, name), content, { flag: 'wx' });
  await write(path.join(home, 'codex-settings.json'), { sandboxMode: 'read-only', approvalPolicy: 'never', networkAccess: true,
    allowLocalBinding: true, networkDomains: [endpoint.hostname, '127.0.0.1'], workspaceDependencies: false });
  await write(path.join(profile, 'settings.json'), { workspaceRoot: project, projects: [{ id: 'synthetic-review', name: '只读评审验收', path: project }], activeProjectId: 'synthetic-review',
    preferences: { contextAccess: 'manual', skillsEnabled: true, trayEnabled: false, closeConfirmation: 'never', notifyOnComplete: false, notifyOnIssues: false } });
  report.exeSha256 = await checksum(exe);
  report.asarSha256 = await checksum(path.join(path.dirname(exe), 'resources', 'app.asar'));
  const port = await freePort();
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'SCODEX_PUBLIC_KEY'));
  Object.assign(env, { SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents'),
    APPDATA: path.join(fixture, 'appdata'), LOCALAPPDATA: path.join(fixture, 'localappdata'), TEMP: path.join(fixture, 'temp'), TMP: path.join(fixture, 'temp') });
  report.credentialForwardedToApp = Object.hasOwn(env, 'SCODEX_PUBLIC_KEY');
  assert.equal(report.credentialForwardedToApp, false);
  child = spawn(exe, ['--user-data-dir=' + profile, '--remote-debugging-port=' + port, '--disable-gpu'], { cwd: path.dirname(exe), windowsHide: true, stdio: 'ignore', env });
  const target = await wait(async () => {
    if (child.exitCode !== null) throw Error('Formal workbench did not start');
    return (await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json())).find(t => t.type === 'page' && t.url.startsWith('file:'));
  }, 'Isolated renderer startup', 45000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket);
  const ready = () => wait(() => page.evaluate('Boolean(window.scodex && document.querySelector("textarea[aria-label=输入工作内容]"))'), 'Isolated composer');
  await ready();
  const state = await page.evaluate('window.scodex.getAppState().then(s=>({version:s.version,profile:s.userDataPath,root:s.workspaceRoot,engine:s.taskEngine}))');
  assert.equal(state.version, version);
  assert.equal(state.engine, 'app-server');
  assert.equal(path.resolve(state.profile), profile);
  assert.equal(path.resolve(state.root), project);
  phase = 'isolated-binding';
  const settings = { name: '公网只读回归', baseUrl: endpoint.href, models: [model], model, reasoningEffort: effort, apiProtocol: 'chat', toolProtocol: 'native',
    retryLimit: 0, maxOutputTokens: 1024, multiModelEnabled: false, subagentRouteEnabled: false, advisorRouteEnabled: false, mode4RouteEnabled: false, mode5RouteEnabled: false, mode6RouteEnabled: false, apiKey: keys[0] };
  try { await page.evaluate('window.scodex.saveModelConnection(' + json(settings) + ').then(()=>true)'); }
  catch { throw Error('Isolated key binding failed'); }
  const saved = await fs.readFile(path.join(profile, 'model-connection.json'), 'utf8');
  assert.ok(!saved.includes(keys[0]), 'Fixture must not persist the key in plain text');
  await page.command('Page.reload'); await ready();
  const matches = await page.evaluate(`window.scodex.getModelConnection().then(c=>c.baseUrl===${json(endpoint.href)}&&c.model===${json(model)}&&c.reasoningEffort===${json(effort)}&&c.apiProtocol==='chat'&&c.toolProtocol==='native'&&c.hasCredential&&c.multiModelEnabled===false)`);
  assert.equal(matches, true);
  report.scope = 'one turn, isolated project/profile, read-only permissions and two synthetic files';
  await page.evaluate(`(()=>{
    const r=window.__publicReview={events:[],operations:[],started:0,visible:null,firstDelta:null,terminal:null};
    const observer=new MutationObserver(()=>{
      if(!r.started || r.visible!==null || r.terminal) return;
      if([...document.querySelectorAll('.assistant-message-content')].some(n=>n.innerText.trim().length>6 && n.getClientRects().length)) r.visible=Date.now()-r.started;
    });observer.observe(document.body,{subtree:true,childList:true,characterData:true});
    window.scodex.onChatEvent(e=>{
      if(!r.started)return;
      const dt=Date.now()-r.started;
      if(e.type==='delta'&&e.text?.trim())r.firstDelta??=dt;
      if(e.type==='operation'&&e.operation?.status==='succeeded'){
        const o=e.operation,key=String(o.name||''),output=String(o.output||'');
        r.operations.push({name:['list_directory','read_file','read_files','skill_search','skill_open'].includes(key)?key:'other',fixtureEvidence:[output.includes('return 42'),output.includes('assert.equal(quote()') ]});
      }
      if(['complete','error','cancelled'].includes(e.type)&&!r.terminal)r.terminal={type:e.type,elapsedMs:dt,characters:e.type==='complete'?String(e.text||'').length:0};
    });
    const box=document.querySelector('[aria-label="输入工作内容"]');
    box.focus();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(box,${json(prompt)});box.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  phase = 'single-public-turn';
  await wait(() => page.evaluate(`Boolean(document.querySelector('button[aria-label="发送消息"]:not(:disabled)'))`), 'Enabled send');
  const sent = await page.evaluate(`(()=>{const b=document.querySelector('button[aria-label="发送消息"]:not(:disabled)');if(!b||window.__publicReview.started)return false;window.__publicReview.started=Date.now();b.click();return true})()`);
  assert.equal(sent, true); report.submissions = 1;
  const r = await wait(() => page.evaluate('window.__publicReview.terminal && window.__publicReview'), 'Single submitted turn finished', 150000);
  report.turn = { ...r.terminal, visibleWhileRunningMs: r.visible, firstDeltaMs: r.firstDelta };
  report.operations = r.operations;
  const usage = await page.evaluate(`window.scodex.getModelUsage().then(u=>u.records.map(r=>({model:r.model,status:r.status,httpStatus:r.httpStatus,durationMs:r.durationMs,responseHeadersMs:r.responseHeadersMs,firstVisibleTextMs:r.firstVisibleTextMs,firstToolCallMs:r.firstToolCallMs,usedTokens:r.usage?.inputTokens??null})))`);
  report.requestCount = usage.length; report.requests = usage;
  assert.equal(report.turn.type, 'complete'); assert.ok(report.turn.characters > 0 && r.firstDelta !== null);
  assert.ok(usage.length && usage.every(r=>r.model===model));
  assert.ok([0,1].every(i=>report.operations.some(o=>o.fixtureEvidence[i])), 'Evidence must come from actual reads of both fixtures');
  phase = 'persistence';
  await wait(async () => {
    const data = JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8'));
    return data.conversations.some(c => c.messages.some(m => m.role==='user'&&m.content===prompt) && c.messages.some(m => m.role==='assistant'&&m.content?.length));
  }, 'Synthetic turn saved');
  for (const [name, content] of Object.entries(files)) assert.equal(await fs.readFile(path.join(project, name), 'utf8'), content);
  report.workspaceUnchanged = true;
  report.liveModelConfigUnchanged = liveHash === await checksum(liveConfig).catch(()=>null);
  assert.equal(report.liveModelConfigUnchanged, true);
  report.status = 'passed';
}

(async () => {
  const output = process.argv[3] && path.resolve(process.argv[3]);
  let ok = false;
  try { await run(output); ok = true; }
  catch { report.failedPhase = phase; process.exitCode = 1; }
  finally {
    if (page && child?.exitCode === null) {
      if (!ok) await page.evaluate(`(()=>{const stop=document.querySelector('[aria-label="停止生成"]');if(stop)stop.click();return true})()`).catch(()=>{});
      await wait(() => page.evaluate('!document.querySelector(\'[aria-label="停止生成"]\')'), 'Owned turn ended', 12000).catch(()=>{});
      await page.evaluate('window.scodex.quitApp()').catch(()=>{});
      await wait(async()=>child.exitCode!==null,'Owned fixture exited',25000).catch(()=>{});
    }
    socket?.close();
    report.fixtureExited = !child || child.exitCode!==null;
    if(!report.fixtureExited){report.status='not-verified';process.exitCode=1;}
    report.completedAt = new Date().toISOString();
    if (output && phase!=='inputs') await write(output,report);
    delete process.env.SCODEX_PUBLIC_KEY;
    console.log(json({status:report.status,phase:report.failedPhase||'complete',submissions:report.submissions,requests:report.requestCount,turn:report.turn,id}));
  }
})().catch(()=>{process.exitCode=1;console.error('Public review did not finish writing its sanitized evidence.');});
