const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),net=require('node:net'),http=require('node:http'),crypto=require('node:crypto');
const {spawn,execFile}=require('node:child_process'),{promisify}=require('node:util'),execFileAsync=promisify(execFile);
const root=path.resolve(__dirname,'..'),version=process.env.SCODEX_GIT_VERSION||'1.3.8',output=path.resolve(process.env.SCODEX_GIT_OUTPUT||path.join(root,'release','source-control-20261025')),reportPath=path.join(output,'source-control-ui-verification.json');
const executable=process.env.SCODEX_GIT_EXE||path.join(output,`Scodex-Workbench-${version}-x64.exe`);
const bundledGitOnly = process.env.SCODEX_TEST_SYSTEM_PATH === '1';
const applicationEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !bundledGitOnly || !/^(path|SCODEX_GIT)$/i.test(key)));
if (bundledGitOnly) {
  const windows = process.env.SystemRoot || 'C:\\Windows';
  applicationEnvironment.Path = [path.join(windows, 'System32'), windows].join(path.delimiter);
}
const temporary=process.env.SCODEX_GIT_FIXTURE||path.join(os.tmpdir(),'scodex-git-ui-'+crypto.randomUUID()),profile=path.join(temporary,'profile'),fakeRoot=path.join(temporary,'scodex'),repo=path.join(temporary,'project'),plain=path.join(temporary,'plain'),unborn=path.join(temporary,'unborn');
const profileMarker = path.join(profile, 'worktree-boundary-marker.txt');
const only=process.env.SCODEX_GIT_ONLY||'',json=JSON.stringify,sockets=new Set(),requests=[];
let child,cdp,socket,port,server,stream,appPid;
let report={status:'running',version,executable,fixtureDirectory:temporary,checks:[],environment:{platform:os.platform(),release:os.release(),node:process.version},limitations:['Real packaged EXE, Git repositories/objects/commits/worktrees, files, renderer and PowerShell. Only external model responses are loopback fixtures. CDP interaction, not native Windows mouse. Remote synchronization uses a local bare repository only.']};
const wait=async(fn,label,timeout=25000)=>{const end=Date.now()+timeout;let last;while(Date.now()<end){try{const v=await fn();if(v)return v;}catch(e){last=e;}await new Promise(r=>setTimeout(r,100));}throw Error(label+(last?': '+last.message:''));};
function connect(ws){let id=0;const pending=new Map();ws.addEventListener('message',({data})=>{const m=JSON.parse(data),p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);});return {command(method,params={}){return new Promise((resolve,reject)=>{const n=++id,timer=setTimeout(()=>{pending.delete(n);reject(Error('CDP timeout '+method));},25000);pending.set(n,{resolve,reject,timer});ws.send(json({id:n,method,params}));});},async evaluate(expression){const r=await this.command('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value;}};}
async function freePort(){const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function attach(target){const ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true});});sockets.add(ws);return {socket:ws,page:connect(ws),target};}
async function targets(){return fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json());}
async function launch(){port=await freePort();child=spawn(executable,['--remote-debugging-port='+port,'--user-data-dir='+profile,'--disable-gpu'],{cwd:output,windowsHide:true,stdio:['ignore','ignore','pipe'],env:{...applicationEnvironment,SCODEX_HOME:fakeRoot,SCODEX_REFERENCE_HOME:path.join(temporary,'reference'),SCODEX_REFERENCE_AGENTS_HOME:path.join(temporary,'agents')}});let err='';child.stderr.on('data',s=>{err=(err+s).slice(-4000);});const target=await wait(async()=>{if(child.exitCode!==null)throw Error('EXE exit '+child.exitCode+' '+err);return (await targets()).find(t=>t.type==='page'&&t.url.startsWith('file:')&&!t.url.includes('workspaceWindow='));},'Actual EXE startup',45000);const browser=await attach(await fetch('http://127.0.0.1:'+port+'/json/version').then(r=>r.json()));appPid=(await browser.page.command('SystemInfo.getProcessInfo')).processInfo.find(p=>p.type==='browser').id;const a=await attach(target);socket=a.socket;cdp=a.page;await wait(()=>cdp.evaluate('Boolean(window.scodex&&document.querySelector("[aria-label=输入工作内容]"))'),'Main renderer');return state();}
const state=()=>cdp.evaluate('window.scodex.getAppState()');
async function saved(){await wait(()=>cdp.evaluate('document.querySelector(".history-save-state")?.textContent==="已保存到本机"'),'History saved');return state();}
async function persisted(id,fn=()=>true){return wait(async()=>{const s=await state(),c=s.library.conversations.find(c=>c.id===id);return c&&fn(c)&&c;},'Persisted '+id);}
async function click(label,page=cdp){await wait(()=>page.evaluate('(()=>{const e=document.querySelector(\'[aria-label='+json(label)+']\');if(!e||e.disabled)return false;e.click();return true})()'),'Button '+label);}
async function textClick(selector,text,page=cdp){await wait(()=>page.evaluate('(()=>{const e=[...document.querySelectorAll('+json(selector)+')].find(e=>e.textContent.trim()==='+json(text)+');if(!e||e.disabled)return false;e.click();return true})()'),'Text '+text);}
async function insert(selector,value,page=cdp){await page.evaluate('(()=>{const e=document.querySelector('+json(selector)+');if(!e)throw Error("Missing input");e.focus();const p=e.tagName==="TEXTAREA"?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(p,"value").set.call(e,'+json(value)+');e.dispatchEvent(new Event("input",{bubbles:true}));return true})()');}
async function key(k,modifiers=0,page=cdp){const codes={Escape:27,Enter:13,ArrowDown:40,ArrowRight:39,ArrowLeft:37,Home:36,End:35,Tab:9,F10:121,r:82,p:80,u:85,a:65};for(const type of ['keyDown','keyUp'])await page.command('Input.dispatchKeyEvent',{type,key:k,code:k.length===1?'Key'+k.toUpperCase():k,modifiers,windowsVirtualKeyCode:codes[k]||0});}
async function openMenu(kind,id,{panel=false,keyboard=false,edge=false}={}){await cdp.command('Page.bringToFront');await wait(()=>cdp.evaluate('document.hasFocus()'),'Main window focus');await cdp.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');const sel=(panel?'.recent-view ':'')+'[data-'+(kind==='chat'?'chat':'project')+'-id='+json(id)+']';await wait(()=>cdp.evaluate('Boolean(document.querySelector('+json(sel)+'))'),'Menu target '+id);await cdp.evaluate('(()=>{const e=document.querySelector('+json(sel)+');e.scrollIntoView({block:"nearest"});e.focus();'+(keyboard?'':'e.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:'+(edge?'innerWidth-5':'e.getBoundingClientRect().left+45')+',clientY:'+(edge?'innerHeight-5':'e.getBoundingClientRect().top+18')+'}));')+'})()');if(keyboard)await key('F10',8);await wait(()=>cdp.evaluate('Boolean(document.querySelector(".workspace-context-menu"))'),'Menu visible');await cdp.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');}
async function check(name,fn){if(only&&!only.split(',').includes(name))return;if(!only&&report.checks.some(c=>c.name===name&&c.status==='passed'))return;const evidence=await fn();report.checks=report.checks.filter(c=>c.name!==name);report.checks.push({name,status:'passed',sha256:report.executableSha256,evidence});await fs.writeFile(reportPath,json(report,null,2));console.log('PASS '+name);}
async function closeOwnedWindow(){const source="using System; using System.Runtime.InteropServices; public static class ScodexOwnedWindowClose { public delegate bool Callback(IntPtr h,IntPtr p); [DllImport(\"user32.dll\")] public static extern bool EnumWindows(Callback cb,IntPtr p); [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p); [DllImport(\"user32.dll\")] public static extern bool IsWindowVisible(IntPtr h); [DllImport(\"user32.dll\")] public static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l); public static bool Close(uint target){bool sent=false;EnumWindows((h,p)=>{uint owner;GetWindowThreadProcessId(h,out owner);if(owner==target&&IsWindowVisible(h)){sent=PostMessage(h,0x0010,IntPtr.Zero,IntPtr.Zero);return false;}return true;},IntPtr.Zero);return sent;}}";const script="Add-Type -TypeDefinition '"+source.replace(/'/g,"''")+"'; if(-not [ScodexOwnedWindowClose]::Close("+(appPid||child.pid)+")){throw 'Owned test window was not found'}";await execFileAsync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,encoding:'utf8',timeout:10000});}
async function quit(){if(!child||child.exitCode!==null)return;if(cdp)await cdp.evaluate('window.scodex.quitApp()');try{await wait(()=>Promise.resolve(child.exitCode!==null),'EXE graceful quit',12000);}catch{report.gracefulCloseFallback='WM_CLOSE sent only to the isolated test application window after normal quit did not finish';await closeOwnedWindow();await wait(()=>Promise.resolve(child.exitCode!==null),'EXE close after WM_CLOSE',15000);}for(const ws of sockets)ws.close();sockets.clear();}
const git=async(directory,...args)=>(await execFileAsync('git',['-c','core.quotepath=false','-c','core.hooksPath='+path.join(temporary,'hooks'),'-c','commit.gpgSign=false','-C',directory,...args],{windowsHide:true,encoding:'utf8'})).stdout.trim();
const snapshot=()=>cdp.evaluate('window.scodex.gitSnapshot('+json(report.currentRoot||repo)+')');
async function gitPage() {
  if (!await cdp.evaluate('Boolean(document.querySelector(".git-panel"))')) {
    if (await cdp.evaluate('Boolean(document.querySelector(\'[aria-label="版本控制"]\'))')) await click('版本控制');
    else {
      if (!await cdp.evaluate('Boolean(document.querySelector(".activity-rail .activity-menu"))')) await click('更多');
      await textClick('.activity-rail .activity-menu button', '版本控制');
    }
  }
  await wait(() => cdp.evaluate('Boolean(document.querySelector(".git-panel"))'), 'Git page');
  await wait(() => cdp.evaluate('!document.querySelector(".git-panel .spin")'), 'Git loaded');
}
async function nativeDialog(buttonText,beforeClick){const signal=path.join(temporary,"native-confirm-"+crypto.randomUUID());const source="using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices; public static class ScodexRemoteDialog { public delegate bool Callback(IntPtr h,IntPtr p); [DllImport(\"user32.dll\")] public static extern bool EnumWindows(Callback cb,IntPtr p); [DllImport(\"user32.dll\")] public static extern bool EnumChildWindows(IntPtr h,Callback cb,IntPtr p); [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p); [DllImport(\"user32.dll\",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h,StringBuilder s,int n); [DllImport(\"user32.dll\",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h,StringBuilder s,int n); [DllImport(\"user32.dll\")] public static extern bool IsWindowVisible(IntPtr h); [DllImport(\"user32.dll\")] public static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,IntPtr l); static string Class(IntPtr h){var s=new StringBuilder(128);GetClassName(h,s,s.Capacity);return s.ToString();} static string Text(IntPtr h){var s=new StringBuilder(512);GetWindowText(h,s,s.Capacity);return s.ToString();} public static IntPtr Find(uint pid){IntPtr found=IntPtr.Zero;EnumWindows((h,p)=>{uint owner;GetWindowThreadProcessId(h,out owner);if(owner==pid&&IsWindowVisible(h)&&Class(h)==\"#32770\"){found=h;return false;}return true;},IntPtr.Zero);return found;} public static string Click(IntPtr d,string target){var labels=new List<string>();bool clicked=false;EnumChildWindows(d,(h,p)=>{var text=Text(h);if(Class(h)==\"Button\"){labels.Add(text);if(text==target){SendMessage(h,0x00F5,IntPtr.Zero,IntPtr.Zero);clicked=true;return false;}}return true;},IntPtr.Zero);if(!clicked)throw new Exception(\"Native confirmation button not found: \"+String.Join(\"|\",labels));return String.Join(\"|\",labels);}}";const script="$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Add-Type -TypeDefinition '"+source.replace(/'/g,"''")+"'; $deadline=[DateTime]::UtcNow.AddSeconds(12); do{$window=[ScodexRemoteDialog]::Find("+(appPid||child.pid)+"); if($window -eq [IntPtr]::Zero){Start-Sleep -Milliseconds 100}}while($window -eq [IntPtr]::Zero -and [DateTime]::UtcNow -lt $deadline); if($window -eq [IntPtr]::Zero){throw 'Native confirmation not found'}; "+(beforeClick ? "[IO.File]::WriteAllText('"+signal.replace(/'/g,"''")+".ready','ready'); while(-not [IO.File]::Exists('"+signal.replace(/'/g,"''")+".go')){if([DateTime]::UtcNow -gt $deadline){throw 'Confirmation hook timeout'}; Start-Sleep -Milliseconds 50}; " : "")+"[Console]::WriteLine([ScodexRemoteDialog]::Click($window,'"+buttonText.replace(/'/g,"''")+"'))";const job=execFileAsync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,encoding:'utf8',timeout:20000});let hookError;if(beforeClick){try{await wait(async()=>{try{await fs.access(signal+'.ready');return true;}catch{return false;}},'Native confirmation ready',14000);await beforeClick();}catch(e){hookError=e;}finally{await fs.writeFile(signal+'.go','continue');}}const result=await job;if(hookError)throw hookError;return result.stdout.trim();}
async function selectFile(name,staged=false){await click('查看'+(staged?'已暂存':'未暂存')+'差异 '+name);await wait(()=>cdp.evaluate('Boolean(document.querySelector(".git-diff-content"))'),'Diff content');await wait(()=>cdp.evaluate('!document.querySelector(".git-diff-toolbar button").disabled'),'Diff ready');}
async function textButton(text,selector='.git-panel button'){await textClick(selector,text);}
async function project(id){await clickRow('[data-project-id='+json(id)+']');await wait(async()=>{const s=await state();if(s.activeProjectId!==id)return false;report.currentRoot=s.workspaceRoot;return true;},'Project selected');}
async function clickRow(sel){await wait(()=>cdp.evaluate('(()=>{const e=document.querySelector('+json(sel)+');if(!e)return false;e.click();return true})()'),'Row '+sel);}
async function rejected(expression,pattern){const v=await cdp.evaluate('(async()=>{try{await ('+expression+');return {ok:true}}catch(e){return {ok:false,message:e.message}}})()');assert.equal(v.ok,false);assert.match(v.message,pattern);return v.message;}
function reply(res,delta){res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: '+json({choices:[{delta}]})+'\n\n');res.end('data: '+json({choices:[{delta:{},finish_reason:delta.tool_calls?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');}
function model(body, res) {
  const index = body.messages.findLastIndex(message => message.role === 'user');
  const prompt = String(body.messages[index]?.content || '');
  const tools = body.messages.slice(index + 1).filter(message => message.role === 'tool');
  const request = { prompt, tools: tools.length };
  requests.push(request);
  if (prompt.includes('GIT-GUARD-STREAM')) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + json({ choices: [{ delta: { content: '进行中的任务。' } }] }) + '\n\n');
    stream = res;
    return;
  }
  if (prompt.includes('WORKTREE-TASK') || prompt.includes('WORKTREE-PROFILE-PROBE')) {
    const profileProbe = prompt.includes('WORKTREE-PROFILE-PROBE');
    if (!tools.length) {
      const target = profileProbe ? profileMarker : 'task-isolated.txt';
      const content = profileProbe ? 'blocked write' : '隔离任务真实写入';
      const command = "Set-Content -ErrorAction Stop -LiteralPath '" + target.replace(/'/g, "''") + "' -Value '" + content + "' -Encoding UTF8";
      reply(res, { tool_calls: [{ index: 0, id: 'call-' + crypto.randomUUID(), type: 'function',
        function: { name: 'run_command', arguments: json({ command, timeout_ms: 10_000 }) } }] });
      return;
    }
    const result = JSON.parse(tools.at(-1).content);
    request.result = { ok: result.ok === true, exitCode: result.exitCode ?? null };
  }
  reply(res, { content: '隔离项目任务已完成，文件已写入当前工作树。' });
}
async function setup(){await fs.mkdir(output,{recursive:true});if(process.env.SCODEX_GIT_FIXTURE){const old=JSON.parse(await fs.readFile(reportPath,'utf8'));assert.equal(old.fixtureDirectory,temporary);report={...old,status:'running'};delete report.error;delete report.failureUI;return;}
for(const dir of [profile,fakeRoot,repo,plain,unborn])await fs.mkdir(dir,{recursive:true});
for(const r of [repo,unborn]){await git(r,'init','-b','main');await git(r,'config','user.name','Fixture');await git(r,'config','user.email','fixture@example.invalid');}
await fs.writeFile(path.join(repo,'中文 文件.txt'),'原始中文内容\n');await git(repo,'add','--','中文 文件.txt');await git(repo,'commit','-m','initial');await fs.writeFile(path.join(repo,'中文 文件.txt'),'工作区中文改动\n');await fs.writeFile(path.join(repo,'保留.txt'),'未暂存原文\n');await fs.writeFile(path.join(unborn,'首次.txt'),'首次提交\n');
await fs.writeFile(path.join(fakeRoot,'codex-settings.json'),json({sandboxMode:'danger-full-access',approvalPolicy:'on-request',workspaceDependencies:false,availableReasoningEfforts:['low'],defaultReasoningEffort:'low'}));const now=new Date().toISOString();const projects=[{id:'git-project',name:'Git验收项目',path:repo},{id:'plain-project',name:'普通文件夹',path:plain},{id:'unborn-project',name:'首次提交项目',path:unborn}].map(p=>({...p,createdAt:now,updatedAt:now}));await fs.writeFile(path.join(profile,'settings.json'),json({workspaceRoot:repo,activeProjectId:'git-project',projects,preferences:{trayEnabled:false,browserPanelOpen:false,fontFamily:'Microsoft YaHei',fontSize:16,closeConfirmation:'never'}}));}
const preferenceProbe = 'PREFPROBE_';
const preferenceReply = '收到了本机测试请求。';
function capturePreferenceProbe(body, res) {
  const prompt = String(body.messages?.findLast(x => x.role === 'user')?.content || '');
  const marker = prompt.match(/PREFPROBE_\d+/)?.[0];
  const instructions = (body.messages || []).filter(x => x.role === 'system' || x.role === 'developer')
    .map(x => String(x.content)).join('\n\n');
  // Auxiliary requests can quote the same prompt; only the main task consumes Git settings.
  if (!marker || !instructions.startsWith('你是 Scodex 本地工作台的编程和办公助手。')) {
    return reply(res, { content:preferenceReply });
  }
  const guidance = instructions.match(/Git 任务偏好[^\n]*\n[^]*?(?=\n\n|$)/)?.[0] || '';
  requests.push({ marker, guidance });
  return reply(res, { content:preferenceReply });
}

