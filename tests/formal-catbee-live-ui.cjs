'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const os = require('node:os');
const path = require('node:path');
const { estimateContextInput } = require('../electron/context-compression.cjs');

const [executableInput, reportInput, version, scenario] = process.argv.slice(2);
const apiKey = process.env.SCODEX_LIVE_API_KEY;
assert.ok(executableInput && reportInput && version, 'Usage: node tests/formal-catbee-live-ui.cjs <EXE> <report.json> <version> [--bounded-context]');
assert.ok(!scenario || scenario === '--bounded-context', 'Unknown test scenario');
assert.ok(apiKey && /^sk-[A-Za-z0-9_-]{20,}$/.test(apiKey), 'SCODEX_LIVE_API_KEY is required');

const executable = path.resolve(executableInput);
const reportPath = path.resolve(reportInput);
const root = path.resolve(__dirname, '../..');
const protectedRoot = path.join(root, 'data', 'desktop');
const endpoint = 'https://catbee.online/v1';
const model = 'gpt-6.2-sol';
const contextWindowTokens = scenario === '--bounded-context' ? 18_000 : 0;
const expectedMarker = contextWindowTokens ? 'BAMBOO-SYNC-4726' : 'OK-Scodex-公网链路';
const prompt = contextWindowTokens ? '历史记录中的唯一验收编号是什么？只输出编号，不要添加其他文字。'
  : '请只输出 OK-Scodex-公网链路，不要添加其他文字。';
const protectedFiles = [
  'agent-runs.json', 'conversations.json', 'device-profile.json', 'learning-memory.json',
  'model-capabilities.json', 'model-connection.json', 'settings.json',
];
const json = JSON.stringify;

async function sha256(file) {
  return crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex').toUpperCase();
}

async function protectedHashes() {
  return Object.fromEntries(await Promise.all(protectedFiles.map(async name => [name, await sha256(path.join(protectedRoot, name))])));
}

async function waitFor(predicate, label, timeout = 60000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(label + (last ? ': ' + last.message : ''));
}

function connect(socket) {
  let id = 0;
  const pending = new Map();
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    const item = pending.get(message.id);
    if (!item) return;
    pending.delete(message.id);
    clearTimeout(item.timer);
    if (message.error) item.reject(new Error(message.error.message));
    else item.resolve(message.result);
  });
  const command = (method, params = {}) => new Promise((resolve, reject) => {
    const key = ++id;
    const timer = setTimeout(() => {
      pending.delete(key);
      reject(new Error('CDP timeout: ' + method));
    }, 60000);
    pending.set(key, { resolve, reject, timer });
    socket.send(json({ id: key, method, params }));
  });
  return {
    command,
    evaluate(expression) {
      return command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
        .then(response => {
          if (response.exceptionDetails) throw new Error((response.exceptionDetails.exception?.description || response.exceptionDetails.text || 'CDP evaluation failed') + ' [expression=' + String(expression).slice(0, 240) + ']');
          return response.result?.value;
        });
    },
  };
}

