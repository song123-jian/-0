const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');
const { hasAppServer } = require('./app-server-ui-process.cjs');

const executable = path.resolve(process.argv[2] || '');
const appServerPreview = process.argv.includes('--app-server');
const connectionTiming = process.argv.includes('--connection-timing');
const channelComparison = process.argv.includes('--channel-comparison');
assert.ok(!channelComparison || connectionTiming, '--channel-comparison requires --connection-timing');
if (connectionTiming) {
  assert.equal(appServerPreview, true);
  const expected = process.argv.includes('--built-artifact')
    ? path.resolve(__dirname, `../release/app-server-formal-${require('../package.json').version}/win-unpacked/Scodex工作台.exe`)
    : path.resolve(__dirname, '../../App/Scodex工作台.exe');
  assert.equal(executable.toLowerCase(), expected.toLowerCase());
} else {
  assert.match(executable, appServerPreview ? /app-server-diagnostics-preview[\\/]win-unpacked[\\/]Scodex工作台\.exe$/
    : /model-chat-latency-(?:candidate|final)[\\/]win-unpacked[\\/]Scodex工作台\.exe$/);
}
const diagnosticsOnly = process.argv.includes('--diagnostics');
assert.ok(!(diagnosticsOnly && appServerPreview), 'Legacy stream diagnostics must be verified separately');
const outputName = diagnosticsOnly ? 'diagnostics-ui.json' : 'actual-ui.json';
const resolvedOutputName = channelComparison ? 'channel-comparison-ui.json' : outputName;
const explicitOutput = process.argv.slice(3).find(argument => !argument.startsWith('--'));
const output = explicitOutput ? path.resolve(explicitOutput) : path.join(path.dirname(path.dirname(executable)), resolvedOutputName);
const model = 'latency-fixture';
const prompt = '请只回复“你好”，不要添加其他内容。';
const keys = { first: 'fixture-' + randomUUID(), second: 'fixture-' + randomUUID() };
const json = JSON.stringify;
const requests = [];
const appServerLines = new Set();
const appServerChannelProtocols = new Set();
const serverErrors = [];
const checks = [];
const servers = [];
let app, page, socket, fixture, rejectEffortScan = false, channelComparisonActive = false;
let configFilePath = '', diagnosticAddress = '';
const expectedVersion = require('../package.json').version;

async function saveFailureDiagnostics(name, error) {
  const redact = value => Object.values(keys).reduce((text, key) => text.replaceAll(key, '[redacted]'), String(value ?? ''));
  let ui = null;
  if (page) {
    ui = await page.evaluate(`(async () => {
      const button = document.querySelector(${json(buttonForRoute('API 通道测速', diagnosticAddress))});
      const result = button?.closest('.model-address-entry')?.querySelector('.model-benchmark-result');
      let connection = null;
      try {
        const saved = await window.scodex.getModelConnection();
        connection = Object.fromEntries(['baseUrl', 'model', 'apiProtocol', 'reasoningEffort', 'note', 'hasApiKey']
          .filter(key => key in saved).map(key => [key, saved[key]]));
      } catch (readError) { connection = { readError: readError.name }; }
      return { benchmarkResultText: result?.textContent || '', buttonDisabled: button?.disabled ?? null,
        formBusy: document.querySelector('.model-connection-form')?.getAttribute('aria-busy') || null, connection };
    })()`).catch(() => null);
  }
  let disk = null;
  if (configFilePath) {
    try {
      const stored = JSON.parse(await fs.readFile(configFilePath, 'utf8'));
      disk = { apiProtocol: stored.config?.apiProtocol, reasoningEffort: stored.config?.reasoningEffort,
        model: stored.config?.model, baseUrl: stored.config?.baseUrl, hasEncryptedKey: Boolean(stored.encryptedKey) };
    } catch (readError) { disk = { readError: readError.code || readError.name }; }
  }
  const report = { status: '未测试（已执行，尚未通过验收）', version: expectedVersion, executable,
    failedCheck: name, error: { name: error.name, message: redact(error.message) },
    diagnostics: { ui, disk, requests: requests.map(({ line, kind, protocol, effort }) => ({ line, kind, protocol, effort })),
      appServerChannelProtocols: [...appServerChannelProtocols], serverErrors } };
  await fs.writeFile(output + '.failed.json', json(report, null, 2) + '\n', { flag: 'wx' });
}

