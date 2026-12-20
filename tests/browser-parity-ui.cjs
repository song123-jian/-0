const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const { hasAppServer } = require('./app-server-ui-process.cjs');
const appServerRequired = process.argv.includes('--app-server');
const websiteRequestCounts = new Map();

const root = path.resolve(__dirname, '..');
const executable = path.resolve(process.env.SCODEX_BROWSER_PARITY_EXE || path.join(root, 'release/round-1.3.81/candidate-r9/win-unpacked/Scodex工作台.exe'));
const output = path.resolve(process.env.SCODEX_BROWSER_PARITY_OUTPUT || path.join(root, 'release/round-1.3.81/browser-parity-r9-ui'));
const relative = path.relative(path.join(root, 'release'), output);
if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw Error('UI 报告目录必须在项目 release 内。');
const fixture = path.join(output, 'fixture');
const profile = path.join(fixture, 'profile');
const home = path.join(fixture, 'home');
const first = path.join(fixture, 'first');
const second = path.join(fixture, 'second');
const extension = path.join(fixture, 'extension');
const downloads = path.join(fixture, 'downloads');
const version = require(path.join(root, 'package.json')).version;
const report = { status: '未测试', executable, version, checks: [] };
let app, socket, page, server, fixtureOwned = false;
let receivedUploadPosts = 0;
let receivedContactSubmissions = 0;
let receivedLoginSubmissions = 0;
const screenshotScopeOnly = process.argv.includes('--screenshot-scope');
const screenshotPreferenceOnly = process.argv.includes('--screenshot-preference');
const screenshotRegionOnly = process.argv.includes('--screenshot-region');
const siteUploadOnly = process.argv.includes('--site-upload');
const loginOnly = process.argv.includes('--login-autofill');
const supabaseLoginOnly = process.argv.includes('--supabase-login');
const websiteBoundariesOnly = process.argv.includes('--website-tools-boundaries');
const websiteSitesOnly = process.argv.includes('--website-tools-sites');
const websiteToolsOnly = websiteBoundariesOnly || websiteSitesOnly || process.argv.includes('--website-tools');
const websiteRuns = [];
let websiteCatalogGate, websiteCatalogReady = false;
const websiteModelChecks = new Map();
let websiteFixtureError;
let manualWebsiteTabId;
const contactRestartOnly = process.argv.includes('--contact-restart');
const contactOnly = contactRestartOnly || process.argv.includes('--contact-autofill');

async function launch(port) {
  app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--disable-gpu'], {
    windowsHide: true, stdio: 'ignore',
    env: { ...process.env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') },
  });
  const target = await wait(async () => (await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json()))
    .find(item => item.type === 'page' && item.url.startsWith('file:')), 'Electron ready', 45000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket);
  await wait(() => page.evaluate('window.scodex.getAppState().then(state => state.version)'), 'Workbench ready');
  assert.equal(await page.evaluate('window.scodex.getAppState().then(state => state.version)'), version);
}

async function stop() {
  if (page && app?.exitCode === null) await page.evaluate('window.scodex.quitApp()').catch(() => {});
  if (app && app.exitCode === null) await wait(() => app.exitCode !== null || app.signalCode !== null, 'Electron exit', 15000).catch(() => app.kill());
  socket?.close(); socket = null; page = null;
}

const evaluate = expression => page.evaluate(expression);
const click = selector => evaluate('(async () => { const target = ' + JSON.stringify(selector) + '; if (target.startsWith(".activity-rail")) { const back = document.querySelector(".main-panel [aria-label=\\"返回聊天\\"]"); if (back) { back.click(); return true; } const toggle = document.querySelector(".app-menu-navigation button[aria-controls=\\"workbench-sidebar\\"]"); if (toggle && toggle.getAttribute("aria-expanded") !== "true") { if (toggle.disabled) throw Error("Sidebar navigation is unavailable"); toggle.click(); await new Promise(requestAnimationFrame); } const more = document.querySelector(".sidebar-feature-navigation button[aria-controls=\\"activity-more-menu\\"]"); if (!more) throw Error("Missing sidebar navigation"); if (!document.querySelector("#activity-more-menu")) { more.click(); await new Promise(requestAnimationFrame); } const home = document.querySelector("#activity-more-menu [data-view=\\"assistant\\"]"); if (!home) throw Error("Missing project navigation"); home.click(); return true; } const item = document.querySelector(target); if (!item || item.disabled) throw Error("Missing button: " + target); item.click(); return true; })()');
const input = (selector, value) => evaluate('(() => { const item = document.querySelector(' + JSON.stringify(selector) + '); if (!item) throw Error("Missing field"); const proto = item instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, "value").set.call(item, ' + JSON.stringify(value) + '); item.dispatchEvent(new Event("input", { bubbles: true })); return true; })()');
const select = (selector, value) => evaluate('(() => { const item = document.querySelector(' + JSON.stringify(selector) + '); if (!item) throw Error("Missing select"); item.value = ' + JSON.stringify(value) + '; item.dispatchEvent(new Event("change", { bubbles: true })); return true; })()');
const browserAction = action => evaluate('window.scodex.browserAction(' + JSON.stringify(action) + ')');
const extensions = () => evaluate('window.scodex.getBrowserExtensions()');
const preferences = () => evaluate('window.scodex.getAppState().then(state => state.preferences)');

async function openBrowserSettings() {
  await wait(() => evaluate('Boolean(document.querySelector(".settings-activity"))'), 'Settings button ready');
  await click('.settings-activity');
  await wait(() => evaluate('Boolean(document.querySelector(".settings-category-list"))'), 'Settings ready');
  await evaluate('[...document.querySelectorAll(".settings-category")].find(item => item.textContent.trim() === "浏览器").click()');
  await wait(() => evaluate('document.querySelector(".settings-detail-heading h1")?.textContent === "浏览器"'), 'Browser settings ready');
}

async function extensionMarker(port, url) {
  const target = await wait(async () => (await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json()))
    .find(item => item.type === 'page' && item.url === url), 'Web page target');
  const webSocket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(resolve => webSocket.addEventListener('open', resolve, { once: true }));
  try { return await connect(webSocket).evaluate('document.documentElement.dataset.scodexParityExtension || ""'); }
  finally { webSocket.close(); }
}

async function openScreenshot() {
  await click('[aria-label="标签页选项"]');
  await evaluate('[...document.querySelectorAll(".browser-options button")].find(item => item.textContent.includes("批注截图")).click()');
  await wait(() => evaluate('document.querySelector(".browser-screenshot-editor canvas")?.getContext("2d").getImageData(0, 0, 1, 1).data[3] > 0'), 'Captured webpage in editor');
}

async function chooseProject(id) {
  const selector = '[data-project-id=' + JSON.stringify(id) + ']';
  await click(selector);
  await wait(() => evaluate('document.querySelector(' + JSON.stringify(selector) + ')?.getAttribute("aria-current") === "true" && Boolean(document.querySelector(".composer-plus"))'), 'Active project ' + id);
}

async function checkScreenshotScope() {
  const hasEditor = () => evaluate('Boolean(document.querySelector(".browser-screenshot-editor"))');
  const imageCount = () => evaluate('document.querySelectorAll(".composer-image-preview-list img").length');
  await openScreenshot();
  await chooseProject('second');
  assert.equal(await hasEditor(), false, 'A screenshot awaiting annotation must close when switching to another project');
  assert.equal(await imageCount(), 0, 'The source image did not enter the second project');
  report.checks.push({ name: 'project-change-discards-unattached-screenshot', status: '成功' });

  await openScreenshot();
  await click('[aria-label="新聊天"]');
  await wait(async () => !(await hasEditor()), 'Unattached screenshot cleared on chat change');
  assert.equal(await imageCount(), 0);
  await openScreenshot();
  await click('.browser-screenshot-editor .primary-button');
  await wait(async () => await imageCount() === 1 && !(await hasEditor()), 'Screenshot added to the selected chat draft');
  await chooseProject('first');
  assert.equal(await imageCount(), 0);
  await chooseProject('second');
  assert.equal(await imageCount(), 1);
  report.checks.push({ name: 'chat-change-isolates-screenshot-and-original-draft', status: '成功' });
}

