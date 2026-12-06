const assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const { MODEL_MODES, modeField } = require('../electron/model-modes.cjs');

const [executable, reportPath] = process.argv.slice(2, 4).map(value => path.resolve(value));
assert.ok(executable && reportPath, 'Expected a Windows x64 packaged EXE and a new report path');
const direct = process.argv.includes('--direct');
const codex = path.resolve(__dirname, '../../bin/codex.exe');
const switches = ['PREVIEW_TEXT', 'PREVIEW_READ', 'PREVIEW_WRITE', 'PREVIEW_FIND', 'PREVIEW_DIRECT', 'PREVIEW_NO_EFFECT'];
const report = { status: '未测试', executable, checks: [], requests: [] };
const json = JSON.stringify;
const marker = 'SCODEX_PREVIEW_FILE_READBACK';
const directBefore = 'original-direct\r\n', directAfter = 'accepted-direct\r\n';
const keys = Object.fromEntries(MODEL_MODES.map(({ id }) => [id, randomUUID()]));
const digest = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const write = (file, value) => fs.writeFile(file, typeof value === 'string' ? value : json(value), { flag: 'wx' });
const childEngines = async pid => {
  const { stdout } = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    `Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid} AND Name = 'codex.exe'" | Select-Object -ExpandProperty ExecutablePath`],
  { windowsHide: true, timeout: 5000 });
  return stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
};
let app, socket, page, server, profile, fixture, root, held, errors = [];
const check = name => { report.checks.push({ name, status: '成功' }); console.log('PASS ' + name); };

function stream(res, delta, complete = true) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write(`data: ${json({ choices: [{ delta }] })}\n\n`);
  if (complete) res.end('data: [DONE]\n\n');
}

function invoke(res, name, args, step) {
  return stream(res, { tool_calls: [{ index: 0, id: `preview_${name}_${step}`, type: 'function', function: { name, arguments: json(args) } }] });
}

async function model(req, res) {
  const mode = req.url.match(/^\/([a-z\d]+)\/v1\/chat\/completions$/)?.[1];
  assert.ok(mode && keys[mode] && req.headers.authorization === 'Bearer ' + keys[mode], 'Model route or credential mismatch');
  let bytes = '';
  for await (const chunk of req) bytes += chunk;
  const body = JSON.parse(bytes);
  assert.equal(body.model, mode + '-preview');
  const scenario = switches.find(item => body.messages.some(message => message.role === 'user' && String(message.content).includes(item)));
  const names = (body.tools || []).map(item => item.function.name);
  const results = body.messages.filter(message => message.role === 'tool');
  report.requests.push({ mode, scenario, names, outputs: results.length });
  if (scenario === 'PREVIEW_TEXT' && !held) {
    held = res;
    return stream(res, { content: '预览实时正文' }, false);
  }
  if (scenario === 'PREVIEW_READ') {
    if (!results.length) {
      return stream(res, { tool_calls: [{ index: 0, id: 'preview_read', type: 'function', function: { name: 'read_file', arguments: '{"path":"sample.txt"}' } }] });
    }
    assert.equal(results.length, 1);
    assert.match(JSON.parse(results[0].content).content, new RegExp(marker));
    return stream(res, { content: '已收到本机文件的只读证据。' });
  }
  if (scenario === 'PREVIEW_FIND') {
    assert.deepEqual([...names].sort(), ['list_directory', 'read_file', 'search_text']);
    if (!results.length) return invoke(res, 'list_directory', { path: '.' }, 0);
    assert.ok(JSON.parse(results[0].content).items.some(item => item.name === 'sample.txt' && !item.directory));
    if (results.length === 1) return invoke(res, 'search_text', { path: 'sample.txt', query: marker }, 1);
    assert.deepEqual(JSON.parse(results[1].content).matches, [{ path: 'sample.txt', line: 1, text: marker }]);
    return stream(res, { content: '本机目录和文本搜索结果已核对。' });
  }
  if (scenario === 'PREVIEW_DIRECT') {
    const read = { path: 'direct.txt' };
    assert.ok(names.includes('edit_file') && names.includes('read_file'));
    assert.equal(mode, 'subagent');
    if (!results.length) {
      assert.ok((await childEngines(app.pid)).some(file => file.toLowerCase() === codex.toLowerCase()));
      return invoke(res, 'read_file', read, 0);
    }
    const original = JSON.parse(results[0].content);
    assert.match(original.content, /original-direct/);
    assert.equal(original.hash, createHash('sha256').update(directBefore).digest('hex'));
    if (results.length === 1) return invoke(res, 'edit_file', { ...read, old_text: directBefore.trim(), new_text: directAfter.trim(), expected_hash: original.hash }, 1);
    assert.equal(JSON.parse(results[1].content).ok, true);
    if (results.length === 2) return invoke(res, 'read_file', read, 2);
    assert.equal(results.length, 3);
    assert.match(JSON.parse(results[2].content).content, /accepted-direct/);
    return stream(res, { content: 'direct.txt 已精确修改并回读。' });
  }
  if (scenario === 'PREVIEW_NO_EFFECT') {
    assert.ok(names.includes('write_file'));
    assert.equal(results.length, 0);
    return stream(res, { content: '报告已完成，但本夹具无实际操作。' });
  }
  return stream(res, { content: 'Fixture received ' + scenario });
}