async function check(name, operation) {
  try {
    const evidence = await operation();
    checks.push({ name, status: '成功', evidence });
    console.log('PASS ' + name);
  } catch (error) {
    await saveFailureDiagnostics(name, error).catch(diagnosticError => console.error('DIAGNOSTIC_WRITE_FAILED ' + diagnosticError.name));
    throw error;
  }
}

async function click(selector, text, within = '') {
  const point = await wait(() => page.evaluate(`(() => {
    const root = ${within ? 'document.querySelector(' + json(within) + ')' : 'document'};
    const target = [...root?.querySelectorAll(${json(selector)}) || []].find(node =>
      !node.matches(':disabled') && node.getClientRects().length && (${json(text ?? null)} === null || node.textContent.trim() === ${json(text ?? null)}));
    if (!target) return false;
    target.scrollIntoView({ block: 'center', behavior: 'instant' });
    const bounds = target.getBoundingClientRect();
    return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  })()`), text || selector, 15000);
  await page.command('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 });
  await page.command('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 });
}

async function type(selector, text) {
  await page.evaluate(`(() => {
    const field = document.querySelector(${json(selector)});
    field.focus();
    field.select?.();
    return true;
  })()`);
  await page.command('Input.insertText', { text });
}

async function settings() {
  await click('[aria-label="设置"]');
  await click('.settings-category', '模型与连接');
  await wait(() => page.evaluate('Boolean(document.querySelector(".model-connection-form"))'), 'Model settings');
}

const frame = (delta, finishReason) => 'data: ' + json({ choices: [{ delta, finish_reason: finishReason }] }) + '\n\n';
const send = (response, status, body) => response.writeHead(status, { 'content-type': 'application/json' }).end(json(body));
const textReply = (response, content) => send(response, 200, { choices: [{ message: { content }, finish_reason: 'stop' }] });

async function fixtureRequest(line, request, response) {
  if (connectionTiming && request.method === 'HEAD') {
    assert.equal(line, 'first');
    assert.equal(request.url, '/v1');
    assert.equal(request.headers.authorization, undefined);
    assert.equal(request.headers.cookie, undefined);
    requests.push({ line, kind: 'head' });
    return response.writeHead(405).end();
  }
  assert.equal(request.headers.authorization, 'Bearer ' + keys[line]);
  if (request.url === '/v1/models' && request.method === 'GET') {
    if (appServerPreview) assert.equal(await hasAppServer(app.pid), false, 'Model list must remain an HTTP metadata request');
    requests.push({ line, kind: 'list' });
    return send(response, 200, { data: [{ id: model }] });
  }
  assert.equal(request.method, 'POST');
  let raw = '';
  for await (const chunk of request) raw += chunk;
  const body = JSON.parse(raw);
  if (request.url === '/v1/responses') {
    assert.equal(channelComparison, true);
    assert.equal(channelComparisonActive, true);
    assert.equal(body.model, model);
    assert.equal(body.stream, false);
    assert.equal(body.max_output_tokens, 64);
    assert.deepEqual(body.reasoning, { effort: 'low' });
    assert.deepEqual(body.input, [{ role: 'user', content: prompt }]);
    const count = requests.filter(entry => entry.line === line && entry.kind === 'channel-benchmark' && entry.protocol === 'responses').length;
    requests.push({ line, kind: 'channel-benchmark', protocol: 'responses', effort: body.reasoning.effort });
    if (appServerPreview && count === 0) {
      assert.equal(await hasAppServer(app.pid), true, 'Responses benchmark did not use the bundled App Server');
      appServerChannelProtocols.add('responses');
    }
    if (count === 0) return send(response, 200, { status: 'incomplete', incomplete_details: { reason: 'server_error' }, output: [
      { type: 'message', content: [{ type: 'output_text', text: '部分回复' }] },
    ] });
    await delay(20);
    return send(response, 200, { status: 'completed', model, output: [
      { type: 'message', content: [{ type: 'output_text', text: '你好' }] },
    ] });
  }
  assert.equal(request.url, '/v1/chat/completions');
  assert.equal(body.model, model);
  assert.equal(body.stream, true);
  if (body.tools?.some(tool => tool.function?.name === 'connection_probe') || (!body.tools && body.messages.length === 1 && body.messages[0].content === '你好')) {
    requests.push({ line, kind: 'connection', effort: body.reasoning_effort ?? null });
    if (rejectEffortScan && body.reasoning_effort) return send(response, 400, { error: { message: 'invalid gateway probe request' } });
    if (connectionTiming && !body.reasoning_effort) {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(frame({ reasoning_content: 'thinking' }));
      await delay(120);
      response.write(frame({ content: '你' }));
      await delay(50);
      return response.end(frame({ content: '好' }, 'stop') + 'data: [DONE]\n\n');
    }
    if (body.reasoning_effort === 'ultra') return send(response, 400, {
      error: { message: "reasoning_effort 'ultra' is not supported. Supported values: low, medium, high" },
    });
    return textReply(response, '你好');
  }
  if (body.messages[0]?.content === prompt) {
    assert.deepEqual(body.messages, [{ role: 'user', content: prompt }]);
    assert.ok(!('tools' in body));
    if (channelComparisonActive) {
      assert.equal(body.reasoning_effort, 'low');
      assert.equal(body.max_tokens, 64);
      const count = requests.filter(entry => entry.line === line && entry.kind === 'channel-benchmark' && entry.protocol === 'chat').length;
      requests.push({ line, kind: 'channel-benchmark', protocol: 'chat', effort: body.reasoning_effort });
      if (appServerPreview && count === 0) {
        assert.equal(await hasAppServer(app.pid), true, 'Chat benchmark did not use the bundled App Server');
        appServerChannelProtocols.add('chat');
      }
      if (count === 0) return response.writeHead(200, { 'content-type': 'text/event-stream' }).end('data: {invalid-json}\n\n');
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(frame({ reasoning_content: 'thinking' }));
      if (count === 2) return response.end(frame({ content: '受限回复' }, 'content_filter') + 'data: [DONE]\n\n');
      await delay(120);
      response.write(frame({ content: '你好' }));
      await delay(25);
      return response.end(frame({}, 'stop') + 'data: [DONE]\n\n');
    }
    const count = requests.filter(entry => entry.line === line && entry.kind === 'benchmark').length;
    requests.push({ line, kind: 'benchmark', effort: body.reasoning_effort ?? null });
    if (appServerPreview && count === 0) {
      assert.equal(await hasAppServer(app.pid), true, 'Benchmark did not use the bundled App Server');
      appServerLines.add(line);
    }
    if (line === 'first' && count === 1) return send(response, 503, { error: { message: 'fixture rate limit' } });
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write(frame({ reasoning_content: 'thinking' }));
    await delay(line === 'first' ? 140 : 20);
    response.write(frame({ content: '你' }));
    await delay(25);
    response.end(frame({ content: '好' }, 'stop'));
    return;
  }
  assert.equal(line, 'first');
  assert.ok(!('tools' in body));
  requests.push({ line, kind: 'chat', effort: body.reasoning_effort ?? null });
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.write(frame({ reasoning_content: 'thinking' }) + frame({ content: '{"type":"final","content":"' }));
  await delay(1600);
  response.end(frame({ content: '兼容通道正文验收"}' }, 'stop'));
}

async function listen(line) {
  const server = http.createServer((request, response) => fixtureRequest(line, request, response).catch(error => {
    // Fixture errors may include credentials from the request assertion. Keep only the error kind.
    serverErrors.push(String(error.code || error.name));
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }));
  servers.push(server);
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return 'http://127.0.0.1:' + server.address().port + '/v1';
}

async function openRenderer(profile, workbenchHome) {
  const port = await freePort();
  app = spawn(executable, ['--user-data-dir=' + profile, '--remote-debugging-port=' + port, '--disable-gpu', '--no-proxy-server'], {
    cwd: path.dirname(executable), windowsHide: true, stdio: 'ignore',
    env: { ...process.env, SCODEX_TASK_ENGINE: appServerPreview ? 'app-server-preview' : '', SCODEX_HOME: workbenchHome, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'),
      SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents'), APPDATA: path.join(fixture, 'appdata'), LOCALAPPDATA: path.join(fixture, 'localappdata') },
  });
  const target = await wait(async () => {
    if (app.exitCode !== null) throw new Error('Workbench exited before renderer initialization');
    const tabs = await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json());
    return tabs.find(tab => tab.type === 'page' && tab.url.startsWith('file:'));
  }, 'Packaged renderer startup', 45000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket);
  await ready();
}

const composer = '[aria-label="输入工作内容"]';
const ready = () => wait(() => page.evaluate('Boolean(window.scodex && document.querySelector(' + json(composer) + '))'), 'Composer ready', 30000);
const buttonForRoute = (action, address) => `[aria-label=${json(action + ' ' + address)}]`;
const settingsText = () => page.evaluate('document.querySelector(".model-connection-form").textContent');
const benchText = address => page.evaluate(`document.querySelector(${json(buttonForRoute('聊天测速', address))})?.closest('.model-address-entry')?.querySelector('.model-benchmark-result')?.textContent`);

async function verifyDiagnostics(connection) {
  await check('兼容回复状态与最近请求首段正文', async () => {
    await page.evaluate('window.scodex.saveModelConnection(' + json({ ...connection, toolProtocol: 'json' }) + ')');
    await page.command('Page.reload');
    await ready();
    await type(composer, '返回兼容通道验收正文');
    await click('[aria-label="发送消息"]');
    await wait(() => page.evaluate('document.body.innerText.includes("正在接收兼容回复，校验后显示")'), 'Visible compatibility reply state', 15000);
    await wait(() => page.evaluate('document.body.innerText.includes("兼容通道正文验收")'), 'Unwrapped reply available');
    const metrics = await wait(() => page.evaluate('window.scodex.getModelUsage().then(result => result.records.find(record => record.status === "succeeded" && Number.isFinite(record.firstVisibleTextMs)))'), 'Persisted visible text timing');
    assert.ok(Number.isFinite(metrics.firstTextMs));
    assert.ok(metrics.firstVisibleTextMs - metrics.firstTextMs >= 1000);
    await settings();
    await click('[role="tab"]', '用量与诊断');
    const panel = '[role="tabpanel"]:not([hidden]) [aria-label="模型用量与诊断"]';
    await click('summary', '最近请求', panel);
    const label = '首段正文 ' + metrics.firstVisibleTextMs + ' ms';
    await wait(() => page.evaluate(`document.querySelector(${json(panel + ' details[open]')})?.innerText.includes(${json(label)})`), 'Visible text metric shown in diagnostics');
    return { firstResponseMs: metrics.firstTokenMs, firstTextMs: metrics.firstTextMs, firstVisibleTextMs: metrics.firstVisibleTextMs };
  });
  assert.deepEqual(serverErrors, []);
}

async function main() {
  await assert.rejects(fs.access(output), { code: 'ENOENT' });
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-model-latency-ui-'));
  const profile = path.join(fixture, 'profile');
  const workbenchHome = path.join(fixture, 'scodex');
  const workspace = path.join(fixture, 'workspace');
  await Promise.all([profile, workbenchHome, workspace].map(directory => fs.mkdir(directory)));
  await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: workspace,
    projects: [{ id: 'benchmark-project', name: '聊天测速验收', path: workspace }], activeProjectId: 'benchmark-project',
    preferences: { trayEnabled: false, closeConfirmation: 'never' } }));
  await fs.writeFile(path.join(workbenchHome, 'codex-settings.json'), json({ sandboxMode: 'danger-full-access', approvalPolicy: 'never',
    networkAccess: true, networkDomains: ['127.0.0.1'], workspaceDependencies: false }));
  const [first, second] = await Promise.all([listen('first'), listen('second')]);
  diagnosticAddress = first;
  await openRenderer(profile, workbenchHome);
  const appState = await page.evaluate('window.scodex.getAppState().then(({version,userDataPath})=>({version,userDataPath}))');
  assert.equal(appState.version, expectedVersion);
  assert.equal(path.resolve(appState.userDataPath), profile);
  const connection = { name: '聊天测速验收', note: '已保存备注', baseUrl: first, addresses: [first, second], model, models: [model], apiKey: keys.first, toolProtocol: 'native' };
  if (diagnosticsOnly) {
    await verifyDiagnostics(connection);
    return;
  }
  await page.evaluate('window.scodex.saveModelConnection(' + json(connection) + ')');
  configFilePath = path.join(profile, 'model-connection.json');
  const configFile = configFilePath;
  let configBefore = await fs.readFile(configFile);
  await page.command('Page.reload');
  await ready();
  await settings();

  const activePanel = '.model-config-panel:not([hidden])';
  if (connectionTiming) {
    const result = (expression, name) => wait(() => page.evaluate(`(() => {
      const text = document.querySelector(${json(activePanel + ' .model-field-hint[role="status"]')})?.textContent;
      return text && ${expression}.test(text) ? text : false;
    })()`), name, 10000);
    await check('HEAD 网络探测不发凭据且不调用模型', async () => {
      await click(activePanel + ' button', '探测网络');
      const text = await result(/网络探测收到 HTTP 405.*不含模型推理/, 'Separate HEAD result');
      assert.deepEqual(requests.splice(0), [{ line: 'first', kind: 'head' }]);
      return { result: text, credentialsSent: false };
    });
    await check('快速测试仅发一次短问候，并区分响应头、正文和完成', async () => {
      await click(activePanel + ' button', '快速测试连接');
      const text = await result(/连接成功 · HTTP 200.*响应头 \d+ ms.*首段正文 \d+ ms.*问候完成 \d+ ms/, 'Quick greeting result');
      const [headers, firstText, duration] = Array.from(text.matchAll(/(\d+) ms/g), match => Number(match[1]));
      assert.ok(firstText - headers >= 80 && duration - firstText >= 25, text);
      assert.deepEqual(requests.splice(0), [{ line: 'first', kind: 'connection', effort: null }]);
      return { result: text, modelRequests: 1 };
    });
    await check('问候 HTTP 200 与档位 HTTP 400 分开显示', async () => {
      rejectEffortScan = true;
      await click(activePanel + ' button', '测试连接并识别档位');
      const text = await result(/连接成功 · HTTP 200.*档位识别未完成（HTTP 400），不影响问候结果.*识别额外耗时 \d+ ms（1 次请求）/, 'Separate effort error');
      assert.deepEqual(requests.splice(0).map(row => row.effort), [null, 'ultra']);
      assert.deepEqual(await fs.readFile(configFile), configBefore);
      assert.doesNotMatch(text, /连接失败/);
      const screenshot = path.join(path.dirname(output), path.basename(output, path.extname(output)) + '-connection-200-effort-400.png');
      const capture = await page.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      await fs.writeFile(screenshot, Buffer.from(capture.data, 'base64'), { flag: 'wx' });
      rejectEffortScan = false;
      return { result: text, greetingRequests: 1, effortRequests: 1, unchangedConfiguration: true, screenshot };
    });
  }
  await check('默认连接测试与独立档位探测', async () => {
    if (appServerPreview) {
      await click('.model-config-panel:not([hidden]) button', '测试连接并识别档位');
      await wait(async () => (await settingsText()).includes('可用档位：low、medium、high'), 'Verified effort detection');
      assert.deepEqual(requests.map(row => row.effort), [null, 'ultra', 'high', 'medium', 'low']);
    } else {
      await click('.model-config-panel:not([hidden]) button', '测试连接');
      await wait(async () => (await settingsText()).includes('连接成功'), 'Default connection result');
      assert.deepEqual(requests.map(row => row.effort), [null]);
      await click('.model-config-panel:not([hidden]) button', '识别推理档位');
      await wait(async () => (await settingsText()).includes('档位探测完成'), 'Optional effort detection');
      assert.deepEqual(requests.map(row => row.effort), [null, 'ultra', 'high']);
    }
    await click('[aria-label="模型1推理强度"]');
    await click('[role="option"]', 'low');
    if (channelComparison) {
      await click('button', '保存模型1', '.model-config-panel:not([hidden])');
      await wait(async () => (JSON.parse(await fs.readFile(configFile, 'utf8'))).config.reasoningEffort === 'low', 'Saved comparison reasoning effort');
      configBefore = await fs.readFile(configFile);
    }
    return { connectionEfforts: requests.map(row => row.effort), chosenComparisonEffort: 'low', savedForComparison: channelComparison };
  });

  await click('button', '管理与测速');
  await check('列表测速和聊天测速各走对应接口', async () => {
    const firstRow = `.model-address-row:has(${buttonForRoute('聊天测速', first)})`;
    await click('button', '列表测速', firstRow);
    await wait(() => page.evaluate(`document.querySelector(${json(firstRow + ' .model-latency')})?.textContent.includes('ms')`), 'List result');
    assert.equal(requests.at(-1).kind, 'list');
    await click(buttonForRoute('聊天测速', first));
    const text = await wait(async () => { const value = await benchText(first); return value?.includes('67%') && value; }, 'Mixed benchmark result');
    assert.match(text, /首段正文 \d+ ms总耗时 \d+ ms成功率 67%（2\/3）异常 HTTP 503/);
    assert.ok(Number(text.match(/首段正文 (\d+)/)[1]) >= 100);
    return { metrics: text };
  });

  await check('两线路对比和跨服务凭据隔离', async () => {
    await type('#model-api-key', 'fixture-wrong-line');
    const before = requests.length;
    await click(buttonForRoute('聊天测速', second));
    await wait(async () => (await settingsText()).includes('请为当前服务地址填写 API Key'), 'Unselected origin credential refusal');
    assert.equal(requests.length, before);
    await click(buttonForRoute('使用地址', second));
    await click(buttonForRoute('聊天测速', second));
    await wait(async () => (await settingsText()).includes('请为当前服务地址填写 API Key'), 'Old draft key blocked after origin change');
    assert.equal(requests.length, before);
    await type('#model-api-key', keys.second);
    await click(buttonForRoute('聊天测速', second));
    const secondText = await wait(async () => { const value = await benchText(second); return value?.includes('100%') && value; }, 'Second route result');
    const firstText = await benchText(first);
    assert.match(firstText, /67%（2\/3）/);
    assert.match(secondText, /首段正文 \d+ ms总耗时 \d+ ms成功率 100%（3\/3）/);
    const benchmarkRows = requests.filter(row => row.kind === 'benchmark');
    assert.deepEqual(benchmarkRows.map(row => row.effort), Array(6).fill('low'));
    assert.deepEqual(await fs.readFile(configFile), configBefore);
    assert.equal(await page.evaluate('window.scodex.getModelUsage().then(result=>result.requests)'), 0);
    const ratio = value => value.match(/成功率 (\d+)%/)[1] + '%';
    return { first: ratio(firstText), second: ratio(secondText), requestCount: benchmarkRows.length, blockedTransfers: 2 };
  });

  if (channelComparison) {
    await page.command('Page.reload');
    await ready();
    await settings();
    await click('button', '管理与测速');
    await check('未保存的 API Key 不触发通道请求', async () => {
      const before = await fs.readFile(configFile);
      const requestCount = requests.filter(row => row.kind === 'channel-benchmark').length;
      await type('#model-api-key', 'fixture-unsaved-key');
      await click(buttonForRoute('API 通道测速', first));
      await wait(() => page.evaluate('document.body.innerText.includes("请先保存模型1的 API Key")'), 'Saved key guard message');
      assert.equal(requests.filter(row => row.kind === 'channel-benchmark').length, requestCount);
      assert.deepEqual(await fs.readFile(configFile), before);
      await page.command('Page.reload');
      await ready();
      await settings();
      await click('button', '管理与测速');
      return { requestsStarted: 0, persistedConfigUnchanged: true };
    });
    await check('同强度对比仅纳入完整成功并只自动保存协议', async () => {
      const activePanel = '.model-config-panel:not([hidden])';
      await click('summary', '服务信息', activePanel);
      await type('#model-service-note', '本轮未保存备注');
      const before = JSON.parse(await fs.readFile(configFile, 'utf8'));
      assert.equal(before.config.reasoningEffort, 'low');
      assert.equal(before.config.apiProtocol, 'chat');
      channelComparisonActive = true;
      await click(buttonForRoute('API 通道测速', first));
      const resultText = await wait(() => page.evaluate(`(() => {
        const text = document.querySelector(${json(buttonForRoute('API 通道测速', first))})?.closest('.model-address-entry')?.querySelector('.model-benchmark-result')?.textContent;
        return text && text.includes('Responses API最快，已自动保存并立即生效。') ? text : false;
      })()`), 'Responses winner automatically saved');
      channelComparisonActive = false;
      assert.match(resultText, /Chat Completions：完整响应中位 \d+ ms.*完整成功 1\/3/);
      assert.match(resultText, /Responses API：完整响应中位 \d+ ms.*完整成功 2\/3/);
      const rows = requests.filter(row => row.kind === 'channel-benchmark');
      assert.deepEqual(rows.map(row => row.protocol), ['chat', 'responses', 'responses', 'chat', 'chat', 'responses']);
      assert.ok(rows.every(row => row.line === 'first' && row.effort === 'low'));
      assert.deepEqual([...appServerChannelProtocols].sort(), ['chat', 'responses']);
      const after = JSON.parse(await fs.readFile(configFile, 'utf8'));
      const expected = JSON.parse(JSON.stringify(before));
      expected.config.apiProtocol = 'responses';
      assert.deepEqual(after, expected);
      assert.equal(await page.evaluate('document.querySelector("#model-service-note").value'), '本轮未保存备注');
      await page.command('Page.reload');
      await ready();
      const persisted = await page.evaluate('window.scodex.getModelConnection()');
      assert.equal(persisted.apiProtocol, 'responses');
      assert.equal(persisted.reasoningEffort, 'low');
      assert.equal(persisted.note, '已保存备注');
      assert.deepEqual(serverErrors, []);
      return { requests: rows.length, protocols: rows.map(row => row.protocol), effort: 'low',
        completedSamples: { chat: 1, responses: 2 }, selected: persisted.apiProtocol,
        onlyProtocolPersisted: true, unsavedNotePreservedInFormButNotOnDisk: true };
    });
  }

  if (!appServerPreview) await verifyDiagnostics(connection);
  else {
    assert.deepEqual(serverErrors, []);
    assert.deepEqual([...appServerLines], ['first', 'second']);
  }
}

