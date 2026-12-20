// Real Electron UI with a synthetic history; may be run against the formal entry.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');

const [target, outputArg, expected] = process.argv.slice(2);
if (!target || !outputArg || !expected) throw Error('Usage: node tests/chat-reference-parity-ui.cjs EXE OUTPUT_DIR VERSION');
const exe = path.resolve(target), output = path.resolve(outputArg), q = JSON.stringify;
const sourceCheck = process.env.SCODEX_PARITY_SOURCE === '1';
const fullInterface = process.env.SCODEX_PARITY_SCOPE === 'sidebar';
const now = new Date(new Date().setHours(18, 33, 0, 0)).toISOString();
const title = '聊天界面参考验收';
const userText = '请按参考图分别核对顶栏按钮、聊天气泡、图片排列、时间、复制操作和运行状态。窄窗口也应保留可读性。';
const opening = '先核对工具记录和失败状态。\n\n';
const longMessage = '这是一段用于检查长中文折叠和阅读位置的合成文本。'.repeat(100);
const middle = '已经核对参考页面。\n\n';
const answerText = opening + middle + '查看摘要不会重置会话。';
const registrationError = '片段依据须逐字引用对应模型的有效候选。';
const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j6XcAAAAASUVORK5CYII=';
const sampleOutput = '首条真实输出\n' + '列数据 '.repeat(80) + '\n' + '复核输出\n'.repeat(25);
const chat = { id: 'parity-chat', title, projectId: 'fixture', mode: 'answer', createdAt: now, updatedAt: now, draft: '', messages: [
  { id: 'sample-user', role: 'user', createdAt: now, content: userText,
    images: Array.from({ length: 4 }, (_, i) => ({ name: `示例 ${i + 1}.png`, dataUrl })) },
  { id: 'sample-answer', role: 'assistant', createdAt: now, content: answerText, operations: [
    { id: 'sample-preparation', name: 'skill_use', status: 'succeeded', title: '加载规则', contentOffset: 0 },
    { id: 'sample-team', name: 'independent_models', status: 'succeeded', title: '2路模型独立工作', contentOffset: 0 },
    { id: 'sample-model', name: 'independent_model', status: 'interrupted', title: '模型1 · 独立工作', contentOffset: 0 },
    { id: 'sample-adapter', name: 'independent_model_adapter', status: 'succeeded', title: '模型1 · 模型自动适配', contentOffset: 0 },
    { id: 'sample-skill-search', name: 'independent_skill_search', status: 'succeeded', title: '模型2 · 发现 Skill', contentOffset: 0 },
    { id: 'sample-skill-open', name: 'independent_skill_open', status: 'succeeded', title: '模型2 · 使用 Skill', contentOffset: 0 },
    { id: 'sample-network', name: 'independent_network_transport', status: 'succeeded', title: '模型2 · 模型请求通道自动切换', contentOffset: 0 },
    { id: 'sample-scores', name: 'candidate_scores', status: 'succeeded', title: '候选方案评分', detail: '候选评分明细', contentOffset: 0 },
    { id: 'sample-synthesis', name: 'independent_synthesis', status: 'succeeded', title: '择优汇总独立结果', contentOffset: 0 },
    { id: 'sample-command', name: 'run_command', status: 'succeeded', detail: 'fixture-only', output: '验收输出', contentOffset: opening.length },
    { id: 'sample-compacted', name: 'context_compaction', status: 'succeeded', title: '上下文已自动压缩', detail: '请求上下文估算结果', contentOffset: opening.length },
    { id: 'sample-warning', name: 'context_compaction', status: 'failed', title: '上下文压缩失败', detail: '未生成新摘要。已保留原聊天和已有摘要。', contentOffset: opening.length },
    { id: 'sample-read', name: 'read_file', status: 'succeeded', path: 'docs/checkpoint.md', contentOffset: opening.length },
    { id: 'sample-shell-read', name: 'run_command', status: 'succeeded', detail: 'Get-Content -LiteralPath HANDOFF.md', exitCode: 0, output: 'fixture only', contentOffset: opening.length },
    { id: 'sample-batch', name: 'read_files', status: 'succeeded', readPaths: ['docs/checkpoint.md', 'HANDOFF.md'], contentOffset: opening.length },
    { id: 'sample-document', name: 'artifact_read', status: 'succeeded', path: 'docs/合同.docx', contentOffset: opening.length },
    { id: 'sample-sheet', name: 'spreadsheet_read', status: 'succeeded', path: 'docs/报价单.xlsx', contentOffset: opening.length },
    { id: 'sample-text', name: 'read_file', status: 'succeeded', path: 'docs/核对结果.txt', contentOffset: opening.length },
    { id: 'sample-list', name: 'list_directory', status: 'succeeded', path: 'docs', contentOffset: opening.length },
    { id: 'sample-path', name: 'inspect_path', status: 'succeeded', path: 'docs/summary.json', contentOffset: opening.length },
    ...[
      { id: 'group-command', name: 'run_command', status: 'succeeded', detail: 'Write-Output ' + 'very-long-fixture-value-'.repeat(35), path: 'fixture/tool-tests', output: sampleOutput, exitCode: 0 },
      { id: 'sample-search', name: 'browser_search', status: 'succeeded', detail: 'synthetic search',
        path: 'https://example.invalid/?q=synthetic+search', output: '{"tab":{"title":"Fixture search result"},"needs_snapshot":true}' },
      { id: 'sample-search-failed', name: 'browser_search', status: 'failed', detail: 'blocked search query', output: '验收资料中的网络错误' },
      { id: 'group-desktop', name: 'desktop_inspect', status: 'succeeded', title: '查看桌面窗口' },
      { id: 'group-failure', name: 'run_command', status: 'failed', title: '运行命令', detail: 'exit 2', exitCode: 2, output: '仅用于验收的失败', truncated: true },
      { id: 'group-stopped', name: 'run_command', status: 'cancelled', detail: 'interrupted by the user' },
      { id: 'group-interrupted', name: 'run_command', status: 'interrupted', detail: 'closed by restart' },
    ].map(operation => ({ ...operation, contentOffset: (opening + middle).length })),
    { id: 'sample-registration', name: 'register_implementation_plan', status: 'failed', detail: registrationError, output: registrationError, contentOffset: answerText.length },
    { id: 'sample-plan', name: 'update_plan', status: 'succeeded', plan: [{ text: '核对界面', status: 'completed' }], contentOffset: answerText.length },
  ] },
] };
const report = { exe, expected, checks: [] };
const header = '.task-topbar', more = `${header} [aria-label="聊天选项"]`, summary = `${header} .chat-summary-toggle`;
const menu = '.workspace-chat-header-menu';
let app, socket, page, fixture;
const rendererEvents = [];
const val = code => page.evaluate(code);
const exists = selector => val(`Boolean(document.querySelector(${q(selector)})?.checkVisibility({ visibilityProperty: true }))`);
const until = (test, message) => wait(test, message, 6000);
const closed = selector => until(async () => !await exists(selector), `closed: ${selector}`);
const nextPaint = () => val('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
const record = (name, evidence) => { report.checks.push({ name, evidence }); console.log('PASS ' + name); };

async function observeFocus() {
  await val(`(() => {
    const describe = el => el?.tagName ? { tag: el.tagName, action: el.dataset?.action, label: el.getAttribute('aria-label') } : null;
    const log = window.__parityEvents = [];
    const push = item => { log.push(item); if (log.length > 80) log.shift(); };
    window.__parityMenuFocus = [];
    if (${process.env.SCODEX_PARITY_DIAGNOSE === '1'}) {
      const focus = HTMLElement.prototype.focus, frame = window.requestAnimationFrame;
      HTMLElement.prototype.focus = function (...args) {
        const result = focus.apply(this, args);
        push({ type: 'focus-call', target: describe(this), active: describe(document.activeElement),
          connected: this.isConnected, visibility: getComputedStyle(this).visibility, focused: document.hasFocus(),
          positioned: this.closest('[role=menu]')?.hasAttribute('data-positioned'), gesture: navigator.userActivation.isActive });
        return result;
      };
      window.requestAnimationFrame = callback => {
        const id = frame.call(window, time => { push({ type: 'frame-run', id }); callback(time); });
        push({ type: 'frame-queued', id });
        return id;
      };
    }
    window.__parityMenuSnapshot = () => {
      const root = document.querySelector('${menu}'), item = root?.querySelector('[data-action=rename]');
      return { active: describe(document.activeElement), focused: document.hasFocus(), visibility: document.visibilityState,
        root: root && { positioned: root.hasAttribute('data-positioned'), visibility: getComputedStyle(root).visibility, rect: root.getBoundingClientRect().toJSON() },
        item: item && { visibility: getComputedStyle(item).visibility, disabled: item.disabled, tabIndex: item.tabIndex, inert: Boolean(item.closest('[inert]')) } };
    };
    for (const type of ['pointerdown', 'pointerup', 'click', 'focusin', 'focusout', 'keydown', 'blur', 'resize']) {
      window.addEventListener(type, event => {
        const isPointer = type === 'pointerdown' || type === 'pointerup';
        const pane = isPointer && document.querySelector('.conversation-scroll');
        push({ type, key: event.key, target: describe(event.target), related: describe(event.relatedTarget), active: describe(document.activeElement),
          ...(pane ? { scrollTop: pane.scrollTop, intendedSummary: event.target.closest('summary')?.parentElement.dataset.operationName } : {}) });
        const node = type === 'focusin' && event.target.closest('.workspace-chat-header-menu, .workspace-chat-header-submenu');
        if (!node) return;
        const b = node.getBoundingClientRect();
        window.__parityMenuFocus.push({ left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: innerWidth, height: innerHeight });
      }, true);
    }
  })()`);
}

async function click(selector) {
  await val(`(() => {
    const target = document.querySelector(${q(selector)});
    if (!target) return false;
    const disclosureSummary = target.matches('.activity-line, .transcript-disclosure > summary, .agent-plan-summary > summary');
    const copy = target.matches('.activity-copy');
    target.scrollIntoView({ container: copy ? 'all' : 'nearest', block: disclosureSummary || copy ? 'center' : 'nearest', behavior: 'instant' });
    return true;
  })()`);
  await nextPaint();
  const point = await until(async () => {
    const candidate = await val(`(() => {
      const el = document.querySelector(${q(selector)});
      if (!el || el.disabled || !el.getClientRects().length) return false;
      const r = el.getBoundingClientRect();
      const x = r.x + r.width / 2, y = r.y + r.height / 2, hit = document.elementFromPoint(x, y);
      return { x, y, hit: el.contains(hit), interceptedBy: el.contains(hit) ? null : hit?.className, viewport: [innerWidth, innerHeight], scroll: [window.scrollX, window.scrollY], conversationScrollTop: el.closest('.conversation-scroll')?.scrollTop };
    })()`);
    report.lastClick = { selector, ...candidate };
    if (candidate && !candidate.hit) (report.repositioning ||= {})[selector] = candidate;
    return candidate?.hit && candidate;
  }, `pointer reaches: ${selector}`);
  const { x, y } = point;
  for (const type of ['mousePressed', 'mouseReleased']) await page.command('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
}
async function key(key, code) {
  for (const type of ['keyDown', 'keyUp']) await page.command('Input.dispatchKeyEvent', {
    type, key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code,
    ...(type === 'keyDown' && key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}),
  });
}
async function setup() {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-chat-parity-'));
  const profile = path.join(fixture, 'profile'), workspace = path.join(fixture, 'project'), home = path.join(fixture, 'home');
  await Promise.all([profile, workspace, home, ...['appdata', 'localappdata'].map(name => path.join(fixture, name))].map(dir => fs.mkdir(dir)));
  await fs.writeFile(path.join(profile, 'settings.json'), q({ workspaceRoot: workspace, activeProjectId: 'fixture',
    projects: [{ id: 'fixture', name: '界面夹具', path: workspace }], preferences: { railCollapsed: true, showNavigationPanel: fullInterface,
      browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'never', themeMode: 'light', chatSummaryPinned: false,
      notifyOnComplete: false, notifyOnIssues: false, notifyOnPermissions: false, notifyOnQuestions: false } }), { flag: 'wx' });
  const extraChats = fullInterface ? Array.from({ length: 4 }, (_, index) => ({
    id: 'extra-chat-' + index, projectId: 'fixture', mode: 'answer', title: '隔离会话 ' + (index + 1),
    createdAt: now, updatedAt: new Date(Date.parse(now) - (index + 1) * 1000).toISOString(), unreadResult: index === 0,
    draft: '保留独立草稿 ' + (index + 1), messages: [{ id: 'extra-user-' + index, role: 'user', content: index === 0 ? longMessage : '独立会话内容', createdAt: now }],
  })) : [];
  await fs.writeFile(path.join(profile, 'conversations.json'), q({ version: 2, activeId: chat.id, conversations: [chat, ...extraChats] }), { flag: 'wx' });
  await fs.writeFile(path.join(profile, 'agent-runs.json'), q({ version: 1, tasks: [
    { id: 'agent-a', parentId: chat.id, title: '界面验收子任务', status: 'complete', createdAt: now },
    { id: 'agent-other', parentId: 'another-chat', title: '其他聊天的子任务', status: 'complete', createdAt: now },
  ] }), { flag: 'wx' });
  await launch(profile, home);
}
async function launch(profile, home) {
  const port = await freePort();
  app = spawn(exe, [...(sourceCheck ? [path.resolve(__dirname, '..')] : []), '--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--scodex-home=' + home, '--disable-gpu'], {
    cwd: path.dirname(exe), windowsHide: true, stdio: 'ignore', env: { ...process.env, SCODEX_HOME: home, CODEX_HOME: home,
      SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents'),
      APPDATA: path.join(fixture, 'appdata'), LOCALAPPDATA: path.join(fixture, 'localappdata') },
  });
  const target = await wait(async () => (await fetch(`http://127.0.0.1:${port}/json/list`).then(res => res.json()))
    .find(tab => tab.type === 'page' && tab.url.startsWith(sourceCheck ? 'http://127.0.0.1:4178' : 'file:')), 'Scodex entry', 30000);
  socket = new WebSocket(target.webSocketDebuggerUrl); await once(socket, 'open'); page = connect(socket);
  socket.addEventListener('message', ({ data }) => {
    const event = JSON.parse(data);
    if (!['Runtime.consoleAPICalled', 'Runtime.exceptionThrown', 'Log.entryAdded'].includes(event.method)) return;
    const detail = event.method === 'Runtime.exceptionThrown'
      ? event.params.exceptionDetails?.exception?.description || event.params.exceptionDetails?.text
      : event.method === 'Runtime.consoleAPICalled'
        ? (event.params.args || []).map(argument => argument.value ?? argument.description ?? argument.type).join(' ')
        : event.params.entry?.text;
    rendererEvents.push({ method: event.method, level: event.params.type || event.params.entry?.level, detail: String(detail || '').slice(0, 1200) });
    if (rendererEvents.length > 80) rendererEvents.shift();
  });
  await page.command('Runtime.enable');
  await page.command('Log.enable');
  await page.command('Emulation.setFocusEmulationEnabled', { enabled: true });
  await until(() => exists('[data-message-id="sample-user"]'), 'fixture chat is restored');
  const identity = await val('window.scodex.getAppState().then(s => ({ version:s.version, userDataPath:s.userDataPath }))');
  assert.equal(identity.version, expected);
  assert.equal(path.resolve(identity.userDataPath), profile);
  report.version = identity.version;
}
const sampleAnswer = '[data-message-id="sample-answer"]';
const activity = `${sampleAnswer} .assistant-transcript > [data-group=steps]:first-child`;
const warning = `${sampleAnswer} .agent-operation.failed[data-operation-name="context_compaction"]`;
const command = `${sampleAnswer} .agent-operation[data-operation-name="run_command"]`;
const registration = `${sampleAnswer} [data-operation-name="register_implementation_plan"]`;
const registrationGroup = `${sampleAnswer} [data-group=steps]:has(> .agent-operation-body > [data-operation-name=register_implementation_plan])`;
const plan = `${sampleAnswer} .agent-plan-summary`;

const fileGroup = sampleAnswer + ' .activity-group:has([data-operation-name=read_files])';
async function checkNativeRows() {
  const labels = await val(`Array.from(document.querySelectorAll(${q(fileGroup + ' .activity-files .activity-line')}),
    row => [...row.children].map(el => el.textContent).filter(Boolean).join(' '))`);
  assert.deepEqual(labels, ['已读取 checkpoint.md', '已读取 checkpoint.md', '已读取 HANDOFF.md', '已读取 合同.docx',
    '已读取 报价单.xlsx', '已读取 核对结果.txt', '已查看目录 docs', '已检查路径 summary.json']);
  assert.deepEqual(await val(`Array.from(document.querySelectorAll(${q(fileGroup + ' .activity-file-link')}), button => button.title)`),
    ['checkpoint.md', 'checkpoint.md', 'HANDOFF.md', '合同.docx', '报价单.xlsx', '核对结果.txt']);
  assert.equal(await val(`document.querySelector(${q(fileGroup + ' [data-operation-name=run_command] summary')}).innerText`),
    '已运行 Get-Content -LiteralPath HANDOFF.md');
  assert.deepEqual(await val(`Array.from(document.querySelectorAll(${q(fileGroup + ' .activity-children > [data-operation-name]')}), el => el.dataset.operationName)`),
    ['read_file', 'run_command', 'read_files', 'artifact_read', 'spreadsheet_read', 'read_file', 'list_directory', 'inspect_path']);
}

async function checkActivity() {
  assert.ok(await exists(`${activity} > summary`));
  assert.ok(await exists(`${warning} > summary`));
  assert.ok(await exists(`${command} > summary`));
  const rows = await val(`Array.from(document.querySelector(${q(sampleAnswer + ' .assistant-transcript')}).children)
    .slice(0, 7).map(element => element.matches('details') ? element.querySelector('summary').innerText : element.textContent)`);
  assert.equal(rows[0], '使用了技能 模型协作');
  assert.match(await val(`document.querySelector(${q(activity + ' > summary')}).getAttribute('aria-label')`), /已中断/);
  assert.equal(rows[1], opening.trim());
  assert.match(rows[2], /^已运行/);
  assert.equal(rows[3], '上下文已自动压缩');
  assert.equal(rows[4], '上下文压缩失败');
  assert.equal(rows[5], '已读取文件 运行了命令');
  assert.equal(rows[6], middle.trim());
  assert.equal(await exists(fileGroup + '[open]'), false);
  await click(fileGroup + ' > summary');
  await checkNativeRows();
  const activityGeometry = () => val(`(() => {
    const group = document.querySelector(${q(activity)});
    const summaryHeight = group.querySelector('summary').getBoundingClientRect().height;
    return { open: group.open, paintedHeight: group.getBoundingClientRect().height, summaryHeight };
  })()`);
  const collapsed = await activityGeometry();
  assert.equal(collapsed.open, false);
  assert.ok(Math.abs(collapsed.paintedHeight - collapsed.summaryHeight) < 1, q(collapsed));
  await click(`${activity} > summary`);
  await until(() => exists(`${activity}[open] .agent-operation > summary`), 'mixed steps open by mouse');
  assert.ok((await activityGeometry()).paintedHeight > collapsed.paintedHeight + 1);
  assert.deepEqual(await val(`Array.from(document.querySelectorAll(${q(activity + ' .agent-operation')}), row => row.dataset.operationName)`),
    ['skill_use', 'independent_models', 'independent_model', 'independent_model_adapter', 'independent_skill_search', 'independent_skill_open', 'independent_network_transport', 'candidate_scores', 'independent_synthesis']);
  assert.equal(await val(`document.activeElement.matches(${q(activity + ' > summary')})`), true);
  assert.ok(await exists(fileGroup + '[open]'));
  await click(`${command} > summary`);
  assert.equal(await val(`document.querySelector(${q(command + '[open] .agent-exit-code')}).textContent`), '未记录');
  await click(`${command} > summary`);
  await closed(command + '[open]');
  await click(`${warning} > summary`);
  await until(() => exists(`${warning}[open] .agent-operation-detail`), 'compression failure detail opens');
  const warningDisclosure = await val(`(() => {
    const disclosure = document.querySelector(${q(warning)});
    const body = disclosure.querySelector('.agent-operation-body');
    return { open: disclosure.open, detail: body.querySelector('.agent-operation-detail')?.textContent || '', text: body.innerText };
  })()`);
  assert.equal(warningDisclosure.open, true, JSON.stringify(warningDisclosure));
  assert.equal(warningDisclosure.detail, '未生成新摘要。已保留原聊天和已有摘要。', JSON.stringify(warningDisclosure));
  await val(`document.querySelector(${q(activity + ' > summary')}).focus()`);
  await key('Enter', 13);
  await until(async () => !await exists(`${activity}[open]`), 'activity closes with Enter');
  assert.ok(await exists(`${warning} > summary`));
  record('Real commands and native files stay in order across independent groups', rows);
}

async function checkPlanAndFailure() {
  const text = selector => val(`document.querySelector(${q(selector)}).innerText`);
  await click(registrationGroup + ' > summary');
  assert.equal(await text(registration + ' > summary'), '登记实施计划 · 失败');
  assert.ok(!await exists(registration + ' .agent-operation-detail'));
  await val(`document.querySelector(${q(registration + ' > summary')}).scrollIntoView({block: 'nearest', behavior: 'instant'})`);
  await click(registration + ' > summary');
  await until(() => exists(registration + '[open] .agent-operation-detail'), 'registration failure opens by click');
  assert.equal((await text(registration)).split(registrationError).length, 2);
  assert.equal(await val(`document.activeElement.matches(${q(registration + ' > summary')})`), true);
  await key('Enter', 13);
  await closed(registration + '[open]');
  assert.ok(!await exists(registration + ' .agent-operation-detail'));
  await click(registrationGroup + ' > summary');
  await val(`document.querySelector(${q(plan + ' > summary')}).scrollIntoView({block: 'nearest', behavior: 'instant'})`);
  await click(plan + ' > summary');
  await until(() => exists(plan + '[open] .agent-plan li.completed'), 'plan opens by click');
  assert.equal(await val(`document.activeElement.matches(${q(plan + ' > summary')})`), true);
  await key('Enter', 13);
  await closed(plan + '[open]');
  assert.ok(!await exists(plan + ' .agent-plan li.completed'));
  record('Registration failure detail appears once and latest plan opens independently');
}

const commandGroup = `${sampleAnswer} .assistant-transcript > [data-group=steps]:has(> .agent-operation-body > [data-operation-name=desktop_inspect])`;
async function openCommandGroup() {
  const open = commandGroup + '[open]';
  if (await exists(open)) return;
  await val(`document.querySelector(${q(commandGroup + ' > summary')}).focus({ preventScroll: true })`);
  await key('Enter', 13);
  await until(() => exists(open + ' .agent-operation[data-operation-name="run_command"] > summary'), 'commands open for preview selection');
}

async function checkCommandGroup() {
  const toggle = commandGroup + ' > summary';
  const open = commandGroup + '[open]';
  const child = open + ' [data-operation-name=run_command] > summary';
  const row = await val(`(() => {
    const group = document.querySelector(${q(commandGroup)});
    return { before: group.previousElementSibling.innerText, after: group.nextElementSibling.innerText,
      caption: group.querySelector('summary').innerText, open: group.open,
      state: group.dataset.state,
      accessibleName: group.querySelector('summary').getAttribute('aria-label') };
  })()`);
  assert.equal(row.before, '已经核对参考页面。');
  assert.equal(row.after, '查看摘要不会重置会话。');
  assert.equal(row.caption, '运行了命令 搜索了网页');
  assert.equal(row.state, 'attention');
  assert.match(row.accessibleName, /运行了命令 搜索了网页，失败、已停止、已中断/);
  assert.equal(row.open, false);
  assert.equal(await exists(child), false);
  await val(`document.querySelector(${q(toggle)}).focus()`);
  await key('Enter', 13);
  await until(() => exists(child), 'commands open with Enter');
  const geometry = await val(`(() => {
    const block = document.querySelector(${q(open)});
    const rows = [...block.querySelectorAll(':scope > .agent-operation-body > .agent-operation > summary')];
    return { names: rows.map(row => row.parentElement.dataset.operationName),
      states: rows.map(row => [...row.parentElement.classList].find(name => ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(name))),
      labels: rows.filter(row => row.parentElement.matches('.failed, .cancelled, .interrupted')).map(row => row.innerText),
      failureIconColor: getComputedStyle(rows.find(row => row.parentElement.matches('.failed')).querySelector('.agent-operation-status')).color,
      commandIconColor: getComputedStyle(rows[0].querySelector('.agent-operation-status')).color,
      tops: rows.map(row => row.getBoundingClientRect().top), heights: rows.map(row => row.getBoundingClientRect().height),
      visibleDetails: rows.filter(row => row.parentElement.open || row.parentElement.querySelector('.agent-operation-body').checkVisibility({ visibilityProperty: true })).length,
      preview: rows[0].innerText, accessibleCommand: rows[0].getAttribute('aria-label'), search: rows[1].innerText,
      overflow: document.documentElement.scrollWidth > innerWidth };
  })()`);
  assert.deepEqual(geometry.names, ['run_command', 'browser_search', 'browser_search', 'desktop_inspect', 'run_command', 'run_command', 'run_command']);
  assert.deepEqual(geometry.states, ['succeeded', 'succeeded', 'failed', 'succeeded', 'failed', 'cancelled', 'interrupted']);
  for (const [index, value] of ['搜索网页 · 失败', '命令执行失败', '已停止', '已中断'].entries()) assert.ok(geometry.labels[index].includes(value));
  assert.notEqual(geometry.failureIconColor, geometry.commandIconColor);
  assert.ok(geometry.tops.every((value, i, values) => !i || value > values[i - 1]));
  assert.match(geometry.preview || '', /^已运行 Write-Output very-long-fixture-value/);
  assert.ok(geometry.preview.length <= 244);
  assert.doesNotMatch(geometry.preview, /运行了命令|退出码/);
  assert.match(geometry.accessibleCommand, /^已运行 Write-Output/);
  assert.ok(geometry.heights.every(height => height === 33), q(geometry.heights));
  assert.match(geometry.search, /synthetic search/);
  assert.equal(geometry.overflow, false);
  assert.equal(geometry.visibleDetails, 0);
  await val(`document.querySelector(${q(child)}).focus()`);
  await key('Enter', 13);
  await until(() => exists(open + ' .agent-operation[open] .agent-operation-output'), 'single command output expands');
  assert.equal(await val(`document.querySelectorAll(${q(open + ' .agent-operation[open]')}).length`), 1);
  assert.equal(await val(`document.querySelector(${q(open + ' .agent-operation[open] .agent-shell-heading')}).textContent`), 'Shell');
  assert.equal(await val(`document.querySelector(${q(open + ' .agent-operation[open] .agent-operation-output')}).textContent`), sampleOutput);
  assert.equal(await val(`document.querySelector(${q(open + ' .agent-operation[open] .agent-exit-code')}).textContent`), '0');
  const shell = open + ' .agent-operation[open]';
  assert.match(await val(`document.querySelector(${q(shell + ' .activity-shell-status')}).getAttribute('aria-label')`), /成功.*工作目录.*fixture\/tool-tests.*退出码 0/);
  await click(shell + ' [aria-label="复制命令"]');
  assert.equal(await val('window.__parityCopied'), 'Write-Output ' + 'very-long-fixture-value-'.repeat(35));
  await click(shell + ' [aria-label="复制输出"]');
  assert.equal(await val('window.__parityCopied'), sampleOutput);
  await val(`document.querySelector(${q(child)}).focus()`);
  await key('Enter', 13);
  await closed(open + ' .agent-operation[open] .agent-shell');
  const search = open + ' [data-operation-name=browser_search]';
  const failed = open + ' [data-operation-name=run_command].failed';
  await click(search + '.succeeded > summary');
  await until(() => exists(search + '.succeeded[open] .agent-operation-output'), 'search returns saved tab metadata');
  assert.match(await val(`document.querySelector(${q(search + '.succeeded .agent-operation-output')}).textContent`), /Fixture search result/);
  assert.match(await val(`document.querySelector(${q(search + '.succeeded .agent-tool-details')}).innerText`), /搜索词.*synthetic search.*搜索地址.*example\.invalid/s);
  await click(search + '.succeeded > summary');
  await click(search + '.failed > summary');
  await until(() => exists(search + '.failed[open] .agent-operation-output'), 'failed search opens its error');
  assert.match(await val(`document.querySelector(${q(search + '.failed[open]')}).innerText`), /blocked search query.*验收资料中的网络错误/s);
  await click(search + '.failed > summary');
  await click(failed + ' > summary');
  assert.equal(await val(`document.querySelector(${q(failed + '[open] .agent-exit-code')}).textContent`), '2');
  assert.match(await val(`document.querySelector(${q(failed + '[open]')}).innerText`), /仅用于验收的失败.*输出已截断/s);
  await click(failed + ' > summary');
  await val(`document.querySelector(${q(toggle)}).focus()`);
  await key('Enter', 13);
  await closed(open);
  record('Command and search rows disclose saved inputs, outputs, exit codes and failures', { row, geometry });
}

async function checkNarrowShell() {
  const narrowRow = commandGroup + ' [data-operation-name=run_command]';
  await click(narrowRow + ' > summary');
  const narrowCommand = await val(`(() => {
    const shell = document.querySelector(${q(narrowRow + '[open] .agent-shell')});
    const content = shell.querySelector('.agent-shell-content');
    content.scrollLeft = content.scrollWidth; content.scrollTop = content.scrollHeight;
    return { scrollTop: content.scrollTop, width: content.clientWidth, scrollLeft: content.scrollLeft, right: shell.getBoundingClientRect().right,
      viewport: innerWidth, command: content.querySelector('code').textContent, pageOverflow: document.documentElement.scrollWidth > innerWidth };
  })()`);
  assert.ok(narrowCommand.width > 0 && narrowCommand.scrollLeft > 0 && narrowCommand.scrollTop > 0 && narrowCommand.right <= narrowCommand.viewport && !narrowCommand.pageOverflow, q(narrowCommand));
  assert.equal(narrowCommand.command, 'Write-Output ' + 'very-long-fixture-value-'.repeat(35));
  await val(`(() => {
    const row = document.querySelector(${q(narrowRow + ' > summary')});
    const pane = row.closest('.conversation-scroll');
    pane.scrollTop += row.getBoundingClientRect().top - pane.getBoundingClientRect().top - pane.clientHeight / 3;
  })()`);
  await nextPaint();
  await click(narrowRow + ' > summary');
  assert.equal(await val(`[...document.querySelectorAll(${q(commandGroup + ' .activity-row > summary')})].every(row => row.getBoundingClientRect().height === 33)`), true);
  record('Command is intact and both Shell axes scroll at 390 px', narrowCommand);
}

async function sidebarChecks() {
  await page.command('Emulation.setDeviceMetricsOverride', { width: 1278, height: 950, deviceScaleFactor: 1, mobile: false });
  const sidebarToggle = '.app-menu-navigation button[aria-controls="workbench-sidebar"]';
  const moreButton = '.sidebar-feature-navigation button[aria-controls="activity-more-menu"]';
  const sidebarVisible = () => val(`getComputedStyle(document.querySelector('#workbench-sidebar')).visibility === 'visible'`);
  assert.equal(await val(`document.querySelector(${q(sidebarToggle)}).getAttribute('aria-expanded')`), 'false');
  await click(sidebarToggle);
  await until(sidebarVisible, 'sidebar reopens from the application menu');
  const layout = await val(`(() => {
    const shell = document.querySelector('.reference-shell');
    return { columns: getComputedStyle(shell).gridTemplateColumns.split(' ').length,
      sidebarWidth: document.querySelector('#workbench-sidebar').getBoundingClientRect().width,
      legacyRail: document.querySelectorAll('.activity-rail').length };
  })()`);
  assert.equal(layout.columns, 2);
  assert.ok(layout.sidebarWidth >= 220);
  assert.equal(layout.legacyRail, 0);
  record('The single sidebar replaces the independent navigation rail', layout);

  await click(moreButton);
  await until(() => exists('#activity-more-menu'), 'all feature routes open in the sidebar');
  const routes = await val(`Array.from(document.querySelectorAll('#activity-more-menu [data-view]'), item => item.dataset.view)`);
  assert.deepEqual(routes.sort(), ['assistant', 'desktop', 'files', 'git', 'images', 'plugins', 'recent', 'skills', 'tables', 'tasks', 'team', 'tools'].sort());
  record('More exposes all 12 workbench routes', routes);

  const routeLabels = {
    assistant: '项目', desktop: '电脑工作台', recent: '最近', tasks: '定时任务', team: '团队任务',
    plugins: '插件', skills: '技能', tools: '工具与操作', files: '文件与代码', git: '版本控制', tables: '表格', images: '图片',
  };
  for (const [route, label] of Object.entries(routeLabels)) {
    if (!await exists('#activity-more-menu')) await click(moreButton);
    await click(`#activity-more-menu [data-view="${route}"]`);
    await until(() => val(`document.querySelector(${q(moreButton)}).title === ${q('更多 · ' + label)}`), `navigate to ${route}`);
  }
  record('Every feature route opens from More', Object.keys(routeLabels));

  await click(moreButton);
  await until(() => exists('#activity-more-menu'), 'More opens for keyboard dismissal');
  await val(`document.querySelector('#activity-more-menu [data-view="assistant"]').focus()`);
  await key('Escape', 27);
  await until(async () => !(await exists('#activity-more-menu')), 'Escape closes the feature menu');
  assert.equal(await val(`document.activeElement.matches(${q(moreButton)})`), true);
  record('Escape closes More and restores keyboard focus');

  await click('.sidebar-feature-navigation > .sidebar-feature-link');
  await until(() => val(`document.querySelector('.sidebar-feature-navigation > .sidebar-feature-link').getAttribute('aria-current') === 'page'`), 'the direct plugin route remains available');
  record('Plugins remains a direct sidebar shortcut');
  await click(moreButton);
  await click('#activity-more-menu [data-view="assistant"]');
  await click('.sidebar-project-toggle');
  assert.equal(await val('document.querySelector(".reference-project-chats").hidden'), true);
  await click('.sidebar-project-toggle');
  await click('.sidebar-show-chats');
  assert.equal(await val('document.querySelectorAll(".reference-project-chats [data-project-chat-id]").length'), 5);
  assert.equal(await val(`document.querySelector('[data-project-chat-id="extra-chat-0"]').querySelector('[aria-label="未读"]') !== null
    && document.querySelector('[data-chat-id="extra-chat-0"]').querySelector('[aria-label="未读"]') !== null`), true);
  record('Project disclosure, show more and unread display work in both lists');

  await val('document.querySelector(".conversation-scroll").scrollTop = 0');
  await until(() => exists('.jump-to-latest'), 'the reference chat can be read above the latest messages');
  await click('[data-project-chat-id="extra-chat-0"]');
  await until(() => exists('[data-message-id="extra-user-0"]'), 'the side conversation opens');
  assert.equal(await val('document.querySelector("[aria-label=输入工作内容]").value'), '保留独立草稿 1');
  const disclosure = '[data-message-id="extra-user-0"] .message-long-text';
  assert.equal(await val(`document.querySelector(${q(disclosure)}).open`), false);
  await click(disclosure + ' > summary');
  assert.equal(await val(`document.querySelector(${q(disclosure + '[open] > div')}).textContent`), longMessage);
  await click(disclosure + ' > summary');
  assert.equal(await val(`document.querySelector(${q(disclosure)}).open`), false);
  record('Long Chinese messages expand to the complete original text and collapse again');
  await click('[data-project-chat-id="parity-chat"]');
  await until(() => exists('[data-message-id="sample-user"]'), 'original conversation opens');
  await until(() => val('document.querySelector(".conversation-scroll").scrollTop < 8'), 'restore the original reading location');
  await click('.jump-to-latest');
  await closed('.jump-to-latest');
  record('Returning to the chat restores the reading position and keeps drafts separate');

  await click('.rail-settings-entry');
  await until(() => exists('.settings-view'), 'settings opens from the sidebar');
  const categories = await val('Array.from(document.querySelectorAll(".settings-category"), button => button.textContent.trim())');
  assert.equal(categories.length, 22);
  for (const [index, label] of categories.entries()) {
    const category = `.settings-category-list .settings-category-group[data-rewrite-group] .settings-category[data-rewrite-index="${index}"]`;
    await val(`Array.from(document.querySelectorAll('.settings-category')).forEach((button, index) => {
      button.dataset.rewriteIndex = index;
      button.parentElement.dataset.rewriteGroup = '';
    })`);
    await click(category);
    await until(() => val(`document.querySelector('.settings-category[aria-current="page"]')?.textContent.trim() === ${q(label)}`), label);
  }
  record('All 22 settings categories open without leaving the settings navigation', categories);

  await click('.settings-category[data-rewrite-index="' + categories.indexOf('外观') + '"]');
  await click('.settings-mode-choices button:nth-child(3)');
  await until(() => val('document.querySelector(".reference-shell").dataset.theme === "dark"'), 'dark theme applies');
  await click('button[aria-label="拼写检查"]');
  await until(() => val('window.scodex.getAppState().then(state => state.preferences.chatSpellCheck === false)'), 'spelling setting is saved');
  await click('.settings-return');
  await until(() => exists('.composer-box textarea'), 'return to the conversation from settings');
  assert.equal(await val('document.querySelector(".composer-box textarea").spellcheck'), false);
  record('Dark appearance and the saved spelling switch apply to the real composer');

  const matrix = [];
  for (const [width, height] of [[1278, 950], [1080, 700], [1366, 768], [1920, 1080]]) {
    for (const zoom of [1, 1.25, 1.5]) {
      await page.command('Emulation.setDeviceMetricsOverride', { width: Math.floor(width / zoom), height: Math.floor(height / zoom), deviceScaleFactor: zoom, mobile: false });
      await nextPaint();
      const result = await val(`(() => {
        const composer = document.querySelector('.composer-box');
        const box = composer.getBoundingClientRect();
        const controls = [...composer.querySelectorAll('.composer-toolbar button, .composer-execution-options > summary')].filter(control => control.getClientRects().length);
        return { viewport: [innerWidth, innerHeight], visible: box.width > 0 && box.left >= 0 && box.right <= innerWidth + 1
          && controls.every(control => control.getBoundingClientRect().right <= innerWidth + 1) };
      })()`);
      assert.equal(result.visible, true, `${width}×${height} at ${zoom * 100}%`);
      matrix.push({ requested: [width, height], zoom, ...result });
    }
  }
  record('Chat composer remains inside the emulated viewports', matrix);
  await page.command('Emulation.setDeviceMetricsOverride', { width: 650, height: 420, deviceScaleFactor: 1.25, mobile: false });
  await click(moreButton);
  await nextPaint();
  const shortMenu = await val(`(() => {
    const popup = document.querySelector('#activity-more-menu');
    const trigger = document.querySelector(${q(moreButton)});
    const rail = document.querySelector('#workbench-sidebar');
    return { popup: popup.getBoundingClientRect().toJSON(), trigger: trigger.getBoundingClientRect().toJSON(),
      rail: rail.getBoundingClientRect().toJSON(), viewport: [innerWidth, innerHeight], maxHeight: getComputedStyle(popup).maxHeight };
  })()`);
  report.lastMenuLayout = shortMenu;
  assert.ok(shortMenu.popup.top >= 0 && shortMenu.popup.left >= 0 && shortMenu.popup.bottom <= 421 && shortMenu.popup.right <= 651, q(shortMenu));
  await key('Escape', 27);
  record('More is fully contained at 650 × 420 with 125% emulation', shortMenu);
  await page.command('Emulation.setDeviceMetricsOverride', { width: 1278, height: 950, deviceScaleFactor: 1, mobile: false });
  await nextPaint();
  const capture = await page.command('Page.captureScreenshot', { format: 'png', fromSurface: true });
  await fs.writeFile(path.join(output, 'sidebar-layout.png'), Buffer.from(capture.data, 'base64'), { flag: 'wx' });
}

async function activityChecks() {
  await page.command('Emulation.setDeviceMetricsOverride', { width: 941, height: 903, deviceScaleFactor: 1, mobile: false });
  await val('Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: async text => { window.__parityCopied = text; } })');
  if (await exists('.workflow-guide-skip')) await click('.workflow-guide-skip');
  await checkActivity();
  await checkCommandGroup();
  await checkPlanAndFailure();
  await openCommandGroup();
  await val(`document.querySelector(${q(commandGroup)}).scrollIntoView({ block: 'center' })`);
  await nextPaint();
  const capture = await page.command('Page.captureScreenshot', { format: 'png', fromSurface: true });
  await fs.writeFile(path.join(output, 'chat-reference.png'), Buffer.from(capture.data, 'base64'), { flag: 'wx' });
  await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 660, deviceScaleFactor: 1, mobile: false });
  await nextPaint();
  await checkNarrowShell();
  await reopenAndCheck();
}

