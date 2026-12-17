'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');
const { version } = require('../package.json');

const executable = path.resolve(process.env.SCODEX_RECENT_EXE || path.join(__dirname, '..', 'release', `Scodex-Workbench-${version}-verified`, 'win-unpacked', 'Scodex工作台.exe'));
const workflowGuides = process.env.SCODEX_VERIFY_WORKFLOW_GUIDES === '1';
const rollbackExecutable = process.env.SCODEX_RECENT_ROLLBACK_EXE;
const output = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'scodex-recent-evidence-' + randomUUID()));
const report = { status: 'running', version, executable, modelService: 'controlled loopback', checks: [] };
if (workflowGuides) report.guideLayouts = {};
const json = JSON.stringify;
const homeInput = 'textarea[aria-label="输入工作内容"]';
const recentButton = 'button[aria-label="最近"]';
const recentRow = id => `.recent-view [data-chat-id="${id}"]`;
const batchToggle = '.recent-batch-toggle';
const archiveToggle = '.recent-archive-toggle';
const batchApply = '.recent-batch-apply';
const batchAll = '.recent-batch-actions .secondary-button';
const batchCount = '.recent-batch-actions [role="status"]';
const taskCheckbox = id => `${recentRow(id)} .recent-task-checkbox`;
const hint = '.workflow-guide-prompt';
const guideDialog = 'dialog.workbench-help-dialog';
const attentionShortcut = '.recent-task-controls > button[aria-pressed]:not(.recent-batch-toggle)';
const list = '[aria-label="任务产物"]';
const preview = '[aria-label="产物预览"] .message-file-preview-body';
const first = { id: 'recent-alpha', projectId: 'alpha', label: '甲项目', file: '甲产物.md', text: '# 甲项目产物验收\n', prompt: '请在甲项目中生成并保存一份 Markdown 文件，文件名为甲产物.md。' };
const second = { id: 'recent-beta', projectId: 'beta', label: '乙项目', file: '乙产物.md', text: '# 乙项目产物验收\n', prompt: '请在乙项目中生成并保存一份 Markdown 文件，文件名为乙产物.md。' };
const queue = { prompt: '请回复甲项目的排队消息已被处理。', reply: '甲项目排队消息已被处理。' };
const turns = [first, second, queue];
const question = { questions: [{ id: 'delivery', header: '验收提问', question: '现在继续生成乙项目文件吗？', options: [
  { label: '现在继续', description: '生成测试文件' }, { label: '稍后处理', description: '先等下一步输入' },
] }] };
const holds = new Map();
const released = new Set();
const toolCounts = new Map();
let fixture, fixtureParent, server, child, socket, page, modelError, stage;
const exited = () => !child || child.exitCode !== null || child.signalCode !== null;
const digest = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
const evaluate = expression => page.evaluate(expression);
const visible = selector => evaluate(`Boolean(document.querySelector(${json(selector)})?.getClientRects().length)`);
const text = selector => evaluate(`document.querySelector(${json(selector)})?.textContent || ''`);
const state = () => evaluate('window.scodex.getAppState()');
const disabled = selector => evaluate(`document.querySelector(${json(selector)})?.disabled === true`);

async function check(label, action) {
  stage = label;
  const detail = await action();
  report.checks.push({ label, status: 'passed', ...(detail ? { detail } : {}) });
  console.log('PASS ' + label);
}

async function click(selector, { pointer = false } = {}) {
  if (pointer) {
    const position = await evaluate(`(() => {
      const element = document.querySelector(${json(selector)});
      if (!element || element.disabled) return null;
      const { x, y, width, height } = element.getBoundingClientRect();
      const center = { x: x + width / 2, y: y + height / 2 };
      return element.contains(document.elementFromPoint(center.x, center.y)) ? center : null;
    })()`);
    assert.ok(position, 'Pointer cannot reach ' + selector);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await page.command('Input.dispatchMouseEvent', { type, ...position, button: 'left', clickCount: 1 });
    }
    return;
  }
  await wait(() => evaluate(`(() => {
    const element = document.querySelector(${json(selector)});
    if (!element?.getClientRects().length || element.disabled) return false;
    element.click(); return true;
  })()`), 'Click ' + selector);
}

async function recent(options) {
  await click(recentButton, options);
  await wait(() => visible('.recent-view'), 'Recent view');
}

async function pressGuideKey(key, modifiers = 0) {
  const windowsVirtualKeyCode = { Enter: 13, Escape: 27, Tab: 9 }[key];
  for (const type of ['keyDown', 'keyUp']) {
    await page.command('Input.dispatchKeyEvent', {
      type, key, code: key, modifiers, windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode,
      text: key === 'Enter' && type === 'keyDown' ? '\r' : '',
    });
  }
}

