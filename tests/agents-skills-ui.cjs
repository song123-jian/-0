'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const root = path.resolve(__dirname, '..');
const output = path.resolve(process.argv[2] || path.join(root, 'release', 'agents-skills-ui', randomUUID()));
const json = JSON.stringify;
const composer = 'textarea[aria-label="输入工作内容"]';
const verificationCommand = 'node --test check.cjs';
const report = { status: 'running', version: require('../package.json').version, entrance: 'source-electron',
  checks: [], limits: ['使用本机回环模型响应，技能候选文件由隔离启动器替代系统文件选择器返回。其他界面、IPC、权限、命令与文件写入走实际入口。'] };
let fixture, profile, home, reference, workspace, candidate, active, app, server, preview, socket, page, modelFailure, skillId;
const turns = new Map();

const button = label => `button[aria-label=${json(label)}]`;
const marker = 'SCODEX-PATH-RULE-UI-4621';
const reply = id => '隔离验收完成 ' + id;
const body = (version) => `---\nname: audit-fixture\nname_zh: 审计对账验收技能\ndescription: 审计 对账 审计报表核验\nmetadata:\n  version: '${version}'\n---\n只处理授权范围内的审计核验。\n`;
const metadata = `scodex:\n  checks:\n    before_tool:\n      - tools: [write_file, run_command]\n        require_files: [package.json]\n    verification:\n      command: '${verificationCommand}'\n      cwd: app\n      min_assertions: 2\n`;

