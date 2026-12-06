// End-to-end regression for a portable first launch. The loopback server is a deterministic model fixture.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const [portable, reportPath] = process.argv.slice(2).map(p => path.resolve(p));
if (!portable || !reportPath) throw Error('Usage: node tests/standalone-portable-ui.cjs <portable.exe> <report.json>');

const proof = { status: '未测试', portable, checks: [], firstBoot: 'empty Scodex profile on the current Windows host', model: 'synthetic loopback' };
const quote = JSON.stringify;
const input = '[aria-label="输入工作内容"]';
const stop = '[aria-label="停止生成"]';
const first = 'SCODEX_FIRST_TURN';
const second = 'SCODEX_SECOND_TURN';
const firstAnswer = 'SCODEX_FIRST_ANSWER';
const secondPartial = 'SCODEX_STOPPED_ANSWER';

async function run() {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-portable-first-'));
  const profile = path.join(fixture, 'profile');
  const working = path.join(fixture, 'working');
  const project = path.join(fixture, 'project');
  const program = path.join(fixture, '便携 应用');
  for (const dir of [working, project, program]) await fs.mkdir(dir);
  const exe = path.join(program, path.basename(portable));
  await fs.copyFile(portable, exe, require('node:fs').constants.COPYFILE_EXCL);
  proof.sha256 = createHash('sha256').update(await fs.readFile(exe)).digest('hex');
  proof.fixture = fixture;
  assert.ok(!(await fs.stat(profile).catch(() => null)));
  proof.checks.push('profile starts absent; portable and process working directory differ');
  let proc, page, ws, remoteError, modelRequests = 0, cancelled = false;

  const model = http.createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.setHeader('content-type', 'application/json');
        return res.end(quote({ data: [{ id: 'standalone-fixture' }] }));
      }
      assert.equal(req.url, '/v1/chat/completions');
      assert.equal(req.headers.authorization, 'Bearer scodex-loopback-fixture');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { messages, model: requestedModel, stream } = JSON.parse(Buffer.concat(chunks));
      assert.equal(requestedModel, 'standalone-fixture');
      assert.equal(stream, true);
      const message = messages.filter(item => item.role === 'user').at(-1)?.content;
      modelRequests++;
      assert.equal(message, modelRequests === 1 ? first : second);
      if (modelRequests > 1) assert.ok(messages.some(item => item.role === 'assistant' && item.content.includes(firstAnswer)));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (content, finish_reason = null) => res.write('data: ' + quote({ choices: [{ index: 0, delta: content ? { content } : {}, finish_reason }] }) + '\n\n');
      if (modelRequests === 1) {
        send(firstAnswer);
        send('', 'stop');
        return res.end('data: [DONE]\n\n');
      }
      assert.equal(modelRequests, 2);
      send(secondPartial);
      res.on('close', () => { cancelled = !res.writableFinished; });
    } catch (error) {
      remoteError = error;
      res.end();
    }
  });
  await new Promise((resolve, reject) => {
    model.once('error', reject);
    model.listen(0, '127.0.0.1', resolve);
  });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/(?:^CODEX_|^SCODEX_|^PORTABLE_EXECUTABLE_|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|ACCESS_KEY|PRIVATE_KEY)/i.test(key)));
  const state = () => page.evaluate('window.scodex.getAppState()');
  const click = (selector, label) => wait(() => page.evaluate(`(() => {
    const item = [...document.querySelectorAll(${quote(selector)})].find(element => ${label ? 'element.textContent.trim() === ' + quote(label) : 'true'});
    if (!item || item.disabled) return false;
    item.click(); return true;
  })()`), 'Click ' + (label || selector));
  const set = (selector, text) => page.evaluate(`(() => {
    const item = document.querySelector(${quote(selector)});
    const prototype = Object.getPrototypeOf(item);
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(item, ${quote(text)});
    item.dispatchEvent(new Event(item instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  })()`);
  const visibleText = (selector, content) => page.evaluate(`[...document.querySelectorAll(${quote(selector)})].some(item => item.innerText.includes(${quote(content)}))`);
  const messages = async () => (await state()).library.conversations.flatMap(item => item.messages || []);
  async function launch() {
    const port = await freePort();
    proc = spawn(exe, ['--user-data-dir=' + profile, '--remote-debugging-port=' + port, '--disable-gpu'], { cwd: working, env, windowsHide: true, stdio: 'ignore' });
    const target = await wait(async () => {
      if (proc.exitCode !== null) throw Error('Portable launcher exited ' + proc.exitCode);
      const targets = await fetch('http://127.0.0.1:' + port + '/json/list').then(res => res.json());
      return targets.find(item => item.type === 'page' && item.url.startsWith('file:'));
    }, 'Portable desktop renderer', 100000);
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    page = connect(ws);
    await wait(() => page.evaluate(`Boolean(window.scodex && document.querySelector(${quote(input)}))`), 'Workbench ready');
  }
  async function quit() {
    if (page && proc.exitCode === null) {
      await page.evaluate('window.scodex.quitApp()').catch(() => {});
      await wait(() => proc.exitCode !== null, 'Portable application exited', 25000);
    }
    ws?.close();
    page = ws = null;
  }
  try {
    await launch();
    const opened = await state();
    proof.version = opened.version;
    assert.equal(opened.projects.length, 0);
    assert.equal(opened.library.conversations.length, 0);
    const config = await page.evaluate('window.scodex.getModelConnection()');
    assert.equal(config.hasCredential, false);
    const address = 'http://127.0.0.1:' + model.address().port + '/v1';
    proof.checks.push('fresh profile starts without projects, conversations or a model credential');
    await click('[aria-label="设置"]');
    await click('.settings-category', '模型与连接');
    await wait(() => page.evaluate('Boolean(document.querySelector("#model-service-name"))'), 'Model settings');
    await set('#model-service-name', '便携验收回环');
    await set('#model-base-url', address);
    await set('#model-api-key', 'scodex-loopback-fixture');
    await click('.model-config-panel:not([hidden]) button', '手动添加');
    await set('[aria-label="手动添加模型 ID"]', 'standalone-fixture');
    await click('.model-config-panel:not([hidden]) .model-inline-add button', '添加');
    await wait(() => page.evaluate('Boolean(document.querySelector("#model-default option[value=standalone-fixture]"))'), 'Fixture model listed');
    await set('#model-default', 'standalone-fixture');
    await click('.model-config-panel:not([hidden]) button', '保存模型1');
    await wait(async () => {
      const problem = await page.evaluate('document.querySelector(".model-message.error")?.textContent');
      if (problem) throw Error(problem);
      return (await page.evaluate('window.scodex.getModelConnection()')).hasCredential;
    }, 'Model connection saved');
    await click('.reference-new-chat');

    await click('.draft-project-trigger');
    await click('#draft-project-picker button', '新建项目');
    await set('[aria-label="项目名称"]', '便携验收');
    await click('.project-source-location > button');
    await click('.project-source-options button', '输入文件夹路径');
    await set('[aria-label="项目文件夹"]', project);
    await click('.project-editor-actions button', '创建项目');
    await wait(async () => (await state()).projects.some(item => item.name === '便携验收' && item.path === project), 'New project persisted');
    proof.checks.push('created a project from the first-run project picker');
    await set(input, first);
    await click('[aria-label="发送消息"]');
    await wait(async () => {
      if (remoteError) throw remoteError;
      return (await messages()).some(item => !item.pending && item.content.includes(firstAnswer));
    }, 'First complete assistant answer');
    proof.checks.push('first sent message received and persisted a streamed answer');
    await set(input, second);
    await click('[aria-label="发送消息"]');
    await wait(() => visibleText('.assistant-message-content', secondPartial), 'Second streamed answer is visible');
    await click(stop);
    await wait(async () => cancelled && (await messages()).some(item => !item.pending && item.content.includes(secondPartial)), 'Second generation cancelled and partial answer persisted');
    assert.equal(modelRequests, 2);
    proof.checks.push('second turn included prior history and Stop aborted the response');
    await quit();
    await launch();
    const reopened = await state();
    assert.equal(reopened.projects.length, 1);
    const history = reopened.library.conversations.find(item => item.projectId === reopened.projects[0].id);
    assert.deepEqual(history.messages.map(item => item.content), [first, firstAnswer, second, secondPartial]);
    assert.equal(modelRequests, 2);
    proof.checks.push('quit and relaunch retained the project and both turns without replay');
    proof.status = '成功';
  } catch (error) {
    proof.error = remoteError?.message || error.message;
    throw error;
  } finally {
    try { await quit(); }
    finally {
      model.closeAllConnections();
      await new Promise(resolve => model.close(resolve));
      proof.processExited = proc?.exitCode !== null;
      await fs.writeFile(reportPath, quote(proof, null, 2) + '\n', { flag: 'wx' });
    }
  }
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
