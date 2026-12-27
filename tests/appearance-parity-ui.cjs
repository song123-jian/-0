const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');

const root = path.resolve(__dirname, '..');
const fontStacks = require('../electron/appearance-defaults.json').fontStacks;
const surfaces = process.argv.includes('--surfaces');
const menuSettingsOnly = process.argv.includes('--menu-settings-only');
const menuKeyboardOnly = menuSettingsOnly || process.argv.includes('--menu-keyboard');
const motionOnly = process.argv.includes('--motion');
const typographyOnly = process.argv.includes('--typography');
const localFontsOnly = process.argv.includes('--local-fonts');
const markersOnly = process.argv.includes('--diff-markers');
const paletteTransferOnly = process.argv.includes('--palette-transfer');
const presetFlowsOnly = process.argv.includes('--appearance-preset-flows');
const appearancePresetsOnly = presetFlowsOnly || process.argv.includes('--appearance-presets');
const presetMaterialOnly = process.argv.includes('--preset-material');
const presetFontRestartOnly = process.argv.includes('--preset-font-restart');
const advancedOnly = process.argv.includes('--advanced');
const pixelSizesOnly = process.argv.includes('--pixel-sizes');
const accentRestartOnly = process.argv.includes('--accent-restart');
const neutralAccentOnly = process.argv.includes('--neutral-accent');
const accentOnly = accentRestartOnly || process.argv.includes('--accent');
const codeThemeRestartOnly = process.argv.includes('--code-theme-restart');
const codeThemesOnly = codeThemeRestartOnly || process.argv.includes('--code-themes');
const round = path.resolve(process.env.SCODEX_APPEARANCE_ROUND || path.join(root, typographyOnly ? 'release' : 'release/round-1.3.81'));
const executable = path.resolve(process.env.SCODEX_APPEARANCE_EXE || path.join(round, 'candidate-r18/win-unpacked/Scodex工作台.exe'));
const output = path.resolve(process.env.SCODEX_APPEARANCE_OUTPUT || path.join(round, `appearance-ui-${randomUUID()}`));
const subdirectory = path.relative(round, output);
assert.ok(subdirectory && !subdirectory.startsWith('..') && !path.isAbsolute(subdirectory));
const fixture = path.join(output, `fixture-${randomUUID()}`);
const profile = path.join(fixture, 'profile');
const config = path.join(fixture, 'config');
const file = path.join(profile, 'settings.json');
const version = require('../package.json').version;
const report = { status: '未测试', version, executable, checks: [] };
const legacy = '#3976B8';
const legacyDefaultAccent = '#176C5B';
const light = { accentColor: '#2878C7', backgroundColor: '#DDEBF4', foregroundColor: '#193247', fontFamily: 'Segoe UI', codeFontFamily: 'Courier New', contrast: 88, translucentSidebar: true };
const dark = { accentColor: '#7259B8', backgroundColor: '#1B2330', foregroundColor: '#E9F1F9', fontFamily: 'Calibri', codeFontFamily: 'Consolas', contrast: 30, translucentSidebar: false };
let child, port, page, socket, miniSocket, owned = false;
let expectedDiscard = false, dialogError = null;
const discardPrompt = '当前文件、表格或图片有未保存修改。切换项目会清空编辑内容，是否继续？';

const q = JSON.stringify;
const label = name => `[aria-label=${q(name)}]`;
const read = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const persisted = async () => (await read(file)).preferences;
const success = (name, evidence = {}) => report.checks.push({ name, status: '成功', ...evidence });
const targets = () => fetch(`http://127.0.0.1:${port}/json/list`).then(res => res.json());
const state = field => page.evaluate(`window.scodex.getAppState().then(state => state.${field})`);
const css = (selector, property, target = page) => target.evaluate(`(()=>{
  const element = document.querySelector(${q(selector)});
  return element && getComputedStyle(element).getPropertyValue(${q(property)}).trim();
})()`);
const theme = () => page.evaluate('document.querySelector(".app-shell").dataset.theme');
const settingValue = name => page.evaluate(`document.querySelector(${q(label(name))})?.value`);

async function attach(target) {
  const connection = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    connection.addEventListener('open', resolve, { once: true });
    connection.addEventListener('error', reject, { once: true });
  });
  return connection;
}

async function launch() {
  port = await freePort();
  child = spawn(executable, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, ...(presetMaterialOnly || presetFontRestartOnly ? [] : ['--disable-gpu'])], {
    windowsHide: true, stdio: 'ignore',
    env: { ...process.env, SCODEX_HOME: config, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'rules') },
  });
  const target = await wait(async () => (await targets()).find(item => item.type === 'page' && item.url.startsWith('file:') && !item.url.includes('workspaceWindow=')), 'Scodex window', 30000);
  socket = await attach(target);
  page = connect(socket);
  if (surfaces || typographyOnly || codeThemesOnly) {
    const currentPage = page;
    dialogError = null;
    socket.addEventListener('message', ({ data }) => {
      const { method, params } = JSON.parse(data);
      if (method !== 'Page.javascriptDialogOpening') return;
      const accept = expectedDiscard && params.type === 'confirm' && params.message === discardPrompt;
      if (!accept) dialogError = new Error('Unexpected test dialog: ' + params.message);
      currentPage.command('Page.handleJavaScriptDialog', { accept }).catch(error => { dialogError = error; });
    });
    await page.command('Page.enable');
  }
  await wait(() => page.evaluate('Boolean(document.querySelector(".task-topbar"))'), 'Workbench rendered');
  assert.equal(await state('version'), version);
}

async function stop() {
  if (page && child?.exitCode === null) await page.evaluate('window.scodex.quitApp()').catch(() => {});
  if (child?.exitCode === null) await wait(() => child.exitCode !== null || child.signalCode !== null, 'Scodex exit', 15000);
  miniSocket?.close(); miniSocket = null;
  socket?.close(); socket = null; page = null;
}

async function click(selector, text) {
  const found = await page.evaluate(`(() => {
    const element = [...document.querySelectorAll(${q(selector)})].find(el => ${text === undefined ? 'true' : `el.textContent.trim().startsWith(${q(text)})`});
    if (!element || element.disabled) return false;
    element.click();
    return true;
  })()`);
  assert.ok(found, `Missing UI control: ${selector} ${text ?? ''}`);
}

async function key(key, virtualKey, modifiers = 0) {
  for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: virtualKey, modifiers });
}

async function enter(selector, text) {
  await page.evaluate(`(()=>{const field=document.querySelector(${q(selector)});field.focus();field.select();})()`);
  await page.command('Input.insertText', { text });
}

async function select(name, value, saved) {
  const normalized = String(value ?? '');
  await page.evaluate(`(() => {
    const element = document.querySelector(${q(label(name))});
    if (![...element.options].some(option => option.value === ${q(normalized)})) throw Error('Missing option');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(element, ${q(normalized)});
    element.dispatchEvent(new Event('change', { bubbles:true }));
  })()`);
  await wait(async () => saved(await persisted()), 'Saved ' + name);
  await wait(async () => await settingValue(name) === normalized, 'Rendered ' + name);
}

async function settings(category = '外观') {
  if (!await page.evaluate('Boolean(document.querySelector(".settings-category-list"))')) {
    await click('.app-menu-trigger', '编辑');
    await click('.app-menu-popover [role=menuitem]', '设置');
    await wait(() => page.evaluate('Boolean(document.querySelector(".settings-category-list"))'), 'Settings visible');
  }
  await click('.settings-category', category);
  await wait(() => page.evaluate(`document.querySelector('.settings-detail-heading h1')?.textContent === ${q(category)}`), category);
}

async function mode(value) {
  await click(label({ light: '浅色', dark: '深色', system: '跟随系统' }[value]));
  await wait(async () => (await persisted()).themeMode === value, 'Saved theme mode ' + value);
  if (value !== 'system') await wait(async () => await theme() === value, 'Applied ' + value);
}

async function toggle(name, checked) {
  await click(label(name));
  await wait(() => page.evaluate(`document.querySelector(${q(label(name))}).getAttribute('aria-checked') === ${q(String(checked))}`), name);
}

async function color(mode, field, value) {
  await enter(label('输入' + field), value);
  await key('Enter', 13);
  const property = field === '背景颜色' ? 'backgroundColor' : 'foregroundColor';
  await wait(async () => (await persisted()).themePalettes[mode][property] === value, 'Saved ' + field);
}

async function setPalette(currentMode, expected) {
  await click('.settings-accent-trigger');
  await click('.settings-accent-menu label', expected.accentColor === light.accentColor ? '蓝色' : '紫色');
  await wait(async () => (await persisted()).themePalettes[currentMode].accentColor === expected.accentColor, 'Saved accent');
  await color(currentMode, '背景颜色', expected.backgroundColor);
  await color(currentMode, '前景颜色', expected.foregroundColor);
  await select('界面字体', expected.fontFamily, p => p.themePalettes[currentMode].fontFamily === expected.fontFamily);
  await select('等宽字体', expected.codeFontFamily, p => p.themePalettes[currentMode].codeFontFamily === expected.codeFontFamily);
  await toggle('半透明侧栏', true);
  if (!expected.translucentSidebar) await toggle('半透明侧栏', false);
  const contrastSelector = label('对比度');
  await page.evaluate(`document.querySelector(${q(contrastSelector)}).focus()`);
  await key('Home', 36);
  for (let index = 0; index < expected.contrast; index++) await key('ArrowRight', 39);
  await wait(async () => (await persisted()).themePalettes[currentMode].contrast === expected.contrast, 'Saved contrast');
}

async function paintedColor(selector) {
  return page.evaluate(`(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.allSettled(document.getAnimations()
      .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime))
      .map(animation => animation.finished));
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    context.fillStyle = getComputedStyle(document.querySelector(${q(selector)})).color;
    context.fillRect(0, 0, 1, 1);
    return Array.from(context.getImageData(0, 0, 1, 1).data).join(',');
  })()`);
}

async function actualPalette(expected, currentMode, insideSettings = true) {
  const value = await wait(async () => await css('.app-shell', '--accent') === expected.accentColor && await theme() === currentMode, 'Active palette ' + currentMode);
  assert.ok(value);
  assert.equal(await css('.app-shell', '--surface'), expected.backgroundColor);
  assert.equal(await css('.app-shell', '--ink'), expected.foregroundColor);
  assert.ok((await css('.app-shell', 'font-family')).includes(expected.fontFamily));
  assert.ok((await css('.app-shell', '--code-font-family')).includes(expected.codeFontFamily));
  const sidebar = insideSettings ? '.settings-sidebar' : '.rail';
  const sidebarColor = await wait(async () => {
    const current = await page.evaluate(`(() => {
      const surface = document.querySelector(${q(sidebar)});
      if (!surface) return null;
      const color = getComputedStyle(surface).backgroundColor;
      const sample = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      sample.fillStyle = color;
      sample.fillRect(0, 0, 1, 1);
      return { color, alpha: sample.getImageData(0, 0, 1, 1).data[3] / 255,
        material: surface.closest('.app-shell').dataset.windowBackdrop };
    })()`);
    if (!current) return null;
    const expectedAlpha = current.material === 'mica' ? (expected.translucentSidebar ? .72 : .84)
      : expected.translucentSidebar ? .32 : 1;
    report.lastSidebar = { selector: sidebar, mode: currentMode, expectedAlpha, ...current };
    return Math.abs(current.alpha - expectedAlpha) <= 1 / 255 ? current.color : null;
  }, `Visible ${currentMode} sidebar in ${insideSettings ? 'settings' : 'project'}`);
  if (insideSettings) {
    assert.equal(Number(await settingValue('对比度')), expected.contrast);
    const muted = await paintedColor('.settings-row-copy p');
    assert.ok(muted.endsWith(',255'));
    return { sidebarColor, muted, border: await css('.settings-row-group', 'border-top-color') };
  }
  return { sidebarColor };
}

async function showFeature(id) {
  const labels = { assistant: '项目工作台', git: '版本控制' };
  const name = labels[id];
  assert.ok(name, `No current command-palette entry for ${id}`);
  await click('[aria-label="搜索工具与聊天"]');
  await wait(() => page.evaluate('Boolean(document.querySelector(".command-palette[open]"))'), 'Command palette opened');
  await enter('.command-palette input' + label('搜索工具与聊天'), name);
  await wait(() => page.evaluate(`Boolean([...document.querySelectorAll('.command-palette [role="option"]')]
    .find(option => option.textContent.trim().startsWith(${q(name)})))`), `Command palette result ${name}`);
  await click('.command-palette [role="option"]', name);
  await wait(() => page.evaluate(`document.querySelector('.app-shell')?.dataset.workbenchView === ${q(id)}`), `Workspace view ${id}`);
}

