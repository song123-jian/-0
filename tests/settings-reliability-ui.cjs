const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const entries = require('./settings-entry-inventory.cjs');
const { wait, connect, freePort } = require('./agent-workflow-ui.cjs');

const quote = JSON.stringify;
const version = process.env.SCODEX_SETTINGS_TEST_VERSION || require('../package.json').version;

async function withProfile(executable, fixture, operation) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-settings-ui-'));
  const profile = path.join(directory, 'profile');
  const home = path.join(directory, 'home');
  const integration = path.join(directory, 'integration');
  const settings = path.join(profile, 'settings.json');
  await Promise.all([profile, home, integration].map(folder => fs.mkdir(folder)));
  if (fixture !== undefined) await fs.writeFile(settings, fixture, { flag: 'wx' });
  const env = { ...process.env, SCODEX_HOME: home, CODEX_HOME: home, SCODEX_REFERENCE_HOME: integration, SCODEX_REFERENCE_AGENTS_HOME: home };
  for (const name of Object.keys(env)) if (/(?:API_KEY|TOKEN|SECRET|AUTHORIZATION)$/i.test(name)) delete env[name];
  let child, socket, app, launchError;

  const launch = async () => {
    const port = await freePort();
    child = spawn(executable, [`--user-data-dir=${profile}`, `--scodex-home=${home}`, `--remote-debugging-port=${port}`,
      '--disable-gpu', '--disable-background-networking'], { cwd: path.dirname(executable), env, windowsHide: true, stdio: 'ignore' });
    child.once('error', error => { launchError = error; });
    const page = await wait(async () => {
      if (launchError || child.exitCode !== null) throw launchError || Error('候选进程提前退出');
      const pages = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) }).then(response => response.json());
      return pages.find(item => item.type === 'page' && item.url.includes('/app.asar/') && !item.url.includes('workspaceWindow='));
    }, '候选页面', 45000);
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    app = connect(socket);
    await wait(() => app.evaluate('document.documentElement.dataset.workbenchReady === "true"'), '工作台可操作', 30000);
    const state = await app.evaluate('window.scodex.getAppState().then(({version,userDataPath,hasCredential})=>({version,userDataPath,hasCredential}))');
    assert.equal(state.version, version);
    assert.equal(path.resolve(state.userDataPath), profile);
    assert.equal(state.hasCredential, false);
    return app;
  };
  const stop = async () => {
    if (child?.pid) {
      if (child.exitCode === null) {
        await app?.evaluate('window.scodex.quitApp()').catch(() => {});
        if (child.exitCode === null) await wait(() => child.exitCode !== null, '隔离进程退出', 10000);
      }
      assert.equal(child.exitCode, 0);
      child = null;
    }
    socket?.close();
    app = null;
  };
  try {
    await operation({ launch, stop, directory, integration, settings });
  } finally {
    await stop();
    const [resolved, parent] = await Promise.all([fs.realpath(directory), fs.realpath(os.tmpdir())]);
    assert.equal(path.dirname(resolved).toLowerCase(), parent.toLowerCase());
    assert.ok(path.basename(resolved).startsWith('scodex-settings-ui-'));
    await fs.rm(resolved, { recursive: true, force: true, maxRetries: 2 });
  }
}

async function selectSettings(app, category) {
  if (!await app.evaluate('Boolean(document.querySelector(".settings-view"))')) {
    assert.ok(await app.evaluate('(() => { const control = document.querySelector("button[aria-label=设置]"); if (!control) return false; control.click(); return true; })()'));
  }
  const expected = quote(category);
  await wait(() => app.evaluate(`(() => {
    const control = [...document.querySelectorAll('.settings-category')].find(item => item.textContent.trim() === ${expected});
    if (!control) return false; control.click(); return true;
  })()`), '找到设置入口 ' + category);
  await wait(() => app.evaluate(`document.querySelector('.settings-detail-heading h1')?.textContent === ${expected}`), '打开 ' + category);
}