async function cleanup() {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  if (app?.exitCode === null && app.signalCode === null) {
    await page?.evaluate('window.scodex.quitApp()').catch(() => {});
    await wait(() => Promise.resolve(app.exitCode !== null || app.signalCode !== null), 'Candidate has exited', 15000);
  }
  socket?.close();
  if (fixture) {
    const realTemp = await fs.realpath(os.tmpdir());
    const actual = await fs.realpath(fixture);
    assert.equal(path.dirname(actual).toLowerCase(), realTemp.toLowerCase());
    assert.match(path.basename(actual), /^scodex-model-latency-ui-[a-zA-Z0-9]+$/);
    await fs.rm(actual, { recursive: true, force: true });
    await assert.rejects(fs.access(actual), { code: 'ENOENT' });
  }
}

(async () => {
  try { await main(); }
  finally { await cleanup(); }
  const asar = path.join(path.dirname(executable), 'resources', 'app.asar');
  const hash = async filename => createHash('sha256').update(await fs.readFile(filename)).digest('hex');
  const report = { status: '成功', version: expectedVersion, executable, exeSha256: await hash(executable), asarSha256: await hash(asar), checks,
    environment: 'Windows x64 Electron 45, isolated local profile, two loopback model services',
    limits: 'Verified real settings, renderer, IPC and persistence with loopback model responses.', appServerLines: [...appServerLines],
    appServerChannelProtocols: [...appServerChannelProtocols], fixtureCleaned: true };
  await fs.writeFile(output, json(report, null, 2) + '\n', { flag: 'wx' });
  console.log(output);
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