async function backToChat() {
  if (await page.evaluate('Boolean(document.querySelector(".settings-return"))')) await click('.settings-return');
  else await showFeature('assistant');
}

async function project(id, discardFixture = false) {
  if (await page.evaluate('Boolean(document.querySelector(".settings-category-list"))')) {
    await backToChat();
    await wait(() => page.evaluate('!document.querySelector(".settings-category-list")'), 'Main project view restored');
  }
  expectedDiscard = discardFixture;
  try {
    await click(`[data-project-id=${q(id)}]`);
    if (dialogError) throw dialogError;
    await wait(async () => (await state('activeProjectId')) === id && await page.evaluate('Boolean(document.querySelector(".composer-plus"))'), 'Project ' + id);
  } finally { expectedDiscard = false; }
}

function git(cwd, args) {
  execFileSync('git', args, { cwd, windowsHide: true, stdio: 'ignore' });
}

async function prepare() {
  await fs.mkdir(output, { recursive: true });
  await fs.mkdir(fixture); owned = true;
  await Promise.all([profile, config].map(dir => fs.mkdir(dir)));
  const now = new Date().toISOString();
  const projects = [];
  for (const [id, name] of [['appearance-a', '外观验收甲'], ['appearance-b', '外观验收乙']]) {
    const directory = path.join(fixture, id);
    await fs.mkdir(directory);
    git(directory, ['init', '-q']);
    const original = markersOnly ? '--- 源文件的实际内容\nshared line\n' : 'original line\n';
    await fs.writeFile(path.join(directory, 'appearance.txt'), original, 'utf8');
    git(directory, ['add', 'appearance.txt']);
    git(directory, ['-c', 'user.name=Scodex UI fixture', '-c', 'user.email=fixture@localhost', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Initial fixture']);
    const updated = markersOnly ? `+++ changed by ${id}\nshared line\n` : `changed by ${id}\n`;
    await fs.writeFile(path.join(directory, 'appearance.txt'), updated, 'utf8');
    if (markersOnly) await fs.writeFile(path.join(directory, 'untracked.txt'), '@@ -1 +1 @@\n+原始文本\n', 'utf8');
    projects.push({ id, name: localFontsOnly ? `Font preview ${id}` : name, path: directory, createdAt: now, updatedAt: now });
  }
  await fs.writeFile(file, JSON.stringify({ workspaceRoot: projects[0].path, projects, activeProjectId: projects[0].id,
    preferences: { themeMode: 'light', ...(appearancePresetsOnly
      ? { appearancePreset: 'chatgpt', accentColor: legacyDefaultAccent } : { accentColor: legacy }),
      closeConfirmation: 'never', closeToTray: false,
      terminalShell: surfaces || typographyOnly ? 'powershell' : 'cmd',
      ...(surfaces || typographyOnly ? { terminalPlacement: 'bottom' } : {}) } }));
  const conversations = projects.map(p => ({ id: p.id + '-chat', projectId: p.id, title: p.name, createdAt: now, updatedAt: now,
    messages: [...(surfaces || motionOnly || typographyOnly || presetFontRestartOnly ? [{ id: p.id + '-user', role: 'user', content: '字体与动效验证', createdAt: now,
      attachments: [{ name: 'appearance.txt', mimeType: 'text/plain', size: 4, parsed: true, text: 'test' }] }] : []),
      { id: p.id + '-reply', role: 'assistant', content: (typographyOnly ? '正文字体预览 Abc 0123，中文标点和 `inlineCode`。\n\n| 中文栏目 | English |\n| --- | --- |\n| 多语言表格与数字 | 0123456789 |\n\n' : localFontsOnly ? 'Font preview abc123.\n\n' : '') + '```js\nconst project = "' + p.id + '";\n```', createdAt: now }] }));
  await fs.writeFile(path.join(profile, 'conversations.json'), JSON.stringify({ version: 2, activeId: conversations[0].id, conversations }));
}

async function openLiveGitDiff(projectId) {
  await showFeature('git');
  await wait(() => page.evaluate('Boolean(document.querySelector(".git-file-row"))'), 'Live Git files');
  await click(label('查看未暂存差异 appearance.txt'));
  await wait(() => page.evaluate('document.querySelector(".git-diff-content .added")?.textContent.includes(' + q(projectId) + ')'), 'Live Git diff');
}

async function gitDiff(projectId) {
  await openLiveGitDiff(projectId);
  assert.ok((await css('.git-diff-content .added', 'box-shadow')).includes('-3px'));
  assert.ok((await css('.git-diff-content .removed', 'box-shadow')).includes('-3px'));
  assert.equal(await css('.git-diff-content', 'font-size'), '19px');
}

async function actualCodeFont(selector) {
  assert.match(await css(selector, 'font-family'), /Courier New/);
  assert.equal(await css(selector, 'font-size'), '19px');
  if (typographyOnly) {
    assert.equal(await css(selector, 'font-weight'), '700', selector);
    assert.equal(await css(selector, 'font-style'), 'italic', selector);
  }
}

async function checkEditor(projectId) {
  await project(projectId);
  await click('.message-code-block .apply-code');
  await wait(() => page.evaluate('document.querySelector(".code-editor-pane .cm-content")?.textContent.includes(' + q(projectId) + ')'), 'Applied code rendered');
  await actualCodeFont('.code-editor-pane .cm-content');
  await backToChat();
  await project(projectId === 'appearance-a' ? 'appearance-b' : 'appearance-a', true);
}

async function checkTerminal(projectId, runCommand = false) {
  await project(projectId);
  const dock = '.workbench-bottom-dock:not([hidden])';
  if (!await page.evaluate('Boolean(document.querySelector(' + q(dock) + '))')) {
    await click('.app-menu-trigger', '视图');
    await click('.app-menu-popover [role=menuitem]', '打开终端');
    await wait(() => page.evaluate('Boolean(document.querySelector(' + q(dock) + '))'), 'Bottom terminal opened from the View menu');
  }
  await click(dock + ' .workbench-bottom-tabs button', '终端');
  const command = dock + ' ' + label('PowerShell 命令');
  await wait(() => page.evaluate('document.querySelector(' + q(command) + ')?.disabled === false'), 'Integrated terminal ready');
  assert.match(await page.evaluate('document.querySelector(' + q(command) + ').previousElementSibling.textContent'), new RegExp(projectId));
  await actualCodeFont(command);
  if (runCommand) {
    await enter(command, "Write-Output ('surface' + '-" + projectId + "')");
    await click(dock + ' ' + label('执行命令'));
    await wait(() => page.evaluate('document.querySelector(' + q(dock + ' .terminal-output pre') + ')?.textContent.includes(' + q('surface-' + projectId) + ')'), 'PowerShell returned fixture output');
  }
  await actualCodeFont(dock + ' .terminal-output pre');
  await click(dock + ' ' + label('隐藏底部面板'));
}

async function checkMotion() {
  const emulate = value => page.command('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
  const replyButton = '.user-message-actions .user-message-reply';
  const transition = () => css(replyButton, 'transition-duration').then(parseFloat);
  const chat = async () => {
    await project('appearance-a');
    await wait(() => page.evaluate('Boolean(document.querySelector(' + q(replyButton) + '))'), 'Reply button transition target');
  };
  await emulate('reduce');
  await settings();
  await select('减少动态效果', 'system', p => p.reduceMotion === 'system');
  await chat();
  assert.ok(await page.evaluate('matchMedia("(prefers-reduced-motion: reduce)").matches'));
  assert.ok(await transition() < 0.001);
  await settings();
  await select('减少动态效果', 'off', p => p.reduceMotion === 'off');
  await chat();
  const standard = await transition();
  assert.ok(standard >= 0.1, 'Standard motion should restore the reply button transition; actual ' + standard + 's');
  await stop(); await launch();
  await emulate('reduce');
  await chat();
  assert.equal((await persisted()).reduceMotion, 'off');
  assert.equal(await transition(), standard);
  await emulate('no-preference');
  await settings();
  await select('减少动态效果', 'on', p => p.reduceMotion === 'on');
  await chat();
  assert.ok(await transition() < 0.001);
  success('system-standard-and-forced-reduced-motion', { standardSeconds: standard });
}

async function checkTypography() {
  const controls = {
    fontVariant: '界面字体样式', contentFontFamily: '内容字体',
    contentFontVariant: '内容字体样式', codeFontVariant: '代码字体样式',
  };
  const selectFont = (field, value, palette) => select(controls[field] || field, value, prefs => {
    const values = palette ? prefs.themePalettes[palette] : prefs;
    return values[field] === value;
  });
  const surface = async (selector, family, weight, style, target = page) => {
    const stack = await css(selector, 'font-family', target);
    assert.ok(stack?.includes(family), `${selector} uses ${family}. Received ${stack}`);
    const actualWeight = await css(selector, 'font-weight', target);
    assert.equal(actualWeight, weight, `${selector} expects ${weight}; computed ${actualWeight}; ui variable ${await css(selector, '--ui-font-weight', target)}; saved ${JSON.stringify({ fontVariant: (await persisted()).fontVariant, appearancePreset: (await persisted()).appearancePreset })}`);
    assert.equal(await css(selector, 'font-style', target), style, selector);
  };
  const typography = async (palette, values) => {
    for (const [field, value] of Object.entries(values)) await selectFont(field, value, palette);
  };
  const shared = { fontVariant: 'bold', contentFontFamily: 'Georgia', contentFontVariant: 'italic', codeFontVariant: 'bold-italic' };
  const darkType = { fontVariant: 'italic', contentFontFamily: 'Calibri', contentFontVariant: 'bold', codeFontVariant: 'regular' };
  const inspectSettings = async (palette, family, weight, style) => {
    for (const [field, value] of Object.entries(palette)) assert.equal(await settingValue(controls[field]), value);
    await surface('.settings-content-font-preview', family, weight, style);
  };

  await settings();
  assert.equal(await settingValue('内容字体'), 'inherit');
  const names = value => value.split(',').map(name => name.trim().replace(/^["']|["']$/g, ''));
  const assertStack = async (selector, stack, target = page) => assert.deepEqual(names(await css(selector, 'font-family', target)), names(stack), selector);
  await assertStack('.app-shell', fontStacks.ui);
  await assertStack('.settings-font-preview code', fontStacks.code);
  const defaultChineseFonts = await platformFonts('.settings-font-preview h2');
  assert.ok(defaultChineseFonts.includes('Microsoft YaHei UI'), `Default Chinese fallback is reported by Chromium. Received ${defaultChineseFonts.join(', ')}`);
  const defaultCodeFonts = await platformFonts('.settings-font-preview code');
  assert.ok(defaultCodeFonts.some(font => /Cascadia Mono|Consolas|Courier New/i.test(font)), `Default code font is reported by Chromium. Received ${defaultCodeFonts.join(', ')}`);
  const mixedInterfaceFonts = await platformFonts('.settings-font-preview p');
  await project('appearance-a');
  await assertStack('.assistant-message-content > p', fontStacks.ui);
  await assertStack('.assistant-message-content td', fontStacks.ui);
  await assertStack('.composer-box textarea', fontStacks.ui);
  await assertStack('.assistant-message-content p code', fontStacks.code);
  await assertStack('.message-code-block pre', fontStacks.code);
  const inlineGlyphs = await platformFonts('.assistant-message-content p code');
  success('default-interface-content-table-input-and-code-use-shared-font-stacks', { defaultChineseFonts, defaultCodeFonts, mixedInterfaceFonts, inlineGlyphs });
  await settings();
  await select('等宽字体', 'Courier New', prefs => prefs.codeFontFamily === 'Courier New');
  await select('代码字号', '19', prefs => prefs.codeFontSize === 19);
  await typography(null, shared);
  await inspectSettings(shared, 'Georgia', '400', 'italic');
  await surface('.app-shell', '-apple-system-body', '700', 'normal');
  await actualCodeFont('.settings-font-preview code');
  for (const id of ['appearance-a', 'appearance-b']) {
    await project(id);
    await wait(() => page.evaluate(`document.querySelector('.message-code-block pre')?.textContent.includes(${q(id)})`), 'Current project conversation');
    await surface('.composer-box textarea', 'Georgia', '400', 'italic');
    await surface('.assistant-message-content > p', 'Georgia', '400', 'italic');
    await surface('.user-message-content', 'Georgia', '400', 'italic');
    await actualCodeFont('.message-code-block pre');
  }
  success('shared-interface-content-and-code-typography-is-live-in-both-projects');

  await checkEditor('appearance-b');
  await checkTerminal('appearance-a', true);
  await checkTerminal('appearance-b', true);
  await settings();
  await toggle('差异行标记', true);
  await project('appearance-b');
  await gitDiff('appearance-b');
  await actualCodeFont('.git-diff-content .added');
  success('code-variant-in-editor-terminal-and-live-git-diff');

  const text = label('主题配置');
  await settings();
  await click('.settings-theme-transfer summary');
  await click('.settings-theme-actions button', '导出主题');
  const exported = await page.evaluate(`document.querySelector(${q(text)}).value`);
  for (const [field, value] of Object.entries(shared)) assert.equal(JSON.parse(exported).colors[field], value);
  const oldTheme = JSON.parse(exported);
  for (const part of [oldTheme.colors, ...Object.values(oldTheme.colors.themePalettes)]) {
    for (const field of Object.keys(controls)) delete part[field];
  }
  const importTheme = async value => {
    await enter(text, value);
    await click('.settings-theme-actions button', '应用主题');
    await wait(() => page.evaluate('document.querySelector(".settings-theme-transfer [role=status]")?.textContent === "主题已应用。"'), 'Theme import rendered success');
  };
  await importTheme(JSON.stringify(oldTheme));
  await inspectSettings(shared, 'Georgia', '400', 'italic');
  await selectFont('contentFontFamily', 'Arial');
  await importTheme(exported);
  await inspectSettings(shared, 'Georgia', '400', 'italic');
  success('typography-theme-export-round-trip-and-legacy-import-preserving-settings');

  await toggle('独立明暗主题', true);
  await typography('light', shared);
  await mode('dark');
  await typography('dark', darkType);
  await inspectSettings(darkType, 'Calibri', '700', 'normal');
  await settings('迷你界面');
  await click('.settings-section button', '打开迷你');
  const mini = await wait(async () => (await targets()).find(item => item.type === 'page' && item.url.includes('compact=1')), 'Mini chat target');
  miniSocket = await attach(mini);
  const miniPage = connect(miniSocket);
  await wait(() => miniPage.evaluate('Boolean(document.querySelector(".detached-composer"))'), 'Mini chat rendered');
  await surface('.detached-composer textarea', 'Calibri', '700', 'normal', miniPage);
  await settings();
  await mode('light');
  await wait(async () => await css('.detached-composer textarea', 'font-style', miniPage) === 'italic', 'Mini chat updates typography');
  await surface('.detached-composer textarea', 'Georgia', '400', 'italic', miniPage);
  await mode('dark');
  success('light-and-dark-content-apply-to-mini-chat');

  const before = await persisted();
  await stop(); await launch();
  assert.equal(await state('activeProjectId'), 'appearance-b');
  assert.deepEqual((await persisted()).themePalettes, before.themePalettes);
  await surface('.composer-box textarea', 'Calibri', '700', 'normal');
  await settings();
  await inspectSettings(darkType, 'Calibri', '700', 'normal');
  await mode('light');
  await inspectSettings(shared, 'Georgia', '400', 'italic');
  await project('appearance-a');
  await surface('.composer-box textarea', 'Georgia', '400', 'italic');
  success('both-typography-palettes-restore-after-a-full-restart');

  await settings();
  await page.command('Emulation.setDeviceMetricsOverride', { width: 1064, height: 660, deviceScaleFactor: 1, mobile: false });
  await page.evaluate(`document.querySelector(${q(label('内容字体'))}).scrollIntoView({block:'center'})`);
  await wait(() => page.evaluate('innerWidth === 1064 && document.querySelector(".settings-detail").scrollWidth <= document.querySelector(".settings-detail").clientWidth'), 'Typography rows fit a narrow window');
  const screenshot = await page.command('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(path.join(output, 'appearance-typography.png'), Buffer.from(screenshot.data, 'base64'), { flag: 'wx' });
  const beforeFontReset = await persisted();
  await click('.settings-row button', '恢复默认字体');
  const restored = await wait(async () => {
    const p = await persisted();
    return p.themePalettes.light.fontFamily === 'system' && p.themePalettes.light.codeFontFamily === 'default'
      && p.themePalettes.light.contentFontFamily === 'inherit' ? p : false;
  }, 'Only fonts reset for the active palette');
  assert.deepEqual(restored.themePalettes.dark, beforeFontReset.themePalettes.dark);
  for (const field of ['codeTheme', 'accentColor', 'appearancePreset', 'appearancePresetColors', 'windowBackdrop']) {
    assert.deepEqual(restored.themePalettes.light[field], beforeFontReset.themePalettes.light[field], field);
  }
  for (const field of ['fontSize', 'chatInputFontSize', 'chatOutputFontSize', 'codeFontSize', 'themeMode', 'separateThemePalettes', 'terminalShell']) {
    assert.deepEqual(restored[field], beforeFontReset[field], field);
  }
  await wait(() => settingValue('内容字体').then(value => value === 'inherit'), 'Rendered font reset');
  await assertStack('.settings-content-font-preview', fontStacks.ui);
  await assertStack('.settings-font-preview code', fontStacks.code);
  success('font-only-reset-preserves-other-palette-colors-sizes-and-terminal');
  await click('.settings-reset-button');
  await wait(async () => {
    const prefs = await persisted();
    return prefs.contentFontFamily === 'inherit' && prefs.fontVariant === 'default' && prefs.codeFontVariant === 'default'
      && prefs.contentFontVariant === 'default' && !prefs.separateThemePalettes;
  }, 'Typography reset and inheritance preserved');
  assert.equal((await persisted()).terminalShell, 'powershell');
  success('typography-controls-fit-and-reset-without-changing-terminal-preferences', { width: 1064, height: 660 });
}

async function checkDiffMarkers() {
  const group = '.git-diff-content';
  const added = `${group} .added`, removed = `${group} .removed`;
  const options = { diffColors: '颜色差异标记', diffSigns: '加号/减号差异标记', diffIndicators: '差异行标记' };
  const apply = async (field, value) => {
    await settings();
    await toggle(options[field], value);
    await wait(async () => (await persisted())[field] === value, `Saved ${field}`);
  };
  const inspect = async ({ colors, signs, bars, projectId }) => {
    await openLiveGitDiff(projectId);
    for (const [line, symbol] of [[added, '+'], [removed, '-']]) {
      const marker = line + ' > .diff-line-marker';
      assert.equal(await page.evaluate(`document.querySelector(${q(marker)})?.textContent`), symbol);
      assert.equal(await css(marker, 'display') !== 'none', signs, marker);
      assert.equal(await css(line, 'background-color') !== 'rgba(0, 0, 0, 0)', colors, line);
      assert.equal((await css(line, 'box-shadow')).includes('-3px'), bars, line);
    }
    const raw = await page.evaluate(`document.querySelector(${q(group)})?.innerText`);
    assert.ok(raw.includes(`${signs ? '+' : ''}+++ changed by ${projectId}`));
    assert.ok(raw.includes(`${signs ? '-' : ''}--- 源文件的实际内容`));
    assert.match(raw, /^--- a\/appearance\.txt$/m);
    assert.match(raw, /^\+\+\+ b\/appearance\.txt$/m);
    assert.match(raw, /^ shared line$/m);
  };

  const alpha = 'appearance-a', beta = 'appearance-b';
  await inspect({ colors: true, signs: true, bars: false, projectId: alpha });
  await apply('diffColors', false);
  await apply('diffIndicators', true);
  await project(alpha);
  await inspect({ colors: false, signs: true, bars: true, projectId: alpha });
  success('default-diff-appearance-and-independent-line-colors', { project: alpha });

  await apply('diffColors', true);
  await apply('diffSigns', false);
  await project(beta);
  await inspect({ colors: true, signs: false, bars: true, projectId: beta });
  await apply('diffColors', false);
  await project(beta);
  await inspect({ colors: false, signs: false, bars: true, projectId: beta });
  await click(label('查看未暂存差异 untracked.txt'));
  await wait(() => page.evaluate('document.querySelector(".git-diff-content")?.innerText.includes("+原始文本")'), 'Untracked file content');
  assert.equal(await page.evaluate('document.querySelectorAll(".git-diff-content .diff-line-marker").length'), 0);
  success('diff-control-keeps-source-prefixes-patch-headers-and-untracked-content', { project: beta });

  await stop();
  await launch();
  assert.equal(await state('activeProjectId'), beta);
  await settings();
  const preferences = await persisted();
  for (const [field, value] of Object.entries({ diffColors: false, diffSigns: false, diffIndicators: true })) {
    assert.equal(preferences[field], value);
    assert.equal(await page.evaluate(`document.querySelector(${q(label(options[field]))}).getAttribute('aria-checked')`), String(value));
  }
  await project(beta);
  await inspect({ colors: false, signs: false, bars: true, projectId: beta });
  await project(alpha);
  await inspect({ colors: false, signs: false, bars: true, projectId: alpha });
  success('both-diff-preferences-restore-after-restart-and-apply-in-both-projects');

  await settings();
  await click('.settings-reset-button');
  await wait(async () => {
    const saved = await persisted();
    return saved.diffColors === true && saved.diffSigns === true && saved.diffIndicators === false;
  }, 'Default diff appearance restored');
  await project(alpha);
  await inspect({ colors: true, signs: true, bars: false, projectId: alpha });
  success('restore-original-diff-defaults');
}

async function checkCodeThemes() {
  const themes = require('../electron/code-themes.json');
  const preview = '.settings-font-preview code';
  const rgb = hex => 'rgb(' + hex.slice(1).match(/../g).map(item => parseInt(item, 16)).join(', ') + ')';
  const checkPainting = async (selector, id, currentMode, tokens = true, target = page) => {
    const palette = themes[id][currentMode];
    await wait(async () => await css(selector, 'background-color', target) === rgb(palette.background), 'Painted ' + id + ' ' + currentMode + ' on ' + selector, 3000);
    if (tokens) {
      assert.equal(await css(selector + ' .scodex-syntax-keyword', 'color', target), rgb(palette.keyword), selector);
      assert.equal(await css(selector + ' .scodex-syntax-string', 'color', target), rgb(palette.string), selector);
    }
  };
  await settings();
  assert.equal(await settingValue('代码主题'), 'default');
  assert.equal(await css('.app-shell', '--code-theme-background'), '');
  assert.equal(await css('.app-shell', '--accent'), require('../electron/appearance-presets.json').scodex[await theme()].accentColor);
  if (!codeThemeRestartOnly) {
    for (const id of Object.keys(themes)) {
      await select('代码主题', id, prefs => prefs.codeTheme === id);
      await checkPainting(preview, id, 'light');
    }
  }
  await select('代码主题', 'harbor', prefs => prefs.codeTheme === 'harbor');
  await mode('dark');
  if (!codeThemeRestartOnly) {
    await checkPainting(preview, 'harbor', 'dark');
    success('legacy-default-and-all-15-code-presets-save-and-render', { presets: Object.keys(themes), sharedDarkPalette: 'harbor' });
  }

  const choices = { light: 'spruce', dark: 'amethyst' };
  await toggle('独立明暗主题', true);
  for (const currentMode of ['light', 'dark']) {
    await mode(currentMode);
    const id = choices[currentMode];
    await select('代码主题', id, prefs => prefs.themePalettes[currentMode].codeTheme === id);
    await checkPainting(preview, id, currentMode);
  }
  const mainChat = '.message-code-block';
  if (!codeThemeRestartOnly) {
    const text = label('主题配置');
    await click('.settings-theme-transfer summary');
    await click('.settings-theme-actions button', '导出主题');
    const exported = await page.evaluate('document.querySelector(' + q(text) + ').value');
    const legacyTheme = JSON.parse(exported);
    assert.equal(legacyTheme.colors.codeTheme, 'harbor');
    for (const currentMode of ['light', 'dark']) {
      assert.equal(legacyTheme.colors.themePalettes[currentMode].codeTheme, choices[currentMode]);
      delete legacyTheme.colors.themePalettes[currentMode].codeTheme;
    }
    delete legacyTheme.colors.codeTheme;
    const importTheme = async value => {
      await enter(text, value);
      await click('.settings-theme-actions button', '应用主题');
      await wait(() => page.evaluate('document.querySelector(".settings-theme-transfer [role=status]")?.textContent === "主题已应用。"'), 'Theme imported');
    };
    await select('代码主题', 'mint', prefs => prefs.themePalettes.dark.codeTheme === 'mint');
    await importTheme(JSON.stringify(legacyTheme));
    await checkPainting(preview, 'mint', 'dark');
    await importTheme(exported);
    await checkPainting(preview, choices.dark, 'dark');
    success('independent-palettes-and-current-and-legacy-theme-import');

    for (const id of ['appearance-a', 'appearance-b']) {
      await project(id, id === 'appearance-b');
      const snippet = 'const project = ' + q(id) + ';';
      await wait(async () => await page.evaluate('document.querySelector(".message-code-block pre")?.textContent') === snippet, 'Correct project code and unchanged text');
      await checkPainting(mainChat, choices.dark, 'dark');
      await click('.message-code-block .apply-code');
      await wait(() => page.evaluate('Boolean(document.querySelector(".code-editor-pane .cm-content .scodex-syntax-keyword"))'), 'Script syntax in the actual editor');
      assert.match(await page.evaluate('document.querySelector(".cm-content")?.textContent'), new RegExp(id));
      await checkPainting('.code-editor-pane .cm-editor', choices.dark, 'dark');
      await backToChat();
      await openLiveGitDiff(id);
      await checkPainting('.git-diff-content', choices.dark, 'dark', false);
      assert.ok((await css('.git-diff-content .added', 'background-color')) !== (await css('.git-diff-content', 'background-color')));
      assert.equal(await page.evaluate('document.querySelector(".git-diff-content .added .diff-line-marker")?.textContent'), '+');
      await backToChat();
    }
    success('two-real-projects-apply-code-theme-to-chat-editor-and-git-diff');

    await settings('迷你界面');
    await click('.settings-section button', '打开迷你');
    const mini = await wait(async () => (await targets()).find(item => item.type === 'page' && item.url.includes('compact=1')), 'Mini chat target');
    miniSocket = await attach(mini);
    const miniPage = connect(miniSocket);
    await wait(() => miniPage.evaluate('Boolean(document.querySelector(".message-code-block"))'), 'Mini chat code rendered');
    await checkPainting(mainChat, choices.dark, 'dark', true, miniPage);
    await settings();
    await mode('light');
    await wait(async () => await css(mainChat, 'background-color', miniPage) === rgb(themes[choices.light].light.background), 'Opened mini window updates immediately');
    await checkPainting(mainChat, choices.light, 'light', true, miniPage);
    success('open-mini-window-follows-appearance-immediately');
    await project('appearance-a', true);
  } else {
    await mode('light');
  }
  await project('appearance-b');

  const before = await persisted();
  await stop(); await launch();
  assert.equal(await state('activeProjectId'), 'appearance-b');
  assert.deepEqual((await persisted()).themePalettes, before.themePalettes);
  await checkPainting(mainChat, choices.light, 'light');
  await settings();
  assert.equal(await settingValue('代码主题'), choices.light);
  await mode('dark');
  assert.equal(await settingValue('代码主题'), choices.dark);
  await checkPainting(preview, choices.dark, 'dark');
  await project('appearance-a');
  await checkPainting(mainChat, choices.dark, 'dark');
  success('independent-palettes-restored-after-restarting-candidate');

  await settings();
  await toggle('独立明暗主题', false);
  assert.equal(await settingValue('代码主题'), 'harbor');
  await checkPainting(preview, 'harbor', 'dark');
  await click('.settings-reset-button');
  await wait(async () => await settingValue('代码主题') === 'default', 'Code theme reset');
  const reset = await persisted();
  assert.equal(reset.codeTheme, 'default');
  assert.equal(reset.themePalettes.light.codeTheme, null);
  assert.equal(reset.themePalettes.dark.codeTheme, null);
  assert.equal(reset.terminalShell, 'cmd');
  assert.equal(await css('.app-shell', '--code-theme-background'), '');
  success('shared-palette-and-existing-appearance-reset');
}

async function checkAppearancePresets() {
  const { appearancePresentation } = await import('../src/lib/appearance.js');
  const catalog = require('../electron/appearance-presets.json');
  const pendingRestarts = new Set(Object.keys(catalog).filter(id => id !== 'scodex'));
  const selected = '主题预设';
  const names = Object.fromEntries(['light', 'dark'].map(currentMode => [currentMode, Object.entries(catalog)
    .filter(([id, value]) => id !== 'scodex' && value[currentMode]).map(([id]) => id)]));
  assert.equal(names.light.length, 16);
  assert.equal(names.dark.length, 28);
  const toRGB = hex => 'rgb(' + hex.slice(1).match(/.{2}/g).map(value => parseInt(value, 16)).join(', ') + ')';
  const mixHex = (first, second, weight) => '#' + first.slice(1).match(/../g).map((value, index) =>
    Math.round(parseInt(value, 16) * (1 - weight) + parseInt(second.slice(1 + index * 2, 3 + index * 2), 16) * weight)
      .toString(16).padStart(2, '0')).join('');
  const show = async (id, expected, currentMode, overrides = {}) => {
    const values = { ...expected, ...overrides };
    const expectedSurface = id === 'scodex' ? mixHex(values.backgroundColor, values.foregroundColor, currentMode === 'dark' ? .045 : .035) : values.backgroundColor;
    await wait(() => page.evaluate("document.querySelector('.app-shell')?.dataset.appearancePreset")
      .then(actual => actual === id), 'Rendered preset ' + currentMode + ' ' + id);
    const savedPreferences = await persisted();
    const resolvedInk = appearancePresentation(savedPreferences, currentMode).style['--ink'];
    await wait(async () => {
      const actual = {
        preset: await page.evaluate("document.querySelector('.app-shell')?.dataset.appearancePreset"),
        mode: await theme(), paper: await css('.app-shell', '--paper'), surface: await css('.app-shell', '--surface'),
        ink: await css('.app-shell', '--ink'), accent: await css('.app-shell', '--accent'),
      };
      report.lastAppearancePreset = { id, mode: currentMode,
        expected: { paper: values.backgroundColor, surface: expectedSurface, presetInk: values.foregroundColor,
          resolvedInk, accent: values.accentColor }, actual,
        saved: { selected: await settingValue(selected), palette: savedPreferences.themePalettes.light } };
      return actual.paper === values.backgroundColor && actual.surface === expectedSurface
        && actual.ink === resolvedInk && actual.accent === values.accentColor;
    }, 'Applied preset colors ' + currentMode + ' ' + id);
    assert.equal(await theme(), currentMode);
    assert.equal(await css('.settings-detail', 'background-color'), toRGB(expectedSurface));
    assert.equal(await css('.app-shell', '--paper'), values.backgroundColor);
    assert.equal(await css('.app-shell', '--surface'), expectedSurface);
    assert.equal(await css('.app-shell', '--ink'), resolvedInk);
    assert.equal(await css('.app-shell', '--accent'), values.accentColor);
    assert.equal(await css('.app-shell', '--preset-diff-added'), expected.diffAdded);
    assert.equal(await css('.app-shell', '--preset-diff-removed'), expected.diffRemoved);
    assert.equal(Number(await settingValue('对比度')), values.contrast);
  };
  await settings();
  if (!presetFlowsOnly) {
    assert.equal(await settingValue(selected), 'scodex');
    assert.equal(await css('.app-shell', '--accent'), catalog.scodex.light.accentColor);
    assert.equal(await settingValue('主题'), 'standard');
    await select('代码主题', 'harbor', p => p.codeTheme === 'harbor');
    await select('界面字体', 'Segoe UI', p => p.fontFamily === 'Segoe UI');
    for (const currentMode of ['light', 'dark']) {
      await mode(currentMode);
      const enabled = await page.evaluate("Array.from(document.querySelector('[aria-label=\"主题预设\"]').options).filter(o => !o.disabled).map(o => o.value)");
      assert.deepEqual(enabled, ['scodex', ...names[currentMode]]);
      for (const id of names[currentMode]) {
        await select(selected, id, p => p.appearancePreset === id);
        await show(id, catalog[id][currentMode], currentMode);
        if (pendingRestarts.delete(id)) {
          await stop(); await launch(); await settings();
          assert.equal(await settingValue(selected), id);
          await show(id, catalog[id][currentMode], currentMode);
        }
      }
      success('all-' + currentMode + '-preset-variants-render-and-save', { applied: names[currentMode] });
    }
    assert.equal(pendingRestarts.size, 0);
    success(`all-${Object.keys(catalog).length - 1}-preset-ids-restore-in-the-packaged-app-after-restart`, { restartedLight: names.light, restartedDark: names.dark.filter(id => !names.light.includes(id)) });
    assert.equal(await settingValue('代码主题'), 'harbor');
    assert.equal(await settingValue('界面字体'), 'Segoe UI');
    await mode('light');
    await select(selected, 'proof', p => p.appearancePreset === 'proof');
    await mode('dark');
    assert.equal(await settingValue(selected), 'proof');
    await show('chatgpt', catalog.chatgpt.dark, 'dark');
    await mode('light');
    await show('proof', catalog.proof.light, 'light');
    await select(selected, 'scodex', p => p.appearancePreset === 'scodex');
    assert.equal(await css('.app-shell', '--accent'), catalog.scodex.light.accentColor);
    assert.equal(await settingValue('代码主题'), 'harbor');
    assert.equal(await settingValue('界面字体'), 'Segoe UI');
    success('unsupported-mode-fallback-and-original-preferences-preserved');
  }

  await toggle('独立明暗主题', true);
  await select(selected, 'catppuccin', p => p.themePalettes.light.appearancePreset === 'catppuccin');
  await enter(label('输入背景颜色'), '#E9EEF3');
  await key('Enter', 13);
  await wait(async () => (await persisted()).themePalettes.light.appearancePresetColors?.backgroundColor === '#E9EEF3', 'Preset background override');
  await enter(label('输入前景颜色'), '#131D25');
  await key('Enter', 13);
  await wait(async () => (await persisted()).themePalettes.light.appearancePresetColors?.foregroundColor === '#131D25', 'Preset foreground override');
  const overrides = { backgroundColor: '#E9EEF3', foregroundColor: '#131D25' };
  await show('catppuccin', catalog.catppuccin.light, 'light', overrides);
  await mode('dark');
  await select(selected, 'nord', p => p.themePalettes.dark.appearancePreset === 'nord');
  await show('nord', catalog.nord.dark, 'dark');
  await project('appearance-b');
  await settings();
  await show('nord', catalog.nord.dark, 'dark');
  await openLiveGitDiff('appearance-b');
  assert.equal(await css('.git-diff-content .added', '--diff-tint'), catalog.nord.dark.diffAdded);
  assert.equal(await css('.git-diff-content .removed', '--diff-tint'), catalog.nord.dark.diffRemoved);
  await stop(); await launch(); await settings();
  assert.equal(await state('activeProjectId'), 'appearance-b');
  await show('nord', catalog.nord.dark, 'dark');
  await mode('light');
  assert.equal(await settingValue(selected), 'catppuccin');
  await show('catppuccin', catalog.catppuccin.light, 'light', overrides);
  assert.equal((await persisted()).accentColor, catalog.scodex.light.accentColor);
  success('independent-light-dark-overrides-and-real-git-diff-in-two-projects-after-restart');

  await click('.settings-theme-transfer summary');
  await click('.settings-theme-actions button', '导出主题');
  const exported = await settingValue('主题配置');
  assert.equal(JSON.parse(exported).colors.themePalettes.light.appearancePreset, 'catppuccin');
  assert.equal(JSON.parse(exported).colors.themePalettes.dark.appearancePreset, 'nord');
  await click('.settings-reset-button');
  await wait(async () => (await persisted()).appearancePreset === 'scodex' && !(await persisted()).themePalettes.light.appearancePreset, 'Preset reset');
  await enter(label('主题配置'), exported);
  await click('.settings-theme-actions button', '应用主题');
  await wait(async () => (await persisted()).themePalettes.dark.appearancePreset === 'nord', 'Preset import');
  await show('catppuccin', catalog.catppuccin.light, 'light', overrides);
  success('preset-export-reset-and-import-restore-the-edited-variants');
}

function nativeBackdrops() {
  const source = `
$ProgressPreference = 'SilentlyContinue'
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;
public static class BackdropProbe {
  private delegate bool Callback(IntPtr hwnd, IntPtr lparam);
  [DllImport("user32.dll")] private static extern bool EnumWindows(Callback callback, IntPtr lparam);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder title, int capacity);
  [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);
  public static object[] Read(uint processId) {
    var result = new List<object>();
    EnumWindows((hwnd, data) => {
      uint owner;
      GetWindowThreadProcessId(hwnd, out owner);
      if (owner != processId || !IsWindowVisible(hwnd)) return true;
      var title = new StringBuilder(256);
      if (GetWindowText(hwnd, title, title.Capacity) == 0) return true;
      int value;
      var hr = DwmGetWindowAttribute(hwnd, 38, out value, sizeof(int));
      result.Add(new { title = title.ToString(), value, hr });
      return true;
    }, IntPtr.Zero);
    return result.ToArray();
  }
}
"@
[Console]::OutputEncoding = [Text.Encoding]::UTF8
ConvertTo-Json -InputObject ([BackdropProbe]::Read(${child.pid})) -Compress`;
  return JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-EncodedCommand', Buffer.from(source, 'utf16le').toString('base64')],
    { encoding: 'utf8', windowsHide: true, timeout: 12000 }));
}

async function platformFonts(selector, target = page) {
  await target.command('DOM.enable');
  await target.command('CSS.enable');
  const { root: document } = await target.command('DOM.getDocument');
  const { nodeId } = await target.command('DOM.querySelector', { nodeId: document.nodeId, selector });
  assert.ok(nodeId, selector);
  const { fonts } = await target.command('CSS.getPlatformFontsForNode', { nodeId });
  assert.ok(fonts.some(font => font.glyphCount > 0), selector);
  return fonts.map(font => font.familyName);
}

async function checkLocalFonts() {
  const controls = { fontFamily: '界面字体', contentFontFamily: '内容字体', codeFontFamily: '等宽字体' };
  const lightFonts = { fontFamily: 'Alef', contentFontFamily: 'Caladea', codeFontFamily: 'Lucida Console' };
  const darkFonts = { fontFamily: 'Amiri', contentFontFamily: 'Alef', codeFontFamily: 'Cascadia Code' };
  const options = name => page.evaluate(`Array.from(document.querySelector(${q(label(name))})?.options || [], item => item.value)`);
  const ready = async () => {
    const fields = Object.entries(controls);
    const menus = await wait(async () => {
      const values = await Promise.all(fields.map(([, name]) => options(name)));
      return fields.every(([key], index) =>
        values[index].includes(lightFonts[key]) && values[index].includes(darkFonts[key])) ? values : null;
    }, 'Installed fonts in all three menus');
    for (const [index, values] of menus.entries()) {
      assert.equal(new Set(values.map(value => value.toLowerCase())).size, values.length, fields[index][1]);
    }
  };
  const choose = async (palette, values) => {
    for (const [key, value] of Object.entries(values)) await select(controls[key], value, p => p.themePalettes[palette][key] === value);
  };
  const rendered = async (id, families) => {
    await wait(() => page.evaluate(`document.querySelector('.message-code-block pre')?.textContent.includes(${q(id)})`), 'Correct project code block');
    await wait(async () => (await css('.app-shell', 'font-family'))?.includes(families.fontFamily), 'Interface font applied');
    const ui = await platformFonts(`[data-project-id=${q(id)}] > span`);
    const content = await platformFonts('.assistant-message-content > p');
    assert.ok(ui.includes(families.fontFamily), `Rendered interface fonts: ${ui.join(', ')}`);
    const code = await platformFonts('.message-code-block pre > code');
    assert.ok(content.includes(families.contentFontFamily), `Rendered content fonts: ${content.join(', ')}`);
    assert.ok(code.includes(families.codeFontFamily), `Rendered code fonts: ${code.join(', ')}`);
    return { ui, content, code };
  };

  await settings();
  await ready();
  assert.ok((await options(controls.fontFamily)).includes('Microsoft YaHei'));
  assert.ok((await options(controls.contentFontFamily)).includes('inherit'));
  const mono = await options(controls.codeFontFamily);
  assert.ok(mono.includes('Courier New') && !mono.includes('Caladea'));
  success('installed-fonts-extend-existing-options-and-code-is-filtered', { interface: (await options(controls.fontFamily)).length, code: mono.length });

  await toggle('独立明暗主题', true);
  await choose('light', lightFonts);
  await project('appearance-a');
  const firstProject = await rendered('appearance-a', lightFonts);
  await settings();
  await ready();
  await mode('dark');
  await choose('dark', darkFonts);
  await project('appearance-b');
  const secondProject = await rendered('appearance-b', darkFonts);
  success('two-projects-render-the-selected-faces-and-save-both-palettes', { projects: { 'appearance-a': firstProject, 'appearance-b': secondProject } });

  await stop(); await launch();
  assert.equal(await state('activeProjectId'), 'appearance-b');
  await rendered('appearance-b', darkFonts);
  await settings();
  await ready();
  for (const [key, value] of Object.entries(darkFonts)) assert.equal(await settingValue(controls[key]), value);
  await mode('light');
  for (const [key, value] of Object.entries(lightFonts)) assert.equal(await settingValue(controls[key]), value);
  await project('appearance-a');
  await rendered('appearance-a', lightFonts);
  await settings();
  await page.command('Emulation.setDeviceMetricsOverride', { width: 550, height: 460, deviceScaleFactor: 1, mobile: false });
  await wait(() => page.evaluate('innerWidth === 550 && document.querySelector(".settings-detail").scrollWidth <= document.querySelector(".settings-detail").clientWidth'), 'Fonts fit narrow settings');
  success('restart-restores-both-palettes-and-narrow-settings-fit', { viewport: [550, 460] });
}

async function openDetachedAppearanceChat(id) {
  await page.evaluate(`(() => { const entry = document.querySelector('[data-chat-id=' + ${q(q(id))} + ']');
    const box = entry.getBoundingClientRect();
    entry.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: box.left + 12, clientY: box.top + 9 })); })()`);
  await click('[aria-label="聊天右键菜单"] .workspace-menu-item', '在新窗口中打开');
  const detached = await wait(async () => (await targets()).find(item => item.type === 'page' && item.url.includes('workspaceWindow=chat') && !item.url.includes('compact=1')), 'Detached chat');
  miniSocket = await attach(detached);
  const target = connect(miniSocket);
  await wait(() => target.evaluate('Boolean(document.querySelector(".detached-composer"))'), 'Detached chat rendered');
  return target;
}

async function checkPresetMaterial() {
  const catalog = require('../electron/appearance-presets.json');
  const preset = '主题预设', backdrop = '窗口材质';
  const ui = '界面字体', content = '内容字体', code = '等宽字体';
  const selectors = { ui: '.settings-font-preview h2', content: '.settings-content-font-preview', code: '.settings-font-preview code' };
  const control = { ui, content, code };
  const first = stack => stack.split(',')[0].trim().replaceAll('"', '').toLowerCase();
  const material = (target = page, selector = '.app-shell') => target.evaluate('document.querySelector(' + q(selector) + ')?.dataset.windowBackdrop');
  const mainTitle = await page.evaluate('document.title');
  const native = (expected, title = mainTitle) => {
    const windows = nativeBackdrops().filter(win => win.title === title);
    assert.equal(windows.length, 1, title);
    assert.equal(windows[0].hr, 0, JSON.stringify(windows));
    assert.equal(windows[0].value, expected, JSON.stringify(windows));
    return windows[0].value;
  };
  const choosePreset = (id, palette) => select(preset, id, p => (palette ? p.themePalettes[palette] : p).appearancePreset === id);
  const chooseBackdrop = (value, palette) => select(backdrop, value, p => (palette ? p.themePalettes[palette] : p).windowBackdrop === value);
  const overrideFont = (label, key, value, palette) => select(label, value ?? 'preset', p =>
    ((palette ? p.themePalettes[palette] : p).appearancePresetFonts?.[key] ?? null) === value);
  const ascii = async selector => {
    const measured = await platformFonts(selector);
    assert.ok(measured.some(font => /Arial/i.test(font)), JSON.stringify(measured));
    return measured;
  };
  await settings();
  assert.equal(await state('windowBackdropSupported'), true);
  assert.equal(await settingValue(backdrop), 'theme');
  assert.equal(await material(), 'solid');
  native(1);
  await select(ui, 'Segoe UI', p => p.fontFamily === 'Segoe UI');
  await select(content, 'Tahoma', p => p.contentFontFamily === 'Tahoma');
  await select(code, 'Courier New', p => p.codeFontFamily === 'Courier New');
  const variants = [];
  for (const currentMode of ['light', 'dark']) {
    await mode(currentMode);
    for (const [id, entry] of Object.entries(catalog)) {
      const variant = entry[currentMode];
      if (!variant || (!variant.fonts && variant.opaqueWindows === undefined)) continue;
      await choosePreset(id);
      const stacks = {};
      for (const [role, font] of Object.entries(variant.fonts || {})) {
        if (!font) continue;
        assert.equal(await settingValue(control[role]), 'preset');
        stacks[role] = await css(selectors[role], 'font-family');
        assert.equal(first(stacks[role]), first(font), id + '/' + currentMode + '/' + role);
      }
      assert.equal(await material(), variant.opaqueWindows === true ? 'solid' : 'mica');
      variants.push({ mode: currentMode, preset: id, stacks, material: await material() });
    }
  }
  assert.equal(variants.length, 15);
  success('15-reference-variants-render-and-persist', { variants });

  await choosePreset('og');
  assert.equal(await material(), 'solid');
  const nativeSolid = native(1);
  const actualFonts = await ascii(selectors.content);
  await choosePreset('raycast');
  const nativeMica = native(2);
  assert.match(await css('.settings-sidebar','background-color'), / \/ 0\.84\)$/);
  await toggle('半透明侧栏', true);
  assert.match(await css('.settings-sidebar','background-color'), / \/ 0\.72\)$/);
  assert.equal(await material(), 'mica');
  await toggle('半透明侧栏', false);
  assert.match((await platformFonts(selectors.code)).join(', '), /Jetbrains Mono|Cascadia Mono|Consolas/i);
  await choosePreset('scodex');
  for (const [name, expected] of [[ui, 'Segoe UI'], [content, 'Tahoma'], [code, 'Courier New']]) assert.equal(await settingValue(name), expected);
  success('native-theme-switch-actual-fonts-and-old-settings', { nativeSolid, nativeMica, actualFonts });

  await toggle('独立明暗主题', true);
  await mode('light');
  await choosePreset('raycast', 'light');
  await chooseBackdrop('solid', 'light');
  await overrideFont(ui, 'fontFamily', 'Tahoma', 'light');
  await overrideFont(code, 'codeFontFamily', 'Courier New', 'light');
  assert.equal(first(await css(selectors.ui, 'font-family')), 'tahoma');
  assert.equal(first(await css(selectors.code, 'font-family')), 'courier new');
  native(1);
  await mode('dark');
  await choosePreset('og', 'dark');
  await chooseBackdrop('mica', 'dark');
  await overrideFont(content, 'contentFontFamily', 'Georgia', 'dark');
  assert.equal(first(await css(selectors.content, 'font-family')), 'georgia');
  native(2);
  await project('appearance-b');
  assert.equal(first(await css('.composer-box textarea', 'font-family')), 'georgia');
  const detachedPage = await openDetachedAppearanceChat('appearance-b-chat');
  const textarea = '.detached-composer textarea';
  assert.equal(first(await css(textarea,'font-family', detachedPage)), 'georgia');
  assert.equal(await material(detachedPage, '.detached-workspace'), 'mica');
  native(2, '外观验收乙 · Scodex');
  await settings();
  await mode('light');
  await wait(async () => await material(detachedPage, '.detached-workspace') === 'solid', 'Detached material refreshed');
  assert.equal(first(await css('.detached-workspace .message-code-block pre','font-family',detachedPage)), 'courier new');
  native(1, '外观验收乙 · Scodex');
  success('independent-palette-font-overrides-apply-across-projects-and-detached-window');

  const oldPid = child.pid;
  await stop(); await launch(); await settings();
  assert.notEqual(child.pid, oldPid);
  assert.equal(await state('activeProjectId'), 'appearance-b');
  assert.equal(await settingValue(ui), 'Tahoma');
  assert.equal(await settingValue(code), 'Courier New');
  assert.equal(await settingValue(backdrop), 'solid');
  assert.equal(first(await css(selectors.code, 'font-family')), 'courier new');
  native(1);
  await mode('dark');
  assert.equal(await settingValue(content), 'Georgia');
  assert.equal(await settingValue(backdrop), 'mica');
  native(2);
  await project('appearance-a');
  assert.equal(first(await css('.composer-box textarea', 'font-family')), 'georgia');
  await settings();
  await overrideFont(content, 'contentFontFamily', null, 'dark');
  await ascii(selectors.content);
  await chooseBackdrop('theme', 'dark');
  native(1);
  await stop(); await launch(); await settings();
  assert.equal(await settingValue(backdrop), 'theme');
  assert.equal(await settingValue(content), 'preset');
  assert.equal(await state('activeProjectId'), 'appearance-a');
  await ascii(selectors.content);
  native(1);
  success('all-three-backdrop-choices-and-role-overrides-restore-after-restart');

  await click('.settings-theme-transfer summary');
  await click('.settings-theme-actions button', '导出主题');
  const exported = await settingValue('主题配置');
  const saved = JSON.parse(exported).colors;
  assert.equal(saved.themePalettes.light.windowBackdrop, 'solid');
  assert.equal(saved.themePalettes.light.appearancePresetFonts.fontFamily, 'Tahoma');
  await click('.settings-reset-button');
  await wait(async () => !(await persisted()).separateThemePalettes, 'Appearance reset');
  await enter(label('主题配置'), exported);
  await click('.settings-theme-actions button', '应用主题');
  await wait(async () => (await persisted()).themePalettes.light.appearancePresetFonts?.fontFamily === 'Tahoma', 'Appearance reimport');
  await mode('light');
  assert.equal(await settingValue(ui), 'Tahoma');
  assert.equal(await settingValue(backdrop), 'solid');
  success('custom-font-and-window-material-survive-theme-export-reset-and-import');
}

async function checkPresetFontRestart() {
  await settings();
  await select('主题预设', 'raycast', p => p.appearancePreset === 'raycast');
  await select('窗口材质', 'mica', p => p.windowBackdrop === 'mica');
  for (const [label, key, manual] of [['界面字体', 'fontFamily', 'Tahoma'], ['等宽字体', 'codeFontFamily', 'Courier New']]) {
    await select(label, manual, p => p.appearancePresetFonts?.[key] === manual);
    await select(label, 'preset', p => p.appearancePresetFonts?.[key] == null);
  }
  await toggle('半透明侧栏', true);
  await project('appearance-b');
  const previous = child.pid;
  await stop(); await launch(); await settings();
  assert.notEqual(child.pid, previous);
  assert.equal(await state('activeProjectId'), 'appearance-b');
  assert.equal(await settingValue('界面字体'), 'preset');
  assert.equal(await settingValue('等宽字体'), 'preset');
  assert.match(await css('.settings-font-preview h2', 'font-family'), /^Inter,/);
  assert.match(await css('.settings-font-preview code', 'font-family'), /Jetbrains Mono/i);
  assert.equal(await settingValue('窗口材质'), 'mica');
  assert.match(await css('.settings-sidebar', 'background-color'), / \/ 0\.72\)$/);
  const mainTitle = await page.evaluate('document.title');
  const primary = nativeBackdrops().find(item => item.title === mainTitle);
  assert.deepEqual({ hr: primary.hr, value: primary.value }, { hr: 0, value: 2 });
  success('ui-and-code-return-to-preset-and-mica-loads-on-new-process', {
    paneFonts: await platformFonts('.settings-font-preview h2'), codeFonts: await platformFonts('.settings-font-preview code'), nativeMaterial: primary.value,
  });

  await select('主题预设', 'scodex', p => p.appearancePreset === 'scodex');
  await project('appearance-b');
  const target = await openDetachedAppearanceChat('appearance-b-chat');
  assert.equal(await css('.detached-workspace', '--surface', target), await css('.app-shell', '--surface'));
  await target.evaluate('document.querySelector(\'[aria-label="重新生成此回答"]\').click()');
  await wait(() => target.evaluate('Boolean(document.querySelector(".message-revision-dialog[open]"))'), 'Detached modal open');
  const dialog = await css('.message-revision-dialog', 'background-color', target);
  const paper = await css('.detached-workspace', '--paper', target);
  const paperRgb = 'rgb(' + paper.slice(1).match(/.{2}/g).map(value => parseInt(value, 16)).join(', ') + ')';
  assert.equal(dialog, paperRgb);
  await target.evaluate('document.querySelector(".message-revision-buttons .secondary-button").click()');
  await wait(() => target.evaluate('!document.querySelector(".message-revision-dialog[open]")'), 'Detached modal cancelled');
  success('native-backdrop-keeps-detached-modal-surface-and-cancel', { dialogBackground: dialog });
}

async function checkPaletteTransfer() {
  const field = label('主题配置');
  const status = '.settings-theme-transfer [role=status]';
  const buttons = '.settings-theme-actions button';
  await settings();
  await toggle('独立明暗主题', true);
  await select('代码主题', 'spruce', p => p.themePalettes.light.codeTheme === 'spruce');
  await mode('dark');
  await select('代码主题', 'amethyst', p => p.themePalettes.dark.codeTheme === 'amethyst');
  const before = await persisted();
  // Replace only the clipboard boundary so the test profile never replaces the user's clipboard.
  await page.evaluate("Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async text => { window.__copiedPalette = text; } })");
  await click('.settings-theme-transfer summary');
  await click(buttons, '复制当前配色');
  await wait(() => page.evaluate('document.querySelector(' + q(status) + ')?.textContent === "已复制当前配色。"'), 'Palette copied');
  const darkPalette = await page.evaluate('window.__copiedPalette');
  assert.equal(JSON.parse(darkPalette).format, 'scodex-theme-palette');
  assert.equal(JSON.parse(darkPalette).colors.codeTheme, 'amethyst');
  assert.ok(!Object.hasOwn(JSON.parse(darkPalette).colors, 'themeMode'));
  assert.deepEqual(await persisted(), before);
  success('copy-active-palette-without-changing-preferences', { clipboard: 'fixture' });

  await mode('light');
  const valid = JSON.parse(darkPalette);
  const invalid = JSON.stringify({ ...valid, colors: { ...valid.colors, codeTheme: 'missing-theme' } });
  await enter(field, invalid);
  await click(buttons, '应用主题');
  await wait(() => page.evaluate('document.querySelector(' + q(status) + ')?.textContent.includes("无法读取")'), 'Invalid palette rejected');
  assert.equal((await persisted()).themePalettes.light.codeTheme, 'spruce');
  await enter(field, darkPalette);
  await click(buttons, '应用主题');
  await wait(() => page.evaluate('document.querySelector(' + q(status) + ')?.textContent === "主题已应用。"'), 'Scoped import saved');
  const applied = await persisted();
  assert.equal(applied.themeMode, 'light');
  assert.equal(applied.themePalettes.light.codeTheme, 'amethyst');
  assert.deepEqual(applied.themePalettes.dark, before.themePalettes.dark);
  assert.equal(applied.codeTheme, before.codeTheme);
  assert.equal(await settingValue('代码主题'), 'amethyst');
  assert.equal(await css('.app-shell','--code-theme-background'), require('../electron/code-themes.json').amethyst.light.background);
  success('scoped-import-rejects-invalid-data-and-preserves-the-other-mode');

  await page.evaluate("Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async () => { throw Error('clipboard fixture unavailable'); } })");
  await click(buttons, '复制当前配色');
  await wait(() => page.evaluate('document.querySelector(' + q(status) + ')?.textContent.includes("已选中当前配色")'), 'Manual copy fallback');
  const selected = await wait(() => page.evaluate('(() => { const field = document.querySelector(' + q(field) + '); return field.value.slice(field.selectionStart, field.selectionEnd); })()'), 'Manual copy selection');
  assert.equal(JSON.parse(selected).colors.codeTheme, 'amethyst');
  success('clipboard-failure-selects-palette-for-manual-copy');

  await project('appearance-b');
  await stop(); await launch();
  assert.equal(await state('activeProjectId'), 'appearance-b');
  assert.deepEqual((await persisted()).themePalettes, applied.themePalettes);
  await wait(async () => await css('.app-shell','--code-theme-background') === require('../electron/code-themes.json').amethyst.light.background, 'Imported palette after restart');
  await settings();
  assert.equal(await settingValue('代码主题'), 'amethyst');
  await mode('dark');
  assert.equal(await settingValue('代码主题'), 'amethyst');
  await page.command('Emulation.setDeviceMetricsOverride', { width: 900, height: 650, deviceScaleFactor: 1, mobile: false });
  await click('.settings-theme-transfer summary');
  await wait(() => page.evaluate('innerWidth === 900 && document.querySelector(".settings-theme-actions").scrollWidth <= document.querySelector(".settings-theme-actions").clientWidth'), 'Theme actions fit narrow window');
  success('scoped-palette-restores-in-second-project-and-actions-fit', { width: 900 });
}

async function checkAdvancedAppearance() {
  const toggleSelector = '.settings-appearance-toggle';
  const panelSelector = '#appearance-advanced-options';
  const expanded = () => page.evaluate(`document.querySelector(${q(toggleSelector)})?.getAttribute('aria-expanded')`);
  const visible = selector => page.evaluate(`Boolean(document.querySelector(${q(selector)})?.getClientRects().length)`);
  async function assertAdvanced(expected) {
    await wait(async () => await expanded() === String(expected) && await visible(panelSelector) === expected, 'Advanced appearance visibility');
    assert.equal(await page.evaluate(`document.querySelector(${q(toggleSelector)})?.getAttribute('aria-controls')`), panelSelector.slice(1));
  }

  await settings();
  await assertAdvanced(true);
  assert.equal(await visible(label('字体大小')), true);
  await click(toggleSelector, '高级');
  await wait(async () => (await persisted()).appearanceAdvancedOpen === false, 'Collapsed preference saved');
  await assertAdvanced(false);
  assert.equal(await visible(label('字体大小')), false);
  for (const selector of [label('代码主题'), label('界面字体'), '.settings-theme-transfer summary', '.settings-reset-button']) {
    assert.equal(await visible(selector), true, selector);
  }
  success('legacy-preferences-keep-all-controls-and-advanced-can-collapse');

  await page.command('Emulation.setFocusEmulationEnabled', { enabled: true });
  assert.equal(await page.evaluate(`(() => { const button = document.querySelector(${q(toggleSelector)}); button.focus(); return document.activeElement === button; })()`), true);
  const space = { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 };
  await page.command('Input.dispatchKeyEvent', { ...space, type: 'keyDown', text: ' ', unmodifiedText: ' ' });
  await page.command('Input.dispatchKeyEvent', { ...space, type: 'keyUp' });
  await wait(async () => (await persisted()).appearanceAdvancedOpen === true, 'Keyboard opens and saves advanced settings');
  await assertAdvanced(true);
  await select('字体大小', 18, prefs => prefs.fontSize === 18);
  assert.equal(await css('.app-shell', '--ui-font-size'), '18px');
  success('keyboard-opens-advanced-and-ui-font-size-applies');

  await click(toggleSelector);
  await wait(async () => (await persisted()).appearanceAdvancedOpen === false, 'Collapsed after appearance change');
  await project('appearance-b');
  await settings();
  await assertAdvanced(false);
  assert.equal(await css('.app-shell', '--ui-font-size'), '18px');
  await stop();
  await launch();
  assert.equal(await state('activeProjectId'), 'appearance-b');
  await settings();
  await assertAdvanced(false);
  assert.equal(await css('.app-shell', '--ui-font-size'), '18px');
  success('collapsed-state-and-appearance-restore-in-second-project-after-restart');

  await click(toggleSelector);
  await assertAdvanced(true);
  assert.equal(await settingValue('字体大小'), '18');
  await page.command('Emulation.setDeviceMetricsOverride', { width: 900, height: 650, deviceScaleFactor: 1, mobile: false });
  assert.equal(await page.evaluate(`[...document.querySelectorAll(${q(panelSelector + ' .settings-row-group')})].every(group => group.scrollWidth <= group.clientWidth + 1)`), true);
  await stop();
  await launch();
  await settings();
  await assertAdvanced(true);
  assert.equal(await settingValue('字体大小'), '18');
  success('expanded-state-restores-and-controls-fit-narrow-window', { width: 900 });
}

async function checkPixelSizes() {
  const ui = label('输入界面字号（像素）');
  const code = label('输入代码字号（像素）');
  const readField = selector => page.evaluate(`document.querySelector(${q(selector)})?.value`);
  async function replaceField(selector, text) {
    await page.evaluate(`document.querySelector(${q(selector)}).focus()`);
    const selectAll = { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2 };
    await page.command('Input.dispatchKeyEvent', { ...selectAll, type: 'rawKeyDown' });
    await page.command('Input.dispatchKeyEvent', { ...selectAll, type: 'keyUp' });
    await page.command('Input.insertText', { text });
    assert.equal(await readField(selector), text);
  }
  const blur = selector => page.evaluate(`document.querySelector(${q(selector)}).blur()`);

  await settings();
  await page.command('Emulation.setFocusEmulationEnabled', { enabled: true });
  assert.equal(await readField(ui), '16');
  assert.equal(await readField(code), '');
  await replaceField(ui, '17');
  await key('Enter', 13);
  await wait(async () => (await persisted()).fontSize === 17 && await settingValue('字体大小') === '17', 'Custom interface size saved');
  await replaceField(code, '21');
  await blur(code);
  await wait(async () => (await persisted()).codeFontSize === 21 && await settingValue('代码字号') === '21', 'Custom code size saved');
  assert.equal(await css('.app-shell', '--ui-font-size'), '17px');
  assert.equal(await css('.app-shell', '--code-font-size'), '21px');
  success('pixel-inputs-apply-and-synchronize-with-existing-presets');

  await replaceField(ui, '99');
  await blur(ui);
  await wait(async () => await readField(ui) === '17', 'Out of range input restored');
  await replaceField(code, '21.5');
  await blur(code);
  await wait(async () => await readField(code) === '21', 'Fractional input restored');
  await replaceField(ui, '19');
  await key('Escape', 27);
  await wait(async () => await readField(ui) === '17', 'Escape cancels edit');
  await blur(ui);
  assert.equal((await persisted()).fontSize, 17);
  assert.equal((await persisted()).codeFontSize, 21);
  success('invalid-values-and-cancel-do-not-replace-saved-sizes');

  await project('appearance-b');
  await wait(async () => await css('.message-code-block pre', 'font-size') === '21px', 'Code size applied to second project conversation');
  assert.equal(await css('.app-shell', '--ui-font-size'), '17px');
  await stop();
  await launch();
  assert.equal(await state('activeProjectId'), 'appearance-b');
  await wait(async () => await css('.message-code-block pre', 'font-size') === '21px', 'Code size restored in second project');
  await settings();
  assert.equal(await readField(ui), '17');
  assert.equal(await readField(code), '21');
  await page.command('Emulation.setDeviceMetricsOverride', { width: 900, height: 650, deviceScaleFactor: 1, mobile: false });
  assert.equal(await page.evaluate('[...document.querySelectorAll(".settings-pixel-size")].every(field => field.closest(".settings-row").scrollWidth <= field.closest(".settings-row").clientWidth + 1)'), true);
  success('pixel-sizes-restore-after-restart-and-fit-narrow-window', { width: 900 });

  await select('字体大小', 20, prefs => prefs.fontSize === 20);
  await select('代码字号', '', prefs => prefs.codeFontSize === null);
  assert.equal(await readField(ui), '20');
  assert.equal(await readField(code), '');
  success('existing-presets-and-code-default-remain-usable');
}

async function checkAccent() {
  const trigger = '.settings-accent-trigger';
  const menu = '.settings-accent-menu';
  const option = `${menu} > label`;
  const hex = label('输入自定义强调色');
  const presets = [
    ['默认', '#176C5B'], ['蓝色', '#2878C7'], ['绿色', '#16836B'], ['黄色', '#B17A00'],
    ['粉色', '#C75183'], ['橙色', '#C76332'], ['紫色', '#7259B8'], ['黑色', '#34383B'],
  ];
  const menuIsOpen = () => page.evaluate(`Boolean(document.querySelector(${q(menu)}))`);
  const accentIs = (color, mode) => wait(async () => {
    const prefs = await persisted();
    const saved = mode ? prefs.themePalettes[mode].accentColor : prefs.accentColor;
    return saved === color && await css('.app-shell', '--accent') === color;
  }, `Accent ${color} applied and saved${mode ? ' for ' + mode : ''}`, 4000);
  async function pointer(selector, text) {
    const point = await page.evaluate(`(() => {
      const target = [...document.querySelectorAll(${q(selector)})].find(el => ${text === undefined ? 'true' : `el.textContent.trim() === ${q(text)}`});
      if (!target) return null;
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const rect = target.getBoundingClientRect();
      const x = Math.round(rect.left + rect.width / 2), y = Math.round(rect.top + rect.height / 2);
      return target.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
    })()`);
    assert.ok(point, `UI target cannot be reached by pointer: ${text ?? selector}`);
    await page.command('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1 });
    await page.command('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount: 1 });
  }
  async function openAccent() {
    if (!await menuIsOpen()) await pointer(trigger);
    await wait(menuIsOpen, 'Accent menu opens');
  }
  async function choosePreset(name, color, mode) {
    await openAccent();
    await pointer(option, name);
    await accentIs(color, mode);
    assert.equal(await page.evaluate(`document.querySelector(${q(trigger + ' > span')}).textContent`), name);
  }
  async function chooseCustom(color, mode) {
    await openAccent();
    await enter(hex, color);
    await key('Enter', 13);
    await accentIs(color, mode);
  }

  await settings();
  await page.command('Emulation.setFocusEmulationEnabled', { enabled: true });
  await page.command('Emulation.setDeviceMetricsOverride', { width: 900, height: 540, deviceScaleFactor: 1, mobile: false });
  if (neutralAccentOnly) {
    const white = () => css('.app-shell', '--accent');
    const picked = () => page.evaluate('document.querySelector(".settings-accent-trigger > span")?.textContent');
    await openAccent();
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll(${q(option)})].map(el => el.textContent.trim())`), [...presets.map(([name]) => name), '黑色（跟随模式）']);
    await key('Escape', 27);
    assert.equal(await white(), legacy);
    await mode('dark');
    await choosePreset('黑色', '#34383B');
    await pointer(option, '白色');
    await wait(async () => await white() === '#FFFFFF' && (await persisted()).accentColor === 'neutral' && await picked() === '白色', 'Dark neutral accent applied and persisted');
    assert.equal(await settingValue('自定义强调色'), '#ffffff');
    assert.equal(await css('.settings-switch.checked', 'background-color'), 'rgb(255, 255, 255)');
    assert.equal(await css('.settings-switch.checked > span', 'background-color'), 'rgb(27, 40, 37)');
    await key('Escape', 27);
    success('legacy-choices-remain-and-dark-neutral-accent-renders-with-contrast', { viewport: [900, 540], project: 'appearance-a', accent: '#FFFFFF', value: 'neutral' });

    await project('appearance-b');
    await stop();
    await launch();
    assert.equal(await state('activeProjectId'), 'appearance-b');
    assert.equal(await theme(), 'dark');
    assert.equal(await white(), '#FFFFFF');
    await settings();
    assert.equal(await picked(), '白色');
    await mode('light');
    assert.equal(await white(), '#34383B');
    assert.equal(await picked(), '黑色（跟随模式）');
    assert.equal((await persisted()).accentColor, 'neutral');
    success('shared-neutral-restores-after-restart-and-follows-mode', { project: 'appearance-b', dark: '#FFFFFF', light: '#34383B' });

    await toggle('独立明暗主题', true);
    await choosePreset('蓝色', '#2878C7', 'light');
    await key('Escape', 27);
    await mode('dark');
    await select('主题预设', 'chatgpt', p => p.themePalettes.dark.appearancePreset === 'chatgpt');
    await openAccent();
    await pointer(option, '白色');
    await wait(async () => await white() === '#FFFFFF' && (await persisted()).themePalettes.dark.appearancePresetColors?.accentColor === 'neutral', 'Named dark palette saves the neutral accent as an override');
    await key('Escape', 27);
    await click('.settings-theme-transfer summary');
    await click('.settings-theme-actions button', '导出主题');
    assert.equal(JSON.parse(await settingValue('主题配置')).colors.themePalettes.dark.appearancePresetColors.accentColor, 'neutral');
    await select('主题预设', 'scodex', p => p.themePalettes.dark.appearancePreset === 'scodex');
    assert.notEqual(await white(), '#FFFFFF');
    await click('.settings-theme-actions button', '应用主题');
    await wait(async () => await white() === '#FFFFFF' && (await persisted()).themePalettes.dark.appearancePresetColors?.accentColor === 'neutral', 'Import restores neutral accent and its preset');
    await stop();
    await launch();
    assert.equal(await white(), '#FFFFFF');
    await settings();
    assert.equal(await picked(), '白色');
    await mode('light');
    await accentIs('#2878C7', 'light');
    success('independent-dark-preset-round-trips-through-export-import-and-restart', { project: 'appearance-b', light: '#2878C7', dark: '#FFFFFF' });
    return;
  }
  if (!accentRestartOnly) {
    await openAccent();
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll(${q(option)})].map(el => el.textContent.trim())`), [...presets.map(([name]) => name), '黑色（跟随模式）']);
    for (const [name, color] of presets) await choosePreset(name, color);
    success('all-eight-presets-apply-and-save-with-pointer-input', { width: 900, height: 540 });

    await chooseCustom('#3976B8');
    await openAccent();
    await enter(hex, '#xyz');
    await key('Enter', 13);
    await openAccent();
    assert.equal(await settingValue('输入自定义强调色'), '#3976B8');
    await enter(hex, '#357245');
    await key('Escape', 27);
    assert.equal(await settingValue('输入自定义强调色'), '#3976B8');
    await pointer('.settings-row-copy > strong', '强调色');
    assert.equal(await menuIsOpen(), false);
    await accentIs('#3976B8');
    success('custom-accent-applies-and-rejects-invalid-or-cancelled-input');
  }

  await toggle('独立明暗主题', true);
  await chooseCustom('#327F9A', 'light');
  await mode('dark');
  await choosePreset('橙色', '#C76332', 'dark');
  if (await menuIsOpen()) await key('Escape', 27);
  await page.evaluate(`document.querySelector(${q(trigger)}).focus()`);
  const space = { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 };
  await page.command('Input.dispatchKeyEvent', { ...space, type: 'keyDown', text: ' ', unmodifiedText: ' ' });
  await page.command('Input.dispatchKeyEvent', { ...space, type: 'keyUp' });
  await wait(menuIsOpen, 'Accent menu opens with the keyboard');
  const selected = 'input[name="appearance-accent"][value="#C76332"]';
  await wait(() => page.evaluate(`document.activeElement?.matches(${q(selected)})`), 'Selected preset is focused');
  await key('ArrowDown', 40);
  await accentIs('#7259B8', 'dark');
  await key('Escape', 27);
  assert.equal(await menuIsOpen(), false);
  assert.equal(await page.evaluate(`document.activeElement.matches(${q(trigger)})`), true);
  success('keyboard-navigation-keeps-independent-light-and-dark-colors');

  await project('appearance-b');
  await accentIs('#7259B8', 'dark');
  await stop();
  await launch();
  assert.equal(await state('activeProjectId'), 'appearance-b');
  await accentIs('#7259B8', 'dark');
  await settings();
  await mode('light');
  await accentIs('#327F9A', 'light');
  await toggle('独立明暗主题', false);
  await accentIs('#3976B8');
  success('shared-and-independent-colors-restore-in-the-second-project');
}

async function checkMenuKeyboard() {
  const trigger = id => `.app-menu-trigger[data-app-menu-id=${q(id)}]`;
  const menu = '.app-menu-popover';
  const editor = label('输入工作内容');
  const focus = selector => page.evaluate(`document.querySelector(${q(selector)}).focus()`);
  const activeText = () => page.evaluate('document.activeElement.querySelector("span")?.textContent ?? document.activeElement.textContent.trim()');
  const selectAppearance = async () => {
    await wait(() => page.evaluate('Boolean(document.querySelector(".settings-category-list"))'), 'Settings reached through the menu');
    await click('.settings-category', '外观');
    await wait(() => page.evaluate('document.querySelector(".settings-detail-heading h1")?.textContent === "外观"'), 'Appearance settings');
  };
  async function point(selector, text) {
    const position = await page.evaluate(`(() => {
      const button = [...document.querySelectorAll(${q(selector)})].find(item => item.textContent.trim().startsWith(${q(text)}));
      if (!button) return null;
      const bounds = button.getBoundingClientRect();
      return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
    })()`);
    assert.ok(position, text);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await page.command('Input.dispatchMouseEvent', { ...position, type, ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }) });
    }
  }
  const prefs = () => wait(async () => (await persisted()).windowBackdrop === 'solid' && await settingValue('窗口材质') === 'solid', 'Solid background restored in settings');

  if (!menuSettingsOnly) {
    await page.command('Emulation.setDeviceMetricsOverride', { width: 1064, height: 660, deviceScaleFactor: 1, mobile: false });
    await focus(trigger('view'));
    await key('ArrowUp', 38);
    assert.equal(await activeText(), '切换全屏');
    const visible = await page.evaluate(`(() => {
      const menu = document.querySelector(${q(menu)});
      const bounds = menu.getBoundingClientRect();
      const item = document.activeElement.getBoundingClientRect();
      return { height: innerHeight, scroll: menu.scrollTop, menuBottom: bounds.bottom, focusedBottom: item.bottom, overflowY: getComputedStyle(menu).overflowY };
    })()`);
    assert.ok(visible.scroll > 0 && visible.menuBottom <= visible.height && visible.focusedBottom <= visible.menuBottom + 1);
    assert.equal(visible.overflowY, 'auto');
    await key('ArrowDown', 40);
    assert.equal(await activeText(), '显示/隐藏侧边栏');
    await key('ArrowRight', 39);
    assert.equal(await activeText(), '显示键盘快捷键');
    await key('Escape', 27);
    assert.ok(await page.evaluate(`!document.querySelector(${q(menu)}) && document.activeElement.matches(${q(trigger('view'))})`));
    success('menu-scroll-and-keyboard-navigation-at-short-viewport', visible);

    await enter(editor, '编辑菜单焦点验收');
    await point(trigger('edit'), '编辑');
    await point(`${menu} button`, '全选');
    await wait(() => page.evaluate(`(() => { const field = document.querySelector(${q(editor)}); return document.activeElement === field && field.selectionStart === 0 && field.selectionEnd === field.value.length && field.value === '编辑菜单焦点验收'; })()`), 'Edit menu restores composer focus and selects its text');
    await point(trigger('edit'), '编辑');
    await key('Escape', 27);
    assert.ok(await page.evaluate(`!document.querySelector(${q(menu)}) && document.activeElement.matches(${q(editor)})`));
    success('pointer-edit-selection-and-escape-return-focus');
  }

  await focus(trigger('edit'));
  await key('ArrowDown', 40);
  assert.equal(await activeText(), '撤销');
  await key('End', 35);
  assert.equal(await activeText(), '设置');
  const enterKey = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
  await page.command('Input.dispatchKeyEvent', { ...enterKey, type: 'keyDown', text: '\r' });
  await page.command('Input.dispatchKeyEvent', { ...enterKey, type: 'keyUp' });
  await selectAppearance();
  if (await page.evaluate('document.querySelector("#appearance-advanced-options")?.hidden')) await click('.settings-appearance-toggle');
  await select('窗口材质', 'solid', value => value.windowBackdrop === 'solid');
  await wait(() => page.evaluate('document.querySelector(".app-shell").dataset.windowBackdrop === "solid"'), 'Chosen material applied in workbench');
  success('keyboard-edit-menu-opens-settings-and-applies-material', { project: 'appearance-a', material: 'solid' });

  await project('appearance-b');
  await point(trigger('edit'), '编辑');
  await point(`${menu} button`, '设置');
  await selectAppearance();
  await prefs();
  await stop();
  await launch();
  assert.equal(await state('activeProjectId'), 'appearance-b');
  await point(trigger('edit'), '编辑');
  await point(`${menu} button`, '设置');
  await selectAppearance();
  await prefs();
  await wait(() => page.evaluate('document.querySelector(".app-shell").dataset.windowBackdrop === "solid"'), 'Restarted workbench material');
  success('pointer-opens-settings-in-second-project-and-restart-restores-material', { project: 'appearance-b', material: 'solid' });
}

