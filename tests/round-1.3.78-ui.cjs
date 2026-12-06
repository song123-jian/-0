// Runs the packaged Electron renderer with an isolated profile and workspace.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const root = path.resolve(__dirname, '..');
const output = path.resolve(process.env.SCODEX_ROUND_OUTPUT || path.join(root, 'release/round-1.3.78/ui'));
const executable = path.resolve(process.env.SCODEX_ROUND_EXE || path.join(root, 'release/round-1.3.78/candidate/win-unpacked/Scodex工作台.exe'));
const fixture = path.join(output, 'fixture');
const profile = path.join(fixture, 'profile');
const home = path.join(fixture, 'home');
const workspace = path.join(fixture, 'project');
const json = JSON.stringify;
const report = { version: require('../package.json').version, executable, status: '未测试', checks: [] };
let app, socket, page;

async function click(selector, text) {
  await wait(() => page.evaluate(`(()=>{const e=[...document.querySelectorAll(${json(selector)})].find(e=>e.getBoundingClientRect().width&&${text ? 'e.textContent.trim()===' + json(text) : 'true'});if(!e||e.disabled)return false;e.click();return true})()`), 'UI ' + (text || selector));
}
async function select(selector, value) {
  await page.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e)throw Error('Missing select');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,${json(value)});e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
}
async function chooseText() {
  await page.evaluate(`(()=>{const e=document.querySelector('.assistant-message-content');if(!e)throw Error('Missing source text');const r=document.createRange();r.selectNodeContents(e);window.getSelection().removeAllRanges();window.getSelection().addRange(r);e.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));})()`);
  await wait(() => page.evaluate('Boolean(document.querySelector(".selected-text-actions"))'), 'Selection actions');
}
async function paste(kind) {
  return page.evaluate(`(async()=>{const data=new DataTransfer();if(${json(kind)}==='text')data.setData('text/plain','纯文本粘贴');else if(${json(kind)}==='image'){const canvas=document.createElement('canvas');canvas.width=2;canvas.height=2;canvas.getContext('2d').fillRect(0,0,2,2);const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));data.items.add(new File([blob],'截图.png',{type:'image/png'}));}else data.items.add(new File(['附件正文'],'说明.txt',{type:'text/plain'}));const e=new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data});document.querySelector('[aria-label="输入工作内容"]').dispatchEvent(e);return e.defaultPrevented;})()`);
}
async function check(name, run) {
  const evidence = await run();
  report.checks.push({ name, status: '成功', evidence });
  console.log('PASS ' + name);
}
async function main() {
  await fs.mkdir(profile, { recursive: true });
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(workspace, { recursive: true });
  const now = new Date().toISOString();
  await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: workspace, projects: [{ id: 'ui-project', name: '界面验收', path: workspace }], activeProjectId: 'ui-project', preferences: { contextAccess: 'full', browserPanelOpen: false, closeConfirmation: 'never', closeToTray: false } }));
  await fs.writeFile(path.join(profile, 'conversations.json'), json({ version: 2, activeId: 'ui-chat', conversations: [{ id: 'ui-chat', title: '选区验收', projectId: 'ui-project', mode: 'answer', modelMode: 'main', draft: '原有草稿', createdAt: now, updatedAt: now, messages: [{ id: 'source-message', role: 'assistant', mode: 'answer', content: '选取这段中文用于验收' }] }] }));
  const port = await freePort();
  app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--scodex-profile=' + profile, '--disable-gpu'], { cwd: path.dirname(executable), windowsHide: true, env: { ...process.env, SCODEX_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
  app.stdout.resume(); app.stderr.resume();
  try {
    const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json())).find(item => item.type === 'page' && item.url.includes('index.html')), 'Actual EXE', 45000);
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
    page = connect(socket);
    await wait(() => page.evaluate('Boolean(window.scodex&&document.querySelector(".assistant-message-content"))'), 'Chat ready');
    assert.equal((await page.evaluate('window.scodex.getAppState().then(s=>s.version)')), report.version);
    report.exeSha256 = crypto.createHash('sha256').update(await fs.readFile(executable)).digest('hex');
    report.asarSha256 = crypto.createHash('sha256').update(await fs.readFile(path.join(path.dirname(executable), 'resources/app.asar'))).digest('hex');

    await check('品牌与页面图标加载新资源', async () => {
      const icons = await page.evaluate('({brand:(()=>{const e=document.querySelector(".reference-app-menu .brand-logo");return e&&{loaded:e.complete&&e.naturalWidth>0,width:e.naturalWidth,url:e.currentSrc}})(),favicon:document.querySelector("link[rel=icon]")?.href})');
      assert.equal(icons.brand?.loaded, true);
      assert.equal(icons.brand?.width, 512);
      assert.ok(icons.favicon?.includes('/assets/icon-'));
      return icons;
    });
    await check('选中文字可加入当前对话草稿', async () => {
      await chooseText();
      await click('.selected-text-actions button', '添加到对话');
      const draft = await page.evaluate('document.querySelector("[aria-label=输入工作内容]").value');
      assert.equal(draft, '原有草稿\n\n> 选取这段中文用于验收');
      return { draft, type: typeof draft };
    });
    await check('选中文字可进入侧边聊天草稿', async () => {
      await chooseText();
      await click('.selected-text-actions button:nth-child(2)');
      const draft = await wait(() => page.evaluate('document.querySelector(".side-chat-view textarea")?.value || ""'), 'Side draft');
      assert.equal(draft, '> 选取这段中文用于验收');
      return { draft };
    });
    await check('外观字号独立保存并应用于输入和输出', async () => {
      await click('[aria-label="设置"]');
      await click('.settings-category', '外观');
      await select('[aria-label="聊天输入字号"]', '12');
      await select('[aria-label="聊天输出字号"]', '18');
      await wait(() => page.evaluate('window.scodex.getAppState().then(s=>s.preferences.chatInputFontSize===12&&s.preferences.chatOutputFontSize===18)'), 'Saved font sizes');
      await click('[aria-label="主页"]');
      await wait(() => page.evaluate('getComputedStyle(document.querySelector(".assistant-message-content")).fontSize==="18px"'), 'Rendered output font');
      const sizes = await page.evaluate('({input:getComputedStyle(document.querySelector("[aria-label=输入工作内容]")).fontSize,output:getComputedStyle(document.querySelector(".assistant-message-content")).fontSize})');
      assert.deepEqual(sizes, { input: '12px', output: '18px' });
      await page.command('Page.reload');
      await wait(() => page.evaluate('Boolean(document.querySelector(".assistant-message-content"))'), 'Reloaded chat');
      const restored = await page.evaluate('({input:getComputedStyle(document.querySelector("[aria-label=输入工作内容]")).fontSize,output:getComputedStyle(document.querySelector(".assistant-message-content")).fontSize})');
      assert.deepEqual(restored, sizes);
      return { sizes, restored };
    });
    await check('图片和普通文件粘贴进入附件，纯文本保持原生粘贴', async () => {
      assert.equal(await paste('text'), false);
      assert.equal(await paste('image'), true);
      await wait(() => page.evaluate('document.querySelectorAll(".composer-image-preview-list img").length===1'), 'Image attachment');
      assert.equal(await paste('file'), true);
      await wait(() => page.evaluate('document.querySelector(".composer-attachment-disclosure")?.textContent.includes("说明.txt")'), 'File attachment');
      return { imagePreview: 1, fileName: '说明.txt', textPrevented: false, pasteEvent: 'Electron renderer synthetic ClipboardEvent' };
    });
    await check('模型设置在宽窄窗口均无横向溢出', async () => {
      await click('[aria-label="设置"]');
      await click('.settings-category', '模型与连接');
      const views = [];
      for (const width of [1440, 600]) {
        await page.command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
        await page.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
        const view = await page.evaluate('({viewport:innerWidth,scroll:document.documentElement.scrollWidth,tabs:[...document.querySelectorAll(".model-config-tabs button")].map(e=>({label:e.textContent.trim(),left:e.getBoundingClientRect().left,right:e.getBoundingClientRect().right,top:e.getBoundingClientRect().top}))})');
        assert.ok(view.scroll <= width + 1, json(view));
        assert.equal(view.tabs.length, 8);
        assert.ok(view.tabs.every(tab => tab.right - tab.left >= 60 && tab.top > 0 && tab.top < 900 && tab.left >= 0 && tab.right <= width), json(view));
        if (width === 600) {
          const capture = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
          await fs.writeFile(path.join(output, 'model-settings-narrow.png'), Buffer.from(capture.data, 'base64'));
        }
        views.push(view);
      }
      await page.command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await click('[role=tab]', '通用设置');
      assert.equal(await page.evaluate('document.querySelectorAll(".model-independent-row input").length'), 6);
      const capture = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      await fs.writeFile(path.join(output, 'model-settings.png'), Buffer.from(capture.data, 'base64'));
      report.screenshot = path.join(output, 'model-settings.png');
      return views;
    });
    report.status = '成功';
  } finally {
    if (page && app?.exitCode === null) { await page.evaluate('window.scodex.quitApp()').catch(() => {}); await wait(() => app.exitCode !== null, 'Actual EXE exited'); }
    socket?.close();
    if (report.status === '成功') { await fs.rm(fixture, { recursive: true }); report.cleanup = { fixture, status: '成功' }; }
    report.finishedAt = new Date().toISOString();
    await fs.writeFile(path.join(output, 'actual-ui.json'), json(report, null, 2) + '\n');
  }
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
