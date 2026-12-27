const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const [, , entry, output, option] = process.argv;
const baseline = option === '--baseline', json = JSON.stringify;
const needle = 'LOCAL_DOCUMENT_REVIEW_BODY_73B5';
const body = '# Review sample\n\n' + `This is fixture material. ${needle}\n`.repeat(90);
const reply = '文档建议：合并重叠条款，保留验证要求。';
const posts = [];
const server = http.createServer(async (request, response) => {
  if (request.method !== 'POST') return response.end(json({ data: [{ id: 'local-review' }] }));
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  posts.push(JSON.parse(Buffer.concat(chunks)));
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.end(`data: ${json({ choices: [{ delta: { content: reply } }] })}\n\ndata: [DONE]\n\n`);
});
const wait = async (predicate, label, timeout = 18000) => {
  const until = Date.now() + timeout;
  let cause;
  do {
    try { const value = await predicate(); if (value) return value; } catch (error) { cause = error; }
    await new Promise(resolve => setTimeout(resolve, 75));
  } while (Date.now() < until);
  throw Error(label, { cause });
};
const listen = socket => new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
const close = socket => new Promise(resolve => socket.close(resolve));
const hash = async file => crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');

async function main() {
  const exe = path.resolve(entry);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-doc-review-'));
  const profile = path.join(temp, 'profile'), home = path.join(temp, 'home'), workspace = path.join(temp, 'project');
  const copy = path.join(temp, 'AGENTS - copy.md');
  const report = { entry: exe, baseline, os: os.release(), checks: [] };
  let child, ws, cdp;
  try {
    await Promise.all([profile, home, workspace].map(dir => fs.mkdir(dir)));
    await fs.writeFile(path.join(home, 'AGENTS.md'), body);
    await fs.writeFile(copy, body);
    await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: workspace, preferences: {
      contextAccess: 'manual', browserPanelOpen: false, codexReferenceDirectory: home, notifyOnComplete: false, notifyOnIssues: false,
    } }));
    await listen(server);
    const probe = net.createServer(); await listen(probe);
    const port = probe.address().port; await close(probe);
    child = spawn(exe, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--disable-gpu'], {
      cwd: workspace, windowsHide: true, stdio: 'ignore', env: { ...process.env, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: home },
    });
    const target = await wait(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(item => item.type === 'page'), 'Electron page', 45000);
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
    const pending = new Map(); let id = 0;
    ws.addEventListener('message', ({ data }) => {
      const value = JSON.parse(data), request = pending.get(value.id);
      if (!request) return;
      pending.delete(value.id); clearTimeout(request.timer);
      if (value.error) request.reject(Error(value.error.message)); else request.resolve(value.result);
    });
    ws.addEventListener('close', () => {
      for (const request of pending.values()) { clearTimeout(request.timer); request.reject(Error('CDP closed')); }
      pending.clear();
    });
    cdp = (method, params = {}) => new Promise((resolve, reject) => {
      const key = ++id, timer = setTimeout(() => { pending.delete(key); reject(Error(`CDP timeout: ${method}`)); }, 6000);
      pending.set(key, { resolve, reject, timer }); ws.send(json({ id: key, method, params }));
    });
    const evaluate = async expression => {
      const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    const click = selector => evaluate(`document.querySelector(${json(selector)})?.click()`);
    const composer = 'textarea[aria-label="输入工作内容"]';
    const waitComposer = () => wait(() => evaluate(`!!document.querySelector(${json(composer)})`), 'Main composer');
    await waitComposer();
    const appState = await evaluate('window.scodex.getAppState().then(({ version, userDataPath }) => ({ version, userDataPath }))');
    assert.equal(path.resolve(appState.userDataPath), profile, 'Document review must run with the test profile');
    report.version = appState.version;
    report.exeSha256 = await hash(exe);
    report.asarSha256 = await hash(path.join(path.dirname(exe), 'resources/app.asar'));
    await evaluate(`window.scodex.saveModelConnection(${json({ name: 'Local review fixture', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'local-review', models: ['local-review'], apiKey: 'fixture-only-review' })})`);
    await cdp('Page.reload'); await waitComposer();
    await cdp('DOM.enable');
    const { root } = await cdp('DOM.getDocument');
    const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[aria-label="选择聊天附件"]' });
    assert.ok(nodeId);
    await cdp('DOM.setFileInputFiles', { nodeId, files: [copy] });
    await wait(() => evaluate('document.querySelector(".composer-attachment-list")?.textContent.includes("正文已解析")'), 'Parsed attachment');
    await evaluate(`(() => { const el = document.querySelector(${json(composer)});
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, '需要润色或者增强好的建议么？');
      el.dispatchEvent(new Event('input', {bubbles:true})); })()`);
    await click('[aria-label="发送消息"]');
    await wait(() => posts.length === 1, 'Document review request');
    await wait(() => evaluate(`document.querySelector('.assistant-message')?.innerText.includes(${json(reply)})`), 'Document review answer');
    const sent = posts[0].messages;
    const occurrences = sent.flatMap(msg => typeof msg.content === 'string' ? [msg.content] : msg.content.map(item => item.text || ''))
      .reduce((total, value) => total + value.split(needle).length - 1, 0);
    assert.equal(occurrences, baseline ? 180 : 90);
    assert.equal(sent.some(msg => msg.role === 'system' && msg.content.includes(needle)), true);
    assert.ok(!posts[0].tools?.some(tool => ['write_file', 'edit_file', 'run_command'].includes(tool.function?.name)));
    if (!baseline) {
      const attachment = sent.find(msg => msg.role === 'user' && typeof msg.content === 'string' && msg.content.includes('AGENTS - copy.md'));
      assert.match(attachment?.content || '', /loadedInstructionPath/);
      assert.doesNotMatch(attachment.content, new RegExp(needle));
    }
    report.checks.push({ name: 'attachment-boundary-and-read-only', occurrences, requestBytes: Buffer.byteLength(json(posts[0])) });
    const card = await evaluate(`(() => { const el = document.querySelector('.user-message .message-attachment-tag');
      return el?.getClientRects().length ? el.title : null; })()`);
    assert.match(card, /AGENTS - copy\.md/);
    assert.match(card, /正文已解析/);
    await wait(async () => {
      const library = JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8'));
      return library.conversations.some(chat => chat.messages.some(msg => msg.attachments?.some(file => file.text === body)));
    }, 'Attachment body persisted');
    const context = baseline ? await evaluate(`document.querySelector('.conversation-context')?.innerText`) : await evaluate(`(() => {
      const panel = document.querySelector('.conversation-context');
      if (!panel?.querySelector('.context-estimate')) return '';
      panel.open = true;
      return panel.querySelector('.context-usage-summary').innerText;
    })()`);
    assert.match(context, baseline ? /上下文约/ : /本地估算.*输入.*预算/s);
    const diagnostics = await evaluate(`!!document.querySelector('.agent-runtime-details')`);
    assert.equal(diagnostics, !baseline);
    report.checks.push({ name: 'card-storage-and-runtime-presentation', context, diagnostics });
    const select = async selector => {
      await evaluate(`document.querySelector(${json(selector)}).scrollIntoView({block:'nearest', behavior:'instant'})`);
      await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
      return evaluate(`(() => { const el = document.querySelector(${json(selector)});
      const range = document.createRange(); range.selectNodeContents(el); const selection = getSelection();
      selection.removeAllRanges(); selection.addRange(range); el.dispatchEvent(new MouseEvent('mouseup', {bubbles:true})); return range.toString(); })()`);
    };
    const toolbar = '.selected-text-actions';
    const clickQuote = async (selector) => {
      const point = await wait(() => evaluate(`(() => { const button = document.querySelector(${json(selector)});
        if (!button || button.disabled) return null;
        const rect = button.getBoundingClientRect(), x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
        return button.contains(document.elementFromPoint(x, y)) ? { x, y } : null; })()`), `Clickable quote action: ${selector}`);
      await cdp('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 });
      await cdp('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 });
    };
    await select('.task-chat-view .composer-box');
    const nonMessageToolbar = await evaluate(`!!document.querySelector('${toolbar}')`);
    if (!baseline) assert.equal(nonMessageToolbar, false);
    await cdp('Emulation.setDeviceMetricsOverride', { width: 980, height: 650, deviceScaleFactor: 1, mobile: false });
    await wait(() => evaluate('innerWidth===980'), 'Narrow viewport ready');
    const answer = '.assistant-message .assistant-message-content p';
    assert.equal((await select(answer)).trim(), reply);
    await wait(() => evaluate(`!!document.querySelector('${toolbar}')`), 'Selection toolbar');
    assert.equal(await evaluate(`(() => { const r = document.querySelector('${toolbar}').getBoundingClientRect();
      return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()`), true);
    await clickQuote(`${toolbar} button:first-child`);
    await wait(() => evaluate(`document.querySelector(${json(composer)})?.value.includes(${json('> ' + reply)})`), 'Main draft received quote');
    await select(answer);
    await wait(() => evaluate(`!!document.querySelector('${toolbar}')`), 'Side action toolbar');
    await clickQuote(`${toolbar} button:last-child`);
    await wait(() => evaluate(`document.querySelector('.side-chat-composer textarea')?.value.includes(${json('> ' + reply)})`), 'Side draft received quote');
    assert.equal(posts.length, 1);
    report.checks.push({ name: 'selection-to-main-and-side-drafts', nonMessageToolbar, narrowWidth: 980, noAutomaticSend: true, input: 'cdp-mouse' });
  } finally {
    const exited = () => child && (child.exitCode !== null || child.signalCode !== null);
    if (cdp && !exited()) await cdp('Browser.close').catch(() => {});
    if (child && !exited()) {
      await wait(exited, 'Fixture exit', 4000).catch(() => child.kill());
      await wait(exited, 'Fixture process stopped', 5000);
    }
    ws?.close(); server.closeAllConnections(); await close(server);
    const actual = await fs.realpath(temp);
    assert.equal(path.dirname(actual), await fs.realpath(os.tmpdir()));
    assert.match(path.basename(actual), /^scodex-doc-review-/);
    await fs.rm(actual, { recursive: true });
    report.fixtureCleaned = true;
  }
  await fs.writeFile(path.resolve(output), json(report, null, 2) + '\n', { flag: 'wx' });
  console.log(json(report));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
