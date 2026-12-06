const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const { decodePng, png } = require('./image-fixtures.cjs');
const { hasAppServer } = require('./app-server-ui-process.cjs');

const root = path.resolve(__dirname, '..');
const output = path.resolve(process.env.SCODEX_IMAGE_OUTPUT || path.join(root, 'release', 'image-parity-1.3.73'));
const executable = process.env.SCODEX_IMAGE_EXE || process.argv[2];
const expectedVersion = process.env.SCODEX_IMAGE_VERSION || '1.3.73';
const scope = process.env.SCODEX_IMAGE_SCOPE || 'all';
const previewUpload = scope === 'upload'; // The formal App Server upload fixture is no longer engine-selectable.
const previewTools = scope === 'app-server-tools';
const reportName = executable && path.resolve(executable) === path.resolve('E:/GDP/Scodex/App/Scodex工作台.exe')
  ? 'formal-image-ui-verification.json' : 'image-ui-verification.json';
const temporary = path.join(os.tmpdir(), 'scodex-image-preview-' + crypto.randomUUID());
const profile = path.join(temporary, 'profile');
const project = path.join(temporary, 'project');
const fakeRoot = path.join(temporary, 'scodex');
const imagePath = path.join(project, '图像验收.png');
const editedImage = '图像编辑验收.png';
const json = JSON.stringify;
const report = { status: '未测试', executable, version: expectedVersion, checks: [], limitations: ['真实打包 EXE、renderer、IPC、图片输入、真实图片工具与会话持久化；模型响应由本机 loopback fixture 提供，不用于证明公网视觉质量。'] };
let child, socket, cdp, server, port;
const requests = [];

async function evaluate(expression) { return cdp.evaluate(expression); }
async function imageState(selector) {
  const expression = '(()=>{const image=document.querySelector(' + json(selector) + ');if(!image||!image.complete||!image.naturalWidth)return false;const canvas=document.createElement("canvas");canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;const context=canvas.getContext("2d");context.drawImage(image,0,0);const pixel=Array.from(context.getImageData(Math.floor(canvas.width/2),Math.floor(canvas.height/2),1,1).data).slice(0,3);const rect=image.closest("button")?.getBoundingClientRect();return {src:image.src,width:image.naturalWidth,height:image.naturalHeight,pixel,displayWidth:rect?.width||image.getBoundingClientRect().width}})()';
  return evaluate(expression);
}
async function click(label) {
  await wait(() => evaluate('(()=>{const e=document.querySelector(' + json(`[aria-label="${label}"]`) + ');if(!e||e.disabled)return false;e.focus();e.click();return true})()'), label);
}
async function pointerClick(label, clickCount) {
  const point = await evaluate('(()=>{const e=document.querySelector(' + json(`[aria-label="${label}"]`) + ');e.scrollIntoView({block:"center"});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()');
  await cdp.command('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
  await cdp.command('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount });
  await cdp.command('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount });
}
async function submit(text) {
  await evaluate('(()=>{const e=document.querySelector("[aria-label=输入工作内容]");const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set;setter.call(e,' + json(text) + ');e.dispatchEvent(new Event("input",{bubbles:true}));})()');
  await click('发送消息');
}
async function finished(text) {
  await wait(() => evaluate('!document.querySelector("[aria-label=停止生成]")&&Array.from(document.querySelectorAll(".assistant-message-content")).at(-1)?.innerText.includes(' + json(text) + ')'), 'Model response: ' + text, 60000);
  await wait(() => evaluate('window.scodex.getAppState().then(s=>s.library.conversations.find(c=>c.id===s.library.activeId)?.messages.some(m=>m.role==="assistant"&&!m.pending&&m.content.includes(' + json(text) + ')))'), 'Conversation saved: ' + text);
}
async function press(key) {
  const values = { Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }, Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 }, Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 } };
  const value = values[key];
  await cdp.command('Input.dispatchKeyEvent', { type: 'keyDown', ...value, ...(key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) });
  await cdp.command('Input.dispatchKeyEvent', { type: 'keyUp', ...value });
}
async function launch() {
  port = await freePort();
  child = spawn(executable, ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--disable-gpu'], {
    windowsHide: true, cwd: path.dirname(executable), stdio: 'ignore',
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'SCODEX_TASK_ENGINE')), SCODEX_HOME: fakeRoot, SCODEX_REFERENCE_HOME: path.join(temporary, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(temporary, 'agents') },
  });
  const target = await wait(async () => (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()))
    .find((item) => item.type === 'page' && item.url.startsWith('file:')), 'Packaged app startup', 60000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  cdp = connect(socket);
  await cdp.command('Page.enable');
  await wait(() => evaluate('!!document.querySelector("[aria-label=输入工作内容]")'), 'Chat renderer ready');
  const identity = await evaluate('window.scodex.getAppState().then(s=>({version:s.version,profile:s.userDataPath,workspace:s.workspaceRoot}))');
  assert.equal(identity.version, expectedVersion);
  assert.equal(path.resolve(identity.profile), profile);
  assert.equal(path.resolve(identity.workspace), project);
}
async function quit() {
  if (!cdp) { assert.ok(!child || child.exitCode !== null, 'A test app is still starting; preserve its fixture.'); return; }
  await evaluate('window.scodex.quitApp()');
  await wait(async () => { try { await fetch(`http://127.0.0.1:${port}/json/list`); return false; } catch { return true; } }, 'App shutdown', 25000);
  await wait(() => Promise.resolve(child.exitCode !== null), 'Launcher exit', 15000);
  assert.equal(child.exitCode, 0);
  socket.close();
  cdp = null;
}

