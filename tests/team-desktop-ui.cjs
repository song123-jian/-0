const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { promisify } = require('node:util');
const ExcelJS = require('exceljs');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');
const { openTeamStore } = require('../team-service/store.cjs');

const [exeArg, evidenceArg] = process.argv.slice(2);
if (!exeArg || !evidenceArg) throw Error('Usage: node tests/team-desktop-ui.cjs <Scodex.exe> <new E-drive evidence directory>');
const executable = path.resolve(exeArg);
const evidence = path.resolve(evidenceArg);
const version = require('../package.json').version;
const reportFile = path.join(evidence, 'team-desktop-ui.json');
const profile = path.join(evidence, 'fixture', 'profile');
const workspace = path.join(evidence, 'fixture', 'project');
const workbench = path.join(evidence, 'fixture', 'workbench');
const toolTemp = path.join(evidence, 'fixture', 'temp');
const composer = '[aria-label="输入工作内容"]';
const team = '.team-panel';
const detail = '.team-panel [aria-label="任务详情"]';
const project = '盘点协作验收';
const task = '核对库存工作簿';
const requirements = '以两张仓库数据表为准，核对合计并提交 XLSX。';
const returnNote = '请补充二号仓库并重新核对。';
const ownDraft = '这是用户自己尚未提交的草稿。';
const filenames = ['库存初版.xlsx', '库存复核.xlsx'];
const lead = 'fixture-lead';
const analyst = 'fixture-analyst';
const replacement = 'fixture-backup';
const run = promisify(execFile);
const json = JSON.stringify;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const report = { status: 'running', executable, version, checks: [], processExits: [] };
const childEnv = Object.fromEntries(Object.entries(process.env).filter(
  ([key]) => !/^(?:SCODEX_|CODEX_)|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|ACCESS_KEY|PRIVATE_KEY/i.test(key),
));
const selectors = {
  login: team + ' input[name="token"]',
  member: team + ' input[name="account"]',
  status: team + ' .team-heading select',
  actions: detail + ' button',
  projects: team + ' [aria-label="团队项目"] .team-row',
  tasks: team + ' [aria-label="任务列表"] .team-row',
};
let child;
let socket;
let page;
let stage;
let createdEvidence = false;

function get(expression) {
  return page.evaluate(expression);
}

function until(expression, label) {
  return wait(() => get(expression), label, 10_000);
}

async function check(name, verify) {
  stage = name;
  const details = await verify();
  report.checks.push({ name, status: 'passed', evidence: details });
  console.log('PASS ' + name);
}

function click(selector, label) {
  return until('(() => { const el = [...document.querySelectorAll(' + json(selector) +
    ')].find(item => item.getClientRects().length && !item.disabled && (!' + json(label || '') +
    ' || item.textContent.trim() === ' + json(label || '') + ')); if (!el) return false; el.click(); return true; })()', label || selector);
}

function textAppears(selector, part) {
  return until('document.querySelector(' + json(selector) + ')?.textContent.includes(' + json(part) + ')', part);
}

function ready() {
  return until('document.querySelector(".team-layout")?.getAttribute("aria-busy") === "false"', 'Team layout ready');
}

function fill(selector, value) {
  return until('(() => { const el = document.querySelector(' + json(selector) +
    '); if (!el || el.disabled || !el.getClientRects().length) return false; el.focus(); el.value = ' + json(value) +
    '; el.dispatchEvent(new Event("change", { bubbles: true })); return true; })()', 'Input ' + selector);
}

function filter(status) {
  return fill(selectors.status, status).then(ready);
}

function composerValue() {
  return get('(() => { const el = document.querySelector(' + json(composer) +
    '); return el ? el.value ?? el.innerText : null; })()');
}

async function key(key, code, keyCode, modifiers = 0, text = undefined) {
  const params = { key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers };
  await page.command('Input.dispatchKeyEvent', { ...params, type: 'keyDown', text, unmodifiedText: text });
  await page.command('Input.dispatchKeyEvent', { ...params, type: 'keyUp' });
}

