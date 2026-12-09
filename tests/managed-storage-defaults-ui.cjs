// Verify the actual installed EXE with a fresh managed profile and no project.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');

const [executableArg, fixtureArg, reportArg, selection = 'all'] = process.argv.slice(2);
if (!executableArg || !fixtureArg || !reportArg || !['all', 'write', 'download'].includes(selection)) {
  throw Error('Usage: node tests/managed-storage-defaults-ui.cjs <installed-exe> <new-fixture-dir> <new-report.json> [all|write|download]');
}
const checkDownload = selection !== 'write';
const checkWrite = selection !== 'download';
const executable = path.resolve(executableArg);
const fixture = path.resolve(fixtureArg);
const output = path.resolve(reportArg);
const profile = path.join(fixture, 'desktop');
const workspace = path.join(fixture, 'desktop-workspace');
const downloadName = 'storage-verification-download.txt';
const downloadBody = 'Scodex managed browser download\n';
const resultName = 'storage-verification-result.txt';
const resultBody = 'Scodex 普通对话写入与回读验收。\n';
const prompt = '请在当前普通对话的工作区创建 ' + resultName + '，写入验收文本后读取原文件核对。';
const done = '已从普通对话工作区回读验收文件。';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = JSON.stringify;
const model = 'scodex-storage-fixture';
const modelSteps = [];

