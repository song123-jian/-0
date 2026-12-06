const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { connect, wait } = require('./agent-workflow-ui.cjs');
const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');

const executable = path.normalize(process.argv[2] || '.');
assert.equal(process.platform, 'win32');
assert.ok(path.isAbsolute(executable) && /[\\/]candidate-r\d+[\\/]win-unpacked[\\/][^\\/]+\.exe$/i.test(executable), 'Use an isolated packaged candidate');
const version = require('../package.json').version;
const quote = JSON.stringify;
const model = 'plugin-availability-fixture';
const toggle = '[role="switch"][aria-label="允许使用已安装的插件"]';
const input = '[aria-label="输入工作内容"]';
const plugin = ['parity-pdf', 'CACHED_PLUGIN_BODY'];
const managed = ['parity-managed', 'MANAGED_PLUGIN_BODY'];
const personal = ['parity-personal', 'PERSONAL_SKILL_BODY'];
const projectSkills = { alpha: ['parity-project-alpha', 'ALPHA_SKILL_BODY'], beta: ['parity-project-beta', 'BETA_SKILL_BODY'] };
const report = { executable, version, environment: os.platform() + ' ' + os.release() + ' ' + os.arch(), checks: [],
  limitations: ['Model response is a loopback fixture; the Windows candidate, renderer, IPC, settings store and skill tools are actual.'] };
let fixture, profile, projects, reference, server, app, socket, page, turn, serverError;