async function checkScreenshotPreference(port, url) {
  const field = '[aria-label="网页截图默认操作"]';
  const editor = () => evaluate('Boolean(document.querySelector(".browser-screenshot-editor"))');
  const imageCount = () => evaluate('document.querySelectorAll(".composer-image-preview-list img").length');
  const openActions = async mode => {
    await click('[aria-label="标签页选项"]');
    assert.equal(await evaluate('document.querySelector(".browser-options [data-screenshot-action]").dataset.screenshotAction'), mode);
  };
  const readField = () => evaluate('document.querySelector(' + JSON.stringify(field) + ')?.value');
  const liveImage = () => evaluate('document.querySelector(".composer-image-preview-list img")?.naturalWidth > 0');
  const activeChat = () => evaluate('document.querySelector("[data-chat-id][aria-current=true]")?.dataset.chatId');
  const sourceChat = await wait(activeChat, 'Seeded project chat ready');
  await wait(() => evaluate('window.scodex.getAppState().then(s => s.library.conversations.some(c => c.projectId === "first" && c.id === ' + JSON.stringify(sourceChat) + '))'), 'First project owns the source chat');
  await openBrowserSettings();
  assert.equal(await readField(), 'annotate');
  await click('.activity-rail [aria-label="主页"]');
  await openActions('annotate');
  await click('[data-screenshot-action="annotate"]');
  await wait(editor, 'Default annotates');
  await click('[aria-label="关闭截图批注"]');
  assert.equal(await imageCount(), 0);
  report.checks.push({ name: 'default-screenshot-opens-annotation', status: '成功' });

  await openBrowserSettings();
  await select(field, 'attach');
  await wait(async () => (await preferences()).browserScreenshotAction === 'attach', 'Screenshot default saved');
  assert.equal(JSON.parse(await fs.readFile(path.join(profile, 'settings.json'), 'utf8')).preferences.browserScreenshotAction, 'attach');
  await click('.activity-rail [aria-label="主页"]');
  await openActions('attach');
  await click('[data-screenshot-action="attach"]');
  await wait(liveImage, 'Default adds actual captured image to draft');
  assert.equal(await editor(), false);
  await chooseProject('second');
  assert.equal(await imageCount(), 0);
  await openActions('attach');
  await click('[data-screenshot-action="annotate"]');
  await wait(editor, 'Choose annotation when direct attachment is preferred');
  await click('[aria-label="关闭截图批注"]');
  await chooseProject('first');
  assert.equal(await activeChat(), sourceChat);
  await wait(liveImage, 'Image remains in the original project chat');
  report.checks.push({ name: 'direct-screenshot-and-annotation-override-isolate-project-drafts', status: '成功' });

  await stop(); await launch(port);
  await openBrowserSettings();
  assert.equal(await readField(), 'attach');
  await click('.activity-rail [aria-label="主页"]');
  await chooseProject('second');
  await browserAction({ type: 'new', url });
  await wait(() => evaluate('window.scodex.getBrowserState().then(state => state.tabs.some(tab => tab.url === ' + JSON.stringify(url) + ' && !tab.loading))'), 'Manual page reloaded');
  await openActions('attach');
  await click('[data-screenshot-action="attach"]');
  await wait(liveImage, 'Restored choice attaches actual image after restart');
  assert.equal(await editor(), false);
  report.checks.push({ name: 'screenshot-default-restores-and-works-after-restart', status: '成功' });
}

async function checkScreenshotRegion(port, url) {
  const field = 'select[aria-label="批注截图范围"]';
  const action = 'select[aria-label="网页截图默认操作"]';
  const homeButton = '.activity-rail [aria-label="主页"]';
  const canvas = '.browser-screenshot-editor canvas';
  const attach = '.browser-screenshot-editor .primary-button';
  const imageCount = () => evaluate('document.querySelectorAll(".composer-image-preview-list img").length');
  const disk = async () => JSON.parse(await fs.readFile(path.join(profile, 'settings.json'), 'utf8')).preferences;
  const activeValue = selector => evaluate('document.querySelector(' + JSON.stringify(selector) + ')?.value');
  const screenshot = async type => {
    await click('[aria-label="标签页选项"]');
    await click('[data-screenshot-action="' + type + '"]');
    await wait(() => evaluate('document.querySelector(' + JSON.stringify(canvas) + ')?.getContext("2d").getImageData(0, 0, 1, 1).data[3] === 255'), 'Capture rendered to annotation canvas');
    return evaluate('(() => { const e = document.querySelector(' + JSON.stringify(canvas) + '), r = e.getBoundingClientRect(); const ctx = e.getContext("2d"); const sample = x => Array.from(ctx.getImageData(x, 0, 1, 1).data); return { left: sample(0), right: sample(e.width - 1), x: r.x + e.clientLeft, y: r.y + e.clientTop, width: e.width, height: e.height, displayWidth: e.clientWidth, displayHeight: e.clientHeight }; })()');
  };
  const savedImage = async () => {
    await wait(() => evaluate('document.querySelector(".composer-image-preview-list img")?.naturalWidth > 0'), 'Screenshot in current draft');
    return evaluate('(() => { const image = document.querySelector(".composer-image-preview-list img"), output = document.createElement("canvas"); output.width = image.naturalWidth; output.height = image.naturalHeight; const ctx = output.getContext("2d"); ctx.drawImage(image, 0, 0); const sample = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data); const left = sample(0, 0); const pixels = ctx.getImageData(0, 0, output.width, output.height).data; return { maxColorDeviation: pixels.reduce((max, value, index) => Math.max(max, Math.abs(value - left[index % 4])), 0), width: output.width, height: output.height, left, right: sample(output.width - 1, 0) }; })()');
  };
  const isRed = ([r, g, b, a]) => r > 200 && g < 80 && b < 100 && a === 255;
  const isBlue = ([r, g, b, a]) => r < 60 && g < 130 && b > 180 && a === 255;
  // Draft images pass through JPEG compression; check pixel color within a small tolerance.
  const sameColor = (actual, expected) => actual.every((value, index) => Math.abs(value - expected[index]) <= 6);
  await openBrowserSettings(); assert.equal(await activeValue(field), 'full');
  await click(homeButton); await click('[aria-label="新聊天"]');
  const full = await screenshot('annotate');
  await click(attach);
  const firstImage = await savedImage();
  assert.ok(isRed(full.left) && isBlue(full.right), 'Fixture rendered both colors');
  assert.equal(firstImage.width, full.width); assert.equal(firstImage.height, full.height);
  assert.ok(sameColor(firstImage.left, full.left) && sameColor(firstImage.right, full.right));
  assert.ok(firstImage.maxColorDeviation > 100);
  report.checks.push({ name: 'full-annotation-exports-entire-viewport', status: '成功', actual: firstImage });

  await chooseProject('second');
  assert.equal(await imageCount(), 0);
  await openBrowserSettings(); await select(field, 'selection'); await select(action, 'attach');
  await wait(async () => { const p = await disk(); return p.browserScreenshotRegion === 'selection' && p.browserScreenshotAction === 'attach'; }, 'Selection and action persisted');
  await stop(); await launch(port);
  await wait(() => evaluate('Boolean(document.querySelector(\'[data-project-id="second"][aria-current="true"]\'))'), 'Second project restored');
  await openBrowserSettings(); assert.equal(await activeValue(field), 'selection'); assert.equal(await activeValue(action), 'attach');
  await click(homeButton); await click('[aria-label="新聊天"]');
  await browserAction({ type: 'new', url });
  await wait(() => evaluate('window.scodex.getBrowserState().then(state => state.tabs.some(tab => tab.url === ' + JSON.stringify(url) + ' && !tab.loading))'), 'Second project page reloaded');
  const dimensions = await screenshot('attach');
  assert.equal(await imageCount(), 0);
  assert.equal(await evaluate('document.querySelector(' + JSON.stringify(attach) + ').disabled'), true);
  const x = Math.round(dimensions.x + dimensions.displayWidth * 0.75);
  const y = Math.round(dimensions.y + dimensions.displayHeight * 0.14);
  const shift = Math.round(dimensions.displayWidth * 0.12);
  await page.command('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await page.command('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  assert.equal(await evaluate('document.querySelector(' + JSON.stringify(attach) + ').disabled'), true, 'Click alone cannot attach');
  await page.command('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await page.command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x - shift, y: y + 24, button: 'left', buttons: 1 });
  await page.command('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x - shift, y: y + 24, button: 'left', clickCount: 1 });
  await wait(() => evaluate('!document.querySelector(' + JSON.stringify(attach) + ').disabled'), 'Valid selection enabled attachment');
  await click(attach);
  const cropped = await savedImage();
  assert.ok(cropped.width > 0 && cropped.width < dimensions.width);
  assert.ok(cropped.height > 0 && cropped.height < dimensions.height);
  assert.ok(cropped.maxColorDeviation <= 6, 'No overlay or other region may appear in the attachment');
  assert.ok(sameColor(cropped.left, firstImage.right) && sameColor(cropped.right, firstImage.right));
  assert.ok(Math.abs(cropped.width - shift * dimensions.width / dimensions.displayWidth) < 3);
  assert.ok(Math.abs(cropped.height - 24 * dimensions.height / dimensions.displayHeight) < 3);
  assert.equal(await imageCount(), 1);
  assert.equal(await evaluate('Boolean(document.querySelector(".browser-screenshot-editor"))'), false);
  report.checks.push({ name: 'restored-region-requires-selection-and-exports-only-selected-pixels', status: '成功', actual: cropped });
}

async function checkSiteUpload(port, base) {
  const sample = path.join(fixture, 'upload.txt');
  const sampleText = 'Scodex browser upload fixture';
  await fs.writeFile(sample, sampleText);
  const deniedUrl = base + '/upload-form';
  const allowedUrl = deniedUrl.replace('127.0.0.1', 'localhost');
  async function openForm(url) {
    await browserAction({ type: 'new', url });
    const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json())).find(item => item.url === url), 'Upload form target');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
    return { page: connect(ws), close: () => ws.close() };
  }
  async function submit(url, { text = false, cross = false } = {}) {
    const target = await openForm(url);
    try {
      const { page } = target;
      await wait(() => page.evaluate('Boolean(document.getElementById("upload"))'), 'Local upload form ready');
      if (!text) {
        const { root } = await page.command('DOM.getDocument');
        const { nodeId } = await page.command('DOM.querySelector', { nodeId: root.nodeId, selector: '#file' });
        assert.ok(nodeId);
        await page.command('DOM.setFileInputFiles', { files: [sample], nodeId });
        assert.equal(await page.evaluate('document.getElementById("file").files[0].name'), 'upload.txt');
      }
      await page.evaluate('document.getElementById(' + JSON.stringify(text ? 'text' : cross ? 'cross' : 'upload') + ').click()');
      return await wait(() => page.evaluate('document.getElementById("result").textContent || null'), 'Upload request resolution');
    } finally { target.close(); }
  }
  const uploadField = '[aria-label="127.0.0.1 上传权限"]';
  await openBrowserSettings();
  await input('[aria-label="网站或主机名"]', '127.0.0.1');
  await click('.integration-site-form button');
  await wait(() => evaluate('Boolean(document.querySelector(' + JSON.stringify(uploadField) + '))'), 'Site upload rule appears');
  assert.equal((await preferences()).browserSiteRules[0].upload, 'allow');
  await click('.activity-rail [aria-label="主页"]');
  assert.match(await submit(deniedUrl), new RegExp(sampleText));
  assert.equal(receivedUploadPosts, 1);
  report.checks.push({ name: 'default-sites-can-upload-a-selected-file', status: '成功' });

  await openBrowserSettings();
  await select(uploadField, 'block');
  await wait(async () => (await preferences()).browserSiteRules[0]?.upload === 'block', 'Site upload blocked');
  assert.equal(JSON.parse(await fs.readFile(path.join(profile, 'settings.json'), 'utf8')).preferences.browserSiteRules[0].upload, 'block');
  await click('.activity-rail [aria-label="主页"]');
  assert.equal(await submit(deniedUrl), 'blocked');
  await wait(() => evaluate('document.querySelector(".browser-ai-notice")?.textContent.includes("禁止")'), 'User sees the upload block');
  assert.equal(await submit(deniedUrl, { cross: true }), 'blocked');
  assert.equal(receivedUploadPosts, 1, 'Neither denied upload reaches the receiver');
  assert.equal(await submit(deniedUrl, { text: true }), 'note=still-works');
  assert.match(await submit(allowedUrl), new RegExp(sampleText));
  assert.equal(receivedUploadPosts, 3);
  report.checks.push({ name: 'site-upload-policy-denies-file-but-keeps-other-host-and-text-forms-working', status: '成功' });

  await stop(); await launch(port);
  await openBrowserSettings();
  await wait(() => evaluate('document.querySelector(' + JSON.stringify(uploadField) + ')?.value === "block"'), 'Restored upload rule');
  await click('.activity-rail [aria-label="主页"]');
  await chooseProject('second');
  assert.equal(await submit(deniedUrl), 'blocked');
  assert.equal(receivedUploadPosts, 3, 'The restored rule prevents a network write');
  assert.match(await submit(allowedUrl), new RegExp(sampleText));
  assert.equal(receivedUploadPosts, 4);
  report.checks.push({ name: 'upload-policy-restores-and-applies-in-second-project', status: '成功' });
}

