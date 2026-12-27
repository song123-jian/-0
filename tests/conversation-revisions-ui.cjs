const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),net=require('node:net'),http=require('node:http'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {historyHash}=require('../electron/context-compaction.cjs');
const root=path.resolve(__dirname,'..'),output=path.resolve(process.env.SCODEX_REVISION_REPORT_DIR||path.join(root, 'release-codex', 'chat-turns-' + crypto.randomUUID())),reportPath=path.join(output,'revision-ui-verification.json');
const source=process.env.SCODEX_REVISION_SOURCE==='1';
const scope=process.env.SCODEX_REVISION_SCOPE || 'all';
assert.ok(['all','legacy-checkpoint'].includes(scope), 'Unknown revision verification scope');
const executable=process.env.SCODEX_REVISION_EXE||(source?require('electron'):path.resolve(root, '../../../App/Scodex工作台.exe'));
const temporary=path.join(output,'runtime-fixture-'+crypto.randomUUID()),profile=path.join(temporary,'profile'),fakeRoot=path.join(temporary,'scodex'),repo=path.join(temporary,'project');
const version=require('../package.json').version;
const json=JSON.stringify,sockets=new Set(),requests=[];
const legacySummary='REVISION_CHECKPOINT_37 · 已保留前缀中的用户要求。';
let child,cdp,socket,port,server,stream;
let report={status:'running',version,executable,entry:source?'source Electron':'packaged EXE',fixtureDirectory:temporary,checks:[],limitations:['Actual renderer, IPC, native child window, local history and PowerShell. External model replies use a loopback fixture.']};
const wait=async(fn,label,timeout=25000)=>{const end=Date.now()+timeout;let last;while(Date.now()<end){try{const v=await fn();if(v)return v;}catch(e){last=e;}await new Promise(r=>setTimeout(r,100));}throw Error(label+(last?': '+last.message:''));};
function connect(ws){let id=0;const pending=new Map();ws.addEventListener('message',({data})=>{const m=JSON.parse(data),p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);});return {command(method,params={}){return new Promise((resolve,reject)=>{const n=++id,timer=setTimeout(()=>{pending.delete(n);reject(Error('CDP timeout '+method));},25000);pending.set(n,{resolve,reject,timer});ws.send(json({id:n,method,params}));});},async evaluate(expression){const r=await this.command('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value;}};}
async function freePort(){const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function attach(target){const ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true});});sockets.add(ws);return {socket:ws,page:connect(ws),target};}
async function targets(){return fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json());}
async function launch(){port=await freePort();child=spawn(executable,[...(source?[root]:[]),'--remote-debugging-port='+port,'--user-data-dir='+profile,'--scodex-profile='+profile,'--scodex-home='+fakeRoot,'--disable-gpu','--no-proxy-server'],{cwd:output,windowsHide:true,stdio:['ignore','ignore','pipe'],env:{...process.env,SCODEX_HOME:fakeRoot,SCODEX_REFERENCE_HOME:path.join(temporary,'reference'),SCODEX_REFERENCE_AGENTS_HOME:path.join(temporary,'agents'),APPDATA:path.join(temporary,'appdata'),LOCALAPPDATA:path.join(temporary,'localappdata')}});let err='';child.stderr.on('data',s=>{err=(err+s).slice(-4000);});const target=await wait(async()=>{if(child.exitCode!==null)throw Error('EXE exit '+child.exitCode+' '+err);return (await targets()).find(t=>t.type==='page'&&t.url.startsWith(source?'http://127.0.0.1:4178':'file:')&&!t.url.includes('workspaceWindow='));},'Actual EXE startup',45000);const a=await attach(target);socket=a.socket;cdp=a.page;await wait(()=>cdp.evaluate('Boolean(window.scodex&&document.querySelector("[aria-label=输入工作内容]"))'),'Main renderer');return state();}
const state=()=>cdp.evaluate('window.scodex.getAppState()');
async function saved(){await wait(()=>cdp.evaluate('!document.querySelector(".history-save-state")'),'History saved');return state();}
async function persisted(id,fn=()=>true){return wait(async()=>{const s=await state(),c=s.library.conversations.find(c=>c.id===id);return c&&fn(c)&&c;},'Persisted '+id);}
async function click(label,page=cdp){await wait(()=>page.evaluate('(()=>{const e=document.querySelector(\'[aria-label='+json(label)+']\');if(!e||e.disabled)return false;e.click();return true})()'),'Button '+label);}
async function textClick(selector,text,page=cdp){await wait(()=>page.evaluate('(()=>{const e=[...document.querySelectorAll('+json(selector)+')].find(e=>e.textContent.trim()==='+json(text)+');if(!e||e.disabled)return false;e.click();return true})()'),'Text '+text);}
async function insert(selector,value,page=cdp){await page.evaluate('(()=>{const e=document.querySelector('+json(selector)+');if(!e)throw Error("Missing input");e.focus();const p=e.tagName==="TEXTAREA"?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(p,"value").set.call(e,'+json(value)+');e.dispatchEvent(new Event("input",{bubbles:true}));return true})()');}
async function key(k,modifiers=0,page=cdp){const codes={Escape:27,Enter:13,ArrowDown:40,ArrowRight:39,ArrowLeft:37,Home:36,End:35,Tab:9,F10:121,r:82,p:80,u:85,a:65};for(const type of ['keyDown','keyUp'])await page.command('Input.dispatchKeyEvent',{type,key:k,code:k.length===1?'Key'+k.toUpperCase():k,modifiers,windowsVirtualKeyCode:codes[k]||0});}

