const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');

const [exe, reportPath] = process.argv.slice(2, 4).map(item => path.resolve(item));
const preview = process.argv.includes('--app-server');
const version = require('../package.json').version;
const report = { version, exe, status: '未测试', checks: [], requests: [] };
const key = randomUUID(), model = 'editor-fixture-model', projectId = 'editor-fixture';
const original = 'const total = \r\nexport { total };\r\n', completion = 'price * quantity;\n// 计算总价';
const replacement = 'export const orderTotal = total;', other = 'export const other = 99;\n';
const nextOriginal = 'const total = 1;\r\nconsole.log(total);\r\n';
const q = JSON.stringify, sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const input = '.editor-document .cm-content', ghost = '.editor-ghost-text', rewrite = '.editor-rewrite-diff';
const toolbar = '.editor-toolbar', dirty = toolbar + ' .dirty-dot', accept = '.editor-assist-preview';
const button = label => `button[aria-label=${q(label)}]`;
const assertText = async (selector, text) => assert.ok(await visible(selector, text), `${selector} is not visibly showing ${text}`);
let fixture, workspace, profile, app, socket, page, server, held, holdNext = false;
const errors = [];
const evaluate = expression => page.evaluate(expression);
const until = (condition, label, ms) => wait(() => evaluate(condition), label, ms);
const text = () => evaluate(`Array.from(document.querySelectorAll(${q(input + ' .cm-line')})).map(e=>{const clone=e.cloneNode(true);clone.querySelectorAll(${q(ghost)}).forEach(el=>el.remove());return clone.textContent}).join(${q('\n')})`);
const file = name => path.join(workspace, name);
const disk = name => fs.readFile(file(name), 'utf8');
const exists = selector => evaluate(`Boolean(document.querySelector(${q(selector)}))`);
const visible = (selector, expected) => evaluate(`(()=>{const e=document.querySelector(${q(selector)});if(!e||!e.innerText.includes(${q(expected)}))return false;const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&Number(getComputedStyle(e).opacity)>0})()`);
const write = (name, value) => fs.writeFile(name, typeof value === 'string' ? value : q(value), { flag: 'wx' });