async function checkContactAutofill(port, base) {
  const record = '本机联络示例';
  const person = '合成联系人';
  const originalEmail = 'contact-initial@example.invalid';
  const editedEmail = 'contact-edited@example.invalid';
  const file = path.join(profile, 'browser-contacts.json');
  const edit = '[aria-label="编辑联系信息 ' + record + '"]';
  const manager = 'button[aria-label="管理联系信息"]';
  const form = '.browser-contact-form';
  const picker = '.browser-contact-picker';
  const homeButton = '.activity-rail [aria-label="主页"]';
  const button = (selector, caption) => wait(() => evaluate('(() => { const button = Array.from(document.querySelectorAll(' + JSON.stringify(selector) + ')).find(item => item.textContent.trim() === ' + JSON.stringify(caption) + '); if (!button || button.disabled) return false; button.click(); return true; })()'), 'Button ' + caption);
  const exists = selector => evaluate('Boolean(document.querySelector(' + JSON.stringify(selector) + '))');
  const selector = name => form + ' input[name=' + JSON.stringify(name) + ']';
  const settings = async () => { await openBrowserSettings(); await click(manager); };
  const openPicker = async () => {
    await click('[aria-label="标签页选项"]');
    await button('.browser-options button', '填写联系信息');
    await wait(() => exists(picker + ' select'), 'Contact picker ready');
    assert.equal(await evaluate('document.querySelector(".browser-contact-origin").textContent'), base);
  };
  const openForm = async (suffix) => {
    const url = base + suffix;
    await browserAction({ type: 'new', url });
    const tab = await wait(() => evaluate('window.scodex.getBrowserState().then(s => s.tabs.find(t => t.id === s.activeId && !t.loading && t.url === ' + JSON.stringify(url) + '))'), 'Contact page active');
    const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json())).find(item => item.url === url), 'Contact page target');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
    return { tab, contents: connect(ws), close: () => ws.close() };
  };
  const fields = contents => contents.evaluate('Object.fromEntries(Array.from(document.querySelectorAll("input"), element => [element.id, element.value]))');
  async function verifyFill(suffix) {
    const view = await openForm(suffix);
    try {
      assert.equal((await fields(view.contents)).email, '', 'No fill after navigation');
      await openPicker();
      await button(picker + ' button', '填写');
      await wait(() => evaluate('!document.querySelector(".browser-contact-picker") && document.querySelector(".browser-ai-notice")?.textContent.includes("已填写 2")'), 'Filled selected contact');
      const actual = await fields(view.contents);
      assert.deepEqual(actual, { name: person, email: editedEmail, tel: 'preserved', hidden: '', password: '' });
      assert.equal(receivedContactSubmissions, 0, 'Fill does not submit');
    } finally { view.close(); }
  }

  await settings();
  await button('.browser-contact-manager button', '新增联系信息');
  await input(selector('label'), record);
  await input(selector('name'), person);
  await input(selector('email'), contactRestartOnly ? editedEmail : originalEmail);
  await input(selector('tel'), '555-0100');
  await click(form + ' button[type="submit"]');
  await wait(() => exists(edit), 'Saved contact shown');
  if (contactRestartOnly) {
    await click(homeButton);
    await chooseProject('second');
  } else {
    await click(edit);
    await wait(() => exists(selector('email')), 'Edit contact form');
    assert.equal(await evaluate('document.querySelector(' + JSON.stringify(selector('email')) + ').value'), originalEmail);
    await input(selector('email'), editedEmail);
    await click(form + ' button[type="submit"]');
    await wait(async () => !await exists(form), 'Saved edit');
    const bytes = await fs.readFile(file, 'utf8');
    assert.equal(JSON.parse(bytes).version, 1);
    assert.ok(Buffer.from(JSON.parse(bytes).encrypted, 'base64').length > 20);
    for (const value of [record, person, originalEmail, editedEmail, '555-0100']) assert.equal(bytes.includes(value), false);
    report.checks.push({ name: 'contact-add-edit-and-encrypted-disk-readback', status: '成功' });

    await click(homeButton);
    await verifyFill('/contact-form?project=first');
    report.checks.push({ name: 'manual-form-fills-empty-matching-fields-without-submit', status: '成功' });

    const pending = await openForm('/contact-form?project=pending');
    try {
      await openPicker();
      const result = await evaluate('window.scodex.getBrowserContactChoices(' + JSON.stringify(pending.tab.id) + ', ' + JSON.stringify(pending.tab.url) + ')');
      await chooseProject('second');
      assert.equal(await exists(picker), false);
      const stale = await evaluate('window.scodex.fillBrowserContact(' + JSON.stringify(result.token) + ', ' + JSON.stringify(result.entries[0].id) + ').then(() => false, () => true)');
      assert.equal(stale, true);
      assert.equal((await fields(pending.contents)).email, '');
    } finally { pending.close(); }
    report.checks.push({ name: 'project-switch-rejects-stale-fill-and-keeps-source-unchanged', status: '成功' });
  }

  await stop();
  port = await freePort(); await launch(port);
  await wait(() => exists('[data-project-id="second"][aria-current="true"]'), 'Restored second project and its rendered navigation');
  await settings();
  await wait(() => exists(edit), 'Contact settings restored');
  await click(edit);
  await wait(() => exists(selector('email')), 'Restored contact can be edited');
  assert.equal(await evaluate('document.querySelector(' + JSON.stringify(selector('email')) + ').value'), editedEmail);
  await click(homeButton);
  await verifyFill('/contact-form?project=second');
  report.checks.push({ name: 'contact-and-actual-fill-restore-after-restart-in-second-project', status: '成功' });

  await settings();
  await wait(() => exists(edit), 'Restored contacts ready for removal');
  // Accept only this confirmation inside the isolated profile.
  await page.command('Page.enable');
  const opened = new Promise((resolve, reject) => {
    const listening = event => {
      const message = JSON.parse(event.data);
      if (message.method !== 'Page.javascriptDialogOpening') return;
      clearTimeout(timer); socket.removeEventListener('message', listening); resolve(message.params);
    };
    socket.addEventListener('message', listening);
    const timer = setTimeout(() => { socket.removeEventListener('message', listening); reject(Error('Removal confirmation did not open')); }, 5000);
  });
  const deleting = evaluate('document.querySelector(' + JSON.stringify('[aria-label="移除联系信息 ' + record + '"]') + ').click()');
  try {
    const dialog = await opened;
    assert.equal(dialog.type, 'confirm');
    assert.ok(dialog.message.includes(record));
    await page.command('Page.handleJavaScriptDialog', { accept: true });
  } finally { await deleting; }
  await wait(async () => !await exists(edit), 'Contact removed');
  assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).encrypted, '');
  report.checks.push({ name: 'contact-removal-persists', status: '成功' });
}