async function verifyGitTaskPreferences() {
  const commitNote = '验收指令：提交标题使用命令式';
  const prNote = '验收指令：说明变更与验证';
  const evidence = [];
  await git(unborn, 'commit', '--allow-empty', '-m', '项目乙验收基线');
  const inputs = await Promise.all([repo, unborn].map(async dir => ({ dir, head:await git(dir,'rev-parse','HEAD'), status:await git(dir,'status','--porcelain') })));
  const persistedPrefs = async () => JSON.parse(await fs.readFile(path.join(profile,'settings.json'),'utf8')).preferences;
  const settings = async () => {
    await textClick('.app-menu-trigger','编辑'); await textClick('.app-menu-popover [role=menuitem] > span','设置');
    await textClick('.settings-category','Git');
    await wait(() => cdp.evaluate('Boolean(document.querySelector(".git-settings"))'), 'Git preferences ready');
  };
  const review = label => textClick('[aria-label="审查结果呈现方式"] button', label);
  async function verifySettingsUI(label) {
    await settings();
    await wait(() => cdp.evaluate(`document.querySelector('[aria-label="审查结果呈现方式"] button[aria-pressed="true"]')?.textContent === ${json(label)}
      && document.querySelector('[aria-label="提交指令"]')?.value === ${json(commitNote)}
      && document.querySelector('[aria-label="Pull Request 指令"]')?.value === ${json(prNote)}`), 'Restored Git settings in renderer');
  }
  async function probe(text, expected) {
    const marker = preferenceProbe + (evidence.length + 1);
    const prompt = text + ' ' + marker;
    const { activeProjectId } = await state();
    await click('新聊天');
    await insert('[aria-label="输入工作内容"]', prompt);
    await click('发送消息');
    const received = await wait(() => requests.find(x => x.marker === marker), 'Captured ' + marker);
    const written = await wait(async () => {
      const library = JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8'));
      return library.conversations.find(c => c.messages.some(m => m.role === 'user' && m.content === prompt)
        && c.messages.some(m => m.role === 'assistant' && m.content === preferenceReply && !m.pending));
    }, 'Saved reply for ' + marker);
    assert.equal(written.projectId, activeProjectId);
    assert.equal(received.guidance.includes('审查结果：在单独的审查报告中呈现'), expected.presentation === 'separate');
    assert.equal(received.guidance.includes('审查结果：尽量贴近对应代码位置呈现'), expected.presentation === 'inline');
    assert.equal(received.guidance.includes('提交指令：' + commitNote), Boolean(expected.commit));
    assert.equal(received.guidance.includes('Pull Request 指令：' + prNote), Boolean(expected.pr));
    if (!expected.presentation) assert.equal(received.guidance, '');
    evidence.push({ project:written.projectId, marker, replySaved:true, ...expected });
  }
  await settings(); await review('单独');
  await insert('[aria-label="提交指令"]', commitNote);
  await insert('[aria-label="Pull Request 指令"]', prNote);
  await wait(async () => {const p=await persistedPrefs();return p.gitReviewResultMode==='separate' && p.gitCommitInstructions===commitNote && p.gitPullRequestInstructions===prNote;}, 'Saved task preferences');
  await probe('请审查本次改动。', { presentation:'separate' });
  await probe('请给出提交标题建议。', { presentation:'separate', commit:true });

  await project('unborn-project'); await quit();
  const again = await launch(); assert.equal(again.activeProjectId,'unborn-project');
  assert.equal(again.preferences.gitReviewResultMode,'separate');
  assert.equal(again.preferences.gitCommitInstructions,commitNote); assert.equal(again.preferences.gitPullRequestInstructions,prNote);
  await verifySettingsUI('单独');
  await probe('请给出 Pull Request 标题和描述。', { presentation:'separate', pr:true });
  await settings(); await review('内联');
  await wait(async () => (await persistedPrefs()).gitReviewResultMode==='inline', 'Inline preference written');
  await quit(); const inline = await launch(); assert.equal(inline.preferences.gitReviewResultMode,'inline');
  await verifySettingsUI('内联');
  await probe('Please review the current changes.', { presentation:'inline' });
  await probe('请概括这段话的意思。', {});
  for (const {dir,head,status} of inputs) {
    assert.equal(await git(dir,'rev-parse','HEAD'),head); assert.equal(await git(dir,'status','--porcelain'),status);
  }
  return { evidence, isolatedProjects:2, restarts:2, settingsUIRestored:true, gitRepositoriesUnchanged:true };
}