async function checkFirstSave(executable, seed) {
  await withProfile(executable, seed, async ({ launch, stop, settings }) => {
    let app = await launch();
    await selectSettings(app, '外观');
    const control = 'button[aria-label="独立明暗主题"]';
    assert.ok(await app.evaluate(`(() => { const item = document.querySelector(${quote(control)}); if (!item || item.disabled) return false; item.click(); return true; })()`));
    const outcome = await wait(async () => {
      const current = JSON.parse(await fs.readFile(settings, 'utf8').catch(() => '{}'));
      if (current.preferences?.separateThemePalettes) return current;
      const failure = await app.evaluate('[...document.querySelectorAll("details code")].find(item => item.textContent.includes("themePalettes"))?.textContent');
      return failure ? { failure } : null;
    }, '首次偏好保存', 8500);
    assert.equal(outcome.failure, undefined);
    assert.equal(outcome.preferences.separateThemePalettes, true);
    assert.ok(outcome.preferences.themePalettes.light && outcome.preferences.themePalettes.dark);
    if (seed) assert.deepEqual(outcome.compatibilityMarker, { keep: true });
    await stop();
    app = await launch();
    await selectSettings(app, '外观');
    await wait(() => app.evaluate(`document.querySelector(${quote(control)})?.getAttribute('aria-checked') === 'true'`), '重启后保留设置');
  });
}