async function checkLoginAutofill(port, base) {
  const originalUser = 'scodex-ui-initial@example.invalid';
  const username = 'scodex-ui-edited@example.invalid';
  const password = 'Scodex UI fixture Password 25!';
  const file = path.join(profile, 'browser-logins.json');
  const manager = '.browser-login-manager';
  const form = '.browser-login-form';
  const picker = '.browser-login-picker';
  const homeButton = '.activity-rail [aria-label="主页"]';
  const edit = manager + ' [aria-label^="编辑登录记录 "]';
  const exists = selector => evaluate('Boolean(document.querySelector(' + JSON.stringify(selector) + '))');
  const button = (selector, caption) => wait(() => evaluate('(() => { const element = Array.from(document.querySelectorAll(' + JSON.stringify(selector) + ')).find(item => item.textContent.trim() === ' + JSON.stringify(caption) + '); if (!element || element.disabled) return false; element.click(); return true; })()'), 'Button ' + caption);
  const settings = async () => { await openBrowserSettings(); await click('button[aria-label="管理密码"]'); };
  const activeTab = url => wait(() => evaluate('window.scodex.getBrowserState().then(s => s.tabs.find(t => t.id === s.activeId && !t.loading && !t.error && t.url === ' + JSON.stringify(url) + '))'), 'Login page ready');
  const openForm = async url => {
    await browserAction({ type: 'new', url });
    const tab = await activeTab(url);
    const targets = 'http://127.0.0.1:' + port + '/json/list';
    const target = await wait(async () => (await fetch(targets).then(response => response.json())).find(item => item.url === url), 'Login page target');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
    return { tab, contents: connect(ws), close: () => ws.close() };
  };
  const openPicker = async () => {
    if (!await exists('.browser-options')) await click('[aria-label="标签页选项"]');
    await button('.browser-options button', '填写登录信息');
    await wait(() => exists(picker + ' .browser-contact-origin'), 'Login picker ready');
  };
  const fields = contents => contents.evaluate('Array.from(document.querySelectorAll("input"), field => field.value)');
  const requestChoice = tab => evaluate('window.scodex.getBrowserLoginChoices(' + JSON.stringify(tab.id) + ', ' + JSON.stringify(tab.url) + ')');
  const fillChoice = (choice, id) => evaluate('window.scodex.fillBrowserLogin(' + JSON.stringify(choice.token) + ', ' + JSON.stringify(id) + ').then(() => true, () => false)');
  const clickFill = () => click(picker + ' button[type=submit]');
  const verifyFill = async url => {
    const view = await openForm(url);
    try {
      assert.deepEqual(await fields(view.contents), ['', '']);
      await openPicker();
      assert.equal(await evaluate('document.querySelector(".browser-login-picker select option").textContent'), username);
      await clickFill();
      await wait(() => evaluate('Boolean(document.querySelector(".browser-ai-notice")?.textContent.includes("已填写登录信息")) && !document.querySelector(".browser-login-picker")'), 'Login fields filled');
      const values = await fields(view.contents);
      assert.ok(values[0] === username && values[1] === password, 'Only the selected synthetic account was written to the form');
      assert.equal(receivedLoginSubmissions, 0);
    } finally { view.close(); }
  };

  await settings();
  await button(manager + ' button', '新增登录记录');
  await input(form + ' [name=site]', base + '/login-form?workspace=first');
  await input(form + ' [name=username]', originalUser);
  await input(form + ' [name=password]', password);
  await button(form + ' button', '保存登录记录');
  await wait(() => exists(edit), 'Saved browser login shown');
  await click(edit);
  assert.equal(await evaluate('document.querySelector(".browser-login-form [name=password]").value'), '');
  await input(form + ' [name=username]', username);
  await button(form + ' button', '保存登录记录');
  await wait(() => evaluate('!document.querySelector(".browser-login-form") && document.querySelector(".browser-login-manager li")?.textContent.includes(' + JSON.stringify(username) + ')'), 'Edited browser login shown');
  const book = await evaluate('window.scodex.getBrowserLogins()');
  assert.ok(book.available && book.entries.length === 1 && book.entries[0].origin === base && book.entries[0].username === username);
  assert.deepEqual(Object.keys(book.entries[0]).sort(), ['id', 'origin', 'username']);
  const saved = await fs.readFile(file, 'utf8');
  assert.ok(JSON.parse(saved).encrypted && !saved.includes(password) && !saved.includes(username));
  report.checks.push({ name: 'login-add-edit-encrypted-with-metadata-only', status: '成功' });

  await click(homeButton);
  await verifyFill(base + '/login-form?workspace=first');
  report.checks.push({ name: 'manual-exact-origin-login-fill-without-submit', status: '成功' });
  await verifyFill(base + '/login-form?form=email');
  report.checks.push({ name: 'email-autocomplete-fills-same-origin-post-without-submit', status: '成功' });
  const other = await openForm(base.replace('127.0.0.1', 'localhost') + '/login-form?workspace=other');
  try {
    await openPicker();
    assert.ok(await evaluate('document.querySelector(".browser-login-picker").textContent.includes("没有为此网站保存")'));
    const choice = await requestChoice(other.tab);
    assert.equal(choice.entries.length, 0);
    assert.equal(await fillChoice(choice, book.entries[0].id), false);
    assert.deepEqual(await fields(other.contents), ['', '']);
    await button(picker + ' button', '返回');
  } finally { other.close(); }
  for (const variant of ['cross-origin', 'email-cross-origin', 'email-get', 'email-ambiguous']) {
    const wrongForm = await openForm(base + '/login-form?form=' + variant);
    try {
      await openPicker(); await clickFill();
      await wait(() => exists(picker + ' [role=alert]'), 'Unsafe or ambiguous login form refused');
      assert.ok((await fields(wrongForm.contents)).every(value => value === ''));
      await button(picker + ' button', '返回');
    } finally {
      wrongForm.close();
      await browserAction({ type: 'close', id: wrongForm.tab.id });
    }
  }
  report.checks.push({ name: 'different-origin-and-form-destination-protected', status: '成功' });

  const pending = await openForm(base + '/login-form?workspace=pending');
  try {
    const staleProject = await requestChoice(pending.tab);
    await chooseProject('second');
    assert.equal(await fillChoice(staleProject, book.entries[0].id), false);
    const staleTab = await requestChoice(pending.tab);
    await browserAction({ type: 'new' });
    await browserAction({ type: 'select', id: pending.tab.id });
    assert.equal(await fillChoice(staleTab, book.entries[0].id), false);
    const stalePage = await requestChoice(pending.tab);
    await browserAction({ type: 'reload', id: pending.tab.id });
    await activeTab(pending.tab.url);
    assert.equal(await fillChoice(stalePage, book.entries[0].id), false);
    assert.deepEqual(await fields(pending.contents), ['', '']);
  } finally { pending.close(); }
  report.checks.push({ name: 'project-tab-and-document-changes-revoke-choice', status: '成功' });

  await stop(); await launch(port);
  await wait(() => exists('[data-project-id="second"][aria-current="true"]'), 'Second project restored after restart');
  await settings();
  await wait(() => exists(edit), 'Login manager restored');
  await click(homeButton);
  await verifyFill(base + '/login-form?workspace=second');
  report.checks.push({ name: 'second-project-restores-login-and-fills-after-restart', status: '成功' });

  await settings();
  await wait(() => exists(edit), 'Restored login ready for removal');
  await page.command('Page.enable');
  const confirmation = new Promise((resolve, reject) => {
    const listen = event => {
      const message = JSON.parse(event.data);
      if (message.method !== 'Page.javascriptDialogOpening') return;
      clearTimeout(timer); socket.removeEventListener('message', listen); resolve(message.params);
    };
    socket.addEventListener('message', listen);
    const timer = setTimeout(() => { socket.removeEventListener('message', listen); reject(Error('Removal confirmation did not open')); }, 5000);
  });
  const deleting = click(manager + ' [aria-label^="移除登录记录 "]');
  const dialog = await confirmation;
  await page.command('Page.handleJavaScriptDialog', { accept: dialog.type === 'confirm' && dialog.message.includes('移除此网站') });
  await deleting;
  await wait(() => evaluate('document.querySelector(".browser-login-manager")?.textContent.includes("暂无登录记录")'), 'Login removed');
  assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).encrypted, '');
  report.checks.push({ name: 'login-removal-persisted', status: '成功' });
}