async function checks() {
  await page.command('Emulation.setDeviceMetricsOverride', { width: 941, height: 903, deviceScaleFactor: 1, mobile: false });
  await observeFocus();
  const layout = await val(`(() => {
    const rows = [...document.querySelectorAll('${header} .topbar-actions > :is(button,details)')].filter(el => el.getClientRects().length);
    return { labels: rows.map(el => (el.querySelector('summary') || el).getAttribute('aria-label')),
      boxes: rows.map(el => el.getBoundingClientRect().toJSON()), title: document.querySelector('${header} .breadcrumb strong').textContent,
      header: document.querySelector('${header}').getBoundingClientRect().toJSON() };
  })()`);
  const referenceLabels = layout.labels.filter(label => label !== '查看任务结果');
  assert.ok(layout.labels.includes('查看任务结果'), 'the existing task results shortcut remains available');
  assert.deepEqual(referenceLabels, ['聊天摘要', '打开第三工作台'], 'chat header retains the right-hand controls');
  assert.equal(await exists('.breadcrumb .chat-title-trigger[aria-label="聊天选项"]'), true);
  assert.equal(layout.title, title);
  assert.equal(layout.header.height, 48);
  assert.ok(layout.boxes.every(b => b.width === 28 && Math.abs(b.y - layout.boxes[0].y) < 1));
  assert.ok(Math.min(...layout.boxes.slice(1).map((b, i) => b.x - layout.boxes[i].right)) >= 4);
  record('Single-row chat header and right-aligned 28 px targets', layout);

  await click(more);
  try {
    await until(() => val(`document.activeElement.matches('${menu}[data-positioned] [data-action="rename"]')`), 'chat menu positions before focusing rename');
  } catch (error) {
    if (process.env.SCODEX_PARITY_DIAGNOSE === '1') {
      report.beforeDirectFocus = await val('window.__parityMenuSnapshot()');
      report.afterDirectFocus = await val(`(() => { document.querySelector('${menu} [data-action=rename]')?.focus({ preventScroll: true }); return window.__parityMenuSnapshot(); })()`);
    }
    throw error;
  }
  const primary = await val(`[...document.querySelectorAll('${menu} > [role="menuitem"]')].slice(0, 7).map(el=>el.dataset.action)`);
  assert.deepEqual(primary, ['rename', 'pin', 'fork', 'copy', 'window', 'archive', 'delete']);
  assert.ok(await exists(menu + ' [data-action="move:"]'));
  assert.ok(await exists(menu + ' [data-action="chat-tools"]'));
  await key('ArrowDown', 40);
  await until(() => val(`document.activeElement.matches('${menu} [data-action="pin"]')`), 'keyboard moves to pin');
  await key('ArrowUp', 38);
  await until(() => val(`document.activeElement.matches('${menu} [data-action="rename"]')`), 'keyboard returns to rename');
  await key('Escape', 27);
  await closed(menu);
  assert.equal(await val(`document.activeElement.matches(${q(more)})`), true);
  await key('Enter', 13);
  await until(() => val(`document.activeElement.matches('${menu} [data-action="rename"]')`), 'keyboard opens directly on rename');
  await key('Enter', 13);
  await until(() => val(`document.activeElement.matches('[aria-label="新名称"]')`), 'keyboard opens rename and focuses the input');
  await key('Escape', 27);
  await closed('.workspace-action-dialog');
  await until(() => val(`document.activeElement.matches(${q(more)})`), 'cancel rename restores the trigger');
  await click(more); await click(`${menu} [data-action="rename"]`);
  await until(() => exists('[aria-label="新名称"]'), 'rename dialog from chat header');
  await key('Escape', 27);
  await closed('.workspace-action-dialog');
  assert.equal(await val(`document.querySelector('${header} strong').textContent`), title);
  await click(more); await click(`${menu} [data-action="chat-tools"]`);
  await click('.workspace-chat-header-submenu [data-action="model-dialog"]');
  await until(() => exists('.model-connection-dialog[open]'), 'Model dialog remains accessible');
  await click('[aria-label="关闭模型与连接"]');
  await closed('.model-connection-dialog[open]');
  await click(more); await click(`${menu} [data-action="chat-tools"]`);
  await click('.workspace-chat-header-submenu [data-action="bottom-dock"]');
  await until(() => exists('.workbench-bottom-dock:not([hidden])'), 'Bottom panel remains accessible');
  await click('[aria-label="隐藏底部面板"]');
  await closed('.workbench-bottom-dock:not([hidden])');
  record('Menu ordering, Escape, rename cancel, model dialog and bottom panel');

  await click(summary);
  await until(() => exists('.chat-summary-panel [aria-label="子智能体 · 1"]'), 'summary matches only agents of current chat');
  assert.ok(await exists('.chat-summary-panel [title="网页搜索"]'));
  await click('.chat-summary-panel [aria-label="子智能体 · 1"]');
  await until(() => val('document.querySelector(".chat-summary-panel").innerText.includes("界面验收子任务")'), 'agent expansion');
  assert.equal(await val('document.querySelector(".chat-summary-panel").innerText.includes("其他聊天的子任务")'), false);
  await click('.chat-summary-panel [aria-label="添加输出"]');
  await until(() => exists('.chat-summary-create-menu [role="menuitem"]'), 'Output menu opens from plus');
  await key('Escape', 27); await closed('.chat-summary-create-menu'); assert.ok(await exists('.chat-summary-panel'));
  await key('Escape', 27); await closed('.chat-summary-panel');
  assert.equal(await val(`document.activeElement.matches(${q(summary)})`), true);
  record('Summary real search source, scoped real agent list and Escape');

  await val('document.activeElement.blur()');
  await page.command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
  const message = await val(`(() => {
    const user = document.querySelector('.user-message'), bubble = user.querySelector('.user-message-content'),
      marker = user.previousElementSibling.querySelector('time'), markerBox = marker.getBoundingClientRect(),
      copy = user.querySelector('[aria-label="复制消息"]'), time = user.querySelector('time'),
      list = document.querySelector('.message-list').getBoundingClientRect(), composer = document.querySelector('.composer-box').getBoundingClientRect();
    return { bubbleColor: getComputedStyle(bubble).backgroundColor, paperColor: getComputedStyle(document.querySelector('.composer-box')).backgroundColor,
      bubbleStartRadius: getComputedStyle(bubble).borderTopLeftRadius, bubbleEndRadius: getComputedStyle(bubble).borderBottomRightRadius, list: list.toJSON(), composer: composer.toJSON(),
      opacity: getComputedStyle(copy.closest('.user-message-actions')).opacity, right: bubble.getBoundingClientRect().right - copy.getBoundingClientRect().right,
      time: time.textContent, marker: marker.textContent, dateTime: marker.dateTime,
      markerCenter: (markerBox.left + markerBox.right) / 2, markerBottom: markerBox.bottom,
      desktopPointer: matchMedia('(hover: hover) and (pointer: fine)').matches,
      operation: document.querySelector('[data-operation-name="run_command"] summary').innerText,
      images: [...user.querySelectorAll('.message-image-gallery-inline button')].map(b => b.getBoundingClientRect().toJSON()) };
  })()`);
  assert.notEqual(message.bubbleColor, message.paperColor);
  assert.equal(message.bubbleStartRadius, '15px');
  assert.equal(message.bubbleEndRadius, '5px');
  assert.equal(message.opacity, message.desktopPointer ? '0' : '1');
  assert.equal(message.time, '18:33');
  assert.equal(message.marker, '今天 18:33');
  assert.equal(message.dateTime, now);
  assert.ok(Math.abs(message.markerCenter - (message.list.left + message.list.right) / 2) <= 1);
  assert.ok(message.markerBottom <= message.images[0].top);
  assert.ok(message.right >= 0 && message.right <= 10);
  assert.equal(message.list.width, 740);
  assert.ok(Math.abs(message.list.left - message.composer.left) <= 1);
  assert.doesNotMatch(message.operation, /fixture-only/);
  assert.equal(message.images.length, 4);
  assert.ok(message.images.every((b, i) => b.width === 80 && b.height === 80 && b.y === message.images[0].y && (!i || b.left - message.images[i - 1].right === 8)));
  const composerControls = await val(`(() => {
    const options = document.querySelector('.composer-execution-options'), summary = options.querySelector(':scope > summary');
    const visible = selector => Boolean(options.querySelector(selector)?.checkVisibility());
    return { open: options.open, placeholder: document.querySelector('.composer-box textarea').placeholder,
      modelPreview: summary.innerText, modelVisible: summary.checkVisibility(), modelModeVisible: visible('[aria-label="选择执行模型"]'),
      routeVisible: visible('[aria-label="执行路线"]'), effortVisible: visible('[aria-label="回答深度"]'),
      permissionVisible: document.querySelector('[aria-label="更改权限"]').checkVisibility(),
      radius: getComputedStyle(document.querySelector('.composer-box')).borderTopLeftRadius };
  })()`);
  assert.equal(composerControls.open, false);
  assert.equal(composerControls.placeholder, '向 Scodex 发送消息');
  assert.equal(composerControls.modelVisible, true);
  assert.equal(composerControls.modelModeVisible, false);
  assert.equal(composerControls.routeVisible, false);
  assert.equal(composerControls.effortVisible, false);
  assert.equal(composerControls.permissionVisible, true);
  assert.equal(composerControls.radius, '22px');
  await val("document.querySelector('.composer-execution-options > summary').focus()");
  await key('Enter', 13);
  await until(() => exists('.composer-execution-options[open] .mc-chooser'), 'model and execution options open with Enter');
  await click('.mc-execution-more > summary');
  await until(() => exists('.composer-execution-options[open] .composer-architecture'), 'the advanced execution route is visible');
  assert.equal(await val("document.querySelector('.composer-architecture').checkVisibility()"), true);
  await key('Escape', 27);
  await closed('.composer-execution-options[open]');
  assert.equal(await val("document.activeElement.matches('.composer-execution-options > summary')"), true);
  await click('.message-image-gallery-inline button');
  assert.ok(await exists('.message-image-lightbox'));
  await key('Escape', 27); await until(async () => !await exists('.message-image-lightbox'), 'image preview closes');
  await val('Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: async text => { window.__parityCopied = text; } })');
  await val("document.querySelector('.user-message-edit').focus({ preventScroll: true })");
  await key('Tab', 9);
  assert.equal(await val("document.activeElement.matches('.user-message-copy')"), true);
  await until(() => val("getComputedStyle(document.querySelector('.user-message-actions')).opacity === '1'"), 'focused copy controls finish fading in');
  await key('Enter', 13);
  await until(() => exists('.user-message [aria-label="复制消息"] .lucide-check'), 'keyboard copy produces success feedback');
  assert.equal(await val('window.__parityCopied'), userText);
  await click('.answer-extra-actions summary');
  assert.ok(await exists('.answer-extra-actions[open] [aria-label="从此回答分支到新聊天"]'));
  await key('Escape', 27); assert.ok(!await exists('.answer-extra-actions[open]'));
  await until(() => exists('.user-message [aria-label="复制消息"] .lucide-copy'), 'copy feedback clears');
  await val('document.activeElement.blur()');
  await page.command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
  await checkActivity();
  await checkCommandGroup();
  await checkPlanAndFailure();
  record('Centered date above four images, compact model controls, keyboard copy and 740 px column', { message, composerControls });
  const jumpStart = await val('(() => { const pane = document.querySelector(".conversation-scroll"); pane.scrollTop = 0; return { scrollTop: pane.scrollTop, max: pane.scrollHeight - pane.clientHeight }; })()');
  assert.ok(jumpStart.max > 48, 'fixture conversation must be scrollable');
  await until(() => exists('.jump-to-latest'), 'return-to-latest button appears away from the newest message');
  const jumpButton = await val('(() => { const button = document.querySelector(".jump-to-latest"), rect = button.getBoundingClientRect(), hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2); return { label: button.getAttribute("aria-label"), width: rect.width, height: rect.height, visible: rect.top >= 0 && rect.bottom <= innerHeight, hit: button.contains(hit) }; })()');
  assert.equal(jumpButton.label, '回到最新消息');
  assert.equal(jumpButton.width, 38);
  assert.equal(jumpButton.height, 38);
  assert.equal(jumpButton.visible, true);
  assert.equal(jumpButton.hit, true);
  await click('.jump-to-latest');
  await until(() => val('(() => { const pane = document.querySelector(".conversation-scroll"); return pane.scrollHeight - pane.scrollTop - pane.clientHeight < 48 && !document.querySelector(".jump-to-latest"); })()'), 'return-to-latest reaches the newest message');
  const jumpEnd = await val('(() => { const pane = document.querySelector(".conversation-scroll"); return { distance: pane.scrollHeight - pane.scrollTop - pane.clientHeight, buttonHidden: !document.querySelector(".jump-to-latest") }; })()');
  assert.ok(jumpEnd.distance < 48);
  assert.equal(jumpEnd.buttonHidden, true);
  assert.equal(await val(`document.activeElement.matches('.conversation-scroll')`), true);
  record('Return-to-latest button restores the newest message', { initial: jumpStart, button: jumpButton, final: jumpEnd });
  await openCommandGroup();
  await val(`document.activeElement.blur(); document.querySelector(${q(commandGroup)}).scrollIntoView({container:'nearest',block:'center',behavior:'instant'})`);
  await nextPaint();
  const capture = await page.command('Page.captureScreenshot', { format: 'png', fromSurface: true });
  await fs.writeFile(path.join(output, 'chat-reference.png'), Buffer.from(capture.data, 'base64'), { flag: 'wx' });

  await page.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 660, deviceScaleFactor: 1, mobile: false });
  await nextPaint();
  await click('.composer-execution-options > summary');
  await until(() => exists('.composer-execution-options[open] .mc-chooser'), 'narrow execution options');
  const narrowControls = await val(`(() => {
    const box = document.querySelector('.composer-box').getBoundingClientRect();
    const panel = document.querySelector('.composer-execution-popover').getBoundingClientRect();
    return { box: box.toJSON(), panel: panel.toJSON(), width: innerWidth, height: innerHeight };
  })()`);
  assert.ok(narrowControls.panel.left >= narrowControls.box.left && narrowControls.panel.right <= narrowControls.box.right,
    q(narrowControls));
  assert.ok(narrowControls.panel.top >= 0 && narrowControls.panel.bottom <= narrowControls.box.bottom, q(narrowControls));
  await key('Escape', 27);
  await closed('.composer-execution-options[open]');
  await click(more);
  await until(() => exists(`${menu}[data-positioned]`), 'narrow menu positioned');
  const narrow = await val(`(() => {
    const rect = document.querySelector('${menu}').getBoundingClientRect();
    return { width: innerWidth, height: innerHeight, left: rect.left, right: rect.right, bottom: rect.bottom,
      overflow: document.documentElement.scrollWidth > innerWidth };
  })()`);
  assert.ok(narrow.left >= 0 && narrow.right <= narrow.width && narrow.bottom <= narrow.height && !narrow.overflow, q(narrow));
  await key('Escape', 27);
  await closed(menu);
  await until(() => exists(warning + '[open] .agent-operation-detail'), 'narrow warning disclosure');
  const warningWraps = await val(`(() => {
    const detail = document.querySelector(${q(warning + ' .agent-operation-detail')});
    return detail.getClientRects().length > 0 && detail.scrollWidth <= detail.clientWidth + 1;
  })()`);
  assert.equal(warningWraps, true);
  await openCommandGroup();
  await checkNarrowShell();
  record('390 px: execution options and chat menu contained without page overflow', { ...narrow, narrowControls });
  const openings = await val('window.__parityMenuFocus');
  assert.ok(openings.length >= 4 && openings.every(b => b.left >= 0 && b.right <= b.width && b.top >= 0 && b.bottom <= b.height), q(openings));
  record('Menus receive keyboard focus only after entering the viewport', openings);

  await reopenAndCheck();
}

