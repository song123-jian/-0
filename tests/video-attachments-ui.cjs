// Real Electron renderer, decoder, IPC and history. The vision endpoint is a loopback fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const { png } = require('./image-fixtures.cjs');
const { LOCAL_VIDEO_UNSUPPORTED, DEFAULT_VIDEO_PROMPT } = require('../electron/chat-video-format.cjs');

const root = path.resolve(__dirname, '..');
const version = require('../package.json').version;
const json = JSON.stringify;
const input = 'textarea[aria-label="输入工作内容"]';
const videoInput = '选择聊天视频';
const draftVideo = '.composer-attachment-list [data-attachment-kind="video"]';
const historyVideo = '.message-attachment-list [data-attachment-kind="video"]';
const subtitle = 'SYNTHETIC_SUBTITLE_SCENE_4';
const reply = '隔离模型已收到该请求';
const calls = [];
let temp, app, socket, cdp, server, preview, requestsError;

const button = label => `button[aria-label=${json(label)}]`;
const exists = selector => cdp.evaluate(`Boolean(document.querySelector(${json(selector)}))`);
const notice = text => cdp.evaluate(`document.querySelector('.toast')?.innerText.includes(${json(text)})`);

async function click(selector) {
  await wait(() => cdp.evaluate(`(()=>{const el=document.querySelector(${json(selector)});if(!el||el.disabled)return false;el.click();return true})()`), selector);
}

async function setFiles(label, files) {
  const { root: document } = await cdp.command('DOM.getDocument');
  const { nodeId } = await cdp.command('DOM.querySelector', { nodeId: document.nodeId, selector: `input[aria-label=${json(label)}]` });
  assert.ok(nodeId, label);
  await cdp.command('DOM.setFileInputFiles', { nodeId, files });
}