async function main() {
  assert.ok(executable && path.isAbsolute(executable), 'Pass the actual candidate executable in SCODEX_IMAGE_EXE or argv[2].');
  report.executableSha256 = crypto.createHash('sha256').update(await fs.readFile(executable)).digest('hex');
  assert.equal(process.env.SCODEX_TASK_ENGINE, undefined, 'Formal acceptance must not select a preview engine');
  if (previewUpload || previewTools) report.asarSha256 = crypto.createHash('sha256').update(await fs.readFile(path.join(path.dirname(executable), 'resources', 'app.asar'))).digest('hex');
  if (scope === 'tool') {
    const previous = JSON.parse(await fs.readFile(path.join(output, reportName), 'utf8'));
    assert.equal(previous.executable, executable);
    const build = JSON.parse(await fs.readFile(path.join(output, 'build-verification.json'), 'utf8'));
    assert.equal(build.exeSha256, report.executableSha256);
    report.checks = previous.checks.filter(check => check.preSendImageDecoded);
    assert.equal(report.checks.length, 1, 'Reuse only the confirmed upload evidence for this unchanged candidate.');
  }
  await fs.mkdir(project, { recursive: true });
  await fs.mkdir(profile, { recursive: true });
  await fs.mkdir(fakeRoot, { recursive: true });
  await fs.mkdir(path.dirname(path.join(output, 'image-ui-verification.json')), { recursive: true });
  await fs.writeFile(imagePath, png(320, 240, () => [32, 120, 80, 255]));
  await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: project, projects: [{ id: 'image-project', name: '图片验收', path: project }], activeProjectId: 'image-project', preferences: { contextAccess: 'full', trayEnabled: false, closeConfirmation: 'never', browserPanelOpen: false } }));
  await fs.writeFile(path.join(fakeRoot, 'codex-settings.json'), json({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, networkDomains: ['*'], workspaceDependencies: false }));
  server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const text = (message) => typeof message.content === 'string' ? message.content : message.content?.filter(p => p.type === 'text').map(p => p.text).join('\n') || '';
    const scenario = body.messages.filter(message => message.role === 'user' && /\[工具读图\]|\[继续看图\]|\[工具改图\]/.test(text(message))).at(-1);
    const followup = scenario && text(scenario).includes('[继续看图]');
    const edit = scenario && text(scenario).includes('[工具改图]');
    const tools = body.messages.filter(message => message.role === 'tool');
    const results = tools.map(t => JSON.parse(t.content));
    const toolErrors = results.filter(t => t.ok === false).map(t => t.error || t.reason || 'Tool did not complete');
    const record = { scenario: edit ? 'edit' : followup ? 'followup' : scenario ? 'tool' : 'upload', model: body.model, toolResults: tools.length, toolErrors,
      ...(previewUpload || previewTools ? { appServer: await hasAppServer(child.pid).catch(() => false),
        names: (body.tools || []).map(item => item.function.name) } : {}),
      ...(previewUpload ? { currentText: text(body.messages.filter(message => message.role === 'user').at(-1)) } : {}),
      imageParts: body.messages.flatMap((message) => Array.isArray(message.content) ? message.content.filter((part) => part.type === 'image_url') : []) };
    requests.push(record);
    if (edit) {
      const step = results.length;
      const editArgs = { path: '图像验收.png', expected_hash: results[0]?.hash, output_path: editedImage, output_expected_hash: 'new',
        operations: [{ type: 'crop', x: 0, y: 0, width: 80, height: 60 }] };
      const call = (name, args) => ({ tool_calls: [{ index: 0, id: 'edit-fixture-' + step, type: 'function', function: { name, arguments: json(args) } }] });
      try {
        assert.ok(record.appServer && record.names.includes('image_edit'));
        if (step >= 1) assert.equal(results[0].ok, true);
        if (step >= 2) assert.equal(results[1].ok, true);
        if (step >= 3) assert.equal(results[2].loop_replay_blocked, true);
        if (step >= 4) assert.equal(results[3].hash, results[1].hash);
        const next = [() => call('image_read', { path: '图像验收.png' }), () => call('image_edit', editArgs),
          () => call('image_edit', { ...editArgs, output_path: './' + editedImage }), () => call('image_read', { path: editedImage })][step];
        const delta = next ? next() : { content: '已真实裁剪并回读目标图片。' };
        response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
        response.end('data: ' + json({ choices: [{ delta, finish_reason: next ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
      } catch (error) {
        report.editFixtureError = error.message;
        response.writeHead(400).end();
      }
      return;
    }
    const read = scenario && !followup && !tools.length;
    const delta = read ? { tool_calls: [{ index: 0, id: 'read-image', type: 'function', function: { name: 'image_read', arguments: json({ path: '图像验收.png' }) } }] }
      : { content: toolErrors.length ? '工具调用尚未完成。' : followup ? '已收到历史工具图片用于后续追问。' : scenario ? '已实际读取项目图片并收到图像。'
        : previewUpload && requests.length === 2 ? '已收到重启前上传的图片。' : previewUpload && requests.length === 3 ? '已收到仅图片消息。' : '图片已进入本次模型请求。' };
    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    response.end('data: ' + json({ choices: [{ delta }] })
      + '\n\ndata: ' + json({ choices: [{ delta: {}, finish_reason: read ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await launch();
    await evaluate('window.scodex.saveModelConnection(' + json({ name: 'Image preview fixture',
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'image-fixture', models: ['image-fixture'], apiKey: 'isolated-fixture-key', toolProtocol: 'native', advisorEnabled: false, retryLimit: 0 }) + ')');
    await cdp.command('Page.reload');
    await wait(() => evaluate('window.scodex.getAppState().then(s=>s.model==="image-fixture")'), 'Loopback model connection');
    await wait(() => evaluate('!!document.querySelector("[aria-label=选择聊天图片]")'), 'Image composer ready');
    await evaluate('document.querySelector("[data-project-id=image-project]").click()');
    await wait(() => evaluate('window.scodex.getAppState().then(s=>s.activeProjectId==="image-project")'), 'Selected test project');
    await evaluate('document.querySelector(".reference-new-chat").click()');
    await wait(() => evaluate('!document.querySelector(".message-list")&&!!document.querySelector("[aria-label=输入工作内容]")'), 'New project chat');

    if (scope !== 'tool' && !previewTools) {
    const documentNode = await cdp.command('DOM.getDocument');
    const input = await cdp.command('DOM.querySelector', { nodeId: documentNode.root.nodeId, selector: '[aria-label="选择聊天图片"]' });
    assert.ok(input.nodeId);
    await cdp.command('DOM.setFileInputFiles', { nodeId: input.nodeId, files: [imagePath] });
    const composer = await wait(() => imageState('.composer-image-preview-list img'), 'Decoded composer thumbnail');
    assert.equal(await evaluate('document.querySelector(".composer-image-preview-list img")?.alt'), '图像验收.png');
    assert.match(composer.src, /^data:image\/jpeg;base64,/);
    assert.deepEqual([composer.width, composer.height], [320, 240]);
    assert.ok(composer.pixel[1] > composer.pixel[0] + 40, 'Composer preview must decode to the uploaded image pixels.');

    await submit('请查看这张图片');
    await wait(() => requests.length === 1, 'Image request reached the model endpoint');
    assert.equal(requests[0].model, 'image-fixture');
    assert.equal(requests[0].imageParts.length, 1);
    assert.match(requests[0].imageParts[0].image_url.url, /^data:image\/jpeg;base64,/);
    assert.equal(requests[0].imageParts[0].image_url.url, composer.src, 'The model must receive the exact decoded image shown before sending.');
    await finished('图片已进入本次模型请求');

    const gallery = await wait(() => imageState('.user-message .message-image-gallery .message-image-list img'), 'Decoded message image');
    const galleryMeta = await evaluate('(()=>{const e=document.querySelector(".user-message .message-image-gallery");return {label:e?.querySelector(".message-image-list")?.getAttribute("aria-label"),inline:e?.classList.contains("message-image-gallery-inline"),open:e?.open}})()');
    assert.match(galleryMeta.label, /1 张图像/);
    if (previewUpload) assert.equal(galleryMeta.inline, true);
    else assert.equal(galleryMeta.open || galleryMeta.inline, true);
    assert.match(gallery.src, /^data:image\/jpeg;base64,/);
    assert.equal(gallery.src, composer.src, 'The visible message image must be the exact image sent to the model.');
    assert.ok(gallery.displayWidth >= 72 && gallery.displayWidth <= 96, 'The message image must remain a compact thumbnail.');
    assert.ok(gallery.pixel[1] > gallery.pixel[0] + 40, 'Message gallery must decode to the same image pixels.');
    const label = (galleryMeta.inline ? '放大图像' : '双击放大图像') + '：图像验收.png';
    await pointerClick(label, 1);
    if (!galleryMeta.inline) {
      assert.equal(await evaluate('!!document.querySelector(".message-image-lightbox")'), false);
      await pointerClick(label, 2);
    }
    await wait(() => evaluate('!!document.querySelector(".message-image-lightbox")'), 'Pointer opens full image');
    assert.equal(await evaluate('document.querySelector(".message-image-lightbox[role=dialog]")?.getAttribute("aria-modal")'), 'true');
    const lightbox = await wait(() => imageState('.message-image-lightbox img'), 'Decoded full-size image preview');
    assert.deepEqual([lightbox.width, lightbox.height], [320, 240]);
    assert.equal(await evaluate('document.activeElement?.getAttribute("aria-label")'), '关闭图像预览');
    await press('Tab');
    assert.equal(await evaluate('document.activeElement?.getAttribute("aria-label")'), '关闭图像预览');
    await press('Escape');
    assert.equal(await evaluate('!!document.querySelector(".message-image-lightbox")'), false);
    assert.equal(await evaluate('document.activeElement?.getAttribute("aria-label")'), label);
    await press('Enter');
    await wait(() => evaluate('!!document.querySelector(".message-image-lightbox")'), 'Keyboard opens full image');
    await press('Escape');

    await cdp.command('Page.reload');
    const restoredGallery = await wait(() => imageState('.user-message .message-image-gallery .message-image-list img'), 'Decoded image restored from conversation history');
    assert.equal(restoredGallery.src, composer.src);
    const restored = await evaluate('window.scodex.getAppState().then(s=>{const c=s.library.conversations.find(c=>c.id===s.library.activeId);const m=c.messages.find(m=>m.role==="user"&&m.images?.length);return {imageName:m.images[0].name,response:c.messages.some(m=>m.role==="assistant"&&m.content.includes("图片已进入本次模型请求"))}})');
    assert.deepEqual(restored, { imageName: '图像验收.png', response: true });
    report.checks.push({ status: '成功', preSendImageDecoded: true, messagePreviewCompact: true,
      requestContainsExactVisibleImage: true, opensDecodedFullImage: galleryMeta.inline ? 'single-click' : 'double-click', escapeClosesPreview: true,
      keyboardFocusContainedAndRestored: true, keyboardOpensFullImage: true, imageAndReplyPersistAfterReload: true, imageDimensions: [gallery.width, gallery.height], capturedImageCount: requests[0].imageParts.length });
    if (previewUpload) {
      assert.equal(requests[0].appServer, true);
      await quit(); await launch();
      assert.equal((await wait(() => imageState('.user-message .message-image-gallery img'), 'Uploaded image after actual restart')).src, composer.src);
      await submit('请继续查看之前上传的图片。');
      await finished('已收到重启前上传的图片。');
      assert.equal(requests.length, 2); assert.equal(requests[1].appServer, true);
      assert.match(requests[1].currentText, /之前上传的图片/);
      assert.deepEqual(requests[1].imageParts.map(part => part.image_url.url), [composer.src]);
      const restartDoc = await cdp.command('DOM.getDocument');
      const attachment = await cdp.command('DOM.querySelector', { nodeId: restartDoc.root.nodeId, selector: '[aria-label="选择聊天图片"]' });
      assert.ok(attachment.nodeId);
      await cdp.command('DOM.setFileInputFiles', { nodeId: attachment.nodeId, files: [imagePath] });
      const secondComposer = await wait(() => imageState('.composer-image-preview-list img'), 'Image-only composer');
      assert.equal(await evaluate('document.querySelector("[aria-label=输入工作内容]").value'), '');
      await click('发送消息'); await finished('已收到仅图片消息。');
      assert.equal(requests.length, 3); assert.equal(requests[2].appServer, true);
      assert.match(requests[2].currentText, /请描述这些图片/);
      assert.deepEqual(requests[2].imageParts.map(part => part.image_url.url), [composer.src, secondComposer.src]);
      assert.equal(await evaluate('document.querySelectorAll(".user-message .message-image-gallery img").length'), 2);
      const screenshot = await cdp.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      await fs.writeFile(path.join(output, 'image-upload-preview.png'), Buffer.from(screenshot.data, 'base64'));
      report.screenshot = 'image-upload-preview.png';
      report.checks.push({ status: '成功', actualRestart: true, historicalImageAndNewImageOnly: true, exactProviderBytes: true, appServerRequests: 3 });
    }
    }
    if (scope === 'upload') { report.status = '成功'; return; }

    await submit('[工具读图]请直接读取项目内的图像验收.png并查看图片内容。');
    if (previewTools) {
      const first = await wait(() => requests.find(r => r.scenario === 'tool'), 'App Server image tool offer');
      assert.equal(first.appServer, true);
      assert.ok(first.names.includes('image_read'), 'Desktop read-only tools must include image_read');
      assert.ok(!first.names.includes('image_edit'), 'Desktop read-only tools must exclude image_edit');
    }
    const actualTool = await wait(() => requests.find(r => r.scenario === 'tool' && r.toolResults), 'Real tool result');
    assert.deepEqual(actualTool.toolErrors, [], 'The real image tool must succeed: ' + json(actualTool.toolErrors));
    await finished('已实际读取项目图片并收到图像');
    const gallerySelector = '.assistant-transcript > .message-image-gallery';
    const toolGallery = await wait(() => imageState(gallerySelector + ' img'), 'Decoded real image tool result');
    assert.deepEqual([toolGallery.width, toolGallery.height], [320, 240]);
    assert.ok(toolGallery.pixel[1] > toolGallery.pixel[0] + 40);
    assert.ok(toolGallery.displayWidth >= 72 && toolGallery.displayWidth <= 96);
    const toolImageLabel = await evaluate(`document.querySelector(${json(gallerySelector + ' button')})?.getAttribute('aria-label')`);
    await pointerClick(toolImageLabel, 1);
    assert.equal(await evaluate('!!document.querySelector(".message-image-lightbox")'), false);
    await pointerClick(toolImageLabel, 2);
    await wait(() => evaluate('!!document.querySelector(".message-image-lightbox")'), 'Double click opens tool image');
    await press('Escape');
    await cdp.command('Emulation.setDeviceMetricsOverride', { width: 390, height: 780, deviceScaleFactor: 1, mobile: false });
    const narrow = await evaluate(`(()=>{const e=document.querySelector(${json(gallerySelector)});e.scrollIntoView({block:'center'});const gallery=e.getBoundingClientRect();const thumbnail=e.querySelector('button').getBoundingClientRect();return {viewport:innerWidth,gallery:{left:gallery.left,right:gallery.right},thumbnail:{width:thumbnail.width,height:thumbnail.height}}})()`);
    assert.equal(narrow.viewport, 390);
    assert.ok(narrow.gallery.left >= 0 && narrow.gallery.right <= narrow.viewport, 'The gallery must fit the narrow viewport.');
    assert.ok(narrow.thumbnail.width <= 96 && narrow.thumbnail.height <= 96, 'The narrow thumbnail must remain compact.');
    report.checks.push({ status: '成功', narrowViewport: narrow });
    await cdp.command('Emulation.clearDeviceMetricsOverride');
    assert.equal(await evaluate(`document.querySelector(${json(gallerySelector)})?.closest('.agent-operation')===null`), true);
    const toolRequest = requests.find(r => r.scenario === 'tool' && r.toolResults);
    assert.ok(toolRequest, 'The tool must really execute and return evidence to the model.');
    assert.equal(toolRequest.imageParts.at(-1).image_url.url, toolGallery.src);
    await quit();
    await launch();
    const reopenedToolGallery = await wait(() => imageState(gallerySelector + ' img'), 'Tool image restored after app restart');
    assert.equal(reopenedToolGallery.src, toolGallery.src);
    await submit('[继续看图]继续查看刚才工具读取的图片。');
    await finished('已收到历史工具图片用于后续追问');
    const followup = requests.find(r => r.scenario === 'followup');
    assert.ok(followup?.imageParts.some(p => p.image_url.url === toolGallery.src), 'Follow-up must contain the saved tool image, not only its filename.');
    if (previewTools) {
      assert.deepEqual(requests.map(r => [r.scenario, r.toolResults, r.imageParts.length, r.appServer]), [
        ['tool', 0, 0, true], ['tool', 1, 1, true], ['followup', 0, 1, true],
      ]);
      report.appServerRequests = requests.length;
    }
    report.checks.push({ status: '成功', realImageToolExecuted: true, toolPreviewOutsideCollapsedRecord: true,
      toolPreviewMatchesModelImage: true, toolImageRestoredAfterActualRestart: true, followupContainsToolImage: true });
    await evaluate(`new Promise(resolve=>{document.querySelector(${json(gallerySelector)}).scrollIntoView({block:'center'});requestAnimationFrame(()=>requestAnimationFrame(resolve))})`);
    const screenshotName = reportName.startsWith('formal-') ? 'formal-image-preview-ui.png' : 'image-preview-ui.png';
    const screenshot = await cdp.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    await fs.writeFile(path.join(output, screenshotName), Buffer.from(screenshot.data, 'base64'));
    report.screenshot = screenshotName;
    if (previewTools) {
      const before = await fs.readFile(imagePath);
      await click('新聊天');
      await wait(() => evaluate('!document.querySelector(".message-list")'), 'New isolated image edit conversation');
      await submit('[工具改图]请修改项目图片文件：裁剪图像验收.png并另存为图像编辑验收.png，回读验证。');
      await finished('已真实裁剪并回读目标图片');
      const edited = decodePng(await fs.readFile(path.join(project, editedImage)));
      assert.deepEqual([edited.width, edited.height], [80, 60]);
      assert.deepEqual(edited.pixel(20, 15), [32, 120, 80, 255]);
      assert.deepEqual(await fs.readFile(imagePath), before);
      assert.deepEqual(requests.filter(r => r.scenario === 'edit').map(r => [r.toolResults, r.imageParts.length, r.appServer]),
        [[0, 0, true], [1, 1, true], [2, 2, true], [3, 2, true], [4, 3, true]]);
      report.checks.push({ status: '成功', imageEdit: [80, 60], unchangedSource: true, duplicateEditSuppressed: true, verifiedReadback: true });
    }
    report.status = '成功';
  } catch (error) {
    report.status = '未测试';
    report.coverageGap = '实际图片功能尚未通过验收；需完成本脚本所有断言。';
    report.error = error.message;
    report.receivedRequests = requests.length;
    if (cdp) try { report.visibleError = await evaluate('document.querySelector(".message-error")?.textContent || ""'); } catch { /* Preserve original failure. */ }
    process.exitCode = 1;
    throw error;
  } finally {
    let stopped = true;
    await quit().catch(() => { stopped = false; report.status = '未测试'; report.coverageGap = '测试程序尚未确认正常退出；保留临时配置供定位。'; process.exitCode = 1; });
    await new Promise((resolve) => server.close(resolve));
    report.executable = executable;
    await fs.writeFile(path.join(output, reportName), JSON.stringify(report, null, 2) + '\n');
    if (stopped) await fs.rm(temporary, { recursive: true, force: true });
    else report.retainedFixture = temporary;
    console.log('RESULT ' + report.status);
  }
}

main().catch((error) => { console.error(error.stack || String(error)); process.exitCode = 1; });