async function expectAX(selector, role, name) {
  const { root } = await page.command('DOM.getDocument');
  const { nodeId } = await page.command('DOM.querySelector', { nodeId: root.nodeId, selector });
  assert.ok(nodeId, selector);
  const { nodes } = await page.command('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
  assert.equal(nodes[0]?.ignored, false, selector);
  assert.equal(nodes[0].role.value, role, selector);
  assert.equal(nodes[0].name?.value, name, selector);
  return { role, name };
}

async function expectGuideFocus(selector) {
  await wait(() => evaluate('document.activeElement === document.querySelector(' + json(selector) + ')'),
    'Keyboard focus at ' + selector);
}

async function guideGeometry(selector, controls) {
  const layout = await evaluate('(() => {'
    + 'const element=document.querySelector(' + json(selector) + ');'
    + 'const bounds=node=>{const {left,top,right,bottom}=node.getBoundingClientRect();return {left,top,right,bottom}};'
    + 'return {width:innerWidth,height:innerHeight,devicePixelRatio,box:bounds(element),'
    + 'overflow:element.scrollWidth-element.clientWidth,controls:' + json(controls)
    + '.map(selector=>bounds(document.querySelector(selector))),'
    + 'layout:[...function*(){for(let node=element;node;node=node.parentElement){const style=getComputedStyle(node);'
    + 'yield {node:node.className||node.tagName,box:bounds(node),scrollTop:node.scrollTop,scrollHeight:node.scrollHeight,clientHeight:node.clientHeight,gridRows:style.gridTemplateRows}}}()]};})()');
  assert.ok(layout.overflow <= 1, selector + ' horizontal overflow: ' + json(layout));
  for (const box of [layout.box, ...layout.controls]) {
    assert.ok(box.left >= -1 && box.right <= layout.width + 1 && box.top >= -1 && box.bottom <= layout.height + 1,
      selector + ' outside viewport: ' + json(layout));
  }
  return { cssViewport: [layout.width, layout.height], pixelRatio: layout.devicePixelRatio, horizontalOverflow: layout.overflow };
}

async function openGuide(title, phrase) {
  const open = '[aria-label="查看' + title + '步骤"]';
  const skip = '[aria-label="跳过' + title + '提示"]';
  const close = guideDialog + ' header button';
  const active = guideDialog + ' details[open]';
  const originalViewport = await evaluate('[innerWidth,innerHeight]');
  const zoom = command => evaluate('window.scodex.runWindowCommand(' + json(command) + ')');
  const layouts = report.guideLayouts[title] = [];
  const variants = [{ width: 870, height: 720 }, { width: 1024, height: 720 }, { width: 1440, height: 900 },
    { width: 1024, height: 720, scaled: true }];
  try {
    for (const { width, height, scaled } of variants) {
      report.guideVariant = { title, viewport: [width, height], workbenchZoom: scaled ? 1.2 : 1 };
      await viewport(width, height);
      if (scaled) {
        const readMetrics = () => evaluate('({width: innerWidth, height: innerHeight, pixelRatio: devicePixelRatio})');
        const before = await readMetrics();
        assert.equal(await zoom('zoom-in'), 1.1);
        assert.equal(await zoom('zoom-in'), 1.2);
        let after;
        try {
          await wait(async () => {
            after = await readMetrics();
            return Math.abs(after.pixelRatio / before.pixelRatio - 1.2) < 0.02
              && Math.abs(after.width * 1.2 - before.width) <= 2;
          }, 'Workbench applied 120% zoom');
        } catch (error) {
          throw Error(error.message + ': ' + json({ before, after }));
        }
      }
      await wait(() => visible(open), 'Inline help for ' + title);
      await evaluate('document.querySelector(' + json(open) + ').focus()');
      assert.equal(await evaluate('document.querySelectorAll(' + json(hint) + ').length'), 1);
      const prompt = await guideGeometry(hint, [open, skip]);
      const accessible = [
        await expectAX(hint, 'complementary', title + '提示'),
        await expectAX(open, 'button', '查看' + title + '步骤'),
        await expectAX(skip, 'button', '跳过' + title + '提示'),
      ];
      await pressGuideKey('Tab');
      await expectGuideFocus(skip);
      await pressGuideKey('Tab', 8);
      await expectGuideFocus(open);
      await pressGuideKey('Enter');
      await wait(() => visible(guideDialog + '[open]'), 'Help is open');
      await expectGuideFocus(close);
      accessible.push(await expectAX(guideDialog, 'dialog', '工作台文档'));
      assert.deepEqual(await evaluate('[...document.querySelectorAll(' + json(active + ' summary') + ')].map(el=>el.textContent)'), [title]);
      assert.ok((await text(active + ' ol')).includes(phrase));
      const dialog = await guideGeometry(guideDialog, [close]);
      await pressGuideKey('Tab');
      await wait(() => evaluate('document.querySelector(' + json(guideDialog) + ').contains(document.activeElement)'),
        'Modal keeps tab focus');
      await pressGuideKey('Escape');
      await wait(async () => !await visible(guideDialog), 'Escape closes help');
      await expectGuideFocus(open);
      layouts.push({ viewport: [width, height], workbenchZoom: scaled ? 1.2 : 1, prompt, dialog, accessible,
        keyboard: ['Tab to Skip', 'Shift+Tab to Steps', 'Enter opens dialog', 'Tab stays inside', 'Escape restores focus'] });
    }
  } finally {
    await zoom('zoom-reset');
    await wait(() => evaluate('Math.abs(devicePixelRatio - 1) < 0.01'), 'Workbench zoom reset');
    await viewport(...originalViewport);
  }
  delete report.guideVariant;
}

async function skipGuide(title, focusTarget) {
  const button = `[aria-label="跳过${title}提示"]`;
  await evaluate(`document.querySelector(${json(button)}).focus()`);
  await pressGuideKey('Enter');
  await wait(async () => !await visible(hint), 'Guide dismissed');
  await wait(() => evaluate(`document.activeElement === document.querySelector(${json(focusTarget)})`), 'Focus returns to the task');
}

async function filter(index, value) {
  await evaluate(`(() => {
    const select = document.querySelectorAll('.recent-task-filter select')[${index}];
    select.value = ${json(value)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

async function expectRows(ids) {
  await wait(async () => {
    const actual = await evaluate('[...document.querySelectorAll(".recent-view .history-card")].map(row => row.dataset.chatId)');
    return json(actual.sort()) === json([...ids].sort());
  }, 'Recent rows: ' + ids.join(', '));
}

async function expectStatus(id, label) {
  await wait(async () => await text(`${recentRow(id)} .recent-task-state`) === label, id + ' status ' + label);
}

async function expectChat(turn) {
  await wait(async () => {
    const current = await state();
    return current.library.activeId === turn.id && current.activeProjectId === turn.projectId;
  }, 'Active chat and project for ' + turn.id);
}

async function submit(prompt, label = '发送消息') {
  await wait(() => visible(homeInput), 'Composer');
  await evaluate(`document.querySelector(${json(homeInput)}).focus()`);
  await page.command('Input.insertText', { text: prompt });
  await click(`[aria-label="${label}"]`);
}

function sendModel(response, delta, finish = 'stop') {
  response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
  response.end(`data: ${json({ choices: [{ delta }] })}\n\ndata: ${json({ choices: [{ delta: {}, finish_reason: finish }] })}\n\ndata: [DONE]\n\n`);
}

function tool(response, tools, name, args) {
  assert.ok(tools.some(entry => entry.function?.name === name), 'Missing fixture tool ' + name);
  sendModel(response, { tool_calls: [{ index: 0, id: 'call_' + randomUUID().replaceAll('-', ''), type: 'function', function: { name, arguments: json(args) } }] }, 'tool_calls');
}

async function model(request, response) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  assert.equal(request.url, '/v1/chat/completions');
  const { messages, tools = [] } = JSON.parse(Buffer.concat(chunks));
  const index = messages.findLastIndex(message => message.role === 'user' && turns.some(turn => turn.prompt === message.content));
  assert.ok(index >= 0, 'Expected a known fixture turn');
  const turn = turns.find(item => item.prompt === messages[index].content);
  const returns = messages.slice(index + 1).filter(message => message.role === 'tool').map(message => JSON.parse(message.content));
  assert.ok(returns.every(result => result.ok !== false && !result.error), json(returns));
  if (!released.has(turn) && !returns.length) {
    assert.ok(!holds.has(turn), 'Unexpected duplicate fixture request');
    holds.set(turn, { response, tools });
    return;
  }
  const next = returns.length - Number(turn === second);
  toolCounts.set(turn, returns.length);
  if (next === 0) return tool(response, tools, 'write_file', { path: turn.file, expected_hash: 'new', content: turn.text });
  if (next === 1) return tool(response, tools, 'read_file', { path: turn.file });
  assert.equal(next, 2);
  sendModel(response, { content: `${turn.label}交付文件已保存并回读。` });
}

async function waitHold(turn) {
  await wait(() => {
    if (modelError) throw modelError;
    return holds.get(turn);
  }, 'Held request: ' + turn.prompt);
}

function release(turn) {
  const { response, tools } = holds.get(turn);
  holds.delete(turn);
  released.add(turn);
  if (turn === first) return tool(response, tools, 'write_file', { path: turn.file, expected_hash: 'new', content: turn.text });
  if (turn === second) return tool(response, tools, 'request_user_input', question);
  sendModel(response, { content: turn.reply });
}

async function launch(profile, settingsRoot, program = executable) {
  const port = await freePort();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/(?:^CODEX_|^SCODEX_|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|ACCESS_KEY|PRIVATE_KEY)/i.test(key)));
  child = spawn(program, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, `--scodex-home=${settingsRoot}`, '--disable-gpu', '--disable-renderer-backgrounding'], {
    cwd: path.dirname(program), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...env, SCODEX_HOME: settingsRoot, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'rules') },
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2500); });
  const target = await wait(async () => {
    if (exited()) throw Error(stderr || 'EXE exited');
    return (await fetch(`http://127.0.0.1:${port}/json/list`).then(result => result.json())).find(entry => entry.type === 'page' && entry.url.startsWith('file:'));
  }, 'Actual EXE', 30_000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, 'open');
  page = connect(socket);
  await viewport(1440, 900);
  await wait(() => visible(homeInput), 'Workbench ready');
  const identity = await state();
  assert.equal(identity.version, version);
  assert.equal(identity.userDataPath, profile);
  const identityHashes = {
    executableSha256: await digest(program),
    asarSha256: await digest(path.join(path.dirname(program), 'resources', 'app.asar')),
  };
  if (program === executable) Object.assign(report, identityHashes);
  else report.rollback = { executable: program, ...identityHashes };
}

