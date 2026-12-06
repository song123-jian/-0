// Actual packaged Electron renderer, IPC, encrypted persistence and disk tools.
// Only model HTTP responses use a loopback fixture.
const fs = require('node:fs/promises'), path = require('node:path'), crypto = require('node:crypto'), http = require('node:http'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const root = path.resolve(__dirname, '..'), version = require('../package.json').version;
const output = path.resolve(process.env.SCODEX_FILE_CHANGES_OUTPUT || path.join(root, 'release/delivery-1.3.35/ui'));
const executable = process.env.SCODEX_FILE_CHANGES_EXE || path.join(root, 'release/win-unpacked/Scodex工作台.exe');
const fixture = process.env.SCODEX_FILE_CHANGES_FIXTURE || path.join(output, 'fixture-' + crypto.randomUUID()), profile = path.join(fixture, 'profile'), home = path.join(fixture, 'home');
const report = { status: 'running', version, executable, fixture, checks: [], limitations: ['Actual Electron and disk tools; model HTTP replies are loopback fixtures. External model/GitHub integrations and excluded/oversized command files are not accepted by this test.'] };
const diffPreferencesOnly = process.env.SCODEX_FILE_CHANGES_SCOPE === 'diff-preferences';
let ownedDiffFixture = false;
let child, server, ws, detachedWs, cdp, workspace, debugPort; const json = JSON.stringify;
const state = () => cdp.evaluate('window.scodex.getAppState()');
async function click(selector) { await wait(() => cdp.evaluate('(()=>{const e=document.querySelector(' + json(selector) + ');if(!e||e.disabled)return false;e.click();return true})()'), 'Click ' + selector); }
async function fill(selector, value) { await cdp.evaluate('(()=>{const e=document.querySelector(' + json(selector) + ');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(e,' + json(value) + ');e.dispatchEvent(new Event("input",{bubbles:true}));})()'); }
async function launch() {
  const port = debugPort = await freePort(); child = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--disable-gpu'], { cwd: output, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') } });
  let stderr = ''; child.stderr.on('data', value => { stderr = (stderr + value).slice(-4000); });
  const target = await wait(async () => { if (child.exitCode !== null) throw Error('EXE exit ' + child.exitCode + stderr); return (await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json())).find(t => t.type === 'page' && t.url.startsWith('file:') && !t.url.includes('workspaceWindow=')); }, 'Actual EXE startup', 45000);
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); }); cdp = connect(ws);
  ws.addEventListener('message', ({ data }) => { const event = JSON.parse(data); if (event.method === 'Page.javascriptDialogOpening') cdp.command('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); }); await cdp.command('Page.enable');
  await wait(() => cdp.evaluate('Boolean(document.querySelector("[aria-label=输入工作内容]"))'), 'React ready'); const s = await state(); assert.equal(s.version, version); workspace = s.workspaceRoot; report.workspace = workspace;
}
async function stop() { if (child?.exitCode === null) { await cdp.evaluate('window.scodex.quitApp()'); await wait(() => child.exitCode !== null, 'Normal app exit', 30000); } detachedWs?.close(); ws?.close(); }
function reply(response, message) { const delta = message.tool_calls ? { tool_calls: message.tool_calls.map((call, index) => ({ index, ...call })) } : { content: message.content }; response.writeHead(200, { 'content-type': 'text/event-stream' }); response.end('data: ' + json({ choices: [{ delta }] }) + '\n\ndata: ' + json({ choices: [{ delta: {}, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n'); }
function tool(response, name, args, index) { reply(response, { tool_calls: [{ id: 'files-' + index, type: 'function', function: { name, arguments: json(args) } }] }); }
async function submit(text) { const s = await state(), count = s.library.conversations.find(c => c.id === s.library.activeId).messages.length; await fill('[aria-label=输入工作内容]', text); await click('[aria-label=发送消息]'); return wait(async () => { const s = await state(), chat = s.library.conversations.find(c => c.id === s.library.activeId), m = chat.messages.at(-1); if (m?.error) throw Error(m.error); return chat.messages.length > count && m?.role === 'assistant' && !m.pending && m.content.includes('完成') ? { chat, message: m } : false; }, 'Task completion ' + text, 60000); }
async function verifyDiffPreferences(projects) {
  report.limitations = ['Loopback model replies via the normal chat IPC. Task records, file writes, settings UI, independent windows and profile persistence use the actual packaged program. Public model providers, agent activity and GitHub PR display are outside this test.'];
  const settingsFile = path.join(profile, 'settings.json');
  const success = name => report.checks.push({ name, status: 'passed' });
  const persisted = async () => JSON.parse(await fs.readFile(settingsFile, 'utf8')).preferences;
  async function openDiff(page) {
    await wait(() => page.evaluate('Boolean(document.querySelector(".task-changes-view"))'), 'Task change card');
    await page.evaluate('document.querySelector(".task-changes-view[aria-expanded=false]")?.click()');
    await wait(() => page.evaluate('Boolean(document.querySelector(".task-change-diff > .added"))'), 'Real task diff');
  }
  async function inspect(page, project, colors, signs) {
    await wait(async () => {
      const lines = await page.evaluate('([...document.querySelectorAll(".task-change-diff > .diff-line:is(.added,.removed)")].map(line=>{const marker=line.querySelector(".diff-line-marker");return {text:line.innerText,sign:marker?.textContent,visible:marker&&getComputedStyle(marker).display!=="none",color:getComputedStyle(line).backgroundColor!=="rgba(0, 0, 0, 0)"}}))');
      assert.deepEqual(lines, [
        { text: (signs ? '-' : '') + '-原内容 ' + project.id, sign: '-', visible: signs, color: colors },
        { text: (signs ? '+' : '') + '+新内容 ' + project.id, sign: '+', visible: signs, color: colors },
      ]);
      return true;
    }, 'Task diff presentation for ' + project.id, 8500);
  }
  async function openDetached(chat) {
    detachedWs?.close();
    const targets = () => fetch('http://127.0.0.1:' + debugPort + '/json/list').then(r => r.json());
    const existing = new Set((await targets()).map(target => target.id));
    const result = await cdp.evaluate('window.scodex.openWorkspaceWindow("chat",' + json(chat.id) + ')');
    assert.ok(result?.opened);
    const tab = await wait(async () => (await targets()).find(t => t.type === 'page' && t.url.includes('workspaceWindow=chat') && !existing.has(t.id)), 'Independent chat window');
    detachedWs = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { detachedWs.addEventListener('open', resolve, { once: true }); detachedWs.addEventListener('error', reject, { once: true }); });
    const page = connect(detachedWs);
    await openDiff(page);
    return page;
  }
  async function toggle(field, label) {
    if (!await cdp.evaluate('Boolean(document.querySelector(".settings-view"))')) await click('[aria-label="设置"]');
    await wait(() => cdp.evaluate('(()=>{const tab=[...document.querySelectorAll(".settings-category")].find(e=>e.textContent.trim()==="外观");if(!tab)return false;tab.click();return true;})()'), 'Appearance list');
    const selector = '[aria-label=' + json(label) + ']';
    await click(selector);
    await wait(async () => (await persisted())[field] === false && await cdp.evaluate('document.querySelector(' + json(selector) + ')?.getAttribute("aria-checked")==="false"'), 'Saved ' + field);
  }
  async function selectProject(project) {
    if ((await state()).activeProjectId !== project.id) await click('[data-project-id=' + json(project.id) + ']');
    await wait(async () => { const current = await state(); return current.activeProjectId === project.id && current.library.conversations.some(c => c.id === current.library.activeId && c.projectId === project.id); }, 'Project chat for ' + project.id);
    assert.equal((await state()).workspaceRoot, project.path);
  }
  async function createTaskRecord(project) {
    const current = await state();
    const chat = current.library.conversations.find(c => c.id === current.library.activeId);
    assert.equal(chat?.projectId, project.id);
    const prompt = '请修改文件 task.txt。验收项目：' + project.id;
    const request = { requestId: crypto.randomUUID(), conversationId: chat.id, mode: 'code', prompt, messages: [] };
    const result = await cdp.evaluate(`(async()=>{
      const req = ${json(request)};
      let off, timer;
      const terminal = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out waiting for task terminal event')), 12000);
        off = window.scodex.onChatItemEvent(event => {
          if (event.requestId === req.requestId && event.type === 'turn/completed') resolve(event);
        });
      });
      try { const [, result] = await Promise.all([window.scodex.sendMessage(req), terminal]); return result; }
      finally { off(); clearTimeout(timer); }
    })()`);
    assert.equal(result?.outcome, 'complete', result?.message);
    assert.equal(result.fileChanges?.files?.length, 1);
    assert.equal(result.fileChanges.files[0].path, 'task.txt');
    const library = (await state()).library;
    const record = library.conversations.find(c => c.id === chat.id);
    const createdAt = new Date().toISOString();
    record.messages.push({ id: crypto.randomUUID(), role: 'user', content: prompt, createdAt },
      { id: request.requestId, role: 'assistant', content: result.text, fileChanges: result.fileChanges, createdAt });
    await cdp.evaluate('window.scodex.saveHistory(' + json(library) + ')');
    await cdp.command('Page.reload');
    await wait(() => cdp.evaluate('Boolean(document.querySelector(".task-changes-view"))'), 'Saved task card rendered');
    return record;
  }
  const [alpha, beta] = projects;
  await selectProject(alpha);
  const first = await createTaskRecord(alpha);
  assert.equal(await fs.readFile(path.join(alpha.path, 'task.txt'), 'utf8'), '+新内容 ' + alpha.id + '\n');
  assert.equal(await fs.readFile(path.join(beta.path, 'task.txt'), 'utf8'), '-原内容 ' + beta.id + '\n');
  await openDiff(cdp);
  const detachedAlpha = await openDetached(first);
  await inspect(cdp, alpha, true, true);
  await inspect(detachedAlpha, alpha, true, true);
  success('project-alpha-shows-real-task-diff-in-main-and-detached-windows');

  await toggle('diffColors', '颜色差异标记');
  await inspect(detachedAlpha, alpha, false, true);
  await toggle('diffSigns', '加号/减号差异标记');
  await inspect(detachedAlpha, alpha, false, false);
  await click('[aria-label="主页"]');
  await openDiff(cdp);
  await inspect(cdp, alpha, false, false);
  success('detached-window-being-viewed-updates-both-independent-settings-and-source-signs-survive');

  await selectProject(beta);
  const second = await createTaskRecord(beta);
  assert.equal(await fs.readFile(path.join(beta.path, 'task.txt'), 'utf8'), '+新内容 ' + beta.id + '\n');
  assert.equal(await fs.readFile(path.join(alpha.path, 'task.txt'), 'utf8'), '+新内容 ' + alpha.id + '\n');
  await openDiff(cdp);
  await inspect(cdp, beta, false, false);
  success('project-beta-task-diff-is-independent-and-uses-saved-settings');

  await stop();
  await launch();
  assert.equal((await persisted()).diffColors, false);
  assert.equal((await persisted()).diffSigns, false);
  await selectProject(beta);
  if ((await state()).library.activeId !== second.id) await click('[data-chat-id=' + json(second.id) + ']');
  await openDiff(cdp);
  await inspect(cdp, beta, false, false);
  await inspect(await openDetached(second), beta, false, false);
  success('restart-restores-task-diff-presentation-in-main-and-new-detached-window');
  await click('.task-changes-actions button:first-child');
  await wait(() => cdp.evaluate('document.querySelector(".task-changes-heading")?.textContent.includes("已撤销")'), 'Actual task file rollback');
  assert.equal(await fs.readFile(path.join(beta.path, 'task.txt'), 'utf8'), '-原内容 ' + beta.id + '\n');
  assert.equal(await fs.readFile(path.join(alpha.path, 'task.txt'), 'utf8'), '+新内容 ' + alpha.id + '\n');
  success('task rollback restores only the selected project disk file');
  report.status = 'passed';
}

async function main() {
  if (process.env.SCODEX_FILE_CHANGES_SCOPE === 'color') {
    await fs.mkdir(output, { recursive: true }); await launch();
    const source = (await state()).library.conversations.find(c => c.messages.some(m => m.fileChanges));
    assert.ok(source, 'Existing isolated chat has a file-change card');
    await click('[data-chat-id=' + json(source.id) + ']');
    await wait(() => cdp.evaluate('Boolean(document.querySelector(".task-changes-icon"))'), 'Saved file card visible');
    const category = async label => {
      if (!await cdp.evaluate('Boolean(document.querySelector(".settings-view"))')) await click('[aria-label="设置"]');
      await wait(() => cdp.evaluate('Boolean([...document.querySelectorAll(".settings-category")].find(e=>e.textContent.trim()===' + json(label) + '))'), 'Settings category ' + label);
      await cdp.evaluate('([...document.querySelectorAll(".settings-category")].find(e=>e.textContent.trim()===' + json(label) + ')).click()');
      await wait(() => cdp.evaluate('document.querySelector(".settings-detail-heading h1")?.textContent===' + json(label)), 'Open category ' + label);
    };
    await category('外观');
    await click('[aria-label="深色"]');
    await wait(() => cdp.evaluate('document.querySelector(".app-shell")?.dataset.theme==="dark"'), 'Dark theme rendered');
    await click('[aria-label="浅色"]');
    await wait(() => cdp.evaluate('document.querySelector(".app-shell")?.dataset.theme==="light"'), 'Light theme rendered');
    await click('[aria-label="深色"]');
    await click('[aria-label="强调色"]');
    await cdp.evaluate('(()=>{const e=document.querySelector("[aria-label=输入自定义强调色]");e.focus();e.select()})()');
    await cdp.command('Input.insertText', { text: '#C43E60' });
    await wait(() => cdp.evaluate('document.querySelector("[aria-label=输入自定义强调色]")?.value==="#C43E60"'), 'Accent input');
    await cdp.evaluate('document.querySelector("[aria-label=输入自定义强调色]").blur()');
    await wait(async () => (await state()).preferences.accentColor === '#C43E60', 'Accent saved');
    await click('[aria-label="主页"]');
    await wait(() => cdp.evaluate('Boolean(document.querySelector(".task-changes-icon"))'), 'Card after appearance change');
    const card = await cdp.evaluate('(()=>{const shell=document.querySelector(".app-shell"),icon=document.querySelector(".task-changes-icon"),added=document.querySelector(".task-lines-added"),view=document.querySelector(".task-changes-view"),heading=document.querySelector(".task-changes-summary strong");return {theme:shell.dataset.theme,accent:getComputedStyle(shell).getPropertyValue("--accent").trim(),icon:getComputedStyle(icon).color,added:getComputedStyle(added).color,headingColor:getComputedStyle(heading).color,view:{text:view.textContent,color:getComputedStyle(view).color,background:getComputedStyle(view).backgroundColor,disabled:view.disabled}}})()');
    assert.equal(card.theme, 'dark'); assert.equal(card.accent, '#C43E60'); assert.equal(card.icon, 'rgb(196, 62, 96)'); assert.ok(card.added); assert.equal(card.view.color, card.headingColor);
    report.checks.push({ name: 'appearance-modes-and-file-card-follow-accent', status: 'passed', card });
    await category('电脑操控');
    if ((await state()).preferences.computerFollowTheme !== false) await click('[aria-label="电脑操控跟随工作台外观"]');
    await wait(async () => (await state()).preferences.computerFollowTheme === false, 'Independent banner color enabled');
    await cdp.evaluate('(()=>{const e=document.querySelector("[aria-label=电脑操控强调色]");if(e.disabled)throw Error("Color field disabled");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,"#267CAB");e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}))})()');
    await cdp.evaluate('([...document.querySelectorAll("button")].find(e=>e.textContent.trim()==="保存电脑操控配置")).click()');
    const configPath = path.join(fixture, 'reference', 'computer-use', 'config.json');
    await wait(async () => JSON.parse(await fs.readFile(configPath, 'utf8')).accentColor === '#267CAB', 'Independent color saved');
    report.checks.push({ name: 'independent-computer-color-saved-through-ui', status: 'passed', color: '#267CAB' });
    await stop(); await launch();
    const restored = await state(), persisted = JSON.parse(await fs.readFile(path.join(profile, 'settings.json'), 'utf8'));
    assert.equal(restored.preferences.themeMode, 'dark'); assert.equal(restored.preferences.accentColor, '#C43E60'); assert.equal(restored.preferences.computerFollowTheme, false);
    assert.equal(persisted.preferences.computerFollowTheme, false); assert.equal(restored.integrationConfig.computer.accentColor, '#267CAB');
    await click('[data-chat-id=' + json(source.id) + ']');
    await wait(() => cdp.evaluate('Boolean(document.querySelector(".task-changes-icon"))'), 'Restored card');
    await cdp.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
    await cdp.evaluate('document.querySelector(".task-file-changes").scrollIntoView({block:"center"})');
    const shot = await cdp.command('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.join(output, 'task-file-changes-color.png'), Buffer.from(shot.data, 'base64'));
    report.checks.push({ name: 'appearance-and-computer-colors-survive-restart', status: 'passed', theme: restored.preferences.themeMode, accent: restored.preferences.accentColor, computerAccent: restored.integrationConfig.computer.accentColor });
    report.screenshot = path.join(output, 'task-file-changes-color.png'); report.status = 'passed'; return;
  }
  if (process.env.SCODEX_FILE_CHANGES_SCOPE === 'mobile') {
    await fs.mkdir(output, { recursive: true }); await launch();
    const s = await state(), source = s.library.conversations.find(c => !c.parentId);
    await click('[data-chat-id=' + json(source.id) + ']');
    await wait(async () => (await state()).library.activeId === source.id, 'Source chat selected');
    await cdp.command('Emulation.setDeviceMetricsOverride', { width:390, height:844, deviceScaleFactor:1, mobile:true });
    if (await cdp.evaluate('Boolean(document.querySelector(".app-shell.has-browser"))')) await click('button[aria-label=收起标签工作台]');
    await wait(() => cdp.evaluate('!document.querySelector(".app-shell")?.classList.contains("has-browser")'), 'Right workbench hidden');
    await wait(() => cdp.evaluate('document.querySelectorAll(".task-file-changes").length>0 && !document.querySelector(".app-shell.has-browser") && [...document.querySelectorAll(".task-file-changes")].every(e=>e.getBoundingClientRect().width>0)'), 'Visible mobile cards');
    const mobile = await cdp.evaluate('({width:innerWidth,scrollWidth:document.documentElement.scrollWidth,cards:[...document.querySelectorAll(".task-file-changes")].map(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,width:r.width,parents:[e.parentElement,e.parentElement?.parentElement,e.parentElement?.parentElement?.parentElement].filter(Boolean).map(p=>({className:p.className,left:p.getBoundingClientRect().left,right:p.getBoundingClientRect().right}))}})})');
    mobile.layout = await cdp.evaluate('(()=>{const card=document.querySelector(".task-file-changes");const nodes=[];for(let e=card;e&&nodes.length<10;e=e.parentElement){const r=e.getBoundingClientRect(),s=getComputedStyle(e);nodes.push({className:String(e.className),left:r.left,right:r.right,width:r.width,cssWidth:s.width,minWidth:s.minWidth,marginLeft:s.marginLeft,overflowX:s.overflowX})}return nodes})()');
    report.mobile = mobile; const shot = await cdp.command('Page.captureScreenshot',{format:'png'}); await fs.writeFile(path.join(output,'task-file-changes-mobile.png'),Buffer.from(shot.data,'base64'));
    assert.ok(mobile.cards.length>0); assert.equal(mobile.width,390); assert.ok(mobile.scrollWidth<=390); assert.ok(mobile.cards.every(r=>r.width>0&&r.left>=0&&r.right<=390));
    report.checks.push({name:'accepted-task-cards-fit-narrow-viewport',status:'passed',mobile}); report.status='passed'; return;
  }
  let diffProjects;
  if (diffPreferencesOnly) {
    await fs.mkdir(output, { recursive: true });
    const relative = path.relative(await fs.realpath(output), path.join(await fs.realpath(output), path.basename(fixture)));
    assert.equal(path.dirname(fixture), output);
    assert.match(relative, /^fixture-[0-9a-f-]{36}$/);
    await fs.mkdir(fixture);
    ownedDiffFixture = true;
    const now = new Date().toISOString();
    diffProjects = ['diff-alpha', 'diff-beta'].map(id => ({ id, name: id, path: path.join(fixture, id), createdAt: now, updatedAt: now }));
    for (const project of diffProjects) {
      await fs.mkdir(project.path);
      await fs.writeFile(path.join(project.path, 'task.txt'), '-原内容 ' + project.id + '\n');
    }
    report.executableSha256 = crypto.createHash('sha256').update(await fs.readFile(executable)).digest('hex');
    report.asarSha256 = crypto.createHash('sha256').update(await fs.readFile(path.join(path.dirname(executable), 'resources/app.asar'))).digest('hex');
  }
  await fs.mkdir(output, { recursive: true }); await fs.mkdir(profile, { recursive: true }); await fs.mkdir(home, { recursive: true });
  await fs.writeFile(path.join(home, 'codex-settings.json'), json({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, networkDomains: ['*'], allowLocalBinding: true, workspaceDependencies: false, availableReasoningEfforts: ['low'], defaultReasoningEffort: 'low' }));
  await fs.writeFile(path.join(profile, 'settings.json'), json({ projects: diffProjects || [], activeProjectId: diffProjects?.[0].id || '', workspaceRoot: diffProjects?.[0].path, preferences: { fontSize: 16, contextAccess: 'full', closeConfirmation: 'never', closeToTray: false, notifyOnComplete: false, notifyOnIssues: false, notifyOnPermissions: false, notifyOnQuestions: false } }));
  if (diffProjects) {
    const now = new Date().toISOString();
    const conversations = diffProjects.map(project => ({ id: project.id + '-chat', projectId: project.id, title: project.name, messages: [], createdAt: now, updatedAt: now }));
    await fs.writeFile(path.join(profile, 'conversations.json'), json({ version: 2, activeId: conversations[0].id, conversations }));
  }
  server = http.createServer(async (request, response) => { try { let body = ''; for await (const chunk of request) body += chunk; const input = JSON.parse(body); const userIndex = input.messages.findLastIndex(m => m.role === 'user'), prompt = input.messages[userIndex]?.content, results = input.messages.slice(userIndex + 1).filter(m => m.role === 'tool').map(m => JSON.parse(m.content)); const i = results.length;
    const diffProject = diffProjects?.find(project => prompt === '请修改文件 task.txt。验收项目：' + project.id);
    if (diffProject) {
      if (i === 0) return tool(response, 'read_file', { path: 'task.txt' }, i);
      if (i === 1) return tool(response, 'write_file', { path: 'task.txt', expected_hash: results[0].hash, content: '+新内容 ' + diffProject.id + '\n' }, i);
      return reply(response, { content: '实际任务差异已完成。' });
    }
    if (prompt === 'TASK-FILES') {
      if (i === 0) return tool(response, 'read_file', { path: 'task.txt' }, i);
      if (i === 1) return tool(response, 'write_file', { path: 'task.txt', expected_hash: results[0].hash, content: 'keep\nnew\nextra\n' }, i);
      if (i === 2) return tool(response, 'write_file', { path: 'created.txt', expected_hash: 'new', content: 'created\nsecond\n' }, i);
      if (i === 3) return tool(response, 'edit_file', { path: 'task.txt', expected_hash: results[1].hash, old_text: 'new', new_text: 'done' }, i);
      if (i === 4) return tool(response, 'run_command', { command: "[System.IO.File]::WriteAllText('command.txt', 'command' + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false))); Remove-Item -LiteralPath 'deleted.txt'", timeout_ms: 10000 }, i);
    } else if (prompt === 'TASK-NESTED') { if (i === 0) return tool(response, 'run_command', { command: "Remove-Item -LiteralPath 'nested' -Recurse -Force", timeout_ms: 10000 }, i); }
    else if (prompt === 'TASK-CONFLICT') { if (i === 0) return tool(response, 'write_file', { path: 'conflict.txt', expected_hash: 'new', content: 'task conflict\n' }, i); }
    reply(response, { content: prompt === 'TASK-FILES' ? '本次任务文件修改完成。' : prompt === 'TASK-CONFLICT' ? '冲突场景任务完成。' : '纯问答完成。' });
  } catch (error) { report.serverError = error.stack; response.writeHead(500); response.end(); } }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await launch(); const connection = { name: '文件修改本机验收', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', model: 'fixture-model', models: ['fixture-model'], apiKey: 'local-file-fixture', retryLimit: 0, toolProtocol: 'native' };
  await cdp.evaluate('window.scodex.saveModelConnection(' + json(connection) + ').then(()=>location.reload())'); await wait(() => cdp.evaluate('Boolean(document.querySelector("[aria-label=输入工作内容]"))'), 'Connection ready');
  if (diffProjects) return verifyDiffPreferences(diffProjects);
  if (process.env.SCODEX_FILE_CHANGES_SCOPE === 'boundary') {
    const original = '用户原有内容\nsecond line\n', targetFile = path.join(workspace, 'nested/deep/original.txt');
    await fs.mkdir(path.dirname(targetFile), { recursive: true }); await fs.writeFile(targetFile, original);
    const result = await submit('TASK-NESTED');
    await assert.rejects(() => fs.stat(path.join(workspace, 'nested')), { code: 'ENOENT' });
    const details = await cdp.evaluate('window.scodex.taskChangeDetails(' + json(result.message.fileChanges.id) + ',' + json(result.chat.id) + ')');
    assert.equal(details.files.length, 1); assert.equal(details.files[0].path, 'nested/deep/original.txt'); assert.equal(details.files[0].removed, 2); assert.equal(details.warning, '');
    report.checks.push({ name: 'real-command-captures-deleted-directory-file', status: 'passed', file: details.files[0].path });
    await cdp.evaluate('window.scodex.openWorkspaceWindow("chat",' + json(result.chat.id) + ')');
    const page = await wait(async () => (await fetch('http://127.0.0.1:' + debugPort + '/json/list').then(r => r.json())).find(t => t.type === 'page' && t.url.includes('workspaceWindow=chat')), 'Detached chat ready');
    detachedWs = new WebSocket(page.webSocketDebuggerUrl); await new Promise((resolve, reject) => { detachedWs.addEventListener('open', resolve, { once: true }); detachedWs.addEventListener('error', reject, { once: true }); });
    const detached = connect(detachedWs); detachedWs.addEventListener('message', ({ data }) => { const e = JSON.parse(data); if (e.method === 'Page.javascriptDialogOpening') detached.command('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); }); await detached.command('Page.enable');
    await wait(() => detached.evaluate('document.querySelector(".task-changes-heading")?.textContent.includes("已编辑 original.txt")'), 'Detached card loaded through snapshot');
    assert.equal(await detached.evaluate('Boolean(document.querySelector(".task-change-files"))'), false);
    assert.equal(await detached.evaluate('document.querySelectorAll(".conversation-versions,.conversation-version-card").length'), 0);
    await detached.evaluate('document.querySelector(".task-changes-view").click()');
    await wait(() => detached.evaluate('document.querySelector(".task-change-diff")?.textContent.includes("-用户原有内容")'), 'Real diff in detached chat');
    report.checks.push({ name: 'detached-window-displays-real-diff-without-version-card', status: 'passed' });
    await detached.evaluate('document.querySelector(".task-changes-actions button:first-child").click()');
    await wait(() => detached.evaluate('document.querySelector(".task-changes-heading")?.textContent.includes("已撤销")'), 'Undo from detached action bridge');
    assert.equal(await fs.readFile(targetFile, 'utf8'), original);
    assert.equal((await cdp.evaluate('window.scodex.taskChangeDetails(' + json(result.message.fileChanges.id) + ',' + json(result.chat.id) + ')')).undone, true);
    report.checks.push({ name: 'detached-undo-restores-deleted-parent-and-exact-file', status: 'passed' });
    const shot = await detached.command('Page.captureScreenshot', { format: 'png' }); await fs.writeFile(path.join(output, 'task-file-changes-detached.png'), Buffer.from(shot.data, 'base64'));
    report.screenshot = path.join(output, 'task-file-changes-detached.png'); report.status = 'passed'; return;
  }
  await fs.writeFile(path.join(workspace, 'task.txt'), 'keep\nold\n'); await fs.writeFile(path.join(workspace, 'deleted.txt'), 'delete me\n');
  const result = await submit('TASK-FILES'); const selector = '[data-message-id=' + json(result.message.id) + ']'; await wait(() => cdp.evaluate('document.querySelector(' + json(selector + ' .task-changes-heading') + ')?.textContent.includes("已编辑 4 个文件")'), 'Actual file summary');
  const details = await cdp.evaluate('window.scodex.taskChangeDetails(' + json(result.message.fileChanges.id) + ',' + json(result.chat.id) + ')'); assert.equal(details.files.length, 4); assert.equal(details.files.reduce((n, f) => n + f.added, 0), 5); assert.equal(details.files.reduce((n, f) => n + f.removed, 0), 2); assert.equal(details.warning, ''); assert.match(details.files.find(f => f.path === 'task.txt').diff, /-old/); assert.match(details.files.find(f => f.path === 'task.txt').diff, /[+]done/); assert.equal(await fs.readFile(path.join(workspace, 'task.txt'), 'utf8'), 'keep\ndone\nextra\n');
  assert.equal(await cdp.evaluate('document.querySelectorAll(".conversation-versions,.conversation-version-card").length'), 0);
  assert.equal(await cdp.evaluate('document.querySelector(' + json(selector) + ').querySelectorAll(".task-change-file").length'), 3);
  await click(selector + ' .task-changes-more');
  assert.equal(await cdp.evaluate('document.querySelector(' + json(selector) + ').querySelectorAll(".task-change-file").length'), 4);
  await click(selector + ' .task-changes-view'); assert.match(await cdp.evaluate('document.querySelector(' + json(selector + ' .task-change-diff') + ').textContent'), /-old/);
  const layout = await cdp.evaluate('(()=>{const m=document.querySelector(' + json(selector) + '),card=m.querySelector(".task-file-changes"),actions=m.querySelector(".message-actions");return {cardTop:card.getBoundingClientRect().top,actionsTop:actions.getBoundingClientRect().top,buttons:[...actions.querySelectorAll("button")].map(b=>b.getAttribute("aria-label"))}})()'); assert.ok(layout.actionsTop > layout.cardTop); assert.ok(layout.buttons.includes('复制回答')); assert.ok(layout.buttons.includes('从此回答分支到新聊天')); report.checks.push({ name: 'real-tools-four-file-summary-diff-and-actions-below', status: 'passed', stats: { added: 5, removed: 2 }, files: details.files.map(f => f.path), layout });
  await cdp.evaluate('window.__copiedText=null; Object.defineProperty(navigator.clipboard,"writeText",{configurable:true,value:async text=>{window.__copiedText=text;}})'); await click(selector + ' [aria-label=复制回答]'); assert.equal(await cdp.evaluate('window.__copiedText'), result.message.content); report.checks.push({ name: 'copy-answer-uses-answer-text', status: 'passed', limitation: 'Clipboard handler was captured; native clipboard contents unchanged.' });
  await cdp.evaluate('location.reload()'); await wait(() => cdp.evaluate('Boolean(document.querySelector(".task-file-changes"))'), 'Persisted card after reload'); const persisted = JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8')); assert.equal(persisted.conversations.find(c => c.id === result.chat.id).messages.at(-1).fileChanges.id, result.message.fileChanges.id); assert.equal((await fs.readFile(path.join(profile, 'task-file-changes', result.message.fileChanges.id + '.bin'))).includes(Buffer.from('keep')), false);
  await click(selector + ' .task-changes-actions button:first-child'); await wait(() => cdp.evaluate('document.querySelector(' + json(selector + ' .task-changes-heading') + ')?.textContent.includes("已撤销")'), 'Actual undo'); assert.equal(await fs.readFile(path.join(workspace, 'task.txt'), 'utf8'), 'keep\nold\n'); assert.equal(await fs.readFile(path.join(workspace, 'deleted.txt'), 'utf8'), 'delete me\n'); for (const f of ['created.txt', 'command.txt']) await assert.rejects(() => fs.stat(path.join(workspace, f)), { code: 'ENOENT' }); report.checks.push({ name: 'encrypted-record-persistence-and-real-undo', status: 'passed' });
  const conflict = await submit('TASK-CONFLICT'); await fs.writeFile(path.join(workspace, 'conflict.txt'), 'later user content'); const conflictSelector = '[data-message-id=' + json(conflict.message.id) + ']'; await click(conflictSelector + ' .task-changes-actions button:first-child'); await wait(() => cdp.evaluate('document.querySelector(' + json(conflictSelector + ' [role=alert]') + ')?.textContent.includes("后续修改")'), 'Undo conflict visible'); assert.equal(await fs.readFile(path.join(workspace, 'conflict.txt'), 'utf8'), 'later user content'); report.checks.push({ name: 'later-user-edit-blocks-undo', status: 'passed' });
  const plain = await submit('NO-CHANGE'); assert.equal(plain.message.fileChanges, undefined); report.checks.push({ name: 'plain-answer-has-no-file-card', status: 'passed' });
  await click(selector + ' .answer-extra-actions summary'); await click(selector + ' [aria-label=从此回答分支到新聊天]'); const branch = await wait(async () => { const s = await state(); return s.library.conversations.find(c => c.id === s.library.activeId && c.parentId === result.chat.id); }, 'Branch at completion answer'); assert.equal(branch.messages.at(-1).content, result.message.content); assert.equal(branch.messages.at(-1).fileChanges, undefined); report.checks.push({ name: 'branch-creates-prefix-without-replaying-file-edits', status: 'passed' });
  await click('[data-chat-id=' + json(result.chat.id) + ']'); await cdp.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); if (await cdp.evaluate('Boolean(document.querySelector(".app-shell.has-browser"))')) await click('button[aria-label=收起标签工作台]'); const mobile = await cdp.evaluate('({width:innerWidth,scrollWidth:document.documentElement.scrollWidth,cards:[...document.querySelectorAll(".task-file-changes")].map(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,width:r.width}})})'); report.mobile = mobile; assert.equal(mobile.width, 390); assert.ok(mobile.scrollWidth <= 390); assert.ok(mobile.cards.every(r => r.width > 0 && r.left >= 0 && r.right <= 390)); report.checks.push({ name: 'narrow-viewport-cards-fit', status: 'passed', mobile });
  await cdp.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }); await cdp.evaluate('document.querySelector(' + json(selector) + ').scrollIntoView({block: "center"})'); const screenshot = await cdp.command('Page.captureScreenshot', { format: 'png' }); await fs.writeFile(path.join(output, 'task-file-changes.png'), Buffer.from(screenshot.data, 'base64')); report.screenshot = path.join(output, 'task-file-changes.png'); report.status = 'passed';
}
main().catch(error => { report.status = 'failed'; report.error = error.stack; console.error(error.stack); process.exitCode = 1; }).finally(async () => { try { await stop(); } catch (error) { report.cleanupError = error.stack; process.exitCode = 1; } if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } report.exitCode = child?.exitCode; if (ownedDiffFixture && !report.cleanupError) { const resolved = await fs.realpath(fixture); const expected = path.join(await fs.realpath(output), path.basename(fixture)); assert.equal(resolved, expected); await fs.rm(resolved, { recursive: true }); assert.equal(await fs.stat(resolved).then(() => true, error => error.code !== 'ENOENT'), false); report.fixtureRemoved = true; } await fs.mkdir(output, { recursive: true }); await fs.writeFile(path.join(output, 'task-file-changes-ui.json'), json(report, null, 2)); console.log(json({ status: report.status, checks: report.checks.length, report: path.join(output, 'task-file-changes-ui.json') })); });