async function drop(file) {
  const point = await cdp.evaluate(`(()=>{const r=document.querySelector(${json(input)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  const data = { items: [], files: [file], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.command('Input.dispatchDragEvent', { type, ...point, data });
}

async function prompt(text) {
  await cdp.evaluate(`(()=>{const el=document.querySelector(${json(input)});Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${json(text)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
}

async function send(text) {
  const expected = reply + ' ' + (calls.length + 1);
  await prompt(text);
  await click(button('发送消息'));
  let last;
  try {
    await wait(async () => {
      if (requestsError) throw requestsError;
      last = await cdp.evaluate(`document.querySelector('.message-list')?.innerText.slice(-1600)`);
      const terminal = !await exists(button('停止生成'));
      return terminal && last?.includes(expected);
    }, expected, 40000);
  } catch (error) {
    throw new Error(`${error.message}; last transcript: ${last || '(none)'}`, { cause: error });
  }
  return calls.at(-1);
}

function childElement(id, data) {
  const payload = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
  const n = payload.length;
  assert.ok(n < 16383);
  const size = n < 127 ? Buffer.from([0x80 | n]) : Buffer.from([0x40 | (n >>> 8), n & 255]);
  return Buffer.concat([Buffer.from(id, 'hex'), size, payload]);
}

function uint(id, number) {
  const value = Buffer.alloc(4);
  value.writeUInt32BE(number);
  let offset = 0;
  while (offset < value.length - 1 && value[offset] === 0) offset++;
  return childElement(id, value.subarray(offset));
}

async function webmFixture() {
  const chunks = await cdp.evaluate(`(async()=>{const canvas=document.createElement('canvas');canvas.width=96;canvas.height=64;
    const context=canvas.getContext('2d');const chunks=[];let problem;
    const encoder=new VideoEncoder({output(chunk){const bytes=new Uint8Array(chunk.byteLength);chunk.copyTo(bytes);
      chunks.push({ms:chunk.timestamp/1000,hex:Array.from(bytes,value=>value.toString(16).padStart(2,'0')).join('')});},
      error(error){problem=error;}});
    encoder.configure({codec:'vp8',width:96,height:64,framerate:1,hardwareAcceleration:'prefer-software'});
    ['#ff0000','#00ff00','#0000ff','#ffff00'].forEach((color,index)=>{
      context.fillStyle=color;context.fillRect(0,0,96,64);
      const frame=new VideoFrame(canvas,{timestamp:index*1000000,duration:1000000});encoder.encode(frame,{keyFrame:true});frame.close();
    });
    await encoder.flush();encoder.close();if(problem)throw problem;return chunks;})()`);
  assert.deepEqual(chunks.map(chunk => chunk.ms), [0, 1000, 2000, 3000]);
  const e = childElement, duration = Buffer.alloc(8);
  duration.writeDoubleBE(4000);
  const header = e('1a45dfa3', [uint('4286', 1), uint('42f7', 1), uint('42f2', 4), uint('42f3', 8),
    e('4282', 'webm'), uint('4287', 2), uint('4285', 2)]);
  const info = e('1549a966', [uint('2ad7b1', 1000000), e('4489', duration), e('4d80', 'test'), e('5741', 'test')]);
  const tracks = e('1654ae6b', [e('ae', [uint('d7', 1), uint('73c5', 1), uint('83', 1), e('86', 'V_VP8'),
    uint('23e383', 1000000000), e('e0', [uint('b0', 96), uint('ba', 64)])])]);
  let offset = info.length + tracks.length;
  const cues = [];
  const clusters = chunks.map(({ ms, hex }) => {
    const block = e('a3', [Buffer.from([0x81, 0, 0, 0x80]), Buffer.from(hex, 'hex')]);
    const cluster = e('1f43b675', [uint('e7', ms), block]);
    cues.push(e('bb', [uint('b3', ms), e('b7', [uint('f7', 1), uint('f1', offset)])]));
    offset += cluster.length;
    return cluster;
  });
  return Buffer.concat([header, e('18538067', [info, tracks, ...clusters, e('1c53bb6b', cues)])]);
}

async function mp4Fixture() {
  const data = await cdp.evaluate(`(async()=>{
    const mimeType=['video/mp4;codecs=avc1.42001e','video/mp4'].find(type=>MediaRecorder.isTypeSupported(type));
    if(!mimeType)return null;
    const canvas=document.createElement('canvas');canvas.width=96;canvas.height=64;
    const context=canvas.getContext('2d');const stream=canvas.captureStream(0);const track=stream.getVideoTracks()[0];
    const recorder=new MediaRecorder(stream,{mimeType}), chunks=[];
    const finished=new Promise((resolve,reject)=>{recorder.ondataavailable=event=>chunks.push(event.data);
      recorder.onstop=resolve;recorder.onerror=event=>reject(event.error);});
    try {recorder.start();
      for(let index=0;index<20;index++){context.fillStyle=index<10?'#ff0000':'#0000ff';context.fillRect(0,0,96,64);
        track.requestFrame();await new Promise(resolve=>setTimeout(resolve,120));}
      recorder.stop();await finished;
      const bytes=new Uint8Array(await new Blob(chunks).arrayBuffer());
      return Array.from(bytes,value=>value.toString(16).padStart(2,'0')).join('');
    } finally {track.stop();}
  })()`);
  return data == null ? null : Buffer.from(data, 'hex');
}

async function measure(urls) {
  return cdp.evaluate(`Promise.all(${json(urls)}.map(async src=>{const image=new Image();image.src=src;await image.decode();
    const canvas=document.createElement('canvas');canvas.width=1;canvas.height=1;
    const context=canvas.getContext('2d');context.drawImage(image,0,0,1,1);return Array.from(context.getImageData(0,0,1,1).data).slice(0,3);}))`);
}

async function model(req, res) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8'), body = JSON.parse(raw);
  assert.equal(req.url, '/v1/chat/completions');
  assert.equal(body.model, 'video-fixture');
  assert.doesNotMatch(raw, /data:video\/|input_audio/);
  calls.push(body);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end('data: ' + json({ choices: [{ index: 0, delta: { content: reply + ' ' + calls.length }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
}

async function main() {
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-video-ui-'));
  const [profile, home, project, launcher, appdata, local, runtime] =
    ['profile', 'codex', 'project', 'launcher', 'appdata', 'localappdata', 'runtime'].map(name => path.join(temp, name));
  for (const dir of [profile, home, project, launcher, appdata, local, runtime]) await fs.mkdir(dir);
  await fs.writeFile(path.join(profile, 'settings.json'), json({ workspaceRoot: project,
    projects: [{ id: 'video-project', name: '视频验收', path: project }], activeProjectId: 'video-project',
    preferences: { contextAccess: 'manual', closeConfirmation: 'never', trayEnabled: false, browserPanelOpen: false,
      notifyOnComplete: false, notifyOnIssues: false, notifyOnQuestions: false } }), { flag: 'wx' });
  await fs.writeFile(path.join(home, 'codex-settings.json'), json({ sandboxMode: 'read-only', approvalPolicy: 'never',
    networkAccess: true, networkDomains: ['127.0.0.1'], allowLocalBinding: true }), { flag: 'wx' });

  server = http.createServer((req, res) => model(req, res).catch(error => { requestsError = error; res.writeHead(500).end(); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { build, preview: openPreview } = await import('vite');
  const outDir = path.join(temp, 'renderer');
  await build({ root, build: { outDir, emptyOutDir: true } });
  preview = await openPreview({ root, preview: { host: '127.0.0.1', port: 0, strictPort: true }, build: { outDir } });
  const origin = `http://127.0.0.1:${preview.httpServer.address().port}/`;
  await fs.writeFile(path.join(launcher, 'package.json'), json({ name: 'scodex-video-ui', version, main: 'start.cjs' }), { flag: 'wx' });
  await fs.writeFile(path.join(launcher, 'start.cjs'), `const {BrowserWindow}=require('electron');const load=BrowserWindow.prototype.loadURL;
    BrowserWindow.prototype.loadURL=function(url,...args){return load.call(this,url==='http://127.0.0.1:4178'?${json(origin)}:url,...args)};
    require(${json(path.join(root, 'electron', 'main.cjs'))});`, { flag: 'wx' });
  const env = { ...process.env, APPDATA: appdata, LOCALAPPDATA: local, TEMP: runtime, TMP: runtime,
    CODEX_HOME: home, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(home, 'reference'),
    SCODEX_REFERENCE_AGENTS_HOME: path.join(home, 'agents') };
  delete env.OPENAI_API_KEY;
  delete env.CATBEE_API_KEY;
  const port = await freePort();
  async function boot(offline = false) {
    app = spawn(require('electron'), [launcher, '--disable-gpu', '--disable-background-networking',
      '--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--scodex-home=' + home,
      ...(offline ? ['--scodex-offline'] : [])], { cwd: root, env, windowsHide: true, stdio: 'ignore' });
    const target = await wait(async () => {
      if (app.exitCode !== null) throw Error('Electron exited: ' + app.exitCode);
      const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then(result => result.json());
      return pages.find(item => item.type === 'page' && item.url.startsWith(origin));
    }, 'Isolated Electron startup', 60000);
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    cdp = connect(socket);
    await wait(() => exists(input), 'Composer rendered');
    const state = await cdp.evaluate('window.scodex.getAppState().then(({userDataPath, version})=>({userDataPath, version}))');
    assert.equal(path.resolve(state.userDataPath), profile);
    assert.equal(state.version, version);
  }
  async function restart(offline = false) {
    await cdp.evaluate('window.scodex.quitApp()');
    await wait(() => app.exitCode !== null, 'Isolated Electron exited normally');
    assert.equal(app.exitCode, 0);
    socket.close();
    await boot(offline);
  }

  await boot();
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  await cdp.evaluate(`window.scodex.saveModelConnection(${json({ name: 'Video fixture', baseUrl, model: 'video-fixture',
    models: ['video-fixture'], apiKey: 'isolated-only', toolProtocol: 'native', retryLimit: 0 })})`);
  await cdp.command('Page.reload');
  await wait(() => exists(input), 'Model preference reloaded');

  const clip = path.join(project, '视频抽帧样本.webm'), still = path.join(project, 'still.png');
  const captions = path.join(project, 'separate.srt'), bad = path.join(project, 'broken.mp4');
  await fs.writeFile(clip, await webmFixture(), { flag: 'wx' });
  await fs.writeFile(still, png(96, 64, () => [0, 255, 255, 255]), { flag: 'wx' });
  await fs.writeFile(captions, '1\n00:00:03,000 --> 00:00:04,000\n' + subtitle, { flag: 'wx' });
  await fs.writeFile(bad, 'not a playable video', { flag: 'wx' });

  await cdp.evaluate(`document.querySelector('input[aria-label="${videoInput}"]').click=()=>{window.choseVideo=true;}`);
  await click(button('添加工具和上下文'));
  await click('.composer-menu-item[title="添加视频"]');
  assert.equal(await cdp.evaluate('window.choseVideo'), true);
  await setFiles(videoInput, [clip]);
  await wait(() => cdp.evaluate(`document.querySelector(${json(draftVideo + ' .chat-file-icon img')})?.naturalWidth === 96`), 'Decoded video thumbnail');
  assert.equal(await cdp.evaluate(`document.querySelector(${json(draftVideo)}).innerText.includes('4 帧')`), true);
  await cdp.command('Emulation.setDeviceMetricsOverride', { width: 760, height: 690, deviceScaleFactor: 1, mobile: false });
  const fits = await cdp.evaluate(`(()=>{const card=document.querySelector(${json(draftVideo)});const rect=card.getBoundingClientRect();
    const remove=card.querySelector('button').getBoundingClientRect(),label=card.querySelector('strong').getBoundingClientRect();
    return rect.left>=0&&rect.right<=innerWidth&&remove.left>=label.right&&remove.right<=rect.right;})()`);
  assert.equal(fits, true);
  await cdp.command('Emulation.clearDeviceMetricsOverride');
  await click(button('移除附件 ' + path.basename(clip)));
  assert.equal(await exists(draftVideo), false);
  assert.equal(await cdp.evaluate(`document.activeElement===document.querySelector(${json(input)})`), true);

  await drop(clip);
  await wait(() => exists(draftVideo + ' img'), 'File drop decoded');
  await setFiles('选择聊天附件', [captions, still]);
  await wait(() => cdp.evaluate('!!document.querySelector(".composer-image-preview-list img") && !document.querySelector(".composer-pending-attachment")'), 'Mixed inputs prepared');
  const first = await send('请描述这段视频的采样画面，并结合另附字幕。');
  const parts = first.messages.findLast(item => item.role === 'user').content;
  assert.deepEqual(parts.map(item => item.type), ['text', ...Array(5).fill('image_url')]);
  assert.ok(first.messages.some(item => typeof item.content === 'string' && item.content.includes(subtitle)));
  assert.match(parts[0].text, /不含原视频、音轨/);
  const expectedMap = [{ name: path.basename(clip), duration: '00:04.000',
    frames: ['00:00.500', '00:01.500', '00:02.500', '00:03.500'].map((time, index) => ({ image: index + 2, time })) }];
  assert.deepEqual(JSON.parse(parts[0].text.split('\n').at(-1)), expectedMap);
  assert.ok(!json(first).includes(json(clip).slice(1, -1)), 'Original path was not sent');
  const frames = parts.slice(2).map(part => part.image_url.url);
  const pixels = await measure(frames);
  for (const [index, expected] of [[0, [255,0,0]], [1, [0,255,0]], [2, [0,0,255]], [3, [255,255,0]]]) {
    assert.ok(pixels[index].every((channel, rgb) => Math.abs(channel - expected[rgb]) < 20), `Frame ${index} color: ${pixels[index]}`);
  }
  console.log('PASS select, remove, drop, subtitles, and decoded frames: ' + json({ mapping: expectedMap, pixels }));

  await restart();
  await wait(() => exists(historyVideo), 'Sent video restored');
  const followUp = await send('上一段视频最后一次采样是什么画面？');
  const recovered = followUp.messages.find(item => Array.isArray(item.content) && item.content[0].text.includes('视频抽帧样本.webm'));
  assert.deepEqual(recovered?.content.slice(2).map(part => part.image_url.url), frames);
  const persisted = await fs.readFile(path.join(profile, 'conversations.json'), 'utf8');
  assert.ok(!persisted.includes(json(clip).slice(1, -1)) && !persisted.includes('data:video/'));
  console.log('PASS restart, persisted video metadata, and visual follow-up');

  const mp4 = await mp4Fixture();
  if (mp4) {
    const file = path.join(project, 'synthetic.mp4');
    assert.equal(mp4.toString('ascii', 4, 8), 'ftyp');
    await fs.writeFile(file, mp4, { flag: 'wx' });
    await setFiles(videoInput, [file]);
    await wait(() => exists(draftVideo + ' img'), 'MP4 decoding: ' + json(await cdp.evaluate('document.querySelector(".toast")?.innerText')));
    const mp4Request = await send('');
    const { content } = mp4Request.messages.findLast(item => item.role === 'user');
    assert.ok(content[0].text.startsWith(DEFAULT_VIDEO_PROMPT));
    const colors = await measure(content.slice(1).map(item => item.image_url.url));
    assert.ok(colors[0][0] > 180 && colors[0][2] < 50, 'MP4 first frame is red');
    assert.ok(colors.at(-1)[2] > 180 && colors.at(-1)[0] < 50, 'MP4 last frame is blue');
    console.log('PASS synthetic MP4 decoding and video-only send: ' + json(colors));
  } else {
    console.log('SKIP MP4 fixture encoding: MediaRecorder does not support the MP4 container.');
  }

  await cdp.evaluate(`(()=>{const create=document.createElement, revoke=URL.revokeObjectURL;
    window.releasedVideo=0;document.createElement=function(name,...args){const el=create.call(this,name,...args);
      if(name==='video'){const add=el.addEventListener;el.addEventListener=function(event,...rest){if(event!=='loadedmetadata')return add.call(this,event,...rest);};}
      return el;};URL.revokeObjectURL=function(url){window.releasedVideo++;return revoke.call(this,url);};
    window.restoreVideoFixture=()=>{document.createElement=create;URL.revokeObjectURL=revoke;};})()`);
  await setFiles(videoInput, [clip]);
  await wait(() => exists(draftVideo + '.composer-pending-attachment'), 'Video decoding pending');
  await click(button('移除附件 ' + path.basename(clip)));
  await wait(() => cdp.evaluate('window.releasedVideo===1'), 'Cancelled decoder revoked local URL');
  await cdp.evaluate('window.restoreVideoFixture()');
  assert.equal(await exists(draftVideo), false);
  await setFiles(videoInput, [bad]);
  await wait(() => notice('无法解码视频'), 'Damaged video failure');
  assert.equal(await exists(draftVideo), false);
  console.log('PASS cancel while waiting for metadata, revoke, and decode error');

  await restart(true);
  assert.equal(await cdp.evaluate('window.scodex.getAppState().then(state=>state.localModelActive)'), true);
  await setFiles(videoInput, [clip]);
  await wait(() => exists(draftVideo + ' img'), 'Video ready for local-model rejection');
  const before = calls.length;
  await click(button('发送消息'));
  await wait(() => notice(LOCAL_VIDEO_UNSUPPORTED), 'Local model limitation');
  assert.equal(calls.length, before);
  assert.equal(await exists(draftVideo), true);
  await click(button('移除附件 ' + path.basename(clip)));

  await cdp.evaluate('window.scodex.savePreferences({contextAccess:"chat-only"})');
  await restart();
  await wait(() => exists(`input[aria-label="${videoInput}"]:disabled`), 'Video selector disabled when restricted');
  await cdp.evaluate(`(()=>{const transfer=new DataTransfer();transfer.items.add(new File(['test'],'denied.webm',{type:'video/webm'}));
    document.querySelector('.task-chat-view').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));})()`);
  await wait(() => notice('仅对话权限'), 'Restricted drop rejected');
  assert.equal(await exists(draftVideo), false);
  assert.equal(calls.length, before);
  const restricted = await send('请用一句话回答。');
  assert.ok(restricted.messages.every(item => !Array.isArray(item.content)));
  assert.ok(!json(restricted).includes(subtitle));
  console.log('PASS offline selection rejected without fallback; chat-only disables drop and omits historical attachments');

  await cdp.evaluate('window.scodex.quitApp()');
  await wait(() => app.exitCode !== null, 'Isolated Electron exit');
  assert.equal(app.exitCode, 0);
  console.log(json({ result: 'passed', version, electron: require('electron/package.json').version, model: 'loopback' }));
}

async function cleanup() {
  if (app?.exitCode === null) {
    await Promise.race([cdp?.command('Browser.close').catch(() => {}), delay(1200)]);
    await wait(() => app.exitCode !== null, 'Isolated Electron failed to exit', 5000).catch(() => {});
  }
  socket?.close();
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  if (preview) { preview.httpServer.closeAllConnections?.(); await preview.close(); }
  if (temp && app?.exitCode !== null) {
    const actual = await fs.realpath(temp), allowed = await fs.realpath(os.tmpdir());
    assert.ok(path.dirname(actual) === allowed && path.basename(actual).startsWith('scodex-video-ui-'));
    await fs.rm(actual, { recursive: true });
  } else if (temp) console.error('Preserved live isolated fixture: ' + temp);
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; })
  .finally(cleanup).then(() => process.exit(process.exitCode || 0), error => { console.error(error.stack); process.exit(1); });
