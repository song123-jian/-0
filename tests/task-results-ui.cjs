// The packaged app performs all UI, tool execution, disk and storage operations.
// Only completion and image service replies are supplied by the loopback fixture.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const ExcelJS = require('exceljs');
const { crc32, deflateSync } = require('node:zlib');
const { readOffice } = require('../electron/office-artifacts.cjs');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');
const { version } = require('../package.json');

const releaseRoot = path.join(__dirname, '..', 'release');
const executableIn = suffix => path.join(releaseRoot, 'Scodex-Workbench-' + version + suffix, 'win-unpacked', 'Scodex工作台.exe');
const verifiedExecutable = executableIn('-verified');
const executable = path.resolve(process.env.SCODEX_RESULTS_EXE || (existsSync(verifiedExecutable) ? verifiedExecutable : executableIn('')));
const output = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'scodex-results-evidence-' + randomUUID()));
const compactOnly = process.env.SCODEX_RESULTS_SCOPE === 'compact';
const officeEditOnly = process.env.SCODEX_RESULTS_SCOPE === 'office-edit';
const officeTemplate = process.env.SCODEX_RESULTS_SCOPE === 'office-template' ? require('./office-template-results-fixture.cjs') : null;
const checkLocalProfile = process.env.SCODEX_RESULTS_LOCAL_PROFILE === '1';
const report = { status: 'running', version, executable, scope: officeTemplate ? 'office-template' : officeEditOnly ? 'office-edit' : compactOnly ? 'compact' : 'results', checks: [], modelService: 'controlled loopback' };
const json = JSON.stringify;
const composer = 'textarea[aria-label="输入工作内容"]';
const panel = '.task-results';
const list = '[aria-label="任务产物"]';
const detail = '[aria-label="产物预览"]';
const row = '[aria-label="任务变更"] li:first-child';
const primary = 'results-chat-a', empty = 'results-chat-empty', secondary = 'results-chat-b';
const files = { md: '工作摘要.md', docx: '经营报告.docx', pptx: '经营简报.pptx', xlsx: '销量.xlsx', png: '交付示意.png', cmd: '命令核对.txt', next: '补充说明.md', other: '乙项目结果.txt' };
const body = '正文核对：新客转化追踪';
const replyText = '交付核对已完成。参考链接：[外部资料](ghost.pdf)。';
const firstPrompt = '请生成门店经营文档、演示文稿、表格、图片、Markdown，并运行项目内核对命令。';
const followPrompt = '请继续当前任务，补一份 Markdown 说明。';
const otherPrompt = '请在乙项目中整理并保存一份独立的文本结果。';
const reusePrompt = '请只总结附件正文和图片的内容。';
const spec = { title: '门店交付核对', sections: [{ heading: '经营结果', paragraphs: [body] }] };
const write = (path, content) => ['write_file', { path, expected_hash: 'new', content }];
const spreadsheet = ['spreadsheet_edit', { path: files.xlsx, expected_hash: 'new', operations: [{ type: 'set_cells', cells: [{ address: 'A1', value: '销量验收' }, { address: 'B1', value: 42 }] }] }];
const read = (tool, path) => [tool, { path }];
const readSpreadsheet = read('spreadsheet_read', files.xlsx);
const mainPlan = compactOnly ? [spreadsheet, readSpreadsheet] : [
  write(files.md, '# ' + body + '\n\n本机验收正文。\n'),
  ...[files.docx, files.pptx].map(path => ['artifact_write', { path, expected_hash: 'new', spec }]),
  spreadsheet,
  ['artifact_image', { path: files.png, size: '1024x1024', prompt: '生成一张用于结果预览测试的纯色示意图' }],
  ['run_command', { command: "Set-Content -LiteralPath '" + files.cmd + "' -Value @('SCODEX_RESULT_FROM_COMMAND', [IO.Path]::GetTempPath(), $env:TEMP, $env:TMP) -Encoding UTF8", timeout_ms: 12000 }],
  read('read_file', files.md),
  read('artifact_read', files.docx),
  read('artifact_read', files.pptx),
  readSpreadsheet,
  read('read_file', files.cmd),
  read('image_read', files.png),
];
const plans = new Map([
  [firstPrompt, mainPlan],
  [reusePrompt, []],
  [followPrompt, [write(files.next, '继续当前任务后的交付。\n'), read('read_file', files.next)]],
  [otherPrompt, [write(files.other, '乙项目独立结果。\n'), read('read_file', files.other)]],
]);
if (officeTemplate) plans.set(officeTemplate.prompt, officeTemplate.plan);

