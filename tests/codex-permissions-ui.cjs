const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const root = path.resolve(__dirname, '../..');
const executable = path.resolve(process.env.SCODEX_PERMISSION_EXE || path.join(root, 'App', 'Scodex工作台.exe'));
const runtime = path.resolve(process.env.SCODEX_NATIVE_CODEX_EXE || path.join(root, 'bin', 'codex.exe'));
const version = process.env.SCODEX_PERMISSION_VERSION || '1.3.115';
const expectPsecUnavailable = process.env.SCODEX_PERMISSION_PSEC_UNAVAILABLE === '1';
const bundled = expectPsecUnavailable || process.env.SCODEX_PERMISSION_BUNDLED === '1';
const evidence = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'scodex-permission-evidence-' + randomUUID()));
const json = JSON.stringify;
const safeQuote = (value) => `'${value.replaceAll("'", "''")}'`;
const digest = async (filename) => createHash('sha256').update(await fs.readFile(filename)).digest('hex');
const state = (client) => client.evaluate('window.scodex.getAppState().then(s => ({version:s.version, workspaceRoot:s.workspaceRoot, activeProjectId:s.activeProjectId, policy:s.permissionPolicy}))');
const status = (client) => client.evaluate(`(() => ({ running: Boolean(document.querySelector('[aria-label="停止生成"]')),
  approval: document.querySelector('.agent-approval')?.innerText || '',
  text: document.querySelector('.task-chat-view')?.innerText.slice(-2400) || '' }))()`);

async function click(client, selector, text) {
  await wait(() => client.evaluate(`(() => { const node = [...document.querySelectorAll(${json(selector)})].find(item => ${text ? `item.querySelector('strong')?.textContent === ${json(text)}` : 'true'}); if (!node || node.disabled) return false; node.click(); return true; })()`), 'click ' + (text || selector), 15_000);
}

async function setMode(client, label, settings) {
  await click(client, '[aria-label="更改权限"]');
  await click(client, '#composer-permissions-popover [role="radio"]', label);
  await wait(() => client.evaluate(`document.querySelector('[aria-label="更改权限"]')?.textContent === ${json(label)}`), 'permission change: ' + label, 15_000);
  const { policy } = await state(client);
  for (const [key, value] of Object.entries(settings)) assert.equal(policy[key], value, key);
}

async function openCommandCard(client, marker) {
  return wait(() => client.evaluate(`(() => {
    const card = [...document.querySelectorAll('details.agent-command-operation[data-operation-name="run_command"]')]
      .find(node => node.querySelector('pre[aria-label="命令"]')?.textContent.includes(${json(marker)}));
    if (!card) return false;
    const group = card.closest('details[data-group="steps"]');
    if (group && !group.open) { group.querySelector(':scope > summary').click(); return false; }
    const summary = card.querySelector(':scope > summary');
    if (!card.open) { summary.click(); return false; }
    const output = card.querySelector('[aria-label="命令输出"]');
    if (!output?.getClientRects().length) return false;
    return {
      caption: summary.innerText,
      groupCaption: group?.querySelector(':scope > summary').innerText,
      output: output.innerText,
      metadata: card.querySelector('.agent-shell-metadata').innerText,
    };
  })()`), 'Visible command card for ' + marker);
}

