// The actual packaged EXE, renderer, IPC and filesystem are used. Only model HTTP is substituted.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const root = path.resolve(__dirname, '..'), json = JSON.stringify;
const output = path.resolve(process.env.SCODEX_AGENTS_OUTPUT || path.join(root, 'release/agents-settings-1.3.76/candidate-ui'));
const executable = path.resolve(process.env.SCODEX_AGENTS_EXE || path.join(root, 'release/agents-settings-1.3.76/candidate/win-unpacked/Scodex工作台.exe'));
const minimal = process.env.SCODEX_AGENTS_SCOPE === 'formal';
const fixture = process.env.SCODEX_AGENTS_FIXTURE || path.join(output, 'fixture-' + crypto.randomUUID());
const profile = path.join(fixture, 'profile'), home = path.join(fixture, 'home'), workspace = path.join(fixture, 'project'), reference = path.join(fixture, 'reference');
const guide = path.join(home, 'AGENTS.md'), override = path.join(home, 'AGENTS.override.md');
const report = { status: '未测试', version: require('../package.json').version, executable, fixture, checks: [], modelRequests: [], limitations: ['Model HTTP is replaced by a controlled local endpoint; actual EXE/UI/IPC/file persistence and task instruction loading are exercised. Benchmark comparison uses installed UI resources, not a pixel comparison.'] };
let app, socket, page, server, releaseModel, held;
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const content = '# 本机工作规范\n\n1. 采用中文输出。\n2. 保留用户现有修改。\n3. 本轮验收标记：AGENTS-UI-ACCEPTED。\n';
async function click(selector) { await wait(() => page.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e||e.disabled)return false;e.scrollIntoView({block:'center'});e.click();return true})()`), 'Click ' + selector); }
async function button(label, within = '.agents-editor-dialog') { await wait(() => page.evaluate(`(()=>{const e=[...document.querySelectorAll(${json(within + ' button')})].find(e=>e.textContent.trim()===${json(label)});if(!e||e.disabled)return false;e.click();return true})()`), 'Button ' + label); }
async function input(selector, value) {
  await page.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e||e.disabled)throw Error('Input unavailable');e.focus();e.select()})()`);
  await page.command('Input.insertText', { text: value });
  await wait(() => page.evaluate(`document.querySelector(${json(selector)})?.value===${json(value)}`), 'Input committed');
}
async function category() {
  if (!await page.evaluate('Boolean(document.querySelector(".settings-view"))')) await click('[aria-label="设置"]');
  await wait(() => page.evaluate(`(()=>{const e=[...document.querySelectorAll('.settings-category')].find(e=>e.textContent.trim()==='个性化');if(!e)return false;e.click();return true})()`), 'Personalization category');
  await wait(() => page.evaluate('Boolean(document.querySelector(".agents-settings-entry"))'), 'AGENTS entry');
}
async function openEditor(source = false) {
  await category(); await click('[aria-label="编辑 AGENTS.md"]');
  await wait(() => page.evaluate('Boolean(document.querySelector(".agents-editor-dialog[open]")) && document.querySelector(".agents-editor-content")?.getAttribute("aria-busy")==="false"'), 'Editor loaded');
  if (source) { await button('查看源代码'); await wait(() => page.evaluate('Boolean(document.querySelector(".agents-editor-content textarea"))'), 'Source ready'); }
}
async function editorClosed() { await wait(() => page.evaluate('!document.querySelector(".agents-editor-dialog")'), 'Editor closed'); }
async function discard() { await button('取消'); if (await page.evaluate('document.querySelector(".agents-editor-footer")?.innerText.includes("放弃未保存")')) await button('放弃更改'); await editorClosed(); }
async function check(name, action) { const evidence = await action(); report.checks.push({ name, status: '成功', evidence }); console.log('PASS ' + name); }
async function reload() { const origin = await page.evaluate('performance.timeOrigin'); await page.command('Page.reload'); await wait(() => page.evaluate(`performance.timeOrigin!==${origin}&&Boolean(document.querySelector('.app-shell'))`), 'Reloaded app'); }
async function launch() {
  const port = await freePort();
  app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--scodex-home=' + home, '--disable-gpu'], { cwd: path.dirname(executable), windowsHide: true, env: { ...process.env, SCODEX_REFERENCE_HOME: reference }, stdio: ['ignore', 'pipe', 'pipe'] });
  app.stdout.resume(); app.stderr.resume();
  const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(res => res.json())).find(item => item.type === 'page' && item.url.includes('index.html')), 'Actual EXE debugger');
  socket = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); }); page = connect(socket);
  await wait(() => page.evaluate('Boolean(window.scodex&&document.querySelector(".app-shell"))'), 'Actual workbench ready');
  assert.equal(await page.evaluate('window.scodex.getAppState().then(s=>s.version)'), report.version);
  assert.equal((await page.evaluate('window.scodex.readAgentsDocument()')).path.toLowerCase(), guide.toLowerCase());
}
async function quit() {
  if (page && app?.exitCode === null) { await page.evaluate('window.scodex.quitApp()'); await wait(() => app.exitCode !== null, 'EXE shutdown'); }
  socket?.close(); page = null;
}
function response(res, message) {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
  res.end('data: ' + json({ choices: [{ delta: { content: message } }] }) + '\n\ndata: ' + json({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
}
async function runTask(hold = false) {
  held = false;
  await click('[aria-label="主页"]'); await click('.reference-new-chat');
  await wait(() => page.evaluate(`Boolean(document.querySelector('textarea[aria-label="输入工作内容"]'))`), 'Composer ready');
  await input('[aria-label="输入工作内容"]', hold ? 'AGENTS-EDITOR-BUSY-TEST：读取本机规范后等待回复。' : 'AGENTS-EDITOR-INJECTION-TEST：请读取本机规范，只回复验收完成。');
  await click('[aria-label="发送消息"]');
  await wait(() => hold ? held : report.modelRequests.some(item => item.kind === 'injection'), 'Model request received');
  if (!hold) await wait(() => page.evaluate('document.querySelector(".message-progress")?.dataset.state==="complete"'), 'Task complete');
}
async function main() {
  try {
    for (const dir of [profile, home, workspace, reference]) await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(reference, 'AGENTS.override.md'), 'CODEX-REFERENCE-NOT-INSTRUCTIONS', { flag: 'wx' });
    await fs.writeFile(path.join(workspace, 'AGENTS.md'), 'PROJECT-FIXTURE-AGENTS', { flag: 'wx' });
    await fs.writeFile(path.join(workspace, 'HANDOFF.md'), 'HANDOFF-NOT-INSTRUCTIONS', { flag: 'wx' });
    await fs.writeFile(path.join(workspace, 'package.json'), json({ name: 'agents-editor-fixture', private: true }));
    await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: workspace, projects: [{ id: 'agents-editor', name: '规范编辑验收', path: workspace }], activeProjectId: 'agents-editor', preferences: { contextAccess: 'full', browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'never', fontSize: 16, codexReferenceDirectory: reference } }));
    await fs.writeFile(path.join(home, 'codex-settings.json'), json({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, networkDomains: ['*'], workspaceDependencies: false }));
    server = http.createServer(async (req, res) => {
      try {
        let data = ''; for await (const chunk of req) data += chunk;
        if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(json({ data: [{ id: 'agents-fixture' }] })); return; }
        const body = JSON.parse(data), system = body.messages.filter(item => item.role === 'system').map(item => item.content).join('\n');
        const busy = body.messages.some(item => item.role === 'user' && String(item.content).includes('AGENTS-EDITOR-BUSY-TEST'));
        report.modelRequests.push({ kind: busy ? 'busy' : 'injection', guideIncluded: system.includes('AGENTS-UI-ACCEPTED'), pathIncluded: system.includes(guide),
          projectIncluded: system.includes('PROJECT-FIXTURE-AGENTS'), projectAfterPersonal: system.indexOf('PROJECT-FIXTURE-AGENTS') > system.indexOf('AGENTS-UI-ACCEPTED'),
          overrideIncluded: system.includes('SCODEX-OVERRIDE-FIXTURE'), excludedSources: /CODEX-REFERENCE-NOT-INSTRUCTIONS|HANDOFF-NOT-INSTRUCTIONS/.test(system), toolsExposed: Boolean(body.tools?.length), model: body.model });
        if (busy) { held = true; releaseModel = () => response(res, '规范验收完成。'); } else response(res, '本机规范已读取，验收完成。');
      } catch { if (!res.headersSent) res.writeHead(500); res.end('{}'); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    await launch();
    report.exeSha256 = hash(await fs.readFile(executable)); report.asarSha256 = hash(await fs.readFile(path.join(path.dirname(executable), 'resources/app.asar')));
    await check('个性化入口、规范搜索与缺失文件只读打开', async () => {
      await category(); await input('[aria-label="搜索设置"]', 'AGENTS.md');
      assert.equal(await page.evaluate('document.querySelectorAll(".settings-category").length'), 1);
      await input('[aria-label="搜索设置"]', '');
      await openEditor(true);
      assert.equal(await page.evaluate('document.querySelector(".agents-editor-content textarea").value'), '');
      await assert.rejects(fs.stat(guide), { code: 'ENOENT' });
      assert.equal(await page.evaluate('[...document.querySelectorAll(".agents-editor-footer button")].find(e=>e.textContent==="保存").disabled'), true);
      return { existsBeforeSave: false, entry: '设置 → 个性化 → 自定义指令 → AGENTS.md' };
    });
    await check('编辑、预览与显式保存创建真实 UTF-8 规范', async () => {
      await input('[aria-label="AGENTS.md 规范内容"]', content); await button('显示预览');
      assert.ok((await page.evaluate('document.querySelector(".agents-editor-preview").innerText')).includes('AGENTS-UI-ACCEPTED'));
      await button('保存'); await editorClosed();
      const bytes = await fs.readFile(guide); assert.equal(bytes.toString('utf8'), content); assert.notDeepEqual([...bytes.subarray(0, 3)], [239, 187, 191]);
      return { bytes: bytes.length, sha256: hash(bytes), bom: false };
    });
    if (!minimal) {
      await check('取消保留草稿选择，放弃后文件完全不变', async () => {
        await openEditor(true); await input('[aria-label="AGENTS.md 规范内容"]', '不能落盘的草稿');
        await button('取消'); await button('继续编辑'); assert.equal(await page.evaluate('document.querySelector(".agents-editor-content textarea").value'), '不能落盘的草稿');
        await discard(); assert.equal(await fs.readFile(guide, 'utf8'), content); return { originalPreserved: true };
      });
      await check('Ctrl+S 保存、重开恢复与单份上一版备份', async () => {
        await openEditor(true); const updated = content + '\n4. Ctrl+S 保存验证。\n';
        await input('[aria-label="AGENTS.md 规范内容"]', updated);
        await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 's', code: 'KeyS', modifiers: 2, windowsVirtualKeyCode: 83 });
        await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', modifiers: 2, windowsVirtualKeyCode: 83 });
        await editorClosed(); assert.equal(await fs.readFile(guide, 'utf8'), updated); assert.equal(await fs.readFile(guide + '.scodex-previous', 'utf8'), content);
        await reload(); await openEditor(true); assert.equal(await page.evaluate('document.querySelector(".agents-editor-content textarea").value'), updated); await discard();
        return { savedByShortcut: true, restartPersistence: true, previousVersion: true };
      });
      await check('外部改动拒绝覆盖且保留编辑草稿', async () => {
        await openEditor(true); await input('[aria-label="AGENTS.md 规范内容"]', '并发编辑中的本地草稿');
        await fs.writeFile(guide, content + '\n外部编辑保留。\n'); await button('保存');
        await wait(() => page.evaluate('document.querySelector(".agents-editor-error")?.innerText.includes("外部修改")'), 'Conflict visible');
        assert.equal(await page.evaluate('document.querySelector(".agents-editor-content textarea").value'), '并发编辑中的本地草稿');
        assert.equal(await fs.readFile(guide, 'utf8'), content + '\n外部编辑保留。\n'); await discard(); return { staleWriteBlocked: true, draftPreserved: true };
      });
      await check('AGENTS.override.md 覆盖提示及空覆盖回退', async () => {
        await fs.writeFile(override, '非空覆盖规范'); await openEditor();
        assert.ok((await page.evaluate('document.querySelector(".agents-editor-warning").innerText')).includes('已被 AGENTS.override.md 覆盖')); await discard();
        await fs.writeFile(override, ' \n'); await openEditor(); assert.equal(await page.evaluate('Boolean(document.querySelector(".agents-editor-warning"))'), false); await discard();
        return { nonEmptyOverrideVisible: true, emptyOverrideFallsBack: true };
      });
      await check('源文件损坏时显示错误且禁止覆盖', async () => {
        const before = await fs.readFile(guide); await fs.writeFile(guide, Buffer.from([255, 254])); await openEditor();
        assert.ok((await page.evaluate('document.querySelector(".agents-editor-error").innerText')).includes('不是有效 UTF-8')); await discard(); await fs.writeFile(guide, before);
        return { encodingErrorVisible: true, damagedSourceNotOverwritten: true };
      });
    }
    await check('保存的本机规范进入实际模型请求', async () => {
      await page.evaluate('window.scodex.saveModelConnection(' + json({ name: '规范注入验收', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', models: ['agents-fixture'], model: 'agents-fixture', apiKey: 'local-agents-fixture', retryLimit: 0, advisorEnabled: false, independentEnabled: false, toolProtocol: 'native' }) + ')');
      await reload(); await runTask(); const request = report.modelRequests.at(-1); assert.equal(request.guideIncluded, true); assert.equal(request.pathIncluded, true); assert.equal(request.projectIncluded, true); assert.equal(request.projectAfterPersonal, true); assert.equal(request.excludedSources, false); return request;
    });
    await check('仅对话使用 Scodex 个人覆盖，不发送项目或 Codex 参考规则', async () => {
      await fs.writeFile(override, 'SCODEX-OVERRIDE-FIXTURE', { flag: minimal ? 'wx' : 'w' });
      await page.evaluate('window.scodex.savePreferences({contextAccess:"chat-only"})');
      await reload(); const before = report.modelRequests.length; await runTask();
      assert.equal(report.modelRequests.length, before + 1);
      const request = report.modelRequests.at(-1);
      assert.equal(request.overrideIncluded, true); assert.equal(request.guideIncluded, false);
      assert.equal(request.projectIncluded, false); assert.equal(request.excludedSources, false); assert.equal(request.toolsExposed, false);
      await page.evaluate('window.scodex.savePreferences({contextAccess:"full"})'); await reload();
      await fs.unlink(override); return request;
    });
    if (!minimal) await check('任务运行中可读规范，界面与后端均禁止保存', async () => {
      await runTask(true); await openEditor(true); await input('[aria-label="AGENTS.md 规范内容"]', '运行中禁止保存的草稿');
      assert.equal(await page.evaluate('[...document.querySelectorAll(".agents-editor-footer button")].find(e=>e.textContent==="保存").disabled'), true);
      const result = await page.evaluate('window.scodex.readAgentsDocument().then(d=>window.scodex.saveAgentsDocument({revision:d.revision,content:"not allowed"})).then(()=>"incorrect",e=>e.message)');
      assert.ok(result.includes('停止正在运行')); await discard(); releaseModel(); releaseModel = null; await click('[aria-label="主页"]');
      await wait(() => page.evaluate('document.querySelector(".message-progress")?.dataset.state==="complete"'), 'Held task finished');
      assert.ok((await fs.readFile(guide, 'utf8')).includes('AGENTS-UI-ACCEPTED')); return { readAllowed: true, saveButtonDisabled: true, ipcSaveRejected: true };
    });
    await check('实际CLI配置诊断使用临时运行目录且不改规则或配置', async () => {
      const before = await fs.readFile(guide);
      const result = await page.evaluate('window.scodex.getCodexConfigurationStatus("shared")');
      assert.equal(result.ok, true, result.error);
      assert.deepEqual(await fs.readFile(guide), before);
      return { cliInitialized: true, originalRuleUnchanged: true, warnings: result.warnings.length };
    });
    await check('规范编辑器深浅色、字体与 600/1024/1440px 布局', async () => {
      const values = [];
      for (const theme of minimal ? ['light'] : ['light', 'dark']) {
        await page.evaluate('window.scodex.savePreferences({themeMode:' + json(theme) + '})'); await reload(); await openEditor(true);
        for (const width of [600, 1024, 1440]) {
          await page.command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
          await page.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
          const layout = await page.evaluate('(()=>{const d=document.querySelector(".agents-editor-dialog"),t=document.querySelector(".agents-editor-content textarea"),r=d.getBoundingClientRect(),f=document.querySelector(".agents-editor-footer").getBoundingClientRect();return{width:innerWidth,scrollWidth:document.documentElement.scrollWidth,left:r.left,right:r.right,top:r.top,bottom:r.bottom,footerBottom:f.bottom,font:getComputedStyle(t).fontSize,lineHeight:getComputedStyle(t).lineHeight,background:getComputedStyle(d).backgroundColor,color:getComputedStyle(d).color}})()');
          assert.ok(layout.left >= 0 && layout.right <= width && layout.top >= 0 && layout.bottom <= 900); assert.ok(layout.footerBottom <= layout.bottom); assert.equal(layout.scrollWidth, width); assert.equal(layout.font, '14px'); values.push({ theme, ...layout });
        }
        await discard();
      }
      await page.command('Emulation.clearDeviceMetricsOverride'); return values;
    });
    await page.evaluate('window.scodex.savePreferences({themeMode:"light"})'); await reload(); await openEditor(true);
    const screenshot = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    report.screenshot = path.join(output, 'final-ui.png'); await fs.writeFile(report.screenshot, Buffer.from(screenshot.data, 'base64'));
    await discard(); report.status = '成功';
  } finally {
    releaseModel?.(); await quit(); server?.closeAllConnections(); if (server?.listening) await new Promise(resolve => server.close(resolve));
    report.processExited = !app || app.exitCode !== null; report.finishedAt = new Date().toISOString();
    if (report.status === '成功' && !process.env.SCODEX_AGENTS_FIXTURE) {
      const actual = await fs.realpath(fixture);
      assert.equal(path.dirname(actual).toLowerCase(), (await fs.realpath(output)).toLowerCase());
      assert.match(path.basename(actual), /^fixture-[0-9a-f-]{36}$/);
      await fs.rm(actual, { recursive: true }); report.cleanup = { fixture, status: '成功' };
    }
    await fs.mkdir(output, { recursive: true }); await fs.writeFile(path.join(output, 'actual-ui.json'), json(report, null, 2) + '\n');
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