async function click(css) {
  await wait(() => page.evaluate(`(()=>{const e=document.querySelector(${json(css)});if(!e||e.disabled)return false;e.click();return true})()`), css);
}
async function submit(prompt, mode) {
  await page.evaluate(`(()=>{const e=document.querySelector('.composer-model-mode');e.value=${json(mode)};e.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('[aria-label="输入工作内容"]').focus();})()`);
  await page.command('Input.insertText', { text: prompt });
  await click('[aria-label="发送消息"]');
}
async function newChat() {
  await click('[aria-label="主页"]');
  await click('.reference-new-chat');
  await wait(() => page.evaluate('!document.querySelector(".message-list")'), 'New chat');
}
async function result() {
  return wait(() => page.evaluate(`(()=>{const s=document.querySelector('.message-list .message-progress')?.dataset.state;
    return ['complete','failed','cancelled'].includes(s) ? { status:s, text:document.querySelector('.message-list').innerText } : null;})()`), 'Chat completed');
}
async function run() {
  fixture = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'scodex-preview-ui-'));
  profile = path.join(fixture, 'profile'); root = path.join(fixture, 'workspace');
  const home = path.join(fixture, 'home');
  const reference = path.join(fixture, 'reference');
  const agents = path.join(fixture, 'agents');
  await Promise.all([profile, root, home, reference, agents].map(dir => fs.mkdir(dir)));
  await write(path.join(root, 'sample.txt'), marker + '\n');
  if (direct) await write(path.join(root, 'direct.txt'), directBefore);
  await write(path.join(profile, 'settings.json'), { workspaceRoot: root, activeProjectId: 'preview', projects: [{ id: 'preview', name: 'App Server 验收', path: root }],
    preferences: { contextAccess: 'full', browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'never', notifyOnComplete: false } });
  await write(path.join(home, 'codex-settings.json'), { sandboxMode: 'workspace-write', approvalPolicy: 'never', networkAccess: true, workspaceDependencies: false });
  server = http.createServer((req, res) => model(req, res).catch(error => { errors.push(error.message); if (!res.headersSent) res.writeHead(500); res.end(); }));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = await freePort();
  app = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--scodex-profile=' + profile, '--disable-gpu'], {
    cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore', env: { ...process.env, SCODEX_TASK_ENGINE: 'app-server-preview', SCODEX_HOME: home,
      SCODEX_REFERENCE_HOME: reference, SCODEX_REFERENCE_AGENTS_HOME: agents },
  });
  app.on('error', error => errors.push(error.message));
  const target = await wait(async () => (await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json()))
    .find(item => item.type === 'page' && item.url.includes('index.html')), 'Packaged workbench', 35_000);
  socket = new WebSocket(target.webSocketDebuggerUrl); await once(socket, 'open'); page = connect(socket);
  await wait(() => page.evaluate('Boolean(window.scodex&&document.querySelector(".app-shell"))'), 'Renderer ready');
  report.version = await page.evaluate('window.scodex.getAppState().then(state=>state.version)');
  assert.equal(report.version, require('../package.json').version);
  [report.executableSha256, report.asarSha256, report.cliSha256] = await Promise.all([executable, path.join(path.dirname(executable), 'resources/app.asar'), codex].map(digest));
  const settings = { name: 'App Server 回环验收', retryLimit: 0, multiModelEnabled: false };
  for (const { id } of MODEL_MODES) {
    for (const [key, val] of Object.entries({ baseUrl: `http://127.0.0.1:${server.address().port}/${id}/v1`, model: id + '-preview',
      models: [id + '-preview'], toolProtocol: 'native', routeEnabled: true })) settings[modeField(id, key)] = val;
    settings[id === 'main' ? 'apiKey' : id + 'ApiKey'] = keys[id];
  }
  await page.evaluate('window.scodex.saveModelConnection(' + json(settings) + ').then(()=>true)');
  await page.command('Page.reload');
  await wait(() => page.evaluate('Boolean(document.querySelector(".composer-model-mode"))'), 'Composer ready');
  await submit('PREVIEW_TEXT 请解释示例用语。', 'main');
  await wait(() => page.evaluate('document.querySelector(".message-list")?.innerText.includes("预览实时正文")'), 'Streaming text');
  assert.ok((await childEngines(app.pid)).some(file => file.toLowerCase() === codex.toLowerCase()), 'No bundled App Server child is running during the visible reply');
  held.end('data: [DONE]\n\n');
  assert.equal((await result()).status, 'complete');
  assert.deepEqual(await childEngines(app.pid), []);
  check('actual bundled App Server process streams visible text and exits before completion');
  await newChat();
  await submit('PREVIEW_READ 请只读查看 sample.txt 并说明内容。', 'mode6');
  const read = await result();
  assert.equal(read.status, 'complete', errors[0] || read.text);
  assert.match(read.text, /已收到本机文件的只读证据/);
  assert.match(read.text, /读取了文件\s*·\s*sample\.txt/);
  const readRequests = report.requests.filter(item => item.scenario === 'PREVIEW_READ');
  assert.deepEqual(readRequests.map(record => [record.mode, record.outputs]), [['mode6', 0], ['mode6', 1]]);
  assert.ok(readRequests.every(record => record.names.includes('read_file') && !record.names.some(name => /write|command/.test(name))));
  assert.equal(await fs.readFile(path.join(root, 'sample.txt'), 'utf8'), marker + '\n');
  check('model 6 dispatches guarded read_file, returns disk content and records the operation');
  await newChat();
  if (direct) {
    await submit('PREVIEW_FIND 请只读查看目录并搜索 sample.txt 的标记。', 'mode6');
    const found = await result();
    assert.equal(found.status, 'complete', errors[0] || found.text);
    assert.match(found.text, /本机目录和文本搜索结果已核对/);
    assert.deepEqual(report.requests.filter(item => item.scenario === 'PREVIEW_FIND').map(({ mode, outputs }) => [mode, outputs]), [['mode6', 0], ['mode6', 1], ['mode6', 2]]);
    check('model 6 uses guarded directory listing and literal search, with real output returned');
    await newChat();
    await submit('PREVIEW_DIRECT 请直接修改 direct.txt 文件，将 original-direct 替换为 accepted-direct 然后回读文件确认。只改这个文件。', 'subagent');
    const changed = await result();
    assert.equal(changed.status, 'complete', errors[0] || changed.text);
    assert.match(changed.text, /direct\.txt 已精确修改并回读/);
    assert.equal(await fs.readFile(path.join(root, 'direct.txt'), 'utf8'), directAfter);
    assert.equal(await fs.readFile(path.join(root, 'sample.txt'), 'utf8'), marker + '\n');
    assert.deepEqual(report.requests.filter(item => item.scenario === 'PREVIEW_DIRECT').map(({ mode, outputs }) => [mode, outputs]), [['subagent', 0], ['subagent', 1], ['subagent', 2], ['subagent', 3]]);
    check('direct project edit uses selected model 2 via App Server and verifies the actual CRLF file');
    await newChat();
    await submit('PREVIEW_NO_EFFECT 请直接创建 missing.txt 文件并写入 sample。', 'subagent');
    const noEffect = await result();
    assert.equal(noEffect.status, 'failed', errors[0] || noEffect.text);
    assert.match(noEffect.text, /没有成功执行实施操作/);
    assert.doesNotMatch(noEffect.text, /报告已完成/);
    assert.equal(report.requests.filter(item => item.scenario === 'PREVIEW_NO_EFFECT').length, 3);
    await assert.rejects(fs.access(path.join(root, 'missing.txt')), { code: 'ENOENT' });
    check('direct task with only a claimed completion stops after bounded follow-ups without success');
    await newChat();
    const before = report.requests.length;
    await submit('按此方案执行。', 'subagent');
    const unconfirmed = await result();
    assert.equal(unconfirmed.status, 'complete', unconfirmed.text);
    assert.match(unconfirmed.text, /请先获取可实施的方案/);
    assert.equal(report.requests.length, before);
    assert.deepEqual(errors, []);
    check('execution referring to a nonexistent plan still asks for clarification without a model request');
    await page.evaluate(`window.scodex.savePreferences({contextAccess:'chat-only'})`);
    const origin = await page.evaluate('performance.timeOrigin');
    await page.command('Page.reload');
    await wait(() => page.evaluate(`performance.timeOrigin!==${origin}&&Boolean(document.querySelector('.composer-model-mode'))`), 'Chat-only preferences applied');
    await newChat();
    await submit('PREVIEW_WRITE 请直接创建 blocked.txt 文件并写入 sample。', 'subagent');
    const noPermission = await result();
    assert.equal(noPermission.status, 'failed', noPermission.text);
    assert.match(noPermission.text, /未启用可执行的项目权限/);
    assert.equal(report.requests.length, before);
    await assert.rejects(fs.access(path.join(root, 'blocked.txt')), { code: 'ENOENT' });
    check('chat-only mode rejects a direct change before contacting the model or touching disk');
    return;
  }
  await submit('PREVIEW_WRITE 请实施修改，创建 blocked.txt 并写入文件。', 'subagent');
  const blocked = await result();
  assert.equal(blocked.status, 'failed', blocked.text);
  assert.match(blocked.text, /App Server.*(?:未迁移|预览)/s);
  assert.equal(report.requests.some(item => item.scenario === 'PREVIEW_WRITE'), false);
  await assert.rejects(fs.access(path.join(root, 'blocked.txt')), { code: 'ENOENT' });
  assert.deepEqual(errors, []);
  check('unmigrated write fails before model invocation without falling back or touching the project');
}

(async () => {
  const output = await fs.open(reportPath, 'wx');
  try { await run(); report.status = '成功'; }
  catch (error) { report.error = error.message; process.exitCode = 1; console.error(error.message); }
  finally {
    held?.destroy();
    if (app?.exitCode === null && app?.signalCode === null) {
      await page?.evaluate('void window.scodex.quitApp().catch(()=>{})').catch(() => {});
      await wait(() => app.exitCode !== null || app.signalCode !== null, 'Quit preview test app', 15_000).catch(() => { app.kill(); });
      await wait(() => app.exitCode !== null || app.signalCode !== null, 'Confirm test app exit', 5000).catch(() => { process.exitCode = 1; });
    }
    socket?.close();
    if (server?.listening) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    if (fixture && (!app?.pid || app.exitCode !== null || app.signalCode !== null)) {
      const actual = await fs.realpath(fixture);
      assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(actual).startsWith('scodex-preview-ui-') && actual === fixture);
      await fs.rm(actual, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      report.fixtureRemoved = true;
    }
    if (!report.fixtureRemoved) { report.status = '未测试'; process.exitCode = 1; }
    await output.writeFile(json(report) + '\n');
    await output.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