async function main() {
  await prepare();
  const hash = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
  report.executableSha256 = await hash(executable);
  report.asarSha256 = await hash(path.join(path.dirname(executable), 'resources/app.asar'));
  await launch();
  assert.equal(await state('activeProjectId'), 'appearance-a');
  if (localFontsOnly) {
    await checkLocalFonts();
    report.status = '成功';
    return;
  }
  if (menuKeyboardOnly) {
    await checkMenuKeyboard();
    report.status = '成功';
    return;
  }
  if (presetFontRestartOnly) {
    await checkPresetFontRestart();
    report.status = '成功';
    return;
  }
  if (presetMaterialOnly) {
    await checkPresetMaterial();
    report.status = '成功';
    return;
  }
  if (accentOnly || neutralAccentOnly) {
    await checkAccent();
    report.status = '成功';
    return;
  }
  if (pixelSizesOnly) {
    await checkPixelSizes();
    report.status = '成功';
    return;
  }
  if (advancedOnly) {
    await checkAdvancedAppearance();
    report.status = '成功';
    return;
  }
  if (appearancePresetsOnly) {
    await checkAppearancePresets();
    report.status = '成功';
    return;
  }
  if (paletteTransferOnly) {
    await checkPaletteTransfer();
    report.status = '成功';
    return;
  }
  if (codeThemesOnly) {
    await checkCodeThemes();
    report.status = '成功';
    return;
  }
  if (markersOnly) {
    await checkDiffMarkers();
    report.status = '成功';
    return;
  }
  if (typographyOnly) {
    await checkTypography();
    report.status = '成功';
    return;
  }
  if (surfaces || motionOnly) {
    if (surfaces) {
      await settings();
      await select('等宽字体', 'Courier New', p => p.codeFontFamily === 'Courier New');
      await select('代码字号', '19', p => p.codeFontSize === 19);
      await checkEditor('appearance-a');
      await checkTerminal('appearance-a', true);
      await checkTerminal('appearance-b', true);
      success('font-in-editor-and-real-project-terminals', { size: '19px', family: 'Courier New' });
      await stop(); await launch();
      await checkEditor('appearance-b');
      await checkTerminal('appearance-b');
      success('editor-and-terminal-fonts-restored-after-restart');
    }
    await checkMotion();
    report.status = '成功';
    return;
  }
  await settings();
  assert.equal(await css('.app-shell', '--accent'), require('../electron/appearance-presets.json').scodex[await theme()].accentColor);
  assert.equal((await persisted()).terminalShell, 'cmd');
  await toggle('独立明暗主题', true);
  await setPalette('light', light);
  const lightUi = await actualPalette(light, 'light');
  await mode('dark');
  await setPalette('dark', dark);
  const darkUi = await actualPalette(dark, 'dark');
  await mode('light');
  assert.deepEqual(await actualPalette(light, 'light'), lightUi);
  await toggle('独立明暗主题', false);
  await wait(async () => await css('.app-shell', '--accent') === require('../electron/appearance-presets.json').scodex[await theme()].accentColor, 'Original shared colors restored');
  await toggle('独立明暗主题', true);
  assert.deepEqual(await actualPalette(light, 'light'), lightUi);
  const palettes = (await persisted()).themePalettes;
  for (const [mode, palette] of Object.entries({ light, dark })) {
    for (const [field, expected] of Object.entries(palette)) assert.equal(palettes[mode][field], expected, `${mode}.${field}`);
    assert.equal(palettes[mode].appearancePreset, 'scodex');
  }
  success('light-dark-theme-and-legacy-compatibility', { light: lightUi, dark: darkUi });

  await select('主题', 'high-contrast', p => p.themeStyle === 'high-contrast');
  await wait(async () => await css('.settings-row-group', 'border-top-width') === '2px', 'Strong border');
  assert.notEqual(await paintedColor('.settings-row-copy p'), lightUi.muted);
  await select('代码字号', 19, p => p.codeFontSize === 19);
  await select('聊天输入字号', 18, p => p.chatInputFontSize === 18);
  await select('聊天输出字号', 18, p => p.chatOutputFontSize === 18);
  await toggle('手形光标', false);
  await toggle('差异行标记', true);
  await select('减少动态效果', 'on', p => p.reduceMotion === 'on');
  assert.equal(await css(label('浅色'), 'cursor'), 'default');
  assert.ok(parseFloat(await css(label('浅色'), 'transition-duration')) < 0.001);
  await wait(async () => await css('.settings-font-preview code', 'font-size') === '19px', 'The saved code size paints in the preview');
  success('contrast-code-size-pointer-and-motion', { border: '2px', cursor: 'default', codeSize: '19px' });

  await click('.settings-theme-transfer summary');
  await click('.settings-theme-actions button', '导出主题');
  const exported = await page.evaluate(`document.querySelector(${q(label('主题配置'))}).value`);
  assert.deepEqual(JSON.parse(exported).colors.themePalettes, palettes);
  await enter(label('主题配置'), '{ invalid JSON');
  await click('.settings-theme-actions button', '应用主题');
  await wait(() => page.evaluate('document.querySelector(".settings-theme-transfer [role=status]")?.textContent.includes("无法读取")'), 'Invalid theme rejected');
  assert.deepEqual((await persisted()).themePalettes, palettes);
  await mode('dark');
  await enter(label('主题配置'), exported);
  await click('.settings-theme-actions button', '应用主题');
  await wait(() => page.evaluate('document.querySelector(".settings-theme-transfer [role=status]")?.textContent === "主题已应用。"'), 'Valid theme applied');
  await actualPalette(light, 'light');
  success('theme-export-import-and-invalid-input');

  await project('appearance-b');
  await actualPalette(light, 'light', false);
  await wait(() => page.evaluate('document.querySelector(".message-code-block pre")?.textContent.includes("appearance-b")'), 'Project B conversation code');
  assert.ok((await css('.message-code-block pre', 'font-family')).includes(light.codeFontFamily));
  assert.equal(await css('.message-code-block pre', 'font-size'), '19px');
  await gitDiff('appearance-b');
  await project('appearance-a');
  await actualPalette(light, 'light', false);
  await gitDiff('appearance-a');
  success('global-theme-and-real-diff-across-two-projects');

  await settings('迷你界面');
  await click('.settings-section button', '打开迷你');
  const mini = await wait(async () => (await targets()).find(item => item.type === 'page' && item.url.includes('compact=1')), 'Mini chat target');
  miniSocket = await attach(mini);
  const miniPage = connect(miniSocket);
  await wait(() => miniPage.evaluate('Boolean(document.querySelector(".detached-composer"))'), 'Mini chat rendered');
  assert.equal(await css('.detached-workspace', '--accent', miniPage), light.accentColor);
  assert.equal(await css('.detached-composer textarea', 'font-size', miniPage), '18px');
  assert.equal(await css('.message-code-block pre', 'font-size', miniPage), '19px');
  await settings();
  await mode('dark');
  await wait(async () => await css('.detached-workspace', '--accent', miniPage) === dark.accentColor, 'Mini appearance updated');
  await fetch(`http://127.0.0.1:${port}/json/close/${mini.id}`);
  await wait(async () => !(await targets()).some(item => item.id === mini.id), 'Mini chat closed');
  success('current-and-updated-appearance-in-mini-chat');

  const before = await persisted();
  await stop(); await launch();
  assert.equal(await state('activeProjectId'), 'appearance-a');
  await actualPalette(dark, 'dark', false);
  const after = await persisted();
  for (const field of ['themeMode', 'separateThemePalettes', 'themePalettes', 'themeStyle', 'codeFontSize', 'pointerCursor', 'diffIndicators', 'reduceMotion', 'chatInputFontSize', 'chatOutputFontSize', 'terminalShell']) {
    assert.deepEqual(after[field], before[field], field);
  }
  await gitDiff('appearance-a');
  await project('appearance-b');
  await actualPalette(dark, 'dark', false);
  await settings();
  await mode('light');
  await actualPalette(light, 'light');
  assert.equal(await settingValue('等宽字体'), light.codeFontFamily);
  assert.equal(await settingValue('代码字号'), '19');
  assert.equal(await css(label('浅色'), 'cursor'), 'default');
  assert.ok(parseFloat(await css(label('浅色'), 'transition-duration')) < 0.001);
  success('restart-restores-both-themes-and-all-new-preferences');

  await page.command('Emulation.setDeviceMetricsOverride', { width: 1064, height: 660, deviceScaleFactor: 1, mobile: false });
  await page.evaluate('document.querySelector(".settings-detail").scrollTop = 0');
  await wait(() => page.evaluate('innerWidth === 1064 && document.querySelector(".settings-detail").scrollWidth <= document.querySelector(".settings-detail").clientWidth'), 'Narrow settings without horizontal overflow');
  const screenshot = await page.command('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(path.join(output, 'appearance-settings.png'), Buffer.from(screenshot.data, 'base64'));
  await click('.settings-reset-button');
  await wait(async () => {
    const p = await persisted();
    return p.themeMode === 'system' && !p.separateThemePalettes && p.codeFontSize === null && p.pointerCursor && !p.diffIndicators && p.reduceMotion === 'system';
  }, 'Appearance reset');
  const reset = await persisted();
  assert.ok(Object.values(reset.themePalettes).every(palette => Object.values(palette).every(value => value === null)));
  assert.equal(reset.terminalShell, 'cmd');
  success('reset-and-narrow-desktop-layout', { width: 1064, height: 660 });
  report.status = '成功';
}

main().catch(error => { report.error = String(error.stack || error); console.error(error); process.exitCode = 1; }).finally(async () => {
  try { await stop(); } catch (error) { console.error(error); report.status = '未测试'; process.exitCode = 1; }
  finally { socket?.close(); miniSocket?.close(); child?.unref(); }
  if (owned && (!child || child.exitCode !== null || child.signalCode !== null)) {
    const [actual, reportDir, roundDir] = await Promise.all([fs.realpath(fixture), fs.realpath(output), fs.realpath(round)]);
    assert.equal(path.dirname(actual), reportDir);
    assert.ok(path.relative(roundDir, actual) && !path.relative(roundDir, actual).startsWith('..'));
    await fs.rm(actual, { recursive: true, force: true });
    report.fixtureRemoved = true;
  }
  await fs.writeFile(path.join(output, 'actual-ui.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(`RESULT ${output}`);
  console.log(`${report.status} ${report.checks.length} checks`);
}).catch(error => { console.error(error); process.exitCode = 1; });