const evaluate = expression => page.evaluate(expression);
const one = selector => 'document.querySelector(' + quote(selector) + ')';
const labelled = text => '[aria-label=' + quote(text) + ']';
async function click(selector, text) {
  const expression = text ? '[...document.querySelectorAll(' + quote(selector) + ')].find(e=>e.textContent.trim()===' + quote(text) + ')' : one(selector);
  const point = await wait(() => evaluate('(() => {const e=' + expression + `;
    if (!e?.getClientRects().length || e.disabled) return false;
    e.scrollIntoView({block:'center',behavior:'instant'});
    const r=e.getBoundingClientRect(), x=r.x+r.width/2,y=r.y+r.height/2;
    return e.contains(document.elementFromPoint(x,y)) ? {x,y} : false;})()`), text || selector);
  await page.command('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 });
  await page.command('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 });
}
function note(scenario, evidence) {
  report.checks.push({ scenario, status: '成功', evidence });
  console.log('PASS ' + scenario);
}
async function saved() {
  return JSON.parse(await fs.readFile(path.join(profile, 'settings.json'), 'utf8')).preferences;
}
async function installSkill(root, [name, marker]) {
  const file = path.join(root, name, 'SKILL.md');
  const content = '---\nname: ' + name + '\ndescription: ' + name + ' regression fixture.\n---\n' + marker + '\n';
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content, { flag: 'wx' });
  return { file, content };
}
async function launch() {
  const portFile = path.join(profile, 'DevToolsActivePort');
  await fs.rm(portFile, { force: true });
  const isolated = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(OPENAI|CODEX|SCODEX|CHATGPT|AZURE_OPENAI|PORTABLE_EXECUTABLE)_|KEY|TOKEN|COOKIE|SECRET|PASSWORD|AUTH|PROXY/i.test(key)));
  app = spawn(executable, ['--user-data-dir=' + profile, '--remote-debugging-port=0', '--disable-gpu'], {
    windowsHide: true, stdio: 'ignore', env: { ...isolated, SCODEX_HOME: path.join(fixture, 'home'), SCODEX_REFERENCE_HOME: reference,
      SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'rules'), HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1' },
  });
  await new Promise((resolve, reject) => { app.once('spawn', resolve); app.once('error', reject); });
  const port = await wait(async () => Number((await fs.readFile(portFile, 'utf8')).split(/\r?\n/, 1)[0]), 'Candidate DevTools port', 45000);
  const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json()))
    .find(item => item.type === 'page' && item.url.startsWith('file:')), 'Packaged workbench');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket);
  await wait(() => evaluate('document.querySelectorAll("[data-project-id]").length === 2'), 'Two isolated projects');
  assert.equal(await evaluate('window.scodex.getAppState().then(s=>s.version)'), version);
}
async function stop() {
  const hasExited = () => app.exitCode !== null || app.signalCode !== null;
  try {
    if (app?.pid && !hasExited()) {
      if (page) await evaluate('window.scodex.quitApp()').catch(() => {});
      try { await wait(hasExited, 'Candidate exit', 9000); }
      catch (error) { app.kill(); await wait(hasExited, 'Candidate stopped', 6000); throw error; }
    }
  } finally { socket?.close(); page = null; socket = null; }
}
async function openGeneral() {
  await click('.settings-activity');
  if (!await evaluate('Boolean(' + one(toggle) + ')')) await click('.settings-category', '常规');
  await wait(() => evaluate('Boolean(' + one(toggle) + ')'), 'General plugin switch');
}
async function goHome() { await click(labelled('主页')); }
async function switchProject(id) {
  const button = '[data-project-id=' + quote(id) + ']';
  await click(button);
  await wait(() => evaluate(one(button) + '?.getAttribute("aria-current")==="true"'), id + ' active');
  assert.equal(await evaluate('window.scodex.getAppState().then(s=>s.workspaceRoot)'), projects.find(p => p.id === id).path);
}
async function newChat() {
  await goHome();
  await click(labelled('新聊天'));
  await wait(() => evaluate('!document.querySelector(".message-list") && Boolean(' + one(input) + ')'), 'Blank chat');
}
async function checked(value) {
  await wait(() => evaluate(one(toggle) + '?.getAttribute("aria-checked")===' + quote(String(value))), 'Plugin switch ' + value);
}
async function setPlugins(value, keyboard = false) {
  if (keyboard) {
    await evaluate(one(toggle) + '.focus()');
    for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  } else await click(toggle);
  await checked(value);
  await wait(async () => (await saved()).pluginsEnabled === value, 'Saved plugin state');
}
async function showSkills() {
  const button = labelled('添加工具和上下文');
  await click(button);
  await wait(() => evaluate('Boolean(document.querySelector("#composer-tools-popover"))'), 'Composer tools');
}
async function attachCachedPlugin() {
  await showSkills();
  const selected = await evaluate('[...document.querySelectorAll(".composer-installed-skill")].find(e=>e.querySelector(".composer-item-copy > span")?.textContent===' + quote(plugin[0]) + ')?.querySelector(".composer-item-check") != null');
  if (selected) { await click(labelled('添加工具和上下文')); return; }
  await click('.composer-installed-skill .composer-item-copy > span', plugin[0]);
  await wait(() => evaluate('document.querySelector(".toast")?.textContent.includes(' + quote(plugin[0]) + ')'), 'Plugin selected');
}
async function submit(text) {
  await click(input);
  await page.command('Input.insertText', { text });
  await click(labelled('发送消息'));
}
function createModelServer() {
  return http.createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
      let data = ''; for await (const chunk of req) data += chunk;
      const request = JSON.parse(data);
      assert.ok(turn, 'Model request has a test scenario');
      const step = turn.requests.push(request) - 1;
      const tool = turn.tools[step];
      const delta = tool ? { tool_calls: [{ index: 0, id: 'check_' + step, type: 'function', function: { name: tool[0], arguments: quote(tool[1]) } }] } : { content: turn.reply };
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      res.end('data: ' + quote({ choices: [{ delta }] }) + '\n\ndata: ' + quote({ choices: [{ delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
    } catch (error) { serverError ||= error; if (!res.headersSent) res.writeHead(500); res.end(); }
  });
}
async function runTurn(name, action, tools = []) {
  turn = { reply: '本机验收回执 ' + name, requests: [], tools };
  await action();
  await wait(() => evaluate('!document.querySelector(\'[aria-label="停止生成"]\') && document.querySelector(".message-list")?.textContent.includes(' + quote(turn.reply) + ')'), 'Completed turn ' + name, 45000);
  if (serverError) throw serverError;
  assert.equal(turn.requests.length, tools.length + 1);
  return { system: turn.requests[0].messages.filter(m => m.role === 'system').map(m => m.content).join('\n'),
    final: turn.requests.at(-1).messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content)),
    all: quote(turn.requests) };
}
function contains(text, term, present = true) { assert.equal(text.includes(term), present, (present ? 'Missing ' : 'Unexpected ') + term); }
async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function main() {
  const temp = await fs.realpath(os.tmpdir());
  fixture = await fs.mkdtemp(path.join(temp, 'sdx-plugins-'));
  profile = path.join(fixture, 'profile');
  reference = path.join(fixture, 'reference');
  projects = ['alpha', 'beta'].map(id => ({ id, name: id, path: path.join(fixture, id) }));
  let screenshot;
  try {
    await Promise.all([profile, path.join(fixture, 'home')].map(dir => fs.mkdir(dir)));
    await fs.writeFile(path.join(fixture, 'home', 'codex-settings.json'), quote({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', webSearch: 'disabled', workspaceDependencies: false }));
    const cache = await installSkill(path.join(reference, 'plugins/cache/fixture/cached/1.0.0/skills'), plugin);
    await installSkill(path.join(reference, 'skills'), personal);
    for (const project of projects) await installSkill(path.join(project.path, '.codex', 'skills'), projectSkills[project.id]);
    const sourceId = '1'.repeat(16), commit = '2'.repeat(40);
    const managedFile = await installSkill(path.join(profile, 'managed-plugins', sourceId, 'managed', commit, 'skills'), managed);
    const installed = { id: sourceId + ':managed', sourceId, name: 'managed', repository: 'fixture/local', directory: 'managed', commit, enabled: true,
      files: [{ path: 'skills/' + managed[0] + '/SKILL.md', sha256: await digest(managedFile.file) }] };
    const marketState = quote({ version: 1, sources: [], catalogs: {}, installed: [installed] });
    await fs.writeFile(path.join(profile, 'plugin-marketplace.json'), marketState);
    await fs.writeFile(path.join(profile, 'settings.json'), quote({ workspaceRoot: projects[0].path, activeProjectId: 'alpha', projects,
      preferences: { trayEnabled: false, closeConfirmation: 'busy', browserPanelOpen: false, homeSuggestions: false, contextAccess: 'manual', notifyOnComplete: false, skillsEnabled: true, useLearningMemory: false } }));
    assert.equal(Object.hasOwn(await saved(), 'pluginsEnabled'), false);
    server = createModelServer();
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    await launch();
    const connection = { name: '隔离插件验收', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', model, models: [model], toolProtocol: 'native', apiKey: 'local-fixture', retryLimit: 0,
      independentPreferenceVersion: 1, ...Object.fromEntries(MODEL_MODES.map(mode => [modeField(mode.id, 'independentEnabled'), mode.id === 'main'])) };
    await evaluate('window.scodex.saveModelConnection(' + quote(connection) + ')');
    await page.command('Page.reload');
    await wait(() => evaluate('Boolean(' + one(input) + ')'), 'Renderer loaded the isolated connection');
    const inventory = await evaluate('window.scodex.listSkills()');
    const cached = inventory.find(item => item.name === plugin[0]);
    const managedSkill = inventory.find(item => item.name === managed[0]);
    const personalSkill = inventory.find(item => item.name === personal[0]);
    assert.equal(cached?.originScope, 'plugin'); assert.equal(managedSkill?.originScope, 'plugin'); assert.equal(personalSkill?.originScope, 'personal');

    await switchProject('alpha'); await openGeneral(); await checked(true); await newChat();
    await attachCachedPlugin();
    const existing = await runTurn('旧配置', () => submit('Fixture request 1'));
    contains(existing.system, plugin[1]); contains(existing.system, managed[0]); contains(existing.system, projectSkills.alpha[0]);
    const oldChat = await wait(async () => {
      const chat = await evaluate('window.scodex.getAppState().then(s=>s.library.conversations.find(c=>c.id===s.library.activeId))');
      return chat?.messages.some(message => message.role === 'user' && message.skillId === cached.id) && chat.id;
    }, 'Saved chat includes selected plugin ID');
    note('旧配置默认开启，手选插件进入实际请求', { project: 'alpha', pluginBody: true, managedListed: true, savedSkillId: true });

    await attachCachedPlugin(); await newChat();
    await openGeneral(); await setPlugins(false); await goHome();
    await click(labelled('更多'));
    await click('#activity-more-menu > button', '技能');
    await click('.skill-row-copy > strong', plugin[0]);
    const useButton = one('.skill-detail-actions button');
    await wait(() => evaluate(useButton + '?.disabled === true'), 'Installed plugin is not selectable');
    await click('.skill-row-copy > strong', personal[0]);
    await wait(() => evaluate(useButton + '?.disabled === false'), 'Independent skill is selectable');
    await goHome();
    const oldChatButton = '[data-chat-id=' + quote(oldChat) + ']';
    await click(oldChatButton);
    await wait(() => evaluate(one(oldChatButton) + '?.getAttribute("aria-current")==="true" && document.querySelector(".message-list")?.textContent.includes("Fixture request 1")'), 'Restored chat view');
    const retried = await runTurn('历史重试', () => click(labelled('重试此消息')));
    contains(retried.all, plugin[1], false); contains(retried.system, plugin[0], false); contains(retried.system, managed[0], false);
    assert.equal((await saved()).skillsEnabled, true);
    note('关闭后恢复聊天并重试不携带插件，个人技能仍可选', { project: 'alpha', checkedInSkillCenter: true, retriedRequest: true, remainedInstalled: true });

    const priorRequests = turn.requests.length;
    const stale = { requestId: 'cececece-1111-4111-8111-aaaaaaaaaaaa', conversationId: oldChat, prompt: 'Stale plugin selection', executionEnabled: true, model, skillId: cached.id, skill: cached.content, messages: [] };
    const rejected = await evaluate(`(async()=>{
      const s=await window.scodex.getAppState(), request=${quote(stale)};
      const chat=s.library.conversations.find(c=>c.id===request.conversationId);
      if(!chat)throw Error('Isolated chat is not saved');
      let resolve, timer;
      const terminal=new Promise(done=>{resolve=done});
      const unsubscribe=window.scodex.onChatEvent(event=>{
        if(event.requestId===request.requestId && ['error','complete','cancelled'].includes(event.type)) resolve(event);
      });
      try {
        await window.scodex.sendMessage({...request,projectId:chat.projectId || ''});
        return await Promise.race([terminal,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('No terminal chat event')),5000)})]);
      } finally {clearTimeout(timer);unsubscribe()}
    })()`);
    assert.equal(rejected.type, 'error'); assert.match(rejected.message, /所选技能已停用/);
    assert.equal(turn.requests.length, priorRequests);
    await newChat();
    const discovered = await runTurn('关闭后的技能目录', () => submit('PDF fixture request 2'), [
      ['skill_search', {}], ['skill_open', { skill_id: cached.id }], ['skill_open', { skill_id: personalSkill.id }],
    ]);
    contains(discovered.system, plugin[0], false); contains(discovered.all, plugin[1], false);
    const results = quote(discovered.final);
    assert.ok(discovered.final[0]?.entries?.some(item => item.id === personalSkill.id));
    assert.ok(!discovered.final[0]?.entries?.some(item => item.id === cached.id || item.id === managedSkill.id));
    contains(results, '请先 skill_search 选择当前可用'); contains(results, personal[1]);
    note('真实主进程拒绝过期插件选择，自动发现和加载受控', { project: 'alpha', directIpcRejectedBeforeModel: true, automaticAliasExcluded: true, discoveryExcludedBothPluginSources: true, personalLoaded: true });

    await stop(); await launch(); await switchProject('beta');
    await openGeneral(); await checked(false); assert.equal((await saved()).pluginsEnabled, false); await goHome();
    const betaSkill = (await evaluate('window.scodex.listSkills()')).find(item => item.name === projectSkills.beta[0]); assert.ok(betaSkill);
    const restoredOff = await runTurn('乙项目重启关闭', () => submit('Fixture request 3'), [['skill_open', { skill_id: betaSkill.id }]]);
    contains(restoredOff.system, projectSkills.beta[0]); contains(restoredOff.system, projectSkills.alpha[0], false); contains(restoredOff.system, managed[0], false); contains(restoredOff.all, plugin[1], false);
    contains(quote(restoredOff.final), projectSkills.beta[1]);
    const packs = await evaluate('window.scodex.listPlugins()');
    assert.ok(packs.some(item => item.name === 'cached')); assert.ok(packs.some(item => item.name === 'managed' && item.enabled));
    note('重启后乙保持关闭，实际加载乙项目技能', { project: 'beta', disabledAfterRestart: true, ownSkillLoaded: true, pluginInventoryRetained: true });

    await openGeneral(); await setPlugins(true, true); await stop(); await launch(); await switchProject('alpha');
    await openGeneral(); await checked(true); assert.equal((await saved()).pluginsEnabled, true); await goHome(); await newChat();
    const restoredOn = await runTurn('甲项目重启开启', () => submit('PDF fixture request 4'), [['skill_open', { skill_id: managedSkill.id }]]);
    contains(restoredOn.system, plugin[1]); contains(quote(restoredOn.final), managed[1]);
    assert.equal(await fs.readFile(cache.file, 'utf8'), cache.content);
    assert.equal(await fs.readFile(managedFile.file, 'utf8'), managedFile.content);
    assert.equal(await fs.readFile(path.join(profile, 'plugin-marketplace.json'), 'utf8'), marketState);
    note('键盘重新开启，重启后两种插件恢复且安装资料不变', { project: 'alpha', enabledAfterRestart: true, cachedAndManagedLoaded: true, packageBytesPreserved: true });

    await openGeneral();
    await page.command('Emulation.setDeviceMetricsOverride', { width: 880, height: 700, deviceScaleFactor: 1, mobile: false });
    const layout = await evaluate('(()=>{const e=' + one(toggle) + ';e.scrollIntoView({block:"center",behavior:"instant"}); const r=e.closest(".settings-row").getBoundingClientRect(), c=e.getBoundingClientRect();return {rowVisible:r.top>=0&&r.bottom<=innerHeight, switchVisible:c.left>=r.left&&c.right<=Math.min(r.right,innerWidth), keyboardReachable:e.tabIndex===0}})()');
    assert.deepEqual(layout, { rowVisible: true, switchVisible: true, keyboardReachable: true });
    screenshot = (await page.command('Page.captureScreenshot', { format: 'png' })).data;
  } finally {
    try { await stop(); }
    finally {
      if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
      if (!app?.pid || app.exitCode !== null || app.signalCode !== null) {
        const real = await fs.realpath(fixture);
        assert.equal(path.dirname(real), temp); assert.ok(path.basename(real).startsWith('sdx-plugins-'));
        await fs.rm(real, { recursive: true });
        report.fixtureCleaned = true;
      }
    }
  }
  report.status = '成功';
  report.hashes = { exe: await digest(executable), asar: await digest(path.join(path.dirname(executable), 'resources', 'app.asar')) };
  const output = await fs.mkdtemp(path.resolve(__dirname, '../release/round-1.3.81/plugin-availability-ui-'));
  report.screenshot = 'general-plugins-880x700.png';
  await fs.writeFile(path.join(output, report.screenshot), Buffer.from(screenshot, 'base64'), { flag: 'wx' });
  await fs.writeFile(path.join(output, 'actual-ui.json'), quote(report, null, 2) + '\n', { flag: 'wx' });
  console.log(path.join(output, 'actual-ui.json'));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
