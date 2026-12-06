// Formal Windows EXE with a separate profile, for live requests and Markdown replay.
const assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const { constants: fsConstants } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { connect, freePort, wait } = require('./agent-workflow-ui.cjs');
const { capabilityKey, modelCapability } = require('../electron/model-capabilities.cjs');

const [exeArg, outputArg, version, connectionArg, resumeArg, priorVersion = version] = process.argv.slice(2);
const replay = connectionArg === '--replay';
const relay = ['--relay', '--relay-responses'].includes(connectionArg) ? new URL(resumeArg) : null;
const relayProtocol = connectionArg === '--relay-responses' ? 'responses' : 'chat';
if (relay && (relay.protocol !== 'http:' || relay.hostname !== '127.0.0.1' || !relay.port || relay.pathname !== '/scodex/v1'
    || relay.search || relay.hash || relay.username || relay.password)) throw Error('Invalid isolated fixture relay address');
const resumeLive = connectionArg === '--resume';
const completionTimeoutMs = relay ? Number(process.env.SCODEX_PARITY_UI_COMPLETION_TIMEOUT_MS ?? 175000) : 175000;
assert.ok(Number.isSafeInteger(completionTimeoutMs) && completionTimeoutMs >= 175000 && completionTimeoutMs <= 305000,
  'SCODEX_PARITY_UI_COMPLETION_TIMEOUT_MS must be 175000–305000 milliseconds');
if (!exeArg || !outputArg || !version || !connectionArg || (replay || resumeLive || Boolean(relay)) !== Boolean(resumeArg)) {
  throw Error('Usage: node tests/chat-output-live-ui.cjs EXE OUTPUT_DIR VERSION EXISTING_CONNECTION_FILE | --relay LOOPBACK_URL | --relay-responses LOOPBACK_URL | --replay MARKDOWN_FILE | --resume PRIOR_LIVE_REPORT [PRIOR_VERSION]');
}
const exe = path.resolve(exeArg), output = path.resolve(outputArg), q = JSON.stringify;
const asar = path.join(path.dirname(exe), 'resources', 'app.asar');
const title = 'Scodex 真实聊天输出验收';
const p1 = 'Scodex 聊天界面使用三项页头操作。';
const p2 = '项目验收记录已保留。';
const expected = `${p1}\n\n${p2}\n\n- **压缩回归**：7 项\n- **文件修改卡**：4 项\n\n核对项：\`答复一致性\``;
const defaultPrompt = '项目资料：Scodex 聊天页头保留聊天选项、聊天摘要和第三工作台；正式入口已通过上下文压缩 7 项和文件修改卡 4 项回归。\n' +
  '这是一次仅对话的排版验收。根据上述资料，原样返回下列 Markdown，不要套代码块、添加解释或调用工具：\n\n' + expected;
const promptFile = process.env.SCODEX_CHAT_OUTPUT_PROMPT_FILE ? path.resolve(process.env.SCODEX_CHAT_OUTPUT_PROMPT_FILE) : null;
const parityMode = Boolean(promptFile) && !replay && !resumeLive;
const markdownMode = Boolean(promptFile) || replay;
const longReplay = replay && process.env.SCODEX_CHAT_OUTPUT_LONG_REPLAY === '1';
let prompt = defaultPrompt;
const hash = text => createHash('sha256').update(text).digest('hex');
const norm = text => text.replace(/\r\n/g, '\n');
const report = { status: 'running', version, exe, startedAt: new Date().toISOString(), checks: [] };
let app, socket, page, fixture, profile, home, workspace, expectedBaseUrl;
let matchedCapability;
const protectedFiles = [];
const val = code => page.evaluate(code);
const record = (name, evidence) => { report.checks.push({ name, evidence }); console.log('PASS ' + name); };
const chatState = () => val('window.scodex.getAppState().then(s => ({ version:s.version, profile:s.userDataPath, scope:s.preferences.contextAccess, chat:s.library.conversations.find(c=>c.id==="live-output") }))');