async function openTeam(keyboard = false) {
  const trigger = '.activity-rail [aria-label="更多"]';
  const target = '#activity-more-menu [data-view="team"]';
  if (keyboard) {
    assert.equal(await get('(() => { const el = document.querySelector(' + json(trigger) +
      '); el.focus(); return el === document.activeElement; })()'), true);
    await key(' ', 'Space', 32, 0, ' ');
    await until('Boolean(document.querySelector(' + json(target) + '))', 'Team entry');
    await key('Tab', 'Tab', 9);
    assert.equal(await get('document.activeElement.matches(' + json(target) + ')'), true);
    await key(' ', 'Space', 32, 0, ' ');
  } else {
    await click(trigger);
    await click(target);
  }
  await until('document.querySelector(".team-panel")?.getClientRects().length > 0', 'Team panel');
}

async function signIn(account, token) {
  await fill(selectors.login, token);
  await click(team + ' button[type=submit]', '登录');
  await textAppears(team + ' .team-identity', account);
  await ready();
}

async function signOut() {
  await click(team + ' button', '退出登录');
  await until('Boolean(document.querySelector(' + json(selectors.login) + '))', 'Login form');
}

async function openTask() {
  await click(selectors.tasks, null);
  await textAppears(detail + ' h2', task);
  await ready();
}

async function choose(title, action, filename) {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File',
    path.join(__dirname, 'task-result-save-dialog.ps1'), '-TargetPid', String(child.pid), '-Action', action, '-DialogTitle', title];
  if (filename) args.push('-Destination', filename);
  await run('powershell.exe', args, { windowsHide: true, timeout: 20_000, env: { ...childEnv, TEMP: toolTemp, TMP: toolTemp } });
}

async function launch() {
  const port = await freePort();
  child = spawn(executable, ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + port,
    '--user-data-dir=' + profile, '--scodex-home=' + workbench, '--disable-gpu',
    '--disable-renderer-backgrounding', '--disable-background-timer-throttling'], {
    cwd: path.dirname(executable), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...childEnv, TEMP: toolTemp, TMP: toolTemp, SCODEX_REFERENCE_HOME: workbench, SCODEX_REFERENCE_AGENTS_HOME: workbench },
  });
  let stderr = '';
  child.stderr.on('data', part => { stderr = (stderr + part).slice(-3000); });
  child.on('error', error => { stderr = error.message; });
  const target = await wait(async () => {
    if (child.exitCode !== null) throw Error('Scodex exited: ' + stderr);
    return (await fetch('http://127.0.0.1:' + port + '/json/list').then(res => res.json()))
      .find(entry => entry.type === 'page' && entry.url.startsWith('file:'));
  }, 'Scodex startup', 30_000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, 'open');
  page = connect(socket);
  await page.command('Emulation.setFocusEmulationEnabled', { enabled: true });
  await until('Boolean(window.scodex && document.querySelector(' + json(composer) + '))', 'Workbench ready');
  const state = await get('window.scodex.getAppState().then(s => ({version:s.version,profile:s.userDataPath,workspace:s.workspaceRoot}))');
  assert.equal(state.version, version);
  assert.equal(await fs.realpath(state.profile), profile);
  assert.equal(await fs.realpath(state.workspace), workspace);
  return state;
}

async function close() {
  if (!child) return;
  if (child.exitCode === null && child.signalCode === null) {
    await page?.evaluate('window.scodex.quitApp()').catch(() => {});
    if (!page) child.kill();
    await wait(() => child.exitCode !== null || child.signalCode !== null, 'Fixture process quit', 12_000);
  }
  report.processExits.push({ code: child.exitCode, signal: child.signalCode });
  socket?.close();
  const { exitCode } = child;
  child = null;
  page = null;
  socket = null;
  assert.equal(exitCode, 0);
}

async function workbook(name, total) {
  const document = new ExcelJS.Workbook();
  document.addWorksheet('库存结果').addRows([['项目', '数量'], ['现存合计', total]]);
  const filename = path.join(workspace, name);
  await document.xlsx.writeFile(filename);
  return { filename, sha256: hash(await fs.readFile(filename)) };
}