async function check(name, callback) {
  report.current = name;
  report.checks.push({ name, status: '成功', evidence: await callback() });
  console.log('PASS ' + name);
}
async function click(selector, label) {
  const point = await until(`(()=>{const e=[...document.querySelectorAll(${q(selector)})].find(e=>${label ? `e.textContent.trim()===${q(label)}` : 'true'});if(!e||e.disabled)return false;e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return e.contains(document.elementFromPoint(x,y)) ? {x,y} : false})()`, `Clickable ${label || selector}`);
  await page.command('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
  await page.command('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
}
async function press(key, modifiers = 0, code = key) {
  const k = { Tab: 9, Escape: 27, Home: 36, End: 35, ArrowRight: 39, ArrowDown: 40, Enter: 13 }[key] || key.toUpperCase().charCodeAt(0);
  const event = { key, code, modifiers, windowsVirtualKeyCode: k, nativeVirtualKeyCode: k };
  await page.command('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' });
  await page.command('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
}
async function focus() { await evaluate(`document.querySelector(${q(input)}).focus()`); }
async function openFiles() {
  if (await exists('.file-view')) return;
  await press('p', 2, 'KeyP');
  await until('Boolean(document.querySelector(".file-view"))', 'File view ready');
}
async function openFile(name) {
  await click(`.file-tree-item[title=${q(name)}]`);
  await until(`document.querySelector('.editor-file-label span')?.textContent===${q(name)}&&Boolean(document.querySelector(${q(input)}))`, `Open ${name}`);
}
async function caret() { await focus(); await press('Home', 2); await press('End'); }
async function suggest() { await click(button('生成光标补全')); }
async function waitGhost() { await until(`document.querySelector(${q(ghost)})?.textContent.includes("price")`, 'Completion ghost text'); }
async function screenshot(suffix) {
  const filename = reportPath.replace(/\.json$/i, '') + '-' + suffix + '.png';
  const shot = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await fs.writeFile(filename, Buffer.from(shot.data, 'base64'), { flag: 'wx' });
  return filename;
}
async function dialog(action) {
  const opened = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.removeEventListener('message', listen); reject(new Error('Missing confirmation dialog')); }, 6000);
    function listen({ data }) {
      const m = JSON.parse(data);
      if (m.method !== 'Page.javascriptDialogOpening') return;
      clearTimeout(timer); socket.removeEventListener('message', listen); resolve(m.params.message);
    }
    socket.addEventListener('message', listen);
  });
  const clicked = action();
  const prompt = await opened;
  await page.command('Page.handleJavaScriptDialog', { accept: true });
  await clicked;
  return prompt;
}
async function respond(req, res) {
  assert.equal(req.url, '/v1/chat/completions');
  assert.equal(req.headers.authorization, 'Bearer ' + key);
  let raw = '';
  for await (const bytes of req) raw += bytes;
  const body = JSON.parse(raw);
  assert.equal(body.stream, preview, 'Expected editor request to use ' + (preview ? 'App Server streaming' : 'the legacy direct endpoint'));
  assert.equal(body.tools, undefined);
  assert.equal(body.model, model);
  assert.equal(body.max_tokens, 1536);
  if (preview && !report.appServerObserved) {
    const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const { stdout } = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      `Get-CimInstance Win32_Process -Filter "ParentProcessId=${app.pid} AND Name = 'codex.exe'" | Select-Object -ExpandProperty ExecutablePath`], { windowsHide: true, timeout: 5000 });
    const codex = path.resolve(__dirname, '../../bin/codex.exe').toLowerCase();
    assert.ok(stdout.split(/\r?\n/u).some(line => line.trim().toLowerCase() === codex), 'No bundled App Server for this editor request');
    report.appServerObserved = true;
  }
  const ctx = JSON.parse(body.messages.at(-1).content);
  assert.ok(ctx.before.length <= 2048 && ctx.after.length <= 1024 && !raw.includes('editor-assist-fixture-'));
  const next = ctx.nextEdit?.original === 'const total = 1;' && ctx.nextEdit.current === 'const amount = 1;'
    ? ctx.nextEdit.candidates.find(({ line, text }) => line === 2 && text === 'console.log(total);') : null;
  report.requests.push({ kind: ctx.kind, selected: ctx.selected, instruction: ctx.instruction, ...(next && { nextLine: next.line }) });
  const send = () => {
    if (res.destroyed) return;
    res.writeHead(200, { 'content-type': 'application/json' });
    const suggestion = next ? { text: null, next: { line: next.line, text: 'console.log(amount);' } } : { text: ctx.kind === 'rewrite' ? replacement : completion };
    res.end(q({ choices: [{ message: { content: q(suggestion) }, finish_reason: 'stop' }] }));
  };
  if (holdNext) { holdNext = false; held = { send, res }; }
  else send();
}