async function setup() {
  const source = relay ? null : path.resolve(connectionArg);
  const connection = relay ? { config: { baseUrl: relay.href, model: process.env.SCODEX_PARITY_MODEL, name: 'Fixture relay',
    apiProtocol: relayProtocol, reasoningEffort: process.env.SCODEX_PARITY_EFFORT, toolProtocol: 'native', retryLimit: 0, maxOutputTokens: 0 } }
    : JSON.parse(await fs.readFile(source, 'utf8'));
  const { baseUrl, model, name, apiProtocol, reasoningEffort, toolProtocol, retryLimit, maxOutputTokens, temperature } = connection.config;
  expectedBaseUrl = baseUrl;
  const service = new URL(baseUrl);
  let userBoundKey;
  if (relay) {
    assert.ok(model && parityMode);
    if (process.env.SCODEX_CHAT_OUTPUT_MATCH_EFFORT === '1') {
      matchedCapability = { supported: true, efforts: [reasoningEffort], complete: true, source: 'metadata' };
    }
  } else {
    const originalState = JSON.parse(await fs.readFile(path.join(path.dirname(source), 'Local State'), 'utf8'));
    userBoundKey = originalState.os_crypt?.encrypted_key;
    assert.equal(service.protocol, 'https:');
    assert.ok(!/^(?:localhost|127\.|\[::1\])/i.test(service.hostname));
    assert.ok(connection.encryptedKey && connection.keyOrigin === service.origin && connection.config.routeEnabled, 'The configured HTTPS route requires a matching encrypted credential');
    assert.ok(userBoundKey && !originalState.os_crypt?.app_bound_encrypted_key, 'The profile requires a Windows user-bound OS encryption key');
    if (parityMode && process.env.SCODEX_CHAT_OUTPUT_MATCH_EFFORT === '1') {
      const records = JSON.parse(await fs.readFile(path.join(path.dirname(source), 'model-capabilities.json'), 'utf8'));
      matchedCapability = modelCapability(baseUrl, model, records);
      assert.ok(matchedCapability.supported === true && matchedCapability.efforts.includes(reasoningEffort),
        'The existing model capability must confirm the requested effort');
    }
  }
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-output-live-'));
  profile = path.join(fixture, 'profile'); home = path.join(fixture, 'home'); workspace = path.join(fixture, 'project');
  if (promptFile) {
    prompt = await fs.readFile(promptFile, 'utf8');
    assert.ok(prompt.trim(), 'The selected prompt fixture must not be empty');
    assert.notEqual(prompt.charCodeAt(0), 0xfeff, 'The selected prompt fixture must not contain a UTF-8 BOM');
  }
  const credentialFile = path.join(profile, 'model-connection.json'), localState = path.join(profile, 'Local State');
  protectedFiles.push(credentialFile, localState);
  await Promise.all([profile, home, workspace].map(dir => fs.mkdir(dir)));
  const now = new Date().toISOString();
  await Promise.all([
    // Chromium needs the OS-protected profile key even for the same Windows user. No plaintext is exported.
    !relay && fs.writeFile(localState, q({ os_crypt: { encrypted_key: userBoundKey } }), { flag: 'wx', mode: 0o600 }),
    !relay && fs.writeFile(credentialFile, q({ config: { name, baseUrl, model, models: [model], toolProtocol,
      ...(parityMode ? { apiProtocol, reasoningEffort, retryLimit, maxOutputTokens, ...(Number.isFinite(temperature) ? { temperature } : {}) } : { retryLimit: 0, maxOutputTokens: 1024 }),
      routeEnabled: true, subagentRouteEnabled: false, advisorRouteEnabled: false,
      mode4RouteEnabled: false, mode5RouteEnabled: false, mode6RouteEnabled: false, autoHandoffEnabled: false,
    }, encryptedKey: connection.encryptedKey, keyOrigin: connection.keyOrigin }), { flag: 'wx', mode: 0o600 }),
    matchedCapability && fs.writeFile(path.join(profile, 'model-capabilities.json'),
      q({ [capabilityKey(baseUrl, model)]: matchedCapability }), { flag: 'wx' }),
    fs.writeFile(path.join(profile, 'settings.json'), q({ workspaceRoot: workspace,
      projects: [], activeProjectId: '', preferences: {
      contextAccess: 'chat-only', browserPanelOpen: false, showNavigationPanel: false, railCollapsed: true,
      trayEnabled: false, closeConfirmation: 'never', themeMode: 'light',
    } }), { flag: 'wx' }),
    fs.writeFile(path.join(profile, 'conversations.json'), q({ version: 2, activeId: 'live-output', conversations: [
      { id: 'live-output', title, mode: 'answer', executionEnabled: false, createdAt: now, updatedAt: now, messages: [],
        ...(matchedCapability && { reasoningEffort }) },
    ] }), { flag: 'wx' }),
    fs.writeFile(path.join(home, 'codex-settings.json'), q({ sandboxMode: 'read-only', approvalPolicy: 'never', networkAccess: true,
      networkDomains: [service.hostname], workspaceDependencies: false }), { flag: 'wx' }),
  ]);
  report.model = model;
  if (matchedCapability) report.confirmedReasoningEffort = reasoningEffort;
  report.input = parityMode ? '固定共享 Markdown 提示夹具；全新隔离项目、工作区写入权限、无附件或既有聊天。' : 'Scodex 聊天页头三项操作、压缩回归 7 项、文件修改卡回归 4 项；没有附件或原聊天。';
  if (parityMode) report.input = '固定共享提示夹具；仅对话、无项目和附件、全新聊天。';
  report.prompt = { file: promptFile ? path.basename(promptFile) : null, length: prompt.length, sha256: hash(prompt) };
  if (parityMode) report.modelParameters = { endpointSha256: hash(baseUrl), endpointOriginSha256: hash(service.origin), model, apiProtocol, reasoningEffort: reasoningEffort || null, toolProtocol,
    maxOutputTokens, retryLimit, temperature: Number.isFinite(temperature) ? temperature : null,
    contextAccess: 'chat-only', executionEnabled: false, sandboxMode: 'read-only', approvalPolicy: 'never',
    isolatedWorkspaceOnly: true, mainModelOnly: true,
    hiddenSystemPromptAvailable: false };
  report.asarSha256 = hash(await fs.readFile(asar));
  report.exeSha256 = hash(await fs.readFile(exe));
}

