// Validate the home entry and a real offline document task on the installed workbench.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');
const { readOffice } = require('../electron/office-artifacts.cjs');

const [exeArg, outputArg, ...flags] = process.argv.slice(2);
const priorArgs = flags.filter(flag => /^--from=.+/.test(flag));
const benchmarkArgs = flags.filter(flag => /^--d01-cases=.+/.test(flag));
const bundledOnly = flags.includes('--bundled-only');
const editorOnly = flags.includes('--editor-only');
const stagedCitations = flags.includes('--staged-citations');
const reopenCitations = flags.includes('--reopen-citations');
const reopenBenchmarkSave = flags.includes('--reopen-d01-save');
const modes = Number(editorOnly) + Number(stagedCitations) + Number(reopenCitations) + Number(reopenBenchmarkSave);
if (!exeArg || !outputArg || priorArgs.length > 1 || (editorOnly || reopenCitations) && !priorArgs.length
    || stagedCitations && priorArgs.length || modes > 1
    || benchmarkArgs.length > 1 || benchmarkArgs.length && !bundledOnly
    || reopenBenchmarkSave && (!benchmarkArgs.length || !priorArgs.length)
    || benchmarkArgs.length && !reopenBenchmarkSave && (priorArgs.length || modes)
    || flags.length !== priorArgs.length + benchmarkArgs.length + Number(bundledOnly) + modes) {
  throw Error('Usage: node tests/offline-home-office-ui.cjs <formal-exe> <new-report.json> [--from=<prior-report.json>] [--bundled-only] [--editor-only|--staged-citations|--reopen-citations] [--d01-cases=<cases.json> [--reopen-d01-save]]');
}
const [priorArg] = priorArgs;
const [benchmarkArg] = benchmarkArgs;
const executable = path.resolve(exeArg), output = path.resolve(outputArg);
const json = JSON.stringify;
const composer = '[aria-label="输入工作内容"]';
const scene = '.workspace-home-scenes button';
const expectedScenes = ['日常办公', '代码开发', '设计创意', '生图生视频', '项目协作', '专业任务', '服务协作', '资料与知识'];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function run() {
  const prior = priorArg ? JSON.parse(await fs.readFile(path.resolve(priorArg.slice('--from='.length)), 'utf8')) : null;
  const benchmarkFile = benchmarkArg && path.resolve(benchmarkArg.slice('--d01-cases='.length));
  const benchmarkBytes = benchmarkFile && await fs.readFile(benchmarkFile);
  const benchmark = benchmarkBytes && JSON.parse(benchmarkBytes).cases.find(item => item.id === 'D01-04');
  if (benchmarkFile) {
    assert.equal(typeof benchmark?.prompt, 'string');
    assert.deepEqual(benchmark.inputs, ['inputs/notes.md', 'inputs/stock.csv']);
  }
  const temp = await fs.realpath(os.tmpdir());
  const fixture = prior ? await fs.realpath(prior.fixture) : await fs.mkdtemp(path.join(temp, 'scodex-home-office-'));
  if (prior) {
    assert.equal(prior.executable, executable);
    assert.equal(path.dirname(fixture), temp);
    assert.match(path.basename(fixture), /^scodex-home-office-[a-z0-9]+$/i);
  }
  const profile = path.join(fixture, 'profile'), project = path.join(fixture, 'project');
  const document = path.join(project, 'worklog.docx');
  const fixtures = new Map([
    ['notes.md', '# 盘点纪要\n复核编号 QX-2719，第二批待复核。\n'],
    ['stock.csv', '批次,数量\n第一批,13\n第二批,24\n'],
  ]);
  if (benchmark) {
    const fixtureRoot = path.dirname(benchmarkFile);
    const manifest = JSON.parse(await fs.readFile(path.join(fixtureRoot, 'input-hashes.json'), 'utf8'));
    assert.equal(digest(benchmarkBytes), manifest.items.find(item => item.file === path.basename(benchmarkFile))?.sha256);
    for (const input of benchmark.inputs) {
      const bytes = await fs.readFile(path.join(fixtureRoot, input));
      assert.equal(digest(bytes), manifest.items.find(item => item.file === input)?.sha256, input);
      fixtures.set(path.basename(input), new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    }
  }
  if (!prior) {
    await fs.mkdir(project);
    for (const [name, body] of fixtures) await fs.writeFile(path.join(project, name), body, { flag: 'wx' });
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/(?:^PATH$|^CODEX_|^SCODEX_|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|ACCESS_KEY|PRIVATE_KEY)/i.test(key)));
  env.Path = [path.join(process.env.SystemRoot, 'System32'), process.env.SystemRoot].join(';');
  if (bundledOnly) {
    env.SCODEX_REFERENCE_HOME = path.join(fixture, 'reference');
    env.SCODEX_REFERENCE_AGENTS_HOME = path.join(fixture, 'agents');
  }
  const report = { status: '未测试', executable, fixture, workspace: project,
    checks: prior?.checks || [], operations: prior?.operations || [], metrics: [] };
  if (benchmark) {
    report.benchmark = { caseId: benchmark.id, corpusSha256: digest(benchmarkBytes), promptSha256: digest(benchmark.prompt),
      attachments: Object.fromEntries([...fixtures].map(([name, body]) => [name, digest(body)])) };
  }
  if (reopenBenchmarkSave) {
    assert.equal(prior.status, '成功');
    assert.equal(prior.benchmark?.caseId, report.benchmark.caseId);
    assert.equal(prior.benchmark.corpusSha256, report.benchmark.corpusSha256);
    assert.equal(prior.benchmark.promptSha256, report.benchmark.promptSha256);
    assert.deepEqual(prior.benchmark.attachments, report.benchmark.attachments);
    assert.equal(prior.output?.path, document);
  }
  if (prior) {
    report.scenes = prior.scenes;
    report.priorReport = path.resolve(priorArg.slice('--from='.length));
  }
  if (bundledOnly) report.capabilityRoots = 'fixture-only reference capability roots';
  let child, socket, page;
  const state = () => page.evaluate('window.scodex.getAppState()');
  const click = (selector, label) => wait(() => page.evaluate('(() => { const button = [...document.querySelectorAll(' + json(selector)
    + ')].find(el => !el.disabled && ' + (label ? 'el.textContent.trim() === ' + json(label) : 'true')
    + '); if (!button) return false; button.click(); return true; })()'), label || selector);
  const set = (selector, value) => page.evaluate('(() => { const item = document.querySelector(' + json(selector)
    + '); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(item), "value").set.call(item, ' + json(value)
    + '); item.dispatchEvent(new Event("input", { bubbles: true })); })()');
  const ack = text => { report.checks.push(text); console.log(text); };

  async function launch() {
    const port = await freePort();
    child = spawn(executable, ['--user-data-dir=' + profile, '--remote-debugging-port=' + port, '--disable-gpu',
      '--disable-renderer-backgrounding', '--disable-background-timer-throttling'],
    { cwd: fixture, env, windowsHide: true, stdio: 'ignore' });
    const target = await wait(async () => (await fetch('http://127.0.0.1:' + port + '/json/list').then(res => res.json()))
      .find(item => item.type === 'page' && item.url.startsWith('file:')), 'Installed workbench page', 60_000);
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await once(socket, 'open');
    page = connect(socket);
    await wait(() => page.evaluate('Boolean(window.scodex && document.querySelector(' + json(composer) + '))'), 'Workbench ready');
  }

  async function quit() {
    if (page && child.exitCode === null && child.signalCode === null) {
      await page.evaluate('document.querySelector("[aria-label=停止生成]")?.click()').catch(() => {});
      await page.evaluate('void window.scodex.quitApp().catch(() => {})').catch(() => {});
      await wait(() => child.exitCode !== null || child.signalCode !== null, 'Workbench exited', 60_000);
    }
    socket?.close();
    socket = page = null;
  }

  async function setupOfficeScene() {
    await click('.draft-project-trigger');
    await click('#draft-project-picker button', '新建项目');
    await set('[aria-label="项目名称"]', '离线办公验收');
    await click('.project-source-location > button');
    await click('.project-source-options button', '输入文件夹路径');
    await set('[aria-label="项目文件夹"]', project);
    await click('.project-editor-actions button', '创建项目');
    await wait(async () => (await state()).projects.some(item => item.path === project), 'Project persisted');

    await page.command('Emulation.setDeviceMetricsOverride', { width: 1152, height: 768, deviceScaleFactor: 1, mobile: false });
    await wait(() => page.evaluate('document.querySelectorAll(' + json(scene) + ').length === 8'), 'Home scenes');
    const layout = await page.evaluate('[...document.querySelectorAll(' + json(scene)
      + ')].map(el => ({ label: el.textContent.trim(), width: el.offsetWidth, clipped: el.scrollWidth > el.clientWidth, tabIndex: el.tabIndex }))');
    assert.deepEqual(layout.map(item => item.label), expectedScenes);
    assert.ok(layout.every(item => item.width > 80 && !item.clipped && item.tabIndex === 0));
    await click(scene, '设计创意');
    await wait(() => page.evaluate('document.querySelector(' + json(composer) + ').value.includes(".pptx")'), 'Presentation selection');
    await click(scene, '日常办公');
    const taskTemplate = await page.evaluate('document.querySelector(' + json(composer) + ').value');
    assert.match(taskTemplate, /\.docx/);
    assert.doesNotMatch(taskTemplate, /\.pptx/);
    assert.equal(await page.evaluate('document.activeElement === document.querySelector(' + json(composer) + ')'), true);
    report.scenes = layout;
    ack('8 个首页按钮可见，设计和办公切换输出格式，办公入口聚焦输入框。');

    await page.evaluate('window.__homeFilePicker = false; document.querySelector("[aria-label=选择聊天附件]").addEventListener("click",'
      + ' event => { event.preventDefault(); window.__homeFilePicker = true; }, { once: true });');
    await click(scene, '资料与知识');
    assert.equal(await page.evaluate('window.__homeFilePicker'), true);
    const tree = await page.command('DOM.getDocument');
    const { nodeId } = await page.command('DOM.querySelector', { nodeId: tree.root.nodeId, selector: '[aria-label="选择聊天附件"]' });
    await page.command('DOM.setFileInputFiles', { nodeId, files: [...fixtures.keys()].map(name => path.join(project, name)) });
    await wait(() => page.evaluate('document.body.innerText.includes("notes.md") && document.body.innerText.includes("stock.csv")'), 'Two attachment names');
    ack('资料入口调用文件选择器，工作台接收了 Markdown 与 CSV。');
    if (benchmark) return benchmark.prompt;
    return taskTemplate + '\n整理两份附件的盘点信息。将复核编号、待办和两批数量合计写入 worklog.docx。'
      + (stagedCitations ? '这轮只保存正文。' : '最后增加“出处”小节，在 DOCX 正文逐条写明 notes.md 第 2 行、stock.csv 第 2 至 3 行。')
      + '创建后用 artifact_read 回读这个文档，最后简报。';
  }

  async function verifyDocument(withCitations = true) {
    const bytes = await fs.readFile(document);
    const parsed = await readOffice(bytes, document);
    assert.equal(parsed.editable, true);
    for (const value of [/QX-2719/u, /37/u, /待复核/u]) assert.match(parsed.text, value);
    const notesCitation = /notes\.md.*?第[ \t]*2[ \t]*行/u.test(parsed.text);
    const stockRange = /stock\.csv.*?第[ \t]*2[ \t]*(?:至|[-–到])[ \t]*3[ \t]*行/u.test(parsed.text);
    const stockLine2 = /stock\.csv.*?第[ \t]*2[ \t]*行/u.test(parsed.text);
    const stockLine3 = /stock\.csv.*?第[ \t]*3[ \t]*行/u.test(parsed.text);
    assert.equal(notesCitation, withCitations, 'The document citation refers to notes.md line 2');
    if (withCitations) {
      assert.ok(stockRange || (stockLine2 && stockLine3), 'The document cites both data rows in stock.csv');
    } else {
      assert.equal(stockRange || stockLine2 || stockLine3, false, 'The first draft has no stock.csv citations');
    }
    for (const [name, text] of fixtures) assert.equal(await fs.readFile(path.join(project, name), 'utf8'), text);
    return { text: parsed.text, output: { path: document, sha256: digest(bytes), bytes: bytes.length, editable: true } };
  }

  const preview = '.document-preview-dialog[open]';
  async function verifyBenchmarkPreview() {
    await click('[aria-label="查看任务结果"]');
    await click('[aria-label="任务产物"] button[title="worklog.docx"]');
    await click('[aria-label="产物预览"] .task-result-actions button', '预览文档');
    const body = await wait(() => page.evaluate('document.querySelector(' + json(preview + ' iframe')
      + ')?.srcdoc'), 'Open DOCX from task results');
    for (const text of ['QX-2719', '37', 'notes.md', 'stock.csv']) assert.ok(body.includes(text), text);
    await click('[aria-label="关闭文档预览"]');
    report.benchmark.openedFromResults = true;
    report.benchmark.previewVerifiedAt = new Date().toISOString();
  }

  async function verifyBenchmarkSave(chat) {
    const request = chat?.messages.find(message => message.id === prior.benchmark.requestId);
    assert.ok(request && !request.pending, 'Open the same completed benchmark conversation');
    const source = (await verifyDocument()).output;
    assert.equal(source.sha256, prior.output.sha256);
    const destination = path.join(path.dirname(output), path.parse(output).name + '.docx');
    assert.notEqual(destination, document);
    await assert.rejects(fs.lstat(destination), { code: 'ENOENT' });
    await verifyBenchmarkPreview();
    await click('[aria-label="产物预览"] .task-result-actions button', '另存为');
    const helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
      '-File', path.join(__dirname, 'task-result-save-dialog.ps1'), '-TargetPid', String(child.pid),
      '-Action', 'Save', '-Destination', destination], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let dialogError = '';
    helper.stderr.on('data', bytes => { dialogError += bytes.toString('utf8'); });
    helper.stdout.resume();
    const timer = setTimeout(() => helper.kill(), 20_000);
    try {
      const [code] = await once(helper, 'close');
      assert.equal(code, 0, dialogError);
    } finally { clearTimeout(timer); }
    await wait(() => page.evaluate('document.querySelector(\'[aria-label="产物预览"] [role="status"]\')?.textContent.includes("已保存副本")'), 'Saved copy confirmation');
    const bytes = await fs.readFile(destination);
    assert.equal(digest(bytes), source.sha256, 'The result page copy contains the actual saved document');
    assert.equal((await verifyDocument()).output.sha256, source.sha256, 'Saving a copy preserves the original document and attachments');
    report.output = source;
    report.benchmark.requestId = request.id;
    report.benchmark.originalConversationReopened = true;
    report.benchmark.savedCopy = { path: destination, sha256: digest(bytes), bytes: bytes.length };
    ack('从原任务结果页通过系统另存，副本与原 DOCX 摘要相同，原附件未变。');
    report.status = '成功';
  }
  const documentBody = preview + ' .document-content-editor > section:last-of-type textarea';

  async function openDocument() {
    await wait(() => page.evaluate('(() => { const writes = [...document.querySelectorAll(\'details[data-operation-name="artifact_write"].succeeded\')];'
      + ' const row = writes.find(item => item.querySelector(".agent-operation-path")?.textContent.trim() === ' + json(document) + ');'
      + ' if (!row) return false; for (let item = row; item; item = item.parentElement.closest("details")) {'
      + ' if (!item.open) item.querySelector(":scope > summary").click(); }'
      + ' row.querySelector("button.text-tool").click(); return true; })()'), 'Open the saved document from its chat operation');
    await wait(() => page.evaluate('Boolean(document.querySelector(' + json(documentBody) + '))'), 'Editable DOCX preview');
  }

  async function verifyReopenedCitations(priorChat) {
    const reads = prior.operations.filter(operation => operation.name === 'artifact_read'
      && operation.status === 'succeeded' && operation.path === document);
    assert.ok(reads.length >= 2 && reads[0].output?.trim(), 'Prior run read both document revisions');
    const original = reads[0].output.trim();
    const final = reads.at(-1);
    assert.equal(priorChat.messages[1].id, prior.firstRequestId);
    const citationTurn = priorChat.messages.find(message => message.operations?.some(operation => operation.id === final.id));
    assert.ok(citationTurn, 'The final read belongs to the same saved chat');
    assert.ok(citationTurn.operations.some(operation => operation.name === 'artifact_write'
      && operation.status === 'succeeded' && operation.path === document), 'The model saved the citations in this turn');
    const saved = await verifyDocument();
    assert.equal(saved.text.trim(), final.output.trim());
    assert.ok(saved.text.trim().startsWith(original), 'The source notes were added without changing the original body');
    assert.notEqual(saved.output.sha256, prior.originalOutputSha256);
    await openDocument();
    const text = await page.evaluate('document.querySelector(' + json(documentBody) + ').value');
    assert.match(text, /notes\.md.*第\s*2\s*行/u);
    assert.match(text, /stock\.csv.*第\s*2\s*至\s*3\s*行/u);
    assert.equal((await verifyDocument()).output.sha256, saved.output.sha256);
    report.output = saved.output;
    report.reopenedTurn = { chatId: priorChat.id, requestId: citationTurn.id, readOperationId: final.id,
      messages: priorChat.messages.length, replyFinishedInPriorRun: prior.status === '成功' };
    ack('重开后从同一会话打开模型补齐出处的 DOCX。原正文、两条出处及原始资料回读一致。');
    report.status = '成功';
  }

  async function verifyDocumentEditor(priorChat) {
    report.editorOnly = true;
    const original = await fs.readFile(document);
    assert.equal(digest(original), prior.originalOutputSha256, 'The test edits the last verified version of the original fixture only');
    const originalText = (await readOffice(original, document)).text.trim();
    await openDocument();
    const value = () => page.evaluate('document.querySelector(' + json(documentBody) + ').value');
    const sources = '\n\n出处\n\nnotes.md 第 2 行\n\nstock.csv 第 2 至 3 行';
    await set(documentBody, (await value()) + sources);
    await click(preview + ' footer button', '保存文档');
    await wait(async () => digest(await fs.readFile(document)) !== digest(original), 'Editor saved the new document');
    const saved = await verifyDocument();
    assert.ok(saved.text.trim().startsWith(originalText), 'The edited document retains its original content');
    report.output = saved.output;
    await quit();
    await launch();
    assert.equal((await state()).library.activeId, priorChat.id);
    await openDocument();
    assert.ok((await value()).endsWith(sources), 'Both citations appear in the reopened editor');
    assert.equal((await verifyDocument()).output.sha256, saved.output.sha256);
    ack('从原会话打开 DOCX，在工作台内补入两条出处并保存。重开后出处、原文和资料均保留。');
    report.status = '成功';
  }

  const citationsTask = '请在本次会话已生成的 worklog.docx 中补上出处。'
    + '先 artifact_read 读取文件，使用返回的哈希通过 artifact_write 更新同一个文件，保留原文档所有内容。'
    + '在文档末尾新增“出处”章节，正文必须逐字包含两条：notes.md 第 2 行；stock.csv 第 2 至 3 行。'
    + '再用 artifact_read 回读该文件确认两条出处均已写入。';

  async function collectTurn() {
    const events = await page?.evaluate('window.__homeEvents?.filter(event => event.type === "operation" || event.type === "request-metrics") || []').catch(() => []) || [];
    const runtimeOperations = events.filter(event => event.type === 'operation' && event.operation.endedAt).map(event => event.operation);
    const operationIds = new Set(report.operations.map(operation => operation.id));
    const metrics = events.filter(event => event.type === 'request-metrics').map(event => ({
      status: event.status, executionRoute: event.executionRoute, httpStatus: event.httpStatus, networkErrorCode: event.networkErrorCode,
      firstByteMs: event.firstByteMs, firstToolCallMs: event.firstToolCallMs, firstTextMs: event.firstTextMs,
      responseHeadersMs: event.responseHeadersMs, durationMs: event.durationMs, contextCompression: event.contextCompression,
    }));
    report.operations.push(...runtimeOperations.filter(operation => !operationIds.has(operation.id)));
    if (metrics.length) report.metrics.push(metrics);
    return runtimeOperations;
  }

  async function submit(task) {
    await page.evaluate('window.__homeEvents.length = 0');
    await set(composer, task);
    if (benchmark) report.benchmark.submittedAt = new Date().toISOString();
    await click('[aria-label="发送消息"]');
    const final = await wait(() => page.evaluate('(() => { const approval = document.querySelector(".agent-approval");'
      + ' const approve = approval?.querySelector(".agent-approval-actions .primary-button");'
      + ' if (approve && !approve.disabled && approval.innerText.includes("保存办公成品")'
      + ' && approval.querySelector(".agent-operation-path")?.textContent.trim() === ' + json(document) + ') approve.click();'
      + ' return window.__homeEvents.find(e => ["complete", "error", "cancelled"].includes(e.type)); })()'),
    'Bundled model generated and checked the document', 420_000);
    const operations = await collectTurn();
    await page.evaluate('window.__homeEvents.length = 0');
    assert.equal(final.type, 'complete', final.message);
    const writeIndex = operations.findIndex(op => ['artifact_write', 'artifact_patch'].includes(op.name)
      && op.status === 'succeeded' && op.path === document);
    assert.ok(writeIndex >= 0, 'The current turn saved the real document');
    if (benchmark) {
      report.benchmark.requestId = final.requestId;
      report.benchmark.firstCommittedAt = operations[writeIndex].endedAt;
      report.benchmark.terminalAt = new Date().toISOString();
    }
    assert.ok(operations.slice(writeIndex + 1).some(op => op.name === 'artifact_read'
      && op.status === 'succeeded' && op.path === document), 'The current turn read back the saved document');
    await wait(async () => (await state()).library.conversations.some(chat =>
      chat.messages.some(message => message.id === final.requestId && !message.pending)), 'Document task persisted');
    return final;
  }

  try {
    await launch();
    const opened = await state();
    report.version = opened.version;
    report.executableSha256 = digest(await fs.readFile(executable));
    assert.equal(opened.model, 'Qwen3-4B');
    assert.equal(opened.localModelActive, true);
    if (benchmark) report.benchmark.model = opened.model;
    assert.equal(opened.cloudConnection.hasCredential, false);
    if (bundledOnly) {
      const skills = await page.evaluate('window.scodex.listSkills().then(items => items.map(({ id, name, originScope }) => ({ id, name, originScope })))');
      for (const name of ['documents', 'presentations', 'evidence-analysis']) {
        assert.ok(skills.some(item => item.name === name && item.id.startsWith('bundled:')),
          'The installed program provides the native ' + name + ' skill');
      }
      assert.ok(skills.every(item => item.originScope === 'bundled'), 'No host skill sources entered the test project');
      report.skillSources = skills;
    }
    const priorChat = prior ? opened.library.conversations.find(chat => chat.id === opened.library.activeId) : null;
    if (prior) {
      assert.equal(prior.executableSha256, report.executableSha256);
      assert.ok(priorChat?.messages.some(message => message.operations?.some(operation => operation.name === 'artifact_write'
        && operation.status === 'succeeded' && operation.path === document)), 'The previous document is from this project task');
      const bytes = await fs.readFile(document);
      assert.equal((await readOffice(bytes, document)).editable, true);
      report.originalOutputSha256 = digest(bytes);
    }
    if (editorOnly) {
      await verifyDocumentEditor(priorChat);
      return;
    }
    if (reopenCitations) {
      await verifyReopenedCitations(priorChat);
      return;
    }
    if (reopenBenchmarkSave) {
      await verifyBenchmarkSave(priorChat);
      return;
    }
    const task = prior ? citationsTask : await setupOfficeScene();
    await page.evaluate('window.__homeEvents = []; window.scodex.onChatEvent(event => window.__homeEvents.push(event))');
    let final = await submit(task);
    let original, originalChatId = priorChat?.id;
    if (stagedCitations) {
      const first = await verifyDocument(false);
      original = first.text.trim();
      originalChatId = (await state()).library.activeId;
      report.firstRequestId = final.requestId;
      report.originalOutputSha256 = first.output.sha256;
      ack('已保存并回读盘点正文。继续在同一会话自动补充出处。');
      final = await submit(citationsTask);
    }
    const saved = await verifyDocument();
    report.output = saved.output;
    if (benchmark) await verifyBenchmarkPreview();
    if (original) {
      assert.ok(saved.text.trim().startsWith(original), 'The citation edit retains the original body');
      assert.notEqual(saved.output.sha256, report.originalOutputSha256);
    }
    await wait(async () => (await state()).library.conversations.some(chat => (!originalChatId || chat.id === originalChatId)
      && chat.messages.some(message => message.id === final.requestId && !message.pending)), 'Document task persisted in the original chat');
    await quit();
    await launch();
    assert.ok((await state()).library.conversations.some(chat => chat.messages.some(message => message.id === final.requestId)));
    assert.equal(digest(await fs.readFile(document)), report.output.sha256);
    if (benchmark) report.benchmark.originalConversationReopened = true;
    ack('重开后保留原任务和可编辑 DOCX，原资料内容一致。');
    report.status = '成功';
  } catch (error) {
    report.status = '未测试（已执行，尚未通过验收）';
    report.error = error.message;
    await collectTurn();
    throw error;
  } finally {
    try { await quit(); }
    finally { await fs.writeFile(output, json(report, null, 2) + '\n', { flag: 'wx' }); }
  }
}

run().catch(error => { console.error(error.message); process.exitCode = 1; });