async function submit(artifact) {
  await click(selectors.actions, '提交成果');
  await choose('选择成果文件', 'Open', artifact.filename);
  await textAppears(team + ' [role="status"]', '已提交成果');
  await textAppears(detail + ' .team-task-state', '待审批');
  await ready();
}

async function main() {
  try {
    assert.equal(path.parse(evidence).root.toLowerCase(), 'e:\\');
    await fs.mkdir(evidence);
    createdEvidence = true;
    for (const directory of [profile, workspace, workbench, toolTemp]) await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(profile, 'settings.json'), json({
      workspaceRoot: workspace, preferences: { browserPanelOpen: false, trayEnabled: false },
    }));
    await fs.writeFile(path.join(workbench, 'codex-settings.json'), json({
      sandboxMode: 'workspace-write', approvalPolicy: 'on-request', workspaceDependencies: false,
    }));
    const first = await workbook(filenames[0], 16);
    const second = await workbook(filenames[1], 25);
    const store = openTeamStore(undefined, { rootDirectory: profile });
    let leadToken, analystToken;
    try {
      leadToken = store.issue(lead);
      analystToken = store.issue(analyst);
      store.issue(replacement);
    } finally { store.close(); }

    await check('installed-entry-and-keyboard-login', async () => {
      const state = await launch();
      await openTeam(true);
      await fill(selectors.login, 'invalid');
      await click(team + ' button[type=submit]', '登录');
      await textAppears(team + ' [role="alert"]', '有效的成员凭据');
      assert.equal(await get('document.querySelector(' + json(selectors.login) + ').value'), '');
      await signIn(lead, leadToken);
      return { ...state, invalidRejected: true, viaKeyboard: true, exeSha256: hash(await fs.readFile(executable)) };
    });

    await check('help-menu-and-workflow-guides', async () => {
      await click('.app-menu-bar button[data-app-menu-id="help"]');
      await click('.app-menu-popover button[role="menuitem"]:first-child');
      const guide = 'dialog.workbench-help-dialog[open] .workbench-help-guide';
      await until('Boolean(document.querySelector(' + json(guide) + '))', 'Workbench help');
      const headings = await get('[...document.querySelectorAll(' + json(guide + ' summary') + ')].map(el => el.textContent)');
      assert.deepEqual(headings.slice(0, 5), ['创建任务', '管理任务', '推进对话', '检查和交付结果', '团队协作']);
      const conversationActions = process.env.SCODEX_VERIFY_WORKFLOW_GUIDES === '1'
        ? ['加入待发送队列', '提交运行中补充', '添加文件']
        : ['排队待发', '上传文件'];
      const requiredGuides = [
        { index: 1, phrases: ['新聊天', '首页', '自然语言需求', '验收条件', '任务归属', '添加文件', '项目上下文', '计划模式'] },
        { index: 2, phrases: ['查看任务与未读聊天', '任务状态', '搜索', '恢复任务', '查看结果'] },
        { index: 3, phrases: ['追问', ...conversationActions, '聊天选项', '聊天摘要', '输出', '来源', '子智能体', '结果', '打开第三工作台', '隐藏第三工作台'] },
        { index: 4, phrases: ['产物', '全部文件', '变更', '另存为'] },
        { index: 5, phrases: ['团队任务', '按状态筛选', '在聊天中处理', '当前指派', '写入前', '提交成果'] },
      ];
      for (const { index, phrases } of requiredGuides) {
        const section = guide + ' details:nth-child(' + index + ')';
        if (!(await get('Boolean(document.querySelector(' + json(section + '[open]') + '))'))) await click(section + ' summary', headings[index - 1]);
        const content = await get('document.querySelector(' + json(section + '[open] ol') + ').innerText');
        for (const phrase of phrases) assert.ok(content.includes(phrase), headings[index - 1] + ' guide is missing: ' + phrase);
      }
      await click('dialog.workbench-help-dialog header button', '关闭');
      return { visibleWorkflows: headings, verifiedGuideSections: requiredGuides.length };
    });

    await check('project-members-create-and-reassign', async () => {
      await fill('#team-project-name', project);
      await click(team + ' button', '新建项目');
      await textAppears(team + ' .team-heading h2', project);
      await click(team + ' summary', '管理成员');
      for (const account of [analyst, replacement]) {
        await fill(selectors.member, account);
        await click(team + ' button', '添加成员');
        await textAppears(team + ' .team-members', account);
      }
      await click(team + ' summary', '指派任务');
      await fill(team + ' input[name="title"]', task);
      await fill(team + ' textarea[name="instructions"]', requirements);
      await fill(team + ' [aria-label="项目任务"] select[name=assignee]', replacement);
      await click(team + ' button', '创建并指派');
      await textAppears(detail, replacement + ' · 任务版本 1');
      await fill(detail + ' select[name=assignee]', analyst);
      await click(selectors.actions, '重新指派');
      await textAppears(detail, analyst + ' · 任务版本 2');
      await filter('submitted');
      await textAppears(team + ' [aria-label="项目任务"]', '当前状态下没有任务');
      await filter('open');
      await openTask();
      assert.match(await get('document.querySelector(' + json(detail) + ').innerText'), /重新指派/);
      return { membersAdded: 2, assignedVersion: 2, filteredAndReopened: true };
    });

    await check('member-draft-protection-and-unsent-handoff', async () => {
      await signOut();
      await signIn(analyst, analystToken);
      await click(selectors.projects);
      await openTask();
      assert.equal(await get('document.querySelector(' + json(team) + ').innerText.includes("管理成员")'), false);
      const previousCount = await get('window.scodex.getAppState().then(s => s.library.conversations.length)');
      await click('[aria-label="新聊天"]');
      await until('Boolean(document.querySelector(' + json(composer) + '))', 'New chat composer');
      await get('document.querySelector(' + json(composer) + ').focus()');
      await page.command('Input.insertText', { text: ownDraft });
      assert.equal(await composerValue(), ownDraft);

      await openTeam();
      await click(selectors.projects);
      await openTask();
      await click(selectors.actions, '在聊天中处理');
      await textAppears('body', '请先处理现有的新聊天草稿');
      await click('.activity-rail [aria-label="主页"]');
      await until('Boolean(document.querySelector(' + json(composer) + '))', 'Original draft visible');
      assert.equal(await composerValue(), ownDraft);
      await get('document.querySelector(' + json(composer) + ').focus()');
      await key('a', 'KeyA', 65, 2);
      await key('Backspace', 'Backspace', 8);
      assert.equal(await composerValue(), '');

      await openTeam();
      await click(selectors.projects);
      await openTask();
      await click(selectors.actions, '在聊天中处理');
      await until('Boolean(document.querySelector(' + json(composer) + '))', 'Editable team draft');
      assert.match(await composerValue(), new RegExp(project + '[\\s\\S]+' + task + '[\\s\\S]+' + requirements));
      assert.equal(await get('window.scodex.getAppState().then(s => s.library.conversations.length)'), previousCount);
      return { unsentOriginalPreserved: true, teamDraftEditable: true, extraConversations: 0 };
    });

    await check('native-file-selection-and-return', async () => {
      await openTeam();
      await click(selectors.projects);
      await openTask();
      await click(selectors.actions, '提交成果');
      await choose('选择成果文件', 'Cancel');
      await ready();
      await textAppears(detail + ' .team-task-state', '待处理');
      await submit(first);
      assert.equal(await get('document.querySelector(' + json(detail) + ').innerText.includes("通过审批")'), false);

      await signOut();
      await signIn(lead, leadToken);
      await click(selectors.projects);
      await filter('submitted');
      await openTask();
      await fill(detail + ' textarea[name="note"]', returnNote);
      await click(selectors.actions, '退回修改');
      await textAppears(team + ' [role="status"]', '已退回');
      await textAppears(detail, returnNote);
      assert.equal(hash(await fs.readFile(first.filename)), first.sha256);
      return { uploadCancellationUnchanged: true, firstDigest: first.sha256, returnVisible: true };
    });

    await check('second-version-approval-native-download', async () => {
      await signOut();
      await signIn(analyst, analystToken);
      await click(selectors.projects);
      await filter('open');
      await openTask();
      await textAppears(detail, returnNote);
      await submit(second);
      await signOut();

      await signIn(lead, leadToken);
      await click(selectors.projects);
      await filter('submitted');
      await openTask();
      await fill(detail + ' textarea[name="note"]', '两仓库存合计为 25，核对通过。');
      await click(selectors.actions, '通过审批');
      await textAppears(detail + ' .team-task-state', '已通过');
      await ready();
      await filter('approved');
      await openTask();

      const latest = detail + ' [aria-label*="下载成果 ' + filenames[1] + '"]';
      const destination = path.join(workspace, '归档工作簿.xlsx');
      await click(latest);
      await choose('另存产物副本', 'Cancel');
      await ready();
      await assert.rejects(fs.stat(destination), { code: 'ENOENT' });
      await click(latest);
      await choose('另存产物副本', 'Save', destination);
      await textAppears(team + ' [role="status"]', '已另存');
      const digest = hash(await fs.readFile(destination));
      assert.equal(digest, second.sha256);
      const reopened = new ExcelJS.Workbook();
      await reopened.xlsx.readFile(destination);
      assert.equal(reopened.getWorksheet('库存结果').getCell('B2').value, 25);
      assert.equal(await get('document.querySelectorAll(' + json(detail + ' button.team-artifact') + ').length'), 2);
      return { approved: true, downloadCanceled: true, savedDigest: digest, workbookTotal: 25, availableVersions: 2 };
    });

    await check('restart-project-revocation-and-layout', async () => {
      await close();
      await launch();
      await openTeam();
      await signIn(lead, leadToken);
      await click(selectors.projects);
      await filter('approved');
      await openTask();
      await textAppears(detail, returnNote);
      await textAppears(detail, '两仓库存合计为 25');
      const layouts = [];
      for (const [width, height] of [[1440, 900], [870, 660]]) {
        await page.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await until('innerWidth === ' + width, 'Workbench viewport');
        const box = await get('(() => { const panel = document.querySelector(".team-panel"); const card = panel.querySelector(".team-layout"); return { viewport: innerWidth, content: panel.clientWidth, scroll: panel.scrollWidth, columns: getComputedStyle(card).gridTemplateColumns.split(" ").length }; })()');
        assert.ok(box.content > 0 && box.scroll <= box.content + 1);
        assert.equal(box.columns, width === 870 ? 1 : 2);
        layouts.push(box);
      }
      await click(team + ' summary', '管理成员');
      await click(team + ' [aria-label="移除成员 ' + analyst + '"]');
      await until('!document.querySelector(' + json(team + ' [aria-label="移除成员 ' + analyst + '"]') + ')', 'Member removal');
      await signOut();

      await signIn(analyst, analystToken);
      await textAppears(team, '还没有可访问的项目');
      assert.equal(await get('document.querySelectorAll(' + json(selectors.projects) + ').length'), 0);
      await close();
      const db = new DatabaseSync(path.join(profile, 'data', 'team-collaboration', 'team.sqlite'), { readOnly: true });
      try {
        assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM project_members WHERE account = ?').get(analyst).count, 0);
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM artifacts').get().count, 2);
        assert.equal(db.prepare('SELECT status FROM tasks').get().status, 'approved');
        assert.equal(db.prepare('SELECT token_hash FROM accounts WHERE account = ?').get(analyst).token_hash, hash(analystToken));
      } finally { db.close(); }
      return { persistent: true, accessRevoked: true, sqliteIntegrity: 'ok', layouts };
    });

    report.status = 'passed';
  } catch (error) {
    report.status = 'failed';
    report.stage = stage;
    report.error = error.message;
    if (page) {
      report.view = await get('({team:document.querySelector(".team-panel")?.innerText,heading:document.title})').catch(() => null);
    }
    process.exitCode = 1;
    console.error(error.stack);
  } finally {
    if (child) await close().catch(error => { report.shutdownError = error.message; process.exitCode = 1; });
    if (createdEvidence) await fs.writeFile(reportFile, json(report, null, 2) + '\n', { flag: 'wx' });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