async function resume() {
  const prior = JSON.parse(await fs.readFile(path.resolve(resumeArg), 'utf8'));
  assert.ok(prior.version === priorVersion && /^[a-f0-9]{64}$/.test(prior.replySha256), 'Prior report does not identify the requested response baseline');
  assert.equal(path.basename(prior.exe), path.basename(exe), 'Prior report belongs to a different executable');
  const observed = prior.checks.find(({ evidence }) => evidence?.deltaCount > 0 && evidence.sha256 === prior.replySha256);
  assert.ok(observed && prior.metrics.some(metric => metric.status === 200 && metric.model === prior.model), 'Prior report lacks a real successful model response');
  const priorFixture = await fs.realpath(prior.fixture);
  assert.equal(path.dirname(priorFixture).toLowerCase(), (await fs.realpath(os.tmpdir())).toLowerCase());
  assert.match(path.basename(priorFixture), /^scodex-output-live-[A-Za-z0-9]+$/);
  const priorProfile = path.join(priorFixture, 'profile');
  assert.equal(await fs.realpath(priorProfile), priorProfile);
  await assert.rejects(fs.access(path.join(priorProfile, 'model-connection.json')), { code: 'ENOENT' });
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-output-live-'));
  profile = path.join(fixture, 'profile'); home = path.join(fixture, 'home'); workspace = path.join(fixture, 'project');
  await Promise.all([profile, home, workspace].map(folder => fs.mkdir(folder)));
  await Promise.all([
    fs.writeFile(path.join(profile, 'settings.json'), q({ workspaceRoot: workspace, projects: [], activeProjectId: '', preferences: {
      contextAccess: 'chat-only', browserPanelOpen: false, showNavigationPanel: false, railCollapsed: true,
      trayEnabled: false, closeConfirmation: 'never', themeMode: 'light',
    } }), { flag: 'wx' }),
    fs.copyFile(path.join(priorProfile, 'conversations.json'), path.join(profile, 'conversations.json'), fsConstants.COPYFILE_EXCL),
    fs.writeFile(path.join(home, 'codex-settings.json'), q({ sandboxMode: 'read-only', approvalPolicy: 'never', networkAccess: false,
      networkDomains: [], workspaceDependencies: false }), { flag: 'wx' }),
  ]);
  Object.assign(report, { metrics: prior.metrics, model: prior.model, input: prior.input, replySha256: prior.replySha256,
    replyLength: prior.replyLength, liveRequestAsarSha256: prior.liveRequestAsarSha256 || prior.asarSha256, asarSha256: hash(await fs.readFile(asar)),
    sourceReport: path.resolve(resumeArg), reusedRealResponse: true });
  const chat = await launch(), message = chat.messages.at(-1);
  assert.ok(chat.messages.filter(m => m.role === 'user').length === 1 && message?.role === 'assistant' && !message.error);
  assert.ok(hash(norm(message.content)) === prior.replySha256 && message.content.length === prior.replyLength, 'Persisted reply does not match the earlier real terminal event');
  record('复用同一条真实 HTTPS 回复，未再次发送', observed.evidence);
  return { id: message.id, text: message.content };
}

async function setupReplay() {
  const original = await fs.readFile(path.resolve(resumeArg), 'utf8');
  const longParagraphs = Array.from({ length: longReplay ? 256 : 0 }, (_, i) =>
    '第 ' + (i + 1) + ' 段。车站、河岸和街角在不同时段都有独立记录，内容中的中文与符号应完整显示。\n这行与前行属于同一段落，空行之后才开始新段。');
  const text = longReplay ? [original, '## 长文本追加样本', ...longParagraphs, '长文本结束标记。'].join('\n\n') : original;
  assert.ok(text.trim() && text.charCodeAt(0) !== 0xfeff, 'Replay requires nonempty UTF-8 Markdown without BOM');
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-output-replay-'));
  profile = path.join(fixture, 'profile'); home = path.join(fixture, 'home'); workspace = path.join(fixture, 'project');
  await Promise.all([profile, home, workspace].map(dir => fs.mkdir(dir)));
  const now = new Date().toISOString();
  await Promise.all([
    fs.writeFile(path.join(profile, 'settings.json'), q({ workspaceRoot: workspace, projects: [], preferences: {
      contextAccess: 'chat-only', browserPanelOpen: false, showNavigationPanel: false, railCollapsed: true,
      trayEnabled: false, closeConfirmation: 'never', themeMode: 'light',
    } }), { flag: 'wx' }),
    fs.writeFile(path.join(home, 'codex-settings.json'), q({ sandboxMode: 'read-only', approvalPolicy: 'never', networkAccess: false,
      networkDomains: [], workspaceDependencies: false }), { flag: 'wx' }),
    fs.writeFile(path.join(profile, 'conversations.json'), q({ version: 2, activeId: 'live-output', conversations: [{
      id: 'live-output', title, mode: 'answer', createdAt: now, updatedAt: now,
      messages: [{ id: 'replay-user', role: 'user', content: 'Markdown 回放夹具' }, { id: 'replay-answer', role: 'assistant', content: text }],
    }] }), { flag: 'wx' }),
  ]);
  Object.assign(report, { input: '同一 Markdown 原文的本地渲染回放，无模型请求。', replayFile: path.basename(resumeArg),
    replySha256: hash(norm(text)), replyLength: text.length, sourceSha256: hash(original), longReplay,
    asarSha256: hash(await fs.readFile(asar)), exeSha256: hash(await fs.readFile(exe)) });
  const state = await launch();
  assert.equal(state.messages.at(-1)?.content, text);
  record('实际程序读取同一份 Markdown 原文', { sha256: report.sourceSha256 });
  return { id: 'replay-answer', text };
}