async function viewport(width, height) {
  await page.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await wait(() => evaluate(`innerWidth === ${width} && innerHeight === ${height}`), 'Target viewport');
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
}

async function previewResult(turn) {
  await click(`${recentRow(turn.id)} .recent-task-result`);
  await expectChat(turn);
  await expectResultPreview(turn);
}

async function expectResultPreview(turn) {
  await wait(async () => {
    const names = await evaluate(`[...document.querySelectorAll(${json(list + ' strong')})].map(element => element.textContent)`);
    return json(names) === json([turn.file]);
  }, 'Result contains only ' + turn.file);
  await click(`${list} button[title="${turn.file}"]`);
  await wait(async () => (await text(preview)).includes(turn.text.trim().slice(2)), 'Rendered file in ' + turn.label);
}

async function main() {
  assert.equal(process.platform, 'win32');
  await fs.mkdir(output);
  fixtureParent = await fs.realpath(os.tmpdir());
  fixture = await fs.mkdtemp(path.join(fixtureParent, 'scodex-recent-ui-'));
  const profile = path.join(fixture, 'profile');
  const settingsRoot = path.join(fixture, 'scodex');
  const projects = [first, second].map(turn => ({ id: turn.projectId, name: turn.label, path: path.join(fixture, turn.projectId) }));
  await Promise.all([profile, settingsRoot, ...projects.map(project => project.path)].map(directory => fs.mkdir(directory)));
  await fs.writeFile(path.join(settingsRoot, 'codex-settings.json'), json({ sandboxMode: 'workspace-write', approvalPolicy: 'never', networkAccess: false, workspaceDependencies: false }));
  await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: projects[0].path, activeProjectId: first.projectId, projects,
    preferences: { contextAccess: 'full', browserPanelOpen: false, closeConfirmation: 'never', trayEnabled: false, notifyOnComplete: false, notifyOnIssues: false, notifyOnQuestions: false, numberShortcutMode: 'tabs' } }));
  const now = new Date().toISOString();
  const chat = (id, projectId, title) => ({ id, projectId, title, mode: 'answer', messages: [], createdAt: now, updatedAt: now });
  const ordinary = 'recent-ordinary';
  await fs.writeFile(path.join(profile, 'conversations.json'), json({ version: 2, activeId: first.id,
    conversations: [chat(first.id, first.projectId, '甲任务'), chat(second.id, second.projectId, '乙任务'), chat(ordinary, '', '普通对话')] }));
  server = http.createServer((req, res) => model(req, res).catch(error => { modelError ??= error; res.writeHead(500); res.end(); }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  await check('实际 EXE 默认显示当前项目和普通对话，数字快捷键仍可选中聊天', async () => {
    await launch(profile, settingsRoot);
    const connection = { name: '最近任务验收', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'fixture-recent', models: ['fixture-recent'], apiKey: 'fixture-only', toolProtocol: 'native', retryLimit: 0 };
    await evaluate(`window.scodex.saveModelConnection(${json(connection)})`);
    const origin = await evaluate('performance.timeOrigin');
    await page.command('Page.reload');
    await wait(async () => await evaluate('performance.timeOrigin') !== origin && await visible(homeInput), 'Reload model config');
    await recent();
    await expectRows([first.id, ordinary]);
    await expectStatus(ordinary, '未发送');
    for (const type of ['keyDown', 'keyUp']) {
      await page.command('Input.dispatchKeyEvent', { type, key: '1', code: 'Digit1', modifiers: 1, windowsVirtualKeyCode: 49, nativeVirtualKeyCode: 49 });
    }
    await wait(() => visible(homeInput), 'Alt+1 returns to the selected chat');
    await expectChat(first);
  });
  await check('最近页筛选区与会话列表对齐，卡片保持紧凑', async () => {
    await recent();
    await expectRows([first.id, ordinary]);
    const geometry = await evaluate(`(() => {
      const toolbar = document.querySelector(".recent-toolbar")
        || (${workflowGuides} && document.querySelector(".recent-task-controls"));
      const list = document.querySelector(".recent-view .history-list");
      const card = list?.querySelector(".history-card");
      if (!toolbar || !list || !card) return null;
      const toolbarRect = toolbar.getBoundingClientRect();
      const listRect = list.getBoundingClientRect();
      return {
        toolbarLeft: toolbarRect.left,
        toolbarWidth: toolbarRect.width,
        listLeft: listRect.left,
        listWidth: listRect.width,
        cardHeight: card.getBoundingClientRect().height,
      };
    })()`);
    assert.ok(geometry, 'Recent toolbar and conversation rows are visible');
    assert.ok(Math.abs(geometry.toolbarLeft - geometry.listLeft) <= 1, 'Toolbar and list share a left edge');
    assert.ok(Math.abs(geometry.toolbarWidth - geometry.listWidth) <= 1, 'Toolbar and list share a width');
    assert.ok(geometry.cardHeight <= 120, `Recent card is compact at ${geometry.cardHeight}px`);
    return { viewport: [1440, 900], toolbarWidth: Math.round(geometry.toolbarWidth), cardHeight: Math.round(geometry.cardHeight) };
  });
  await check('帮助菜单的四段工作指南可在窄视口用键盘展开', async () => {
    await viewport(1080, 720);
    await click('.app-menu-bar button[data-app-menu-id="help"]');
    await click('.app-menu-popover button[role="menuitem"]:first-child');
    await wait(() => visible('dialog.workbench-help-dialog[open]'), 'Help guide opened');
    const guide = 'dialog.workbench-help-dialog .workbench-help-guide';
    const headings = await evaluate(`[...document.querySelectorAll(${json(guide + ' summary')})].map(item => item.textContent)`);
    assert.deepEqual(headings.slice(0, 4), ['创建任务', '管理任务', '推进对话', '检查和交付结果']);
    const phrases = ['添加文件', '任务状态', '聊天摘要', '全部文件'];
    for (let index = 0; index < phrases.length; index++) {
      const disclosure = guide + ' details:nth-child(' + (index + 1) + ')';
      if (index > 0) {
        await evaluate(`document.querySelector(${json(disclosure + ' summary')}).focus()`);
        for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', {
          type, key: 'Enter', code: 'Enter', text: type === 'keyDown' ? '\r' : '', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
        });
        await wait(() => visible(disclosure + '[open] ol'), 'Guide section opened');
      }
      assert.ok((await text(disclosure + '[open] ol')).includes(phrases[index]));
    }
    assert.equal(await evaluate(`document.querySelector('dialog.workbench-help-dialog').getBoundingClientRect().width <= innerWidth`), true);
    await click('dialog.workbench-help-dialog header button');
    await wait(async () => !(await visible('dialog.workbench-help-dialog')), 'Help guide closed');
    await viewport(1440, 900);
  });
  if (workflowGuides) await check('创建任务不显示提示条，场景选择和添加上下文仍可用', async () => {
    await click(`${recentRow(first.id)} .history-open`);
    await expectChat(first);
    await wait(() => visible(homeInput), 'Selected conversation composer');
    await viewport(870, 720);
    assert.equal(await evaluate(`document.querySelectorAll(${json(hint)}).length`), 0);
    assert.equal(await evaluate(`[...document.querySelectorAll('.workspace-home-scenes button')].some(button => {
      if (button.textContent.trim() !== '日常办公') return false;
      button.click(); return true;
    })`), true);
    await wait(() => evaluate(`document.querySelector(${json(homeInput)}).value.includes('.docx')`), 'Office scene fills the composer');
    assert.ok((await evaluate(`document.querySelector(${json(homeInput)}).value`)).includes('.docx'));
    await evaluate(`document.querySelector(${json(homeInput)}).select()`);
    await page.command('Input.insertText', { text: '请整理附件中的样本行。' });
    assert.equal(await evaluate(`document.querySelector(${json(homeInput)}).value`), '请整理附件中的样本行。');
    const filename = 'guide-context.csv';
    const source = path.join(projects[0].path, filename);
    const contents = 'name,count\nfixture,2\n';
    await fs.writeFile(source, contents, { flag: 'wx' });
    const input = '[aria-label="选择聊天附件"]';
    const tree = await page.command('DOM.getDocument');
    const { nodeId } = await page.command('DOM.querySelector', { nodeId: tree.root.nodeId, selector: input });
    await page.command('DOM.setFileInputFiles', { nodeId, files: [source] });
    const disclosure = '[aria-label="待发送附件"]';
    await wait(async () => (await text(disclosure)).includes(filename), 'CSV is in the draft');
    await click(`[aria-label="移除附件 ${filename}"]`);
    await wait(async () => !await visible(disclosure), 'CSV removed from draft');
    assert.equal(await fs.readFile(source, 'utf8'), contents);
    await evaluate(`document.querySelector(${json(homeInput)}).select()`);
    await page.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
    await page.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
    await wait(() => evaluate(`document.querySelector(${json(homeInput)}).value === ''`), 'Guide fixture draft cleared');
    await viewport(1440, 900);
    return { layoutWidth: 870, contextAttachedAndRemoved: filename };
  });
  await check('两个项目同时运行，列表按项目和状态筛选并显示待发送数量', async () => {
    await submit(first.prompt);
    await waitHold(first);
    await wait(async () => (await text('.task-chat-view .user-message')).includes(first.prompt), 'First message is visible in the conversation');
    assert.equal(await evaluate(`document.querySelector(${json(hint)})?.innerText ?? null`), null,
      'Sending a message must not show the conversation guide');
    await submit(queue.prompt, '加入待发送队列');
    await click('[aria-label="暂停发送队列"]');
    await recent();
    await filter(0, 'all');
    await expectRows([first.id, second.id, ordinary]);
    await click(`${recentRow(second.id)} .history-open`);
    await expectChat(second);
    await submit(second.prompt);
    await waitHold(second);
    await recent();
    await filter(1, 'running');
    await expectRows([first.id, second.id]);
    for (const turn of [first, second]) {
      await expectStatus(turn.id, '运行中');
      assert.equal(await text(`${recentRow(turn.id)} .recent-task-owner`), turn.label);
    }
    assert.match(await text(`${recentRow(first.id)} .history-meta`), /待发送 1 条/);
    await click(batchToggle);
    assert.ok(await disabled(taskCheckbox(first.id)));
    assert.ok(await disabled(taskCheckbox(second.id)));
    await filter(1, 'all');
    await expectRows([first.id, second.id, ordinary]);
    await click(taskCheckbox(ordinary));
    assert.equal(await text(batchCount), '已选 1 个');
    assert.ok(await disabled(batchApply));
    await click(batchToggle);
    await filter(1, 'running');
    await filter(0, 'current');
    await expectRows([second.id]);
    await filter(0, 'all');
    await expectRows([first.id, second.id]);
  });
  await check('暂停队列、等待回复和未读随真实任务状态更新', async () => {
    release(first);
    if (workflowGuides) {
      await openGuide('管理任务', '任务状态');
      await click(attentionShortcut);
      assert.equal(await evaluate(`document.querySelector(${json(attentionShortcut)}).getAttribute('aria-pressed')`), 'true');
      await expectRows([first.id]);
      await skipGuide('管理任务', '.recent-task-filter select');
    } else await filter(1, 'attention');
    await expectRows([first.id]);
    await expectStatus(first.id, '队列已暂停');
    await click(batchToggle);
    assert.ok(await disabled(taskCheckbox(first.id)));
    assert.ok(await disabled(batchAll));
    await click(batchToggle);
    assert.equal(toolCounts.get(first), 2);
    release(second);
    await expectRows([first.id, second.id]);
    await expectStatus(second.id, '等待回复');
    await filter(1, 'unread');
    await expectRows([first.id]);
    await filter(1, 'attention');
    await click(`${recentRow(second.id)} .history-open`);
    await expectChat(second);
    await click('.input-question-choice input[type="radio"]');
    await click('.input-question button[type="submit"]');
    await recent();
    await filter(1, 'replied');
    await expectRows([second.id]);
    await expectStatus(second.id, '已回复');
    assert.equal(toolCounts.get(second), 3);
  });
  await check('列表直达各项目的实际产物，780 × 720 视口可返回列表', async () => {
    for (const [turn, project, other] of [[first, projects[0], second], [second, projects[1], first]]) {
      assert.equal(await fs.readFile(path.join(project.path, turn.file), 'utf8'), turn.text);
      await assert.rejects(fs.access(path.join(project.path, other.file)), { code: 'ENOENT' });
    }
    await previewResult(second);
    await recent();
    await filter(1, 'attention');
    assert.ok(await visible('.browser-pane:not([hidden])'), 'Results are still open in the wide layout');
    await viewport(780, 720);
    await wait(async () => await visible('.recent-view') && !await visible('.browser-pane:not([hidden])'), 'Recent list visible after narrowing the window');
    await previewResult(first);
    await recent({ pointer: true });
    await expectRows([first.id]);
    assert.ok(await evaluate(`(() => {
      const controls = [...document.querySelectorAll('.recent-task-controls select, .recent-task-controls button')];
      return controls.length === ${workflowGuides ? 5 : 4} && controls.every(element => {
        const box = element.getBoundingClientRect();
        return box.width > 0 && box.left >= 0 && box.right <= innerWidth + 1 && box.top >= 0 && box.bottom <= innerHeight;
      });
    })()`));
    return { viewport: [780, 720], files: [first.file, second.file] };
  });
  await check('回到原对话时提示栏已移除，顶栏结果与队列可用', async () => {
    await click(`${recentRow(first.id)} .history-open`);
    await expectChat(first);
    await wait(() => visible(homeInput), 'Reopened conversation composer');
    assert.equal(await evaluate(`document.querySelector(${json(hint)})?.innerText ?? null`), null);
    await wait(async () => !await visible('.task-results'), 'Results initially hidden');
    await click('.task-topbar button[aria-label="查看任务结果"]');
    await click('.task-results [aria-label="结果视图"] > button:first-child');
    await expectResultPreview(first);
    await click('.browser-pane button[aria-label="收起标签工作台"]');
    if (workflowGuides) {
      const summary = 'button[aria-label="聊天摘要"]';
      await click(summary);
      await wait(() => visible('.chat-summary-panel'), 'Top-bar chat summary');
      await click(summary);
      await wait(async () => !await visible('.chat-summary-panel'), 'Top-bar chat summary closed');
    }
    await click('[aria-label="继续发送队列"]');
    await waitHold(queue);
    await recent();
    await filter(1, 'running');
    await expectRows([first.id]);
    release(queue);
    await filter(1, 'replied');
    await expectRows([first.id, second.id]);
    const record = await wait(async () => {
      const stored = JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8'));
      const chat = stored.conversations.find(item => item.id === first.id);
      return chat?.messages.at(-1)?.content === queue.reply && !chat.queuedMessages?.length && chat;
    }, 'Completed queue persisted in the first project');
    assert.equal(record.projectId, first.projectId);
    assert.equal(record.unreadResult, false);
  });
  const historyPath = path.join(profile, 'conversations.json');
  const readHistory = async () => JSON.parse(await fs.readFile(historyPath, 'utf8'));
  const chatIds = [first.id, second.id];
  const restart = async program => {
    await evaluate('window.scodex.quitApp()');
    await wait(() => exited(), 'Graceful exit before relaunch');
    assert.equal(child.exitCode, 0);
    socket.close();
    await launch(profile, settingsRoot, program);
    await recent();
    await filter(0, 'all');
  };
  let originalTasks;
  await check('窄窗键盘勾选与筛选联动，批量归档仅提交当前可见的两条项目任务', async () => {
    await click(batchToggle, { pointer: true });
    const checkbox = taskCheckbox(first.id);
    await evaluate(`document.querySelector(${json(checkbox)}).focus()`);
    for (const type of ['keyDown', 'keyUp']) {
      await page.command('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', text: type === 'keyDown' ? ' ' : '', windowsVirtualKeyCode: 32 });
    }
    await wait(async () => (await text(batchCount)) === '已选 1 个', 'Keyboard-selected one task');
    const search = '.recent-search input';
    await evaluate(`document.querySelector(${json(search)}).focus()`);
    await page.command('Input.insertText', { text: '乙任务' });
    await expectRows([second.id]);
    assert.equal(await text(batchCount), '已选 0 个');
    assert.ok(await disabled(batchApply));
    await click('.recent-search button');
    await expectRows(chatIds);
    await click(batchAll, { pointer: true });
    await wait(async () => (await text(batchCount)) === '已选 2 个', 'Selected both eligible visible rows');
    originalTasks = (await readHistory()).conversations.filter(chat => chatIds.includes(chat.id));
    const backupHistory = path.join(profile, 'history-before-blocked-save.json');
    await fs.rename(historyPath, backupHistory);
    try {
      await fs.mkdir(historyPath);
      await click(batchApply);
      await wait(async () => /EPERM|EISDIR|ENOTEMPTY|EEXIST|EBUSY/i.test(await text('.toast')) && !await disabled(batchApply), 'Failed persistence is reported and can be retried');
      await expectRows(chatIds);
      assert.equal(await text(batchCount), '已选 2 个');
    } finally {
      try { await fs.rmdir(historyPath); } finally { await fs.rename(backupHistory, historyPath); }
    }
    await click(batchApply, { pointer: true });
    await expectRows([]);
    const stored = await readHistory();
    assert.equal(stored.activeId, ordinary);
    assert.deepEqual(stored.conversations.filter(chat => chat.archivedAt).map(chat => chat.id).sort(), chatIds.sort());
    assert.equal(stored.conversations.find(chat => chat.id === ordinary).archivedAt, null);
    return { viewport: [780, 720], selected: chatIds, blockedSaveRetainedSelection: true };
  });
  await check('批量归档和恢复跨重启持久化，两个项目的对话与产物保留', async () => {
    await restart();
    await expectRows([ordinary]);
    await click(archiveToggle);
    await expectRows(chatIds);
    await click(batchToggle);
    await click(batchAll);
    await click(batchApply);
    await expectRows([]);
    assert.deepEqual((await readHistory()).conversations.filter(chat => chat.archivedAt), []);
    await restart();
    await expectRows([...chatIds, ordinary]);
    const restored = (await readHistory()).conversations.filter(chat => chatIds.includes(chat.id));
    assert.deepEqual(restored, originalTasks);
    for (const [index, turn] of [first, second].entries()) {
      assert.equal(await fs.readFile(path.join(projects[index].path, turn.file), 'utf8'), turn.text);
    }
    return { relaunches: 2, restored: chatIds, projectMessagesAndFilesPreserved: true };
  });
  if (workflowGuides) await check('重启后保留管理任务提示的跳过状态，会话中无提示栏', async () => {
    const saved = JSON.parse(await fs.readFile(path.join(profile, 'settings.json'), 'utf8'));
    assert.deepEqual(saved.preferences.dismissedWorkflowGuides, ['manage']);
    assert.equal(await visible(hint), false);
    await click(`${recentRow(ordinary)} .history-open`);
    await wait(() => visible(homeInput), 'Empty task reopened');
    assert.equal(await visible(hint), false);
    await recent();
    await click(`${recentRow(first.id)} .history-open`);
    await expectChat(first);
    assert.equal(await visible(hint), false);
    await click('.app-menu-bar button[data-app-menu-id="help"]');
    await click('.app-menu-popover button[role="menuitem"]:first-child');
    await wait(() => visible(guideDialog + '[open]'), 'Help remains accessible after skip');
    await click(guideDialog + ' header button');
    await wait(async () => !await visible(guideDialog), 'Help closed');
    return { dismissed: saved.preferences.dismissedWorkflowGuides, relaunched: true };
  });
  if (rollbackExecutable) await check('退回上一候选仍可读取同一份测试会话及交付', async () => {
    const before = await readHistory();
    await restart(path.resolve(rollbackExecutable));
    await expectRows([...chatIds, ordinary]);
    await click(`${recentRow(first.id)} .history-open`);
    await expectChat(first);
    const after = await readHistory();
    for (const turn of [first, second]) {
      assert.deepEqual(after.conversations.find(chat => chat.id === turn.id)?.messages,
        before.conversations.find(chat => chat.id === turn.id)?.messages);
    }
    assert.equal(await fs.readFile(path.join(projects[0].path, first.file), 'utf8'), first.text);
    await restart();
    await expectRows([...chatIds, ordinary]);
    assert.equal(await visible(hint), false);
    return { priorCandidateReadCurrentProfile: true, forwardRelaunch: true };
  });
  report.status = 'passed';
}