async function fixtureResponse(request, response) {
  if (request.method === 'GET' && request.url === '/page') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end('<title>Scodex download fixture</title><a id="download" href="/download">Download test file</a>');
    return;
  }
  if (request.method === 'GET' && request.url === '/download') {
    response.writeHead(200, { 'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="' + downloadName + '"' });
    response.end(downloadBody);
    return;
  }
  if (request.method === 'GET' && request.url === '/v1/models') {
    response.end(json({ object: 'list', data: [{ id: model, object: 'model' }] }));
    return;
  }
  if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
    response.writeHead(404).end();
    return;
  }
  let raw = '';
  for await (const chunk of request) raw += chunk;
  const { messages, tools } = JSON.parse(raw);
  const userIndex = messages.findLastIndex(message => message.role === 'user');
  assert.ok(json(messages[userIndex].content).includes(resultName), 'Expected the ordinary-chat storage request.');
  const available = tools.map(tool => tool.function.name);
  assert.ok(available.includes('write_file') && available.includes('read_file'));
  const replies = messages.slice(userIndex + 1).filter(message => message.role === 'tool');
  for (const reply of replies) assert.equal(JSON.parse(reply.content).ok, true);
  assert.ok(replies.length <= 2);
  const [name, args] = [
    ['write_file', { path: resultName, content: resultBody, expected_hash: 'new' }],
    ['read_file', { path: resultName }],
    ['done', null],
  ][replies.length];
  if (name === 'done') {
    const read = JSON.parse(replies[1].content);
    assert.equal(read.hash, hash(Buffer.from(resultBody)));
    assert.ok(read.content.includes(resultBody.trim()));
  }
  modelSteps.push(name);
  const delta = name === 'done' ? { content: done } : { tool_calls: [{
    index: 0, id: 'scodex_storage_' + name, type: 'function', function: { name, arguments: json(args) },
  }] };
  response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
  response.end('data: ' + json({ choices: [{ delta }] }) + '\n\n' +
    'data: ' + json({ choices: [{ delta: {}, finish_reason: name === 'done' ? 'stop' : 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
}

async function attach(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, 'open');
  return { socket, page: connect(socket) };
}

async function run() {
  const report = { status: '未测试', executable, fixture, platform: process.platform, node: process.version,
    modelService: 'loopback fixture', cases: [] };
  let child, server, workbench, browser, fixtureError;
  assert.equal(await fs.stat(output).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }), null, 'Report target must be unused.');
  await fs.mkdir(fixture);
  try {
    await fs.mkdir(profile);
    await fs.writeFile(path.join(profile, 'settings.json'), json({ projects: [], activeProjectId: '',
      preferences: { contextAccess: 'manual', browserPanelOpen: checkDownload, closeConfirmation: 'never', closeToTray: false,
        trayEnabled: false, browserAskBeforeDownload: false } }), { flag: 'wx' });
    await fs.writeFile(path.join(profile, 'codex-settings.json'), json({ sandboxMode: 'workspace-write',
      approvalPolicy: 'never', networkAccess: true, networkDomains: ['127.0.0.1'], allowLocalBinding: true,
      workspaceDependencies: false }), { flag: 'wx' });

    server = http.createServer((request, response) => fixtureResponse(request, response).catch(error => {
      fixtureError = error;
      if (!response.headersSent) response.writeHead(500);
      response.end();
    }));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const port = await freePort();
    const targets = () => fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json());
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^SCODEX_|^CODEX_HOME$/i.test(key)));
    Object.assign(env, { SCODEX_HOME: profile, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'),
      SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'reference-agents'), TEMP: fixture, TMP: fixture });
    child = spawn(executable, ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + port,
      '--user-data-dir=' + profile, '--disable-gpu'], { cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore', env });
    const target = await wait(async () => (await targets()).find(item => item.type === 'page' &&
      item.url.startsWith('file:') && !item.url.endsWith('/desktop-control.html')), 'Workbench startup', 45000);
    workbench = await attach(target);
    const page = workbench.page;
    const composerReady = () => page.evaluate('Boolean(document.querySelector("[aria-label=输入工作内容]"))');
    await wait(composerReady, 'Workbench ready');
    const identity = await page.evaluate('window.scodex.getAppState().then(state => ({ version: state.version,' +
      ' profile: state.userDataPath, workspace: state.workspaceRoot, project: state.activeProjectId,' +
      ' downloadOverride: state.preferences.browserDownloadDirectory, asksForDownload: state.preferences.browserAskBeforeDownload }))');
    assert.equal(identity.version, require('../package.json').version);
    assert.equal(await fs.realpath(identity.profile), await fs.realpath(profile));
    assert.equal(await fs.realpath(identity.workspace), await fs.realpath(workspace));
    assert.equal(identity.project, '');
    assert.equal(identity.downloadOverride, null);
    assert.equal(identity.asksForDownload, false);
    report.identity = identity;
    report.asarSha256 = hash(await fs.readFile(path.join(path.dirname(executable), 'resources', 'app.asar')));

    if (checkDownload) {
      await page.evaluate('window.scodex.browserAction(' + json({ type: 'new', url: base + '/page' }) + ')');
      browser = await attach(await wait(async () => (await targets()).find(item => item.type === 'page' &&
        item.url === base + '/page'), 'Loopback browser page', 20000));
      await wait(() => browser.page.evaluate('Boolean(document.querySelector("#download"))'), 'Download link');
      await browser.page.evaluate('document.querySelector("#download").click()');
      const download = await wait(() => page.evaluate('window.scodex.getBrowserDownloads().then(items => items.find(' +
        'item => item.filename === ' + json(downloadName) + '))'), 'Completed download', 20000);
      const downloadFile = path.join(profile, 'downloads', downloadName);
      assert.equal(await fs.realpath(download.path), await fs.realpath(downloadFile));
      const downloadData = await fs.readFile(downloadFile);
      assert.equal(downloadData.toString('utf8'), downloadBody);
      assert.equal(downloadData.length, download.bytes);
      report.cases.push({ name: 'browser-default-download', status: '成功', path: downloadFile,
        sha256: hash(downloadData), bytes: download.bytes });
      browser.socket.close();
      browser = undefined;
    }

    if (checkWrite) {
      const connection = { name: '存储验收', baseUrl: base + '/v1', apiKey: 'fixture-only',
        model, models: [model], toolProtocol: 'native', retryLimit: 0 };
      await page.evaluate('window.scodex.saveModelConnection(' + json(connection) + ')');
      await page.command('Page.reload');
      await wait(composerReady, 'Composer reloaded');
      const click = label => wait(() => page.evaluate('(()=>{const button = document.querySelector(' +
        json('[aria-label="' + label + '"]') + '); if (!button || button.disabled) return false; button.click(); return true;})()'),
      'UI control: ' + label);
      await click('新建对话');
      await page.evaluate('(()=>{const field = document.querySelector("[aria-label=输入工作内容]"); field.focus();' +
        'Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field,' + json(prompt) + ');' +
        'field.dispatchEvent(new Event("input", { bubbles: true })); })()');
      await click('发送消息');
      await wait(() => {
        if (fixtureError) throw fixtureError;
        return page.evaluate('document.querySelector(".message-list")?.innerText.includes(' + json(done) + ')');
      }, 'Ordinary-chat tool completion', 45000);
      assert.deepEqual(modelSteps, ['write_file', 'read_file', 'done']);
      const resultFile = path.join(workspace, resultName);
      const result = await fs.readFile(resultFile);
      assert.equal(result.toString('utf8'), resultBody);
      assert.equal(await fs.realpath(path.dirname(resultFile)), await fs.realpath(identity.workspace));
      assert.equal(await fs.stat(path.join(profile, resultName)).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      }), null, 'The data profile must not receive workbench output.');
      report.cases.push({ name: 'ordinary-chat-write-and-read', status: '成功', path: resultFile,
        sha256: hash(result), bytes: result.length, operations: modelSteps });
    }
    report.status = '成功';
  } catch (error) {
    report.error = (fixtureError || error).stack;
    process.exitCode = 1;
  } finally {
    browser?.socket.close();
    try {
      if (workbench && child?.exitCode === null) await workbench.page.evaluate('window.scodex.quitApp()').catch(() => {});
      if (child && child.exitCode === null) {
        await wait(() => child.exitCode !== null || child.signalCode !== null, 'Electron exit', 15000);
      }
    } catch (error) {
      report.exitError = error.message;
      report.status = '未测试';
      process.exitCode = 1;
      if (child?.exitCode === null) {
        const exited = once(child, 'exit');
        child.kill();
        await exited;
      }
    }
    workbench?.socket.close();
    server?.closeAllConnections();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    if (child) report.exitCode = child.exitCode;
    if (report.status === '成功' && child?.exitCode !== 0) {
      report.status = '未测试';
      process.exitCode = 1;
    }
    await fs.writeFile(output, json(report, null, 2) + '\n', { flag: 'wx' });
    console.log(json(report, null, 2));
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