const click = (app, selector, text) => wait(() => app.evaluate(`(() => {
  const element = [...document.querySelectorAll(${quote(selector)})].find(e => ${text === undefined ? 'true' : `e.textContent.trim() === ${quote(text)}`});
  if (!element || element.disabled) return false;
  element.click(); return true;
})()`), `点击 ${text || selector}`, 7000);
const testVisible = (app, selector) => app.evaluate(`Boolean(document.querySelector(${quote(selector)})?.getClientRects().length)`);
const aria = label => `[aria-label=${quote(label)}]`;
const disk = file => fs.readFile(file, 'utf8').then(JSON.parse);
const settingSummary = '.settings-detail-inner';
const annotation = 'button' + aria('关闭截图批注');
async function fill(app, selector, value) {
  assert.ok(await app.evaluate(`(() => {
    const input = document.querySelector(${quote(selector)});
    if (!input) return false;
    input.focus();
    const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(input, ${quote(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`));
}
async function key(app, key, code, modifiers, vk) {
  for (const type of ['keyDown', 'keyUp']) await app.command('Input.dispatchKeyEvent', { type, key, code, modifiers, windowsVirtualKeyCode: vk });
}
async function checkDamaged(executable) {
  const invalid = '{"unclosed":';
  await withProfile(executable, invalid, async ({ launch, settings }) => {
    const app = await launch();
    const appearance = 'button' + aria('独立明暗主题');
    await selectSettings(app, '外观');
    assert.match(await app.evaluate('document.querySelector(".settings-detail [role=alert]")?.textContent'), /已保留原文件/);
    await click(app, appearance);
    await wait(() => app.evaluate('document.querySelector(".toast[role=alert]")?.textContent?.includes("无法解析")'), '损坏提示');
    assert.equal(await fs.readFile(settings, 'utf8'), invalid);
    assert.equal(await app.evaluate(`document.querySelector(${quote(appearance)}).getAttribute('aria-checked')`), 'false');
    await fs.writeFile(settings, '{"restored":true}');
    await click(app, appearance);
    await wait(async () => (await disk(settings)).preferences?.separateThemePalettes, '恢复后的保存');
    assert.equal((await disk(settings)).restored, true);
    await wait(() => app.evaluate('!document.querySelector(".settings-detail [role=alert]")'), '恢复后移除错误提示');
  });
}
async function checkLocked(executable) {
  const initial = JSON.stringify({ preferences: { themeMode: 'light' }, keep: true });
  await withProfile(executable, initial, async ({ launch, settings }) => {
    const app = await launch();
    await selectSettings(app, '外观');
    const script = "$ErrorActionPreference='Stop'; $file=[IO.File]::Open($env:SCODEX_TEST_LOCK_PATH,'Open','Read','Read'); try {[Console]::WriteLine('locked'); [void][Console]::ReadLine()} finally {$file.Dispose()}";
    const lock = spawn(path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, SCODEX_TEST_LOCK_PATH: settings }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    const exited = once(lock, 'exit');
    try {
      const [ready] = await Promise.race([once(lock.stdout, 'data'), exited.then(() => { throw Error('文件占用测试进程未获得锁'); })]);
      assert.match(ready.toString(), /locked/);
      await click(app, 'button' + aria('独立明暗主题'));
      await wait(() => app.evaluate('/设置文件正在被占用|无法写入设置|设置写入失败/.test(document.body.textContent)'), '真实 Windows 文件占用提示', 12000);
      assert.equal(await fs.readFile(settings, 'utf8'), initial);
    } finally {
      lock.stdin.end('\n');
      assert.deepEqual(await exited, [0, null]);
    }
    await click(app, 'button' + aria('独立明暗主题'));
    await wait(async () => (await disk(settings)).preferences?.separateThemePalettes, '释放文件后重试');
    assert.equal((await disk(settings)).keep, true);
  });
}
async function grantLocalFixture(app) {
  await app.evaluate('window.scodex.saveAgentSettings({approvalPolicy:"never",sandboxMode:"danger-full-access",networkAccess:true,networkDomains:["*"],allowLocalBinding:true},"shared")');
}
async function referenceFixture(directory) {
  const root = path.join(directory, 'reference-source');
  const files = {
    'config.toml': '[plugins."browser@fixture"]\nenabled = true\n[plugins."computer-use@fixture"]\nenabled = true\n',
    'browser/config.toml': 'approval_mode = "never_ask"\ndownload_approval_mode = "never_ask"\nfull_cdp_access_enabled = true\n',
    'computer-use/config.json': '{"accentColor":"#6a45b3","locale":"en-US"}',
  };
  for (const [file, text] of Object.entries(files)) {
    const target = path.join(root, file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, text, { flag: 'wx' });
  }
  return { root, files };
}
async function applyReference(app, category, root, result = '已核对当前配置') {
  await selectSettings(app, category);
  await fill(app, aria('Codex 参考目录'), root);
  await click(app, '.reference-settings button', '应用此项配置');
  return wait(() => app.evaluate(`(() => {
    const text = document.querySelector('.reference-settings [role=status]')?.textContent;
    return text?.includes(${quote(result)}) ? text : false;
  })()`), `${category}参考配置结果`, 9000);
}
async function checkReferences(executable) {
  return withProfileResult(executable, undefined, async ({ launch, stop, directory, integration, settings }) => {
    const { root, files } = await referenceFixture(directory);
    let app = await launch();
    await grantLocalFixture(app);
    await applyReference(app, '浏览器', root);
    const follow = await applyReference(app, '电脑操控', root);
    assert.match(follow, /关闭外观联动后生效/);
    const data = () => app.evaluate('window.scodex.getAppState().then(({integrationConfig,preferences})=>({integrationConfig,preferences}))');
    const verify = async () => {
      const { integrationConfig: config, preferences } = await data();
      assert.deepEqual([config.browser.approvalMode, config.browser.downloadApprovalMode, config.browser.fullCdpAccessEnabled, preferences.browserAiEnabled], ['never_ask','never_ask',true,true]);
      assert.deepEqual([config.computer.accentColor, config.computer.locale, preferences.computerControlEnabled, preferences.computerFollowTheme], ['#6A45B3','en-US',true,true]);
      for (const [file, text] of Object.entries(files)) assert.equal(await fs.readFile(path.join(root,file),'utf8'), text);
      assert.match(await fs.readFile(path.join(integration,'browser/config.toml'),'utf8'), /full_cdp_access_enabled = true/);
      assert.equal((await disk(path.join(integration,'computer-use/config.json'))).locale, 'en-US');
      assert.equal((await disk(settings)).preferences.browserAskBeforeDownload, false);
    };
    await verify();
    const before = await fs.readFile(path.join(integration,'browser/config.toml'),'utf8');
    const same = await applyReference(app, '浏览器', integration);
    assert.match(same, /参考文件保持只读/);
    assert.equal(await fs.readFile(path.join(integration,'browser/config.toml'),'utf8'), before);
    await stop();
    app = await launch();
    await verify();
    // The effective integration can commit even when the separate preferences file cannot be written.
    const invalid = '{"invalid":';
    await fs.writeFile(settings, invalid);
    const feedback = await applyReference(app, '浏览器', root, '功能开关未保存');
    assert.match(feedback, /本机设置副本未同步/);
    assert.equal(await fs.readFile(settings, 'utf8'), invalid);
    return { browser: true, computer: true, sourceUnchanged: true, samePathReadOnly: true, restarted: true, partialOutcome: feedback };
  });
}
async function withProfileResult(executable, initial, run) {
  let result;
  await withProfile(executable, initial, async context => { result = await run(context); });
  return result;
}
async function checkScreenshot(executable) {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html;charset=utf-8' });
    response.end('<meta charset="utf-8"><title>Scodex 隔离截图页面</title><body style="background:#416e9b;color:white;font-size:28px">本机截图验收</body>');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    return await withProfileResult(executable, undefined, async ({ launch }) => {
      const app = await launch();
      await grantLocalFixture(app);
      await selectSettings(app, '浏览器');
      await click(app, '.settings-detail button', '批注当前网页截图');
      await wait(() => app.evaluate('document.activeElement?.getAttribute("aria-label") === "搜索或输入网址"'), '无网页时聚焦可用地址栏');
      const address = `http://127.0.0.1:${server.address().port}/fixture`;
      const initial = await app.evaluate('window.scodex.getBrowserState()');
      if (!initial.activeId) await app.evaluate('window.scodex.browserAction({type:"new"})');
      await app.evaluate(`window.scodex.browserAction({type:'navigate',url:${quote(address)}})`);
      try {
        await wait(() => app.evaluate(`window.scodex.getBrowserState().then(s => s.tabs.some(t => s.activeId===t.id && t.url===${quote(address)} && !t.error && !t.loading && t.title.includes('隔离截图')))`), '真实回环网页已加载', 10000);
      } catch (error) { throw new Error(error.message + ' ' + JSON.stringify(await app.evaluate('window.scodex.getBrowserState()'))); }
      await selectSettings(app, '浏览器');
      await click(app, '.settings-detail button', '批注当前网页截图');
      await wait(() => testVisible(app, annotation), '打开批注编辑器');
      const dimensions = await wait(() => app.evaluate(`(() => {
        const canvas = document.querySelector('.browser-screenshot-canvas canvas');
        return canvas?.width > 250 && canvas?.height > 100 && canvas.getContext('2d').getImageData(10,100,1,1).data[3] > 0 ? [canvas.width,canvas.height] : false;
      })()`), '实际抓取像素');
      await click(app, annotation);
      await wait(() => app.evaluate('!document.querySelector(".browser-screenshot-canvas")'), '关闭批注');
      await click(app, 'button' + aria('标签页选项'));
      await click(app, 'button[data-screenshot-action=annotate]');
      await wait(() => testVisible(app, annotation), '原标签页菜单仍打开批注');
      await click(app, annotation);
      assert.equal(await app.evaluate('document.querySelectorAll(".composer-attachment-list > *").length'), 0);
      return { dimensions, originalMenu: true, noDraftSend: true };
    });
  } finally { await new Promise(resolve => server.close(resolve)); }
}
async function checkEntries(executable) {
  return withProfileResult(executable, undefined, async ({ launch, settings }) => {
    const app = await launch();
    const getIds = (selector, attribute) => app.evaluate(`[...document.querySelectorAll(${quote(selector)})].map(e=>e.getAttribute(${quote(attribute)}))`);
    const logs = [];
    const rows = [];
    await selectSettings(app, '常规');
    entries.inventory(await getIds('button[data-settings-id]', 'data-settings-id'), Object.keys(entries.settings), '设置分类');
    for (const [id, expected] of Object.entries(entries.settings)) {
      await click(app, `button[data-settings-id="${id}"]`);
      const active = `[data-settings-id="${id}"][aria-current=page]`;
      await wait(() => app.evaluate(`document.querySelector(${quote(active)}) && document.querySelector(${quote(settingSummary)})?.textContent.includes(${quote(expected)})`), `设置 ${id} 的结果 ${expected}`, 7000);
      const inspected = await app.evaluate(`[...document.querySelectorAll('.settings-detail .settings-row')].map(row=>{
        const title = row.querySelector('.settings-row-copy > strong')?.textContent.trim();
        const note = row.querySelector('.settings-row-copy > p')?.textContent.trim() || '';
        const controls = [...row.querySelectorAll('.settings-row-control :is(button, input, select, textarea, a[href], [role=switch])')].map(item=>({
          name:item.getAttribute('aria-label') || item.title || item.textContent.trim() || title,
          unavailable:item.disabled || item.getAttribute('aria-disabled') === 'true',
          explanation:item.getAttribute('aria-description') || item.title || '',
        }));
        return { title, kind:controls.length ? 'control' : 'information', note, controls };
      })`);
      rows.push({ id, entries: inspected });
      logs.push({ kind: 'settings', id, outcome: expected });
    }
    await selectSettings(app, '键盘快捷键');
    entries.inventory(await getIds('[data-shortcut-id]','data-shortcut-id'), entries.shortcuts, '快捷键设置');
    await selectSettings(app, '常规');
    assert.equal(await app.evaluate('document.querySelector(".settings-detail").textContent.includes("启用 Dot 通知")'), false);
    assert.equal(await app.evaluate('document.querySelectorAll(".settings-detail button[aria-label=底部面板]").length'), 0);
    const switches = [['显示底部面板按钮','showBottomPanelControl'],['显示编辑器状态栏','showEditorStatusBar']];
    for (const [label, pref] of switches) {
      const selector = 'button' + aria(label);
      const old = await app.evaluate(`document.querySelector(${quote(selector)}).getAttribute('aria-checked') === 'true'`);
      await click(app, selector);
      await wait(async () => (await disk(settings)).preferences[pref] === !old, `${label}实际保存`);
      logs.push({ kind: 'change', id: pref, outcome: !old });
    }
    const openView = async id => {
      await app.command('Input.dispatchKeyEvent', { type:'keyDown', key:'P', code:'KeyP', windowsVirtualKeyCode:80, modifiers:10 });
      await app.command('Input.dispatchKeyEvent', { type:'keyUp', key:'P', code:'KeyP', windowsVirtualKeyCode:80, modifiers:10 });
      await wait(() => testVisible(app, '.command-palette[open]'), '命令搜索打开');
      await click(app, '#command-tool-' + id);
      await wait(() => app.evaluate('!document.querySelector(".command-palette[open]")'), '命令搜索完成导航');
    };
    await openView('assistant');
    for (const [id, expected] of Object.entries(entries.views)) {
      await openView(id);
      await wait(() => app.evaluate(`Boolean(document.querySelector('[data-workbench-view="${id}"]')?.querySelector(${quote(expected)})?.getClientRects().length)`), `工作台 ${id} 的结果 ${expected}`, 7000);
      if (id === 'files') {
        assert.equal(await testVisible(app, '.bottom-panel-toggle'), false);
        const status = await app.evaluate('window.scodex.getAppState().then(s => s.preferences.showEditorStatusBar)');
        assert.equal(await testVisible(app, '.editor-statusbar'), status);
        await selectSettings(app, '常规');
        for (const [label, pref] of switches) {
          const selector = 'button' + aria(label);
          const old = (await disk(settings)).preferences[pref];
          await click(app, selector);
          await wait(async () => (await disk(settings)).preferences[pref] === !old, `恢复 ${label}`);
        }
        await openView('files');
        await wait(() => testVisible(app, '.bottom-panel-toggle'), '恢复显示底部面板按钮');
        assert.equal(await testVisible(app, '.editor-statusbar'), !status);
      }
      logs.push({ kind: 'view', id, outcome: expected });
    }
    const menu = id => click(app, `[data-app-menu-id="${id}"]`);
    for (const group of ['file','edit','view','help']) {
      await menu(group);
      entries.inventory(await getIds('.app-menu-popover:not(.app-menu-submenu) [data-menu-action]','data-menu-action'), entries.menus[group].split(' '), `应用菜单 ${group}`);
      if (group === 'view') {
        await click(app, '[data-menu-action="browser-submenu"]');
        entries.inventory(await getIds('.app-menu-submenu [data-menu-action]', 'data-menu-action'), entries.menus.browser.split(' '), '浏览器子菜单');
      }
      await menu(group);
    }
    await menu('edit');
    await click(app,'[data-menu-action="settings"]');
    await wait(() => testVisible(app, '.settings-detail-inner'), '编辑菜单打开设置');
    await menu('help');
    await click(app,'[data-menu-action="about"]');
    await wait(() => app.evaluate('document.querySelector("[data-settings-id=about][aria-current=page]") && document.querySelector(".settings-detail").textContent.includes("当前版本")'), '帮助菜单打开关于');
    await menu('file');
    await click(app,'[data-menu-action="temporary-chat"]');
    await wait(() => app.evaluate('[...document.querySelectorAll(".browser-tab [role=tab]")].some(item => item.getAttribute("aria-selected")==="true" && item.textContent.includes("临时聊天"))'), '确认临时聊天标签已打开');
    await key(app, ',', 'Comma', 2, 188);
    await wait(() => app.evaluate('Boolean(document.querySelector("[data-settings-id=general][aria-current=page]"))'), 'Ctrl+, 打开常规设置');
    return { logs, rows, menuItems: Object.keys(entries.registeredMenuOutcomes).length, shortcuts: entries.shortcuts.length,
      executedMenu: ['编辑 → 设置','帮助 → 关于 Scodex','视图 → 浏览器子菜单','文件 → 临时聊天'],
      executedShortcuts:['Ctrl+,'],
      coverage: '所有分类与主视图实际打开。其余已登记菜单项和快捷键核对了入口，逐项业务执行需要矩阵中的前置条件。' };
  });
}
function contrastTest(selector) {
  const node = document.querySelector(selector);
  if (!node || !node.getClientRects().length) return null;
  const numbers = value => {
    const channels = [...value.matchAll(/[-\d.]+/g)].map(m=>Number(m[0]));
    if (value.startsWith('color(srgb ')) for (let index = 0; index < 3; index++) channels[index] *= 255;
    return channels;
  };
  const foreground = getComputedStyle(node).color;
  const ownBackground = getComputedStyle(node).backgroundColor;
  const ancestors = [];
  for (let element = node; element; element = element.parentElement) ancestors.push(numbers(getComputedStyle(element).backgroundColor));
  const background = ancestors.reverse().reduce((base, [r,g,b,a = 1]) => [r,g,b].map((v,i) => v*a + base[i]*(1-a)), [255,255,255]);
  const luminance = rgb => rgb.map(x => {const v=x/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((sum,v,i) => sum + v*[.2126,.7152,.0722][i],0);
  const a = luminance(numbers(foreground).slice(0,3)); const b = luminance(background);
  return { foreground, ownBackground, contrast: (Math.max(a,b)+.05)/(Math.min(a,b)+.05), size: getComputedStyle(node).fontSize };
}
async function saveAppearanceAndReload(app, update) {
  const before = await app.evaluate('performance.timeOrigin');
  await app.evaluate(`window.scodex.savePreferences(${quote(update)})`);
  await app.evaluate('setTimeout(() => location.reload(), 0)');
  await wait(() => app.evaluate(`performance.timeOrigin !== ${before} && document.documentElement.dataset.workbenchReady === 'true'`), '偏好重读后界面就绪', 15000);
}
async function checkThemeContrast(executable, output) {
  return withProfileResult(executable, undefined, async ({ launch }) => {
    const app = await launch();
    const subjects = [
      ['外观', '.settings-row:has([aria-label="独立明暗主题"]) .settings-row-copy p'],
      ['浏览器', '.reference-settings > p'], ['模型与连接', '.settings-detail-heading p'],
      ['存储空间', '.storage-device p'], ['Git', '.integration-instructions > p'],
    ];
    const evidence=[];
    for (const [name, update, width] of [
      ['浅色', {themeMode:'light', backgroundColor:null}, 1170], ['深色',{themeMode:'dark'},1064],
      ['浅色模式自定义近黑背景',{themeMode:'light',appearancePreset:'scodex',backgroundColor:'#111111',foregroundColor:'#f6c67d'},720],
    ]) {
      await app.command('Emulation.setDeviceMetricsOverride', {width,height:720,deviceScaleFactor:1,mobile:false});
      await saveAppearanceAndReload(app, update);
      await wait(() => app.evaluate(`document.querySelector('.app-shell')?.dataset.theme===${quote(update.themeMode)}`), '实际主题已应用', 6000);
      for (const [category, selector] of subjects) {
        await selectSettings(app, category);
        const result = await wait(() => app.evaluate(`(${contrastTest.toString()})(${quote(selector)})`), `测量 ${name}/${category}`);
        assert.ok(result.contrast >= 4.5, `${name}/${category}: ${result.contrast}`);
        evidence.push({name, category, width, ...result});
      }
    }
    await app.command('Emulation.clearDeviceMetricsOverride');
    await saveAppearanceAndReload(app, {themeMode:'dark',backgroundColor:null,foregroundColor:null});
    await app.evaluate('window.scodex.runWindowCommand("zoom-in")');
    await selectSettings(app, '外观');
    const zoomed = await wait(() => app.evaluate(`(${contrastTest.toString()})(${quote(subjects[0][1])})`), '缩放后说明文字');
    assert.ok(zoomed.contrast >= 4.5);
    evidence.push({name:'深色放大', category:'外观', ...zoomed});
    assert.equal(await app.evaluate(`document.querySelector(${quote(subjects[0][1])})?.textContent.trim()`), '浅色和深色共用配色、侧栏和字体。');
    if (output) {
      await app.evaluate(`document.querySelector(${quote(subjects[0][1])}).closest('.settings-row').scrollIntoView({block:'center'})`);
      const shot = await app.command('Page.captureScreenshot', { format:'png' });
      await fs.writeFile(path.join(output, 'dark-appearance.png'), Buffer.from(shot.data,'base64'));
    }
    return evidence;
  });
}

async function checkBrowserApproval(executable) {
  const visited = [];
  const requests = [];
  let expectedVisit = 'ask';
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.pathname === '/v1/models') {
      response.writeHead(200, { 'content-type': 'application/json' });
      return response.end(quote({ data: [{ id: 'fixture-browser-model' }] }));
    }
    if (url.pathname === '/v1/chat/completions') {
      try {
        let body = '';
        for await (const bytes of request) body += bytes;
        const data = JSON.parse(body);
        const visit = expectedVisit;
        const done = data.messages.some(item => item.role === 'tool');
        requests.push({ visit, done, offered: data.tools?.some(tool => tool.function?.name === 'browser_open') });
        const delta = done ? { content: '回环网页操作已结束' } : { tool_calls: [{ index:0, id:'call_' + randomUUID().replaceAll('-', ''), type:'function',
          function:{ name:'browser_open', arguments:quote({ url:`http://127.0.0.1:${server.address().port}/page/${visit}` }) } }] };
        response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
        return response.end(`data: ${quote({choices:[{delta}]})}\n\ndata: ${quote({choices:[{delta:{},finish_reason:done?'stop':'tool_calls'}]})}\n\ndata: [DONE]\n\n`);
      } catch (error) { response.writeHead(500); return response.end(error.message); }
    }
    if (url.pathname.startsWith('/page/')) {
      visited.push(url.pathname.split('/').at(-1));
      response.writeHead(200, { 'content-type': 'text/html' });
      return response.end('<title>Isolated browser approval fixture</title><p>Local page</p>');
    }
    response.writeHead(404); response.end();
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    return await withProfileResult(executable, undefined, async ({ launch }) => {
      const app = await launch();
      await grantLocalFixture(app);
      await app.evaluate(`window.scodex.saveModelConnection(${quote({ name:'仅本机浏览器测试', baseUrl:`http://127.0.0.1:${server.address().port}/v1`, models:['fixture-browser-model'],
        model:'fixture-browser-model', apiKey:'isolated-loopback-fixture', toolProtocol:'native' })})`);
      await saveAppearanceAndReload(app, {browserAiEnabled:true});
      const permission = await app.evaluate('window.scodex.getAppState().then(s=>s.agentSettings)');
      assert.equal(permission.approvalPolicy,'never');
      assert.equal(permission.sandboxMode,'danger-full-access');
      const run = async (mode, button, text) => {
        expectedVisit = mode === 'ask' ? 'ask' : 'project';
        await selectSettings(app, '浏览器');
        await click(app, '[aria-label="浏览器操作审批"] button', button);
        await wait(() => app.evaluate(`window.scodex.getIntegrationConfig().then(config=>config.browser.exists && config.browser.approvalMode===${quote(mode)})`), '审批偏好已应用', 7000);
        await click(app, '[data-app-menu-id="file"]');
        await click(app, '[data-menu-action="new-chat"]');
        await wait(() => testVisible(app, 'textarea' + aria('输入工作内容')), '聊天输入框',8000);
        if (await testVisible(app, 'button' + aria('退出计划模式'))) await click(app, 'button' + aria('退出计划模式'));
        const beforeSend = await app.evaluate(`window.scodex.getAppState().then(({preferences,permissionPolicy})=>({
          planning: Boolean(document.querySelector('[aria-label="退出计划模式"]')),
          contextAccess:preferences.contextAccess, browserAiEnabled:preferences.browserAiEnabled,
          approvalPolicy:permissionPolicy.approvalPolicy, sandboxMode:permissionPolicy.sandboxMode
        }))`);
        assert.equal(beforeSend.planning, false);
        assert.notEqual(beforeSend.contextAccess, 'chat-only');
        assert.deepEqual([beforeSend.browserAiEnabled,beforeSend.approvalPolicy,beforeSend.sandboxMode], [true,'never','danger-full-access']);
        await fill(app, 'textarea' + aria('输入工作内容'), text);
        await click(app, 'button' + aria('发送消息'));
        return beforeSend;
      };
      // Use the same explicit browser intent so only the approval preference changes.
      const prompt = '请用内置浏览器打开本机测试网页。';
      const askContext = await run('ask', '每次询问', prompt);
      const stage = await wait(() => app.evaluate(`document.querySelector('.agent-approval') ? 'approval' : document.querySelector('.message-list')?.textContent.includes('回环网页操作已结束') ? 'done' : false`), '网页审批条', 40000);
      assert.equal(stage,'approval');
      assert.deepEqual(visited, []);
      await click(app, '.agent-approval-actions button','允许本次网页操作');
      await wait(() => visited.includes('ask'), '审批后访问',15000);
      await wait(() => app.evaluate('!document.querySelector("[aria-label=停止生成]")'), '审批任务完成',30000);
      const projectContext = await run('never_ask', '遵循项目权限', prompt);
      const next = await wait(async () => {
        if (await testVisible(app, '.agent-approval')) return 'unexpected-approval';
        return visited.includes('project') ? 'visited' : false;
      }, '按项目权限直接访问',25000).catch(async error => {
        const ui = await app.evaluate('document.querySelector(".message-list")?.innerText || document.querySelector(".toast")?.innerText || "无聊天消息"');
        throw new Error(error.message + ' ' + JSON.stringify({visited,requests,ui:ui.slice(-1200)}));
      });
      assert.equal(next,'visited');
      await wait(() => app.evaluate('!document.querySelector("[aria-label=停止生成]")'), '按项目权限任务完成',30000);
      assert.deepEqual(visited, ['ask','project']);
      for (const visit of ['ask','project']) assert.ok(requests.some(item => item.visit === visit && item.offered));
      return { askBlocksBeforeApproval:true, appliesProjectPolicy:true, askContext, projectContext, visited, requests };
    });
  } finally { await new Promise(resolve=>server.close(resolve)); }
}

async function main() {
  assert.equal(process.platform, 'win32');
  assert.ok(process.argv[2], '提供候选 EXE 的绝对路径');
  const executable = await fs.realpath(process.argv[2]);
  const output = process.argv[3] && path.resolve(process.argv[3]);
  assert.equal(path.extname(executable).toLowerCase(), '.exe');
  if (output) await fs.mkdir(output, {recursive:true});
  entries.validateExpected();
  const checks = [];
  const cases = {
    'first-save': () => checkFirstSave(executable),
    'legacy-save': () => checkFirstSave(executable, JSON.stringify({ compatibilityMarker: { keep: true } })),
    'damaged': () => checkDamaged(executable), 'locked': () => checkLocked(executable),
    'references': () => checkReferences(executable), 'screenshot': () => checkScreenshot(executable),
    'entries': () => checkEntries(executable), 'theme-contrast': () => checkThemeContrast(executable, output),
    'browser-approval': () => checkBrowserApproval(executable),
  };
  const run = process.env.SCODEX_SETTINGS_TEST_CASES?.split(',') || Object.keys(cases);
  for (const id of run) {
    assert.ok(cases[id], `未知测试 ${id}`);
    try { checks.push({id,status:'passed',evidence:await cases[id]()}); console.log('PASS', id); }
    catch (error) { checks.push({id,status:'failed',error:String(error.stack || error)}); console.error('FAIL', id, error); process.exitCode = 1; }
    if (output) await fs.writeFile(path.join(output,'report.json'), JSON.stringify({executable,version,checks},null,2)+'\n');
  }
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