async function verifyProtectedForcePush() {
  const entries = [];
  const forceText = '受保护的强制推送', switchLabel = '始终强制推送';
  const status = text => wait(() => cdp.evaluate(`document.querySelector('.git-notice')?.textContent.includes(${json(text)})`), text);
  const refusal = text => wait(() => cdp.evaluate(`document.querySelector('.git-alert[role=alert]')?.textContent.includes(${json(text)})`), text);
  const found = text => cdp.evaluate(`[...document.querySelectorAll('.git-remote-toolbar button')].some(b => b.textContent.trim() === ${json(text)})`);
  const savedForce = async () => JSON.parse(await fs.readFile(path.join(profile, 'settings.json'), 'utf8')).preferences.gitForcePush;
  const gitSettings = async () => {
    await textClick('.app-menu-trigger', '编辑');
    await textClick('.app-menu-popover [role=menuitem] > span', '设置');
    await textClick('.settings-category', 'Git');
    await wait(() => cdp.evaluate('Boolean(document.querySelector(".git-settings"))'), 'Git settings');
  };
  async function remoteFor(directory, label) {
    const bare = path.join(temporary, label + '-remote.git'), peer = path.join(temporary, label + '-peer');
    await git(directory, 'init', '--bare', '--initial-branch=main', bare);
    await git(directory, 'remote', 'add', 'origin', bare);
    await git(directory, 'push', '--set-upstream', 'origin', 'main');
    await git(directory, 'clone', '--', bare, peer);
    await git(peer, 'config', 'user.name', 'Fixture Peer');
    await git(peer, 'config', 'user.email', 'peer@example.invalid');
    return {
      directory, bare, head: () => git(bare, 'rev-parse', 'refs/heads/main'), local: () => git(directory, 'rev-parse', 'HEAD'),
      advance: async () => { await git(peer, 'commit', '--allow-empty', '-m', label + ' peer'); await git(peer, 'push'); return git(bare, 'rev-parse', 'refs/heads/main'); },
      diverge: async () => git(directory, 'commit', '--allow-empty', '-m', label + ' local'),
    };
  }
  await git(plain, 'init', '-b', 'main');
  await git(plain, 'config', 'user.name', 'Fixture'); await git(plain, 'config', 'user.email', 'fixture@example.invalid');
  await git(plain, 'commit', '--allow-empty', '-m', 'Project B baseline');
  const first = await remoteFor(repo, 'A'), second = await remoteFor(plain, 'B');
  const secondBase = await second.head();
  await first.diverge();
  await gitPage(); await wait(() => found('普通推送 Push'), 'Ordinary push available');
  assert.equal(await found(forceText), false);
  const s = await snapshot();
  await rejected('window.scodex.gitRemote('+json(repo)+','+json({ type:'force-push', token:s.token, confirmed:true })+')', /先在 Git 设置/);
  const normal = nativeDialog('确认推送'); await textButton('普通推送 Push'); await normal;
  await status('普通推送已完成'); assert.equal(await first.head(), await first.local());
  entries.push({ name:'开关默认关闭，主进程拒绝绕过，普通推送成功', remote:await first.head() });

  // Align the peer with the ordinary push before it creates a competing commit.
  await git(path.join(temporary, 'A-peer'), 'pull', '--ff-only');
  await first.advance(); await first.diverge();
  await gitSettings(); await click(switchLabel);
  await wait(async () => await savedForce() === true, 'Force preference on disk');
  await gitPage(); await textButton('获取远端更新'); await status('远端状态已刷新');
  assert.equal(await found(forceText), true);
  const beforeCancel = await first.head();
  const cancel = nativeDialog('取消', () => rejected('window.scodex.selectProject("plain-project")', /Git 写入正在进行/));
  await textButton(forceText); await cancel; await status('已取消推送');
  assert.equal(await first.head(), beforeCancel);
  entries.push({ name:'设置写盘，原生取消，确认期间项目切换被拒绝', remote:beforeCancel });

  await cdp.evaluate('window.scodex.saveAgentSettings({sandboxMode:"read-only",approvalPolicy:"never"})');
  await textButton(forceText); await refusal('权限策略拒绝'); assert.equal(await first.head(), beforeCancel);
  await cdp.evaluate('window.scodex.saveAgentSettings({sandboxMode:"danger-full-access",approvalPolicy:"on-request"})');
  entries.push({ name:'只读项目拒绝实际推送', remote:beforeCancel });

  let advanced;
  const stale = nativeDialog('确认强制推送', async () => { advanced = await first.advance(); });
  await textButton(forceText); await stale; await refusal('远端提交已变化');
  assert.notEqual(advanced, beforeCancel); assert.equal(await first.head(), advanced);
  entries.push({ name:'确认期间另一克隆推进远端后拒绝覆盖', reviewed:beforeCancel, retained:advanced });

  await textButton('获取远端更新'); await status('远端状态已刷新');
  const accept = nativeDialog('确认强制推送'); await textButton(forceText); await accept;
  await status('受保护的强制推送已完成');
  const firstResult = await first.head();
  assert.equal(firstResult, await first.local()); assert.equal(await second.head(), secondBase);
  entries.push({ name:'重新获取与确认后只写入项目甲的远端', remote:firstResult, otherProject:secondBase });

  await project('plain-project');
  await quit(); const restarted = await launch();
  assert.equal(restarted.activeProjectId, 'plain-project'); assert.equal(restarted.preferences.gitForcePush, true);
  await gitSettings(); assert.equal(await cdp.evaluate(`document.querySelector('[aria-label="${switchLabel}"]')?.getAttribute('aria-checked')`), 'true');
  await second.advance(); await second.diverge();
  await gitPage(); await textButton('获取远端更新'); await status('远端状态已刷新');
  const acceptSecond = nativeDialog('确认强制推送'); await textButton(forceText); await acceptSecond;
  await status('受保护的强制推送已完成');
  assert.equal(await second.head(), await second.local()); assert.equal(await first.head(), firstResult);
  entries.push({ name:'重启恢复开关，项目乙实际推送，项目甲远端不变', remote:await second.head(), otherProject:firstResult });

  await gitSettings(); await click(switchLabel);
  await wait(async () => await savedForce() === false, 'Force preference off on disk');
  await quit(); const disabled = await launch();
  assert.equal(disabled.preferences.gitForcePush, false);
  await gitPage(); await wait(() => found('普通推送 Push'), 'Ordinary push remains');
  assert.equal(await found(forceText), false);
  entries.push({ name:'关闭后再次重启，强制推送消失，普通推送入口仍在' });
  return { entries, isolatedProjects:2, gitVersion:await git(repo, '--version'), modelRequests:requests.length };
}
(async()=>{try{await setup();report.executable=executable;report.executableSha256=crypto.createHash('sha256').update(await fs.readFile(executable)).digest('hex');await fs.writeFile(reportPath,json(report,null,2));
if (only === 'protected-force-push') {
  report.limitations = ['Windows packaged Electron, actual Git and native confirmation dialogs; CDP drives the renderer. Both remotes are independent local bare repositories. No public Git server or model connection.'];
  const initial = await launch(); assert.equal(initial.version, version);
  report.currentRoot = initial.workspaceRoot;
  await check('protected-force-push', verifyProtectedForcePush);
  report.status = 'passed';
  return;
}
server=http.createServer(async(req,res)=>{let text='';for await(const b of req)text+=b;try{(only==='git-task-preferences'?capturePreferenceProbe:model)(JSON.parse(text),res);}catch{res.writeHead(500);res.end();}});await new Promise(r=>server.listen(0,'127.0.0.1',r));const endpoint='http://127.0.0.1:'+server.address().port+'/v1';const initial=await launch();assert.equal(initial.version,version);report.currentRoot=initial.workspaceRoot;await cdp.command('Page.bringToFront');await cdp.evaluate('window.scodex.saveModelConnection({name:"Git隔离验收",baseUrl:'+json(endpoint)+',model:"fixture-git",models:["fixture-git"],toolProtocol:"native",apiKey:"isolated-git-fixture"}).then(()=>location.reload())');await wait(()=>cdp.evaluate('Boolean(document.querySelector("[aria-label=输入工作内容]"))'),'Reload');
if (only === 'git-task-preferences') {
  report.limitations = ['Actual packaged Windows app and renderer; requests captured by a local synthetic model endpoint. No external model quality, credentials or Git writes tested.'];
  await check('git-task-preferences', verifyGitTaskPreferences);
  report.status = 'passed';
  return;
}
await check('diff-stage-unstage-local-commit',async()=>{await project('git-project');await gitPage();await selectFile('中文 文件.txt');assert.match(await cdp.evaluate('document.querySelector(".git-diff-content").innerText'),/工作区中文改动/);await textButton('暂存此文件');await wait(async()=>(await snapshot()).files.some(f=>f.path==='中文 文件.txt'&&f.staged),'Staged');await selectFile('中文 文件.txt',true);await textButton('取消暂存');await wait(async()=>(await snapshot()).files.every(f=>!f.staged),'Unstaged');assert.equal(await fs.readFile(path.join(repo,'中文 文件.txt'),'utf8'),'工作区中文改动\n');await selectFile('中文 文件.txt');await textButton('暂存此文件');await wait(()=>cdp.evaluate('[...document.querySelectorAll(".git-file-group")][0].innerText.includes("中文 文件.txt")'),'Staged UI');await insert('[aria-label="Git 提交说明"]','界面中文提交');await textButton('提交已暂存的更改');await wait(async()=>await git(repo,'show','HEAD:中文 文件.txt')==='工作区中文改动','Committed file');assert.equal(await git(repo,'log','-1','--format=%s'),'界面中文提交');assert.equal((await snapshot()).files.find(f=>f.path==='保留.txt').untracked,true);return {onlyStagedCommitted:true,head:await git(repo,'rev-parse','HEAD'),unstagedPreserved:true};});
await check('external-content-and-index-stale-protection',async()=>{await git(repo,'restore','--staged','--','中文 文件.txt');await fs.writeFile(path.join(repo,'保留.txt'),'本轮暂存前检查内容\n');await gitPage();await selectFile('保留.txt');await fs.writeFile(path.join(repo,'保留.txt'),'外部改动后的内容\n');await textButton('暂存此文件');await wait(()=>cdp.evaluate('document.querySelector(".git-alert")?.innerText.includes("内容在查看后已变化")'),'Content stale rejection');assert.equal((await snapshot()).files.find(f=>f.path==='保留.txt').untracked,true);await textButton('刷新仓库');await selectFile('保留.txt');await fs.writeFile(path.join(repo,'中文 文件.txt'),'另外暂存的内容\n');await git(repo,'add','--','中文 文件.txt');await textButton('暂存此文件');await wait(()=>cdp.evaluate('document.querySelector(".git-alert")?.innerText.includes("仓库状态已变化")'),'Index stale rejection');assert.equal(await git(repo,'diff','--cached','--name-only'),'中文 文件.txt');await git(repo,'restore','--staged','--','中文 文件.txt');await textButton('刷新仓库');return {staleContentRefused:true,staleIndexRefused:true,otherIndexKept:true};});
await check('new-branch-preserves-working-files',async()=>{await gitPage();await textButton('新建分支');await insert('[aria-label="新分支名称"]','scodex/ui-feature');await textButton('创建并切换');await wait(async()=>(await snapshot()).branch==='scodex/ui-feature','Created branch');assert.equal(await fs.readFile(path.join(repo,'中文 文件.txt'),'utf8'),'另外暂存的内容\n');return {branch:await git(repo,'branch','--show-current'),uncommittedKept:true};});
await check('confirmed-discard-and-soft-mixed-hard-reset',async()=>{
  await gitPage();
  const latest=await git(repo,'rev-parse','HEAD'), first=await git(repo,'rev-parse','HEAD~1');
  await selectFile('中文 文件.txt');
  const cancelDiscard=nativeDialog('取消'); await textButton('丢弃此文件','.git-diff-toolbar button'); assert.match(await cancelDiscard,/取消/);
  assert.equal(await fs.readFile(path.join(repo,'中文 文件.txt'),'utf8'),'另外暂存的内容\n');
  const confirmDiscard=nativeDialog('确认丢弃'); await textButton('丢弃此文件','.git-diff-toolbar button'); assert.match(await confirmDiscard,/确认丢弃/);
  await wait(async()=>(await fs.readFile(path.join(repo,'中文 文件.txt'),'utf8')).replace(/\r\n/g,'\n')==='工作区中文改动\n','Tracked file restored');
  await fs.writeFile(path.join(repo,'discard-me.txt'),'仅此文件删除\n'); await textButton('刷新仓库'); await selectFile('discard-me.txt');
  const confirmUntracked=nativeDialog('确认丢弃'); await textButton('丢弃此文件','.git-diff-toolbar button'); assert.match(await confirmUntracked,/确认丢弃/);
  await wait(async()=>{try{await fs.lstat(path.join(repo,'discard-me.txt'));return false;}catch(e){return e.code==='ENOENT';}},'One untracked file removed');
  await insert('[aria-label="Git 重置目标提交"]',first);
  await cdp.evaluate('(()=>{const e=document.querySelector("[aria-label=\\"Git 重置模式\\"]");e.value="soft";e.dispatchEvent(new Event("change",{bubbles:true}))})()');
  const cancelReset=nativeDialog('取消'); await textButton('重置分支','.git-reset-form button'); assert.match(await cancelReset,/取消/); assert.equal(await git(repo,'rev-parse','HEAD'),latest);
  const softConfirm=nativeDialog('确认重置'); await textButton('重置分支','.git-reset-form button'); assert.match(await softConfirm,/确认重置/);
  await wait(async()=>await git(repo,'rev-parse','HEAD')===first,'Soft reset target');
  assert.equal((await fs.readFile(path.join(repo,'中文 文件.txt'),'utf8')).replace(/\r\n/g,'\n'),'工作区中文改动\n'); assert.equal((await snapshot()).files.find(file=>file.path==='中文 文件.txt').staged,true);
  await insert('[aria-label="Git 重置目标提交"]',latest);
  await cdp.evaluate('(()=>{const e=document.querySelector("[aria-label=\\"Git 重置模式\\"]");e.value="mixed";e.dispatchEvent(new Event("change",{bubbles:true}))})()');
  const mixedConfirm=nativeDialog('确认重置'); await textButton('重置分支','.git-reset-form button'); assert.match(await mixedConfirm,/确认重置/);
  await wait(async()=>await git(repo,'rev-parse','HEAD')===latest,'Mixed reset target'); assert.equal((await snapshot()).files.some(file=>file.path==='中文 文件.txt'),false);
  await fs.writeFile(path.join(repo,'中文 文件.txt'),'Hard reset should discard\n'); await textButton('刷新仓库');
  await cdp.evaluate('(()=>{const e=document.querySelector("[aria-label=\\"Git 重置模式\\"]");e.value="hard";e.dispatchEvent(new Event("change",{bubbles:true}))})()');
  const hardConfirm=nativeDialog('确认重置'); await textButton('重置分支','.git-reset-form button'); assert.match(await hardConfirm,/确认重置/);
  await wait(async()=>(await fs.readFile(path.join(repo,'中文 文件.txt'),'utf8')).replace(/\r\n/g,'\n')==='工作区中文改动\n','Hard reset restored tracked file');
  assert.equal(await git(repo,'rev-parse','HEAD'),latest); assert.equal(await fs.readFile(path.join(repo,'保留.txt'),'utf8'),'外部改动后的内容\n');
  return {discardCancelLeavesFile:true,trackedFileRestored:true,untrackedSingleFileRemoved:true,resetCancelLeavesHead:true,softMovesOnlyHead:true,mixedResetsIndexOnly:true,hardRestoresTrackedFiles:true,untrackedFilePreserved:true,branch:await git(repo,'branch','--show-current')};
});
await check('confirmation-lock-and-stale-hard-reset',async()=>{
  await gitPage(); const head=await git(repo,'rev-parse','HEAD');
  await fs.writeFile(path.join(repo,'中文 文件.txt'),'确认前的工作文件\n'); await textButton('刷新仓库');
  await insert('[aria-label="Git 重置目标提交"]','HEAD');
  await cdp.evaluate('(()=>{const e=document.querySelector("[aria-label=\\"Git 重置模式\\"]");e.value="hard";e.dispatchEvent(new Event("change",{bubbles:true}))})()');
  const confirmation=nativeDialog('确认重置',async()=>{
    await rejected('window.scodex.selectProject("plain-project")',/Git 写入正在进行/);
    await rejected('window.scodex.saveAgentSettings({sandboxMode:"read-only",approvalPolicy:"never"})',/Git 写入正在进行/);
    const snap=await snapshot(); await rejected('window.scodex.gitMutate('+json(repo)+','+json({type:'reset',mode:'hard',target:'HEAD',token:snap.token,confirmed:true})+')',/Git 操作正在进行/);
    await cdp.evaluate('window.scodex.quitApp()'); assert.equal(child.exitCode,null);
    await fs.writeFile(path.join(repo,'中文 文件.txt'),'确认期间的外部内容\n');
  });
  await textButton('重置分支','.git-reset-form button'); await confirmation;
  await wait(()=>cdp.evaluate('document.querySelector(".git-alert")?.innerText.includes("确认期间已变化")'),'Stale hard reset refused');
  assert.equal(await git(repo,'rev-parse','HEAD'),head); assert.equal(await fs.readFile(path.join(repo,'中文 文件.txt'),'utf8'),'确认期间的外部内容\n');
  assert.equal((await state()).activeProjectId,'git-project'); await textButton('刷新仓库');
  const restore=nativeDialog('确认重置'); await textButton('重置分支','.git-reset-form button'); await restore;
  await wait(async()=>(await fs.readFile(path.join(repo,'中文 文件.txt'),'utf8')).replace(/\r\n/g,'\n')==='工作区中文改动\n','Hard reset after re-review');
  return {projectAndQuitGuardDuringConfirmation:true,concurrentGitRefused:true,sameStatusExternalContentKept:true,headKeptOnRefusal:true,reviewedRetryPassed:true};
});
await check('discard-reset-restart-layout',async()=>{
  await saved(); await quit(); const restarted=await launch(); assert.equal(restarted.version,version); assert.equal(restarted.activeProjectId,'git-project'); await gitPage();
  const sizes=[];for(const size of [{width:1064,height:660},{width:1440,height:900}]){
    await cdp.command('Emulation.setDeviceMetricsOverride',{...size,deviceScaleFactor:1,mobile:false}); await cdp.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
    await cdp.evaluate('document.querySelector(".git-reset-form").scrollIntoView({block:"center"})');
    const m=await cdp.evaluate('(()=>{const e=document.querySelector(".git-reset-form"),s=getComputedStyle(e),r=e.getBoundingClientRect();return {width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth,left:r.left,right:r.right,top:r.top,bottom:r.bottom,font:s.fontFamily,size:s.fontSize}})()');
    assert.ok(m.scrollWidth<=size.width);assert.ok(m.left>=0&&m.right<=size.width&&m.top>=0&&m.bottom<=size.height);assert.match(m.font,/Microsoft YaHei/);assert.equal(m.size,'16px');sizes.push(m);
  }
  const shot=await cdp.command('Page.captureScreenshot',{format:'png'});const screenshot=path.join(output,'discard-reset.png');await fs.writeFile(screenshot,Buffer.from(shot.data,'base64'));
  return {restartPreservesProject:true,version:restarted.version,sizes,screenshot};
});
await check('readonly-unsaved-and-running-guards',async()=>{await gitPage();let s=await snapshot(),d=await cdp.evaluate('window.scodex.gitDiff('+json(repo)+',{path:"保留.txt",token:'+json(s.token)+'})');await cdp.evaluate('window.scodex.saveAgentSettings({sandboxMode:"read-only",approvalPolicy:"never"})');await rejected('window.scodex.gitMutate('+json(repo)+','+json({type:'stage',path:'保留.txt',token:s.token,contentToken:d.contentToken})+')',/权限策略拒绝/);await cdp.evaluate('window.scodex.saveAgentSettings({sandboxMode:"danger-full-access",approvalPolicy:"on-request"})');await key('p',2);await wait(()=>cdp.evaluate('Boolean(document.querySelector(".file-tree"))'),'Files page');await clickRow('.file-tree-item[title="中文 文件.txt"]');await wait(()=>cdp.evaluate('Boolean(document.querySelector(".cm-content"))'),'Editor');await cdp.evaluate('document.querySelector(".cm-content").focus()');await key('End',2);await cdp.command('Input.insertText',{text:'编辑器未保存'});await wait(()=>cdp.evaluate('Boolean(document.querySelector(".dirty-dot"))'),'Unsaved editor');await gitPage();await rejected('window.scodex.gitMutate('+json(repo)+','+json({type:'stage',path:'保留.txt',token:s.token,contentToken:d.contentToken})+')',/保存未保存编辑/);await key('p',2);await key('s',2);await wait(()=>cdp.evaluate('!document.querySelector(".dirty-dot")'),'Saved editor');await click('主页');await insert('[aria-label="输入工作内容"]','GIT-GUARD-STREAM');await click('发送消息');await wait(()=>Promise.resolve(Boolean(stream)),'Running fixture response');await gitPage();assert.match(await cdp.evaluate('document.querySelector(".git-alert")?.innerText'),/停止运行中的任务/);s=await snapshot();d=await cdp.evaluate('window.scodex.gitDiff('+json(repo)+',{path:"保留.txt",token:'+json(s.token)+'})');await rejected('window.scodex.gitMutate('+json(repo)+','+json({type:'stage',path:'保留.txt',token:s.token,contentToken:d.contentToken})+')',/停止此项目的任务/);await click('主页');await click('停止生成');await wait(()=>cdp.evaluate('!document.querySelector("[aria-label=停止生成]")'),'Stopped');return {readOnly:true,actualEditorDirty:true,actualRunningRequest:true};});
await check('write-lifecycle-project-and-exit-guards',async()=>{await gitPage();const s=await snapshot(),d=await cdp.evaluate('window.scodex.gitDiff('+json(repo)+',{path:"保留.txt",token:'+json(s.token)+'})');const payload={type:'stage',path:'保留.txt',token:s.token,contentToken:d.contentToken};const outcome=await cdp.evaluate('(async()=>{window.__pendingGit=window.scodex.gitMutate('+json(repo)+','+json(payload)+').then(v=>({ok:true,value:v}),e=>({ok:false,error:e.message}));const values=await Promise.all([window.scodex.selectProject("plain-project").then(()=>({ok:true}),e=>({ok:false,error:e.message})),window.scodex.quitApp()]);return values;})()');assert.equal(outcome[0].ok,false);assert.match(outcome[0].error,/Git 写入正在进行/);const completed=await cdp.evaluate('window.__pendingGit');assert.equal(completed.ok,true);assert.equal(child.exitCode,null);assert.equal((await state()).activeProjectId,'git-project');await cdp.evaluate('window.scodex.gitMutate('+json(repo)+','+json({type:'unstage',path:'保留.txt',token:completed.value.state.token,contentToken:d.contentToken})+')');return {switchRefusedDuringWrite:true,quitRefusedDuringWrite:true,writeCompleted:true,workingFileKept:true};});
await check('managed-worktree-project-and-model-task', async () => {
  await project('git-project');
  await gitPage();
  let tree = report.tree;
  if (tree) {
    const list = await cdp.evaluate('window.scodex.listWorktrees()');
    tree = list.trees.find(item => item.id === tree.id && !item.error);
    assert.ok(tree);
  } else {
    await textButton('创建隔离工作树');
    tree = await wait(async () => (await cdp.evaluate('window.scodex.listWorktrees()')).trees[0], 'Worktree created', 45_000);
  }
  assert.equal(tree.rootDirectory, await fs.realpath(profile + '-worktrees'));
  report.tree = tree;
  await textButton('作为项目打开');
  await wait(async () => {
    const app = await state();
    if (path.relative(tree.path, app.workspaceRoot) !== '') return false;
    report.currentRoot = app.workspaceRoot;
    report.worktreeProjectId = app.activeProjectId;
    return true;
  }, 'Worktree project');
  const checkout = await fs.readFile(path.join(tree.path, '中文 文件.txt'), 'utf8');
  assert.equal(checkout.trimEnd(), await git(repo, 'show', tree.head + ':中文 文件.txt'));
  await assert.rejects(fs.access(path.join(tree.path, '保留.txt')));
  await rejected('window.scodex.removeWorktree(' + json(tree.id) + ')', /当前正在使用/);

  // The user's Git UI creates the tree under the fixture's existing policy. Run the model under the normal workbench sandbox.
  const normal = await cdp.evaluate('window.scodex.saveAgentSettings({sandboxMode:"workspace-write",approvalPolicy:"on-request",networkAccess:false,allowLocalBinding:false,workspaceDependencies:true})');
  assert.equal(normal.permissionPolicy.sandboxMode, 'workspace-write');
  assert.equal(normal.permissionPolicy.approvalPolicy, 'on-request');
  const launchTask = async (marker, input) => {
    const firstRequest = requests.length;
    await insert('[aria-label="输入工作内容"]', marker + ' ' + input);
    await click('发送消息');
    const request = await wait(() => requests.slice(firstRequest).find(item => item.prompt.includes(marker) && item.result), 'Tool returned ' + marker, 45_000);
    await wait(() => cdp.evaluate('!document.querySelector("[aria-label=停止生成]")'), 'Task done');
    return request.result;
  };

  const command = await launchTask('WORKTREE-TASK', '在当前工作树创建隔离文件');
  assert.deepEqual(command, { ok: true, exitCode: 0 });
  assert.match(await fs.readFile(path.join(tree.path, 'task-isolated.txt'), 'utf8'), /隔离任务真实写入/);
  await assert.rejects(fs.access(path.join(repo, 'task-isolated.txt')));
  await fs.writeFile(profileMarker, 'profile preserved', { flag: 'wx' });
  const boundary = await launchTask('WORKTREE-PROFILE-PROBE', '验证应用资料目录的测试文件保持原样');
  assert.equal(boundary.ok, false);
  assert.equal(await fs.readFile(profileMarker, 'utf8'), 'profile preserved');

  // The manual preview uses loopback access independently of the model command.
  await cdp.evaluate('window.scodex.saveAgentSettings({allowLocalBinding:true})');
  const devPort = await freePort(), devUrl = 'http://127.0.0.1:' + devPort + '/';
  await fs.writeFile(path.join(tree.path, 'preview-fixture.cjs'),
    "require('node:http').createServer((req,res)=>res.end('隔离服务已就绪')).listen(" + devPort + ",'127.0.0.1');");
  const service = await cdp.evaluate('window.scodex.startDevService(' + json({ name: '隔离项目预览', command: 'node preview-fixture.cjs', previewUrl: devUrl }) + ',' + json(tree.path) + ')');
  await wait(async () => {
    try { return (await fetch(devUrl).then(response => response.text())).includes('隔离服务已就绪'); } catch { return false; }
  }, 'Actual worktree development service');
  await cdp.evaluate('window.scodex.stopDevService(' + json(service.id) + ')');
  await wait(async () => { try { await fetch(devUrl); return false; } catch { return true; } }, 'Development service stopped');
  return { tree: tree.path, worktreeProjectId: report.worktreeProjectId, detachedHead: true, originalUnchanged: true,
    workspaceSandbox: normal.permissionPolicy.sandboxMode, commandExitCode: command.exitCode, profileWriteDenied: true,
    realDevelopmentService: true, currentDeletionRefused: true };
});
await check('nonrepo-unborn-and-storage-entry',async()=>{await project('plain-project');await gitPage();assert.match(await cdp.evaluate('document.querySelector(".git-unavailable").innerText'),/不是 Git 仓库/);await project('unborn-project');await gitPage();if(!(await snapshot()).head){await selectFile('首次.txt');await textButton('暂存此文件');await wait(async()=>(await snapshot()).files[0].staged,'Unborn stage');await insert('[aria-label="Git 提交说明"]','首次界面提交');await textButton('提交已暂存的更改');await wait(async()=>Boolean((await snapshot()).head),'First commit');}assert.equal(await git(unborn,'show','-s','--format=%s','HEAD'),'首次界面提交');await project(report.worktreeProjectId);await key(',',2);await textClick('.settings-category-list button','存储空间');await wait(()=>cdp.evaluate('Boolean(document.querySelector(".storage-management"))'),'Storage page');await cdp.evaluate('(()=>{const row=[...document.querySelectorAll(".storage-management > *")].find(e=>e.innerText.includes("管理工作树"));row.querySelector("button").click()})()');await wait(()=>cdp.evaluate('Boolean(document.querySelector(".storage-list .storage-record"))'),'Storage worktree entry');assert.equal(await cdp.evaluate('[...document.querySelectorAll(".storage-record button")].find(e=>e.textContent.trim()==="作为项目打开").disabled'),true);return {nonRepoClear:true,unbornFirstCommit:true,storageOpenEntry:true,currentDisabled:true};});
await check('restart-layout-and-final-entry',async()=>{const before=await saved();await quit();const after=await launch();assert.equal(after.version,version);assert.equal(after.activeProjectId,report.worktreeProjectId);assert.ok(after.library.conversations.some(c=>c.projectId===report.worktreeProjectId&&c.messages.some(m=>m.content.includes('隔离项目任务已完成'))));report.currentRoot=after.workspaceRoot;await gitPage();const sizes=[];for(const size of [{width:1080,height:700},{width:1440,height:900}]){await cdp.command('Emulation.setDeviceMetricsOverride',{...size,deviceScaleFactor:1,mobile:false});await wait(()=>cdp.evaluate('innerWidth==='+size.width),'Viewport ready');await cdp.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');const m=await cdp.evaluate('(()=>{const e=document.querySelector(".git-panel"),s=getComputedStyle(e),r=e.getBoundingClientRect();return {width:innerWidth,height:innerHeight,font:s.fontFamily,size:s.fontSize,scrollWidth:document.documentElement.scrollWidth,right:r.right}})()');assert.ok(m.scrollWidth<=size.width);assert.ok(m.right<=size.width);assert.match(m.font,/Microsoft YaHei/);assert.equal(m.size,'16px');sizes.push(m);}await selectFile('task-isolated.txt');await cdp.command('Page.bringToFront');const shot=await cdp.command('Page.captureScreenshot',{format:'png'});await fs.writeFile(path.join(output,'source-control.png'),Buffer.from(shot.data,'base64'));return {version:after.version,sizes,historyPersisted:true,projectPersisted:true,beforeChats:before.library.conversations.length,afterChats:after.library.conversations.length,entry:executable,screenshot:path.join(output,'source-control.png')};});
await check('remote-sync-fetch-fast-forward-confirmed-push',async()=>{
  await project('git-project');
  await git(repo,'add','-A'); await git(repo,'commit','-m','远端同步基线');
  const branch=await git(repo,'branch','--show-current'),bare=path.join(temporary,'origin.git'),peer=path.join(temporary,'peer');
  await execFileAsync('git',['init','--bare','--initial-branch='+branch,bare],{windowsHide:true});
  await git(repo,'remote','add','origin',bare); await git(repo,'push','--set-upstream','origin','HEAD');
  await execFileAsync('git',['clone','--branch',branch,'--',bare,peer],{windowsHide:true});
  await git(peer,'config','user.name','Peer'); await git(peer,'config','user.email','peer@example.invalid');
  await fs.writeFile(path.join(peer,'peer-update.txt'),'远端更新\n'); await git(peer,'add','--','peer-update.txt'); await git(peer,'commit','-m','远端更新'); await git(peer,'push');
  await gitPage();
  assert.ok((await cdp.evaluate('document.querySelector(".git-remote-sync").innerText')).includes('跟踪 origin/'+branch));
  await git(repo,'remote','set-url','origin','https://user:ui-secret@127.0.0.1:1/private.git'); await textButton('刷新仓库');
  await textButton('获取远端更新','.git-remote-toolbar button');
  await wait(()=>cdp.evaluate('document.querySelector(".git-alert")?.innerText.includes("详细输出已隐藏")'),'Credential-safe remote failure');
  const safeError=await cdp.evaluate('document.querySelector(".git-alert").innerText'); assert.doesNotMatch(safeError,/ui-secret|user:|127\.0\.0\.1/);
  await git(repo,'remote','set-url','origin',bare); await textButton('刷新仓库');
  await textButton('获取远端更新','.git-remote-toolbar button');
  await wait(()=>cdp.evaluate('document.querySelector(".git-remote-status")?.innerText.includes("远端领先 1 个提交")'),'Fetched tracking status');
  assert.equal((await snapshot()).files.length,0);
  await textButton('快进拉取 Pull','.git-remote-toolbar button');
  await wait(async()=>{try{return (await fs.readFile(path.join(repo,'peer-update.txt'),'utf8')).includes('远端更新');}catch{return false;}},'Fast-forward Pull');
  assert.equal((await snapshot()).upstream.behind,0);
  await fs.writeFile(path.join(repo,'local-push.txt'),'本地推送\n'); await git(repo,'add','--','local-push.txt'); await git(repo,'commit','-m','本地推送'); await textButton('刷新仓库');
  const beforePush=await git(bare,'rev-parse','refs/heads/'+branch);
  const cancel=nativeDialog('取消'); await textButton('普通推送 Push','.git-remote-toolbar button'); const cancelButtons=await cancel;
  assert.match(cancelButtons,/取消/); assert.equal(await git(bare,'rev-parse','refs/heads/'+branch),beforePush);
  const confirm=nativeDialog('确认推送'); await textButton('普通推送 Push','.git-remote-toolbar button'); const confirmButtons=await confirm;
  assert.match(confirmButtons,/确认推送/);
  await wait(async()=>await git(bare,'rev-parse','refs/heads/'+branch)===await git(repo,'rev-parse','HEAD'),'Ordinary push reaches bare remote');
  await wait(async()=>{const s=await snapshot();return s.upstream.ahead===0&&s.upstream.behind===0;},'Push refreshes remote tracking status');
  const sizes=[];
  for(const size of [{width:1080,height:700},{width:1440,height:900}]){await cdp.command('Emulation.setDeviceMetricsOverride',{...size,deviceScaleFactor:1,mobile:false});await wait(()=>cdp.evaluate('innerWidth==='+size.width),'Remote panel viewport');await cdp.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');const m=await cdp.evaluate('(()=>{const e=document.querySelector(".git-panel"),s=getComputedStyle(e);return {width:innerWidth,scrollWidth:document.documentElement.scrollWidth,font:s.fontFamily,size:s.fontSize,statusSize:getComputedStyle(document.querySelector(".git-remote-status")).fontSize}})()');assert.ok(m.scrollWidth<=size.width);assert.match(m.font,/Microsoft YaHei/);assert.equal(m.size,'16px');assert.equal(m.statusSize,'14px');sizes.push(m);}
  const shot=await cdp.command('Page.captureScreenshot',{format:'png'});const screenshot=path.join(output,'remote-sync.png');await fs.writeFile(screenshot,Buffer.from(shot.data,'base64'));
  return {remoteNamesOnly:true,tracking:{remote:'origin',branch},fetchBehind:1,fastForward:true,credentialErrorRedacted:true,pushCancelLeavesRemoteUnchanged:true,ordinaryPush:true,pushStatusAhead:0,pushStatusBehind:0,sizes,screenshot,bareRemote:bare};
});
report.status='passed';
}catch(e){report.status='failed';report.error=e.stack;console.error(e.stack);if(cdp)try{report.failureUI=await cdp.evaluate('({body:document.body.innerText.slice(-5000),alert:document.querySelector(".git-alert")?.innerText})');}catch{}await fs.writeFile(path.join(output,'source-control-ui-failure-'+Date.now()+'.json'),json(report,null,2));process.exitCode=1;
}finally{if(stream&&!stream.destroyed)stream.end('data: [DONE]\n\n');try{if(child?.exitCode===null&&cdp){await wait(()=>cdp.evaluate('document.querySelectorAll(".chat-run-row").length===0'),'Owned requests ended',15000);await quit();}}catch(e){report.cleanupError=e.message;process.exitCode=1;}for(const ws of sockets)ws.close();if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}report.exitCode=child?.exitCode;report.requests=requests;await fs.writeFile(reportPath,json(report,null,2));console.log(json({status:report.status,checks:report.checks.length,fixtureDirectory:temporary,report:reportPath}));}})();