async function launch() {
  const port = await freePort();
  app = spawn(exe, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--scodex-home=' + home, '--disable-gpu'], {
    cwd: path.dirname(exe), windowsHide: true, stdio: 'ignore', env: { ...process.env, SCODEX_HOME: home, CODEX_HOME: home,
      SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'agents') },
  });
  const target = await wait(async () => (await fetch(`http://127.0.0.1:${port}/json/list`).then(res => res.json()))
    .find(tab => tab.type === 'page' && tab.url.startsWith('file:')), '正式入口未启动', 30000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, 'open'); page = connect(socket);
  await wait(() => val('Boolean(document.querySelector("[aria-label=输入工作内容]"))'), '正式聊天输入框未就绪');
  const state = await chatState();
  assert.equal(state.version, version);
  assert.equal(path.resolve(state.profile), profile);
  assert.equal(state.scope, 'chat-only');
  assert.ok(state.chat);
  if (relay && !report.modelConnectionReadback) {
    const before = await val('performance.timeOrigin');
    await val('window.scodex.saveModelConnection(' + q({ name: 'Fixture relay', baseUrl: relay.href, model: report.model,
      models: [report.model], reasoningEffort: report.modelParameters.reasoningEffort, apiProtocol: report.modelParameters.apiProtocol,
      toolProtocol: 'native', retryLimit: 0, maxOutputTokens: 0, apiKey: 'isolated-text-output-parity', routeEnabled: true }) + ')');
    await page.command('Page.reload');
    await wait(() => val('performance.timeOrigin !== ' + before + ' && Boolean(document.querySelector("[aria-label=输入工作内容]"))'), '中转模型资料未载入');
  }
  if (parityMode) {
    const saved = await val('window.scodex.getModelConnection().then(c => ({ baseUrl:c.baseUrl, model:c.model, apiProtocol:c.apiProtocol, reasoningEffort:c.reasoningEffort, toolProtocol:c.toolProtocol, maxOutputTokens:c.maxOutputTokens, retryLimit:c.retryLimit, hasCredential:c.hasCredential }))');
    assert.equal(saved.baseUrl, expectedBaseUrl);
    assert.equal(saved.model, report.modelParameters.model);
    assert.equal(saved.apiProtocol, report.modelParameters.apiProtocol);
    assert.equal(saved.reasoningEffort, report.modelParameters.reasoningEffort);
    assert.equal(saved.toolProtocol, report.modelParameters.toolProtocol);
    assert.equal(saved.maxOutputTokens, report.modelParameters.maxOutputTokens);
    assert.equal(saved.retryLimit, report.modelParameters.retryLimit);
    assert.equal(saved.hasCredential, true);
    report.modelConnectionReadback = {
      endpointSha256: hash(saved.baseUrl), endpointOriginSha256: hash(new URL(saved.baseUrl).origin),
      model: saved.model, apiProtocol: saved.apiProtocol, reasoningEffort: saved.reasoningEffort,
      toolProtocol: saved.toolProtocol, maxOutputTokens: saved.maxOutputTokens,
      retryLimit: saved.retryLimit, hasCredential: saved.hasCredential,
    };
  }
  return state.chat;
}
async function stop() {
  if (app?.exitCode === null && app.signalCode === null) {
    await val('void window.scodex.quitApp()');
    await wait(() => app.exitCode !== null || app.signalCode !== null, '正常退出未完成', 15000);
  }
  assert.equal(app?.exitCode, 0);
  socket?.close(); socket = null; page = null;
}
const answerNode = id => '[data-message-id=' + q(id) + ']';
const structure = selector => val(`(() => {
  const message = document.querySelector(${q(selector)});
  if (!message) return null;
  const content = [...message.querySelectorAll('.assistant-message-content')];
  if (!content.length) return null;
  return { children: content.flatMap(el => [...el.children].map(node => node.tagName)),
    paragraphs: content.flatMap(el => [...el.querySelectorAll(':scope > p')].map(p => p.innerText)),
    bullets: content.flatMap(el => [...el.querySelectorAll('ul > li')].map(li => li.innerText.trim())),
    bold: content.flatMap(el => [...el.querySelectorAll('strong')].map(node => node.textContent)),
    code: content.flatMap(el => [...el.querySelectorAll('code')].map(node => node.textContent)),
    visible: content.every(el => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0),
  };
})()`);
const markdownSnapshot = selector => val([
  '(() => {',
  '  const message = document.querySelector(' + q(selector) + ');',
  '  const content = message && [...message.querySelectorAll(".assistant-message-content")];',
  '  if (!content?.length) return null;',
  '  const lists = content.flatMap(root => [...root.querySelectorAll("ol,ul")].map(list => {',
  '    let depth = 0;',
  '    for (let node = list; node; node = node.parentElement) if (node.matches && node.matches("ol,ul")) depth++;',
  '    return { type: list.tagName.toLowerCase(), depth, start: list.getAttribute("start"), items: [...list.children].filter(item => item.tagName === "LI").map(item => item.innerText.trim()) };',
  '  }));',
  '  return {',
  '    visible: content.every(root => root.getBoundingClientRect().width > 0 && root.getBoundingClientRect().height > 0),',
  '    renderedText: content.map(root => root.innerText).join(String.fromCharCode(10)),',
    '    viewport: { width: innerWidth, height: innerHeight, scale: devicePixelRatio },',
    '    childTags: content.flatMap(root => [...root.children].map(node => node.tagName)),',
  '    headings: content.flatMap(root => [...root.querySelectorAll("h1,h2,h3,h4,h5,h6")].map(node => ({ level: Number(node.tagName.slice(1)), text: node.innerText.trim() }))),',
  '    paragraphs: content.flatMap(root => [...root.querySelectorAll("p")].map(node => ({ text: node.innerText, sourceText: node.textContent, whiteSpace: getComputedStyle(node).whiteSpace, hardBreaks: node.querySelectorAll("br").length }))),',
  '    codeBlocks: content.flatMap(root => [...root.querySelectorAll("pre")].map(pre => {',
  '      const code = pre.querySelector("code");',
  '      const style = getComputedStyle(pre);',
  '      const codeText = code?.textContent ?? pre.textContent;',
    '      return { language: code?.dataset.language || pre.closest(".message-code-block")?.querySelector(".message-code-toolbar > span")?.textContent || null,',
  '        text: codeText, whiteSpace: style.whiteSpace, tabSize: style.tabSize,',
  '        lineCount: codeText.split(String.fromCharCode(10)).length, scrollWidth: pre.scrollWidth, clientWidth: pre.clientWidth };',
  '    })),',
  '    inlineCode: content.flatMap(root => [...root.querySelectorAll("code")].filter(node => !node.closest("pre")).map(node => node.textContent)),',
  '    lists,',
  '    taskItems: content.flatMap(root => [...root.querySelectorAll("li input[type=checkbox]")].map(input => ({ checked: input.checked, disabled: input.disabled, label: input.closest("li")?.innerText.trim() || "" }))),',
  '    blockquotes: content.flatMap(root => [...root.querySelectorAll("blockquote")].map(node => node.innerText)),',
  '    tables: content.flatMap(root => [...root.querySelectorAll("table")].map(table => ({ headers: [...table.querySelectorAll("thead th")].map(cell => cell.innerText.trim()), rows: [...table.querySelectorAll("tbody tr")].map(row => [...row.cells].map(cell => cell.innerText.trim())), scrollWidth: table.scrollWidth, clientWidth: table.clientWidth }))),',
    '    breaks: content.reduce((total, root) => total + root.querySelectorAll("br").length, 0),',
    '    controls: content.flatMap(root => [...root.querySelectorAll("button")].map(button => button.getAttribute("aria-label") || button.textContent.trim())),',
  '    inlineStyles: { strong: content.flatMap(root => [...root.querySelectorAll("strong")].map(node => node.innerText)), emphasis: content.flatMap(root => [...root.querySelectorAll("em")].map(node => node.innerText)), strike: content.flatMap(root => [...root.querySelectorAll("del,s")].map(node => node.innerText)), links: content.flatMap(root => [...root.querySelectorAll("a")].map(node => ({ text: node.innerText, href: node.getAttribute("href") }))) },',
  '  };',
  '})()',
].join('\n'));
async function sendAndCompare() {
  assert.equal((await launch()).messages.length, 0);
  await val(`(() => {
    window.__live = { deltas: [], metrics: [], operations: [] };
    window.scodex.onChatEvent(e => {
      if (e.type === 'delta') { window.__live.firstDeltaAt ??= Date.now(); window.__live.deltas.push(e.text); }
      if (e.type === 'request-metrics') window.__live.metrics.push({ model:e.model, status:e.httpStatus, firstTextMs:e.firstTextMs, reasoningEffort:e.reasoningEffort || null, toolProtocol:e.toolProtocol || null });
      if (e.type === 'operation' && e.operation?.name) window.__live.operations.push(e.operation.name);
      if (['complete','error','cancelled'].includes(e.type)) window.__live.terminal = { type:e.type, id:e.requestId, text:e.text, message:e.message, at:Date.now() };
    });
    document.querySelector('[aria-label=输入工作内容]').focus();
  })()`);
  await page.command('Input.insertText', { text: prompt });
  const goFile = process.env.SCODEX_CHAT_OUTPUT_START_FILE;
  if (goFile) {
    await fs.writeFile(path.join(output, 'ready.txt'), 'ready\n', { flag: 'wx' });
    await wait(() => fs.access(goFile).then(() => true, () => false), '等待双端同步发令', 120000);
  }
  const sent = await val(`(() => {
    const button = document.querySelector('[aria-label=发送消息]');
    if (!button || button.disabled) return null;
    const input = document.querySelector('[aria-label=输入工作内容]');
    const draft = input.value ?? input.innerText;
    const at = Date.now();
    button.click();
    return { prompt: draft, at };
  })()`);
  assert.ok(sent, '正式聊天发送按钮不可用');
  const submittedAt = sent.at;
  report.submittedAt = new Date(submittedAt).toISOString();
  report.composerPrompt = { sha256: hash(sent.prompt), length: sent.prompt.length, exactFixture: sent.prompt === prompt };
  let result;
  try {
    result = await wait(() => val('window.__live.terminal && window.__live'), '真实模型未在限时内完成', completionTimeoutMs);
  } finally {
    const observed = result || await val('window.__live').catch(() => null);
    const state = await chatState().catch(() => null);
    const user = state?.chat?.messages.find(message => message.role === 'user');
    const assistant = state?.chat?.messages.findLast(message => message.role === 'assistant');
    report.savedPrompt = user && { sha256: hash(user.content), length: user.content.length, exactFixture: user.content === prompt };
    report.savedReply = assistant && { sha256: hash(norm(assistant.content)), length: assistant.content.length, pending: Boolean(assistant.pending), hasError: Boolean(assistant.error) };
    report.metrics = observed?.metrics;
    report.operations = [...new Set(observed?.operations)];
    report.terminal = observed?.terminal && { type: observed.terminal.type, at: new Date(observed.terminal.at).toISOString(),
      elapsedMs: observed.terminal.at - submittedAt, message: redact(observed.terminal.message) };
    report.firstDeltaMs = observed?.firstDeltaAt ? observed.firstDeltaAt - submittedAt : null;
  }
  assert.ok(result.terminal.type === 'complete', `真实模型未返回成功终态: ${result.terminal.type}`);
  assert.ok(result.metrics.some(metric => metric.status === 200 && metric.model === report.model), '缺少配置模型的 HTTP 200 证据');
  assert.ok(result.deltas.length && typeof result.terminal.text === 'string');
  assert.ok(norm(result.deltas.join('')) === norm(result.terminal.text), '流式正文与模型完成事件不同');
  report.replySha256 = hash(norm(result.terminal.text));
  report.replyLength = result.terminal.text.length;
  record(relay ? '回环模型连接返回与流式正文一致' : '真实 HTTPS 模型返回与流式正文一致', { deltaCount: result.deltas.length, sha256: report.replySha256 });

  const selector = answerNode(result.terminal.id);
  await wait(async () => {
    const state = await chatState(), message = state.chat.messages.at(-1);
    return message?.id === result.terminal.id && !message.pending && message.content === result.terminal.text;
  }, '聊天记录未写入与完成事件一致的最终回复');
  if (parityMode) {
    const saved = (await chatState()).chat.messages;
    const user = saved.find(message => message.role === 'user');
    const final = saved.at(-1);
    report.savedReply = { sha256: hash(norm(final.content)), length: final.content.length, pending: Boolean(final.pending), hasError: Boolean(final.error) };
    assert.ok(user && user.content === prompt, 'Saved user prompt differs from the UTF-8 test fixture');
    report.savedPrompt = { sha256: hash(user.content), length: user.content.length, exactFixture: true, submittedReasoningEffort: user.reasoningEffort || null };
    if (matchedCapability) {
      assert.equal(user.reasoningEffort, report.confirmedReasoningEffort);
      // App Server provider metrics omit this field. That is not evidence of a wire-level downgrade.
      const recorded = result.metrics.filter(row => row.status === 200 && row.reasoningEffort).map(row => row.reasoningEffort);
      report.effectiveEffortFromMetrics = recorded.at(-1) || null;
      assert.ok(recorded.every(effort => effort === report.confirmedReasoningEffort));
    }
  }
  return { id: result.terminal.id, text: result.terminal.text };
}