main().catch(async error => {
  report.status = 'failed';
  report.stage = stage;
  report.error = error.stack;
  if (modelError) report.modelError = modelError.message;
  if (page) report.renderer = await evaluate('({ toast:document.querySelector(".toast")?.textContent, recent:document.querySelector(".recent-view")?.innerText.slice(0,500), question:!!document.querySelector(".input-question"), panel:document.querySelector(".task-results")?.innerText.slice(0,300), width:innerWidth })').catch(() => null);
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  if (!exited()) {
    try {
      if (page) await evaluate('window.scodex.quitApp()');
      await wait(() => exited(), 'Workbench exit', 6_000);
    } catch {
      if (!exited()) child.kill();
      await wait(() => exited(), 'Isolated test process exit', 10_000);
    }
  }
  report.processExited = exited();
  socket?.close();
  if (server?.listening) {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
  if (fixture && report.processExited) {
    const absolute = await fs.realpath(fixture);
    assert.equal(absolute, fixture);
    assert.equal(path.dirname(absolute), fixtureParent);
    assert.ok(path.basename(absolute).startsWith('scodex-recent-ui-'));
    try {
      await fs.rm(absolute, { recursive: true, force: true });
      await assert.rejects(fs.access(absolute), { code: 'ENOENT' });
      report.fixtureRemoved = true;
    } catch (error) {
      report.cleanupError = error.message;
      report.cleanupPath = absolute;
      report.status = 'failed';
      process.exitCode = 1;
    }
  }
  await fs.writeFile(path.join(output, 'recent-tasks-ui.json'), json(report, null, 2) + '\n', { flag: 'wx' });
}).catch(error => { console.error(error); process.exitCode = 1; });