async function reopenAndCheck() {
  await val('window.scodex.quitApp()').catch(() => {});
  await wait(() => app.exitCode !== null || app.signalCode !== null, 'fixture closed before reopening', 15000);
  assert.equal(app.exitCode, 0);
  socket.close();
  page = null;
  await launch(path.join(fixture, 'profile'), path.join(fixture, 'home'));
  assert.equal(await val("document.querySelector('.message-day-marker time').dateTime"), now);
  assert.equal(await val("document.querySelector('.user-message-content').innerText"), userText);
  assert.match(await val("document.querySelector('[data-message-id=sample-answer]').innerText"), /查看摘要不会重置会话/);
  assert.equal(await exists(`${activity}[open]`), false);
  assert.ok(await exists(`${activity} > summary`));
  assert.ok(await exists(`${warning} > summary`));
  assert.ok(!await exists(`${warning}[open]`));
  assert.equal(await exists(fileGroup + '[open]'), false);
  await click(fileGroup + ' > summary');
  await checkNativeRows();
  await click(warning + ' > summary');
  assert.equal(await val(`document.querySelector(${q(warning)}).innerText.split('已保留原聊天和已有摘要。').length`), 2);
  assert.equal(await exists(commandGroup + '[open]'), false);
  await openCommandGroup();
  assert.equal(await exists(commandGroup + ' .agent-operation[open]'), false);
  const reopenedSearch = commandGroup + ' [data-operation-name=browser_search].failed';
  assert.equal(await exists(reopenedSearch + '[open]'), false);
  await click(reopenedSearch + ' > summary');
  assert.equal(await val(`document.querySelector(${q(reopenedSearch + '[open] .agent-operation-output')}).textContent`), '验收资料中的网络错误');
  record('Reopening restores text, timestamp, collapsed group and the full failure record');
}

