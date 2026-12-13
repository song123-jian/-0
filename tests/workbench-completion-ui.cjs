const assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path'), crypto = require('node:crypto'), http = require('node:http');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const { readOffice } = require('../electron/office-artifacts.cjs');
const { png, decodePng } = require('./image-fixtures.cjs');
const { hasAppServer } = require('./app-server-ui-process.cjs');
const root = path.resolve(__dirname, '..'), output = path.resolve(process.env.SCODEX_COMPLETION_OUTPUT || path.join(root, 'release/workbench-completion-20261101/ui'));
const executable = path.resolve(process.env.SCODEX_COMPLETION_EXE || path.join(root,'release/workbench-completion-20261101/candidate/win-unpacked/Scodex工作台.exe'));
const finalScope = process.env.SCODEX_COMPLETION_SCOPE === 'final';
const artifactScope = process.env.SCODEX_COMPLETION_SCOPE === 'artifacts';
const realScope = process.env.SCODEX_COMPLETION_SCOPE === 'real';
const liveSync = process.env.SCODEX_COMPLETION_SCOPE === 'supabase-live-sync';
const syncScope = liveSync || process.env.SCODEX_COMPLETION_SCOPE === 'supabase-auto-sync';
const liveSyncKey = liveSync ? process.env.SCODEX_COMPLETION_SUPABASE_KEY || '' : '';
const syncRequests = [];
const goalBlockedResumeScope = process.env.SCODEX_COMPLETION_SCOPE === 'app-server-blocked-resume';
const goalResumeScope = goalBlockedResumeScope || process.env.SCODEX_COMPLETION_SCOPE === 'app-server-goal-resume';
const streamRecoveryScope = process.env.SCODEX_COMPLETION_SCOPE === 'app-server-stream-recovery';
const goalScope = streamRecoveryScope || goalResumeScope || process.env.SCODEX_COMPLETION_SCOPE === 'app-server-goals';
const realKey = process.env.SCODEX_COMPLETION_REAL_KEY || '';
const temporary = liveSync ? path.join(output, 'fixture') : process.env.SCODEX_COMPLETION_RESUME || path.join('C:/Windows/Temp','scodex-completion-'+crypto.randomUUID());
const workspace = path.join(temporary, 'project');
let report = { status:'running', executable, temporary, checks:[], limitations:['实际EXE、React、IPC、磁盘、DOCX/PPTX和Chromium PDF渲染；外部模型、图像API与Supabase REST使用loopback受控夹具。'] };
let child, socket, cdp, server, endpoint, profile, scenario = 'normal', remote = null, retries = 0, stage = 'setup';
const json=JSON.stringify;
const goalRequests = new Map();
const cancelledGoalStreams = new Set();
async function captureAppServerRouteMetrics() {
  if (!goalScope) return;
  await cdp.evaluate(`(() => {
    window.__completionRouteMetrics = [];
    window.scodex.onChatEvent(event => {
      if (event.type === 'request-metrics') {
        window.__completionRouteMetrics.push({ executionRoute: event.executionRoute, status: event.status });
      }
    });
  })()`);
}
let ordinaryRequests = 0;
const ordinaryDone = '普通对话已完成全部 27 个不同文件的只读核对。';
const goalBase = '生成并回读 goal-proof.txt';
const goalBoundaryObjective = goalBase + '🚀'.repeat(3999 - [...goalBase].length) + '完';
let stoppedConnection = false, lateResponseSettled = false, goalResumeStreamClosed = false;
async function persist(){await fs.writeFile(path.join(output,'acceptance.json'),json(report,null,2).replaceAll(realKey || '\u0000','[REDACTED]').replaceAll(liveSyncKey || '\u0000','[REDACTED]'));}
async function check(name,fn){if((finalScope || artifactScope) && /^(Model settings|Transient retry|Explicit continuous|Goal request|Stop prevents)/.test(name))return;if(report.checks.some(c=>c.name===name&&c.status==='passed'))return;stage=name;const evidence=await fn();report.checks.push({name,status:'passed',evidence});await persist();console.log('PASS '+name);}
async function click(selector,text){await wait(()=>cdp.evaluate(`(()=>{const e=[...document.querySelectorAll(${json(selector)})].find(e=>${text?`e.textContent.trim()===${json(text)}`:'true'});if(!e||e.disabled)return false;e.click();return true})()`),'Click '+(text||selector));}
async function insert(selector,value){await cdp.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e)throw Error('Missing '+${json(selector)});const proto=e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:e instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(e,${json(value)});e.dispatchEvent(new Event(e instanceof HTMLSelectElement?'change':'input',{bubbles:true}));return true})()`);}
async function reload(){const origin=await cdp.evaluate('performance.timeOrigin');await cdp.command('Page.reload');await wait(()=>cdp.evaluate(`performance.timeOrigin!==${origin}&&Boolean(document.querySelector('[aria-label="设置"]'))`),'Reload');await captureAppServerRouteMetrics();}
async function launch(device) {
  profile = path.join(temporary, 'profile-' + device);
  await fs.mkdir(profile, { recursive: true });
  if (!await fs.stat(path.join(profile, 'settings.json')).then(() => true, () => false)) {
    const project = goalScope ? { activeProjectId: 'completion-goals', projects: [{ id: 'completion-goals', name: '持续目标验收', path: workspace }] }
      : artifactScope ? { activeProjectId: 'completion-artifacts', projects: [{ id: 'completion-artifacts', name: '成品验收', path: workspace }] } : {};
    await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: workspace, ...project,
      preferences: { browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'never',
        ...(goalScope ? { contextAccess: 'full', notifyOnComplete: false } : {}) } }), { flag: 'wx' });
  }
  const port = await freePort();
  const args = ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--disable-gpu'];
  if (goalScope) args.push('--scodex-profile=' + profile);
  if (artifactScope) args.push('--scodex-home=' + path.join(temporary, 'home'),
    '--disable-renderer-backgrounding', '--disable-background-timer-throttling');
  child = spawn(executable, args, { cwd: path.dirname(executable), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !['SCODEX_COMPLETION_REAL_KEY', 'SCODEX_COMPLETION_SUPABASE_KEY', 'SCODEX_TASK_ENGINE'].includes(name))),
      SCODEX_HOME: path.join(temporary, 'home'),
      SCODEX_REFERENCE_HOME: path.join(temporary, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(temporary, 'agents') } });
  let stderr = '';
  child.stderr.on('data', b => stderr = (stderr + b).slice(-3000));
  const target = await wait(async () => {
    if (child.exitCode !== null) throw Error(stderr);
    return (await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json())).find(t => t.type === 'page' && t.url.startsWith('file:'));
  }, 'Launch EXE', 60000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  cdp = connect(socket);
  await wait(() => cdp.evaluate('Boolean(window.scodex&&document.querySelector("[aria-label=设置]"))'), 'React ready');
  const identity = await cdp.evaluate('window.scodex.getAppState().then(s=>({version:s.version,taskEngine:s.taskEngine,workspaceRoot:s.workspaceRoot,userDataPath:s.userDataPath}))');
  assert.equal(identity.version, process.env.SCODEX_COMPLETION_VERSION || (goalScope || syncScope ? require('../package.json').version : '1.3.25'));
  assert.equal(identity.taskEngine, 'app-server', 'The formal program must default to App Server without an engine override');
  assert.equal(path.resolve(identity.userDataPath), profile);
  if (goalScope) assert.equal(path.resolve(identity.workspaceRoot), workspace);
  await captureAppServerRouteMetrics();
  return identity;
}
async function quit(){if(cdp)await cdp.evaluate('window.scodex.quitApp()');if(child)await wait(()=>Promise.resolve(child.exitCode!==null),'Exit',20000);socket?.close();socket=cdp=null;}
const call=(name,args)=>({role:'assistant',tool_calls:[{id:'call_'+crypto.randomUUID(),type:'function',function:{name,arguments:json(args)}}]});
const spec={title:'工作台验收报告',sections:[{heading:'交付结果',paragraphs:['真实办公文件包含中文正文。','保留用户修改并核对文件版本。'],table:[['项目','结果'],['生成','通过']]}]};
function respond(res,message){res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: '+json({choices:[{delta:message.tool_calls?{tool_calls:message.tool_calls.map((x,index)=>({...x,index}))}:{content:message.content},finish_reason:message.tool_calls?'tool_calls':'stop'}]})+'\n\ndata: '+json({choices:[],usage:{prompt_tokens:30,completion_tokens:12,total_tokens:42}})+'\n\ndata: [DONE]\n\n');}
async function goalFixture(req, res, body, results) {
  assert.equal(req.url, '/v1/chat/completions');
  assert.equal(req.headers.authorization, 'Bearer fixture-only');
  assert.equal(body.model, 'fixture-chat');
  const names = body.tools.map(tool => tool.function.name);
  if (scenario === 'ordinary-long-turn') {
    assert.ok(names.includes('read_file') && !names.includes('goal_finish'));
    const round = ++ordinaryRequests;
    if (round !== 1) {
      assert.equal(results.length, round - 1);
      assert.equal(results.at(-1).ok, true);
      assert.match(results.at(-1).content, new RegExp(`fixture-file-${round - 1}\\b`));
    }
    if (round <= 27) return respond(res, call('read_file', { path: `sample-${round}.txt` }));
    assert.equal(round, 28);
    return respond(res, { content: ordinaryDone });
  }
  assert.ok(names.includes('goal_finish') && names.includes('write_file'));
  const round = (goalRequests.get(scenario) || 0) + 1;
  goalRequests.set(scenario, round);
  if (scenario === 'goal-resume-menu') {
    const command = { command: 'node goal-resume-side-effect.cjs', cwd: '.', timeout_ms: 10000 };
    if (round === 1) return respond(res, call('run_command', command));
    assert.ok(results.some(result => result.exitCode === 0 && /GOAL_RESUME_ONCE/.test(result.output || '')), 'Resumed goal must retain paired evidence of the completed command');
    if (round === 2) {
      res.once('close', () => { goalResumeStreamClosed = !res.writableEnded; });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: ' + json({ choices: [{ delta: { content: '已执行一次，等待目标停止' } }] }) + '\n\n');
      return;
    }
    if (round === 3) return respond(res, call('run_command', command));
    assert.equal(await fs.readFile(path.join(workspace, 'goal-resume-runs.txt'), 'utf8'), 'once\n', 'The completed command must not be replayed');
    if (round === 4) return respond(res, call('read_file', { path: 'goal-resume-runs.txt' }));
    assert.equal(round, 5, 'Goal completion must be closed locally');
    const readback = results.find(result => result.ok && result.path === 'goal-resume-runs.txt');
    assert.ok(readback, 'The completed file read must remain paired');
    assert.equal(readback.hash, crypto.createHash('sha256').update('once\n').digest('hex'));
    assert.equal(readback.content, '1: once\n2: ');
    assert.equal(readback.truncated, false);
    return respond(res, call('goal_finish', { status: 'completed', summary: '恢复目标已验证', evidence: 'goal-resume-runs.txt 已回读，副作用仅一次。' }));
  }
  if (scenario === 'goal-blocked-resume') {
    const command = { command: 'node goal-blocked-side-effect.cjs', cwd: '.', timeout_ms: 10000 };
    if (round === 1) return respond(res, call('run_command', command));
    assert.ok(results.some(result => result.exitCode === 0 && /GOAL_BLOCKED_ONCE/.test(result.output || '')), 'Blocked goal must retain paired completed command evidence');
    assert.equal(await fs.readFile(path.join(workspace, 'goal-blocked-runs.txt'), 'utf8'), 'once\n');
    if (round === 2 || round === 3) return respond(res, { content: '核对同一输入阻塞，保留已执行命令。' });
    if (round === 4) return respond(res, call('goal_finish', { status: 'blocked', summary: '等待恢复条件', evidence: '命令已执行一次；需要补齐输入后继续。' }));
    if (round === 5) {
      assert.ok(results.some(result => result.ok && result.status === 'blocked'), 'Prior blocked closure must remain paired');
      return respond(res, call('run_command', command));
    }
    if (round === 6) return respond(res, call('read_file', { path: 'goal-blocked-runs.txt' }));
    assert.equal(round, 7);
    const readback = results.find(result => result.ok && result.path === 'goal-blocked-runs.txt');
    assert.equal(readback?.hash, crypto.createHash('sha256').update('once\n').digest('hex'));
    assert.equal(readback?.content, '1: once\n2: '); assert.equal(readback?.truncated, false);
    return respond(res, call('goal_finish', { status: 'completed', summary: '受阻目标恢复已验证', evidence: '完成结果已回读，副作用只有一次。' }));
  }
  if (scenario === 'goal-blocked') {
    if (round <= 2) return respond(res, { content: '仍缺少必须的输入文件，继续按目标核对。' });
    assert.equal(round, 3);
    return respond(res, call('goal_finish', { status: 'blocked', summary: '缺少输入文件', evidence: '尚未指定要处理的文件。' }));
  }
  if (scenario.startsWith('goal-isolation-')) {
    assert.equal(round, 1);
    const heldScenario = scenario;
    res.once('close', () => { if (!res.writableEnded) cancelledGoalStreams.add(heldScenario); });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + json({ choices: [{ delta: { content: '等待会话隔离验收' } }] }) + '\n\n');
    return;
  }
  if (scenario === 'goal-stop') {
    assert.equal(round, 1);
    res.once('close', () => { stoppedConnection = !res.writableEnded; });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + json({ choices: [{ delta: { content: '等待停止的目标正文' } }] }) + '\n\n');
    await new Promise(resolve => setTimeout(resolve, 3000));
    if (!res.destroyed) {
      const late = call('write_file', { path: 'must-not-exist.txt', content: 'must not run', expected_hash: 'new' });
      res.end('data: ' + json({ choices: [{ delta: { tool_calls: late.tool_calls.map((item, index) => ({ ...item, index })) }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
    }
    lateResponseSettled = true;
    return;
  }
  const finish = call('goal_finish', { status: 'completed', summary: '目标已完成', evidence: 'goal-proof.txt 已写入并回读' });
  if (round === 1) {
    if (goalBlockedResumeScope) assert.ok(body.messages.some(m => typeof m.content === 'string' && m.content.includes(goalBoundaryObjective)));
    return respond(res, { content: '先检查并完成目标文件。' });
  }
  if (round === 2) {
    assert.match(body.messages.at(-1).content, /继续完成已授权目标，先核对现有结果，不要重复副作用/);
    return respond(res, call('write_file', { path: 'goal-proof.txt', content: '目标执行实际落盘', expected_hash: 'new' }));
  }
  assert.equal(results[0].ok, true);
  if (round === 3) return respond(res, finish);
  assert.equal(results[1].ok, false);
  assert.match(results[1].error, /写入后的定向验证.*goal-proof\.txt/);
  if (round === 4) return respond(res, call('read_file', { path: 'goal-proof.txt' }));
  assert.equal(round, 5, 'Host closure must not call the model again');
  assert.match(results[2].content, /目标执行实际落盘/);
  return respond(res, finish);
}
async function handle(req,res){let raw='';for await(const b of req)raw+=b;const body=raw?JSON.parse(raw):{};const url=new URL(req.url,'http://127.0.0.1');
  if(url.pathname.endsWith('/models')){res.setHeader('content-type','application/json');res.end(json({data:['fixture-chat','fixture-second','fixture-image'].map(id=>({id}))}));return;}
  if(url.pathname.includes('/rest/v1/')){
    if (syncScope) {
      assert.equal(url.pathname, '/rest/v1/scodex_sync_records');
      assert.equal(req.headers.apikey, 'sb_publishable_sync-fixture');
      assert.equal(req.headers.authorization, undefined);
      syncRequests.push(req.method);
    }
    res.setHeader('content-type','application/json');if(req.method==='GET'){res.end(json(remote?[remote]:[]));return;}if(req.method==='POST'){if(remote){res.writeHead(409);res.end('{}');return;}remote=body;res.end(json([remote]));return;}const version=Number(url.searchParams.get('version')?.slice(3));if(version!==remote?.version){res.end('[]');return;}remote={...remote,...body};res.end(json([remote]));return;}
  if(url.pathname.endsWith('/images/generations')){res.setHeader('content-type','application/json');res.end(json({data:[{b64_json:png(320,200).toString('base64')}]}));return;}
  const results=body.messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
  if (streamRecoveryScope) return recoveryFixture(req, res, body, results);
  if (goalScope) return goalFixture(req, res, body, results);
  if(scenario==='retry'&&retries++===0){res.writeHead(503);res.end('{}');return;}
  if(scenario==='goal-stop'){await new Promise(resolve=>setTimeout(resolve,2000));respond(res,call('write_file',{path:'must-not-exist.txt',content:'must not run',expected_hash:'new'}));return;}
  if(scenario==='goal-budget'){respond(res,{content:'仍需继续核对。'});return;}
  if(scenario==='goal'){
    const prior=body.messages.filter(m=>m.role==='assistant').length;
    if(!prior){respond(res,{content:'先检查并完成目标文件。'});return;}
    if(!results.length){respond(res,call('write_file',{path:'goal-proof.txt',content:'目标执行实际落盘',expected_hash:'new'}));return;}
    if(results.length===1){respond(res,call('read_file',{path:'goal-proof.txt'}));return;}
    respond(res,call('goal_finish',{status:'completed',summary:'目标已完成',evidence:'goal-proof.txt 已写入并回读'}));return;
  }
  if(scenario==='artifacts'){
    const plan=[['artifact_write',{path:'report.docx',expected_hash:'new',spec}],['artifact_read',{path:'report.docx'}],['artifact_write',{path:'report.pptx',expected_hash:'new',spec}],['artifact_read',{path:'report.pptx'}],['artifact_write',{path:'report.pdf',expected_hash:'new',spec}],['artifact_read',{path:'report.pdf'}],['artifact_image',{path:'generated.png',prompt:'测试蓝色矩形',size:'1024x1024'}],['image_read',{path:'generated.png'}]];
    if(results.some(r=>r.ok===false)){respond(res,{content:'验收工具失败：'+json(results.filter(r=>r.ok===false))});return;}
    if(results.length<plan.length){respond(res,call(...plan[results.length]));return;}
    respond(res,{content:'办公与图像成品已生成并回读：report.docx、report.pptx、report.pdf、generated.png。'});return;
  }
  respond(res,{content:'实际请求已完成。'});
}
const recoveryRequests = [], goodBefore = '命令前的已确认说明。', obsolete = '等待重试的未完成正文。';
const recovered = '响应中断后已继续，命令实际执行一次。';
const recoveryCommand = { command: 'node stream-recovery-fixture.cjs', cwd: '.', timeout_ms: 10000 };
const marker = 'PRIVATE_UPSTREAM_ERROR fixture-only';
let pendingStream, stopSocketClosed = false;
const streamVisible = text => cdp.evaluate(`Boolean(document.querySelector('.message-list')?.innerText.includes(${json(text)}))`);
const turnEnded = () => cdp.evaluate(`!document.querySelector('[aria-label="停止生成"]')`);
async function recoveryFixture(req, res, body, results) {
  assert.equal(req.url, '/v1/chat/completions');
  assert.equal(req.headers.authorization, 'Bearer fixture-only');
  assert.equal(body.model, 'fixture-chat');
  assert.ok(!body.tools.some(tool => tool.function.name === 'goal_finish'));
  recoveryRequests.push({ scenario, body });
  const round = recoveryRequests.filter(request => request.scenario === scenario).length;
  if (scenario === 'stream-retry') {
    if (round === 1) {
      assert.ok(body.tools.some(tool => tool.function.name === 'run_command'));
      assert.equal(await hasAppServer(child.pid), true);
      const tools = call('run_command', recoveryCommand).tool_calls.map((item, index) => ({ ...item, index }));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('data: ' + json({ choices: [{ delta: { content: goodBefore }, finish_reason: null }] }) + '\n\n'
        + 'data: ' + json({ choices: [{ delta: { tool_calls: tools }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
      return;
    }
    assert.ok(results.some(result => result.exitCode === 0 && /SCODEX_FIXTURE_EXECUTED/.test(result.output || '')));
    assert.equal(await fs.readFile(path.join(workspace, 'stream-recovery-runs.txt'), 'utf8'), 'once\n');
    if (round === 3) {
      assert.deepEqual(body, recoveryRequests.at(-2).body, 'The retry must preserve the exact previous request');
      return respond(res, { content: recovered });
    }
    assert.equal(round, 2);
  } else if (['format-error', 'service-error', 'recover-service'].includes(scenario)) {
    if (scenario === 'recover-service' && round > 1) return respond(res, { content: '同一路线重连后成功。' });
    // Return the same wire failure on every request; the assertion below checks the actual retry count.
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: ' + (scenario === 'format-error' ? '{broken ' + marker : json({ error: { code: scenario === 'service-error' ? 'server_is_overloaded' : 'server_error', message: marker } })) + '\n\n');
    return;
  } else {
    assert.equal(scenario, 'user-stop'); assert.equal(round, 1);
    res.once('close', () => { stopSocketClosed = !res.writableEnded; });
  }
  pendingStream = res;
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write('data: ' + json({ choices: [{ delta: { content: obsolete }, finish_reason: null }] }) + '\n\n');
}
async function runStreamRecovery() {
  report.limitations = ['正式 Windows EXE、Chromium 网络、随附 Codex CLI、UI、IPC 和磁盘；上游为受控回环，不测公网服务。'];
  report.asarSha256 = crypto.createHash('sha256').update(await fs.readFile(path.join(path.dirname(executable), 'resources/app.asar'))).digest('hex');
  const identity = await launch('goal');
  await check('Official EXE and isolated profile', async () => identity);
  await cdp.evaluate(`window.scodex.saveModelConnection({name:'断流受控验收',baseUrl:${json(endpoint)},models:['fixture-chat'],model:'fixture-chat',toolProtocol:'native',apiKey:'fixture-only',multiModelEnabled:false,reportUsage:true,retryLimit:0,maxOutputTokens:1024})`);
  await reload();
  const prompt = '在测试项目执行一次 node stream-recovery-fixture.cjs，核对输出和写入次数。';
  await fs.writeFile(path.join(workspace, 'stream-recovery-fixture.cjs'), 'require("node:fs").appendFileSync("stream-recovery-runs.txt","once\\n");console.log("SCODEX_FIXTURE_EXECUTED");', { flag: 'wx' });
  const sendRecoveryDraft = async text => {
    await click('[aria-label="新建对话"]');
    await wait(() => cdp.evaluate('Boolean(document.querySelector(".draft-home"))'), 'New stream-recovery draft');
    await click('.draft-project-trigger');
    await click('#draft-project-picker .draft-project-results button', '持续目标验收');
    await insert('.composer-box textarea', text);
    await click('[aria-label="发送消息"]');
  };
  const savedReply = async text => (await state()).library.conversations.find(chat => chat.messages.some(message => message.role === 'user' && message.content === text))?.messages.at(-1);
  await check('HTTP 200 truncated stream recovers without replay or duplicated text, including after restart', async () => {
    scenario = 'stream-retry';
    await sendRecoveryDraft(prompt);
    await wait(() => streamVisible(obsolete), 'Partial stream visible before disconnection');
    assert.equal(pendingStream?.writableEnded, false);
    pendingStream.destroy();
    await wait(async () => await streamVisible(recovered) && await turnEnded(), 'Recovered response shown');
    const text = goodBefore + recovered;
    const reply = await wait(async () => { const saved = await savedReply(prompt); return saved?.content === text && !saved.error ? saved : false; }, 'Recovered response persisted');
    assert.equal(await streamVisible(obsolete), false);
    assert.equal(recoveryRequests.length, 3);
    const metrics = await wait(async () => {
      const { records } = await cdp.evaluate('window.scodex.getModelUsage()');
      return records.find(record => record.status === 'failed' && record.httpStatus === 200 && record.networkErrorCode === 'ERR_INCOMPLETE_CHUNKED_ENCODING');
    }, 'Persisted Chromium body error');
    await quit(); await launch('goal');
    assert.equal((await savedReply(prompt))?.id, reply.id);
    assert.equal((await savedReply(prompt))?.content, text);
    assert.equal(await fs.readFile(path.join(workspace, 'stream-recovery-runs.txt'), 'utf8'), 'once\n');
    assert.equal(recoveryRequests.length, 3);
    return { completedEffects: 1, providerRequests: 3, modelAndHistoryUnchanged: true, obsoleteDraftRemoved: true, networkErrorCode: metrics.networkErrorCode, restartPersistent: true };
  });
  for (const [name, expected, requests] of [['format-error', '模型响应格式无效', 6], ['service-error', '模型服务返回错误', 1]]) {
    await check('HTTP 200 ' + name + ' follows the native retry/stop decision with a safe error', async () => {
      scenario = name;
      const text = '仅回复断流验收的场景：' + name;
      await sendRecoveryDraft(text);
      await wait(async () => await streamVisible(expected) && await turnEnded(), expected);
      const reply = await wait(async () => { const value = await savedReply(text); return String(value?.error || '').includes(expected) ? value : false; }, 'Persisted safe error');
      assert.doesNotMatch(json(reply), /PRIVATE_UPSTREAM_ERROR|fixture-only/);
      assert.equal(await streamVisible('PRIVATE_UPSTREAM_ERROR'), false);
      assert.equal(recoveryRequests.filter(request => request.scenario === name).length, requests);
      return { providerRequests: requests, visibleError: expected, providerDetailsHidden: true };
    });
  }
  await check('Retryable HTTP 200 service failure succeeds through native Codex and keeps its route', async () => {
    scenario = 'recover-service';
    const text = '仅回复断流验收的场景：' + scenario;
    await sendRecoveryDraft(text);
    await wait(async () => await streamVisible('同一路线重连后成功。') && await turnEnded(), 'Recovered service error');
    const attempts = recoveryRequests.filter(request => request.scenario === scenario);
    assert.equal(attempts.length, 2);
    assert.deepEqual(attempts[0].body, attempts[1].body);
    assert.equal(await streamVisible('PRIVATE_UPSTREAM_ERROR'), false);
    return { providerRequests: 2, sameModelAndInput: true };
  });
  await check('Stopping a partial stream closes the connection without retry', async () => {
    scenario = 'user-stop';
    await sendRecoveryDraft('仅回复正在停止的受控测试。');
    await wait(() => streamVisible(obsolete), 'Partial before stop');
    await click('[aria-label="停止生成"]');
    await wait(async () => stopSocketClosed && await turnEnded() && !(await hasAppServer(child.pid)), 'Stopped provider and original CLI');
    assert.equal(recoveryRequests.filter(request => request.scenario === scenario).length, 1);
    return { providerRequests: 1, cancelledConnection: true, cliExited: true };
  });
}
async function state(){return cdp.evaluate('window.scodex.getAppState()');}
async function newChat(){for(const type of ['keyDown','keyUp'])await cdp.command('Input.dispatchKeyEvent',{type,key:'k',code:'KeyK',modifiers:2,windowsVirtualKeyCode:75});await wait(()=>cdp.evaluate('Boolean(document.querySelector(".composer-box textarea"))'),'Composer');}
async function send(text){await insert('.composer-box textarea',text);await click('[aria-label="发送消息"]');await wait(()=>cdp.evaluate('Boolean(document.querySelector("[aria-label=停止生成]"))||document.body.innerText.includes("实际请求已完成")'),'Started');await wait(()=>cdp.evaluate('!document.querySelector("[aria-label=停止生成]")'),'Completed',realScope?150000:60000);await new Promise(r=>setTimeout(r,200));}
async function models(){await click('[aria-label="设置"]');await click('.settings-category','模型与连接');await wait(()=>cdp.evaluate('Boolean(document.querySelector("#model-default"))'),'Models');}
async function goalMenu(){await click('[aria-label="添加工具和上下文"]');await click('.composer-goal-entry');await wait(()=>cdp.evaluate('Boolean(document.querySelector("#composer-goal"))'),'Goal menu');}
async function runAppServerGoals() {
  const completedGoal = goalBlockedResumeScope ? goalBoundaryObjective : goalBase, blocker = '缺失源文件验收', pausedGoal = '停止边界验收';
  report.limitations = ['实际 Windows EXE、随附 Codex CLI、React、IPC 和写入/回读；模型是本机回环夹具。未覆盖暂停后继续执行。'];
  report.asarSha256 = crypto.createHash('sha256').update(await fs.readFile(path.join(path.dirname(executable), 'resources/app.asar'))).digest('hex');
  const configureRoute = async () => {
    await cdp.evaluate(`window.scodex.saveModelConnection({name:'受控验收',baseUrl:${json(endpoint)},models:['fixture-chat'],model:'fixture-chat',toolProtocol:'native',apiKey:'fixture-only',multiModelEnabled:false,reportUsage:true,retryLimit:0,maxOutputTokens:1024})`);
    await reload();
  };
  const projectDraft = async () => {
    const previous = (await state()).library;
    await click('[aria-label="新建对话"]');
    await wait(() => cdp.evaluate('Boolean(document.querySelector(".draft-home"))'), 'New isolated goal draft');
    const draft = (await state()).library;
    assert.equal(draft.activeId, previous.activeId, 'Opening a draft must not replace the persisted active conversation');
    assert.equal(draft.conversations.length, previous.conversations.length, 'Opening a draft must not create history before goal execution');
    await click('.draft-project-trigger');
    await click('#draft-project-picker .draft-project-results button', '持续目标验收');
    await wait(() => cdp.evaluate('document.querySelector(".draft-project-trigger")?.textContent === "持续目标验收"'), 'Isolated draft project selected');
  };
  const createGoal = async (text, run = true) => {
    await projectDraft();
    await goalMenu();
    await insert('#composer-goal', text);
    if (run) await click('.composer-goal-form button', '开始目标执行');
  };
  const findGoal = async text => (await state()).library.conversations.find(chat => chat.goal === text);
  const waitForGoal = (text, status) => wait(async () => {
    const chat = await findGoal(text);
    // Loading persisted history normalizes a running goal to paused. Await the live terminal boundary too.
    if (chat?.goalRun?.status === status && await cdp.evaluate('!document.querySelector("[aria-label=停止生成]")')) return chat;
    if (chat?.goalRun?.status === 'blocked' && status !== 'blocked') throw new Error(chat.goalRun.summary);
    return false;
  }, 'Persisted goal ' + status, 20000);
  const identity = await launch('goal');
  await check('Actual EXE and isolated goal profile', async () => identity);
  await configureRoute();
  await check('Explicit continuous goal completes with real file evidence', async () => {
    scenario = 'goal';
    if (goalBlockedResumeScope) {
      assert.equal([...completedGoal].length, 4000);
      await createGoal(completedGoal + 'X', false);
      assert.equal(await cdp.evaluate(`document.querySelector('#composer-goal-error')?.textContent`), '目标最多 4000 个字符。');
      assert.deepEqual(await cdp.evaluate(`[...document.querySelectorAll('.composer-goal-form button')].filter(b=>['保存目标','开始目标执行'].includes(b.textContent.trim())).map(b=>b.disabled)`), [true, true]);
      assert.equal(goalRequests.get(scenario), undefined);
      await insert('#composer-goal', completedGoal);
      await click('.composer-goal-form button', '开始目标执行');
    } else await createGoal(completedGoal);
    const chat = await waitForGoal(completedGoal, 'completed');
    assert.equal(chat.goalRun.rounds, 5);
    assert.equal(goalRequests.get(scenario), 5);
    const routeMetrics = await wait(async () => {
      const metrics = await cdp.evaluate('window.__completionRouteMetrics || []');
      return metrics.length >= 5 ? metrics : false;
    }, 'Five App Server route metrics');
    assert.deepEqual(routeMetrics.slice(0, 5).map(metric => metric.executionRoute), Array(5).fill('app-server'));
    assert.deepEqual(routeMetrics.slice(0, 5).map(metric => metric.status), Array(5).fill('succeeded'));
    assert.match(chat.messages.at(-1).content, /依据：goal-proof\.txt 已写入并回读/);
    assert.equal(await fs.readFile(path.join(workspace, 'goal-proof.txt'), 'utf8'), '目标执行实际落盘');
    assert.equal(chat.messages.at(-1).operations.filter(op => op.name === 'write_file' && op.status === 'succeeded').length, 1);
    assert.equal(chat.messages.at(-1).operations.filter(op => op.name === 'goal_finish' && op.status === 'failed').length, 1);
    return { ...chat.goalRun, verifiedReadback: true, rejectedEarlyFinish: true, providerRequests: 5,
      routeMetrics: routeMetrics.slice(0, 5), ...(goalBlockedResumeScope && { acceptedGoalCodePoints: 4000, rejectedGoalCodePoints: 4001 }) };
  });
  await check('Blocked goal is reported and does not claim a change', async () => {
    scenario = 'goal-blocked';
    await createGoal(blocker);
    const chat = await waitForGoal(blocker, 'blocked');
    assert.equal(chat.goalRun.summary, '缺少输入文件');
    assert.equal(chat.goalRun.rounds, 3);
    assert.equal(goalRequests.get(scenario), 3);
    assert.match(chat.messages.at(-1).content, /尚未指定要处理的文件/);
    assert.equal(chat.messages.at(-1).operations.some(op => op.name === 'write_file'), false);
    return { ...chat.goalRun, providerRequests: 3 };
  });
  await check('Stop prevents later goal side effects', async () => {
    scenario = 'goal-stop';
    await createGoal(pausedGoal);
    await wait(() => cdp.evaluate('document.querySelector(".message-list")?.innerText.includes("等待停止的目标正文")'), 'Live partial text');
    await click('[aria-label="停止生成"]');
    const chat = await waitForGoal(pausedGoal, 'paused');
    await wait(() => stoppedConnection && lateResponseSettled, 'Upstream disconnected before late write', 6000);
    assert.equal(chat.goalRun.rounds, 1);
    assert.equal(chat.messages.at(-1).cancelled, true);
    assert.equal(goalRequests.get(scenario), 1);
    await assert.rejects(fs.stat(path.join(workspace, 'must-not-exist.txt')), { code: 'ENOENT' });
    return { ...chat.goalRun, upstreamDisconnected: true, lateWriteAbsent: true, providerRequests: 1 };
  });
  await check('Restart restores all three goal states without restarting work', async () => {
    await quit();
    await launch('goal');
    for (const [text, status, rounds] of [[completedGoal, 'completed', 5], [blocker, 'blocked', 3], [pausedGoal, 'paused', 1]]) {
      const chat = await waitForGoal(text, status);
      assert.equal(chat.goalRun.rounds, rounds);
    }
    assert.deepEqual([...goalRequests.values()], [5, 3, 1]);
    return { persisted: ['completed', 'blocked', 'paused'], providerRequests: 9, automaticResume: false };
  });
  await check('Chat-only disables explicit goal execution', async () => {
    await cdp.evaluate('window.scodex.savePreferences({contextAccess:"chat-only"})');
    await reload();
    await createGoal('无权启动目标', false);
    assert.equal(await cdp.evaluate('[...document.querySelectorAll(".composer-goal-form button")].find(b=>b.textContent.trim()==="开始目标执行").disabled'), true);
    assert.deepEqual([...goalRequests.values()], [5, 3, 1]);
    return { startDisabled: true, extraProviderRequests: 0 };
  });
  if (goalResumeScope) {
    report.limitations = ['实际 Windows EXE、随附 Codex CLI、React、IPC、停止/重启和恢复；模型为回环夹具，不代表公网服务。'];
    await cdp.evaluate('window.scodex.savePreferences({contextAccess:"full"})');
    await reload();
    if (goalBlockedResumeScope) await check('Ordinary desktop chat exceeds the old 24-request cap', async () => {
      scenario = 'ordinary-long-turn';
      const prompt = '请逐个只读核对项目中的 sample-1.txt 到 sample-27.txt；只汇总结果，不要改文件，也不设置持续目标。';
      for (let i = 1; i <= 27; i++) await fs.writeFile(path.join(workspace, `sample-${i}.txt`), `fixture-file-${i}\n`, { flag: 'wx' });
      await projectDraft();
      await insert('.composer-box textarea', prompt);
      await click('[aria-label="发送消息"]');
      await wait(() => cdp.evaluate(`document.querySelector('.message-list')?.innerText.includes(${json(ordinaryDone)}) && !document.querySelector('[aria-label="停止生成"]')`), 'Ordinary 28-request reply', 30000);
      const chat = await wait(async () => (await state()).library.conversations.find(c => !c.goal && c.messages.some(m => m.content === prompt) && c.messages.at(-1)?.content?.includes(ordinaryDone)), 'Ordinary reply persisted');
      assert.ok(!chat.goalRun);
      assert.equal(ordinaryRequests, 28);
      return { providerRequests: ordinaryRequests, successfulFileReads: 27, persisted: true, continuousGoal: false };
    });
    await fs.writeFile(path.join(workspace, 'goal-resume-side-effect.cjs'), 'require("node:fs").appendFileSync("goal-resume-runs.txt","once\\n");console.log("GOAL_RESUME_ONCE");', { flag: 'wx' });
    await check('Stopped goal resumes from its completed command after restart without replay', async () => {
      scenario = 'goal-resume-menu';
      const goal = '执行 goal-resume-side-effect.cjs 并回读结果，仅执行一次副作用';
      await createGoal(goal);
      await wait(() => cdp.evaluate('document.querySelector(".message-list")?.innerText.includes("已执行一次，等待目标停止")'), 'Goal command completed and stream visible');
      await click('[aria-label="停止生成"]');
      const paused = await waitForGoal(goal, 'paused');
      await wait(() => goalResumeStreamClosed, 'Stopped goal connection closed');
      assert.equal(await fs.readFile(path.join(workspace, 'goal-resume-runs.txt'), 'utf8'), 'once\n');
      const assistantId = paused.messages.at(-1).id;
      await quit(); await launch('goal');
      assert.equal((await findGoal(goal)).goalRun.status, 'paused');
      assert.equal(goalRequests.get(scenario), 2, 'Restart must not execute the goal automatically');
      await goalMenu(); await click('.composer-goal-form button', '继续目标执行');
      const resumed = await waitForGoal(goal, 'completed');
      assert.equal(resumed.messages.at(-1).id, assistantId, 'Goal restore must continue the interrupted answer with its operation evidence');
      assert.equal(await fs.readFile(path.join(workspace, 'goal-resume-runs.txt'), 'utf8'), 'once\n');
      assert.equal(goalRequests.get(scenario), 5);
      assert.match(resumed.messages.at(-1).content, /恢复目标已验证/);
      await quit(); await launch('goal');
      const persisted = await findGoal(goal);
      assert.equal(persisted.goalRun.status, 'completed');
      assert.equal(persisted.messages.at(-1).id, assistantId);
      assert.equal(goalRequests.get(scenario), 5);
      await wait(() => cdp.evaluate('document.querySelector(".message-list")?.innerText.includes("恢复目标已验证")'), 'Restored goal result visible');
      const image = await cdp.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      await fs.writeFile(path.join(output, 'goal-resumed.png'), Buffer.from(image.data, 'base64'), { flag: 'wx' });
      return { goalRun: persisted.goalRun, providerRequests: 5, completedEffects: 1, sameAssistant: true, restartPersistent: true };
    });
    if (goalBlockedResumeScope) {
      await fs.writeFile(path.join(workspace, 'goal-blocked-side-effect.cjs'), 'require("node:fs").appendFileSync("goal-blocked-runs.txt","once\\n");console.log("GOAL_BLOCKED_ONCE");', { flag: 'wx' });
      await check('Blocked goal retains its encrypted effect checkpoint and resumes exactly once after restart', async () => {
        scenario = 'goal-blocked-resume'; const goal = '执行 goal-blocked-side-effect.cjs，受阻后恢复且不重复命令';
        await createGoal(goal); const blocked = await waitForGoal(goal, 'blocked'); const id = blocked.messages.at(-1).id;
        const checkpoint = path.join(profile, 'task-continuations', id + '.bin');
        const present = await fs.stat(checkpoint).then(info => info.isFile(), () => false);
        assert.deepEqual({ resumable: blocked.messages.at(-1).resumable === true, checkpoint: present }, { resumable: true, checkpoint: true }, 'Blocked turn must preserve UI continuation and durable checkpoint');
        assert.equal((await fs.readFile(checkpoint)).includes(Buffer.from('GOAL_BLOCKED_ONCE')), false, 'Checkpoint must remain encrypted');
        assert.equal(goalRequests.get(scenario), 4); await quit(); await launch('goal');
        const restored = await findGoal(goal); assert.equal(restored.goalRun.status, 'blocked'); assert.equal(restored.messages.at(-1).resumable, true);
        assert.equal(goalRequests.get(scenario), 4, 'Restart must not resume a blocked goal automatically');
        await goalMenu(); await click('.composer-goal-form button', '继续目标执行');
        const completed = await waitForGoal(goal, 'completed'); assert.equal(completed.messages.at(-1).id, id);
        assert.equal(Boolean(completed.messages.at(-1).resumable), false); assert.equal(goalRequests.get(scenario), 7);
        assert.equal(await fs.readFile(path.join(workspace, 'goal-blocked-runs.txt'), 'utf8'), 'once\n');
        await assert.rejects(fs.access(checkpoint), { code: 'ENOENT' }); await quit(); await launch('goal');
        const persisted = await findGoal(goal); assert.equal(persisted.goalRun.status, 'completed'); assert.equal(persisted.messages.at(-1).id, id);
        assert.equal(goalRequests.get(scenario), 7); await wait(() => cdp.evaluate('document.querySelector(".message-list")?.innerText.includes("受阻目标恢复已验证")'), 'Blocked recovery visible');
        const image = await cdp.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
        await fs.writeFile(path.join(output, 'blocked-goal-resumed.png'), Buffer.from(image.data, 'base64'), { flag: 'wx' });
        return { sameAssistant: true, completedEffects: 1, encryptedCheckpointRetained: true, completedCheckpointRemoved: true, providerRequests: 7, restartPersistent: true };
      });
    }
    const goalChatSelector = id => `.recent-list button[data-chat-id="${id}"]`;
    const editor = '#composer-goal';
    const waitForChat = id => wait(() => cdp.evaluate(`document.querySelector(${json(goalChatSelector(id))})?.getAttribute("aria-current") === "true"`), 'Goal chat selected');
    await check('Opening the Goal editor is scoped to the selected conversation and request', async () => {
      const first = await findGoal(completedGoal), second = await findGoal(blocker);
      assert.ok(first && second);
      await click(goalChatSelector(first.id));
      await waitForChat(first.id);
      await click('[aria-label="编辑持续目标"]');
      await wait(() => cdp.evaluate(`document.querySelector(${json(editor)})?.value === ${json(completedGoal)}`), 'First Goal editor content');
      await click(goalChatSelector(second.id));
      await waitForChat(second.id);
      assert.equal(await cdp.evaluate(`Boolean(document.querySelector(${json(editor)}))`), false);
      await click(goalChatSelector(first.id));
      await waitForChat(first.id);
      assert.equal(await cdp.evaluate(`Boolean(document.querySelector(${json(editor)}))`), false);
      return { editorOpenedOnlyOnce: true, bothObjectivesPreserved: true };
    });
    await check('Saving and clearing a live Goal updates only the conversation that initiated the action', async () => {
      const other = await findGoal(blocker);
      assert.ok(other);
      for (const action of ['save', 'clear']) {
        scenario = 'goal-isolation-' + action;
        const goal = action === 'save' ? '运行中目标等待保存' : '运行中目标等待清除';
        const revised = '保存到原会话的修订目标';
        const activate = action === 'save' ? '.composer-goal-form button[type="submit"]' : '[aria-label="清除持续目标"]';
        await createGoal(goal);
        await wait(() => cdp.evaluate('document.querySelector(".message-list")?.innerText.includes("等待会话隔离验收")'), 'Goal stream running');
        const original = await wait(() => findGoal(goal), 'Original goal persisted');
        if (action === 'save') {
          await goalMenu();
          await insert(editor, revised);
        }
        await cdp.evaluate(`(() => {
          const action = document.querySelector(${json(activate)});
          const otherChat = document.querySelector(${json(goalChatSelector(other.id))});
          if (!action || action.disabled || !otherChat) throw Error('Expected actionable Goal controls');
          action.click();
          action.click();
          otherChat.click();
        })()`);
        await waitForChat(other.id);
        const saved = await wait(async () => {
          const conversations = (await state()).library.conversations;
          const target = conversations.find(chat => chat.id === original.id);
          const neighbor = conversations.find(chat => chat.id === other.id);
          assert.equal(neighbor.goal, blocker);
          assert.equal(neighbor.goalRun?.status, 'blocked');
          if (action === 'save' ? target?.goal !== revised : !target || target.goal || target.goalRun) return false;
          return target;
        }, 'Goal operation persisted for original chat');
        await wait(() => cancelledGoalStreams.has(scenario), 'Original request disconnected');
        assert.equal(goalRequests.get(scenario), 1);
        assert.equal(saved.messages.at(-1).cancelled, true);
        assert.equal(await cdp.evaluate(`Boolean(document.querySelector(${json(editor)}))`), false);
      }
      return { verifiedOriginOnly: ['save', 'clear'], duplicateClicksIgnored: true, originalRequestsStopped: true };
    });
    await check('Read-only execution permission disables Goal start and keeps the saved objective', async () => {
      await cdp.evaluate("window.scodex.saveAgentSettings({sandboxMode:'read-only',approvalPolicy:'never',networkAccess:false,allowLocalBinding:false})");
      await reload();
      await goalMenu();
      const before = [...goalRequests.values()];
      assert.equal(await cdp.evaluate('document.querySelector(".composer-goal-form > button")?.disabled'), true);
      assert.equal((await findGoal(blocker))?.goalRun?.status, 'blocked');
      assert.deepEqual([...goalRequests.values()], before);
      return { goalRetained: true, blockedBeforeSubmission: true };
    });
  }
}
async function configureSync(anonKey = 'fixture-anon', {
  projectUrl = endpoint.replace('/v1', ''),
  syncSpace = 'fixture-shared',
  syncSecret = 'fixture-shared-secret-32-characters',
} = {}) {
  await click('[aria-label="设置"]');
  await click('.settings-category', '应用同步');
  await insert('[aria-label="Supabase 项目地址"]', projectUrl);
  await insert('[aria-label="Supabase 同步空间"]', syncSpace);
  await insert('[aria-label="Supabase 公钥"]', anonKey);
  await insert('[aria-label="同步加密口令"]', syncSecret);
  const enable = '[aria-label="启用 Supabase 应用同步"]';
  if (await cdp.evaluate('document.querySelector(' + json(enable) + ').getAttribute("aria-checked")') !== 'true') {
    await click(enable);
  }
  await click('.settings-detail button', '保存配置');
  await wait(() => cdp.evaluate('document.body.innerText.includes("同步配置已保存")'), 'Saved sync');
}
async function syncUI(){await click('.settings-detail button','立即同步');await wait(()=>cdp.evaluate('document.body.innerText.includes("双向同步完成")'),'Synced',30000);return state();}

async function runAutoSync() {
  const { openSnapshot } = require('../electron/sync-crypto.cjs');
  const syncSecret = liveSync ? crypto.randomBytes(32).toString('base64url') : 'fixture-shared-secret-32-characters';
  const syncSpace = liveSync ? 'acceptance-' + crypto.randomUUID() : 'fixture-shared';
  const dashboard = liveSync && /^https:\/\/supabase\.com\/dashboard\/project\/([a-z0-9]{20})(?:\/[a-z0-9/_-]*)?$/.exec(process.env.SCODEX_COMPLETION_SUPABASE_URL || '');
  if (liveSync) {
    assert(dashboard, 'Pass the Supabase project Dashboard URL');
    assert.match(liveSyncKey, /^sb_publishable_[A-Za-z0-9_-]+$/, 'Use the project publishable key');
    assert(!process.env.SCODEX_COMPLETION_RESUME, 'Live sync requires new isolated profiles');
  }
  const projectUrl = liveSync ? 'https://' + dashboard[1] + '.supabase.co' : endpoint.replace('/v1', '');
  const syncKey = liveSync ? liveSyncKey : 'sb_publishable_sync-fixture';
  const syncOptions = { projectUrl: liveSync ? dashboard[0] : projectUrl, syncSpace, syncSecret };
  const remoteId = crypto.createHmac('sha256', syncSecret).update('scodex-sync:' + syncSpace).digest('hex');
  const readLive = async scope => {
    const response = await fetch(projectUrl + '/rest/v1/scodex_sync_records?select=version,payload&sync_id=eq.' + remoteId, {
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: { apikey: liveSyncKey, ...(scope ? {'x-scodex-sync-id': scope} : {}) },
    });
    assert.equal(response.status, 200, 'Supabase Data API GET');
    const rows = await response.json();
    assert(Array.isArray(rows) && rows.length <= 1);
    return rows[0] || null;
  };
  const record = liveSync ? () => readLive(remoteId) : async () => remote;
  report.limitations = [liveSync
    ? '从正式 Windows 入口连接真实 Supabase Data API。两个隔离资料目录均为合成会话，运行在同一台 Windows 电脑。'
    : '实际 Windows EXE、设置界面、IPC、本机凭据存储和聊天落盘。Supabase REST 由回环服务替代。'];
  if (liveSync) {
    report.supabaseProject = dashboard[1];
    assert.equal(await record(), null, 'The synthetic sync space is initially empty');
    console.log('Synthetic Supabase row: ' + remoteId);
  }
  report.asarSha256 = crypto.createHash('sha256').update(await fs.readFile(path.join(path.dirname(executable), 'resources/app.asar'))).digest('hex');
  const syncSettings = async () => {
    await click('[aria-label="设置"]');
    await click('.settings-category', '应用同步');
  };
  const syncStatus = expression => cdp.evaluate(`[...document.querySelectorAll('.settings-config-status p')].some(p => ${expression})`);
  const synced = version => wait(() => syncStatus(`p.textContent.includes('双向同步完成，版本 ${version}')`), 'Sync completed');
  const config = () => cdp.evaluate('window.scodex.getSupabaseSync()');
  const writes = () => syncRequests.filter(method => method !== 'GET').length;
  const hasChat = (library, device) => library.conversations.some(chat => chat.id === 'device-' + device);
  const seed = async device => {
    const directory = path.join(temporary, 'profile-' + device);
    await fs.mkdir(directory, { recursive: true });
    const id = 'device-' + device;
    await fs.writeFile(path.join(directory, 'conversations.json'), json({
      version: 2, activeId: id,
      conversations: [{ id, title: '同步验收 ' + device, goal: '合成任务', createdAt: '2026-12-12T01:00:00.000Z',
        updatedAt: '2026-12-12T01:00:00.000Z', goalRun: { status: 'completed', rounds: 1, summary: '完成' }, messages: [] }],
      ...(device === 'a' && { composerDraft: { text: '仅本机保留的草稿' } }),
    }), { flag: 'wx' });
  };
  await seed('a');
  await seed('b');
  await check('Save once from the settings UI automatically uploads an encrypted snapshot', async () => {
    const identity = await launch('a');
    assert.ok(hasChat((await state()).library, 'a'), 'Local chat fixture must load before syncing');
    await configureSync(syncKey, syncOptions);
    await synced(1);
    const saved = await config();
    assert.ok(saved.autoSync && saved.hasCredential && saved.hasSyncSecret);
    if (!liveSync) assert.deepEqual(syncRequests, ['GET', 'POST']);
    const savedRecord = await record();
    assert.equal(savedRecord.version, 1);
    assert.equal(savedRecord.payload.encryption, 'aes-256-gcm-v1');
    const portable = await openSnapshot(savedRecord.payload, syncSecret);
    assert.ok(hasChat(portable.library, 'a'));
    assert.equal(portable.library.composerDraft, undefined);
    const local = (await state()).library;
    assert.equal(local.composerDraft.text, '仅本机保留的草稿');
    assert.equal(local.conversations.find(chat => chat.id === 'device-a').goalRun.status, 'completed');
    return { ...identity, version: 1, writes: 1, retainedDraft: true, retainedGoalState: true };
  });
  await check('Saving an equivalent API URL reuses both stored credentials with zero writes', async () => {
    await insert('[aria-label="Supabase 项目地址"]', projectUrl + '/rest/v1');
    await click('.settings-detail button', '保存配置');
    if (!liveSync) await wait(() => syncRequests.length >= 3, 'Equivalent URL automatically synchronizes');
    await synced(1);
    const saved = await config();
    assert.equal(saved.projectUrl, projectUrl);
    assert.ok(saved.autoSync && saved.hasCredential && saved.hasSyncSecret);
    if (liveSync) assert.equal((await record()).version, 1);
    else assert.equal(writes(), 1);
    return { version: 1, writes: 0, credentialsReused: true };
  });
  await quit();
  await check('A second desktop merges on save and uploads a later appearance change', async () => {
    await launch('b');
    await configureSync(syncKey, syncOptions);
    await synced(2);
    const local = (await state()).library;
    assert.ok(hasChat(local, 'a') && hasChat(local, 'b'));
    await click('.settings-category', '外观');
    await click('button[aria-label="深色"]');
    if (!liveSync) await wait(() => remote.version === 3, 'Edited preference is automatically uploaded');
    await click('.settings-category', '应用同步');
    await synced(3);
    const savedRecord = await record();
    assert.equal(savedRecord.version, 3);
    const portable = await openSnapshot(savedRecord.payload, syncSecret);
    assert.equal(portable.preferences.themeMode, 'dark');
    return { chats: local.conversations.length, version: 3, themeMode: portable.preferences.themeMode };
  });
  await quit();
  await check(liveSync ? 'Restart automatically imports the merged cloud state' : 'Restart automatically imports additions and an idle check performs zero writes', async () => {
    const before = syncRequests.length;
    const writeCount = writes();
    await launch('a');
    await syncSettings();
    await synced(3);
    const local = await state();
    assert.ok(hasChat(local.library, 'a') && hasChat(local.library, 'b'));
    assert.equal(local.preferences.themeMode, 'dark');
    assert.ok((await config()).autoSync);
    if (liveSync) {
      assert.equal((await record()).version, 3);
      return { version: 3, chats: local.library.conversations.length, themeMode: local.preferences.themeMode };
    }
    assert.equal(writes(), writeCount);
    await wait(() => syncRequests.length >= before + 2, 'Periodic sync', 70000);
    assert.equal(writes(), writeCount);
    return { version: 3, reads: syncRequests.length - before, writes: 0 };
  });
  if (liveSync) {
    await check('Cloud row access requires the matching derived sync space', async () => {
      const [withoutHeader, otherSpace] = await Promise.all([readLive(), readLive(crypto.randomBytes(32).toString('hex'))]);
      assert.equal(withoutHeader, null);
      assert.equal(otherSpace, null);
      return { missingHeaderRows: 0, differentScopeRows: 0 };
    });
    return;
  }
  await check('Network policy blocks auto sync and a saved disable stops further requests', async () => {
    const before = syncRequests.length;
    const denied = await cdp.evaluate("window.scodex.saveAgentSettings({sandboxMode:'workspace-write',approvalPolicy:'never',networkAccess:false,allowLocalBinding:false})");
    assert.equal(denied.agentSettings?.allowLocalBinding, false);
    await click('.settings-category', '外观');
    await click('button[aria-label="浅色"]');
    await click('.settings-category', '应用同步');
    await wait(() => syncStatus("p.textContent.includes('已被当前权限策略拒绝')"), 'Network policy blocks sync');
    assert.equal(syncRequests.length, before);
    await cdp.evaluate("window.scodex.saveAgentSettings({sandboxMode:'danger-full-access',approvalPolicy:'never',networkAccess:true,allowLocalBinding:true})");
    await click('[aria-label="启用 Supabase 应用同步"]');
    await click('.settings-detail button', '保存配置');
    await wait(async () => (await config()).enabled === false, 'Disable saved');
    await click('.settings-category', '外观');
    await click('button[aria-label="跟随系统"]');
    await new Promise(resolve => setTimeout(resolve, 3700));
    assert.equal(syncRequests.length, before);
    assert.equal((await config()).autoSync, false);
    return { requestsAfterDenial: 0, requestsAfterDisable: 0 };
  });
}

async function main(){await fs.mkdir(output,{recursive:true});if(process.env.SCODEX_COMPLETION_RESUME){const old=await fs.readFile(path.join(output,'acceptance.json'),'utf8');await fs.writeFile(path.join(output,'prior-failure-'+Date.now()+'.json'),old);report=JSON.parse(old);report.status='running';delete report.failure;delete report.visible;}try{
  if (liveSync) await fs.mkdir(temporary);
  for(const dir of [workspace,path.join(temporary,'home'),path.join(temporary,'reference'),path.join(temporary,'agents')])await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(path.join(temporary,'home','codex-settings.json'),json({workspaceDependencies:false,sandboxMode:'danger-full-access',approvalPolicy:'never',networkAccess:true,networkDomains:['*'],allowLocalBinding:true}));
  if(process.env.SCODEX_COMPLETION_SCOPE==='formal'){
    report.limitations=['正式portable入口最小复核：实际版本/profile、完整模型下拉切换、保存与退出重启持久化；没有外部请求。其他结果引用相同ASAR候选验收。'];
    report.sha256=crypto.createHash('sha256').update(await fs.readFile(executable)).digest('hex');
    await check('Portable actual version and isolated profile',()=>launch('formal'));
    await cdp.evaluate('window.scodex.saveModelConnection({name:"入口验收",baseUrl:"http://127.0.0.1:49151/v1",models:["formal-a","formal-b"],model:"formal-a",apiKey:"fixture-only",retryLimit:2,maxOutputTokens:512})');await reload();
    await check('Portable complete selectors save second option',async()=>{await models();const options=await cdp.evaluate('[...document.querySelector("#model-default").options].map(x=>x.value)');assert.deepEqual(options,['formal-a','formal-b']);await insert('#model-default','formal-b');await click('.model-save-button');await wait(()=>cdp.evaluate('document.querySelector(".model-message")?.textContent.includes("已保存")'),'Formal save');const disk=JSON.parse(await fs.readFile(path.join(profile,'model-connection.json'),'utf8'));assert.equal(disk.config.model,'formal-b');return {model:disk.config.model,options};});
    await quit();await launch('formal');
    await check('Portable restart restores selection and new feature APIs',async()=>{const config=await cdp.evaluate('window.scodex.getModelConnection()');assert.equal(config.model,'formal-b');const usage=await cdp.evaluate('window.scodex.getModelUsage()');assert.equal(usage.requests,0);await fs.copyFile(path.join(root,'release/workbench-completion-20261101/ui/report.docx'),path.join(workspace,'formal.docx'));const preview=await cdp.evaluate('window.scodex.previewOffice('+json(path.join(workspace,'formal.docx'))+')');assert.equal(preview.editable,true);assert.match(preview.text,/中文正文/);return {model:config.model,officePreview:preview.editable,usageRequests:usage.requests};});
    report.status='passed';return;
  }
  if(realScope){
    if(!realKey)throw Error('Real test credential must be provided via process environment');
    report.limitations=['实际Scodex 1.3.25 EXE通过catbee.online/v1和deepseek-v4-flash验证模型列表、选型保存、真实流式回答与用量；仅对话模式，不扩大至公网Git/MCP/图像服务验收。'];
    report.sha256=crypto.createHash('sha256').update(await fs.readFile(executable)).digest('hex');
    await check('Real service actual EXE identity',()=>launch('real'));
    const config={name:'聚合国模测试',baseUrl:'https://catbee.online/v1',models:['deepseek-v4-flash'],model:'deepseek-v4-flash',apiKey:realKey,toolProtocol:'native',reportUsage:true,retryLimit:0,maxOutputTokens:2048};
    const listed=await cdp.evaluate('window.scodex.fetchModels('+json(config)+')');assert.ok(listed.models.includes('deepseek-v4-flash'));config.models=listed.models;
    await cdp.evaluate('window.scodex.saveModelConnection('+json(config)+')');await cdp.evaluate('window.scodex.savePreferences({contextAccess:"chat-only"})');await reload();
    await check('Real model list and all default choices',async()=>{await models();const options=await cdp.evaluate('[...document.querySelector("#model-default").options].map(x=>x.value)');assert.deepEqual(options,listed.models);await insert('#model-default','deepseek-v4-flash');await click('.model-save-button');await wait(()=>cdp.evaluate('document.querySelector(".model-message")?.textContent.includes("已保存")'),'Real config save');return {endpoint:config.baseUrl,model:config.model,models:options,latencyMs:listed.latencyMs};});
    await check('Real deepseek-v4-flash streamed reply and usage',async()=>{await newChat();const prompt='请仅回复 SCODEX_REAL_MODEL_OK，不要附加其他内容。';await send(prompt);const library=(await state()).library;const chat=library.conversations.find(c=>c.messages.some(m=>m.role==='user'&&m.content===prompt));assert.ok(chat,'Real request saved');const reply=chat.messages.filter(m=>m.role==='assistant').at(-1);assert.ok(reply&&!reply.error&&!reply.pending);assert.match(reply.content,/SCODEX_REAL_MODEL_OK/);const usage=await cdp.evaluate('window.scodex.getModelUsage()');assert.equal(usage.succeeded,1);assert.equal(usage.records[0].httpStatus,200);return {reply:reply.content,usage};});
    report.status='passed';return;
  }
  if (liveSync) {
    report.sha256 = crypto.createHash('sha256').update(await fs.readFile(executable)).digest('hex');
    await runAutoSync();
    report.status = 'passed';
    return;
  }
  server=http.createServer((req,res)=>handle(req,res).catch(e=>{if(goalScope)report.fixtureError=e.message;if(res.headersSent)res.destroy();else {res.writeHead(500);res.end(json({error:e.message}));}}));await new Promise(r=>server.listen(0,'127.0.0.1',r));endpoint='http://127.0.0.1:'+server.address().port+'/v1';
  report.sha256=crypto.createHash('sha256').update(await fs.readFile(executable)).digest('hex');
  if (syncScope) { await runAutoSync(); report.status = 'passed'; return; }
  if (streamRecoveryScope) { await runStreamRecovery(); report.status = 'passed'; return; }
  if (goalScope) { await runAppServerGoals(); report.status = 'passed'; return; }
  const identity=await launch('a');await check('Actual EXE and isolated profile A',async()=>identity);
  await cdp.evaluate(`window.scodex.saveModelConnection({name:'受控验收',baseUrl:${json(endpoint)},models:['fixture-chat','fixture-second'],model:'fixture-chat',toolProtocol:'native',apiKey:'fixture-only',imageModel:'fixture-image',reportUsage:true,retryLimit:2,maxOutputTokens:512})`);await reload();
  await check('Model settings full selectors and retry controls',async()=>{await models();await insert('#model-retry','2');await insert('#model-token-limit','512');await click('.model-save-button');await wait(()=>cdp.evaluate('document.querySelector(".model-message")?.textContent.includes("已保存")'),'Saved model');const c=await cdp.evaluate('window.scodex.getModelConnection()');assert.equal(c.retryLimit,2);assert.equal(c.maxOutputTokens,512);const options=await cdp.evaluate('[...document.querySelector("#model-default").options].map(x=>x.value)');assert.equal(options.length,2);return {options,retry:c.retryLimit,maxOutput:c.maxOutputTokens};});
  await check('Transient retry and persisted usage',async()=>{scenario='retry';await newChat();await send('进行受控用量验收');const usage=await cdp.evaluate('window.scodex.getModelUsage()');assert.equal(usage.requests,2);assert.equal(usage.totalTokens,42);assert.equal(usage.unknownUsage,1);return usage;});
  await check('Actual model-driven Office files, PDF and image', async () => {
    scenario = 'artifacts';
    if (artifactScope) {
      await click('.reference-new-chat');
      await wait(() => cdp.evaluate('Boolean(document.querySelector(".draft-home"))'), 'Artifact project draft');
      assert.equal(await cdp.evaluate('document.querySelector(".draft-project-trigger")?.textContent'), '成品验收');
      await cdp.evaluate('document.querySelector(\'[aria-label="输入工作内容"]\').focus()');
      await cdp.command('Input.insertText', { text: '生成并核对办公文件和图片成品' });
      await click('[aria-label="发送消息"]');
      const message = await wait(async () => {
        const chat = (await state()).library.conversations.find(candidate => candidate.messages.some(
          item => item.role === 'user' && item.content === '生成并核对办公文件和图片成品'));
        const reply = chat?.messages.at(-1);
        return reply?.role === 'assistant' && !reply.pending
          && await cdp.evaluate('!document.querySelector(\'[aria-label="停止生成"]\')') && reply;
      }, 'Saved artifact response', 60_000);
      assert.ok(!message.error, message.error);
      assert.match(message.content, /办公与图像成品已生成/);
      const reading = await cdp.evaluate(`(() => {
        const reply = document.querySelector('[data-message-id=' + ${json(json(message.id))} + ']');
        return { files: [...reply.querySelectorAll('.message-file-read .message-path-link')].map(link => link.textContent),
          disclosedReads: reply.querySelectorAll('[data-operation-name="artifact_read"],[data-operation-name="image_read"]').length,
          disclosedWrites: reply.querySelectorAll('[data-operation-name="artifact_write"]').length };
      })()`);
      assert.deepEqual(reading.files, ['generated.png']);
      assert.equal(reading.disclosedReads, 0);
      assert.equal(reading.disclosedWrites, 3);
      report.reading = reading;
    } else {
      await newChat();
      await send('生成并核对办公文件和图片成品');
    }
    const checks = [];
    for (const type of ['docx', 'pptx', 'pdf']) {
      const name = 'report.' + type;
      const bytes = await fs.readFile(path.join(workspace, name));
      const parsed = await readOffice(bytes, name);
      assert.match(parsed.text, /中文正文/);
      checks.push({ type, bytes: bytes.length, title: parsed.title });
      await fs.copyFile(path.join(workspace, name), path.join(output, name));
    }
    const bytes = await fs.readFile(path.join(workspace, 'generated.png'));
    const image = decodePng(bytes);
    assert.deepEqual([image.width, image.height], [320, 200]);
    assert.deepEqual(image.pixel(160, 100), [240, 20, 20, 255]);
    if (artifactScope) await fs.writeFile(path.join(output, 'generated.png'), bytes, { flag: 'wx' });
    checks.push({ type: 'png', bytes: bytes.length, dimensions: [image.width, image.height], source: 'loopback image fixture' });
    return checks;
  });
  if (artifactScope) { report.status = 'passed'; return; }
  if(finalScope)await check('Actual document preview opens edits persists and rejects stale content',async()=>{
    const docOperation='.assistant-transcript [data-operation-name="artifact_write"]';
    await click('.assistant-transcript > [data-group="steps"] > summary');
    await click(docOperation+' > summary');
    await click(docOperation+'[open] button','查看文档内容');
    await wait(()=>cdp.evaluate('Boolean(document.querySelector(".document-preview-dialog[open]"))'),'Preview opens');
    await insert('[aria-label="文档标题"]','界面编辑后的中文标题');
    await click('.document-preview-dialog button','保存文档');
    await wait(()=>cdp.evaluate('document.querySelector("#document-preview-title")?.textContent.includes("界面编辑后的中文标题")'),'Preview saved');
    const parsed=await readOffice(await fs.readFile(path.join(workspace,'report.docx')),'report.docx');assert.equal(parsed.title,'界面编辑后的中文标题');
    const sizes=[];for(const width of [1064,1464]){await cdp.command('Emulation.setDeviceMetricsOverride',{width,height:901,deviceScaleFactor:1,mobile:false});await wait(()=>cdp.evaluate('innerWidth === '+width+' && innerHeight === 901'),'Document viewport applied');await cdp.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');const layout=await cdp.evaluate('(()=>{const d=document.querySelector(".document-preview-dialog"),r=d.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:innerWidth,height:innerHeight,overflow:d.scrollWidth>d.clientWidth}})()');report.previewLayout=layout;assert.ok(layout.left>=0&&layout.right<=layout.width&&layout.top>=0&&layout.bottom<=layout.height);assert.equal(layout.overflow,false);sizes.push(layout);}
    const shot=await cdp.command('Page.captureScreenshot',{format:'png'});await fs.writeFile(path.join(output,'document-preview.png'),Buffer.from(shot.data,'base64'));
    const doc=path.join(workspace,'report.docx');const latest=await cdp.evaluate('window.scodex.previewOffice('+json(doc)+')');const original=await fs.readFile(doc);await fs.appendFile(doc,Buffer.from('concurrent-change'));const changed=await fs.readFile(doc);await click('.document-preview-dialog button','保存文档');await wait(()=>cdp.evaluate('document.querySelector(".document-preview-dialog [role=alert]")?.textContent.includes("变化")'),'Stale edit rejection');assert.deepEqual(await fs.readFile(doc),changed);await fs.writeFile(doc,original);
    await click('[aria-label="关闭文档预览"]');return {title:parsed.title,staleWriteRejected:true,viewports:sizes};
  });
  await check('Explicit continuous goal completes with real file evidence',async()=>{scenario='goal';await newChat();await goalMenu();await insert('#composer-goal','生成并回读 goal-proof.txt');await click('.composer-goal-form button','开始目标执行');await wait(()=>cdp.evaluate('!document.querySelector("[aria-label=停止生成]")&&document.body.innerText.includes("目标已完成")'),'Goal finish',60000);await new Promise(r=>setTimeout(r,250));const library=(await state()).library;const chat=library.conversations.find(c=>c.goal==='生成并回读 goal-proof.txt');assert.equal(chat.goalRun.status,'completed');assert.equal(await fs.readFile(path.join(workspace,'goal-proof.txt'),'utf8'),'目标执行实际落盘');return chat.goalRun;});
  await check('Goal request budget stops without claiming completion',async()=>{scenario='goal-budget';await newChat();await goalMenu();await insert('#composer-goal','预算边界验收');await insert('[aria-label="目标请求轮数"]','1');await click('.composer-goal-form button','开始目标执行');await wait(async()=>{const lib=(await state()).library;return lib.conversations.some(c=>c.goal==='预算边界验收'&&c.goalRun?.status==='budget');},'Budget persisted');return {status:'budget'};});
  await check('Stop prevents later goal side effects',async()=>{scenario='goal-stop';await newChat();await goalMenu();await insert('#composer-goal','停止边界验收');await click('.composer-goal-form button','开始目标执行');await click('[aria-label="停止生成"]');await wait(async()=>((await state()).library.conversations.some(c=>c.goal==='停止边界验收'&&c.goalRun?.status==='paused')),'Paused');await new Promise(r=>setTimeout(r,2200));assert.equal(await fs.stat(path.join(workspace,'must-not-exist.txt')).then(()=>true,()=>false),false);return {status:'paused',noSideEffect:true};});
  await check('Device A encrypted push through sync UI',async()=>{await configureSync();const s=await syncUI();assert.equal(remote.payload.encryption,'aes-256-gcm-v1');assert.equal(json(remote).includes('停止边界验收'),false);report.deviceACount=s.library.conversations.length;return {version:remote.version,chats:report.deviceACount,ciphertext:true};});
  await quit();
  await check('Device B pulls merges and persists remote chats',async()=>{await launch('b');await cdp.evaluate(`window.scodex.saveModelConnection({name:'设备B受控验收',baseUrl:${json(endpoint)},model:'fixture-chat',models:['fixture-chat'],toolProtocol:'native',apiKey:'fixture-only',retryLimit:0,reportUsage:true})`);await reload();await newChat();await send('设备 B 新增已提交同步对话');await configureSync();const s=await syncUI();assert.ok(s.library.conversations.some(c=>finalScope ? c.messages.some(m=>m.content?.includes('办公与图像成品已生成')) : c.goal==='停止边界验收'));assert.ok(s.library.conversations.length>report.deviceACount);return {version:remote.version,chats:s.library.conversations.length};});
  await quit();
  await check('Restart restores goal state and usage; A pulls B additions',async()=>{await launch('a');assert.equal((await cdp.evaluate('window.scodex.getModelUsage()')).totalTokens>42,true);const s=await state();if(!finalScope)assert.ok(s.library.conversations.some(c=>c.goal==='停止边界验收'&&c.goalRun.status==='paused'));await click('[aria-label="设置"]');await click('.settings-category','应用同步');const result=await syncUI();return {chats:result.library.conversations.length,version:remote.version};});
  await check('Document preview IPC, edit hash, PDF render',async()=>{const p=path.join(workspace,'report.docx');const read=await cdp.evaluate(`window.scodex.previewOffice(${json(p)})`);assert.equal(read.editable,true);const next={...read.spec,title:'编辑后中文标题'};const saved=await cdp.evaluate(`window.scodex.saveOffice(${json(p)},${json(read.hash)},${json(next)})`);assert.equal(saved.title,'编辑后中文标题');const pdf=path.join(workspace,'export.pdf');await cdp.evaluate(`window.scodex.exportOfficePdf(${json(p)},${json(saved.hash)},${json(pdf)})`);assert.match((await readOffice(await fs.readFile(pdf),'export.pdf')).text,/编辑后中文标题/);return {hashChanged:saved.hash!==read.hash,pdfBytes:(await fs.stat(pdf)).size};});
  report.status='passed';
}catch(e){report.status='failed';report.failure={stage,error:e.stack};if(cdp)report.visible=await cdp.evaluate('document.body.innerText.slice(-6000)').catch(()=>null);process.exitCode=1;console.error(e);}finally{
  if(cdp)await quit().catch(e=>{report.cleanupError=e.message;});if(server)await new Promise(r=>{server.close(r);server.closeAllConnections();});report.processExited=!child||child.exitCode!==null;report.finishedAt=new Date().toISOString();await persist();
  if(!liveSync&&report.status==='passed'&&report.processExited&&process.env.SCODEX_COMPLETION_KEEP_FIXTURE!=='1'){const resolved=await fs.realpath(temporary);if(!resolved.startsWith(path.resolve('C:/Windows/Temp')+path.sep)||!path.basename(resolved).startsWith('scodex-completion-'))throw Error('Cleanup boundary');await fs.rm(resolved,{recursive:true,force:true});report.fixtureRemoved=true;await persist();}
  console.log('UI '+report.status);
}}
main();