async function checkAlignedRendering(selector, rendered, text) {
  assert.deepEqual(rendered.headings.map(({ level }) => level), [2, 2, 2, 2, 3, 4, 2, 2]);
  assert.deepEqual(rendered.paragraphs.filter(({ hardBreaks }) => hardBreaks > 0).map(({ hardBreaks }) => hardBreaks), [1, 1]);
  const soft = rendered.paragraphs.find(({ sourceText }) => sourceText.includes('固定规则'));
  assert.equal(soft?.whiteSpace, 'normal');
  assert.ok(soft.sourceText.includes('\n') && !soft.text.includes('\n'));
  assert.deepEqual(rendered.lists.map(({ depth }) => depth), [1, 2, 3, 2]);
  assert.deepEqual(rendered.taskItems.map(({ checked, disabled }) => [checked, disabled]), [[false, true], [true, true]]);
  assert.deepEqual(rendered.inlineStyles.strike, ['旧结果']);
  assert.ok(rendered.renderedText.includes('*literal*'));
  assert.deepEqual(rendered.tables.map(({ rows }) => rows), [[['管道', 'a|b']]]);
  assert.deepEqual(rendered.codeBlocks.map(({ language }) => language), ['python', 'json', 'text']);
  assert.equal(JSON.parse(rendered.codeBlocks[1].text).配置.界面.主题, '浅色');
  assert.equal(rendered.codeBlocks[2].text, '根级\n    子级\n        孙级\n    同级项\n\n结束标记');
  record('同一原文的标题、换行、任务列表、引用、表格、JSON 和缩进均符合断言', {
    hardBreaks: rendered.breaks, lists: rendered.lists.length, codeBlocks: rendered.codeBlocks.length,
  });

  const size = { width: 560, height: 900, deviceScaleFactor: 1, mobile: false };
  const event = async (key, code) => {
    for (const type of ['keyDown', 'keyUp']) {
      await page.command('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code,
        ...(type === 'keyDown' && key === 'Enter' ? { text: '\r' } : {}) });
    }
  };
  const wrap = selector + ' [aria-label="代码自动换行"]';
  const scope = selector + ' .message-code-block';
  const sizing = () => val(`(() => {
    const pre = document.querySelector(${q(scope + ' pre')});
    return { whiteSpace: getComputedStyle(pre).whiteSpace, scrollWidth: pre.scrollWidth, clientWidth: pre.clientWidth,
      height: pre.offsetHeight, pressed: document.querySelector(${q(wrap)}).getAttribute('aria-pressed'), text: pre.textContent };
  })()`);

  await page.command('Page.bringToFront');
  await page.command('Emulation.setDeviceMetricsOverride', size);
  try {
    assert.ok(await val('(() => { const b = document.querySelector(' + q(wrap) + '); b.scrollIntoView({block:"center"}); b.focus(); return document.activeElement === b; })()'));
    const original = await sizing();
    assert.equal(original.whiteSpace, 'pre');
    assert.ok(original.scrollWidth > original.clientWidth, 'The Python fixture must overflow at the narrow viewport');
    await event('Enter', 13);
    const wrapped = await wait(async () => { const state = await sizing(); return state.pressed === 'true' && state; }, 'Enter did not enable code wrapping', 4000);
    assert.equal(wrapped.whiteSpace, 'pre-wrap');
    assert.ok(wrapped.scrollWidth <= wrapped.clientWidth + 1 && wrapped.height > original.height);
    assert.equal(wrapped.text, original.text);
    await event('Enter', 13);
    await wait(async () => (await sizing()).whiteSpace === 'pre', 'Enter did not restore code scrolling', 4000);
    record('窄视口可用键盘切换代码换行，字符与缩进保持一致', { viewport: size.width, originalWidth: original.scrollWidth, wrappedWidth: wrapped.scrollWidth });

    const table = selector + ' .message-table-block';
    const expand = table + ' [aria-label="展开表格"]';
    await val('document.querySelector(' + q(expand) + ').focus()');
    await event('Enter', 13);
    await wait(() => val('Boolean(document.querySelector(' + q(table + ' dialog[open] td') + '))'), '表格未展开');
    const modalText = await val('document.querySelector(' + q(table + ' dialog[open]') + ').innerText');
    assert.ok(modalText.includes('a|b'));
    await event('Escape', 27);
    await wait(() => val('document.activeElement === document.querySelector(' + q(expand) + ') && !document.querySelector(' + q(table + ' dialog[open]') + ')'), 'Esc 关闭表格后焦点未返回展开按钮');
    await val('document.querySelector(' + q(table + ' [aria-label="复制表格 Markdown"]') + ').click()');
    const originalTable = text.match(/^\|.*\n(?:\|.*\n?)+/m)[0].trimEnd();
    await wait(() => val('window.__testedCopy === ' + q(originalTable)), '表格复制内容与 Markdown 不同');
    record('展开、Esc、焦点回归及单表 Markdown 复制', { tableSha256: hash(originalTable) });
  } finally {
    await page.command('Emulation.clearDeviceMetricsOverride');
  }
}

