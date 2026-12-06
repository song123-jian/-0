// Exercise the real CPU model and packaged toolchain through the installed or portable GUI.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const [portable, reportPath] = process.argv.slice(2, 4).map(p => path.resolve(p));
const scenarios = process.argv.slice(4);
const upgradeSetup = scenarios.find(flag => flag.startsWith('--upgrade-setup='))?.slice('--upgrade-setup='.length);
const upgradeVersion = scenarios.find(flag => flag.startsWith('--upgrade-version='))?.slice('--upgrade-version='.length);
const resumeReportPath = scenarios.find(flag => flag.startsWith('--resume-report='))?.slice('--resume-report='.length);
const knownFlags = ['--workspace-default', '--resume-after-edit', '--first-chat', '--discover-defect', '--local-roles', '--bundled-only'];
if (!portable || !reportPath || scenarios.some(flag => !knownFlags.includes(flag) && !/^--(?:upgrade-(?:setup|version)|resume-report)=.+/.test(flag))
    || (scenarios.some(flag => flag.startsWith('--upgrade-')) && (!upgradeSetup || !upgradeVersion || !scenarios.includes('--resume-after-edit')))
    || (resumeReportPath && !upgradeSetup)) {
  throw Error('Usage: node tests/offline-project-ui.cjs <app-with-adjacent-model.exe> <report.json> [--workspace-default] [--resume-after-edit] [--first-chat] [--discover-defect] [--local-roles] [--bundled-only] [--upgrade-setup=<setup.exe> --upgrade-version=<version> [--resume-report=<stopped-run.json>]]');
}
const workspaceDefault = scenarios.includes('--workspace-default');
const resumeAfterEdit = scenarios.includes('--resume-after-edit');
const firstChat = scenarios.includes('--first-chat');
const discoverDefect = scenarios.includes('--discover-defect');
const localRoles = scenarios.includes('--local-roles');
const roleTimeoutMs = 20 * 60_000;

const quote = JSON.stringify;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const input = '[aria-label="输入工作内容"]';
const before = 'module.exports = (a, b) => a - b;\n';
const tests = `const { test } = require('node:test');
const assert = require('node:assert/strict');
const add = require('./calculator.cjs');
test('sum of positives', () => assert.equal(add(2, 3), 5));
test('sum across zero', () => assert.equal(add(-2, 3), 1));
test('identity with zero', () => assert.equal(add(0, 5), 5));
`;
const report = { status: '未测试', portable, environment: 'current Windows PC, new profile, local model only',
  permissionMode: workspaceDefault ? 'application default' : 'full access scoped to fixture', checks: [] };