async function write(base, relative, content) {
  const file = path.join(base, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content, 'utf8');
}
async function click(selector, label) {
  await wait(() => page.evaluate(`(()=>{const el=[...document.querySelectorAll(${json(selector)})].find(e=>e.checkVisibility()&&${label ? `e.textContent.trim()===${json(label)}` : 'true'});if(!el||el.disabled)return false;el.click();return true})()`), '无法点击 ' + (label || selector), 12000);
}
async function input(selector, value) {
  await page.evaluate(`(()=>{const el=document.querySelector(${json(selector)});if(!el)throw Error('没有输入框');el.focus();Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,${json(value)});el.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
}
async function content(selector, expected) {
  return wait(() => page.evaluate(`(()=>{const e=document.querySelector(${json(selector)});return e?.textContent.includes(${json(expected)})&&e.textContent})()`), expected, 15000);
}
async function check(name, action) {
  report.checks.push({ name, status: 'passed', evidence: await action() });
  console.log('PASS ' + name);
}
function send(res, tools, text) {
  const delta = tools ? { tool_calls: tools.map(([name, args], index) => ({
    index, id: randomUUID(), type: 'function', function: { name, arguments: json(args) },
  })) } : { content: text };
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
  res.end(`data: ${json({ choices: [{ index: 0, delta }] })}\n\ndata: ${json({ choices: [{ index: 0, delta: {}, finish_reason: tools ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
}
async function model(req, res) {
  if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(json({ data: [{ id: 'rules-fixture' }] })); return; }
  let text = '';
  for await (const chunk of req) text += chunk;
  const request = JSON.parse(text);
  const messages = request.messages || [];
  const promptIndex = messages.findLastIndex(item => item.role === 'user' && typeof item.content === 'string' && /AGENTS-SKILL-[A-Z]+/u.test(item.content));
  const id = messages[promptIndex]?.content?.match(/AGENTS-SKILL-[A-Z]+/u)?.[0];
  if (!id) return send(res, null, '本地连接正常。');
  const results = messages.slice(promptIndex + 1)
    .filter(item => item.role === 'tool').map(item => JSON.parse(item.content));
  const system = messages.filter(item => item.role === 'system').map(item => item.content).join('\n');
  const actions = request.tools?.map(tool => tool.function.name) || [];
  const step = results.length;
  const tool = (name, args) => send(res, [[name, args]]);
  const fileWrite = (target, skill_id) => ['write_file', { path: target, expected_hash: 'new', content: '隔离工作台真实写入\n', ...(skill_id && { skill_id }) }];
  const put = (target, skillId) => send(res, [fileWrite(target, skillId)]);
  const command = cwd => tool('run_command', { command: verificationCommand, cwd, skill_id: skillId, timeout_ms: 15000 });
  turns.set(id, results);
  assert.ok(system.includes('SCODEX-PROJECT-AGENT-UI'));
  assert.ok(system.includes('SCODEX-PERSONAL-AGENT-UI'));
  assert.ok(!system.includes(marker), 'path rules must stay outside the general system instructions');
  assert.ok(actions.includes('write_file'));
  if (id.endsWith('-RULES')) {
    const target = 'app/fixture-result.txt';
    const queued = 'app/queued-result.txt';
    if (!step) return send(res, [fileWrite(target), fileWrite(queued)]);
    if (step === 2) {
      for (const result of results) {
        assert.equal(result.requires_instruction_review, true, JSON.stringify(results));
        assert.deepEqual(result.instructions.map(row => row.path), ['.scodex/rules/app.md', 'app/AGENTS.override.md']);
        assert.match(result.instructions[0].content, new RegExp(marker));
      }
      for (const file of [target, queued]) await assert.rejects(fs.access(path.join(workspace, file)), { code: 'ENOENT' });
      return put(target);
    }
    if (step === 3) { assert.equal(results[2].ok, true); return put('app/generated/excluded.txt'); }
    if (step === 4) {
      assert.equal(results[3].ok, true);
      assert.ok(!json(results[3]).includes(marker));
      return tool('read_file', { path: target });
    }
    if (step === 5) { assert.equal(results[4].ok, true); return tool('read_file', { path: 'app/generated/excluded.txt' }); }
    assert.equal(results[5].ok, true);
  } else {
    assert.ok(actions.includes('skill_open') && actions.includes('run_command'));
    if (!step) return tool('skill_open', { skill_id: skillId });
    assert.equal(results[0].skill_checks.verification.minAssertions, 2);
    if (id.endsWith('-BLOCKED')) {
      if (step === 1) return put('must-not-write.txt', skillId);
      if (step === 2) { assert.match(results[1].error, /技能前置检查.*package\.json/u); return command('app'); }
      if (results.at(-1).requires_instruction_review && step === 3) {
        assert.deepEqual(results[2].instructions.map(row => row.path), ['app/AGENTS.override.md']);
        return command('app');
      }
      assert.match(results.at(-1).error, /技能前置检查.*package\.json/u);
    } else {
      const file = id.endsWith('-VERIFIED') ? 'verified-note.txt' : 'pending-note.txt';
      if (step === 1) return put(file, skillId);
      if (step === 2) { assert.equal(results[1].ok, true); return tool('read_file', { path: file }); }
      if (step === 3) { assert.equal(results[2].ok, true); return command(id.endsWith('-VERIFIED') ? 'app' : '.'); }
      if (results.at(-1).requires_instruction_review && step === 4 && id.endsWith('-VERIFIED')) {
        assert.deepEqual(results[3].instructions.map(row => row.path), ['app/AGENTS.override.md']);
        return command('app');
      }
      assert.equal(results.at(-1).exitCode, 0);
      assert.match(results.at(-1).output, /pass\s+2/u);
    }
  }
  return send(res, null, reply(id));
}

async function launch(origin, launcher) {
  const port = await freePort();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:SCODEX_|CODEX_)|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|ACCESS_KEY|PRIVATE_KEY/i.test(key)));
  Object.assign(env, { APPDATA: path.join(fixture, 'appdata'), LOCALAPPDATA: path.join(fixture, 'localappdata'),
    CODEX_HOME: home, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: reference, SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') });
  app = spawn(require('electron'), [launcher, `--remote-debugging-port=${port}`, `--scodex-profile=${profile}`, `--user-data-dir=${profile}`,
    `--scodex-home=${home}`, '--disable-gpu', '--disable-background-networking'], { env, cwd: fixture, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let errors = '';
  app.stderr.on('data', chunk => { errors = (errors + chunk.toString()).slice(-4000); });
  const target = await wait(async () => {
    if (app.exitCode !== null) throw Error(`隔离程序退出 ${app.exitCode}\n${errors}`);
    return (await fetch(`http://127.0.0.1:${port}/json/list`).then(res => res.json())).find(tab => tab.type === 'page' && tab.url.startsWith(origin));
  }, '源码 Electron 启动', 45000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket);
  await wait(() => page.evaluate(`document.documentElement.dataset.workbenchReady==='true' && Boolean(document.querySelector(${json(composer)}))`), '桌面可用', 30000);
  const state = await page.evaluate('window.scodex.getAppState().then(({userDataPath,version,activeProjectId})=>({userDataPath,version,activeProjectId}))');
  assert.equal(path.resolve(state.userDataPath), profile);
  assert.equal(state.version, report.version);
  assert.equal(state.activeProjectId, 'check-project');
}
async function quit() {
  if (page && app?.exitCode === null) {
    await page.evaluate('window.scodex.quitApp()').catch(() => {});
    await wait(() => app.exitCode !== null, '隔离桌面正常退出', 12000);
  }
  socket?.close();
}
async function openSkill() {
  await click(button('添加工具和上下文'));
  await click('.composer-menu-item[title^="插件中心"]');
  await wait(() => page.evaluate(`(()=>{const item=[...document.querySelectorAll('.extension-sidebar > button')].find(e=>e.textContent.trim().startsWith('技能'));if(!item)return false;item.click();return true})()`), '进入技能库');
  await input('[aria-label="搜索技能"]', '审计对账验收技能');
  await click('.skills-center-open');
  await content('.skills-center-detail', '审计对账验收技能');
}
async function submit(id) {
  await click('[data-app-menu-id="file"]');
  await click('[data-menu-action="new-chat"]');
  await wait(() => page.evaluate(`document.activeElement === document.querySelector(${json(composer)}) && Boolean(document.querySelector('.draft-project-trigger:not([disabled])'))`), '草稿已就绪');
  if (!await page.evaluate('document.querySelector(".draft-project-trigger")?.textContent.includes("规则验收项目")')) {
    await click('.draft-project-trigger');
    await click('.draft-project-results button[title="规则验收项目"]');
  }
  const blocked = id.endsWith('-BLOCKED');
  const task = blocked ? '请执行项目测试和文件前置检查。缺少必要文件时停止并报告原因。'
    : id.endsWith('-RULES') ? '请创建指定的两个文本文件，并逐一回读。' : '请执行项目测试，按要求创建文本文件并核验结果。';
  await input(composer, `${id} ${task}`);
  await click(button('发送消息'));
  await wait(async () => {
    if (modelFailure) throw modelFailure;
    if (blocked && (turns.get(id)?.length || 0) < 3) return false;
    return page.evaluate(`document.querySelector('.message-list')?.textContent.includes(${json(blocked ? id : reply(id))}) && !document.querySelector('[aria-label="停止生成"]')`);
  }, '终态 ' + id, 25000).catch(async error => {
    throw new Error(error.message + '\n' + await page.evaluate('document.querySelector(".message-list")?.innerText.slice(-1200) || document.querySelector(".toast")?.innerText || ""'), { cause: error });
  });
  return wait(async () => {
    const library = JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8'));
    const messages = library.conversations.find(chat => chat.messages.some(row => row.role === 'user' && row.content?.includes(id)))?.messages;
    const message = messages?.findLast(row => row.role === 'assistant' && !row.pending && (blocked ? row.operations?.length : row.content?.includes(reply(id))));
    return message?.operations || false;
  }, '真实活动记录 ' + id);
}

async function main() {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-agents-skills-ui-'));
  [profile, home, reference, workspace, candidate] = ['profile', 'home', 'reference', 'workspace', 'candidate'].map(name => path.join(fixture, name));
  active = path.join(reference, 'skills', 'audit-fixture');
  for (const [base, version, ref] of [[active, '1.0.0', '旧核对资料'], [candidate, '2.0.0', '新核对资料']]) {
    await write(base, 'SKILL.md', body(version)); await write(base, 'agents/openai.yaml', metadata);
    await write(base, 'references/checklist.md', ref);
  }
  await write(active, 'remove.md', '更新应移除'); await write(candidate, 'new.md', '更新应加入');
  await write(workspace, 'AGENTS.md', 'SCODEX-PROJECT-AGENT-UI');
  await write(home, 'AGENTS.md', 'SCODEX-PERSONAL-AGENT-UI');
  await write(workspace, 'app/AGENTS.md', 'SCODEX-DIRECTORY-ORDINARY-NOT-LOADED');
  await write(workspace, 'app/AGENTS.override.md', 'SCODEX-DIRECTORY-OVERRIDE-UI');
  await write(workspace, '.scodex/rules/app.md', `---\npaths: ['app/**/*.txt']\nexclude: ['app/generated/**']\n---\n${marker}\n`);
  await write(workspace, '.codex/skills/audit-generic/SKILL.md', '---\nname: audit-generic\nname_zh: 审计清单\ndescription: 审计 检查清单\n---\n一般审计清单。\n');
  const tests = `const test = require('node:test'); const assert = require('node:assert/strict');\ntest('one', () => assert.equal(1 + 1, 2));\ntest('two', () => assert.equal(2 + 2, 4));\n`;
  await write(workspace, 'check.cjs', tests); await write(workspace, 'app/check.cjs', tests);
  await write(profile, 'settings.json', json({ workspaceRoot: workspace, projects: [{ id: 'check-project', path: workspace, name: '规则验收项目' }], activeProjectId: 'check-project',
    preferences: { contextAccess: 'full', skillsEnabled: true, codexPersonalRulesEnabled: true, codexPersonalRulesFile: path.join(workspace, 'AGENTS.md'), codexReferenceDirectory: reference, closeConfirmation: 'never', trayEnabled: false, browserPanelOpen: false } }));
  await write(home, 'codex-settings.json', json({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true,
    networkDomains: ['127.0.0.1'], workspaceDependencies: false }));
  const { build, preview: startPreview } = await import('vite');
  const outDir = path.join(fixture, 'renderer');
  await build({ root, build: { outDir, emptyOutDir: true } });
  preview = await startPreview({ root, preview: { host: '127.0.0.1', port: 0, strictPort: true }, build: { outDir } });
  const origin = `http://127.0.0.1:${preview.httpServer.address().port}/`, launcher = path.join(fixture, 'launcher');
  await write(launcher, 'package.json', json({ name: 'agents-skills-ui', version: report.version, main: 'main.cjs' }));
  await write(launcher, 'main.cjs', `const { BrowserWindow, dialog } = require('electron');
const load = BrowserWindow.prototype.loadURL;
BrowserWindow.prototype.loadURL = function(url, ...args) { const location = new URL(url); return load.call(this, location.origin === 'http://127.0.0.1:4178' ? ${json(origin)} + location.pathname.slice(1) + location.search + location.hash : url, ...args); };
const picker = dialog.showOpenDialog;
dialog.showOpenDialog = function(win, options) { return options?.title === '选择要更新的 Skill 来源' ? Promise.resolve({ canceled: false, filePaths: [${json(path.join(candidate, 'SKILL.md'))}] }) : picker.call(this, win, options); };
require(${json(path.join(root, 'electron/main.cjs'))});`);
  server = http.createServer((req, res) => model(req, res).catch(error => { modelFailure = error; console.error(error.stack); res.writeHead(500); res.end('{}'); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await launch(origin, launcher);
  const modelConfig = { name: '隔离规则与技能模型', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'fixture-only',
    model: 'rules-fixture', models: ['rules-fixture'], toolProtocol: 'native', retryLimit: 0 };
  await page.evaluate(`window.scodex.saveModelConnection(${json(modelConfig)})`);
  await page.command('Page.reload');
  await wait(() => page.evaluate('document.documentElement.dataset.workbenchReady==="true"'), '已读取隔离配置');
  const skills = await page.evaluate('window.scodex.listSkills()');
  assert.ok(skills.every(item => path.relative(fixture, item.absolutePath).split(path.sep)[0] !== '..'), '技能清单只含隔离目录内的来源');
  const skill = skills.find(row => row.name === 'audit-fixture');
  assert.ok(skill?.manageable, json(skills.map(item => ({ name: item.name, source: item.sourceLabel, manageable: item.manageable }))));
  skillId = skill.id;

  await check('规则诊断展示路径命中、同目录覆盖和排除原因', async () => {
    await click('[aria-label="设置"]'); await click('.settings-category', '配置');
    const selector = 'input[placeholder="例如 src/index.js"]';
    await input(selector, 'app/fixture-result.txt'); await click('.integration-actions button', '查看当前生效规则');
    const loaded = await content('[aria-label="规则诊断结果"]', 'app/**/*.txt');
    assert.ok(loaded.indexOf('现有个人规则') < loaded.indexOf('Scodex 个人规则') && loaded.indexOf('Scodex 个人规则') < loaded.indexOf('目标路径规则') && loaded.indexOf('目标路径规则') < loaded.indexOf('子目录规则'));
    assert.match(loaded, /AGENTS\.override\.md|覆盖/u);
    await input(selector, 'app/generated/excluded.txt'); await click('.integration-actions button', '查看当前生效规则');
    assert.doesNotMatch(await content('[aria-label="规则诊断结果"]', '命中排除路径'), /目标路径规则/u);
    return { order: ['codex-personal', 'personal', 'path', 'directory'], override: true, excluded: 'app/generated/**' };
  });
  await check('同一回复中的命中写入均先披露规则，排除文件照常写入', async () => {
    const operations = await submit('AGENTS-SKILL-RULES');
    const deferred = operations.filter(row => row.name === 'write_file' && row.status === 'deferred').length;
    assert.equal(deferred, 2);
    assert.match(await fs.readFile(path.join(workspace, 'app/fixture-result.txt'), 'utf8'), /真实写入/);
    assert.match(await fs.readFile(path.join(workspace, 'app/generated/excluded.txt'), 'utf8'), /真实写入/);
    await assert.rejects(fs.access(path.join(workspace, 'app/queued-result.txt')), { code: 'ENOENT' });
    return { deferred, targets: turns.get('AGENTS-SKILL-RULES').slice(2, 4).map(item => item.path) };
  });
  await check('Skill 前置缺失时真实写入与命令均被阻止', async () => {
    const operations = await submit('AGENTS-SKILL-BLOCKED');
    await assert.rejects(fs.access(path.join(workspace, 'must-not-write.txt')), { code: 'ENOENT' });
    assert.equal(operations.filter(row => (row.name === 'write_file' || row.name === 'run_command') && row.status === 'failed').length, 2,
      json(operations.map(({ name, status, output }) => ({ name, status, output: output?.slice(0, 160) }))));
    const activity = await page.evaluate('document.querySelector(".message-list")?.innerText');
    assert.doesNotMatch(activity, /已修改文件|运行了命令/u);
    assert.ok(!operations.some(row => row.name === 'skill_applied' || row.name === 'skill_verified'));
    return { blocked: ['write_file', 'run_command'] };
  });
  await write(workspace, 'package.json', '{"name":"agents-skills-ui","private":true}');
  await check('实际指定目录命令通过两项才产生 Skill 验证回执', async () => {
    const operations = await submit('AGENTS-SKILL-VERIFIED');
    const verified = operations.find(row => row.name === 'skill_verified');
    assert.equal(verified?.skillProof?.assertions, 2);
    assert.ok(operations.some(row => row.name === 'skill_applied'));
    assert.match(await fs.readFile(path.join(workspace, 'verified-note.txt'), 'utf8'), /真实写入/);
    return { assertions: 2, command: verificationCommand, cwd: 'app' };
  });
  await check('同一命令从其他目录通过时仍明确提示缺少指定证据', async () => {
    const operations = await submit('AGENTS-SKILL-PENDING');
    assert.equal(operations.find(row => row.name === 'skill_verification_pending')?.status, 'deferred');
    assert.ok(operations.some(row => row.name === 'run_command' && row.exitCode === 0));
    assert.ok(!operations.some(row => row.name === 'skill_verified'));
    return { exitCode: 0, receipt: 'pending' };
  });
  await check('正反例评测与排名依据在桌面返回', async () => {
    await openSkill(); await click('.skill-match-panel summary', '匹配评测');
    await input('.skill-match-panel textarea:first-of-type', '审计 对账');
    await input('.skill-match-panel label:nth-of-type(2) textarea', '火星天文望远镜');
    await click('.skill-match-panel button', '运行匹配评测');
    const result = await content('[aria-label="技能匹配评测结果"]', '反例误入前三 0/1');
    assert.match(result, /正例首位 1\/1 · 前三 1\/1/u);
    assert.match(result, /审计对账验收技能.*显示名命中.*审计清单/u);
    await click('[aria-label="技能匹配评测结果"] li:first-child > details > summary');
    assert.ok(await page.evaluate('document.querySelector(\'[aria-label="技能匹配评测结果"] details[open]\')?.innerText.includes("用途包含完整词组")'));
    return { positiveTop1: 1, positiveTop3: 1, negativeTop3: 0 };
  });
  await check('更新先预览，取消不写入，确认后回读完整包', async () => {
    const panel = '.skill-version-panel';
    const ref = path.join(active, 'references', 'checklist.md');
    await click(`${panel} button`, '预览本地更新');
    const diff = await content('.skill-version-preview', 'references/checklist.md');
    assert.match(diff, /1\.0\.0.*2\.0\.0/su); assert.match(diff, /新增 1 项 · 修改 2 项 · 移除 1 项/u);
    assert.equal(await fs.readFile(ref, 'utf8'), '旧核对资料');
    await click(`${panel} button`, '取消预览');
    assert.equal(await fs.readFile(ref, 'utf8'), '旧核对资料');
    await click(`${panel} button`, '预览本地更新'); await click(`${panel} button`, '确认更新');
    await content(panel, '技能已更新');
    assert.equal(await fs.readFile(ref, 'utf8'), '新核对资料');
    assert.equal(await fs.readFile(path.join(active, 'new.md'), 'utf8'), '更新应加入');
    await assert.rejects(fs.access(path.join(active, 'remove.md')), { code: 'ENOENT' });
    return { before: '1.0.0', after: '2.0.0', changedReferences: true, previewCancellation: true };
  });
  await check('程序重启后历史仍可回滚，原文件、版本与列表已回读', async () => {
    await quit(); await launch(origin, launcher); await openSkill();
    const panel = '.skill-version-panel';
    await click(`${panel} button`, '查看版本历史');
    await content('[aria-label="技能版本历史"]', '1.0.0');
    await click(`${panel} button`, '预览回滚'); await content('.skill-version-preview', '回滚预览');
    await click(`${panel} button`, '确认回滚'); await content(panel, '技能已回滚');
    assert.equal(await fs.readFile(path.join(active, 'references', 'checklist.md'), 'utf8'), '旧核对资料');
    assert.equal(await fs.readFile(path.join(active, 'remove.md'), 'utf8'), '更新应移除');
    await assert.rejects(fs.access(path.join(active, 'new.md')), { code: 'ENOENT' });
    await content('[aria-label="技能版本历史"]', '2.0.0');
    const list = await page.evaluate('window.scodex.listSkills()');
    assert.equal(list.find(row => row.id === skillId)?.declaredVersion, '1.0.0');
    assert.equal(list.filter(row => row.name === 'audit-fixture').length, 1);
    return { restart: true, restored: '1.0.0', archived: '2.0.0', discoveredCopies: 1 };
  });
}

(async () => {
  try { await main(); report.status = 'passed'; }
  catch (error) { report.status = 'failed'; report.error = error.stack; console.error(error.stack); process.exitCode = 1; }
  finally {
    await quit().catch(error => { report.shutdownError = error.message; app?.kill(); });
    socket?.close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    if (preview) { preview.httpServer.closeAllConnections?.(); await preview.close(); }
    if (fixture) {
      const actual = await fs.realpath(fixture), allowed = await fs.realpath(os.tmpdir());
      assert.equal(path.dirname(actual), allowed);
      assert.ok(path.basename(actual).startsWith('scodex-agents-skills-ui-'));
      if (!app || app.exitCode !== null) {
        await fs.rm(actual, { recursive: true, force: true }).then(() => { report.fixtureRemoved = true; }).catch(error => { report.cleanupError = error.message; });
      }
      if (!report.fixtureRemoved) report.fixtureRetained = actual;
    }
    await fs.mkdir(output, { recursive: true });
    await fs.writeFile(path.join(output, 'report.json'), json(report, null, 2) + '\n', { flag: 'wx' });
    console.log(json({ status: report.status, output, count: report.checks.length }));
  }
})();