async function freePort() {
  const net = require('node:net');
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function main() {
  assert.equal(fsSync.existsSync(reportPath), false, 'Report already exists');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-catbee-formal-'));
  const profile = path.join(temporary, 'profile');
  const home = path.join(temporary, 'home');
  const reference = path.join(temporary, 'reference');
  const agents = path.join(temporary, 'agents');
  const workspace = path.join(temporary, 'workspace');
  const report = {
    status: '未测试（已执行，尚未通过验收）',
    version,
    executable,
    endpoint,
    model,
    purpose: '隔离 profile 中对正式 Scodex EXE 的公网模型列表、发送、持久化、重启解密及错误恢复验收',
    credential: { supplied: true, writtenToFormalProfile: false, includedInReport: false },
    checks: [],
  };
  let child;
  let socket;
  let page;
  let fixtureRemoved = false;
  let step = 'initialization';
  const config = {
    name: 'Cat Bee 公网模型',
    note: '隔离 profile 公网链路验收',
    website: 'https://catbee.online',
    baseUrl: endpoint,
    addresses: [endpoint],
    models: [model],
    model,
    apiProtocol: 'chat',
    toolProtocol: 'auto',
    reasoningEffort: '',
    retryLimit: 1,
    reportUsage: false,
    apiKey,
    ...(contextWindowTokens ? { contextWindowTokens, maxOutputTokens: 512 } : {}),
  };
  const badConfig = { ...config, name: 'Cat Bee 错误恢复验收', baseUrl: 'http://127.0.0.1:1/v1', addresses: ['http://127.0.0.1:1/v1'], apiKey: 'loopback-connection-test' };

  const start = async () => {
    const port = await freePort();
    child = spawn(executable, [
      '--remote-debugging-port=' + port,
      '--scodex-profile=' + profile,
      '--user-data-dir=' + profile,
      '--disable-gpu',
    ], {
      cwd: path.dirname(executable),
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        ...process.env,
        SCODEX_HOME: home,
        SCODEX_REFERENCE_HOME: reference,
        SCODEX_REFERENCE_AGENTS_HOME: agents,
        NO_PROXY: '127.0.0.1,localhost,catbee.online',
      },
    });
    let diagnostics = '';
    child.stderr.on('data', value => { diagnostics = (diagnostics + value.toString()).slice(-5000); });
    const target = await waitFor(async () => {
      if (child.exitCode !== null) throw new Error('EXE exited: ' + diagnostics);
      const targets = await fetch('http://127.0.0.1:' + port + '/json/list').then(result => result.json());
      return targets.find(item => item.type === 'page' && item.url.includes('index.html'));
    }, '正式 EXE 启动');
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await once(socket, 'open');
    page = connect(socket);
    await waitFor(() => page.evaluate('Boolean(window.scodex && document.querySelector(".app-shell"))'), '工作台渲染器就绪');
    assert.equal(await page.evaluate('window.scodex.getAppState().then(state => state.version)'), version);
  };

  const close = async () => {
    if (page && child && child.exitCode === null) {
      await page.evaluate('window.scodex.quitApp()').catch(() => {});
      await waitFor(() => child.exitCode !== null, '正式 EXE 退出', 20000);
    }
    socket?.close();
    page = null;
    socket = null;
  };

  const click = async (text, selector = 'button') => page.evaluate(`(() => {
    const item = [...document.querySelectorAll(${json(selector)})].find(element => element.textContent.trim() === ${json(text)});
    if (!item || item.disabled) throw new Error('按钮不可用: ' + ${json(text)});
    item.click();
    return true;
  })()`);
  const clickSelector = selector => page.evaluate(`(() => { const item = document.querySelector(${json(selector)}); if (!item) throw new Error('元素不存在: ' + ${json(selector)}); item.click(); return true; })()`);
  const fill = async (selector, value) => page.evaluate(`(() => {
    const item = document.querySelector(${json(selector)});
    if (!item) throw new Error('输入框不存在: ' + ${json(selector)});
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
      || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter.call(item, ${json(value)});
    item.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  const openModels = async () => {
    await waitFor(() => page.evaluate('Boolean(document.querySelector(\'[aria-label="设置"]\'))'), '设置入口');
    await clickSelector('[aria-label="设置"]');
    await click('模型与连接', '.settings-category');
    await waitFor(() => page.evaluate('Boolean(document.querySelector("#model-service-name"))'), '模型设置页');
  };
  const save = value => page.evaluate('window.scodex.saveModelConnection(' + json(value) + ')');
  const reload = async () => {
    const origin = await page.evaluate('performance.timeOrigin');
    await page.command('Page.reload');
    await waitFor(() => page.evaluate(`performance.timeOrigin !== ${json(origin)} && Boolean(document.querySelector('.app-shell'))`), '工作台重载');
  };
  const readConversation = async () => JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8'));

  try {
    await Promise.all([profile, home, reference, agents, workspace].map(directory => fs.mkdir(directory, { recursive: true })));
    await fs.writeFile(path.join(profile, 'settings.json'), json({
      workspaceRoot: workspace,
      projects: [{ id: 'public', name: '公网模型验收', path: workspace }],
      activeProjectId: 'public',
      preferences: { closeConfirmation: 'never', trayEnabled: false, notifyOnIssues: false, notifyOnComplete: false },
    }), { flag: 'wx' });
    const now = new Date().toISOString();
    const syntheticHistory = contextWindowTokens ? Array.from({ length: 3 }, (_, index) => [
      { id: `live-user-${index}`, role: 'user', content: `请记录第 ${index + 1} 段验收资料。` },
      { id: `live-assistant-${index}`, role: 'assistant', content: (index === 2 ? `本次唯一验收编号为 ${expectedMarker}。\n` : '')
        + '这是一段用于验证历史压缩的合成资料，内容与验收编号无关。'.repeat(245) },
    ]).flat() : [];
    const rawEstimate = estimateContextInput(syntheticHistory);
    if (contextWindowTokens) assert.ok(rawEstimate > contextWindowTokens, 'Synthetic history should exceed the configured window');
    await fs.writeFile(path.join(profile, 'conversations.json'), json({ version: 2, activeId: 'public-chat', conversations: [{
      id: 'public-chat', title: '公网模型验收', projectId: 'public', messages: syntheticHistory.map(message => ({ ...message, createdAt: now })), createdAt: now, updatedAt: now,
    }] }), { flag: 'wx' });
    await fs.writeFile(path.join(home, 'codex-settings.json'), json({
      sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true,
      networkDomains: ['catbee.online', '127.0.0.1'], workspaceDependencies: false,
    }), { flag: 'wx' });
    report.formalExeSha256 = await sha256(executable);
    report.formalAsarSha256 = await sha256(path.join(path.dirname(executable), 'resources', 'app.asar'));
    report.protectedHashesBefore = await protectedHashes();

    step = 'start';
    await start();
    step = 'save-public-config';
    await save(config);
    step = 'reload-after-public-config';
    await reload();
    const publicState = await page.evaluate('window.scodex.getModelConnection()');
    assert.equal(publicState.model, model);
    assert.equal(publicState.hasCredential, true);
    assert.equal(JSON.stringify(publicState).includes(apiKey), false);
    report.checks.push({ name: '隔离 profile 保存公网模型配置并隐藏明文凭据', status: '通过', model: publicState.model, hasCredential: publicState.hasCredential, publicStateContainsKey: false });

    step = 'public-model-list';
    await openModels();
    step = 'public-model-list-click';
    await click('获取模型列表');
    step = 'public-model-list-wait';
    await waitFor(() => page.evaluate('Boolean(document.querySelector(".model-list"))'), '公网模型列表');
    const listed = await page.evaluate('document.querySelector(".model-list") ? document.querySelector(".model-list").textContent : ""');
    assert.ok(listed.includes(model));
    report.checks.push({ name: '正式 EXE 通过 catbee 公网读取模型列表', status: '通过', modelListed: listed.includes(model), message: (await page.evaluate('document.querySelector(".model-message") ? document.querySelector(".model-message").textContent : ""')).slice(0, 160) });

    step = 'open-composer';
    await clickSelector('[aria-label="主页"]');
    step = 'fill-composer';
    await fill('textarea[aria-label="输入工作内容"]', prompt);
    step = 'send-public-message';
    await clickSelector('[aria-label="发送消息"]');
    step = 'wait-public-message';
    await waitFor(() => page.evaluate('Array.from(document.querySelectorAll(".assistant-message .message-progress")).at(-1)?.dataset.state === "complete"'), '公网模型聊天完成', contextWindowTokens ? 150000 : 60000);
    step = 'read-public-message';
    const conversation = await waitFor(async () => {
      try {
        const current = await readConversation();
        const chat = current.conversations.find(item => item.id === current.activeId);
        const last = chat?.messages.at(-1);
        return chat?.messages.length >= syntheticHistory.length + 2 && last?.role === 'assistant'
          && typeof last.content === 'string' && last.content.length > 0 ? current : false;
      } catch { return false; }
    }, '公网响应持久化');
    const reply = conversation.conversations.find(item => item.id === conversation.activeId)?.messages.at(-1);
    assert.equal(reply?.role, 'assistant');
    assert.ok(reply?.content);
    const replyText = String(reply.content);
    report.checks.push({ name: '正式 EXE 发送公网模型请求并持久化响应', status: '通过', assistantMessagePersisted: true, replyLength: replyText.length, containsExpectedMarker: replyText.includes(expectedMarker), model: reply.model || model });

    if (contextWindowTokens) {
      step = 'verify-bounded-context';
      const chat = conversation.conversations.find(item => item.id === conversation.activeId);
      assert.deepEqual(chat.messages.slice(0, syntheticHistory.length).map(({ id, role, content }) => ({ id, role, content })), syntheticHistory);
      assert.ok(reply.operations?.some(operation => operation.name === 'context_compaction' && operation.status === 'succeeded'), 'Expected successful automatic compaction');
      assert.ok(reply.contextCheckpoint?.summary?.includes(expectedMarker), 'Summary should retain the verification marker');
      assert.ok(replyText.includes(expectedMarker), 'The model should answer using the verification marker');
      const { sentTokens, reservedOutputTokens, windowTokens } = reply.contextUsage || {};
      assert.equal(windowTokens, contextWindowTokens);
      assert.equal(reservedOutputTokens, 512);
      assert.ok(sentTokens > 0 && sentTokens + reservedOutputTokens <= contextWindowTokens, 'The original request budget should be respected');
      report.checks.push({ name: '公网模型自动摘要后续答并保留原历史', status: '通过', rawEstimate, sentTokens,
        reservedOutputTokens, windowTokens, originalMessages: syntheticHistory.length });
    }

    step = 'save-bad-config';
    await save(badConfig);
    step = 'reload-bad-config';
    await reload();
    step = 'bad-model-list';
    await openModels();
    step = 'bad-model-list-click';
    await click('获取模型列表');
    step = 'bad-model-list-wait';
    const errorMessage = await waitFor(() => page.evaluate('document.querySelector(".model-message[role=alert]") ? document.querySelector(".model-message[role=alert]").textContent : ""'), '公网错误状态');
    assert.ok(errorMessage);
    report.checks.push({ name: '模型连接错误状态可见', status: '通过', errorVisible: true, errorMessage: String(errorMessage).slice(0, 180) });

    step = 'restore-public-config';
    await save(config);
    step = 'reload-restored-config';
    await reload();
    step = 'recovered-model-list';
    await openModels();
    step = 'recovered-model-list-click';
    await click('获取模型列表');
    step = 'recovered-model-list-wait';
    await waitFor(() => page.evaluate('Boolean(document.querySelector(".model-list"))'), '公网模型错误恢复');
    assert.ok((await page.evaluate('document.querySelector(".model-list") ? document.querySelector(".model-list").textContent : ""')).includes(model));
    report.checks.push({ name: '公网模型连接错误后可恢复', status: '通过', recoveredModelListed: true });

    step = 'restart-before-recovery';
    await close();
    step = 'restart-after-recovery';
    await start();
    step = 'read-after-restart';
    const afterRestart = await page.evaluate('window.scodex.getModelConnection()');
    assert.equal(afterRestart.model, model);
    assert.equal(afterRestart.hasCredential, true);
    assert.equal(JSON.stringify(afterRestart).includes(apiKey), false);
    step = 'restart-model-list';
    await openModels();
    step = 'restart-model-list-click';
    await click('获取模型列表');
    step = 'restart-model-list-wait';
    await waitFor(() => page.evaluate('Boolean(document.querySelector(".model-list"))'), '重启后公网模型列表');
    assert.ok((await page.evaluate('document.querySelector(".model-list") ? document.querySelector(".model-list").textContent : ""')).includes(model));
    const afterRestartConversation = await readConversation();
    const persistedReply = afterRestartConversation.conversations.find(item => item.id === afterRestartConversation.activeId)?.messages.at(-1);
    assert.equal(persistedReply?.role, 'assistant');
    if (contextWindowTokens) {
      assert.deepEqual(persistedReply.contextCheckpoint, reply.contextCheckpoint);
      assert.deepEqual(persistedReply.contextUsage, reply.contextUsage);
    }
    report.checks.push({ name: '正式 EXE 重启后凭据解密、模型列表和历史响应保持可用', status: '通过', hasCredential: true, modelListed: true, assistantMessagePersisted: true });

    await close();
    report.protectedHashesAfter = await protectedHashes();
    report.formalUserDataUnchanged = JSON.stringify(report.protectedHashesBefore) === JSON.stringify(report.protectedHashesAfter);
    assert.equal(report.formalUserDataUnchanged, true);
    report.status = '成功';
  } catch (error) {
    report.status = '未测试（已执行，尚未通过验收）';
    report.failure = { step, name: error.name, message: String(error.message || error).slice(0, 500) };
    if (page) report.lastUi = await page.evaluate('({title:document.title,view:document.querySelector(".settings-detail-heading h1")?.textContent,message:document.querySelector(".model-message")?.textContent,body:document.body.innerText.slice(-1200)})').catch(() => null);
    process.exitCode = 1;
  } finally {
    try { await close(); } catch (error) { report.cleanupError = String(error.message || error).slice(0, 300); process.exitCode = 1; }
    try {
      const real = await fs.realpath(temporary);
      assert.equal(path.dirname(real).toLowerCase(), os.tmpdir().toLowerCase());
      await fs.rm(real, { recursive: true, force: true, maxRetries: 3 });
      fixtureRemoved = true;
    } catch (error) {
      report.fixture = temporary;
      report.fixtureRemoval = String(error.message || error).slice(0, 300);
      process.exitCode = 1;
    }
    report.fixtureRemoved = fixtureRemoved;
    await fs.writeFile(reportPath, json(report, null, 2).replaceAll(apiKey, '[REDACTED]') + '\n', { flag: 'wx' });
  }
}

main().catch(error => { console.error('FORMAL_CATBEE_LIVE_FAILED=' + String(error.message || error).replace(/sk-[A-Za-z0-9_-]{12,}/g, '[credential]')); process.exitCode = 1; });