async function run() {
  const seed = resumeReportPath ? JSON.parse(await fs.readFile(resumeReportPath, 'utf8')) : null;
  const temp = await fs.realpath(os.tmpdir());
  const fixture = seed ? await fs.realpath(seed.fixture) : await fs.mkdtemp(path.join(temp, 'scodex-offline-project-'));
  if (seed) {
    assert.equal(path.dirname(fixture), temp, 'Resume only the fixture from the original test run');
    assert.match(path.basename(fixture), /^scodex-offline-project-[a-z0-9]+$/i);
    assert.equal(seed.portable, portable);
    assert.equal(seed.processExited, true);
    assert.equal(seed.permissionMode, report.permissionMode);
  }
  const profile = path.join(fixture, 'profile');
  const project = path.join(fixture, 'calculator');
  const script = path.join(project, 'calculator.cjs');
  const testFile = path.join(project, 'calculator.test.cjs');
  if (!seed) {
    await fs.mkdir(project);
    if (!workspaceDefault) {
      const settings = path.join(project, '.scodex');
      await fs.mkdir(settings);
      await fs.writeFile(path.join(settings, 'codex-settings.json'), quote({
        sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: false, workspaceDependencies: true,
      }), { flag: 'wx' });
    }
    await fs.writeFile(script, before, { flag: 'wx' });
    await fs.writeFile(testFile, tests, { flag: 'wx' });
    const baseline = spawnSync(process.execPath, ['--test', testFile], { cwd: project, windowsHide: true, encoding: 'utf8' });
    if (baseline.error) throw baseline.error;
    assert.equal(baseline.status, 1, 'The original tests must report the defect before the task');
    assert.match(baseline.stdout, /^(?:#|ℹ) fail 3$/mu);
    report.baseline = { exitCode: baseline.status, failedTests: 3, node: process.version, guidedFix: !discoverDefect };
  }
  report.fixture = fixture;
  report.sha256 = sha256(await fs.readFile(portable));
  report.originalTestSha256 = sha256(await fs.readFile(testFile));
  if (seed) {
    const previousUpgrade = seed.upgrade?.setupExitCode === 0 && seed.upgrade.version === seed.upgrade.expectedVersion ? seed.upgrade : null;
    assert.equal(report.sha256, previousUpgrade?.newProgramSha256 || seed.sha256,
      'The installed build must match the recorded stopping point or its previous verified upgrade');
    assert.equal(report.originalTestSha256, seed.originalTestSha256);
    assert.equal(report.originalTestSha256, sha256(tests));
    assert.equal(seed.baseline.exitCode, 1);
    assert.equal(seed.baseline.failedTests, 3);
    assert.equal(await fs.readFile(script, 'utf8'), before.replace('a - b', 'a + b'));
    report.baseline = seed.baseline;
    report.version = previousUpgrade?.version || seed.version;
    report.model = seed.model;
    report.resumeReport = path.resolve(resumeReportPath);
    report.metrics = seed.metrics;
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/(?:^PATH$|^CODEX_|^SCODEX_|^PORTABLE_EXECUTABLE_|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|ACCESS_KEY|PRIVATE_KEY)/i.test(key)));
  env.Path = [path.join(process.env.SystemRoot, 'System32'), process.env.SystemRoot].join(';');
  if (scenarios.includes('--bundled-only')) {
    env.SCODEX_REFERENCE_HOME = path.join(fixture, 'reference');
    env.SCODEX_REFERENCE_AGENTS_HOME = path.join(fixture, 'agents');
    report.environment += ', fixture-only reference capability roots';
  }
  let proc, ws, page;
  const state = () => page.evaluate('window.scodex.getAppState()');
  const click = (selector, label) => wait(() => page.evaluate(`(() => {
    const item = [...document.querySelectorAll(${quote(selector)})].find(element => ${label ? 'element.textContent.trim() === ' + quote(label) : 'true'});
    if (!item || item.disabled) return false;
    item.click(); return true;
  })()`), 'Click ' + (label || selector));
  const set = (selector, value) => page.evaluate(`(() => {
    const item = document.querySelector(${quote(selector)});
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(item), 'value').set.call(item, ${quote(value)});
    item.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  async function launch() {
    const port = await freePort();
    proc = spawn(portable, ['--user-data-dir=' + profile, '--remote-debugging-port=' + port, '--disable-gpu',
      '--disable-renderer-backgrounding', '--disable-background-timer-throttling'], {
      cwd: fixture, env, windowsHide: true, stdio: 'ignore',
    });
    const target = await wait(async () => {
      if (proc.exitCode !== null) throw Error('Portable launcher exited ' + proc.exitCode);
      const targets = await fetch('http://127.0.0.1:' + port + '/json/list').then(res => res.json());
      return targets.find(item => item.type === 'page' && item.url.startsWith('file:'));
    }, 'Portable desktop renderer', 100000);
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await once(ws, 'open');
    page = connect(ws);
    await wait(() => page.evaluate(`Boolean(window.scodex && document.querySelector(${quote(input)}))`), 'Workbench ready');
  }
  async function quit() {
    if (!page) return;
    if (proc.exitCode === null) {
      await page.evaluate('document.querySelector(\'[aria-label="停止生成"]\')?.click()').catch(() => {});
      await wait(() => page.evaluate('!document.querySelector(\'[aria-label="停止生成"]\')'), 'Fixture task stopped before exit');
      await page.evaluate('void window.scodex.quitApp().catch(() => {})').catch(() => {});
      await wait(() => proc.exitCode !== null, 'Portable application exited', 25000);
    }
    ws.close();
    page = ws = null;
  }
  const listen = () => page.evaluate(`window.__offlineEvents = []; window.scodex.onChatEvent(event => {
    if (['request-metrics', 'operation', 'complete', 'error', 'cancelled'].includes(event.type)) window.__offlineEvents.push(event);
  })`);
  const finished = () => wait(() => page.evaluate(`window.__offlineEvents.findLast(event =>
    ['complete', 'error', 'cancelled'].includes(event.type)
    || (event.type === 'operation' && event.operation.name === 'run_command'
      && event.operation.status === 'failed'
      && /缺少支持 MXC 的 Codex CLI|缺少 Scodex 随附的 Windows 命令隔离组件/.test(event.operation.output)))
  `), 'Local model completed project task', localRoles ? roleTimeoutMs : 480_000);
  const collect = async () => {
    const events = await page.evaluate('window.__offlineEvents?.splice(0) || []');
    (report.operations ||= []).push(...events.filter(event => event.type === 'operation' && event.operation.endedAt).map(event => event.operation));
    (report.metrics ||= []).push(...events.filter(event => event.type === 'request-metrics').map(event => ({
      route: event.executionRoute, status: event.status, firstTextMs: event.firstVisibleTextMs, delivery: event.delivery, durationMs: event.durationMs,
    })));
  };
  const findMessage = async id => (await state()).library.conversations
    .flatMap(chat => chat.messages || []).find(message => message.id === id && !message.pending);

  async function upgrade() {
    const setup = path.resolve(upgradeSetup);
    const files = ['conversations.json', 'settings.json', 'device-profile.json'];
    const profileFiles = await fs.readdir(path.join(profile, 'task-continuations'));
    const checkpoints = profileFiles.filter(file => file.endsWith('.bin'));
    assert.ok(checkpoints.length, 'The interrupted task has a persisted continuation');
    for (const file of checkpoints) files.push(path.join('task-continuations', file));
    const profileHashes = async () => Object.fromEntries(await Promise.all(files.map(async file =>
      [file, sha256(await fs.readFile(path.join(profile, file)))])));
    const saved = await profileHashes();
    const savedSource = sha256(await fs.readFile(script));
    const result = spawnSync(setup, ['/S', '/D=' + path.dirname(portable)], {
      // NSIS takes the final /D argument verbatim, so quote the executable explicitly.
      argv0: '"' + setup + '"', cwd: path.dirname(setup), env, windowsHide: true, windowsVerbatimArguments: true, timeout: 300_000,
    });
    report.upgrade = { setup, expectedVersion: upgradeVersion, setupExitCode: result.status, oldProgramSha256: report.sha256 };
    if (result.error) throw result.error;
    assert.equal(result.status, 0, 'The offline installer succeeds with a stopped task on disk');
    report.upgrade.newProgramSha256 = sha256(await fs.readFile(portable));
    assert.notEqual(report.upgrade.newProgramSha256, report.upgrade.oldProgramSha256);
    assert.deepEqual(await profileHashes(), saved, 'Offline setup leaves the saved settings, conversation, and continuation intact');
    assert.equal(sha256(await fs.readFile(script)), savedSource);
    assert.equal(sha256(await fs.readFile(testFile)), report.originalTestSha256);
    report.upgrade.unchangedProfileFiles = saved;
  }

  function assertStoppedOperations(operations) {
    const writes = operations.filter(operation => operation.name === 'edit_file' && operation.status === 'succeeded');
    assert.equal(writes.length, 1, 'Exactly one edit succeeded before cancellation');
    assert.equal(writes[0].path, script);
    const commands = operations.slice(operations.indexOf(writes[0]) + 1).filter(operation => operation.name === 'run_command');
    assert.ok(commands.every(operation => operation.status === 'cancelled' && operation.exitCode !== 0
      && operation.detail === 'node --test calculator.test.cjs'), 'No post-edit test finished before cancellation');
  }

  async function startProjectTask() {
    await launch();
    const opened = await state();
    report.version = opened.version;
    report.model = opened.model;
    assert.equal(opened.projects.length, 0);
    assert.equal(opened.cloudConnection.hasCredential, false);
    assert.equal(opened.localModelActive, true);
    assert.equal(opened.localModelAvailable, true);
    await wait(() => page.evaluate('document.querySelector(".top-status")?.innerText.includes("本地模型")'), 'Local route is shown');
    report.checks.push('automatic selection of packaged local model with an empty profile and no saved cloud credential');
    await click('.draft-project-trigger');
    await click('#draft-project-picker button', '新建项目');
    await set('[aria-label="项目名称"]', '本地项目验收');
    await click('.project-source-location > button');
    await click('.project-source-options button', '输入文件夹路径');
    await set('[aria-label="项目文件夹"]', project);
    await click('.project-editor-actions button', '创建项目');
    await wait(async () => (await state()).projects.some(item => item.path === project), 'Project persisted');
    await listen();
    let firstChatId;
    if (firstChat) {
      const marker = 'SCODEX_LOCAL_READY';
      await set(input, '请仅输出一行文本 ' + marker + '。无需调用工具。');
      await click('[aria-label="发送消息"]');
      const answer = await finished();
      assert.equal(answer.type, 'complete', answer.message);
      firstChatId = answer.requestId;
      await wait(async () => (await findMessage(firstChatId))?.content?.includes(marker), 'First local chat answer persisted');
      await page.evaluate('window.__offlineEvents.length = 0');
      report.checks.push('first project chat answered by the real local model before sending the repair task as the second message');
    }
    const repair = localRoles
      ? '修复原测试失败。依次执行四步：一，调用一次 subagent_start，role=evidence、mode=analysis、paths=["calculator.cjs"]，用 subagent_wait 获取 complete 结论。二，立刻使用 read_file 读取 calculator.test.cjs 和 calculator.cjs，依据原断言和源码哈希调用 edit_file。只修改 calculator.cjs。三，实际运行 node --test calculator.test.cjs。四，退出码为 0 后调用 subagent_start，role=review、mode=analysis、paths=["calculator.cjs"]，用 subagent_wait 获取复审结论。取证完成后直接执行第二步。'
      : discoverDefect
      ? '请定位并修复当前项目原有测试失败的原因。先读取 calculator.cjs，使用读文件返回的 hash 精确修改源码。只允许修改 calculator.cjs，保留测试文件。修改之后使用 run_command 执行 node --test calculator.test.cjs，最后简报真实结果。'
      : '请直接修复项目 calculator.cjs 的加法错误，并实际运行测试。先用 read_file 读取 calculator.cjs，使用返回的完整 hash 调用 edit_file 把 a - b 替换为 a + b。然后用 run_command 执行 node --test calculator.test.cjs。只修改 calculator.cjs，最后简报真实测试结果。';
    await set(input, repair);
    await click('[aria-label="发送消息"]');
    if (!resumeAfterEdit) return { firstChatId };

    const edit = await wait(() => page.evaluate(`window.__offlineEvents.find(event =>
      (event.type === 'operation' && event.operation.name === 'edit_file' && event.operation.status === 'succeeded')
        || ['complete', 'error', 'cancelled'].includes(event.type))`),
    'The local model finished the edit', localRoles ? roleTimeoutMs : 160000);
    assert.equal(edit.type, 'operation', edit.message || 'The task ended before editing');
    await click('[aria-label="停止生成"]');
    const interrupted = await finished();
    await collect();
    assert.equal(interrupted.type, 'cancelled');
    assertStoppedOperations(report.operations);
    await wait(async () => (await findMessage(interrupted.requestId))?.cancelled, 'Stopped task persisted');
    await quit();
    return { firstChatId, interrupted };
  }

  async function readStoppedTask() {
    const library = JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8'));
    const saved = library.conversations.find(chat => chat.id === library.activeId);
    const stopped = saved?.messages.filter(message => message.role === 'assistant' && message.cancelled);
    assert.equal(stopped?.length, 1, 'The fixture must contain exactly one stopped task');
    if (seed.interruptedRequestId) assert.equal(stopped[0].id, seed.interruptedRequestId);
    const originalStop = seed.operations.findIndex(operation => operation.name === 'task_resume');
    assertStoppedOperations(originalStop < 0 ? seed.operations : seed.operations.slice(0, originalStop));
    assert.equal(stopped[0].operations.filter(operation => operation.name === 'edit_file'
      && operation.status === 'succeeded' && operation.path === script).length, 1);
    report.operations = stopped[0].operations;
    const firstChat = saved.messages.find(message => message.role === 'assistant' && message.content?.includes('SCODEX_LOCAL_READY'));
    if (firstChat) report.checks.push('the first chat was recovered from the same on-disk conversation before upgrading');
    return { firstChatId: firstChat?.id, interrupted: { requestId: stopped[0].id } };
  }

  try {
    const { firstChatId, interrupted } = await (seed ? readStoppedTask() : startProjectTask());
    if (interrupted) {
      report.interruptedRequestId = interrupted.requestId;
      if (upgradeSetup) await upgrade();
      await launch();
      if (upgradeSetup) {
        report.upgrade.version = (await state()).version;
        assert.equal(report.upgrade.version, upgradeVersion);
      }
      assert.equal((await findMessage(interrupted.requestId))?.cancelled, true);
      await listen();
      await click('[aria-label="接续已停止的任务"]');
      report.checks.push('stopped after the edit; the same stopped turn was loaded and continued after restart');
    }
    const priorOperationCount = report.operations?.length || 0;
    const outcome = await finished();
    await collect();
    report.outcome = { status: outcome.type, message: outcome.message || outcome.operation?.output };
    assert.equal(outcome.type, 'complete', report.outcome.message);
    if (interrupted) {
      report.resumedRequestId = outcome.requestId;
      assert.equal(outcome.requestId, interrupted.requestId);
      assert.equal(report.operations.filter(operation => operation.name === 'edit_file' && operation.status === 'succeeded').length, 1);
    }
    report.repairedSource = await fs.readFile(script, 'utf8');
    report.finalTestSha256 = sha256(await fs.readFile(testFile));
    assert.equal(report.finalTestSha256, report.originalTestSha256);
    assert.equal(report.repairedSource, before.replace('a - b', 'a + b'));
    assert.ok(report.metrics.some(event => event.route === 'decoder-only' && event.status === 'succeeded'));
    for (const name of ['read_file', 'edit_file', 'run_command']) assert.ok(report.operations.some(event => event.name === name && event.status === 'succeeded'), 'Missing successful ' + name);
    const write = report.operations.findIndex(operation => operation.name === 'edit_file' && operation.status === 'succeeded');
    const testRun = report.operations.slice(write + 1).find(event => event.name === 'run_command'
      && event.status === 'succeeded' && event.detail === 'node --test calculator.test.cjs');
    assert.equal(testRun?.exitCode, 0, 'Actual Node test runner must exit successfully');
    assert.match(testRun.output, /^(?:#|ℹ) pass 3$/mu, 'Actual Node test runner must pass three assertions');
    assert.match(testRun.output, /^(?:#|ℹ) fail 0$/mu);
    report.verification = { exitCode: testRun.exitCode, passed: 3,
      startedBeforeThisRun: report.operations.indexOf(testRun) < priorOperationCount,
      endedAt: testRun.endedAt, operationId: testRun.id };
    if (localRoles) {
      const ops = report.operations;
      const successful = role => ops.findIndex(operation => operation.name === 'subagent.read_file'
        && operation.status === 'succeeded' && operation.detail.includes(role) && operation.path === script);
      const evidence = successful('模型4 · 取证');
      const review = successful('模型5 · 验收复审');
      assert.ok(evidence >= 0 && evidence < write, 'Model 4 must read the original source before the only write');
      assert.ok(review > ops.indexOf(testRun), 'Model 5 must read the changed source after the test');
      const delegations = ops.filter(operation => operation.name === 'subagent_start' && operation.status === 'succeeded');
      assert.deepEqual(delegations.map(operation => operation.title), ['模型4 · 取证', '模型5 · 验收复审']);
      assert.ok(!ops.some(operation => /^subagent\.(?:edit_file|write_file|run_command)$/.test(operation.name)), 'Delegated roles must stay read-only');
      const receipts = ops.flatMap((operation, index) => {
        if (!['subagent_wait', 'subagent_read'].includes(operation.name) || operation.status !== 'succeeded' || !operation.output) return [];
        try { return [{ index, ...JSON.parse(operation.output) }]; } catch { return []; }
      });
      const beforeWrite = receipts.find(receipt => receipt.role === 'evidence' && receipt.status === 'complete' && receipt.index < write);
      const afterTest = receipts.find(receipt => receipt.role === 'review' && receipt.status === 'complete' && receipt.index > ops.indexOf(testRun));
      assert.ok(beforeWrite?.result?.trim(), 'The evidence role must return a completed conclusion before the edit');
      assert.ok(afterTest?.result?.trim(), 'The review role must return a completed conclusion after the test');
      report.roleConclusions = [beforeWrite, afterTest];
      report.checks.push('both read-only roles returned completed conclusions on either side of the main model edit, restart and successful test');
    }
    await wait(async () => (await state()).library.conversations.some(chat => chat.messages?.some(message => message.id === outcome.requestId && !message.pending)), 'Saved task outcome');
    report.checks.push('real local model read and repaired the project; bundled Node passed three tests; test sources unchanged');
    await quit();
    await launch();
    const recovered = await state();
    if (firstChatId) assert.match((await findMessage(firstChatId))?.content || '', /SCODEX_LOCAL_READY/);
    assert.ok(recovered.library.conversations.some(chat => chat.messages?.some(message => message.id === outcome.requestId && !message.pending)));
    assert.equal(await fs.readFile(script, 'utf8'), before.replace('a - b', 'a + b'));
    report.checks.push('process restart preserved the chat and the repaired project');
    report.status = '成功';
  } catch (error) {
    report.status = '未测试（已执行，尚未通过验收）';
    report.error = error.message;
    if (page) {
      await collect().catch(() => {});
      report.renderer = await page.evaluate('document.querySelector(".message-list")?.innerText || document.querySelector("[role=alert]")?.innerText').catch(() => '');
      report.projectPaths = await state().then(value => value.projects.map(project => project.path)).catch(() => []);
    }
    throw error;
  } finally {
    try { await quit(); }
    finally {
      report.processExited = Boolean(proc && (proc.exitCode !== null || proc.signalCode !== null));
      await fs.writeFile(reportPath, quote(report, null, 2) + '\n', { flag: 'wx' });
    }
  }
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