function fixturePng() {
  function chunk(name, data) {
    const header = Buffer.alloc(8), tail = Buffer.alloc(4);
    header.writeUInt32BE(data.length);
    header.write(name, 4);
    tail.writeUInt32BE(crc32(Buffer.concat([header.subarray(4), data])));
    return Buffer.concat([header, data, tail]);
  }
  const size = Buffer.alloc(13);
  size.writeUInt32BE(32);
  size.writeUInt32BE(20, 4);
  size[8] = 8;
  size[9] = 6;
  const pixels = Buffer.alloc(129 * 20, 240);
  for (let position = 0; position < pixels.length; position += 129) pixels[position] = 0;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', size), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

let fixture, profile, profileHome, child, socket, cdp, server, modelError;
let localProfileConfig;
const toolCounts = new Map();
let chatRequests = 0;
let reusedImageUrl;
const checkbox = name => list + ' input[aria-label=' + json('选择产物 ' + name) + ']';
const selection = '[aria-label="添加选中的产物"]';
const draftFiles = '[aria-label="待发送附件"]';
const draftImages = '[aria-label="待发送图片"]';
const userContentText = content => typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter(part => part.type === 'text').map(part => part.text).join('\n') : '';
const state = () => cdp.evaluate('window.scodex.getAppState()');
const sha = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
const visible = selector => cdp.evaluate(`Boolean(document.querySelector(${json(selector)})?.getClientRects().length)`);
const text = selector => cdp.evaluate(`document.querySelector(${json(selector)})?.textContent || ''`);
const check = async (label, action) => {
  report.stage = label;
  const detail = await action();
  report.checks.push({ label, status: 'passed', ...(detail && { detail }) });
  console.log('PASS ' + label);
};

async function click(selector, label) {
  await wait(() => cdp.evaluate(`(() => {
    const el = [...document.querySelectorAll(${json(selector)})].find(item => item.getClientRects().length && (!${json(label || '')} || item.textContent.trim() === ${json(label || '')}));
    if (!el || el.disabled) return false;
    el.click(); return true;
  })()`), 'Click ' + (label || selector), 10_000);
}

async function operateSaveDialog(mode, destination = '') {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', path.join(__dirname, 'task-result-save-dialog.ps1'), '-TargetPid', String(child.pid), '-Action', mode];
  if (destination) args.push('-Destination', destination);
  const automation = spawn('powershell.exe', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  for (const stream of [automation.stdout, automation.stderr]) stream.on('data', chunk => { output += chunk; });
  const timer = setTimeout(() => automation.kill(), 20_000);
  try {
    const [code] = await once(automation, 'close');
    if (mode === 'Overwrite') report.nativeSaveConfirmation = output.trim();
    assert.equal(code, 0, output);
  } finally { clearTimeout(timer); }
}

async function viewport(width, height) {
  await cdp.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await wait(() => cdp.evaluate(`innerWidth === ${width} && innerHeight === ${height}`), 'Viewport ' + width);
}

async function launch(profileOverride = profile) {
  const port = await freePort();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/(?:^CODEX_|^SCODEX_|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|ACCESS_KEY|PRIVATE_KEY)/i.test(key)));
  const args = ['--remote-debugging-port=' + port, '--disable-gpu', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'];
  if (profileOverride) args.push('--user-data-dir=' + profileOverride, '--scodex-home=' + profileHome);
  child = spawn(executable, args, {
    cwd: path.dirname(executable), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...env, SCODEX_HOME: profileHome, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'rules') },
  });
  let stderr = '';
  child.stderr.on('data', data => { stderr = (stderr + data).slice(-3000); });
  const page = await wait(async () => {
    if (child.exitCode !== null || child.signalCode !== null) throw Error(stderr);
    return (await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json())).find(item => item.type === 'page' && item.url.startsWith('file:'));
  }, 'Packaged EXE', 30_000);
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await once(socket, 'open');
  cdp = connect(socket);
  socket.addEventListener('message', ({ data }) => {
    const event = JSON.parse(data);
    if (event.method === 'Page.javascriptDialogOpening') {
      cdp.command('Page.handleJavaScriptDialog', { accept: event.params.message.startsWith('撤销本次任务的文件修改？') }).catch(() => {});
    }
  });
  await cdp.command('Page.enable');
  await viewport(1440, 900);
  await wait(() => visible(composer), 'Composer');
}