async function run() {
  const output = path.dirname(reportPath);
  fixture = await fs.mkdtemp(path.join(output, 'editor-assist-fixture-'));
  report.fixture = fixture;
  profile = path.join(fixture, 'profile'); workspace = path.join(fixture, 'workspace');
  const home = path.join(fixture, 'home');
  for (const dir of [profile, workspace, home, 'agents', 'reference'].map(dir => path.resolve(fixture, dir))) await fs.mkdir(dir);
  await write(file('total.js'), original);
  await write(file('other.js'), other);
  await write(file('next.js'), nextOriginal);
  await write(file('.env'), 'FIXTURE=not-a-real-credential\n');
  await write(path.join(profile, 'settings.json'), { workspaceRoot: workspace, projects: [{ id: projectId, name: '编辑器验收', path: workspace }], activeProjectId: projectId,
    preferences: { contextAccess: 'manual', browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'never', notifyOnComplete: false } });
  const when = new Date().toISOString(), chatId = 'editor-fixture-chat';
  await write(path.join(profile, 'conversations.json'), { version: 2, activeId: chatId, conversations: [{ id: chatId, projectId,
    title: '测试代码片段', mode: 'answer', createdAt: when, updatedAt: when, messages: [
      { id: 'snippet-user', role: 'user', content: '只展示一个代码片段。', createdAt: when },
      { id: 'snippet-assistant', role: 'assistant', content: '```js\nconst fromChat = 7;\n```', createdAt: when },
    ] }] });
  await write(path.join(home, 'codex-settings.json'), { sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, workspaceDependencies: false });
  report.asarSha256 = createHash('sha256').update(await fs.readFile(path.join(path.dirname(exe), 'resources', 'app.asar'))).digest('hex').toUpperCase();
  server = http.createServer((req, res) => { void respond(req, res).catch(error => { errors.push(error.message); res.writeHead(500); res.end('{}'); }); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = await freePort();
  app = spawn(exe, [`--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, '--disable-gpu'], {
    cwd: output, windowsHide: true, stdio: 'ignore', env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'SCODEX_TASK_ENGINE')),
      SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') },
  });
  const target = await wait(async () => {
    if (app.exitCode !== null) throw new Error('Editor fixture exited: ' + app.exitCode);
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json());
    return targets.find(item => item.type === 'page' && item.url.startsWith('file:') && item.url.endsWith('/index.html'));
  }, 'Formal editor renderer', 45000);
  socket = new WebSocket(target.webSocketDebuggerUrl); await once(socket, 'open'); page = connect(socket);
  await page.command('Page.enable');
  await page.command('Page.bringToFront');
  await page.command('Emulation.setDeviceMetricsOverride', { width: 1064, height: 680, deviceScaleFactor: 1, mobile: false });
  await until('Boolean(document.querySelector(".app-menu-bar"))', 'Initial user interface');
  const config = { name: '编辑器本机模型验收', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model, models: [model], apiKey: key, toolProtocol: 'native' };
  for (const mode of MODEL_MODES) config[modeField(mode.id, 'routeEnabled')] = mode.id === 'main';
  await evaluate(`window.scodex.saveModelConnection(${q(config)}).then(()=>true)`);
  await page.command('Page.reload');
  await until(`window.scodex?.getAppState().then(s=>s.version===${q(version)}&&s.activeProjectId===${q(projectId)})`, 'Matching formal version and fixture project');
  await until('Boolean(document.querySelector(".app-menu-bar"))', 'App shell after reload');
  await openFiles();
  await openFile('total.js');

  await check('内嵌补全文字可见，预览和 Esc 取消不写盘、不进入撤销', async () => {
    assert.equal(await evaluate('document.querySelector(".editor-assist-auto input").checked'), false);
    await caret(); await suggest(); await waitGhost();
    await assertText(accept, '光标补全预览');
    assert.ok(await visible(ghost, '计算总价'));
    assert.equal(await text(), original.replaceAll('\r\n', '\n'));
    assert.equal(await disk('total.js'), original);
    assert.equal(await exists(dirty), false);
    const screenshotPath = await screenshot('completion');
    await focus(); await press('Escape');
    await until(`!document.querySelector(${q(ghost)})`, 'Escape cleared preview');
    await press('z', 2, 'KeyZ'); await press('y', 2, 'KeyY');
    assert.equal(await text(), original.replaceAll('\r\n', '\n'));
    assert.equal(await exists(dirty), false);
    return { screenshot: screenshotPath, pristineDisk: true };
  });

  await check('按词、按行、全量接受均独立撤销，编辑菜单进入同一历史', async () => {
    await caret(); await suggest(); await waitGhost(); await focus();
    await press('ArrowRight', 2);
    assert.match(await text(), /^const total = price\n/);
    await press('ArrowDown', 2);
    assert.match(await text(), /^const total = price \* quantity;\n\n/);
    await press('Tab');
    const full = original.replace('const total = ', 'const total = ' + completion.replaceAll('\n', '\r\n'));
    assert.equal(await text(), full.replaceAll('\r\n', '\n'));
    assert.equal(await exists(ghost), false);
    assert.equal(await disk('total.js'), original);
    const screenshotPath = await screenshot('accepted');
    await click('.app-menu-trigger[data-app-menu-id="edit"]');
    await click('.app-menu-popover [role=menuitem]', '撤销Ctrl+Z');
    assert.doesNotMatch(await text(), /计算总价/);
    for (let i = 0; i < 2; i++) await press('z', 2, 'KeyZ');
    assert.equal(await text(), original.replaceAll('\r\n', '\n'));
    for (let i = 0; i < 3; i++) await press('y', 2, 'KeyY');
    assert.equal(await text(), full.replaceAll('\r\n', '\n'));
    await click('.save-button');
    await wait(async () => await disk('total.js') === full, 'Accepted completion written on save');
    await until(`!document.querySelector(${q(dirty)})`, 'Save cleared dirty state');
    return { screenshot: screenshotPath, savedCRLF: true };
  });

  await check('警戒迟到响应，切文件不串撤销历史，回到原文件仍可撤销', async () => {
    const saved = await disk('total.js');
    await caret(); holdNext = true; await suggest();
    await wait(() => held, 'Held model response');
    await assertText('.editor-assist-action', '正在生成光标补全');
    await openFile('other.js');
    await wait(() => held.res.destroyed, 'Old model request was aborted');
    held.send();
    await focus(); await press('z', 2, 'KeyZ');
    assert.equal(await text(), other);
    assert.equal(await exists(ghost), false);
    await openFile('total.js');
    await focus(); await press('z', 2, 'KeyZ');
    assert.doesNotMatch(await text(), /计算总价/);
    assert.equal(await disk('total.js'), saved);
    await press('y', 2, 'KeyY');
    assert.equal(await text(), saved.replaceAll('\r\n', '\n'));
    return { cancelledInFlight: true, isolated: true };
  });

  await check('选区改写预览展示前后文本，接受后恢复原选区并保护并发磁盘修改', async () => {
    await focus(); await press('End', 2); await press('ArrowUp'); await press('Home'); await press('End', 8);
    await until(`!document.querySelector(${q(button('改写所选代码'))}).disabled`, 'Rewrite selection ready');
    const selected = await evaluate('getSelection().toString()');
    assert.match(selected, /export \{ total \}/);
    const before = await disk('total.js');
    await click(button('改写所选代码'));
    await page.command('Input.insertText', { text: '导出更清楚的名字' });
    await click('form.editor-assist-action button[type=submit]');
    await until(`Boolean(document.querySelector(${q(rewrite)}))`, 'Rewrite preview visible');
    assert.equal(report.requests.at(-1).instruction, '导出更清楚的名字');
    await assertText(rewrite + ' > div:first-child', 'export { total };');
    await assertText(rewrite + ' > div:last-child', replacement);
    assert.ok(await evaluate('[...document.querySelectorAll(".editor-rewrite-diff pre")].every(e=>e.scrollWidth<=e.clientWidth+1)'), 'Rewrite comparison must wrap long lines without horizontal clipping');
    assert.equal(await disk('total.js'), before);
    assert.equal(await exists(dirty), false);
    const screenshotPath = await screenshot('rewrite');
    await click(accept + ' .secondary-button', '应用改写');
    assert.match(await text(), /export const orderTotal = total;/);
    await press('z', 2, 'KeyZ');
    assert.match(await evaluate('getSelection().toString()'), /export \{ total \}/);
    await press('y', 2, 'KeyY');
    const changedOnDisk = '// external edit preserved\r\n';
    await fs.writeFile(file('total.js'), changedOnDisk);
    await click('.save-button');
    await until('document.body.innerText.includes("文件在磁盘上已变化")', 'Concurrent save conflict shown');
    assert.equal(await disk('total.js'), changedOnDisk);
    assert.match(await text(), /export const orderTotal = total;/);
    assert.equal(await exists(dirty), true);
    return { screenshot: screenshotPath, rejectedOverwrite: true };
  });

  await check('自动建议需确认，中文组字期间不发请求，设置重开仍有效', async () => {
    await dialog(() => openFile('other.js'));
    const prompt = await dialog(() => click('.editor-assist-auto input'));
    assert.match(prompt, /光标附近的有限片段/);
    await until('document.querySelector(".editor-assist-auto input").checked', 'Automatic suggestions enabled');
    const count = report.requests.length;
    await caret();
    await page.command('Input.imeSetComposition', { text: '测试', selectionStart: 0, selectionEnd: 2 });
    await sleep(850);
    assert.equal(report.requests.length, count);
    assert.equal(await exists(ghost), false);
    await page.command('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    await page.command('Input.insertText', { text: ' ' });
    await wait(() => report.requests.length === count + 1, 'Automatic request after typing');
    await waitGhost();
    assert.equal(await disk('other.js'), other);
    assert.equal(JSON.parse(await fs.readFile(path.join(profile, 'settings.json'), 'utf8')).preferences.editorAutoSuggest, true);
    await page.command('Page.reload');
    await until('Boolean(document.querySelector(".app-menu-bar"))', 'Reloaded editor preference');
    await openFiles(); await openFile('other.js');
    assert.equal(await evaluate('document.querySelector(".editor-assist-auto input").checked'), true);
    return { noRequestDuringIme: true, persisted: true };
  });

  await check('同文件下一处：跳转不改，二次确认才应用，可取消、撤销和保存', async () => {
    await openFile('next.js');
    const rename = async () => {
      const count = report.requests.length;
      await focus(); await press('Home', 2);
      for (let i = 0; i < 6; i++) await press('ArrowRight');
      for (let i = 0; i < 5; i++) await press('ArrowRight', 8);
      await page.command('Input.insertText', { text: 'amount' });
      await until('document.querySelector(".editor-assist-preview [role=status]")?.textContent.includes("第 2 行")', 'Next edit proposal');
      assert.equal(report.requests.length, count + 1);
      assert.equal(report.requests.at(-1).nextLine, 2);
      assert.equal(await text(), 'const amount = 1;\nconsole.log(total);\n');
      assert.equal(await disk('next.js'), nextOriginal);
    };
    await rename();
    await assertText(accept + ' [aria-label="原行文本"]', 'console.log(total);');
    await assertText(accept + ' [aria-label="建议替换文本"]', 'console.log(amount);');
    const screenshotPath = await screenshot('next-edit');
    await focus(); await press('Tab');
    await assertText(accept, '应用修改');
    const line = await evaluate('window.getSelection()?.focusNode?.parentElement?.closest(".cm-line")?.textContent');
    assert.equal(line, 'console.log(total);');
    await page.command('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, autoRepeat: true });
    assert.equal(await text(), 'const amount = 1;\nconsole.log(total);\n');
    await press('Escape');
    assert.equal(await exists(accept), false);
    assert.equal(await disk('next.js'), nextOriginal);
    await press('z', 2, 'KeyZ');
    assert.equal(await text(), nextOriginal.replaceAll('\r\n', '\n'), 'Preview and jump did not add an undo step');
    await rename();
    await focus(); await press('Tab'); await press('Tab');
    const applied = 'const amount = 1;\r\nconsole.log(amount);\r\n';
    assert.equal(await text(), applied.replaceAll('\r\n', '\n'));
    assert.equal(await disk('next.js'), nextOriginal);
    await press('z', 2, 'KeyZ');
    assert.equal(await text(), 'const amount = 1;\nconsole.log(total);\n');
    await press('y', 2, 'KeyY');
    assert.equal(await text(), applied.replaceAll('\r\n', '\n'));
    await click('.save-button');
    await wait(async () => await disk('next.js') === applied, 'Saved only the confirmed same-file change');
    assert.equal(await disk('other.js'), other);
    await openFile('other.js');
    return { screenshot: screenshotPath, originalDiskUnchangedOnJump: true, distinctUndo: true, savedCRLF: true, repeatTabDidNotApply: true };
  });

  await check('仅对话和敏感路径拒绝发送，证据记录不留密钥', async () => {
    const count = report.requests.length;
    const payload = { id: randomUUID(), kind: 'complete', before: 'const ', mode: 'main', model, path: file('.env') };
    assert.match(await evaluate(`window.scodex.requestEditorSuggestion(${q(payload)}).then(()=>'',error=>error.message)`), /敏感文件/);
    await evaluate('window.scodex.savePreferences({ contextAccess:"chat-only" }).then(()=>true)');
    assert.match(await evaluate(`window.scodex.requestEditorSuggestion(${q({ ...payload, path: file('other.js') })}).then(()=>'',error=>error.message)`), /仅对话/);
    await page.command('Page.reload');
    await until('Boolean(document.querySelector(".app-menu-bar"))', 'Reloaded chat-only');
    await openFiles(); await openFile('other.js');
    assert.equal(await evaluate(`document.querySelector(${q(button('生成光标补全'))}).disabled`), true);
    assert.equal(report.requests.length, count);
    assert.deepEqual(errors, []);
    return { modelNotContacted: true };
  });

  await check('聊天代码块进入同一个编辑器撤销历史，不创建磁盘修改记录', async () => {
    await click('.activity-rail ' + button('主页'));
    await click('.message-code-block .apply-code');
    await until(`document.querySelector(${q(input)})?.textContent.includes('const fromChat = 7;')`, 'Chat code reached the active file editor');
    assert.equal(await disk('other.js'), other);
    assert.equal(await exists(dirty), true);
    await focus(); await press('z', 2, 'KeyZ');
    assert.equal(await text(), other);
    assert.equal(await exists(dirty), false);
    assert.equal(await disk('other.js'), other);
    return { draftOnly: true };
  });
}

async function main() {
  try {
    await run();
    report.status = '成功';
  } catch (error) {
    console.error(error);
    report.error = error.message;
    if (page) report.diagnostic = await evaluate('document.querySelector(".file-view")?.innerText.slice(0,1000)||document.title').catch(() => null);
    process.exitCode = 1;
  } finally {
    if (page && app?.exitCode === null) {
      await evaluate('window.scodex.quitApp().then(()=>true)').catch(() => {});
      await wait(() => app.exitCode !== null, 'Test app exited', 10000).catch(() => { app.kill(); });
    } else if (app?.exitCode === null) app.kill();
    report.processExited = app?.exitCode != null || app?.signalCode != null;
    socket?.close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    const output = report.status === '成功' ? reportPath : reportPath + '.failed.json';
    await write(output, report);
    console.log(output);
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
