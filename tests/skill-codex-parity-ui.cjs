// Actual Electron Skill parity UI checks with isolated profile and local renderer.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { build, preview: serve } = require('vite');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const argumentValue = (name) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
const candidate = argumentValue('--candidate') ? path.resolve(argumentValue('--candidate')) : null;
const output = path.resolve(argumentValue('--output') || path.join(root, 'release', 'codex-skill-parity-1.3.225-20261219', candidate ? 'candidate-skill-ui' : 'skill-ui'));
const fixture = path.join(os.tmpdir(), 'scodex-skill-ui-' + crypto.randomUUID());
const profile = path.join(fixture, 'profile');
const home = path.join(fixture, 'codex-home');
const workspace = path.join(fixture, 'workspace');
const report = { status: 'running', version: require('../package.json').version, output, fixture, candidate, checks: [] };
let app, socket, page, preview;
const json = JSON.stringify;
const check = (name, evidence) => { report.checks.push({ name, status: 'passed', evidence }); console.log('PASS ' + name); };
async function evaluate(expression) {
  const result = await page.command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result?.value;
}
async function visible(selector) { return evaluate(`Boolean(document.querySelector(${json(selector)})?.checkVisibility?.({visibilityProperty:true}) ?? document.querySelector(${json(selector)}))`); }
async function setDraft(text, caret = text.length) {
  await evaluate(`(()=>{const e=document.querySelector('[aria-label="输入工作内容"]');if(!e)throw Error('composer missing');e.focus();e.select();return true})()`);
  await key('Backspace', 'Backspace', 8);
  await wait(() => evaluate('document.querySelector(\'[aria-label="输入工作内容"]\')?.value === ""'), 'clear draft');
  if (text) await page.command('Input.insertText', { text });
  await wait(() => evaluate(`document.querySelector('[aria-label="输入工作内容"]')?.value === ${json(text)}`), 'draft value');
  await evaluate(`(()=>{const e=document.querySelector('[aria-label="输入工作内容"]');e.focus();return true})()`);
  for (let index = text.length; index > caret; index -= 1) await key('ArrowLeft', 'ArrowLeft', 37);
  await wait(() => evaluate('document.activeElement?.getAttribute("aria-label")==="输入工作内容"'), 'composer focus');
}
async function key(key, code = key, codepoint = 0) {
  await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: codepoint || undefined });
  await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: codepoint || undefined });
}
async function click(selector) { await wait(() => evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e||e.disabled)return false;e.click();return true})()`), 'click ' + selector); }
async function launch() {
  const port = await freePort();
  let origin = null;
  const environment = { ...process.env, APPDATA: path.join(fixture, 'appdata'), LOCALAPPDATA: path.join(fixture, 'localappdata'), SCODEX_HOME: home, CODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference') };
  if (candidate) {
    app = spawn(candidate, ['--remote-debugging-port=' + port, '--scodex-profile=' + profile, '--user-data-dir=' + profile, '--scodex-home=' + home, '--disable-gpu', '--disable-background-networking'], { cwd: path.dirname(candidate), windowsHide: true, stdio: 'ignore', env: environment });
  } else {
    const renderer = path.join(fixture, 'renderer');
    await build({ root, build: { outDir: renderer, emptyOutDir: true } });
    preview = await serve({ root, preview: { host: '127.0.0.1', port: 0, strictPort: true }, build: { outDir: renderer } });
    origin = 'http://127.0.0.1:' + preview.httpServer.address().port + '/';
    const launcher = path.join(fixture, 'launcher');
    await fs.mkdir(launcher, { recursive: true });
    await fs.writeFile(path.join(launcher, 'package.json'), json({ name: 'skill-ui-fixture', version: '1.0.0', main: 'start.cjs' }));
    await fs.writeFile(path.join(launcher, 'start.cjs'), `const {BrowserWindow}=require('electron');const load=BrowserWindow.prototype.loadURL;BrowserWindow.prototype.loadURL=function(url,...args){const p=new URL(url);if(p.origin==='http://127.0.0.1:4178'){url=${json(origin)}+p.pathname.slice(1)+p.search;}return load.call(this,url,...args)};require(${json(path.join(root,'electron/main.cjs'))});`);
    app = spawn(require('electron'), [launcher, '--remote-debugging-port=' + port, '--scodex-profile=' + profile, '--user-data-dir=' + profile, '--scodex-home=' + home, '--disable-gpu', '--disable-background-networking'], { cwd: fixture, windowsHide: true, stdio: 'ignore', env: environment });
  }
  const tab = await wait(async () => {
    if (app.exitCode !== null) throw Error('Electron exited ' + app.exitCode);
    const list = await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json());
    return list.find(item => item.type === 'page' && (origin ? item.url.startsWith(origin) : !item.url.startsWith('devtools://') && !item.url.startsWith('chrome-error://')));
  }, 'Electron startup', 60000);
  socket = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); }); page = connect(socket);
  await wait(() => visible('[aria-label="输入工作内容"]'), 'composer ready', 30000);
}
async function quit() { if (!page || app?.exitCode !== null) return; await evaluate('window.scodex.quitApp()').catch(() => {}); await wait(() => app.exitCode !== null, 'app exit', 25000).catch(() => {}); socket?.close(); }
async function main() {
  try {
    await fs.mkdir(path.join(home, 'skills', 'pdf-reading', 'agents'), { recursive: true });
    await fs.mkdir(path.join(home, 'skills', 'code-generation', 'agents'), { recursive: true });
    await fs.mkdir(workspace, { recursive: true }); await fs.mkdir(profile, { recursive: true });
    await fs.writeFile(path.join(home, 'skills', 'pdf-reading', 'SKILL.md'), '---\nname: pdf-reading\nname_zh: PDF读取\ndescription: 读取 PDF 文件并提取关键内容。\n---\n技能正文\n');
    await fs.writeFile(path.join(home, 'skills', 'pdf-reading', 'agents', 'openai.yaml'), 'interface:\n  display_name: PDF读取\n  short_description: 读取 PDF\n  default_prompt: 只读提取当前 PDF 的关键内容\npolicy:\n  allow_implicit_invocation: true\n');
    await fs.writeFile(path.join(home, 'skills', 'code-generation', 'SKILL.md'), '---\nname: code-generation\ndescription: 生成和修改代码。\n---\n代码技能正文\n');
    await fs.writeFile(path.join(home, 'skills', 'code-generation', 'agents', 'openai.yaml'), 'interface:\n  display_name: 代码生成\n  short_description: 生成代码\npolicy:\n  allow_implicit_invocation: false\n');
    await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: workspace, activeProjectId: 'fixture-project', projects: [{ id: 'fixture-project', name: 'Fixture', path: workspace }], preferences: { contextAccess: 'full', skillsEnabled: true, disabledSkillIds: [], themeMode: 'light', browserPanelOpen: false, railCollapsed: false } }));
    await fs.mkdir(path.join(home, 'bin'), { recursive: true }); await fs.writeFile(path.join(home, 'AGENTS.md'), '隔离规则\n');
    await launch();
    const skills = await wait(async () => { const list = await evaluate('window.scodex.listSkills()'); return Array.isArray(list) && list.some(item => item.name === 'pdf-reading') && list.some(item => item.name === 'code-generation') ? list : false; }, 'skills discovered', 30000);
    check('隔离目录发现完整 Skill 元数据', skills.filter(item => ['pdf-reading','code-generation'].includes(item.name)).map(item => ({ name: item.name, allowImplicitInvocation: item.allowImplicitInvocation, defaultPrompt: item.defaultPrompt || '' })));
    await setDraft('$');
    await wait(() => evaluate('document.querySelectorAll(".composer-skill-mention-list [role=option]").length >= 2'), 'empty dollar suggestions');
    const dollarItems = await evaluate('[...document.querySelectorAll(".composer-skill-mention-list [role=option]")].map(e=>e.textContent)');
    assert.ok(dollarItems.every(text => text.includes('$') && !text.includes('$$')));
    check('空 $ 查询显示技能候选且只保留单美元标记', dollarItems.filter(item => item.includes('pdf-reading') || item.includes('code-generation')));
    await setDraft('$pdf-r');
    await wait(() => evaluate('document.querySelectorAll(".composer-skill-mention-list [role=option]").length === 1'), 'filtered dollar suggestions');
    await key('Enter', 'Enter', 13);
    await wait(() => evaluate(`document.querySelector('[aria-label="输入工作内容"]')?.value === ${json('$pdf-reading ')}`), 'selected dollar skill');
    assert.equal(await evaluate('Boolean(document.querySelector(".composer-skill-target"))'), true);
    check('Enter 选择技能并启用本轮 Skill', { value: await evaluate(`document.querySelector('[aria-label="输入工作内容"]')?.value`) });
    const middle = '前文 $pdf-r后文';
    await setDraft(middle, 9);



    await wait(() => evaluate('document.querySelectorAll(".composer-skill-mention-list [role=option]").length === 1'), 'middle caret suggestions');
    await click('.composer-skill-mention-list [role=option]');
    await wait(() => evaluate(`document.querySelector('[aria-label="输入工作内容"]')?.value === ${json('前文 $pdf-reading 后文')}`), 'middle caret replacement');
    check('光标位于正文中间时只替换当前 Skill 标记', { value: await evaluate(`document.querySelector('[aria-label="输入工作内容"]')?.value`) });
    await setDraft('```\n$pdf'); await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(await evaluate('document.querySelectorAll(".composer-skill-mention-list [role=option]").length'), 0);
    check('代码围栏中的 $ 不触发 Skill 候选', {});
    await click('[aria-label="添加工具和上下文"]');
    await wait(() => evaluate('document.querySelector(".composer-popover")?.textContent.includes("插件中心")'), 'plugin command');
    await evaluate(`(()=>{const e=[...document.querySelectorAll('.composer-menu-item')].find(x=>x.textContent.includes('插件中心'));if(!e)throw Error('plugin center missing');e.click();return true})()`);

    await evaluate(`(()=>{const e=[...document.querySelectorAll('.extension-sidebar > button')].find(x=>x.textContent.includes('技能'));if(!e)throw Error('skills tab missing');e.click();return true})()`);
    await wait(() => evaluate('document.querySelector(".skills-center-content")?.textContent.includes("代码生成")'), 'skill center');
    await click('[aria-label="重新读取本地能力"]');
    await wait(() => evaluate('document.querySelector(".skills-center-content")?.textContent.includes("读取")'), 'refreshed fixture skill');
    await evaluate(`(()=>{const e=document.querySelector('[aria-label="搜索技能"]');if(!e)throw Error('skill search missing');e.focus();e.select();return true})()`);
    await page.command('Input.insertText', { text: '关键内容' });
    await wait(() => evaluate('document.querySelectorAll(".skills-center-row").length === 1'), 'filtered fixture row');
    await click('.skills-center-open');
    await wait(() => evaluate('document.querySelector(".skills-center-detail")?.textContent.includes("调用方式")'), 'skill detail');
    const detail = await evaluate('document.querySelector(".skills-center-detail")?.textContent');
    assert.match(detail, /自动选择与显式调用/); assert.match(detail, /只读提取当前 PDF/); assert.match(detail, /来源/);
    check('技能详情展示来源、调用方式和推荐提示', detail.slice(0, 500));
    report.status = 'passed';
  } catch (error) { report.status = 'failed'; report.error = error.stack; console.error(error); process.exitCode = 1; }
  finally { await quit(); await preview?.close(); await fs.mkdir(output, { recursive: true }); await fs.writeFile(path.join(output, 'report.json'), json(report, null, 2) + '\n'); console.log('RESULT ' + report.status); }
}
main();