async function compareOutput({ id, text }) {
  const selector = answerNode(id);
  let rendered;
  if (markdownMode) {
    assert.ok(norm(text).trim(), 'The model returned an empty answer');
    rendered = await wait(() => markdownSnapshot(selector), '回复未渲染');
    report.renderedSnapshot = rendered;
    if (!replay) {
      report.replyFile = 'scodex-reply.md';
      await fs.writeFile(path.join(output, report.replyFile), text, { encoding: 'utf8', flag: 'wx' });
    }
    report.outputConformance = {
      headingLevels: [...new Set(rendered.headings.map(heading => heading.level))].sort(),
      codeBlockCount: rendered.codeBlocks.length, orderedListCount: rendered.lists.filter(list => list.type === 'ol').length,
      unorderedListCount: rendered.lists.filter(list => list.type === 'ul').length, taskCheckboxCount: rendered.taskItems.length,
      blockquoteCount: rendered.blockquotes.length, tableCount: rendered.tables.length, hardBreakCount: rendered.breaks,
    };
    record(replay || resumeLive ? '同一原文的 Markdown DOM 已采集' : '共享提示的回复原文与 Markdown DOM 已采集', report.outputConformance);
  } else {
    assert.ok(norm(text).trim() === expected, '模型输出没有遵循验收样本格式；不能据此判为界面故障');
    rendered = await wait(() => structure(selector), '回复未渲染');
    assert.deepEqual(rendered, { children: ['P','P','UL','P'], paragraphs: [p1, p2, '核对项：答复一致性'],
      bullets: ['压缩回归：7 项', '文件修改卡：4 项'], bold: ['压缩回归','文件修改卡'], code: ['答复一致性'], visible: true });
    record('正式界面与模型正文的段落、列表、粗体和行内代码一致', rendered);
  }

  const copy = selector + ' [aria-label="复制回答"]';
  const captureCopy = process.env.SCODEX_LIVE_CAPTURE_COPY === '1';
  if (captureCopy) {
    await val('Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: async value => { window.__testedCopy = value; } })');
  } else await page.command('Page.bringToFront');
  assert.ok(await val(`(() => { const button = document.querySelector(${q(copy)}); if (!button || button.disabled) return false; button.click(); return true; })()`));
  await wait(() => val(`Boolean(document.querySelector(${q(copy + ' .lucide-check')}))`), '复制操作未显示成功');
  if (captureCopy) {
    const copied = await val('window.__testedCopy');
    assert.equal(norm(copied), norm(text), '复制按钮传给剪贴板的文本与模型正文不同');
    record('复制按钮提交的文本与真实回复一致', { sha256: hash(norm(copied)), writesWindowsClipboard: false });
  } else {
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); [Console]::Write([string](Get-Clipboard -Raw))'],
      { windowsHide: true, encoding: 'utf8', timeout: 10000, maxBuffer: 65536 });
    assert.ok(norm(stdout) === norm(text), 'Windows 剪贴板与模型正文不同');
    record('Windows 实际剪贴板与完成正文一致', { sha256: hash(norm(stdout)) });
  }
  if (replay && process.env.SCODEX_CHAT_OUTPUT_EXPECT_PARITY === '1') {
    assert.ok(captureCopy, 'Set SCODEX_LIVE_CAPTURE_COPY=1 for the table clipboard assertion');
    await checkAlignedRendering(selector, rendered, text);
  }
  if (longReplay) {
    const extended = rendered.paragraphs.filter(({ sourceText }) => /^第 \d+ 段。/.test(sourceText));
    assert.ok(text.length >= 16000 && extended.length === 256);
    assert.ok(extended.every(({ text, whiteSpace }) => whiteSpace === 'normal' && !text.includes('\n')));
    assert.equal(rendered.paragraphs.at(-1).text, '长文本结束标记。');
    record('长文本 256 个段落完整，普通换行按段落合并且尾标记可见', { length: text.length, paragraphs: extended.length });
  }
  await stop();
  const reopened = await launch();
  assert.equal(reopened.messages.filter(m => m.role === 'user').length, 1, '重开不应再次发送');
  assert.ok(reopened.messages.at(-1)?.id === id && reopened.messages.at(-1)?.content === text, '真实退出重开后正文不同');
  assert.deepEqual(await wait(() => markdownMode ? markdownSnapshot(selector) : structure(selector), '重开时回复未渲染'), rendered);
  assert.equal(hash(await fs.readFile(asar)), report.asarSha256, '两次启动必须使用同一正式载荷');
  record('真实退出重开后，同一回复正文与排版一致', { sha256: report.replySha256 });
  const capture = await page.command('Page.captureScreenshot', { format: 'png', fromSurface: true });
  await fs.writeFile(path.join(output, 'live-chat.png'), Buffer.from(capture.data, 'base64'), { flag: 'wx' });
}

