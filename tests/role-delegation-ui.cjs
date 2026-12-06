// Verify roles through the packaged app and distinct synthetic model slots.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const [exe, reportPath] = process.argv.slice(2).map(p => path.resolve(p));
if (!exe || !reportPath) throw Error('Usage: node tests/role-delegation-ui.cjs <portable.exe> <report.json>');
const j = JSON.stringify;
const roles = ['evidence', 'review', 'documents', 'second_review', 'counterexample'];
const slots = ['main', 'mode4', 'mode5', 'advisor', 'subagent', 'mode6'];
const proof = { status: '未测试', executable: exe, requests: [], checks: [] };

function send(response, content, action) {
  const delta = action ? { tool_calls: [{ id: action.id, index: 0, type: 'function', function: { name: action.name, arguments: j(action.args) } }] } : { content };
  const event = (part, finish_reason) => 'data: ' + j({ choices: [{ index: 0, delta: part, finish_reason }] }) + '\n\n';
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.end(event(delta, null) + event({}, action ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
}

async function run() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-role-ui-'));
  const profile = path.join(root, 'profile'), project = path.join(root, 'fixture');
  await fs.mkdir(project);
  const fixtureFile = path.join(project, 'evidence.txt');
  await fs.writeFile(fixtureFile, 'SCODEX_ROLE_EVIDENCE', { flag: 'wx' });
  let remoteError, child, socket, page;
  let serial = 0;
  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      const slot = /^\/(\w+)\/v1\/chat\/completions$/.exec(req.url)?.[1];
      assert.ok(slots.includes(slot), 'Expected one of the six fixture routes');
      assert.equal(body.model, slot + '-fixture');
      assert.equal(req.headers.authorization, 'Bearer fixture-' + slot);
      const tools = body.tools?.map(item => item.function.name) || [];
      proof.requests.push(slot);
      const results = body.messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content));
      const tool = (name, args) => send(res, '', { id: 'call_role_' + (++serial), name, args });
      if (slot !== 'main') {
        assert.ok(tools.includes('read_file'));
        assert.ok(!tools.some(name => ['write_file', 'edit_file', 'run_command', 'subagent_start'].includes(name)));
        if (!results.length) return tool('read_file', { path: 'evidence.txt' });
        assert.match(results.at(-1).content, /SCODEX_ROLE_EVIDENCE/);
        return send(res, 'ROLE_OK_' + slot);
      }
      const roleParam = body.tools?.find(item => item.function.name === 'subagent_start')?.function.parameters.properties.role;
      assert.deepEqual(roleParam?.enum, roles);
      const index = Math.floor(results.length / 2);
      if (index > 0 && results.length % 2 === 0) {
        assert.equal(results.at(-1).status, 'complete');
        assert.equal(results.at(-1).result, 'ROLE_OK_' + slots[index]);
      }
      if (index === roles.length) return send(res, '全部五个角色结果已核验');
      if (results.length % 2 === 0) {
        return tool('subagent_start', { task: 'Verify the fixture evidence ' + roles[index], title: roles[index], mode: 'analysis', role: roles[index], paths: ['evidence.txt'] });
      }
      assert.equal(results.at(-1).binding.mode, slots[index + 1]);
      return tool('subagent_wait', { task_id: results.at(-1).id, wait_ms: 30000 });
    } catch (error) { remoteError = error; res.writeHead(500); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  async function launch() {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/(?:^CODEX_|^SCODEX_|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|ACCESS_KEY|PRIVATE_KEY)/i.test(name)));
    const port = await freePort();
    child = spawn(exe, ['--user-data-dir=' + profile, '--remote-debugging-port=' + port, '--disable-gpu'], { cwd: root, env, windowsHide: true, stdio: 'ignore' });
    const target = await wait(async () => {
      if (child.exitCode !== null) throw Error('Package exited ' + child.exitCode);
      return (await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json())).find(item => item.type === 'page' && item.url.startsWith('file:'));
    }, 'Role test renderer', 85000);
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await once(socket, 'open');
    page = connect(socket);
    await wait(() => page.evaluate('Boolean(window.scodex&&document.querySelector(".reference-new-chat"))'), 'Role test ready');
  }
  async function quit() {
    if (!page) return;
    if (child.exitCode === null) {
      await page.evaluate('window.scodex.quitApp()').catch(() => {});
      await wait(() => child.exitCode !== null, 'Role test process exit');
    }
    socket.close();
    page = null;
  }
  const select = (selector, label) => wait(() => page.evaluate(`(() => {
    const item = [...document.querySelectorAll(${j(selector)})].find(node => node.getClientRects().length && (${label ? 'node.textContent.trim() === ' + j(label) : 'true'}));
    if (!item || item.disabled) return false;
    item.click(); return true;
  })()`), 'Click ' + (label || selector));
  const fill = (selector, value) => page.evaluate(`(() => {
    const item = document.querySelector(${j(selector)});
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(item), 'value').set.call(item, ${j(value)});
    item.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  try {
    await launch();
    const state = await page.evaluate('window.scodex.getAppState()');
    proof.version = state.version;
    const config = await page.evaluate('window.scodex.getModelConnection()');
    const connected = { ...config, name: '角色验收', toolProtocol: 'native',
      multiModelEnabled: true, collaborationMode: 'roles' };
    for (const slot of slots) {
      const field = name => slot === 'main' ? name[0].toLowerCase() + name.slice(1) : slot + name;
      Object.assign(connected, {
        [field('BaseUrl')]: base + '/' + slot + '/v1', [field('Model')]: slot + '-fixture',
        [field('Models')]: [slot + '-fixture'], [field('ApiKey')]: 'fixture-' + slot, [field('RouteEnabled')]: true,
      });
    }
    await page.evaluate('window.scodex.saveModelConnection(' + j(connected) + ')');
    await quit();
    await launch();
    await select('[aria-label="设置"]');
    await page.evaluate('[...document.querySelectorAll(".settings-category")].find(e=>e.textContent.trim()==="模型与连接").click()');
    await wait(() => page.evaluate('Boolean(document.querySelector(".model-config-tabs"))'), 'Model settings rendered');
    await page.evaluate('[...document.querySelectorAll(".model-config-tabs button")].find(e=>e.textContent.trim()==="路由管控").click()');
    await wait(() => page.evaluate('document.querySelector("#model-collaboration-mode")?.value === "roles"'), 'Role mode persists in UI');
    proof.checks.push('role collaboration mode persists after restart and appears in route settings');
    await select('.activity-rail [aria-label="主页"]');
    await select('.reference-new-chat');
    await page.command('Page.bringToFront');
    await wait(() => page.evaluate('document.hasFocus()'), 'Role test window focused');
    await wait(() => page.evaluate('(() => { const button = document.querySelector(".draft-project-trigger"); if (!button || button.disabled) return false; if (button.getAttribute("aria-expanded") !== "true") button.click(); return Boolean(document.querySelector("#draft-project-picker")); })()'), 'Project picker open');
    await select('#draft-project-picker .draft-project-actions button', '新建项目');
    await fill('[aria-label="项目名称"]', '角色委派验收');
    await select('.project-source-location > button');
    await select('.project-source-options button', '输入文件夹路径');
    await fill('[aria-label="项目文件夹"]', project);
    await select('.project-editor-actions button', '创建项目');
    await wait(() => page.evaluate('document.querySelector(".draft-project-trigger")?.textContent === "角色委派验收"'), 'Scope project selected');
    await fill('[aria-label="输入工作内容"]', '请调用角色委派工具执行本轮取证与复审流程，汇总结果。');
    await page.evaluate(`(() => {
      window.__roleOutcome = null;
      window.scodex.onChatEvent(event => { if (['error','complete','cancelled'].includes(event.type)) window.__roleOutcome = event });
    })()`);
    await wait(() => page.evaluate('(()=>{const b=document.querySelector(\'[aria-label="发送消息"]\');if(!b||b.disabled)return false;b.click();return true})()'), 'Send role task');
    const result = await wait(() => page.evaluate('window.__roleOutcome'), 'Role task terminal', 110000);
    if (remoteError) throw remoteError;
    assert.equal(result.type, 'complete', result.message);
    assert.match(result.text, /全部五个角色结果已核验/);
    assert.deepEqual([...new Set(proof.requests)], slots);
    assert.equal(await fs.readFile(fixtureFile, 'utf8'), 'SCODEX_ROLE_EVIDENCE');
    proof.checks.push('each role used its own configured model and credential; only read tools were offered');
    proof.status = '成功';
  } catch (error) {
    proof.error = remoteError?.message || error.message;
    throw remoteError || error;
  } finally {
    try { await quit(); } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      await fs.writeFile(reportPath, j(proof, null, 2) + '\n', { flag: 'wx' });
    }
  }
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