async function checkSupabaseLogin(port, initialUrl) {
  const sqlEditor = 'https://supabase.com/dashboard/project/scodexfixture/sql/new';
  const signIn = 'https://supabase.com/dashboard/sign-in?returnTo=%2Fproject%2Fscodexfixture%2Fsql%2Fnew';
  const provider = 'https://github.com/login?state=scodex_fixture';
  const dashboard = 'https://supabase.com/dashboard/org/scodexfixture';
  const ready = url => wait(async () => {
    const browser = await evaluate('window.scodex.getBrowserState()');
    return browser.tabs.find(tab => tab.id === browser.activeId && tab.url === url && !tab.loading && !tab.error);
  }, 'Loaded ' + new URL(url).pathname);
  const shown = () => evaluate('Boolean(document.querySelector(".browser-login-return"))');
  const press = label => wait(() => evaluate('(() => { const button = [...document.querySelectorAll(".browser-login-return button")].find(item => item.textContent === '
    + JSON.stringify(label) + '); if (!button || button.disabled) return false; button.click(); return true; })()'), label);
  const navigate = async url => {
    await input('[aria-label="搜索或输入网址"]', url);
    await evaluate('document.querySelector(".browser-address-toolbar").requestSubmit()');
  };
  const tab = await ready(initialUrl);
  const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(res => res.json()))
    .find(item => item.url === initialUrl), 'Browser tab target');
  const contentSocket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    contentSocket.addEventListener('open', resolve, { once: true });
    contentSocket.addEventListener('error', reject, { once: true });
  });
  const contents = connect(contentSocket);
  const pages = {
    [sqlEditor]: '<h1>Fixture SQL Editor</h1>',
    [signIn]: '<a href="' + provider + '">Continue with GitHub</a>',
    [provider]: '<a href="' + dashboard + '">Continue to Supabase</a>',
    [dashboard]: '<h1>Fixture Dashboard</h1>',
  };
  let authenticated = false;
  let fixtureError;
  const requests = [];
  contentSocket.addEventListener('message', event => {
    const data = JSON.parse(event.data);
    if (data.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = data.params;
    requests.push({ url: request.url, method: request.method });
    const redirect = request.url === sqlEditor && !authenticated;
    contents.command('Fetch.fulfillRequest', {
      requestId, responseCode: redirect ? 303 : pages[request.url] ? 200 : 404,
      responseHeaders: redirect ? [{ name: 'Location', value: signIn }] : [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
      body: Buffer.from(pages[request.url] || '').toString('base64'),
    }).catch(error => { fixtureError = error; });
  });
  try {
    await contents.command('Fetch.enable', { patterns: ['https://supabase.com/*', 'https://github.com/*']
      .map(urlPattern => ({ urlPattern, resourceType: 'Document', requestStage: 'Request' })) });
    await navigate(sqlEditor);
    assert.equal((await ready(signIn)).id, tab.id);
    await wait(shown, 'Supabase sign-in notice');
    assert.match(await evaluate('document.querySelector(".browser-login-return [role=status]").textContent'), /确认授权/);
    await contents.evaluate('document.querySelector("a").click()');
    assert.equal((await ready(provider)).id, tab.id);
    assert.equal(await shown(), true);
    await browserAction({ type: 'new' });
    await wait(async () => !await shown(), 'Other tab has no login notice');
    await assert.rejects(browserAction({ type: 'return-supabase-sql', id: tab.id }), /原登录标签页/);
    await browserAction({ type: 'select', id: tab.id });
    await wait(shown, 'Login notice resumes on original tab');
    report.checks.push({ name: 'supabase-login-prompt-follows-the-original-tab', status: '成功' });

    authenticated = true;
    await contents.evaluate('document.querySelector("a").click()');
    await ready(dashboard);
    await press('返回 SQL Editor');
    assert.equal((await ready(sqlEditor)).id, tab.id);
    await wait(async () => !await shown(), 'SQL Editor restored');
    assert.equal(await contents.evaluate('document.querySelector("h1").innerText'), 'Fixture SQL Editor');
    assert.equal(await contents.evaluate('typeof window.scodex'), 'undefined');
    const history = await evaluate('window.scodex.getBrowserHistory()');
    assert.ok(history.every(entry => !entry.url.includes('scodex_fixture') && !entry.url.includes('/dashboard/sign-in')));
    report.checks.push({ name: 'supabase-returns-to-the-original-editor-without-recording-auth-urls', status: '成功' });

    authenticated = false;
    await navigate(sqlEditor);
    await ready(signIn);
    await press('关闭提示');
    await wait(async () => !await shown(), 'Login notice dismissed');
    await assert.rejects(browserAction({ type: 'return-supabase-sql', id: tab.id }), /原登录标签页/);
    assert.equal((await ready(signIn)).id, tab.id);
    assert.ok(!fixtureError && requests.some(request => request.url === provider));
    assert.ok(requests.every(request => request.method === 'GET'));
    report.checks.push({ name: 'supabase-login-dismiss-does-not-navigate-or-submit', status: '成功' });
  } finally {
    await contents.command('Fetch.disable').catch(() => {});
    contentSocket.close();
  }
}

async function websiteToolFixture(body, response) {
  if (appServerRequired) assert.equal(await hasAppServer(app.pid), true, 'Each website model turn must use the actual bundled App Server');
  const names = (body.tools || []).map(item => item.function.name);
  const system = body.messages.filter(item => item.role === 'system').map(item => item.content).join('\n');
  const reply = delta => {
    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    response.end('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n'
      + 'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
  };
  if (system.includes('的独立方案评分者')) {
    assert.equal(names.length, 0);
    const prompt = body.messages.findLast(item => item.role === 'user' && typeof item.content === 'string');
    const match = prompt?.content.match(/<proposal-data>\n([\s\S]*?)\n<\/proposal-data>/);
    assert.ok(match && prompt.content.includes('SCODEX_WEBSITE_TOOL:'), 'Missing scoring fixture data');
    const candidate = JSON.parse(match[1]);
    assert.equal(typeof candidate.id, 'string');
    const scores = { correctness: 10, consistency: 10, evidence: 10, constraints: 10, verifiability: 10, risk: 10 };
    return reply({ content: JSON.stringify({ evaluations: [{ proposalId: candidate.id, scores, critique: 'Synthetic fixture score for the isolated website tool scenario.' }] }) });
  }
  if (/只读候选分析者|平等、独立处理同一任务/.test(system)) {
    return reply({ content: '候选：在本机测试页核对网站工具权限和回环结果。等主任务通过审批后执行。' });
  }
  const prompt = body.messages.findLast(item => item.role === 'user' && typeof item.content === 'string' && item.content.startsWith('SCODEX_WEBSITE_TOOL:'));
  assert.ok(prompt, 'Missing website tool fixture prompt');
  const testCase = prompt.content.slice('SCODEX_WEBSITE_TOOL:'.length).split('\n')[0];
  websiteRequestCounts.set(testCase, (websiteRequestCounts.get(testCase) || 0) + 1);
  const results = body.messages.filter(item => item.role === 'tool').map(item => JSON.parse(item.content));
  const send = (name, input) => reply({ tool_calls: [{ index: 0, id: 'website_' + randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(input) } }] });
  const done = () => { websiteModelChecks.set(testCase, true); reply({ content: '网站工具验收：' + testCase }); };
  if (testCase === 'disabled') {
    assert.ok(!names.includes('browser_webmcp_tools') && !names.includes('browser_webmcp_call'));
    return done();
  }
  assert.ok(names.includes('browser_webmcp_tools') && names.includes('browser_webmcp_call') && !names.includes('browser_cdp'), 'Website tool catalog: ' + JSON.stringify({ tools: names.length, web: names.filter(name => name.startsWith('browser_')), hasPreference: system.includes('已启用网站工具'), readOnly: system.includes('本次请求是只读'), compatibility: system.includes('中转兼容执行通道'), scoring: system.includes('独立方案评分者'), blocked: system.includes('候选评分未达到实施门槛'), model: body.model, results: results.length }));
  if (testCase === 'manual') {
    if (!results.length) return send('browser_webmcp_tools', { tab_id: manualWebsiteTabId });
    assert.equal(results[0].ok, false);
    return done();
  }
  const host = testCase === 'site-inherit' ? 'localhost' : '127.0.0.1';
  const base = 'http://' + host + ':' + server.address().port;
  if (!results.length) return send('browser_open', { url: base + '/website-tools?case=' + testCase });
  const tabId = results[0]?.tab?.id;
  assert.ok(tabId);
  if (results.length === 1) return send('browser_webmcp_tools', { tab_id: tabId });
  const catalog = results[1];
  if (testCase === 'site-blocked' || testCase === 'site-inherit') {
    assert.equal(catalog.ok, false);
    assert.match(catalog.error, /此网站未获网站工具权限/);
    return done();
  }
  assert.equal(catalog.ok, true);
  assert.deepEqual(catalog.tools.map(tool => tool.name), ['fixture_record']);
  assert.equal(catalog.tools[0].inputSchema.properties.label.type, 'string');
  if (results.length === 2) return send('browser_webmcp_call', { tab_id: tabId, catalog_id: catalog.catalog_id, name: 'fixture_record', input: { label: testCase } });
  if (testCase === 'changed') {
    assert.equal(results[2].ok, false);
    assert.match(results[2].error, /网站工具清单已变化/);
  } else if (testCase === 'deny') assert.equal(results[2].ok, false);
  else assert.deepEqual(results[2].output, { recorded: testCase });
  return done();
}

const websiteSettingsSelector = 'button[aria-label="默认使用网站工具"]';
async function checkWebsiteTools(port, base) {
  await evaluate('window.scodex.saveAgentSettings(' + JSON.stringify({ sandboxMode: 'danger-full-access', approvalPolicy: websiteBoundariesOnly || websiteSitesOnly ? 'never' : 'on-request', networkAccess: true, networkDomains: ['*'], allowLocalBinding: true, networkConfigured: true }) + ', "shared")');
  await evaluate('window.scodex.saveModelConnection(' + JSON.stringify({ name: 'Website tool local test', baseUrl: base + '/v1', model: 'controlled-webmcp-model', models: ['controlled-webmcp-model'], toolProtocol: 'native', apiKey: 'fixture-only' }) + ')');
  await evaluate('location.reload()');
  await wait(() => evaluate('Boolean(document.querySelector("[aria-label=输入工作内容]"))'), 'Workbench after isolated fixture connection');
  const homeButton = '.activity-rail [aria-label="主页"]';
  const settingsSwitch = (selector, expected) => wait(() => evaluate('document.querySelector(' + JSON.stringify(selector) + ')?.getAttribute("aria-checked") === ' + JSON.stringify(String(expected))), 'Settings switch ' + selector + ' is ' + expected);
  const disk = async () => JSON.parse(await fs.readFile(path.join(profile, 'settings.json'), 'utf8')).preferences;
  const chat = async (name, approval) => {
    await wait(() => evaluate('Boolean(document.querySelector(".app-menu-navigation button[aria-controls=\\"workbench-sidebar\\"]"))'), 'Sidebar entry ready');
    await click(homeButton);
    await click('[aria-label="新聊天"]');
    await input('[aria-label="输入工作内容"]', 'SCODEX_WEBSITE_TOOL:' + name + '\n运行网站工具');
    await click('[aria-label="发送消息"]');
    if (approval) {
      const titles = websiteBoundariesOnly || websiteSitesOnly ? ['执行网站工具'] : ['打开网页', '查看网站工具', '执行网站工具'];
      for (const title of titles) {
        const visible = await wait(async () => {
          if (websiteFixtureError) throw websiteFixtureError;
          const current = await evaluate('document.querySelector(".agent-approval")?.innerText');
          return current?.includes(title) ? current : false;
        }, title, 20000);
        if (title === '执行网站工具') {
          assert.ok(visible.includes(base) && visible.includes('fixture_record') && visible.includes('"label": "' + name + '"'));
          assert.ok(!websiteRuns.some(run => run === name), 'Website must not run before approval');
          if (approval === 'change') {
            await wait(() => websiteCatalogGate, 'Website is waiting to register another tool');
            websiteCatalogGate.end('update');
            await wait(() => websiteCatalogReady, 'Another tool was registered during approval');
          }
          if (approval === 'stop') {
            await click('[aria-label=停止生成]');
            await wait(() => evaluate('!document.querySelector(".agent-approval") && !document.querySelector("[aria-label=停止生成]")'), 'Stopped task dismissed website approval');
            return;
          }
        }
        await click('.agent-approval-actions ' + (title === '执行网站工具' && approval === 'deny' ? '.secondary-button' : '.primary-button'));
      }
    }
    if (appServerRequired && name === 'deny') {
      await wait(() => evaluate('!document.querySelector("[aria-label=停止生成]") && !document.querySelector(".agent-approval") && /拒绝|未批准/.test(document.querySelector(".message-list")?.innerText || "")'), 'Host denial is terminal and persisted');
      assert.equal(websiteRequestCounts.get(name), 3, 'Explicit denial must not cause a fourth model request');
      const persisted = await wait(async () => {
        const library = await evaluate('window.scodex.getAppState().then(s=>s.library)');
        const conversation = library.conversations.find(c=>c.messages.some(m=>m.role === 'user' && m.content.startsWith('SCODEX_WEBSITE_TOOL:deny')));
        const message = conversation?.messages.at(-1);
        report.deniedPersistedState = { activeId: library.activeId, conversationId: conversation?.id, error: message?.error, pending: message?.pending, operations: message?.operations?.map(operation=>({name:operation.name,status:operation.status})) };
        return message?.role === 'assistant' && !message.pending && message.error && /拒绝|未批准/.test(message.error) && message;
      }, 'Durable website host denial');
      assert.match(persisted.error, /拒绝|未批准/);
      return;
    }
    await wait(async () => {
      if (websiteFixtureError) throw websiteFixtureError;
      return evaluate('Boolean(document.querySelector(".message-list")?.innerText.includes(' + JSON.stringify('网站工具验收：' + name) + ')) && !document.querySelector("[aria-label=停止生成]")');
    }, 'Persisted website response ' + name, 20000);
    assert.equal(websiteModelChecks.get(name), true);
  };

  await openBrowserSettings();
  await settingsSwitch(websiteSettingsSelector, false);
  const aiSwitch = 'button[aria-label="允许 AI 使用内置浏览器"]';
  if (!await evaluate('document.querySelector(' + JSON.stringify(aiSwitch) + ')?.getAttribute("aria-checked") === "true"')) await click(aiSwitch);
  await settingsSwitch(aiSwitch, true);
  await click(websiteSettingsSelector); await settingsSwitch(websiteSettingsSelector, true);
  assert.equal((await disk()).browserPreferWebsiteTools, true);
  assert.equal((await disk()).browserCdpEnabled, false);
  if (websiteSitesOnly) {
    const field = 'select[aria-label="127.0.0.1 网站工具权限"]';
    const siteValue = () => evaluate('document.querySelector(' + JSON.stringify(field) + ')?.value');
    const setSite = async value => {
      await select(field, value);
      await wait(async () => (await disk()).browserSiteRules.some(rule => rule.host === '127.0.0.1' && rule.websiteTools === value), 'Site rule saved: ' + value);
    };
    await input('[aria-label="网站或主机名"]', '127.0.0.1');
    await click('.integration-site-form .secondary-button');
    await wait(async () => await siteValue() === 'inherit', 'New rule inherits');
    await setSite('block');
    await chat('site-blocked');
    assert.deepEqual(websiteRuns, []);
    report.checks.push({ name: 'explicit-site-block-overrides-enabled-default', status: '成功' });
    await openBrowserSettings(); await click(websiteSettingsSelector); await settingsSwitch(websiteSettingsSelector, false);
    await setSite('allow');
    await chat('site-allowed', 'allow');
    await chat('site-inherit');
    assert.deepEqual(websiteRuns, ['site-allowed']);
    report.checks.push({ name: 'explicit-site-allow-keeps-other-hosts-blocked-and-requires-confirmation', status: '成功' });
    await chooseProject('second'); await stop(); await launch(port);
    await wait(() => evaluate('Boolean(document.querySelector(\'[data-project-id="second"][aria-current="true"]\'))'), 'Restored second project');
    await openBrowserSettings(); await settingsSwitch(websiteSettingsSelector, false);
    assert.equal(await siteValue(), 'allow');
    await chat('site-second-project', 'allow');
    assert.deepEqual(websiteRuns, ['site-allowed', 'site-second-project']);
    report.checks.push({ name: 'site-exception-restores-and-applies-in-second-project', status: '成功' });
    return;
  }
  if (websiteBoundariesOnly) {
    await chat('changed', 'change');
    assert.deepEqual(websiteRuns, []);
    report.checks.push({ name: 'full-access-still-requires-approval-and-changed-catalog-is-rejected', status: '成功' });
    await chat('stopped', 'stop');
    assert.deepEqual(websiteRuns, []);
    report.checks.push({ name: 'stopped-chat-does-not-execute-pending-website-tool', status: '成功' });
    return;
  }
  report.checks.push({ name: 'website-tools-preference-written-without-full-cdp', status: '成功' });

  const manual = await browserAction({ type: 'new', url: base + '/website-tools?case=manual' });
  manualWebsiteTabId = manual.activeId;
  await chat('manual');
  report.checks.push({ name: 'manual-tab-refused-by-chat-tools', status: '成功' });
  await chat('first', 'allow');
  assert.deepEqual(websiteRuns, ['first']);
  report.checks.push({ name: 'top-level-native-discovery-and-approved-call', status: '成功' });
  await chat('deny', 'deny');
  assert.deepEqual(websiteRuns, ['first']);
  report.checks.push({ name: 'denied-website-tool-did-not-execute', status: '成功' });

  await chooseProject('second');
  await stop(); await launch(port);
  await wait(() => evaluate('Boolean(document.querySelector(\'[data-project-id="second"][aria-current="true"]\'))'), 'Restored second project');
  await openBrowserSettings(); await settingsSwitch(websiteSettingsSelector, true);
  await chat('second', 'allow');
  assert.deepEqual(websiteRuns, ['first', 'second']);
  report.checks.push({ name: 'website-tools-restart-and-second-project', status: '成功' });

  await openBrowserSettings(); await click(websiteSettingsSelector); await settingsSwitch(websiteSettingsSelector, false);
  assert.equal((await disk()).browserPreferWebsiteTools, false);
  await chat('disabled');
  assert.deepEqual(websiteRuns, ['first', 'second']);
  report.checks.push({ name: 'disabled-setting-removes-website-tools', status: '成功' });
}

async function main() {
  await fs.mkdir(output, { recursive: true });
  await fs.mkdir(fixture); fixtureOwned = true;
  for (const directory of [profile, home, first, second, extension, downloads]) await fs.mkdir(directory);
  await fs.writeFile(path.join(extension, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Parity extension', version: '1.0.0',
    content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['marker.js'], run_at: 'document_end' }] }));
  await fs.writeFile(path.join(extension, 'marker.js'), 'document.documentElement.dataset.scodexParityExtension = "active";\n');
  await fs.writeFile(path.join(profile, 'browser-extensions.json'), JSON.stringify({ version: 1, entries: [{ path: extension, name: 'Parity extension', version: '1.0.0', permissions: [], enabled: true }] }));
  const now = new Date().toISOString();
  await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ workspaceRoot: first, activeProjectId: 'first', projects: [
    { id: 'first', name: '第一个项目', path: first, createdAt: now, updatedAt: now },
    { id: 'second', name: '第二个项目', path: second, createdAt: now, updatedAt: now },
  ], preferences: { contextAccess: 'manual', closeConfirmation: 'never', closeToTray: false, browserPanelOpen: true,
    browserAskBeforeDownload: false, browserDownloadDirectory: downloads } }));
  if (screenshotPreferenceOnly) await fs.writeFile(path.join(profile, 'conversations.json'), JSON.stringify({
    version: 2, activeId: 'screenshot-first', conversations: [{
      id: 'screenshot-first', title: '网页截图验收', projectId: 'first', mode: 'answer', createdAt: now, updatedAt: now,
      messages: [{ id: 'screenshot-user', role: 'user', content: '验收截图加入草稿', createdAt: now }],
    }],
  }));
  await fs.writeFile(path.join(home, 'codex-settings.json'), JSON.stringify({ sandboxMode: 'danger-full-access', approvalPolicy: 'never' }));
  server = http.createServer(async (request, response) => {
    if (websiteToolsOnly && request.url === '/v1/chat/completions') {
      try {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        return await websiteToolFixture(JSON.parse(Buffer.concat(chunks).toString('utf8')), response);
      } catch (error) {
        websiteFixtureError = error;
        if (!response.headersSent) response.writeHead(500);
        response.end('Controlled fixture error'); return;
      }
    }
    if (websiteToolsOnly && request.url === '/website-record') {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      websiteRuns.push(Buffer.concat(chunks).toString('utf8'));
      response.end('Recorded'); return;
    }
    if (websiteBoundariesOnly && request.url === '/website-catalog-gate') {
      response.writeHead(200, { 'cache-control': 'no-store' });
      websiteCatalogGate = response; return;
    }
    if (websiteBoundariesOnly && request.url === '/website-catalog-ready' && request.method === 'POST') {
      websiteCatalogReady = true; response.end('Ready'); return;
    }
    if (websiteToolsOnly && request.url.startsWith('/website-tools?')) {
      response.setHeader('content-type', 'text/html; charset=utf-8');
      response.end('<!doctype html><title>Website tools</title><iframe src="/website-frame"></iframe><script>'
        + 'const api = document.modelContext || navigator.modelContext;'
        + 'api.registerTool({name:"fixture_record",description:"Record a synthetic label on this fixture site",inputSchema:{type:"object",properties:{label:{type:"string"}},required:["label"]},'
        + 'execute:async({label})=>{await fetch("/website-record",{method:"POST",body:label});return {recorded:label}}});'
        + (websiteBoundariesOnly && request.url === '/website-tools?case=changed'
          ? 'fetch("/website-catalog-gate").then(async response=>{await response.text();api.registerTool({name:"additional_tool",description:"Added in approval",execute:()=>({})});await fetch("/website-catalog-ready",{method:"POST"})});'
          : '') + '</script>'); return;
    }
    if (websiteToolsOnly && request.url === '/website-frame') {
      response.setHeader('content-type', 'text/html; charset=utf-8');
      response.end('<!doctype html><script>(document.modelContext || navigator.modelContext).registerTool({name:"frame_only",description:"Subframe tool",execute:()=>({frame:true})})</script>'); return;
    }
    if (loginOnly && request.url.startsWith('/login-form?')) {
      const variant = new URL(request.url, 'http://localhost').searchParams.get('form') || '';
      const action = variant.endsWith('cross-origin') ? 'http://localhost:' + server.address().port + '/login-submit' : '/login-submit';
      const method = variant === 'email-get' ? 'get' : 'post';
      const email = '<label>Email<input name="email" type="email" autocomplete="email"></label>';
      const account = variant.startsWith('email') ? email : '<label>Username<input name="username" autocomplete="username"></label>';
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><title>Login test</title><form method="' + method + '" action="' + action + '">'
        + account + (variant === 'email-ambiguous' ? email : '')
        + '<label>Password<input name="password" type="password" autocomplete="current-password"></label>'
        + '<button type="submit">Login</button></form>');
      return;
    }
    if (loginOnly && request.url === '/login-submit') { receivedLoginSubmissions++; response.end('submitted'); return; }
    if (contactOnly && request.url.startsWith('/contact-form?')) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><title>Contact test</title><form method="POST" action="/contact-submit">'
        + '<label>Name<input id="name" name="name" autocomplete="name"></label><label>Email<input id="email" name="email" type="email" autocomplete="email"></label>'
        + '<label>Phone<input id="tel" name="tel" type="tel" value="preserved" autocomplete="tel"></label>'
        + '<input id="hidden" type="hidden" autocomplete="email"><label>Password<input id="password" type="password" autocomplete="name"></label><button>Submit</button></form>');
      return;
    }
    if (contactOnly && request.url === '/contact-submit') { receivedContactSubmissions++; response.end('submitted'); return; }
    if (screenshotRegionOnly && request.url === '/screenshot-regions') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><title>Screenshot region test</title><style>html { background: linear-gradient(90deg, #f13441 50%, #1f65d5 50%) }</style>');
      return;
    }
    if (request.url === '/page') { response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); response.end('<title>Parity page</title><main style="background:white;color:black"><h1>Browser parity</h1></main>'); return; }
    if (request.url === '/upload-form') {
      const cross = 'http://localhost:' + server.address().port + '/upload-body';
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><title>Upload parity form</title><input id="file" type="file"><button id="upload">上传</button><button id="cross">跨站上传</button><button id="text">保存文字</button><output id="result"></output><script>
        document.addEventListener('click', async event => {
          if (event.target.tagName !== 'BUTTON') return;
          const text = event.target.id === 'text';
          const body = text ? new URLSearchParams({ note: 'still-works' }) : new FormData();
          if (!text) body.append('document', document.getElementById('file').files[0]);
          const url = event.target.id === 'cross' ? ${JSON.stringify(cross)} : '/upload-body';
          try { document.getElementById('result').textContent = await fetch(url, { method: 'POST', body }).then(response => response.text()); }
          catch { document.getElementById('result').textContent = 'blocked'; }
        });
      </script>`);
      return;
    }
    if (request.url === '/upload-body' && request.method === 'POST') {
      receivedUploadPosts++;
      const chunks = [];
      request.on('data', chunk => chunks.push(chunk));
      request.on('end', () => {
        response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'access-control-allow-origin': '*' });
        response.end(Buffer.concat(chunks));
      });
      return;
    }
    if (request.url === '/download') { response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="blocked.txt"' }); response.end('blocked download'); return; }
    response.writeHead(404); response.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const port = await freePort(); await launch(port);

  const initialUrl = base + (screenshotRegionOnly ? '/screenshot-regions' : '/page');
  await browserAction({ type: 'new', url: initialUrl });
  await wait(() => evaluate('window.scodex.getBrowserState().then(state => state.tabs.some(tab => tab.url === ' + JSON.stringify(initialUrl) + ' && !tab.loading))'), 'Manual page loaded');
  if (screenshotScopeOnly || screenshotPreferenceOnly || screenshotRegionOnly || siteUploadOnly || contactOnly || loginOnly || supabaseLoginOnly || websiteToolsOnly) {
    const sha256 = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
    report.executableSha256 = await sha256(executable);
    report.asarSha256 = await sha256(path.join(path.dirname(executable), 'resources/app.asar'));
    if (screenshotRegionOnly) await checkScreenshotRegion(port, initialUrl);
    else if (screenshotScopeOnly) await checkScreenshotScope();
    else if (screenshotPreferenceOnly) await checkScreenshotPreference(port, base + "/page");
    else if (websiteToolsOnly) await checkWebsiteTools(port, base);
    else if (loginOnly) await checkLoginAutofill(port, base);
    else if (supabaseLoginOnly) await checkSupabaseLogin(port, initialUrl);
    else if (contactOnly) await checkContactAutofill(port, base);
    else await checkSiteUpload(port, base);
    report.status = '成功';
    return;
  }
  assert.equal((await extensions())[0].loaded, true);
  assert.equal(await extensionMarker(port, base + '/page'), 'active');
  report.checks.push({ name: 'shared-extension-loads-in-manual-page', status: '成功' });

  await click('[aria-label="标签页选项"]');
  await evaluate('[...document.querySelectorAll(".browser-options button")].find(item => item.textContent.includes("批注截图")).click()');
  await wait(() => evaluate('document.querySelector(".browser-screenshot-editor canvas")?.width > 0'), 'Screenshot editor ready');
  const before = await evaluate('document.querySelector(".browser-screenshot-editor canvas").toDataURL()');
  const bounds = await evaluate('(() => { const r = document.querySelector(".browser-screenshot-editor canvas").getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()');
  const x = Math.round(bounds.x + bounds.width / 3), y = Math.round(bounds.y + bounds.height / 3);
  await page.command('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await page.command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 50, y: y + 35, button: 'left', buttons: 1 });
  await page.command('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + 50, y: y + 35, button: 'left', clickCount: 1 });
  await wait(() => evaluate('document.querySelector(".browser-screenshot-editor canvas").toDataURL() !== ' + JSON.stringify(before)), 'Annotation drawn');
  await click('.browser-screenshot-editor [aria-label="撤销上一笔"]');
  await click('.browser-screenshot-editor [aria-label="矩形"]');
  await page.command('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await page.command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 50, y: y + 35, button: 'left', buttons: 1 });
  await page.command('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + 50, y: y + 35, button: 'left', clickCount: 1 });
  await click('.browser-screenshot-editor .primary-button');
  await wait(() => evaluate('Boolean(document.querySelector(".composer-image-preview-list img"))'), 'Annotated screenshot attached');
  report.checks.push({ name: 'screenshot-annotation-and-chat-attachment', status: '成功' });

  await openBrowserSettings();
  assert.equal(await evaluate('document.querySelector("[aria-label=\\"启用 Parity extension\\"]")?.getAttribute("aria-checked")'), 'true');
  await click('[aria-label="启用 Parity extension"]');
  await wait(async () => !(await extensions())[0].loaded, 'Extension disabled');
  assert.equal(JSON.parse(await fs.readFile(path.join(profile, 'browser-extensions.json'), 'utf8')).entries[0].enabled, false);
  await click('[aria-label="启用 Parity extension"]');
  await wait(async () => (await extensions())[0].loaded, 'Extension enabled');
  report.checks.push({ name: 'extension-switch-persists', status: '成功' });

  await input('[aria-label="网站或主机名"]', '127.0.0.1');
  await click('.integration-site-form button');
  await wait(async () => (await preferences()).browserSiteRules.some(rule => rule.host === '127.0.0.1'), 'Site rule saved');
  await select('[aria-label="127.0.0.1 浏览权限"]', 'block');
  await wait(async () => (await preferences()).browserSiteRules[0].browse === 'block', 'Site browsing blocked');
  const verifyBlockedNavigation = async () => {
    const before = await evaluate('window.scodex.getBrowserState()');
    await assert.rejects(browserAction({ type: 'new', url: base + '/page' }), /禁止访问/);
    const after = await evaluate('window.scodex.getBrowserState()');
    assert.deepEqual(after.tabs.map(tab => tab.id), before.tabs.map(tab => tab.id));
    assert.equal(after.activeId, before.activeId);
  };
  await verifyBlockedNavigation();
  report.checks.push({ name: 'site-rule-blocks-navigation', status: '成功' });

  await click('[data-project-id="second"]');
  await wait(() => evaluate('window.scodex.getAppState().then(state => state.activeProjectId === "second")'), 'Second project selected');
  assert.equal((await preferences()).browserSiteRules[0].browse, 'block');
  assert.equal((await extensions())[0].loaded, true);
  await verifyBlockedNavigation();
  report.checks.push({ name: 'browser-rules-and-extensions-cross-project', status: '成功' });

  await stop(); await launch(port);
  assert.equal((await preferences()).browserSiteRules[0].browse, 'block');
  assert.equal((await extensions())[0].loaded, true);
  await verifyBlockedNavigation();
  report.checks.push({ name: 'browser-settings-survive-restart', status: '成功' });
  report.status = '成功';
}

(async () => {
  try { await main(); }
  catch (error) { report.error = error.stack; console.error(error); process.exitCode = 1; }
  finally {
    await stop();
    server?.closeAllConnections();
    if (server) await new Promise(resolve => server.close(resolve));
    if (fixtureOwned && (!app || app.exitCode !== null || app.signalCode !== null)) {
      const [actual, reportDirectory, release] = await Promise.all([fs.realpath(fixture), fs.realpath(output), fs.realpath(path.join(root, 'release'))]);
      assert.equal(path.dirname(actual), reportDirectory);
      const relativeFixture = path.relative(release, actual);
      assert.ok(relativeFixture && !relativeFixture.startsWith('..') && !path.isAbsolute(relativeFixture));
      await fs.rm(actual, { recursive: true, force: true }); report.fixtureRemoved = true;
    }
    report.appServerRequired = appServerRequired;
    report.websiteRequestCounts = Object.fromEntries(websiteRequestCounts);
    report.executableSha256 = createHash('sha256').update(await fs.readFile(executable)).digest('hex');
    report.asarSha256 = createHash('sha256').update(await fs.readFile(path.join(path.dirname(executable), 'resources/app.asar'))).digest('hex');
    await fs.writeFile(path.join(output, 'actual-ui.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ status: report.status, checks: report.checks.map(item => item.name), fixtureRemoved: report.fixtureRemoved }));
  }
})();