const current=async(id='revision-chat')=>(await state()).library.conversations.find(c=>c.id===id);
const stamp=c=>json([c.id,c.messages.length,c.messages.at(-1)?.id]);
async function settled(){await wait(()=>cdp.evaluate('!document.querySelector("[aria-label=停止生成]")'),'Request done');await saved();}
async function selectChat(id){await cdp.command('Page.bringToFront');await clickNode('[data-chat-id='+json(id)+']');await wait(async()=>(await state()).library.activeId===id,'Selected chat');}
async function clickNode(sel,page=cdp){await wait(()=>page.evaluate('(()=>{const e=document.querySelector('+json(sel)+');if(!e||e.disabled)return false;e.scrollIntoView({block:"center"});e.click();return true})()'),'Click '+sel);}
function response(res,delta){res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: '+json({choices:[{delta}]})+'\n\n');res.end('data: '+json({choices:[{delta:{},finish_reason:delta.tool_calls?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');}
const mainInput = '[aria-label="输入工作内容"]';
const editor = '.user-message-inline-editor';
const archiveIds = s => s.library.conversations.filter(c => c.archivedAt && c.parentId === 'limit-chat').map(c => c.id).sort();
const forMessage = (id, label) => `[data-message-id=${json(id)}] [aria-label=${json(label)}]`;
const historyHas = (request, text) => request.history.some(m => m.text.includes(text));
const editedSelector = id => forMessage(id, '编辑此消息');
const branchSelector = id => forMessage(id, '从此回答分支到新聊天');
const turnLabelsMissing = `!document.querySelector('[aria-label="对话版本"], [aria-label="重试此消息"], [aria-label="重新生成此回答"]')`;
async function invokeFork(id, page = cdp) {
  await clickNode(forMessage(id, '更多回复操作'), page);
  await clickNode(branchSelector(id), page);
}
const getChildChat = page => page.evaluate('window.scodexWindow.getSnapshot().then(s=>s?.chat)');
async function childPage(id, known = new Set()) {
  const knownIds = new Set(known);
  for (const t of await targets()) {
    if (!t.url.includes('workspaceWindow=chat') || knownIds.has(t.id)) continue;
    const a = await attach(t);
    const chat = await wait(() => getChildChat(a.page), 'Detached snapshot');
    if (chat.id === id) return a.page;
    a.socket.close(); knownIds.add(t.id);
  }
  const next = await wait(async () => (await targets()).find(t => t.url.includes('workspaceWindow=chat') && !knownIds.has(t.id)), 'New detached window');
  const a = await attach(next), chat = await wait(() => getChildChat(a.page), 'Detached snapshot');
  assert.equal(chat.id, id);
  return a.page;
}
async function edit(id, text, page = cdp, keyboard = false) {
  await page.command('Page.bringToFront');
  await clickNode(editedSelector(id), page);
  assert.equal(await page.evaluate(`document.activeElement === document.querySelector('${editor} textarea')`), true);
  await insert(`${editor} textarea`, text, page);
  if (keyboard) await key('Enter', 2, page);
  else await textClick(`${editor} button`, '发送', page);
}
async function send(text, page = cdp) {
  const detached = page !== cdp;
  await insert(detached ? '[aria-label="独立窗口输入工作内容"]' : mainInput, text, page);
  await click(detached ? '独立窗口发送消息' : '发送消息', page);
}
async function answerIn(id, previous, predicate = m => !m?.error && m?.content?.includes('回环回答')) {
  const chat = await persisted(id, c => c.messages.at(-1)?.id !== previous && !c.messages.at(-1)?.pending && predicate(c.messages.at(-1)));
  return chat;
}
async function check(name, fn) {
  if (scope === 'legacy-checkpoint' && !['legacy-archives-open-without-running-or-changing-the-current-chat',
    'revisions-and-legacy-checkpoint-remain-usable-after-restart'].includes(name)) return;
  report.stage = name;
  const evidence = await fn();
  report.checks.push({ name, status: 'passed', evidence });
  await fs.writeFile(reportPath, json(report, null, 2));
  console.log('PASS ' + name);
}
async function quit() {
  if (!child || child.exitCode !== null) return;
  await cdp.evaluate('window.scodex.quitApp()');
  await wait(() => Promise.resolve(child.exitCode !== null), 'EXE exit', 30000);
  assert.equal(child.exitCode, 0);
  for (const ws of sockets) ws.close(); sockets.clear();
}
function forbidden(res, message) {
  res.writeHead(400, { 'content-type': 'application/json' });
  res.end(json({ error: { message } }));
}
function model(body, res) {
  const texts = body.messages.map(m => ({ role: m.role, text: typeof m.content === 'string' ? m.content : (m.content || []).filter(p => p.type === 'text').map(p => p.text).join('\n') }));
  const at = texts.findLastIndex(m => m.role === 'user'), prompt = texts[at]?.text || '';
  const tools = (body.tools || []).map(t => t.function.name), results = texts.slice(at + 1).filter(m => m.role === 'tool');
  requests.push({ prompt, history: texts.filter(m => m.role !== 'system').map(m => ({ ...m, text: m.text.slice(0, 1050) })), tools,
    imageCount: body.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).filter(p => p.type === 'image_url').length });
  if (prompt.includes('HOLD-CHAT')) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + json({ choices: [{ delta: { content: '等待停止' } }] }) + '\n\n');
    stream = res; return;
  }
  if (/LIVE-(?:EDIT|RETRY)-WRITE/.test(prompt) && tools.includes('write_file')) {
    const retrying = prompt.includes('LIVE-RETRY-WRITE');
    if (retrying && requests.filter(r => r.prompt === prompt).length > 2) {
      if (results.length) return response(res, { content: '回环回答：重试成功' });
      assert.ok(tools.includes('run_command'));
      return response(res, { tool_calls: [{ index: 0, id: 'call-' + crypto.randomUUID(), type: 'function',
        function: { name: 'run_command', arguments: json({ command: "Get-Content -LiteralPath 'retry-kept.txt' -ErrorAction Stop", timeout_ms: 5000 }) } }] });
    }
    if (!results.length) return response(res, { tool_calls: [{ index: 0, id: 'call-' + crypto.randomUUID(), type: 'function',
      function: { name: 'write_file', arguments: json({ path: retrying ? 'retry-kept.txt' : 'edit-kept.txt', expected_hash: 'new', content: '真实记录的本地文件\n' }) } }] });
    if (retrying) return forbidden(res, 'fixture failure after tracked write');
  }
  return response(res, { content: '回环回答：' + prompt.slice(0, 95) });
}
async function setup() {
  await fs.mkdir(output);
  for (const dir of [profile, fakeRoot, repo]) await fs.mkdir(dir, { recursive: true });
  const now = new Date().toISOString(), attachment = 'ATTACH-REVISION-6142';
  const image = { name: '原图片.png', dataUrl: 'data:image/png;base64,' + (await fs.readFile(path.join(root, 'build', 'icon.png'))).toString('base64') };
  const chat = (id, messages, extra) => ({ id, title: id, projectId: 'revision-project', createdAt: now, updatedAt: now, mode: 'answer', draft: '', messages, ...extra });
  const prefix = [{ id: 'u1', role: 'user', content: '首问前缀' }, { id: 'a1', role: 'assistant', content: '首问旧回答',
    operations: [{ id: 'old-operation', name: 'write_file', status: 'succeeded', detail: '保留的历史操作' }] }];
  const messages = [...prefix, { id: 'u2', role: 'user', content: '原后续问题', executionEnabled: false, images: [image],
    fileContext: 'TEMP-CONTEXT-NOT-REPLAYED', contextName: 'temporary',
    attachments: [{ name: '原附件.txt', size: Buffer.byteLength(attachment), mimeType: 'text/plain', parsed: true, text: attachment, format: 'text' }] },
    { id: 'a2', role: 'assistant', content: '旧后续回答' }];
  const limited = chat('limit-chat', Array.from({ length: 12 }, (_, index) => ({ id: 'oldmsg-' + index, role: index % 2 ? 'assistant' : 'user', content: ('长对话已确认上下文保留了历史输入和对应输出的事实，验证后续追问仍然可以正常使用。').repeat(8) + index })), { draft: '历史当前草稿' });
  const oldPrefix = limited.messages.slice(0, -2);
  const oldCheckpoint = { summary: legacySummary, throughId: oldPrefix.at(-1).id,
    sourceHash: historyHash(oldPrefix.map(({ role, content }) => ({ role, content }))), createdAt: now };
  limited.messages.splice(-2, 0, { id: 'legacy-compact-user', role: 'user', content: '/compact', contextAction: true },
    { id: 'legacy-compact-answer', role: 'assistant', content: '已压缩当前聊天的上下文。', contextAction: true, contextCheckpoint: oldCheckpoint });
  limited.revisionId = 'working-latest';
  limited.revisions = Array.from({ length: 23 }, (_, index) => ({ id: 'old-' + index, label: '旧记录 ' + (index + 1),
    createdAt: new Date(Date.parse(now) - (23 - index) * 1000).toISOString(), messages: [prefix[0], { ...prefix[1], content: '可阅读历史 ' + (index + 1) }] }));
  limited.revisions.push({ id: 'empty-placeholder', label: '无内容占位', createdAt: now, messages: [] });
  await fs.writeFile(path.join(profile, 'conversations.json'), json({ version: 2, activeId: 'revision-chat', conversations: [
    chat('revision-chat', messages, { draft: '未发送的草稿' }), limited, chat('tool-chat', []), chat('retry-chat', []),
    chat('child-chat', [{ id: 'cu1', role: 'user', content: '子窗口原问题', executionEnabled: false }, { id: 'ca1', role: 'assistant', content: '子窗口原答复' }], { draft: '子窗口原草稿' }),
  ] }), { flag: 'wx' });
  await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: repo, activeProjectId: 'revision-project',
    projects: [{ id: 'revision-project', name: '聊天验收工程', path: repo, createdAt: now, updatedAt: now }], preferences: {
      contextAccess: 'full', trayEnabled: false, closeToTray: false, browserPanelOpen: false, fontSize: 16, closeConfirmation: 'never',
      notifyOnComplete: false, notifyOnIssues: false, notifyOnPermissions: false, notifyOnQuestions: false,
    } }), { flag: 'wx' });
  await fs.writeFile(path.join(fakeRoot, 'codex-settings.json'), json({ sandboxMode: 'danger-full-access', approvalPolicy: 'never',
    networkAccess: true, networkDomains: ['*'], allowLocalBinding: true, workspaceDependencies: false, availableReasoningEfforts: ['low'], defaultReasoningEffort: 'low',
  }), { flag: 'wx' });
}
(async () => {
  try {
    report.scope = scope;
    await setup();
    report.executableSha256 = crypto.createHash('sha256').update(await fs.readFile(executable)).digest('hex');
    if (!source) report.asarSha256 = crypto.createHash('sha256').update(await fs.readFile(path.join(path.dirname(executable), 'resources/app.asar'))).digest('hex');
    server = http.createServer(async (req, res) => {
      let text = ''; for await (const chunk of req) text += chunk;
      try {
        if (req.method === 'GET' && req.url.endsWith('/models')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(json({ data: [{ id: 'fixture-revision' }] })); return; }
        model(JSON.parse(text), res);
      } catch (error) { res.writeHead(500); res.end(error.message); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
    assert.equal((await launch()).version, version);
    await cdp.evaluate(`window.scodex.saveModelConnection(${json({ name: '聊天流程验收', baseUrl, model: 'fixture-revision', models: ['fixture-revision'],
      toolProtocol: 'native', apiKey: 'loopback-only-turn-test', advisorEnabled: false, retryLimit: 0 })}).then(() => location.reload())`);
    await wait(() => cdp.evaluate(`Boolean(document.querySelector(${json(mainInput)}))`), 'Reloaded renderer');

    let archived;
    await check('legacy-archives-open-without-running-or-changing-the-current-chat', async () => {
      const initial = await saved(), list = initial.library.conversations.filter(c => c.archivedAt && c.parentId === 'limit-chat');
      assert.equal(list.length, 23); assert.equal(initial.library.activeId, 'revision-chat');
      assert.equal(initial.library.conversations.find(c => c.id === 'limit-chat').draft, '历史当前草稿');
      assert.ok(list.every(c => !c.revisions && !c.queuedMessages && c.messages.length === 2));
      assert.equal(await cdp.evaluate(turnLabelsMissing), true);
      archived = archiveIds(initial);
      const chosen = list.find(c => c.messages[1].content === '可阅读历史 23');
      const count = requests.length;
      await click('聊天选项');
      await clickNode('[role=menuitem][data-action=chat-tools]');
      await clickNode('[role=menuitem][data-action=recent-conversations]');
      await textClick('button', '已归档聊天');
      await clickNode(`[data-chat-id=${json(chosen.id)}] .history-open`);
      const preview = await childPage(chosen.id);
      await wait(() => preview.evaluate(`document.body.innerText.includes('可阅读历史 23')`), 'Archived content visible');
      assert.equal(await preview.evaluate(`document.querySelector('[aria-label="独立窗口输入工作内容"]').disabled`), true);
      assert.equal(await preview.evaluate(turnLabelsMissing), true);
      assert.equal(requests.length, count);
      assert.equal((await state()).library.activeId, 'revision-chat');
      const file = JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8'));
      assert.equal(file.conversations.filter(c => c.archivedAt).length, 23);
      assert.ok(file.conversations.every(c => !c.revisions));
      return { archives: list.length, legacyPlaceholderRemoved: true, originalActiveUnchanged: true, previewRequests: 0 };
    });
    await check('latest-inline-edit-focus-cancel-attachments-and-no-hidden-version', async () => {
      await selectChat('revision-chat');
      await clickNode(forMessage('a2', '更多回复操作'));
      await clickNode(forMessage('a2', '回复此消息'));
      await wait(() => cdp.evaluate(`Boolean(document.querySelector('[aria-label=取消回复]'))`), 'Draft reply references the old answer');
      const before = await persisted('revision-chat', c => c.replyTo?.messageId === 'a2'), count = requests.length;
      assert.equal(await cdp.evaluate(`Boolean(document.querySelector(${json(editedSelector('u1'))}))`), false);
      await clickNode(editedSelector('u2'));
      await insert(`${editor} textarea`, '必须取消的草稿'); await key('Escape');
      await wait(() => cdp.evaluate(`document.activeElement === document.querySelector(${json(editedSelector('u2'))})`), 'Cancel returns keyboard focus to edit');
      assert.equal(await cdp.evaluate(`Boolean(document.querySelector('${editor}'))`), false);
      assert.equal(requests.length, count);
      await edit('u2', '最新提示原位编辑', cdp, true);
      const after = await answerIn('revision-chat', 'a2');
      assert.equal(requests.length, count + 1);
      const request = requests.at(-1);
      const [prompt, attachmentLabels] = request.prompt.split('\n\n用户附件编号（attachment）');
      assert.equal(prompt, '最新提示原位编辑');
      assert.ok(attachmentLabels?.includes('原图片.png') && attachmentLabels.includes('原附件.txt'));
      assert.equal(request.imageCount, 1);
      assert.ok(historyHas(request, 'ATTACH-REVISION-6142'), 'Attachments are separate user data messages, not the final prompt');
      assert.ok(historyHas(request, '首问旧回答'));
      assert.ok(!historyHas(request, 'TEMP-CONTEXT-NOT-REPLAYED') && !historyHas(request, '旧后续回答'));
      assert.deepEqual(request.tools, []);
      assert.deepEqual(after.messages.slice(0, 2), before.messages.slice(0, 2));
      assert.notEqual(after.messages[2].id, 'u2'); assert.equal(after.messages.length, 4);
      assert.equal(after.messages[2].content, '最新提示原位编辑');
      assert.equal(after.messages[2].attachments[0].text, 'ATTACH-REVISION-6142');
      assert.equal(after.draft, before.draft); assert.equal(after.revisions, undefined);
      await send('编辑后普通追问');
      const next = await wait(async () => requests.length === count + 2 ? 'sent' : (await cdp.evaluate(`document.body.innerText.includes('回复目标已变化')`)) ? 'stale' : false, 'Fresh follow-up');
      assert.equal(next, 'sent', 'Replacing the answer must clear the stale draft reference before the next send');
      await answerIn('revision-chat', after.messages.at(-1).id);
      return { requests: 2, imageAndTextAttachmentRetained: true, oldTailExcluded: true, composerDraftRetained: true, staleReplyCleared: true };
    });
    await check('main-answer-branch-prefix-and-normal-follow-up', async () => {
      const source = await current(), count = requests.length;
      await invokeFork('a1');
      const fork = await wait(async () => { const s = await state(); return s.library.conversations.find(c => c.id === s.library.activeId && c.parentId === source.id); }, 'Active branch');
      assert.equal(fork.messages.length, 2); assert.notEqual(fork.messages[1].id, 'a1');
      assert.equal(fork.messages[1].operations[0].detail, '保留的历史操作');
      assert.deepEqual(await current(), source); assert.equal(requests.length, count);
      await send('分支中的普通追问');
      const threaded = await answerIn(fork.id, fork.messages[1].id);
      assert.equal(threaded.messages.length, 4);
      assert.ok(historyHas(requests.at(-1), '首问旧回答'));
      assert.ok(!historyHas(requests.at(-1), '最新提示原位编辑'));
      assert.deepEqual(await current(), source);
      return { archiveOrForkRequests: 0, copiedMessages: 2, newChat: fork.id, explicitFollowUpRequests: 1 };
    });
    await check('whole-chat-branch-uses-the-existing-project-with-no-auxiliary-state', async () => {
      const initial = await saved(), source = initial.library.conversations.find(c => c.id === initial.library.activeId), count = requests.length;
      await click('聊天选项');
      await clickNode('[role=menuitem][data-action=fork]');
      const full = await wait(async () => { const s = await state(); return s.library.conversations.find(c => c.id === s.library.activeId && c.parentId === source.id); }, 'Whole chat branch');
      assert.equal(full.projectId, source.projectId);
      assert.equal(full.messages.length, source.messages.length);
      assert.equal(full.queuedMessages, undefined);
      assert.equal(requests.length, count);
      return { copiedMessages: full.messages.length, sameProject: true, requests: 0 };
    });
    let detached;
    await check('detached-edit-stale-guard-and-branch-open', async () => {
      await selectChat('limit-chat');
      await cdp.evaluate('window.scodex.openWorkspaceWindow("chat", "child-chat")');
      detached = await childPage('child-chat');
      const count = requests.length, before = await current('child-chat');
      assert.equal(await detached.evaluate(turnLabelsMissing), true);
      await edit('cu1', '独立窗口原位编辑', detached);
      const edited = await answerIn('child-chat', 'ca1');
      assert.equal(edited.draft, before.draft);
      assert.equal((await state()).library.activeId, 'limit-chat');
      const denied = await detached.evaluate(`window.scodexWindow.action(${json({ type: 'edit-message', messageId: 'cu1', stamp: stamp(before), text: '不应发送' })}).then(()=>null,e=>e.message)`);
      assert.match(denied, /变化|最新/);
      const known = new Set((await targets()).map(t => t.id));
      await invokeFork(edited.messages.at(-1).id, detached);
      const branch = await wait(async () => (await state()).library.conversations.find(c => c.parentId === edited.id && !c.archivedAt), 'Detached branch stored');
      const branchPage = await childPage(branch.id, known);
      await wait(() => branchPage.evaluate(`document.body.innerText.includes('独立窗口原位编辑')`), 'Branch is in a new window');
      assert.equal((await state()).library.activeId, 'limit-chat');
      assert.equal((await getChildChat(detached)).id, edited.id);
      assert.equal(requests.length, count + 1);
      return { independentBranch: branch.id, originalWindowUnchanged: true, staleRejected: true, requests: 1 };
    });
    await check('real-file-from-edited-turn-is-never-rolled-back', async () => {
      await selectChat('tool-chat');
      await send('修改项目文件 LIVE-EDIT-WRITE');
      const written = await answerIn('tool-chat', '', m => Boolean(m?.fileChanges));
      const target = path.join(repo, 'edit-kept.txt'), bytes = await fs.readFile(target);
      assert.match(bytes.toString(), /真实记录/);
      const count = requests.length;
      await edit(written.messages.at(-2).id, 'EDIT-KEEP：你好');
      const replayed = await answerIn('tool-chat', written.messages.at(-1).id);
      assert.equal(requests.length, count + 1);
      assert.deepEqual(await fs.readFile(target), bytes);
      assert.equal(replayed.revisions, undefined);
      return { trackedWrite: true, localFileStillByteIdentical: true, replacementRequests: 1 };
    });
    await check('detached-failed-answer-retries-original-prompt-without-file-undo', async () => {
      await selectChat('retry-chat');
      await send('修改项目文件 LIVE-RETRY-WRITE');
      const failed = await answerIn('retry-chat', '', m => Boolean(m?.fileChanges && m?.error));
      const target = path.join(repo, 'retry-kept.txt'), bytes = await fs.readFile(target);
      assert.match(bytes.toString(), /真实记录/);
      await cdp.evaluate('window.scodex.openWorkspaceWindow("chat", "retry-chat")');
      const page = await childPage('retry-chat'), count = requests.length;
      await clickNode(forMessage(failed.messages.at(-1).id, '重试'), page);
      const retried = await answerIn('retry-chat', failed.messages.at(-1).id);
      assert.equal(requests.length, count + 2);
      assert.ok(requests.slice(count).every(request => request.prompt === failed.messages.at(-2).content));
      assert.ok(retried.messages.at(-1).operations.some(o => o.name === 'run_command' && o.status === 'succeeded'));
      assert.ok(!retried.messages.at(-1).operations.some(o => o.name === 'write_file'));
      assert.equal(retried.messages.length, failed.messages.length);
      assert.deepEqual(await fs.readFile(target), bytes);
      assert.equal(retried.revisions, undefined);
      return { latestFailedAnswerRetried: true, originalUserPromptSent: true, localFileStillByteIdentical: true, userTurnReplays: 1, modelRoundtrips: 2 };
    });
    await check('running-turn-is-not-editable-and-cancel-remains-a-separate-action', async () => {
      await selectChat('child-chat');
      const before = await current('child-chat'), count = requests.length;
      await send('HOLD-CHAT 正在生成');
      await wait(() => stream, 'Loopback response held');
      const running = await wait(() => getChildChat(detached).then(c => c.messages.some(m => m.pending) && c), 'Detached streaming state');
      for (const surface of [cdp, detached]) assert.equal(await surface.evaluate(`document.querySelector(${json(editedSelector(running.messages.at(-2).id))}).disabled`), true);
      const denied = await detached.evaluate(`window.scodexWindow.action(${json({ type: 'edit-message', messageId: running.messages.at(-2).id, stamp: stamp(running), text: '错误的重复发送' })}).then(()=>null,e=>e.message)`);
      assert.match(denied, /运行/);
      await click('停止生成');
      await answerIn('child-chat', before.messages.at(-1).id, m => m?.cancelled === true);
      assert.equal(requests.length, count + 1);
      assert.equal(await cdp.evaluate(`Boolean(document.querySelector('.continue-message'))`), true);
      return { editBlockedInPrimaryAndChild: true, noExtraRequest: true, continueOfferedSeparately: true };
    });
    await check('revisions-and-legacy-checkpoint-remain-usable-after-restart', async () => {
      await selectChat('limit-chat');
      const before = await current('limit-chat');
      await edit(before.messages.at(-2).id, '有23份历史后仍原位编辑');
      const after = await answerIn('limit-chat', before.messages.at(-1).id);
      assert.equal(after.draft, '历史当前草稿');
      assert.deepEqual(archiveIds(await state()), archived);
      assert.ok(historyHas(requests.at(-1), legacySummary));
      assert.ok(!requests.at(-1).history.some(message => message.text === '/compact'));
      const count = requests.length;
      await send('使用已经保存的摘要继续追问');
      const followed = await answerIn('limit-chat', after.messages.at(-1).id);
      assert.equal(requests.length, count + 1);
      assert.ok(historyHas(requests.at(-1), legacySummary));
      assert.ok(followed.messages.some(m => m.contextCheckpoint?.summary === legacySummary));
      const total = requests.length;
      await quit(); assert.equal((await launch()).version, version);
      const reopened = await state();
      assert.equal(reopened.library.activeId, 'limit-chat');
      assert.deepEqual(archiveIds(reopened), archived);
      assert.deepEqual(reopened.library.conversations.find(c => c.id === 'limit-chat').messages, followed.messages);
      assert.equal(requests.length, total);
      return { archivedStill: archived.length, distinctArchiveIDs: true, reloadRequests: 0, compactCheckpointPersisted: true };
    });
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed'; report.error = error.stack; console.error(error.stack); process.exitCode = 1;
    if (cdp) { try { report.failureUI = await cdp.evaluate(`({ newest: [...document.querySelectorAll('[data-message-id]')].slice(-5).map(e=>[e.dataset.messageId,e.innerText.slice(0,280)]), notice: document.querySelector('[role=alert]')?.innerText, recent: document.querySelector('.recent-view h1')?.innerText })`); } catch {} }
  } finally {
    if (stream && !stream.destroyed) stream.end('data: [DONE]\n\n');
    try { await quit(); } catch (error) { report.cleanupError = error.message; process.exitCode = 1; }
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    report.requests = requests;
    await fs.writeFile(reportPath, json(report, null, 2));
    console.log(json({ status: report.status, checks: report.checks.length, requests: requests.length, reportPath }));
  }
})();
