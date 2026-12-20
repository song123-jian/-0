const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const source = process.env.SCODEX_DRAFT_SOURCE === '1';
const executable = path.resolve(process.env.SCODEX_DRAFT_EXE || (source ? require('electron') : path.join(__dirname, '../../App/Scodex\u5de5\u4f5c\u53f0.exe')));
const evidence = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'scodex-chat-draft-evidence-' + randomUUID()));
const json = JSON.stringify;
const input = '[aria-label="\u8f93\u5165\u5de5\u4f5c\u5185\u5bb9"]';
const fresh = '.reference-new-chat';
const projectChip = '.draft-project-trigger', locationChip = '.draft-scope-anchor:first-child button';
const projectMenu = '#draft-project-picker', locationMenu = '#draft-location-picker';
const send = '[aria-label="发送消息"]';
const digest = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');

async function main() {
  await fs.mkdir(evidence);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-chat-draft-ui-'));
  const home = path.join(temp, 'scodex'), profile = path.join(temp, 'profile');
  const alpha = path.join(temp, 'alpha'), beta = path.join(temp, 'beta'), gamma = path.join(temp, 'gamma');
  const ordinary = path.join(home, 'workbench', 'workspace');
  const now = new Date().toISOString();
  const historyPath = path.join(profile, 'conversations.json');
  const report = { status: 'running', executable, checks: [] };
  let child, socket, client, server, fixtureError;
  const requests = new Map(), reads = new Map();
  const check = label => { report.checks.push(label); console.log('PASS ' + label); };
  const click = selector => wait(() => client.evaluate(`(() => {
    const node = document.querySelector(${json(selector)});
    if (!node || node.disabled) return false;
    node.click(); return true;
  })()`), 'click ' + selector, 8000);
  const counts = () => client.evaluate(`(() => ({
    project: document.querySelectorAll('#sidebar-project-alpha [data-project-chat-id]').length,
    recent: document.querySelectorAll('.recent-list:not(.project-list) .recent-item').length
  }))()`);
  const saved = async () => JSON.parse(await fs.readFile(historyPath, 'utf8'));
  const state = () => client.evaluate('window.scodex.getAppState().then(s => ({workspaceRoot:s.workspaceRoot,activeProjectId:s.activeProjectId,projects:s.projects,policy:s.permissionPolicy}))');
  const value = selector => client.evaluate(`document.querySelector(${json(selector)})?.value`);
  const text = selector => client.evaluate(`document.querySelector(${json(selector)})?.textContent.trim()`);
  const fill = (selector, value) => client.evaluate(`(() => {
    const node = document.querySelector(${json(selector)}); if (!node) throw Error('Missing field'); node.focus();
    Object.getOwnPropertyDescriptor(node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set.call(node, ${json(value)});
    node.dispatchEvent(new Event('input', { bubbles:true }));
  })()`);
  const button = (selector, label) => wait(() => client.evaluate(`(() => {
    const row = [...document.querySelectorAll(${json(selector)})].find(node => node.textContent.trim() === ${json(label)});
    if (!row || row.disabled) return false; row.click(); return true;
  })()`), 'button ' + label);
  const visible = selector => wait(() => client.evaluate(`Boolean(document.querySelector(${json(selector)})?.getClientRects().length)`), 'visible ' + selector);
  const key = async (name, code, vk, modifiers = 0) => {
    const event = { key: name, code, modifiers, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
    await client.command('Input.dispatchKeyEvent', { ...event, type: 'keyDown' });
    await client.command('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
  };
  const viewport = (width, height) => client.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const hover = async (selector) => {
    const point = await client.evaluate(`(() => {
      const node = document.querySelector(${json(selector)}); if (!node) throw Error('Missing hover target');
      const {x, y, width, height} = node.getBoundingClientRect(); return {x:x+width/2,y:y+height/2};
    })()`);
    await client.command('Input.dispatchMouseEvent', { ...point, type: 'mouseMoved' });
    return point;
  };
  const screenshot = async file => {
    const png = await client.command('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.join(evidence, file), Buffer.from(png.data, 'base64'), { flag: 'wx' });
  };
  const queryResult = id => wait(async () => {
    if (fixtureError) throw fixtureError;
    const lib = await saved();
    return lib.conversations.find(chat => chat.id === lib.activeId && chat.messages.some(m => m.role === 'assistant' && m.content.includes('DONE_' + id) && !m.pending && !m.error));
  }, 'Saved model response ' + id, 20000);

  function respond(res, delta, reason) {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    res.end(`data: ${json({ choices: [{ index: 0, delta }] })}\n\ndata: ${json({ choices: [{ index: 0, delta: {}, finish_reason: reason }] })}\n\ndata: [DONE]\n\n`);
  }

  async function launch() {
    const port = await freePort();
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/(?:^CODEX_|^SCODEX_|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|ACCESS_KEY|PRIVATE_KEY)/i.test(key)));
    child = spawn(executable, [...(source ? [path.join(__dirname, '..')] : []), '--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--disable-gpu'], {
      cwd: path.dirname(executable), env: { ...env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(temp, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(temp, 'rules') },
      windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = ''; child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2300); });
    const target = await wait(async () => {
      if (child.exitCode !== null) throw Error('App exited: ' + stderr);
      return (await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json()))
        .find(item => item.type === 'page' && item.url.startsWith(source ? 'http://127.0.0.1:4178' : 'file:'));
    }, 'Desktop renderer', 30000);
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
    client = connect(socket);
    await wait(() => client.evaluate(`Boolean(window.scodex && document.querySelector(${json(input)}) && !document.querySelector(${json(fresh)}).disabled)`), 'History ready');
    await client.command('Emulation.setFocusEmulationEnabled', { enabled: true });
  }

  async function quit() {
    if (!child) return;
    if (client && child.exitCode === null) await client.evaluate('window.scodex.quitApp()').catch(() => {});
    await wait(() => child.exitCode !== null, 'Test instance exited', 15000);
    assert.equal(child.exitCode, 0, 'Desktop exited normally');
    socket?.close(); client = socket = child = null;
  }

  try {
    for (const dir of [alpha, beta, gamma, home, profile, path.join(temp, 'reference'), path.join(temp, 'rules')]) await fs.mkdir(dir);
    await fs.writeFile(path.join(home, 'codex-settings.json'), json({ workspaceDependencies: false }), { flag: 'wx' });
    await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: alpha,
      projects: [{ id: 'alpha', name: 'Alpha', path: alpha }, { id: 'beta', name: 'Beta', path: beta }], activeProjectId: 'alpha',
      preferences: { browserPanelOpen: false, railCollapsed: false, trayEnabled: false, contextAccess: 'manual', closeConfirmation: 'never' } }), { flag: 'wx' });
    await fs.writeFile(historyPath, json({ version: 2, activeId: 'seed-chat', conversations: [{ id: 'seed-chat', projectId: 'alpha',
      title: 'Seed chat', mode: 'answer', createdAt: now, updatedAt: now, messages: [{ id: 'seed-message', role: 'user', content: 'Seed message' }] }] }), { flag: 'wx' });
    await launch();
    report.version = await client.evaluate('window.scodex.getAppState().then(s => s.version)');
    report.executableSha256 = await digest(executable);
    if (source) report.rendererSha256 = await digest(path.join(__dirname, '..', 'dist', 'index.html'));
    else report.asarSha256 = await digest(path.join(path.dirname(executable), 'resources', 'app.asar'));
    const before = await counts();
    assert.deepEqual(before, { project: 1, recent: 1 });
    await click(fresh);
    await wait(() => client.evaluate('!document.querySelector(".message-list")'), 'Unsent chat visible');
    const after = await counts();
    // Allow the normal desktop autosave to run before checking the underlying store.
    await new Promise(resolve => setTimeout(resolve, 500));
    report.newChat = { before, after, storedIds: (await saved()).conversations.map(chat => chat.id) };
    assert.deepEqual(after, before, 'Clicking New Chat must not add an unsent row to Project or Recent');
    assert.deepEqual(report.newChat.storedIds, ['seed-chat']);
    check('Opening New Chat leaves both sidebars and the history file unchanged');

    assert.equal(report.version, process.env.SCODEX_DRAFT_VERSION || (source ? require('../package.json').version : '1.3.116'));
    await viewport(1280, 927);
    assert.equal(await text('.draft-home h1'), '我们应该在Alpha中做些什么？');
    assert.equal(await client.evaluate(`document.querySelector(${json(input)}).placeholder`), '输入消息');
    assert.ok(await client.evaluate(`document.querySelector(${json(send)}).disabled`));
    await fill(input, 'still composing');
    await click(locationChip); await visible(locationMenu);
    assert.equal(await text(`${locationMenu} button[aria-current=true]`), '此计算机');
    assert.equal(await client.evaluate(`document.activeElement.getAttribute('aria-label')`), '工作位置');
    await fill(`${locationMenu} input`, 'not-local');
    assert.equal(await client.evaluate(`document.querySelectorAll('${locationMenu} button').length`), 0);
    await key('Escape', 'Escape', 27);
    assert.equal(await client.evaluate(`document.activeElement.textContent.trim()`), '此计算机');
    await click(locationChip); await visible(locationMenu); await screenshot('work-location.png');
    await key('Escape', 'Escape', 27);
    await click(projectChip); await visible(projectMenu);
    assert.equal(await text(`${projectMenu} button[aria-current=true]`), 'Alpha');
    await screenshot('project-picker.png');
    await fill(`${projectMenu} input`, 'beta');
    assert.equal(await text(`${projectMenu} .draft-project-results button`), 'Beta');
    await key('ArrowDown', 'ArrowDown', 40);
    assert.equal(await client.evaluate(`document.activeElement.textContent.trim()`), 'Beta');
    await key('Enter', 'Enter', 13);
    await wait(() => client.evaluate('document.querySelector(".draft-project-trigger")?.textContent === "Beta"'), 'Keyboard project selection');
    assert.equal(await value(input), 'still composing');
    assert.equal((await state()).activeProjectId, 'alpha');
    assert.deepEqual(await counts(), before);
    const tooltip = async (selector, label) => {
      await wait(() => client.evaluate(`Number(getComputedStyle(document.querySelector(${json(selector)})).opacity) === 1`), 'Visible tooltip ' + label);
      assert.equal(await text(selector), label);
    };
    await hover(`${projectChip} span`);
    await tooltip('.draft-project-tooltip', '更改此聊天的项目');
    await screenshot('change-project-tooltip.png');
    check('Work location is local-only; project search and keyboard selection retain the draft and workspace');

    await fill(input, 'Beta 草稿');
    await click(projectChip); await button(`${projectMenu} button`, 'Alpha');
    assert.equal(await value(input), 'still composing');
    await click(projectChip); await button(`${projectMenu} button`, 'Beta');
    assert.equal(await value(input), 'Beta 草稿');
    await fill(input, 'still composing');
    check('Switching between existing projects restores each project draft');

    const clearPoint = await hover('.draft-clear-project');
    await tooltip('.draft-clear-tooltip', '不在项目中工作');
    await screenshot('clear-project-tooltip.png');
    await client.command('Input.dispatchMouseEvent', { ...clearPoint, type: 'mousePressed', button: 'left', clickCount: 1 });
    await client.command('Input.dispatchMouseEvent', { ...clearPoint, type: 'mouseReleased', button: 'left', clickCount: 1 });
    await visible(projectMenu);
    assert.equal(await text(projectChip), '选择项目');
    assert.equal(await text('.draft-home h1'), '我们要构建什么？');
    assert.ok(!(await text(projectMenu)).includes('不在项目中工作'));
    assert.equal(await value(input), 'still composing');
    assert.deepEqual((await state()).projects.map(p => p.id), ['alpha', 'beta']);
    assert.deepEqual(await counts(), before);
    await screenshot('projectless-picker.png');
    await viewport(1064, 680);
    await wait(() => client.evaluate('innerWidth === 1064 && innerHeight === 680'), 'Narrow viewport applied');
    const layout = await client.evaluate(`(() => {
      const p=document.querySelector('${projectMenu}').getBoundingClientRect(), b=document.querySelector('.composer-box').getBoundingClientRect();
      return {width:innerWidth,height:innerHeight,picker:p.toJSON(),composer:b.toJSON(),fits:p.left>=0 && p.top>=0 && p.right<=innerWidth && b.bottom<=innerHeight && p.bottom<=b.top};
    })()`);
    report.layout = layout;
    if (!layout.fits) await screenshot('narrow-layout-failure.png');
    assert.ok(layout.fits, json(layout));
    await key('Escape', 'Escape', 27);
    assert.equal(await client.evaluate('document.activeElement.className'), 'draft-scope-chip draft-project-trigger');
    await click(projectChip); await button(`${projectMenu} button`, 'Alpha');
    await click(projectChip); await button(`${projectMenu} button`, '不在项目中工作');
    await visible(projectMenu);
    assert.equal(await text(projectChip), '选择项目');
    check('Both clear actions detach the draft only, keep the picker open and work in a narrow window');

    await viewport(1280, 927);
    await button(`${projectMenu} button`, '新建项目'); await visible('dialog.project-create-dialog[open]');
    assert.equal(await text('#project-editor-title'), '创建项目');
    assert.equal(await text('#project-source-label'), '源文件夹');
    assert.equal(await text('.project-source-add'), '添加');
    assert.equal(await client.evaluate(`document.activeElement.getAttribute('aria-label')`), '项目名称');
    await screenshot('create-project.png');
    await button('.project-editor-actions button', '取消');
    assert.equal((await state()).projects.length, 2);
    assert.equal(await value(input), 'still composing');
    await click(projectChip); await button(`${projectMenu} button`, '新建项目');
    await fill('[aria-label="项目名称"]', 'Gamma');
    await click('.project-source-location > button');
    await button('.project-source-options button', '输入文件夹路径');
    await fill('[aria-label="项目文件夹"]', path.join(temp, 'missing'));
    await button('.project-editor-actions button', '创建项目'); await visible('.project-create-error');
    assert.equal((await state()).projects.length, 2);
    await fill('[aria-label="项目文件夹"]', gamma);
    await button('.project-editor-actions button', '创建项目');
    await wait(() => client.evaluate('document.querySelector(".draft-project-trigger")?.textContent === "Gamma"'), 'Created project selected in draft');
    assert.equal((await state()).activeProjectId, 'alpha');
    assert.equal(await value(input), 'still composing');
    assert.deepEqual((await saved()).conversations.map(chat => chat.id), ['seed-chat']);
    check('Create Project modal validates source paths, supports cancellation and binds the created project without creating a chat');

    const registered = (await state()).projects;
    await click(projectChip); await button(`${projectMenu} button`, '新建项目');
    await fill('[aria-label="项目名称"]', 'Duplicate Gamma');
    await click('.project-source-location > button');
    await button('.project-source-options button', '输入文件夹路径');
    await fill('[aria-label="项目文件夹"]', gamma);
    await button('.project-editor-actions button', '创建项目');
    await wait(() => client.evaluate('!document.querySelector("dialog.project-create-dialog[open]")'), 'Existing project selected');
    assert.deepEqual((await state()).projects, registered);
    assert.equal(await text(projectChip), 'Gamma');
    assert.equal(await value(input), 'still composing');
    check('Registering an existing folder retains the same project and draft');

    await click('[aria-label="新建对话"]');
    assert.equal(await text(projectChip), '选择项目');
    await key('n', 'KeyN', 78, 2); await visible(projectChip);
    for (const filePath of ['/alpha/beta', 'E:\\项目\\材料.docx']) {
      await fill(input, filePath);
      assert.equal(await client.evaluate('Boolean(document.querySelector(".composer-command-list"))'), false);
      assert.equal(await value(input), filePath);
    }
    await client.command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4 });
    await client.command('Page.bringToFront');
    await fill(input, '/'); await visible('.composer-command-list');
    await client.evaluate(`window.__slashKeys = []; document.addEventListener('keydown', event => {
      const item = { key: event.key, code: event.keyCode, composing: event.isComposing, target: event.target.getAttribute('aria-label') };
      queueMicrotask(() => window.__slashKeys.push({ ...item, prevented: event.defaultPrevented }));
    }, true);`);
    await key('ArrowDown', 'ArrowDown', 40);
    try {
      await wait(async () => (await text('.composer-command-list [aria-selected=true] span')) === '/model', 'Arrow keys select the next slash command');
    } catch (error) {
      report.slashKeys = await client.evaluate('window.__slashKeys');
      throw error;
    }
    await key('Escape', 'Escape', 27);
    assert.equal(await client.evaluate('Boolean(document.querySelector(".composer-command-list"))'), false);
    await fill(input, '/plan'); await visible('.composer-command-list');
    await client.command('Input.imeSetComposition', { text: '中文', selectionStart: 2, selectionEnd: 2 });
    await wait(() => client.evaluate('!document.querySelector(".composer-command-list")'), 'Slash menu hides during IME composition');
    await client.command('Input.insertText', { text: '中文' });
    assert.match(await value(input), /中文/u);
    await fill(input, '/plan'); await visible('.composer-command-list');
    await key('Enter', 'Enter', 13); await visible('.composer-plan-status [aria-label="退出计划模式"]');
    assert.deepEqual((await saved()).conversations.map(chat => chat.id), ['seed-chat']);
    const unsent = '隔离草稿重开核对';
    await wait(async () => (await text('.history-save-state')) === '已保存到本机', 'Existing history autosave settles');
    await fill(input, unsent);
    assert.equal(await value(input), unsent);
    await quit();
    assert.equal((await saved()).composerDraft?.text, unsent);
    await launch();
    await visible('.composer-plan-status [aria-label="退出计划模式"]');
    assert.deepEqual((await saved()).conversations.map(chat => chat.id), ['seed-chat']);
    assert.equal(await value(input), unsent);
    assert.equal((await state()).activeProjectId, 'alpha');
    check('New Chat and local /plan preserve an unsent draft across restart without creating history');

    await click(fresh);
    await click(projectChip);
    await button(`${projectMenu} button`, 'Alpha');
    await wait(async () => (await text(projectChip)) === 'Alpha', 'Draft uses the active workspace');
    const addMenu = '[aria-label="添加工具和上下文"]';
    const openSketch = async () => {
      await click(addMenu); await button('.composer-menu-item .composer-item-copy > span', '绘图');
      await visible('[aria-label="草图画布"]');
    };
    await fill(input, '打开画板时保留此草稿');
    await openSketch(); await click('[aria-label="关闭绘图"]');
    await wait(() => client.evaluate(`document.activeElement === document.querySelector(${json(input)})`), 'Focus restored after closing drawing');
    assert.equal(await value(input), '打开画板时保留此草稿');
    await openSketch(); await click('[aria-label="批注颜色 #2878C7"]');
    await client.evaluate(`(() => {const e=document.querySelector('[aria-label="画笔粗细"]'); e.value='14'; e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    const addDrawing = '.browser-screenshot-editor .primary-button';
    assert.equal(await client.evaluate(`document.querySelector(${json(addDrawing)}).disabled`), true);
    const draw = async () => {
      const p = await hover('[aria-label="草图画布"]');
      await client.command('Input.dispatchMouseEvent', { ...p, type: 'mousePressed', button: 'left', clickCount: 1 });
      await client.command('Input.dispatchMouseEvent', { x: p.x + 25, y: p.y + 15, type: 'mouseMoved', button: 'left', buttons: 1 });
      await client.command('Input.dispatchMouseEvent', { x: p.x + 25, y: p.y + 15, type: 'mouseReleased', button: 'left', clickCount: 1 });
    };
    await draw(); await click('[aria-label="撤销上一笔"]');
    assert.equal(await client.evaluate(`document.querySelector(${json(addDrawing)}).disabled`), true);
    await draw(); await click(addDrawing);
    await wait(() => client.evaluate(`document.querySelector('img[alt="草图.png"]')?.src.startsWith('data:image/png;')`), 'Drawing attached as a PNG');
    const removeDrawing = '[aria-label="移除图片 草图.png"]';
    await click(projectChip); await button(`${projectMenu} button`, 'Beta');
    assert.equal(await client.evaluate(`Boolean(document.querySelector(${json(removeDrawing)}))`), false);
    await click(projectChip); await button(`${projectMenu} button`, 'Alpha');
    await visible(removeDrawing); await click(removeDrawing); await fill(input, '');
    check('Drawing cancel restores focus and content; PNG and undo work and the attachment belongs to its project');
    await click('[aria-label="添加工具和上下文"]');
    await click('button[title="附加 Scodex 工作台 · 当前窗口截图"]');
    const removeSnapshot = '.composer-image-preview-list button[aria-label^="移除图片 "]';
    await visible(removeSnapshot);
    assert.match(await client.evaluate(`document.querySelector(${json(removeSnapshot)}).getAttribute('aria-label')`), /Scodex/);
    await click(removeSnapshot);
    await click('[aria-label="添加工具和上下文"]');
    await fill('#composer-search', 'Seed message');
    await click('[aria-label="引用聊天片段 Seed chat"]');
    await visible('.composer-attachment-list');
    assert.equal(await text('.composer-attachment-list .chat-file-card strong'), 'Seed chat');
    assert.deepEqual((await saved()).conversations.map(chat => chat.id), ['seed-chat']);
    check('The workbench capture and citation of the previously active chat attach to this draft without creating history');

    await fs.mkdir(ordinary, { recursive: true });
    await fs.mkdir(path.join(beta, '.scodex'));
    await fs.writeFile(path.join(beta, '.scodex', 'codex-settings.json'), json({ sandboxMode:'danger-full-access', approvalPolicy:'never', networkAccess:true }), { flag:'wx' });
    for (const [directory, mark] of [[alpha, 'ALPHA_ONLY'], [beta, 'BETA_ONLY'], [ordinary, 'ORDINARY_ONLY']]) {
      await fs.writeFile(path.join(directory, 'scope.txt'), mark, { flag: 'wx' });
    }
    const attached = path.join(temp, 'first-attachment.txt');
    await fs.writeFile(attached, 'ATTACHMENT_ONLY', { flag:'wx' });
    server = http.createServer(async (req, res) => {
      try {
        let body = ''; for await (const part of req) body += part;
        const { messages, tools } = JSON.parse(body);
        const index = messages.findLastIndex(item => item.role === 'user');
        const content = json(messages[index]?.content);
        const id = /PROJECT_SCOPE|ORDINARY_SCOPE/.exec(content)?.[0];
        assert.ok(id, 'Unexpected prompt');
        const toolResult = messages.slice(index + 1).find(item => item.role === 'tool');
        if (!toolResult) {
          requests.set(id, (requests.get(id) || 0) + 1);
          assert.ok(tools?.some(tool => tool.function?.name === 'read_file'));
          return respond(res, { tool_calls: [{ index:0, id:'call_' + id, type:'function', function:{ name:'read_file', arguments:json({path:'scope.txt'}) } }] }, 'tool_calls');
        }
        reads.set(id, toolResult.content);
        respond(res, { content: 'DONE_' + id }, 'stop');
      } catch (error) { fixtureError = error; res.writeHead(500); res.end('Fixture error'); }
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    await client.evaluate(`window.scodex.saveModelConnection(${json({name:'draft fixture',baseUrl:`http://127.0.0.1:${server.address().port}/v1`,model:'fixture',models:['fixture'],toolProtocol:'native',apiKey:'fixture-only'})})`);
    const origin = await client.evaluate('performance.timeOrigin'); await client.command('Page.reload');
    await wait(() => client.evaluate(`performance.timeOrigin !== ${origin} && Boolean(document.querySelector(${json(fresh)}) && !document.querySelector(${json(fresh)}).disabled)`), 'Model settings loaded');

    await click(fresh);
    await wait(() => client.evaluate(`document.activeElement?.matches(${json(input)}) && Boolean(document.querySelector(${json(projectChip)}))`), 'New chat input focus before opening the project list');
    await click(projectChip);
    await button(`${projectMenu} button`, 'Beta');
    await wait(() => client.evaluate(`document.querySelector('[aria-label="更改权限"]').textContent === '完全访问'`), 'Selected project permission label');
    assert.equal((await state()).policy.sandboxMode, 'workspace-write');
    await fill(input, 'PROJECT_SCOPE: 请读取 scope.txt 并核对范围。');
    await client.evaluate(`(() => { const b=document.querySelector(${json(send)}); b.click(); b.click(); })()`);
    const projectChat = await queryResult('PROJECT_SCOPE');
    assert.equal(projectChat.projectId, 'beta');
    assert.match(reads.get('PROJECT_SCOPE'), /BETA_ONLY/);
    assert.equal(requests.get('PROJECT_SCOPE'), 1);
    assert.equal((await saved()).conversations.length, 2);
    assert.equal(await text(`[data-project-chat-id="${projectChat.id}"]`), projectChat.title);
    assert.equal(await text(`[data-chat-id="${projectChat.id}"]`), projectChat.title);
    check('Double click sends once; project chat appears in both lists and real file tools use the selected project');

    await click(fresh); await click('.draft-clear-project'); await key('Escape', 'Escape', 27);
    await fill(input, 'ORDINARY_SCOPE: 请读取 scope.txt 并核对范围。');
    await click(send);
    const ordinaryChat = await queryResult('ORDINARY_SCOPE');
    assert.ok(!ordinaryChat.projectId);
    assert.match(reads.get('ORDINARY_SCOPE'), /ORDINARY_ONLY/);
    assert.equal((await state()).workspaceRoot, ordinary);
    assert.equal(await client.evaluate(`document.querySelectorAll('[data-project-chat-id="${ordinaryChat.id}"]').length`), 0);
    check('Sending without a project uses the ordinary workspace and creates no project row');

    await click(fresh);
    const doc = await client.command('DOM.getDocument');
    const fileInput = await client.command('DOM.querySelector', { nodeId: doc.root.nodeId, selector:'[aria-label="选择聊天附件"]' });
    assert.ok(fileInput.nodeId);
    await client.command('DOM.setFileInputFiles', { nodeId:fileInput.nodeId, files:[attached] });
    await click(send);
    const attachmentChat = await wait(async () => {
      if (fixtureError) throw fixtureError;
      const lib = await saved();
      return lib.conversations.find(chat => chat.id === lib.activeId && chat.messages.some(message =>
        message.role === 'assistant' && !message.pending && !message.error &&
        message.content === '希望我用这些资料完成什么任务？'));
    }, 'Saved local attachment clarification');
    assert.equal(attachmentChat.messages[0].attachments[0].name, 'first-attachment.txt');
    assert.equal(attachmentChat.title, 'first-attachment.txt');
    assert.equal(requests.size, 2);
    assert.equal(attachmentChat.messages.filter(message => message.role === 'user').length, 1);
    const sentIds = [attachmentChat.id, ordinaryChat.id, projectChat.id, 'seed-chat'];
    await quit(); await launch();
    assert.deepEqual((await saved()).conversations.map(chat => chat.id), sentIds);
    check('Attachment-only first send saves one chat and clarifies locally; restart retains submitted and legacy chats');
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed'; report.error = error.stack; report.fixtureError = fixtureError?.message;
    if (client) report.renderer = await client.evaluate(`({notice:document.querySelector('.toast')?.innerText,focus:document.activeElement?.outerHTML.slice(0,250),composer:document.querySelector('.composer-area')?.innerText,transcript:document.querySelector('.message-list')?.innerText.slice(-1500)})`).catch(() => null);
    process.exitCode = 1; console.error(error);
  } finally {
    try { await quit(); report.processExited = true; } catch (error) { report.exitError = error.message; process.exitCode = 1; }
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    if (report.processExited && (await fs.realpath(temp)) === temp && path.dirname(temp) === await fs.realpath(os.tmpdir())) {
      try { await fs.rm(temp, { recursive: true, force: true }); report.fixtureRemoved = true; } catch (error) { report.cleanupError = error.message; }
    }
    await fs.writeFile(path.join(evidence, 'draft-ui.json'), json(report, null, 2) + '\n', { flag: 'wx' });
    console.log(json({ status: report.status, checks: report.checks.length, evidence }));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