async function quit() {
  if (!child) return;
  if (child.exitCode === null && child.signalCode === null) {
    if (cdp) await cdp.evaluate('window.scodex.quitApp()').catch(() => {});
    else child.kill();
    await wait(() => child.exitCode !== null || child.signalCode !== null, 'Packaged EXE shutdown', 12_000);
  }
  report.exit = { code: child.exitCode, signal: child.signalCode };
  socket?.close();
  child = socket = cdp = null;
}

async function model(request, response) {
  let raw = '';
  for await (const chunk of request) raw += chunk;
  if (request.url === '/v1/images/generations') {
    response.writeHead(200, { 'content-type': 'application/json' });
    return response.end(json({ data: [{ b64_json: fixturePng().toString('base64') }] }));
  }
  assert.equal(request.url, '/v1/chat/completions');
  chatRequests++;
  const { messages, tools } = JSON.parse(raw);
  // Image inspection can add a synthetic user message after the tool result.
  const last = messages.findLastIndex(message => message.role === 'user' && plans.has(userContentText(message.content)));
  assert.ok(last >= 0, 'Expected a recognized fixture prompt');
  const prompt = userContentText(messages[last].content);
  if (prompt === reusePrompt) {
    const contents = userContentText(messages[last - 1]?.content);
    for (const marker of [files.md, files.docx, body, '本机验收正文。']) assert.ok(contents.includes(marker), 'Missing attachment material: ' + marker);
    const images = messages[last].content.filter(part => part.type === 'image_url');
    assert.equal(images.length, 1);
    reusedImageUrl = images[0].image_url.url;
    assert.match(reusedImageUrl, /^data:image\/(?:png|jpeg|webp);base64,.+/);
  }
  const plan = plans.get(prompt);
  const returns = messages.slice(last + 1).filter(message => message.role === 'tool').map(message => JSON.parse(message.content));
  assert.ok(returns.every(value => value.ok !== false && !value.error), json(returns.filter(value => value.ok === false || value.error)));
  toolCounts.set(prompt, returns.length);
  const next = plan[returns.length];
  if (next) assert.ok(tools?.some(item => item.function?.name === next[0]), 'Missing tool ' + next[0]);
  let args = next?.[1];
  if (next?.[0] === 'artifact_patch') {
    const previous = returns.at(-1);
    assert.equal(previous.path, args.path);
    assert.match(previous.hash, /^[0-9a-f]{64}$/);
    args = { ...args, expected_hash: previous.hash };
  }
  const delta = next ? { tool_calls: [{ index: 0, id: 'call_' + randomUUID().replaceAll('-', ''), type: 'function', function: { name: next[0], arguments: json(args) } }] } : { content: replyText };
  response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
  response.end(`data: ${json({ choices: [{ delta }] })}\n\ndata: ${json({ choices: [{ delta: {}, finish_reason: next ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
}

async function fillComposer(prompt) {
  await cdp.evaluate(`document.querySelector(${json(composer)}).focus()`);
  await cdp.command('Input.insertText', { text: prompt });
}

async function send(chatId, prompt, { alreadyTyped = false } = {}) {
  if (!alreadyTyped) await fillComposer(prompt);
  await click('[aria-label="发送消息"]');
  let lastAnswer;
  const answer = await wait(async () => {
    if (modelError) throw modelError;
    const chat = (await state()).library.conversations.find(item => item.id === chatId);
    const last = chat?.messages.at(-1);
    if (last?.error) throw Error(last.error);
    if (chat?.messages.at(-2)?.content === prompt && last?.role === 'assistant' && !last.pending) {
      lastAnswer = last.content;
      if (lastAnswer === replyText) return last;
    }
    return null;
  }, 'Persisted answer ' + prompt, 60_000).catch(error => {
    if (lastAnswer !== undefined) error.message += ' | Finished content: ' + lastAnswer.slice(0, 400);
    throw error;
  });
  assert.equal(toolCounts.get(prompt), plans.get(prompt).length);
  return answer;
}

async function results() {
  await click('[aria-label="查看任务结果"]');
  await wait(() => visible(panel), 'Visible result panel');
}
async function selectChat(id) {
  await click(`[data-chat-id="${id}"]`);
  await wait(async () => (await state()).library.activeId === id && await visible(composer), 'Selected ' + id);
}
const listed = () => cdp.evaluate(`Array.from(document.querySelectorAll(${json(list + ' strong')}), el => el.textContent)`);
async function expectFiles(expected) {
  await wait(async () => json((await listed()).sort()) === json([...expected].sort()) && !await cdp.evaluate('document.querySelector(".task-results-status")?.textContent.includes("正在核对")'), 'Results ' + expected.join(', '));
}
async function pick(file) { await click(`${list} button[title="${file}"]`); }
async function back() { await click('.task-result-back'); }
const switchTo = change => click('.task-results-view:' + (change ? 'nth-child(2)' : 'first-child'));
async function previewOffice(name, verify = async () => {}, expectedText = body) {
  await pick(name);
  await click(detail + ' .task-result-actions button', '预览文档');
  await wait(() => visible('.document-preview-dialog[open]'), 'Office preview ' + name);
  assert.ok((await cdp.evaluate('document.querySelector(".document-preview-dialog iframe").srcdoc')).includes(expectedText));
  await verify();
  await click('[aria-label="关闭文档预览"]');
  await wait(() => cdp.evaluate('!document.querySelector(".document-preview-dialog")'), 'Closed Office preview ' + name);
  await back();
}
async function openTable() {
  await pick(files.xlsx);
  await click(detail + ' .task-result-actions button', '在表格中查看');
  await wait(() => visible('.table-view .spreadsheet'), 'Visible XLSX grid', 5000);
  assert.match(await text('.table-view .tool-heading'), /销量\.xlsx/);
  const cell = '.table-view input[aria-label="B1"]';
  assert.equal(await cdp.evaluate('document.querySelector(' + json(cell) + ')?.value'), '42');
}

async function main() {
  assert.equal(process.platform, 'win32');
  await fs.mkdir(output);
  fixture = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'scodex-results-ui-'));
  profile = path.join(fixture, 'profile');
  profileHome = path.join(fixture, 'home');
  const a = { id: 'result-alpha', name: '甲项目', path: path.join(fixture, 'alpha') };
  const b = { id: 'result-beta', name: '乙项目', path: path.join(fixture, 'beta') };
  for (const dir of [a.path, b.path, profile, profileHome, path.join(fixture, 'reference'), path.join(fixture, 'rules')]) await fs.mkdir(dir);
  const input = '用户资料.txt';
  await fs.writeFile(path.join(a.path, input), '受控输入。');
  await fs.writeFile(path.join(profileHome, 'codex-settings.json'), json({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, allowLocalBinding: true, workspaceDependencies: false }));
  await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: a.path, activeProjectId: a.id, projects: [a, b], preferences: { contextAccess: 'full', browserPanelOpen: false, closeConfirmation: 'never', trayEnabled: false, notifyOnComplete: false, notifyOnIssues: false, notifyOnQuestions: false } }));
  const now = new Date().toISOString();
  const chat = (id, projectId, title) => ({ id, projectId, title, mode: 'answer', messages: [], createdAt: now, updatedAt: now });
  await fs.writeFile(path.join(profile, 'conversations.json'), json({ version: 2, activeId: primary, conversations: [chat(primary, a.id, '任务成果验收'), chat(empty, a.id, '同项目空任务'), chat(secondary, b.id, '跨项目验收')] }));
  server = http.createServer((req, res) => model(req, res).catch(error => { modelError ??= error; res.writeHead(500); res.end(); }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  if (checkLocalProfile) {
    await check('显式资料路径优先于目录版配置', async () => {
      const file = path.join(path.dirname(executable), 'scodex-local-profile.json');
      const contents = json({ schema: 1, userDataDir: profile }) + '\n';
      await fs.writeFile(file, contents, { flag: 'wx' });
      localProfileConfig = { file, contents };
      const override = path.join(fixture, '显式 资料');
      await launch(override);
      const s = await state();
      assert.equal(s.version, version);
      assert.equal(s.userDataPath, override);
      assert.equal(s.runtimeTempPath, path.join(await fs.realpath(override), 'runtime-temp'));
      await quit();
      await assert.rejects(fs.access(path.join(profile, 'runtime-temp')), { code: 'ENOENT' });
      return { override, runtimeTempPath: s.runtimeTempPath };
    });
  }
  await check('新版 EXE、隔离资料和空结果', async () => {
    await launch(checkLocalProfile ? '' : profile);
    const s = await state();
    assert.equal(s.version, version);
    assert.equal(s.userDataPath, profile);
    assert.equal(s.runtimeTempPath, path.join(await fs.realpath(profile), 'runtime-temp'));
    assert.equal((await fs.stat(s.runtimeTempPath)).isDirectory(), true);
    report.runtimeTempPath = s.runtimeTempPath;
    report.profileSource = checkLocalProfile ? 'local-config' : 'launch-argument';
    assert.equal(s.workspaceRoot, a.path);
    const connection = { name: '本机结果验收', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'fixture-results', models: ['fixture-results'], imageModel: 'fixture-image', apiKey: 'fixture-only', toolProtocol: 'native', retryLimit: 0 };
    await cdp.evaluate(`window.scodex.saveModelConnection(${json(connection)})`);
    const origin = await cdp.evaluate('performance.timeOrigin');
    await cdp.command('Page.reload');
    await wait(async () => await cdp.evaluate('performance.timeOrigin') !== origin && await visible(composer), 'Reload model config');
    await results();
    await wait(() => cdp.evaluate('document.activeElement?.getAttribute("role") === "tab" && document.activeElement.textContent === "结果"'), 'Focused results tab');
    assert.match(await text('.task-results-empty'), /还没有记录到交付文件/);
    report.executableSha256 = await sha(executable);
    report.asarSha256 = await sha(path.join(path.dirname(executable), 'resources', 'app.asar'));
  });
  if (officeTemplate) {
    await officeTemplate.seed(a.path, output, fixturePng());
    await check('对话中替换 Word 和 PowerPoint 模板的指定文字', async () => {
      const answer = await send(primary, officeTemplate.prompt);
      assert.ok(answer.fileChanges?.id);
      const operations = answer.operations.filter(operation => /^artifact_(read|patch)$/.test(operation.name));
      assert.deepEqual(operations.map(operation => operation.name), officeTemplate.plan.map(([tool]) => tool));
      assert.ok(operations.every(operation => operation.status === 'succeeded'));
      await expectFiles(officeTemplate.templates.map(template => template.name));
      return { operations: operations.map(operation => operation.name) };
    });
    for (const template of officeTemplate.templates) {
      await check('预览新文案并核对原始组件 ' + template.name, async () => {
        await previewOffice(template.name, async () => {
          const html = await cdp.evaluate('document.querySelector(".document-preview-dialog iframe").srcdoc');
          assert.ok(!html.includes(officeTemplate.oldText));
          assert.ok(!await visible('.document-content-editor'));
        }, officeTemplate.newText);
        return officeTemplate.verify(a.path, output, template);
      });
    }
    report.status = 'passed';
    return;
  }
  const expected = compactOnly ? [files.xlsx] : [files.md, files.docx, files.pptx, files.xlsx, files.png, files.cmd];
  let baseAnswer;
  await check('执行写入工具并从任务记录列出交付文件', async () => {
    baseAnswer = await send(primary, firstPrompt);
    assert.ok(baseAnswer.fileChanges?.id);
    await expectFiles(expected);
    const book = new ExcelJS.Workbook();
    await book.xlsx.readFile(path.join(a.path, files.xlsx));
    assert.equal(book.getWorksheet(1).getCell('B1').value, 42);
    if (!compactOnly) {
      for (const name of [files.docx, files.pptx]) assert.ok((await readOffice(await fs.readFile(path.join(a.path, name)), name)).text.includes(body));
      const [marker, ...runtimePaths] = (await fs.readFile(path.join(a.path, files.cmd), 'utf8')).trim().split(/\r?\n/);
      assert.equal(marker.replace(/^\uFEFF/, ''), 'SCODEX_RESULT_FROM_COMMAND');
      assert.equal(runtimePaths.length, 3);
      assert.deepEqual(runtimePaths.map(value => path.resolve(value)), Array(3).fill(report.runtimeTempPath));
      report.commandTempPaths = runtimePaths;
    }
    return { files: await listed() };
  });
  if (officeEditOnly) {
    for (const name of [files.docx, files.pptx]) {
      await check('从任务结果编辑、保存并重开 ' + name, async () => {
        const saved = path.join(a.path, name);
        const originalSha256 = await sha(saved);
        const change = '人工复核：本地办公文件编辑已保存。';
        const section = '.document-content-editor textarea[aria-label="章节正文 1"]';
        await previewOffice(name, async () => {
          await cdp.evaluate(`(() => {
            const input = document.querySelector(${json(section)});
            const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
            setter.call(input, input.value + '\\n\\n' + ${json(change)});
            input.dispatchEvent(new Event('input', { bubbles: true }));
          })()`);
          await click('.document-preview-dialog footer button', '保存文档');
          await wait(async () => await sha(saved) !== originalSha256
            && await cdp.evaluate(`document.querySelector('.document-preview-dialog iframe').srcdoc.includes(${json(change)})`),
          'Saved and refreshed Office file ' + name);
        });
        await previewOffice(name, async () => {
          const content = await cdp.evaluate(`document.querySelector(${json(section)}).value`);
          assert.ok(content.includes(body) && content.includes(change));
        });
        const parsed = await readOffice(await fs.readFile(saved), name);
        assert.equal(parsed.editable, true);
        assert.ok(parsed.text.includes(body) && parsed.text.includes(change));
        return { contentSaved: true, reopened: true, sha256: await sha(saved) };
      });
    }
    report.status = 'passed';
    return;
  }
  if (!compactOnly) {
    await check('预览 Markdown、解码 PNG、打开 DOCX、PPTX 和 XLSX', async () => {
      await pick(files.md);
      await wait(async () => (await text(detail + ' .message-file-preview-body')).includes(body), 'Rendered Markdown');
      await back();
      await pick(files.png);
      const dimensions = await wait(() => cdp.evaluate(`(() => { const img = document.querySelector(${json(detail + ' img')}); return img?.naturalWidth ? [img.naturalWidth, img.naturalHeight] : null; })()`), 'Decoded image');
      assert.deepEqual(dimensions, [32, 20]);
      await back();
      await previewOffice(files.docx);
      await previewOffice(files.pptx);
      await openTable();
      await selectChat(primary);
      await results();
      await switchTo(false);
      return { image: dimensions };
    });
    await check('产物另存使用系统对话框，取消不写入并保护已有文件', async () => {
      await pick(files.md);
      const copyButton = detail + ' .task-result-actions button';
      const destination = path.join(fixture, '交付副本.md');
      const source = path.join(a.path, files.md);
      const original = await fs.readFile(source);
      await click(copyButton, '另存为');
      await operateSaveDialog('Cancel');
      await wait(() => cdp.evaluate('!document.querySelector(".task-result-actions")?.textContent.includes("正在另存")'), 'Save cancellation');
      assert.deepEqual(await fs.readFile(source), original);
      await assert.rejects(fs.access(path.join(a.path, '工作摘要-副本.md')), { code: 'ENOENT' });
      await click(copyButton, '另存为');
      await operateSaveDialog('Save', destination);
      await wait(async () => (await text(detail + ' [role="status"]')).includes('已保存副本'), 'Save result');
      assert.deepEqual(await fs.readFile(destination), original);
      await fs.writeFile(destination, '保障已有同名文件');
      await click(copyButton, '另存为');
      await operateSaveDialog('Overwrite', destination);
      await wait(async () => (await text(detail + ' [role="alert"]')).includes('目标文件已存在'), 'Exclusive copy error');
      assert.equal(await fs.readFile(destination, 'utf8'), '保障已有同名文件');
      assert.deepEqual(await fs.readFile(source), original);
      await back();
      return { copiedBytes: original.length, sourcePreserved: true, existingCopyPreserved: true };
    });
    await check('逐轮变更显示真实差异，全部文件可读', async () => {
      await switchTo(true);
      await click(row + ' button');
      assert.equal(await cdp.evaluate('document.querySelectorAll(".task-results .task-changes-actions .text-tool").length'), 0);
      await click(panel + ' .task-changes-view');
      await wait(() => cdp.evaluate('Array.from(document.querySelectorAll(".task-results .task-change-diff")).some(el => el.textContent.includes("+本机验收正文。"))'), 'Real diff');
      await click('.task-results-browse');
      const browser = '.message-files-panel [aria-label="工作区文件列表"]';
      assert.ok((await wait(() => text(browser), 'Workspace files')).includes(input));
    });
    let extraAnswer;
    await check('续聊新增产物，撤销后列表和磁盘同步', async () => {
      await results();
      await switchTo(false);
      extraAnswer = await send(primary, followPrompt);
      await expectFiles([...expected, files.next]);
      assert.match(await fs.readFile(path.join(a.path, files.next), 'utf8'), /继续当前任务/);
      const reply = `[data-message-id="${extraAnswer.id}"]`;
      await click(reply + ' .task-changes-actions .text-tool', '撤销');
      await wait(() => visible(reply + ' .task-changes-undone'), 'Undo persisted');
      await expectFiles(expected);
      await assert.rejects(fs.access(path.join(a.path, files.next)), { code: 'ENOENT' });
      await switchTo(true);
      assert.match(await text(row), /已撤销/);
    });
    await check('切换同项目及跨项目任务时结果隔离', async () => {
      await selectChat(empty);
      await results();
      assert.match(await text('.task-results-empty'), /还没有记录到交付文件/);
      await selectChat(secondary);
      await results();
      assert.match(await text('.task-results-empty'), /还没有记录到交付文件/);
      await send(secondary, otherPrompt);
      await expectFiles([files.other]);
      assert.equal((await state()).workspaceRoot, b.path);
      const fromAlpha = json(path.join(a.path, files.md));
      await assert.rejects(cdp.evaluate(`window.scodex.readTaskResultAttachment(${fromAlpha}, ${json(a.path)})`), /当前工作区/);
      await assert.rejects(cdp.evaluate(`window.scodex.readTaskResultAttachment(${fromAlpha}, ${json(b.path)})`), /当前项目|当前工作区/);
      await assert.rejects(cdp.evaluate(`window.scodex.locateMessagePath(${json(path.join(a.path, files.md))}, false, ${json(b.path)})`), /当前项目/);
      await assert.rejects(cdp.evaluate(`window.scodex.taskChangeDetails(${json(baseAnswer.fileChanges.id)}, ${json(primary)}, {summaryOnly:true, workspaceRoot:${json(b.path)}})`), /当前工作区/);
      await selectChat(primary);
      await results();
      await expectFiles(expected);
    });
    await check('历史产物缺失时提示，打开操作不可用', async () => {
      const target = path.join(a.path, files.cmd);
      const bytes = await fs.readFile(target);
      await fs.unlink(target);
      try {
        await pick(files.cmd);
        assert.match(await wait(() => text(detail + ' [role="alert"]'), 'Missing file notice'), /不存在/);
        assert.equal(await visible(detail + ' .task-result-actions'), false);
        await back();
      } finally { await fs.writeFile(target, bytes, { flag: 'wx' }); }
    });
    await check('列表多选和预览将产物加入草稿，缺失项可见，发送前不提交', async () => {
      const requestsBefore = chatRequests;
      const messagesBefore = (await state()).library.conversations.find(chat => chat.id === primary).messages.length;
      const target = path.join(a.path, files.cmd);
      const bytes = await fs.readFile(target);
      await fillComposer(reusePrompt);
      for (const name of [files.md, files.docx, files.cmd]) await click(checkbox(name));
      await fs.unlink(target);
      try {
        await cdp.evaluate(`(() => {
          document.querySelector(${json(selection + ' .secondary-button')}).click();
          const field = document.querySelector(${json(composer)});
          const enterOnly = ${json((await state()).preferences.sendShortcut === 'enter')};
          field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: !enterOnly, bubbles: true, cancelable: true }));
        })()`);
        const issue = await wait(() => text('[aria-label="产物添加提示"]'), 'Per-file attachment issue');
        assert.ok(issue.includes(files.cmd) && /不存在/.test(issue), issue);
        assert.match(await text('.task-result-feedback'), /已向当前对话添加 2 项/);
        const checked = names => cdp.evaluate(`${json(names.map(checkbox))}.map(s => document.querySelector(s)?.checked)`);
        assert.deepEqual(await checked([files.md, files.docx, files.cmd]), [false, false, true]);
        await click(selection + ' .text-tool', '清空选择');
      } finally { await fs.writeFile(target, bytes, { flag: 'wx' }); }
      await pick(files.png);
      await click(detail + ' .task-result-actions button', '加入当前对话');
      await wait(() => visible(draftImages + ' img'), 'Image in draft');
      await click('.task-result-feedback button', '返回对话');
      await wait(() => cdp.evaluate(`document.activeElement === document.querySelector(${json(composer)})`), 'Return focus to chat');
      assert.equal(await cdp.evaluate(`document.querySelector(${json(composer)}).value`), reusePrompt);
      assert.deepEqual(await cdp.evaluate(`[...document.querySelectorAll(${json(draftFiles + ' .chat-file-card strong')})].map(e => e.textContent).sort()`), [files.md, files.docx].sort());
      assert.equal(chatRequests, requestsBefore);
      assert.equal((await state()).library.conversations.find(chat => chat.id === primary).messages.length, messagesBefore);
      await selectChat(empty);
      assert.equal(await visible(draftFiles), false);
      assert.equal(await visible(draftImages), false);
      await selectChat(primary);
      await wait(() => visible(draftFiles), 'Attachments restored to original draft');
      assert.equal(await visible(draftImages), true);
      await send(primary, reusePrompt, { alreadyTyped: true });
      assert.equal(chatRequests - requestsBefore, 1);
      const saved = (await state()).library.conversations.find(chat => chat.id === primary).messages.at(-2);
      assert.deepEqual(saved.attachments.map(file => file.name).sort(), [files.md, files.docx].sort());
      assert.equal(saved.images[0].name, files.png);
      assert.equal(saved.images[0].dataUrl, reusedImageUrl);
      return { draftFiles: [files.md, files.docx], draftImage: files.png, rejectedFile: files.cmd, requestsBeforeSend: 0, requestsAfterSend: 1 };
    });
    await check('重启从任务记录恢复产物、撤销状态及已发送附件', async () => {
      await quit();
      assert.equal(report.exit.code, 0);
      await launch();
      assert.equal((await state()).library.activeId, primary);
      await results();
      await expectFiles(expected);
      await switchTo(true);
      assert.match(await text(row), /已撤销/);
      const persisted = (await state()).library.conversations.find(chat => chat.id === primary).messages;
      assert.ok(persisted.some(message => message.fileChanges?.id === extraAnswer.fileChanges.id));
      const reused = persisted.find(message => message.role === 'user' && message.content === reusePrompt);
      assert.ok(reused.attachments.find(file => file.name === files.md).text.includes('本机验收正文。'));
      assert.equal(reused.images[0].dataUrl, reusedImageUrl);
      await switchTo(false);
      await pick(files.md);
      await wait(async () => (await text(detail + ' .message-file-preview-body')).includes(body), 'Persisted preview');
      await back();
      report.restarted = true;
    });
    await check('仅对话模式禁用产物操作，主进程拒绝附件读取', async () => {
      const origin = await cdp.evaluate('performance.timeOrigin');
      assert.equal((await cdp.evaluate('window.scodex.savePreferences({ contextAccess:"chat-only" })')).contextAccess, 'chat-only');
      await cdp.command('Page.reload');
      await wait(async () => await cdp.evaluate('performance.timeOrigin') !== origin && await visible(composer), 'Reload restricted preference');
      await results();
      await expectFiles(expected);
      assert.match(await text(panel), /仅对话权限下无法添加产物/);
      assert.equal(await cdp.evaluate(`document.querySelector(${json(checkbox(files.md))}).disabled`), true);
      await assert.rejects(cdp.evaluate(`window.scodex.readTaskResultAttachment(${json(path.join(a.path, files.md))}, ${json(a.path)})`), /仅对话权限/);
      assert.equal(await visible(draftFiles), false);
    });
  }
  await check('紧凑窗口显示结果列表并打开 XLSX 网格', async () => {
    await viewport(780, 720);
    const layout = await cdp.evaluate('(() => { const el = document.querySelector(".task-results"); const rect = el.getBoundingClientRect(); return {viewport:innerWidth,width:rect.width,right:rect.right,overflow:el.scrollWidth>el.clientWidth}; })()');
    assert.ok(layout.width > 200 && Math.round(layout.right) <= layout.viewport && !layout.overflow, json(layout));
    const size = await cdp.evaluate(`(() => {
      const { width, height } = document.querySelector(${json(checkbox(files.xlsx))}).closest('label').getBoundingClientRect();
      return { width, height };
    })()`);
    assert.ok(size.width >= 24 && size.height >= 24, json(size));
    await openTable();
    assert.equal(await visible('.browser-pane'), false);
    return layout;
  });
  report.status = 'passed';
}

main().catch(async error => {
  report.status = 'failed';
  report.error = error.stack;
  if (modelError) report.modelError = modelError.message;
  if (cdp) report.renderer = await cdp.evaluate('({ toast:document.querySelector(".toast")?.textContent, result:document.querySelector(".task-results")?.textContent.slice(0,400), tableLoaded:!!document.querySelector(".table-view .spreadsheet"), tableVisible:!!document.querySelector(".table-view .spreadsheet")?.getClientRects().length, width:innerWidth })').catch(() => null);
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  try { await quit(); report.processExited = true; }
  catch (error) { report.cleanupError = error.message; report.status = 'failed'; process.exitCode = 1; }
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  if (fixture && report.processExited) {
    try {
      if (localProfileConfig) {
        assert.equal(await fs.readFile(localProfileConfig.file, 'utf8'), localProfileConfig.contents);
        await fs.unlink(localProfileConfig.file);
        report.testLocalProfileRemoved = true;
      }
      const resolved = await fs.realpath(fixture);
      assert.equal(resolved, fixture);
      assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(resolved).startsWith('scodex-results-ui-'));
      await fs.rm(resolved, { recursive: true, force: true });
      await assert.rejects(fs.access(resolved), { code: 'ENOENT' });
      report.fixtureRemoved = true;
    } catch (error) { report.cleanupError = error.message; report.cleanupPath = fixture; report.status = 'failed'; process.exitCode = 1; }
  }
  await fs.writeFile(path.join(output, 'results-ui.json'), json(report, null, 2) + '\n', { flag: 'wx' });
});