async function send(client, name) {
  const text = bundled
    ? `权限流程验收 ${name}：本项 PowerShell 命令只运行一次，收集真实退出码即可，即使退出码不是 0。`
    : `权限流程验收 ${name}：请执行该项约定的 PowerShell 命令，然后核对结果。`;
  await client.evaluate(`(() => { const input = document.querySelector('[aria-label="输入工作内容"]'); input.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${json(text)}); input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await click(client, '[aria-label="发送消息"]');
}

function respond(res, { command, content }) {
  const delta = command ? { tool_calls: [{ index: 0, id: 'call_' + randomUUID().replaceAll('-', ''), type: 'function', function: { name: 'run_command', arguments: json(command) } }] } : { content };
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
  res.end(`data: ${json({ choices: [{ index: 0, delta }] })}\n\ndata: ${json({ choices: [{ index: 0, delta: {}, finish_reason: command ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
}

async function main() {
  await fs.mkdir(evidence);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-permission-ui-'));
  const workspace = path.join(temp, 'project'), home = path.join(temp, 'scodex'), profile = path.join(temp, 'profile');
  const projectId = 'permission-project', chatId = 'permission-chat';
  const selectedChat = `[data-project-chat-id="${chatId}"][aria-current="true"]`;
  const report = { status: 'running', executable, version, checks: [], fixture: temp };
  let child, socket, client, server, fixtureError, canaryHits = 0;
  const check = (description) => { report.checks.push(description); console.log('PASS ' + description); };
  const requestLabel = '请求批准', fullLabel = '完全访问';
  const requestPolicy = { sandboxMode: 'workspace-write', approvalPolicy: 'on-request', networkAccess: false };
  const readOnlyPolicy = { sandboxMode: 'read-only', approvalPolicy: 'never', networkAccess: false };
  const fullPolicy = { sandboxMode: 'danger-full-access', approvalPolicy: 'never' };
  const outputs = Object.fromEntries(['blocked', 'denied', 'allowed', 'full'].map(name => [name, path.join(temp, name + '.txt')]));
  const write = (name) => `Set-Content -LiteralPath ${safeQuote(outputs[name])} -Value ${safeQuote(name)}`;
  const reason = '需要写入指定的项目外验收文件。';
  const commands = {
    inside: { command: "Set-Content -LiteralPath 'inside.txt' -Value 'inside'; Write-Output 'permission-canary'" },
    blocked: { command: write('blocked') },
    denied: { command: write('denied'), sandbox_permissions: 'require_escalated', justification: reason },
    allowed: { command: write('allowed'), sandbox_permissions: 'require_escalated', justification: reason },
    cancel: { command: "Write-Output 'PERMISSION_CANCEL_STARTED'; Start-Sleep -Seconds 12; Set-Content -LiteralPath 'cancel-not-stopped.txt' -Value 'unexpected'" },
    stream: { command: "Write-Output 'PERMISSION_STREAM_START'; Start-Sleep -Seconds 3; Write-Output 'PERMISSION_STREAM_END'; exit 7" },
  };
  const resultCode = new Map();
  const resultMessage = '权限流程已经核对。';

  async function launch() {
    const port = await freePort();
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/(?:^CODEX_|^SCODEX_|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|ACCESS_KEY|PRIVATE_KEY)/i.test(key)));
    child = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--scodex-home=' + home, '--disable-gpu'], {
      cwd: path.dirname(executable), env: { ...env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(temp, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(temp, 'rules') },
      windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = ''; child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2300); });
    const target = await wait(async () => {
      if (child.exitCode !== null) throw Error('App exited: ' + stderr);
      return (await fetch(`http://127.0.0.1:${port}/json/list`).then(r => r.json())).find(item => item.type === 'page' && item.url.startsWith('file:'));
    }, 'Actual Windows EXE', 30_000);
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
    client = connect(socket);
    await wait(() => client.evaluate('Boolean(window.scodex && document.querySelector("[aria-label=输入工作内容]"))'), 'Renderer ready');
  }

  async function quit() {
    if (!child) return;
    if (client && child.exitCode === null) await client.evaluate('window.scodex.quitApp()').catch(() => {});
    await wait(() => child.exitCode !== null, 'Actual profile exited', 15_000);
    socket?.close(); client = socket = child = null;
  }

  async function runCase(name, decision) {
    resultCode.delete(name);
    if (bundled) await client.evaluate('window.__permissionTrace.length = 0');
    await send(client, name);
    if (decision !== undefined) {
      const prompt = await wait(async () => (await status(client)).approval, 'Command approval: ' + name, 15_000);
      assert.match(prompt, /允许此命令在沙箱外运行/);
      assert.ok(prompt.includes(reason) && prompt.includes(commands[name].command), prompt);
      await assert.rejects(fs.access(outputs[name]), { code: 'ENOENT' });
      if (bundled) {
        const approval = await client.evaluate('window.__permissionTrace.find(e => e.approval)');
        assert.equal(approval.approval.method, 'item/commandExecution/requestApproval');
        assert.equal(approval.threadId, chatId);
      }
      await click(client, '.agent-approval-actions .' + (decision ? 'primary-button' : 'secondary-button'));
    }
    if (name === 'stream') {
      await wait(() => client.evaluate("window.__permissionTrace.some(e => e.type === 'item/commandExecution/outputDelta' && e.delta.includes('PERMISSION_STREAM_START'))"), 'First command output delta', 15_000);
      assert.equal(resultCode.has(name), false, 'The same turn is still collecting subprocess output');
    }
    await wait(async () => {
      if (fixtureError) throw fixtureError;
      const item = await status(client);
      if (item.approval) throw Error('Unexpected approval: ' + item.approval);
      return resultCode.has(name) && !item.running && item.text.includes(resultMessage);
    }, 'Settled command ' + name, 20_000);
    const result = resultCode.get(name);
    report.commands ??= {};
    report.commands[name] = { ok: result.ok, exitCode: result.exitCode, error: result.error, errorCode: result.errorCode };
    if (bundled) {
      const trace = await client.evaluate('window.__permissionTrace');
      const start = trace[0], end = trace.at(-1);
      assert.equal(start.type, 'turn/started');
      assert.equal(start.threadId, chatId);
      assert.equal(end.type, 'turn/completed');
      assert.equal(end.outcome, 'complete');
      assert.ok(trace.every(event => event.turnId === start.turnId && event.requestId === start.requestId));
      const command = trace.find(event => event.type === 'item/commandExecution/outputDelta');
      const text = trace.find(event => event.type === 'item/agentMessage/delta');
      report.commands[name].firstCommandOutputMs = command ? Math.round(command.time - start.time) : null;
      report.commands[name].firstRenderedTextMs = text ? Math.round(text.time - start.time) : null;
      report.commands[name].runtimeMs = end.elapsedMs;
    }
    return result;
  }

  try {
    for (const directory of [workspace, profile, path.join(home, 'bin'), path.join(temp, 'reference'), path.join(temp, 'rules')]) await fs.mkdir(directory, { recursive: true });
    if (!bundled) await fs.copyFile(runtime, path.join(home, 'bin', 'codex.exe'), require('node:fs').constants.COPYFILE_EXCL);
    await fs.writeFile(path.join(home, 'codex-settings.json'), json({ workspaceDependencies: false }), { flag: 'wx' });
    const now = new Date().toISOString();
    await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: workspace,
      projects: [{ id: projectId, name: '权限验收项目', path: workspace }], activeProjectId: projectId,
      preferences: { browserPanelOpen: false, trayEnabled: false, contextAccess: 'manual', closeConfirmation: 'never' } }), { flag: 'wx' });
    await fs.writeFile(path.join(profile, 'conversations.json'), json({ version: 2, activeId: chatId,
      conversations: [{ id: chatId, projectId, title: '执行权限验收', mode: 'answer', messages: [], createdAt: now, updatedAt: now }] }), { flag: 'wx' });
    server = http.createServer(async (req, res) => {
      try {
        if (req.method === 'GET' && req.url === '/sandbox-canary') { canaryHits += 1; res.end('sandbox-canary'); return; }
        let body = ''; for await (const part of req) body += part;
        const { messages, tools } = JSON.parse(body);
        const index = messages.findLastIndex(message => message.role === 'user');
        const name = String(messages[index]?.content).match(/权限流程验收 ([a-z-]+)：/)?.[1];
        if (!name || !Object.hasOwn(commands, name)) return respond(res, { content: 'No fixture command.' });
        const previousResults = messages.slice(index + 1).filter(message => message.role === 'tool');
        if (!previousResults.length || name === 'denied' && previousResults.length === 1) {
          assert.ok(tools?.some(tool => tool.function?.name === 'run_command'));
          return respond(res, { command: commands[name] });
        }
        resultCode.set(name, JSON.parse(previousResults.at(-1).content));
        respond(res, { content: resultMessage });
      } catch (error) { fixtureError = error; res.writeHead(500); res.end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const canary = `Invoke-WebRequest -Uri 'http://127.0.0.1:${server.address().port}/sandbox-canary' -UseBasicParsing -TimeoutSec 3 | Out-Null`;
    const networkMarker = 'SCODEX_LOOPBACK_ATTEMPT_STARTED';
    commands.network = { command: `Write-Output ${safeQuote(networkMarker)}; ${canary}` };
    commands.full = { command: `${canary}; ${write('full')}` };
    await launch();
    const initial = await state(client);
    assert.equal(initial.version, version);
    assert.equal(initial.workspaceRoot, workspace);
    assert.equal(initial.activeProjectId, projectId);
    assert.equal(initial.policy.sandboxMode, requestPolicy.sandboxMode);
    assert.equal(initial.policy.approvalPolicy, requestPolicy.approvalPolicy);
    report.executableSha256 = await digest(executable);
    report.asarSha256 = await digest(path.join(path.dirname(executable), 'resources', 'app.asar'));
    check('Formal Windows EXE and safe fresh defaults');

    await client.evaluate(`window.scodex.saveModelConnection({ name:'local permission fixture', baseUrl:${json(`http://127.0.0.1:${server.address().port}/v1`)}, model:'fixture', models:['fixture'], toolProtocol:'native', apiKey:'fixture-only' })`);
    const origin = await client.evaluate('performance.timeOrigin'); await client.command('Page.reload');
    await wait(() => client.evaluate(`performance.timeOrigin !== ${origin} && Boolean(document.querySelector(${json(selectedChat)}) && document.querySelector('[aria-label="输入工作内容"]'))`), 'Reload fixture project chat');
    if (bundled) await client.evaluate('window.__permissionTrace = []; window.scodex.onChatItemEvent(event => window.__permissionTrace.push({ ...event, time: performance.now() }))');
    const viewport = bundled ? { width: 1280, height: 800 } : { width: 1064, height: 680 };
    await client.command('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1, mobile: false });
    await client.command('Page.bringToFront');
    await wait(() => client.evaluate(`innerWidth === ${viewport.width} && innerHeight === ${viewport.height}`), 'Actual permission viewport');
    if (expectPsecUnavailable) {
      report.scenario = 'ProcessContainer unavailable on the Windows host';
      const errorCode = 'windows_sandbox_unavailable';
      const modes = [
        { name: 'psec-workspace', label: requestLabel, policy: requestPolicy },
        { name: 'psec-readonly', label: '只读', policy: readOnlyPolicy },
      ];
      for (const mode of modes) {
        mode.marker = 'SCODEX_START_' + mode.name;
        const file = path.join(workspace, mode.name + '.txt');
        await assert.rejects(fs.access(file), { code: 'ENOENT' });
        commands[mode.name] = {
          command: `Write-Output ${safeQuote(mode.marker)}; Set-Content -LiteralPath ${safeQuote(file)} -Value 'unexpected'`,
          timeout_ms: 12_000,
        };
        await setMode(client, mode.label, mode.policy);
        const result = await runCase(mode.name);
        assert.equal(result.ok, false);
        assert.equal(result.errorCode, errorCode, result.output || result.error);
        assert.match(result.error, /PSEC.*命令未执行/);
        assert.match(result.output, /backend_unavailable/);
        assert.ok(!result.output.includes(mode.marker), result.output);
        assert.equal(result.timedOut, false);
        await assert.rejects(fs.access(file), { code: 'ENOENT' });
        const trace = await client.evaluate('window.__permissionTrace');
        assert.ok(trace.every(item => !item.approval));
        assert.equal(trace.find(item => item.type === 'item/completed' && item.item?.type === 'commandExecution')?.item.operation.errorCode, errorCode);
        const card = await openCommandCard(client, mode.marker);
        assert.match(card.caption, /Windows 命令隔离不可用/);
        if (card.groupCaption) assert.match(card.groupCaption, /Windows 命令隔离不可用/);
        assert.match(card.output, /PSEC.*命令未执行/);
        assert.match(card.metadata, /隔离组件退出码/);
        report.commands[mode.name].card = card;
        report.commands[mode.name].targetFileAbsent = true;
        check(mode.label + ' shows the PSEC diagnosis and refuses the command without a write');
      }
      const plainMarker = 'SCODEX_PLAIN_NONZERO';
      commands['plain-exit'] = { command: `Write-Output ${safeQuote(plainMarker)}; exit 7` };
      await setMode(client, fullLabel, fullPolicy);
      const ordinary = await runCase('plain-exit');
      assert.equal(ordinary.ok, false);
      assert.equal(ordinary.exitCode, 7);
      assert.equal(ordinary.errorCode, undefined);
      const ordinaryCard = await openCommandCard(client, plainMarker);
      assert.match(ordinaryCard.caption, /命令执行失败/);
      assert.match(ordinaryCard.output, new RegExp(plainMarker));
      assert.doesNotMatch(ordinaryCard.metadata, /隔离组件退出码/);
      report.commands['plain-exit'].card = ordinaryCard;
      check('A real command that exits 7 keeps the ordinary failure label');
      await wait(async () => {
        const saved = JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8'));
        const chat = saved.conversations.find(item => item.id === chatId);
        const operations = chat?.messages.flatMap(item => item.operations || []) || [];
        return modes.every(mode => operations.some(item => item.errorCode === errorCode && item.detail.includes(mode.marker)));
      }, 'Both PSEC operation codes saved in the fixture chat');
      await quit();
      await launch();
      for (const mode of modes) {
        const card = await openCommandCard(client, mode.marker);
        assert.match(card.caption, /Windows 命令隔离不可用/);
        assert.match(card.output, /PSEC.*命令未执行/);
        assert.match(card.metadata, /隔离组件退出码/);
      }
      report.restarted = true;
      check('Both command diagnoses persist in the chat after a real restart');
      report.status = 'passed';
      return;
    }
    await click(client, '[aria-label="更改权限"]');
    await client.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const menu = await client.evaluate(`(() => { const box = document.querySelector('#composer-permissions-popover'), r = box.getBoundingClientRect(); return { bounds:{ top:r.top, left:r.left, right:r.right, bottom:r.bottom, width:innerWidth, height:innerHeight }, names:[...box.querySelectorAll('[role="radio"] strong')].map(node=>node.textContent), fits:r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight }; })()`);
    assert.deepEqual(menu.names, ['只读', requestLabel, fullLabel]); assert.ok(menu.fits, JSON.stringify(menu));
    const png = await client.command('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.join(evidence, 'permissions-menu.png'), Buffer.from(png.data, 'base64'), { flag: 'wx' });
    await client.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await wait(() => client.evaluate(`!document.querySelector('#composer-permissions-popover') && document.activeElement?.getAttribute('aria-label') === '更改权限'`), 'Escape restores focus');
    check('Three permission choices fit at ' + viewport.width + 'x' + viewport.height + ' and Escape restores focus');

    await setMode(client, '只读', readOnlyPolicy);
    await setMode(client, requestLabel, { sandboxMode: 'workspace-write', approvalPolicy: 'on-request', networkAccess: false });
    assert.equal((await runCase('inside')).ok, true);
    assert.equal((await fs.readFile(path.join(workspace, 'inside.txt'), 'utf8')).trim(), 'inside');
    assert.equal((await runCase('blocked')).ok, false);
    await assert.rejects(fs.access(outputs.blocked), { code: 'ENOENT' });
    const network = await runCase('network');
    assert.equal(network.ok, false);
    assert.match(network.output, new RegExp(networkMarker));
    assert.equal(network.errorCode, undefined);
    assert.equal(canaryHits, 0);
    check('No approval for in-project commands; native isolation blocks outside writes and direct network');

    assert.equal((await runCase('denied', false)).ok, false);
    await assert.rejects(fs.access(outputs.denied), { code: 'ENOENT' });
    assert.equal((await runCase('allowed', true)).ok, true);
    assert.equal((await fs.readFile(outputs.allowed, 'utf8')).trim(), 'allowed');
    assert.equal((await state(client)).policy.approvalPolicy, 'on-request');
    check('Denial blocks execution and duplicate prompts; allow once does not change mode');

    if (bundled) {
      const streamed = await runCase('stream');
      assert.equal(streamed.exitCode, 7);
      assert.match(streamed.output, /PERMISSION_STREAM_START[\s\S]*PERMISSION_STREAM_END/);
      check('Command output reaches the renderer before exit; exit 7 and both lines reach the model');
      await client.evaluate('window.__permissionTrace.length = 0');
      await send(client, 'cancel');
      const active = await wait(() => client.evaluate("window.__permissionTrace.find(e => e.type === 'item/commandExecution/outputDelta' && e.delta.includes('PERMISSION_CANCEL_STARTED'))"), 'Real command running before stop');
      await click(client, '[aria-label="停止生成"]');
      const ended = await wait(() => client.evaluate("window.__permissionTrace.find(e => e.type === 'turn/completed')"), 'Terminal after command stop');
      assert.equal(ended.outcome, 'cancelled');
      assert.equal(ended.turnId, active.turnId);
      const command = await client.evaluate('window.__permissionTrace.find(e => e.type === "item/completed" && e.item.id === ' + json(active.itemId) + ')');
      assert.equal(command.item.status, 'cancelled');
      assert.match(command.item.operation.output, /PERMISSION_CANCEL_STARTED/);
      await assert.rejects(fs.access(path.join(workspace, 'cancel-not-stopped.txt')), { code: 'ENOENT' });
      assert.equal(resultCode.has('cancel'), false);
      report.cancelledCommand = { outcome: ended.outcome, itemStatus: command.item.status, partialOutputRetained: true };
      check('Stopping a live subprocess ends the same turn and prevents its remaining write');
    }
    await setMode(client, fullLabel, fullPolicy);
    assert.equal((await runCase('full')).ok, true);
    assert.equal((await fs.readFile(outputs.full, 'utf8')).trim(), 'full');
    assert.equal(canaryHits, 1);
    await quit(); await launch();
    assert.equal((await state(client)).policy.sandboxMode, 'danger-full-access');
    await setMode(client, requestLabel, requestPolicy);
    await quit(); await launch();
    const restricted = (await state(client)).policy;
    for (const [key, value] of Object.entries(requestPolicy)) assert.equal(restricted[key], value, key);
    check('Full access writes outside the project and reaches the network directly; modes persist across real restarts');
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed'; report.error = error.stack; report.fixtureError = fixtureError?.message;
    report.renderer = await (client ? status(client).catch(() => null) : null);
    process.exitCode = 1; console.error(error);
  } finally {
    try { await quit(); report.processExited = true; } catch (error) { report.exitError = error.message; process.exitCode = 1; }
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    if (report.processExited && report.status === 'passed' && await fs.realpath(temp) === temp && path.dirname(temp) === await fs.realpath(os.tmpdir())) {
      try { await fs.rm(temp, { recursive: true, force: true }); report.fixtureRemoved = true; } catch (error) { report.cleanupError = error.code; }
    }
    const output = path.join(evidence, 'permissions-ui.json');
    await fs.writeFile(output, json(report, null, 2) + '\n', { flag: 'wx' });
    console.log(json({ status: report.status, checks: report.checks.length, report: output }));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