function redact(value) {
  return typeof value === 'string' ? value.replace(/sk-[A-Za-z0-9_-]{16,}/g, '[REDACTED]').replace(/https?:\/\/[^\s"'<>]+/gi, '[REDACTED_URL]') : undefined;
}

(async () => {
  await fs.mkdir(output);
  try {
    if (!resumeArg || relay) await setup();
    await compareOutput(replay ? await setupReplay() : resumeLive ? await resume() : await sendAndCompare());
    report.status = 'passed';
  }
  catch (error) { report.status = 'failed'; report.error = redact(error.message); process.exitCode = 1; }
  finally {
    if (app && page) try { await stop(); } catch (error) { report.closeError = redact(error.message); report.status = 'failed'; process.exitCode = 1; }
    socket?.close();
    for (const file of protectedFiles) {
      try { await fs.unlink(file); }
      catch (error) { if (error.code !== 'ENOENT') { report.credentialCleanup = 'failed'; report.status = 'failed'; process.exitCode = 1; } }
    }
    report.fixture = fixture;
    await fs.writeFile(path.join(output, 'live-chat.json'), q(report, null, 2) + '\n', { flag: 'wx' });
    console.log(q({ status: report.status, checks: report.checks.length, error: report.error, closeError: report.closeError }));
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