(async () => {
  await fs.mkdir(output);
  try {
    await setup();
    if (process.env.SCODEX_PARITY_SCOPE === 'activity') await activityChecks();
    else if (process.env.SCODEX_PARITY_SCOPE === 'sidebar') await sidebarChecks();
    else await checks();
    report.status = 'passed';
  }
  catch (error) {
    report.status = 'failed'; report.error = error.stack; console.error(error); process.exitCode = 1;
    if (page) report.failureUI = await val(`(async () => {
      const state = window.scodex?.getAppState ? await window.scodex.getAppState().catch(error => ({ error: error.message })) : null;
      const root = document.getElementById('root');
      return { url: location.href, title: document.title, readyState: document.readyState, body: document.body.innerText.slice(0, 1600),
        root: root && { childCount: root.childElementCount, html: root.innerHTML.slice(0, 2400) },
        bodyChildren: [...document.body.children].map(element => ({ tag: element.tagName, id: element.id, className: String(element.className || '').slice(0, 160), text: element.innerText?.slice(0, 240) })),
        scripts: [...document.scripts].map(script => script.src || 'inline'),
        resources: performance.getEntriesByType('resource').filter(entry => entry.name.startsWith(location.origin)).map(entry => ({ name: entry.name, duration: Math.round(entry.duration), transferSize: entry.transferSize })),
        state: state && { version: state.version, userDataPath: state.userDataPath, workspaceRoot: state.workspaceRoot, activeProjectId: state.activeProjectId, error: state.error },
        rendererEvents: ${q(rendererEvents)},
        events: window.__parityEvents?.slice(-24), focus: window.__parityMenuSnapshot?.(),
        dialog: document.querySelector('[role="dialog"]')?.getAttribute('aria-labelledby'),
        notices: [...document.querySelectorAll('[role="alert"]')].map(el => el.innerText).filter(Boolean) };
    })()`).catch(() => null);
  }
  finally {
    try {
      if (app && page && app.exitCode === null) {
        await val('window.scodex.quitApp()').catch(() => {});
        await wait(() => app.exitCode !== null || app.signalCode !== null, 'fixture closed normally', 15000);
        assert.equal(app.exitCode, 0);
      }
    } catch (error) { report.exitError = error.message; process.exitCode = 1; }
    finally {
      socket?.close();
      if (app && app.exitCode === null && app.signalCode === null) {
        const closed = once(app, 'exit'); app.kill(); await closed;
      }
      report.fixture = fixture;
      await fs.writeFile(path.join(output, 'chat-reference.json'), q(report), { flag: 'wx' });
    }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
