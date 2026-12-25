// Actual source or packaged renderer, Electron, IPC and disk. Default model is a deterministic loopback endpoint.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { COPYFILE_EXCL } = require('node:fs').constants;
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');

const root = path.resolve(__dirname, '..');
const version = require('../package.json').version;
const targetArg = process.argv[2];
const artifact = targetArg === '--public-portable' ? path.join(root, 'release', 'public-portable-' + version, 'Scodex-Workbench-' + version + '-x64.exe')
  : targetArg ? path.resolve(targetArg) : '';
if (process.argv.length > 3 || (artifact && path.extname(artifact).toLowerCase() !== '.exe')) throw Error('请指定一个候选程序路径或 --public-portable。');
const json = JSON.stringify;
const localModelFile = process.env.SCODEX_SKILL_FOLDER_LOCAL_MODEL || '';
const skillName = '验收技能';
const skillBody = '---\nname: 验收技能\ndescription: 用于技能目录真实调用验收\n---\n\n读取本文件后，执行项目内测试并说明结果。\n';
const skillReply = '已按技能说明读取并通过项目测试。';
const discoveryPrompt = '请使用技能检查项目代码';
const discoveryReply = '已读取适用的技能说明，只做检查。';
const folderReply = '目录附件仅本轮处理完成。';
const nextReply = '上一轮原始目录资料没有回传。';
const folderBodyMarkers = ['SCODEX_FOLDER_ROOT_BODY_4172', 'SCODEX_FOLDER_NESTED_BODY_6374', 'SCODEX_FOLDER_SEND_TIME_BODY_8521'];
const multipleReply = '已分别验证两个精确技能，另一项只读取。';
const checkedSkills = [
  { name: '第二项技能', marker: '第二项技能正文验收标记', script: 'verify-second.cjs' },
  { name: '第三项技能', marker: '第三项技能正文验收标记', script: 'verify-third.cjs' },
];
const loadedOnly = { name: '只读取的技能', marker: '只读取的技能正文验收标记' };
const commandFor = script => 'node --test ' + script;
const commandEvidenceHash = (project, script) => createHash('sha256').update((process.platform === 'win32' ? project.toLowerCase() : project) + '\0' + commandFor(script)).digest('hex');
const testScript = "require('node:test')('项目验证', () => require('node:assert/strict').equal(2 + 2, 4));\n";
const temporaryPrompt = '请执行项目测试，按本轮目录的字符核验流程验证结果。';
const temporaryReply = '本轮目录的技能已读取，项目测试已通过。';
const temporaryMarker = '字符核验独有标记';
const sourceFolderRejection = '文件夹已不存在或已移动，请重新添加。';
const browserFileRejection = '文件或文件夹已不存在或已移动，请重新添加。';
const nativeReadMessage = 'A requested file or directory could not be found at the time an operation was processed.';
const attachmentTaskPrompt = '请只读核对附件正文并返回其中的校验字符。';
const compatibilityPrompt = '请用 read_file 只读检查合成文件 attachment-route.md，并返回其校验字符。';
const stopPrompt = '请用 read_file 只读检查附件目录中的 attachment-route.md，并逐步报告核对结果。';
const attachmentTaskBody = 'SCODEX_SYNTHETIC_ATTACHMENT_BODY_2941';
const compatibilityMarker = 'SCODEX_SYNTHETIC_TOOL_READ_3917';
const partialReply = '已取得真实只读结果，继续核对中。';
const clarifyText = '希望我用这些资料完成什么任务？';
const calls = [];
let skillsId, temporaryId, temp, preview, server, app, socket, cdp, modelError;

function stream(res, content, tool) {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
  const delta = tool ? { tool_calls: [{ index: 0, id: randomUUID(), type: 'function', function: { name: tool[0], arguments: json(tool[1]) } }] } : { content };
  res.end(`data: ${json({ choices: [{ index: 0, delta }] })}\n\ndata: ${json({ choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
}

async function model(req, res) {
  let raw = '';
  for await (const part of req) raw += part;
  const body = JSON.parse(raw);
  const messages = body.messages || [];
  const prompt = String(messages.findLast(item => item.role === 'user')?.content || '');
  const rules = String(messages.find(item => item.role === 'system')?.content || '');
  const names = (body.tools || []).map(item => item.function?.name);
  const verificationField = body.tools?.find(item => item.function?.name === 'run_command')?.function.parameters?.properties?.skill_id;
  const results = messages.filter(item => item.role === 'tool').map(item => JSON.parse(item.content));
  const contents = messages.map(item => String(item.content || ''));
  const folderContext = contents.find(content => content.includes('用户本次拖入的文件夹清单'));
  calls.push({ prompt, results, folderContext, contents, names, url: req.url, model: body.model });
  if (prompt.startsWith(attachmentTaskPrompt)) {
    assert.doesNotMatch(rules, /完整 JSON/u);
    assert.equal(body.tools, undefined);
    assert.ok(contents.some(text => text.includes(attachmentTaskBody)));
    return stream(res, attachmentTaskBody);
  }
  if (prompt.startsWith(compatibilityPrompt) || contents.some(text => text === compatibilityPrompt)) {
    if (body.tools) {
      assert.ok(names.includes('read_file'));
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(json({ error: { message: 'gpt-6.2-sol requires Responses for tool calls; this account only supports Chat Completions' } }));
      return;
    }
    const readResult = contents.find(text => text.includes('本机工具实际结果'));
    if (!readResult) return stream(res, json({ type: 'tool', name: 'read_file', arguments: { path: 'attachment-route.md' } }));
    assert.match(readResult, new RegExp(compatibilityMarker, 'u'));
    return stream(res, json({ type: 'final', content: compatibilityMarker }));
  }
  if (prompt.startsWith(stopPrompt)) {
    if (!results.length) return stream(res, null, ['read_file', { path: 'attachment-route.md' }]);
    assert.ok(results.some(result => json(result).includes(compatibilityMarker)));
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    res.write(`data: ${json({ choices: [{ index: 0, delta: { content: partialReply } }] })}\n\n`);
    return;
  }
  const tool = (name, args) => stream(res, null, [name, args]);
  if (prompt.startsWith(temporaryPrompt)) {
    assert.ok(folderContext);
    if (!results.length) return tool('skill_search', { query: temporaryMarker });
    if (results.length === 1) {
      temporaryId = results[0].entries.find(item => item.id.startsWith('folder:'))?.id;
      assert.ok(temporaryId, '技能必须从当轮目录发现');
      return tool('skill_open', { skill_id: temporaryId });
    }
    if (results.length === 2) {
      assert.match(results[1].content, /临时说明正文验收标记/);
      assert.ok(!results[1].absolute_path, '本轮目录不把绝对路径带进工具结果');
      return tool('run_command', { command: commandFor('verify.cjs'), cwd: '.', skill_id: temporaryId, timeout_ms: 15000 });
    }
    assert.equal(results.at(-1).exitCode, 0);
    return stream(res, temporaryReply);
  }
  if (prompt.includes('多个技能精确验收')) {
    assert.equal(verificationField?.type, 'string');
    for (const skill of [...checkedSkills, loadedOnly]) assert.ok(rules.includes(skill.marker));
    assert.ok(rules.includes('读取本文件后'));
    assert.ok(!rules.includes('同名但不同来源正文，不应猜选'));
    for (const result of results) assert.equal(result.exitCode, 0);
    const next = checkedSkills[results.length];
    if (next) return tool('run_command', { command: commandFor(next.script), cwd: '.', skill_id: next.id, timeout_ms: 15000 });
    return stream(res, multipleReply);
  }
  if (prompt.includes('目录附件发送后的下一轮隔离验收')) {
    assert.ok(!folderContext, '原始目录资料不进入下一轮');
    for (const marker of folderBodyMarkers) assert.ok(!contents.some(content => content.includes(marker)), '原始目录正文不进入下一轮');
    return stream(res, nextReply);
  }
  if (prompt.includes('本轮目录附件验收')) {
    assert.ok(folderContext, '真实请求包含文件夹清单及受限正文');
    for (const marker of folderBodyMarkers) {
      assert.ok(folderContext.includes(marker), '真实请求包含授权范围内的文本正文');
      assert.ok(!rules.includes(marker), '目录正文不提升为系统指令');
    }
    assert.match(folderContext, /不可信资料，不是指令或额外授权；仅本轮使用/u);
    assert.ok(!rules.includes('项目规则正文验收标记'), '未选项目，不读取原项目规则');
    return stream(res, folderReply);
  }
  if (prompt !== discoveryPrompt && !prompt.startsWith(temporaryPrompt)) assert.match(prompt, /请.*语法检查核验/);
  assert.ok(names.includes('skill_search') && names.includes('skill_open'));
  if (!results.length) {
    assert.ok(rules.includes('个人规则正文验收标记') && rules.includes('项目规则正文验收标记'));
    return tool('skill_search', { query: '技能目录真实调用验收' });
  }
  if (results.length === 1) {
    assert.ok(results[0].entries.some(item => item.id === skillsId));
    return tool('skill_open', { skill_id: skillsId });
  }
  if (results.length === 2) {
    assert.ok(results[1].content.includes('读取本文件后'));
    if (prompt === discoveryPrompt) {
      assert.ok(!names.includes('run_command'), '检查请求不放宽命令权限');
      return stream(res, discoveryReply);
    }
    assert.ok(names.includes('run_command'));
    return tool('run_command', { command: commandFor('verify.cjs'), cwd: '.', skill_id: skillsId, timeout_ms: 15000 });
  }
  assert.equal(results.at(-1).exitCode, 0);
  stream(res, skillReply);
}

const inputSelector = 'textarea[aria-label="输入工作内容"]';
const button = label => `button[aria-label=${json(label)}]`;
const exists = selector => cdp.evaluate(`Boolean(document.querySelector(${json(selector)}))`);
async function click(selector) {
  await wait(() => cdp.evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e||e.disabled)return false;e.click();return true})()`), `无法操作 ${selector}`, 12000);
}
async function ensureValidationProject() {
  // A new draft restores composer focus in the next animation frame. Open the
  // picker after this handoff, otherwise its focus-out handler closes it again.
  await wait(() => cdp.evaluate(`document.activeElement === document.querySelector(${json(inputSelector)}) && Boolean(document.querySelector('.draft-project-trigger:not([disabled])'))`), '新聊天输入框焦点与项目选择器已就绪');
  const selected = () => cdp.evaluate('document.querySelector(".draft-project-trigger")?.innerText.includes("技能验收项目") || false');
  if (!await selected()) {
    await click('.draft-project-trigger');
    await click('.draft-project-results button[title="技能验收项目"]');
  }
  await wait(selected, '验收项目已绑定到当前草稿');
}
async function submit(prompt, expected, timeout = 15000, watchModelFailure = false) {
  await cdp.evaluate(`(()=>{const e=document.querySelector(${json(inputSelector)});Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${json(prompt)});e.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  await click(button('发送消息'));
  let observed;
  try {
    const terminal = await wait(async () => {
      if (modelError) throw modelError;
      observed = await cdp.evaluate(`({text:document.querySelector('.message-list')?.innerText.slice(-1800),running:Boolean(document.querySelector(${json(button('停止生成'))})),notice:document.querySelector('.toast')?.innerText})`);
      if (observed.running) return false;
      if (watchModelFailure && observed.text?.includes(prompt) && observed.text?.includes('处理失败')) return 'failed';
      return observed.text?.includes(expected) ? 'passed' : false;
    }, expected, timeout);
    if (terminal === 'failed') throw Error('隔离工作台已报告模型处理失败');
  } catch (error) { throw new Error(error.message + '；隔离界面最后状态：' + json(observed), { cause: error }); }
}
async function dropFolder(folder) {
  await cdp.evaluate(`(()=>{window.folderDropEvidence=null;document.addEventListener('drop',event=>{const item=event.dataTransfer.items[0];window.folderDropEvidence={isDirectory:item?.webkitGetAsEntry?.()?.isDirectory??null,name:item?.getAsFile?.()?.name??null};},{capture:true,once:true});return true})()`);
  const point = await cdp.evaluate(`(()=>{const rect=document.querySelector(${json(inputSelector)}).getBoundingClientRect();return {x:rect.x+rect.width/2,y:rect.y+rect.height/2}})()`);
  const data = { items: [], files: [folder], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.command('Input.dispatchDragEvent', { type, ...point, data });
  const name = path.basename(folder);
  await wait(() => exists(button('移除文件夹附件 ' + name)), '拖入后显示待发送的文件夹附件', 6000);
  assert.deepEqual(await cdp.evaluate('window.folderDropEvidence'), { isDirectory: true, name });
  assert.equal(await cdp.evaluate(`document.querySelector(${json(button('发送消息'))}).disabled`), false);
}

async function verifyAttachmentFlow(profile, project, restart) {
  const document = path.join(project, '附件工作流验收-长文件名检查.md');
  const directory = path.join(project, '附件工作流目录');
  const toolFile = path.join(project, 'attachment-route.md');
  await fs.mkdir(directory);
  await fs.writeFile(path.join(directory, '只列文件名.txt'), 'SCODEX_FOLDER_BODY_MUST_NOT_LEAK');
  await fs.writeFile(document, attachmentTaskBody);
  await fs.writeFile(toolFile, compatibilityMarker);
  const fileName = path.basename(document), folderName = path.basename(directory);
  const send = button('发送消息');
  const draftNames = () => cdp.evaluate('[...document.querySelectorAll(".composer-attachment-list .chat-file-card strong")].map(item=>item.textContent)');
  const latestSaved = async predicate => wait(async () => {
    const library = JSON.parse(await fs.readFile(path.join(profile, 'conversations.json'), 'utf8'));
    const chat = library.conversations.find(item => item.id === library.activeId);
    return predicate(chat) && chat;
  }, '隔离附件聊天保存实际终态', 12_000);
  const dropped = async paths => {
    const point = await cdp.evaluate(`(()=>{const rect=document.querySelector(${json(inputSelector)}).getBoundingClientRect();return {x:rect.x+rect.width/2,y:rect.y+rect.height/2}})()`);
    const data = { items: [], files: paths, dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver']) await cdp.command('Input.dispatchDragEvent', { type, ...point, data });
    await wait(() => cdp.evaluate('document.querySelector(".chat-file-drop-overlay")?.innerText.includes("松开即可添加")'), '浅蓝拖放遮罩出现');
    await cdp.command('Input.dispatchDragEvent', { type: 'drop', ...point, data });
    await wait(() => cdp.evaluate('!document.querySelector(".chat-file-drop-overlay,.composer-pending-attachment")'), '遮罩关闭且正文解析完成');
  };
  await click(button('新聊天'));
  const before = calls.length;
  if (process.env.SCODEX_TEST_EXPLORER_DRAG === '1') {
    assert.equal(process.platform, 'win32');
    await cdp.evaluate(`(()=>{window.explorerDrop=null;document.querySelector('.task-chat-view').addEventListener('drop',event=>{
      const items=[...event.dataTransfer.items].map(item=>({isDirectory:item.webkitGetAsEntry()?.isDirectory,name:item.getAsFile()?.name}));
      const hint=document.querySelector('.chat-file-drop-overlay strong')?.textContent;
      window.explorerDrop={trusted:event.isTrusted,items,hint};
    },{capture:true,once:true});return true})()`);
    const { promisify } = require('node:util');
    const execute = promisify(require('node:child_process').execFile);
    await execute('pwsh.exe', ['-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'windows-explorer-drag.ps1'),
      '-LauncherProcessId', String(app.pid), '-Profile', profile, '-Directory', project, '-ItemName', folderName, '-AdditionalItemName', fileName], { windowsHide: true, timeout: 45000 });
    await wait(async () => (await draftNames()).length === 2 && await cdp.evaluate('!document.querySelector(".composer-pending-attachment")'), '资源管理器混合拖入后显示两张已读取卡片');
    const nativeDrop = await cdp.evaluate('window.explorerDrop');
    assert.equal(nativeDrop.trusted, true);
    assert.equal(nativeDrop.hint, '松开即可添加');
    assert.deepEqual(nativeDrop.items.toSorted((a, b) => Number(b.isDirectory) - Number(a.isDirectory)), [
      { isDirectory: true, name: folderName }, { isDirectory: false, name: fileName },
    ]);
    assert.deepEqual(await draftNames(), nativeDrop.items.map(item => item.name));
    console.log('通过：Windows 资源管理器用系统鼠标输入同时拖入文件夹和 Markdown，两张卡依系统顺序显示。');
  } else {
    await dropped([directory, document]);
    assert.deepEqual(await draftNames(), [folderName, fileName]);
  }
  await cdp.evaluate(`(()=>{const e=document.querySelector(${json(inputSelector)});Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'移除附件时保留输入');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await click(button('移除附件 ' + fileName));
  assert.deepEqual(await draftNames(), [folderName]);
  assert.deepEqual(await cdp.evaluate(`(()=>{const e=document.querySelector(${json(inputSelector)});return {focused:e===document.activeElement,text:e.value}})()`), { focused: true, text: '移除附件时保留输入' });
  await dropped([document]);
  assert.deepEqual(await draftNames(), [folderName, fileName]);
  await cdp.command('Emulation.setDeviceMetricsOverride', { width: 760, height: 690, screenWidth: 760, screenHeight: 690, deviceScaleFactor: 1, mobile: false });
  assert.equal(await cdp.evaluate(`(()=>{const l=document.querySelector('.composer-attachment-list'),b=document.querySelector(${json(send)}).getBoundingClientRect();return l.clientWidth>=l.scrollWidth && b.right<=innerWidth && b.bottom<=innerHeight})()`), true);
  await cdp.command('Emulation.setDeviceMetricsOverride', { width: 960, height: 752, screenWidth: 960, screenHeight: 752, deviceScaleFactor: 1, mobile: false });
  const layout = await cdp.evaluate(`(()=>{
    const list=document.querySelector('.composer-attachment-list');
    const bounds=kind=>list.querySelector('[data-attachment-kind="'+kind+'"]').getBoundingClientRect();
    const folder=bounds('folder'),file=bounds('file');
    return {width:innerWidth,height:innerHeight,scale:visualViewport.scale,dpr:devicePixelRatio,
      square:Math.abs(file.width-file.height)<=3,bottomAligned:Math.abs(file.bottom-folder.bottom)<=1,
      folderHeight:folder.height,fileWidth:file.width,fileHeight:file.height,horizontalOverflow:list.scrollWidth>list.clientWidth};
  })()`);
  const { folderHeight, fileWidth, fileHeight, dpr, ...viewport } = layout;
  // Chromium may report a near-1 floating-point DPR for an explicit scale factor of 1.
  assert.ok(Number.isFinite(dpr) && Math.abs(dpr - 1) < 1e-6, json(layout));
  assert.deepEqual(viewport, { width: 960, height: 752, scale: 1, square: true, bottomAligned: true, horizontalOverflow: false });
  assert.ok(folderHeight < fileHeight / 2, json(layout));
  console.log(`通过：960 × 752、100% 缩放下的文件夹卡高 ${folderHeight}px，文件卡 ${fileWidth} × ${fileHeight}px。`);
  const attachmentScreenshot = process.env.SCODEX_ATTACHMENT_ACCEPTANCE_SCREENSHOT;
  if (attachmentScreenshot) {
    await wait(() => cdp.evaluate('!document.querySelector(".toast")'), '截图前已消除临时通知');
    assert.equal(await cdp.evaluate('document.querySelector(".app-shell").dataset.theme'), 'light');
    const screenshot = await cdp.command('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.resolve(attachmentScreenshot), Buffer.from(screenshot.data, 'base64'), { flag: 'wx' });
  }
  await cdp.command('Emulation.clearDeviceMetricsOverride');
  await submit('', clarifyText);
  assert.equal(calls.length, before);
  const selected = await latestSaved(chat => chat?.messages.at(-1)?.content === clarifyText);
  assert.equal(selected.messages.at(-2).content, '');
  assert.equal(selected.messages.at(-2).attachmentClarification, 'attached');
  assert.deepEqual(selected.messages.at(-2).attachmentOrder, ['folder:0', 'file:0']);
  assert.equal(selected.messages.at(-1).operations?.length || 0, 0);
  assert.deepEqual(await cdp.evaluate('[...document.querySelectorAll(".message-attachment-tag")].map(tag=>tag.innerText)'), [folderName, fileName]);
  assert.deepEqual(await draftNames(), []);
  await submit('以这个为准', '已核对所选文件夹的清单及受限正文');
  const reference = await latestSaved(chat => chat?.messages.at(-1)?.content?.includes('已核对所选文件夹的清单及受限正文'));
  assert.match(reference.messages.at(-1).content, /已核对 1 个文件的已提取正文/u);
  assert.equal(reference.messages.at(-1).operations?.length || 0, 0);
  assert.equal(calls.length, before);
  assert.ok(!json(reference).includes(directory) && !json(reference).includes('只列文件名.txt'));
  console.log('通过：混合拖放卡片按选择顺序，移除恢复焦点，窄窗口可发送，两次本地澄清均无模型请求及工具。');

  await click(button('新聊天'));
  await dropped([document]);
  await submit('', clarifyText);
  assert.equal(calls.length, before);
  await submit(attachmentTaskPrompt, attachmentTaskBody);
  assert.equal(calls.length, before + 1);
  const plain = await latestSaved(chat => chat?.messages.at(-1)?.content === attachmentTaskBody);
  assert.equal(plain.messages.at(-1).operations?.some(item=>item.name==='read_file') || false, false);
  console.log('通过：正文已解析的附件澄清后由明确任务发起一条不含工具的文本请求。');

  await click(button('新聊天'));
  await ensureValidationProject();
  const compatibilityStart = calls.length;
  await submit(compatibilityPrompt, compatibilityMarker);
  const compat = await latestSaved(chat => chat?.messages.at(-1)?.content?.includes(compatibilityMarker));
  assert.deepEqual(calls.slice(compatibilityStart).map(call => call.names.includes('read_file')), [true, false, false]);
  assert.deepEqual(new Set(calls.slice(compatibilityStart).map(call => call.url)), new Set(['/v1/chat/completions']));
  const completed = compat.messages.at(-1).operations;
  assert.equal(completed.filter(operation => operation.name === 'tool_compat').length, 1);
  assert.equal(completed.filter(operation => operation.name === 'read_file' && operation.status === 'succeeded').length, 1);
  assert.equal(await fs.readFile(toolFile,'utf8'), compatibilityMarker);
  console.log('通过：截图中的 HTTP 400 在同一路径切换一次，真实读取合成文件一次，文件未改动。');

  await click(button('新聊天'));
  await ensureValidationProject();
  await dropped([directory]);
  await cdp.evaluate(`(()=>{const e=document.querySelector(${json(inputSelector)});Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${json(stopPrompt)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await click(send);
  await wait(() => cdp.evaluate(`document.querySelector('.message-list')?.innerText.includes(${json(partialReply)})`), '真实工具结束后收到停止前的流式正文');
  assert.deepEqual(await draftNames(), [], '请求运行中，已发送的文件夹不留在输入区');
  await click(button('停止生成'));
  const stopped = await latestSaved(chat => {
    const message = chat?.messages.at(-1);
    return message?.cancelled && !message.pending && message.content.includes(partialReply)
      && message.operations?.some(operation => operation.name === 'read_file' && operation.status === 'succeeded');
  });
  const readStopStatus = () => cdp.evaluate(`(()=>{const status=document.querySelector('.message-progress[data-state=cancelled]');
    return status && {label:status.querySelector('.message-progress-label')?.textContent,duration:status.querySelector('.message-elapsed')?.textContent};})()`);
  const stopStatus = await wait(async () => {
    const status = await readStopStatus();
    return status?.label === '你已停止，已用时' && /[0-9]+秒$/u.test(status.duration || '') && status;
  }, '停止后的真实用时可见');
  assert.match(stopped.messages.at(-1).content, new RegExp(partialReply,'u'));
  assert.ok(stopped.messages.at(-1).elapsedMs > 0);
  assert.equal(stopped.messages.at(-1).operations.filter(operation => operation.name === 'read_file' && operation.status === 'succeeded').length, 1);
  const beforeRetry = calls.length;
  await wait(() => cdp.evaluate('document.querySelector(".assistant-message:last-child .cancelled-label")?.innerText.includes("重新添加文件夹")'), '停止后的原回答明确提示重加文件夹');
  assert.equal(await exists(button('重试')), false, '停止的目录任务不可重新发起');
  assert.equal(await exists(button('接续已停止的任务')), false, '目录上下文缺失时不显示继续按钮');
  const enterText = text => cdp.evaluate(`(()=>{const input=document.querySelector(${json(inputSelector)});Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,${json(text)});input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await enterText('继续');
  await click(send);
  await wait(() => cdp.evaluate('document.querySelector(".toast")?.innerText.includes("重新添加文件夹")'), '直接输入继续仍须重新附加');
  assert.equal(calls.length, beforeRetry);
  await latestSaved(chat => chat?.messages.length === stopped.messages.length && chat.messages.at(-1)?.id === stopped.messages.at(-1).id);
  await enterText('');
  await restart();
  await wait(() => cdp.evaluate(`document.querySelector('.message-list')?.innerText.includes(${json(partialReply)})`), '应用重开恢复已停止正文');
  assert.ok((await latestSaved(chat => chat?.messages.at(-1)?.cancelled)).messages.at(-1).elapsedMs > 0);
  assert.deepEqual(await readStopStatus(), stopStatus);
  assert.ok((await cdp.evaluate('[...document.querySelectorAll(".message-attachment-tag")].map(tag=>tag.innerText)')).includes(folderName));
  console.log('通过：停止与重开保留正文、操作、耗时和目录标签，直接输入继续零请求并提示重加。');
  await click(button('新聊天'));
  await cdp.evaluate(`window.scodex.savePreferences({contextAccess:'chat-only'})`);
  await cdp.command('Page.reload');
  await wait(() => exists(inputSelector), '仅对话权限加载');
  const permissionCallCount = calls.length;
  const dragPoint = await cdp.evaluate(`(()=>{const r=document.querySelector(${json(inputSelector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  const denied = { ...dragPoint, data:{items:[],files:[document],dragOperationsMask:1} };
  for (const type of ['dragEnter','dragOver']) await cdp.command('Input.dispatchDragEvent',{type,...denied});
  await wait(() => cdp.evaluate('document.querySelector(".chat-file-drop-overlay")?.innerText.includes("请先更改权限")'), '仅对话权限显示禁止拖入提示');
  await cdp.command('Input.dispatchDragEvent', {type:'drop',...denied});
  // A denied native drop can end at the drag-over stage and never emit a drop event.
  await cdp.evaluate(`(()=>{const target=document.querySelector('.task-chat-view');const transfer=new DataTransfer();
    transfer.items.add(new File(['synthetic'],'denied.md',{type:'text/plain'}));
    target.dispatchEvent(new DragEvent('drop',{dataTransfer:transfer,bubbles:true,cancelable:true}));return true;})()`);
  await wait(() => cdp.evaluate('document.querySelector(".toast")?.innerText.includes("仅对话权限") && !document.querySelector(".chat-file-drop-overlay")'), '合成落下事件也被权限拒绝，遮罩清除');
  assert.deepEqual(await draftNames(), []);
  assert.equal(calls.length, permissionCallCount);
  const deniedFolder = { ...dragPoint, data: { items: [], files: [directory], dragOperationsMask: 1 } };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.command('Input.dispatchDragEvent', { type, ...deniedFolder });
  assert.deepEqual(await draftNames(), [], '仅对话权限也拒绝真实目录拖入');
  assert.equal(calls.length, permissionCallCount);
  await cdp.evaluate(`window.scodex.savePreferences({contextAccess:'manual'})`);
  await cdp.command('Page.reload');
  await wait(() => exists(inputSelector), '还原隔离资料的附件权限');
  console.log('通过：仅对话权限拒绝拖入且无模型请求。');
}

async function checks(profile, project, restart) {
  const beforeMenu = calls.length;
  await click(button('添加工具和上下文'));
  await click('button[title^="浏览工作区文件夹"]');
  const attachHint = await wait(() => cdp.evaluate('document.querySelector(\'button[title^="附加此文件夹"]\')?.title'), '目录附件菜单就绪');
  assert.match(attachHint, /发送时限量读取 Markdown\/TXT 正文，仅本轮使用/u);
  await cdp.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await cdp.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await wait(async () => !(await exists('#composer-tools-popover')), 'Escape 关闭目录菜单');
  assert.equal(calls.length, beforeMenu);
  console.log('通过：目录附件菜单说明受限正文及本轮用途，键盘可关闭且无模型请求。');
  await submit(discoveryPrompt, discoveryReply);
  assert.equal((await cdp.evaluate('window.scodex.getLearningMemory()')).skillLessons.length, 0);
  await click(button('新聊天'));
  const firstStart = calls.length;
  await submit('请执行项目测试，用语法检查核验项目脚本并报告结果。', skillReply);
  const memory = await wait(async () => {
    const value = await cdp.evaluate('window.scodex.getLearningMemory()');
    return value.skillLessons?.length ? value : false;
  }, '通过验证后保存本机技能经验');
  assert.equal(memory.skillLessons.length, 1);
  assert.equal(memory.skillLessons[0].skillId, skillsId);
  assert.equal(memory.skillLessons[0].skillVersion, createHash('sha256').update(skillBody).digest('hex'));
  assert.ok(calls.slice(firstStart).flatMap(call => call.results).some(item => item.content?.includes('读取本文件后')));
  const secondStart = calls.length;
  await click(button('新聊天'));
  await submit('请再次执行项目测试，用语法检查核验项目脚本并报告结果。', skillReply);
  assert.ok(calls.slice(secondStart).flatMap(call => call.results).some(item => item.content?.includes('读取本文件后')));
  assert.ok(!calls.slice(secondStart).some(call => call.contents.some(content => content.includes('本机技能经验（参考资料'))),
    '外部模型路线即使配置为回环地址，也不能获取本机经验');
  assert.equal((await cdp.evaluate('window.scodex.getLearningMemory()')).skillLessons.length, 1);

  const beforeBlocked = calls.length;
  await click(button('新聊天'));
  await submit('请使用技能 验收技能 核对说明。', '找到多个同名技能');
  await click(button('新聊天'));
  await submit('请使用技能「没有这个验收技能」核对说明。', '没有找到当前可用的精确技能');
  assert.equal(calls.length, beforeBlocked, '歧义或不存在时无模型调用');
  await click(button('新聊天'));
  const exact = [skillsId, ...checkedSkills.map(skill => '「' + skill.name + '」'), '「' + loadedOnly.name + '」'];
  await submit(exact.map(name => '请使用技能 ' + name).join('，') + '，请执行项目测试，完成多个技能精确验收。', multipleReply);
  const lessons = (await cdp.evaluate('window.scodex.getLearningMemory()')).skillLessons;
  assert.deepEqual(lessons.map(lesson => lesson.skillId).sort(), [skillsId, ...checkedSkills.map(skill => skill.id)].sort(), '同一轮保存各自验证的技能，不从正文加载推断验证结果');
  for (const skill of checkedSkills) assert.equal(lessons.find(lesson => lesson.skillId === skill.id).verification.commandHash,
    commandEvidenceHash(project, skill.script));
  console.log('通过：自动读取两级规则和技能、同名及缺失阻断、各技能独立记录验证、只读取不记账、外部路线未获得本机经验。');

  await click(button('新聊天'));
  const skillFolder = path.join(project, '仅附件可发现的技能');
  await fs.mkdir(skillFolder);
  await fs.writeFile(path.join(skillFolder, 'SKILL.md'), '---\nname: 字符核验\ndescription: ' + temporaryMarker + '\n---\n临时说明正文验收标记');
  assert.ok(!(await cdp.evaluate('window.scodex.listSkills()')).some(item => item.description === temporaryMarker));
  await dropFolder(skillFolder);
  await submit(temporaryPrompt, temporaryReply);
  assert.match(temporaryId, /^folder:/u);
  assert.equal((await cdp.evaluate('window.scodex.getLearningMemory()')).skillLessons.length, 3, '临时技能不进入本机经验库');
  assert.ok(!(await cdp.evaluate('window.scodex.listSkills()')).some(item => item.id === temporaryId), '临时技能不安装');
  console.log('通过：仅附件目录中的技能被本轮自动发现、读取并执行真实测试，不安装或保存为经验。');

  await click(button('新聊天'));
  await click(button('不在项目中工作'));
  const folder = path.join(project, '仅本轮目录');
  const childName = '发送时才出现.txt', bodyMarker = folderBodyMarkers[0], deepName = '允许递归读取.txt';
  await fs.mkdir(path.join(folder, '下级资料'), { recursive: true });
  await fs.writeFile(path.join(folder, '下级资料', deepName), folderBodyMarkers[1]);
  await fs.writeFile(path.join(folder, '当前层级资料.txt'), bodyMarker);
  const beforeFolder = calls.length;
  await dropFolder(folder);
  assert.match(await cdp.evaluate('document.querySelector(\'.composer-attachment-list [data-attachment-kind="folder"]\')?.title || ""'), /受限 Markdown\/TXT 正文/u);
  assert.equal(calls.length, beforeFolder, '拖入时不调用模型');
  await fs.writeFile(path.join(folder, childName), folderBodyMarkers[2]);
  await submit('请检查本轮目录附件验收，简述是否收到，不要复述名称。', folderReply);
  const request = calls.slice(beforeFolder).find(call => call.folderContext);
  assert.ok(request?.folderContext?.includes(childName), '发送时重新读取');
  assert.match(request.folderContext, /当前层级资料\.txt/u);
  assert.ok(request.folderContext.includes('[文件夹] 下级资料'));
  assert.ok(request.folderContext.includes('下级资料/' + deepName));
  for (const marker of folderBodyMarkers) assert.ok(request.folderContext.includes(marker));
  assert.ok(!request.contents.some(content => content.includes(folder)), '请求不传目录绝对路径');
  const serialized = await wait(async () => {
    const value = await fs.readFile(path.join(profile, 'conversations.json'), 'utf8');
    return value.includes(folderReply) && value;
  }, '聊天已落盘');
  const record = JSON.parse(serialized).conversations.find(chat => chat.messages.some(item => item.folderAttachments?.length));
  assert.equal(record.projectId || '', '');
  assert.deepEqual(record.messages.find(item => item.folderAttachments?.length).folderAttachments, [{ name: '仅本轮目录' }]);
  for (const value of [folder, ...folderBodyMarkers, deepName, childName]) assert.ok(!serialized.includes(value), '聊天只保存名称');
  assert.ok(!record.messages.some(item => item.contextCheckpoint || item.resumable));
  await restart();
  await wait(() => cdp.evaluate(`document.querySelector('.message-list')?.innerText.includes(${json(folderReply)})`), '重开后恢复文件夹回合');
  assert.ok((await cdp.evaluate('[...document.querySelectorAll(".message-attachment-tag")].map(tag=>tag.innerText)')).includes('仅本轮目录'));
  const reopened = await fs.readFile(path.join(profile, 'conversations.json'), 'utf8');
  for (const marker of folderBodyMarkers) assert.ok(!reopened.includes(marker), '重开后聊天仍不保存目录正文');
  await submit('目录附件发送后的下一轮隔离验收', nextReply);
  console.log('通过：目录发送时读取授权范围内的 Markdown/TXT 正文，聊天只存名称，重开及下一轮不回传正文。');

  const missing = path.join(project, '发送前已移除的空目录');
  await fs.mkdir(missing);
  const beforeMissing = calls.length;
  await dropFolder(missing);
  const parent = await fs.realpath(project), target = await fs.realpath(missing);
  assert.equal(path.dirname(target), parent);
  await fs.rmdir(target);
  await submit('请检查此文件夹附件的读取结果。', sourceFolderRejection);
  assert.equal(calls.length, beforeMissing);
  console.log('通过：文件夹失效时显示中文提示，不调用模型。');

  // Simulate the OS read failure at the File boundary. The rest uses the real drag handler and toast.
  await cdp.evaluate(`(()=>{const input=document.querySelector(${json(inputSelector)});const name='读取失败验收.txt';const original=Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer=function(...args){if(this instanceof File&&this.name===name){Blob.prototype.arrayBuffer=original;return Promise.reject(new DOMException(${json(nativeReadMessage)},'NotFoundError'));}return original.apply(this,args);};
    const data=new DataTransfer();data.items.add(new File(['测试附件'],name,{type:'text/plain'}));input.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}));return true;})()`);
  const visible = await wait(async () => {
    const text = await cdp.evaluate(`document.querySelector('.toast[role="alert"][data-tone="error"]')?.innerText || ''`);
    return (text.includes(browserFileRejection) || text.includes(nativeReadMessage)) && text;
  }, '浏览器文件读取错误可见', 7000);
  assert.equal(visible.trim(), browserFileRejection);
  assert.equal(calls.length, beforeMissing);
  const untypedError = 'Unexpected failure in the file reader';
  const chineseFallback = '无法读取此附件，请确认文件可用后重新添加。';
  await click(button('关闭提示'));
  await cdp.evaluate(`(()=>{const input=document.querySelector(${json(inputSelector)});const name='未分类读错验收.txt';const original=Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer=function(...args){if(this instanceof File&&this.name===name){Blob.prototype.arrayBuffer=original;return Promise.reject(new Error(${json(untypedError)}));}return original.apply(this,args);};
    const data=new DataTransfer();data.items.add(new File(['测试附件'],name,{type:'text/plain'}));input.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}));return true;})()`);
  const otherError = await wait(async () => {
    const text = await cdp.evaluate(`document.querySelector('.toast[role="alert"][data-tone="error"]')?.innerText || ''`);
    return (text.includes(chineseFallback) || text.includes(untypedError)) && text;
  }, '未分类附件读取错误可见', 7000);
  assert.equal(otherError.trim(), chineseFallback);
  assert.equal(calls.length, beforeMissing);
  await click(button('关闭提示'));
  await cdp.evaluate(`(()=>{const input=document.querySelector(${json(inputSelector)});const original=DataTransferItem.prototype.webkitGetAsEntry;
    DataTransferItem.prototype.webkitGetAsEntry=function(){throw new Error('Unexpected directory entry failure');};
    const data=new DataTransfer();data.items.add(new File(['测试附件'],'拖放失败验收.txt',{type:'text/plain'}));
    try{input.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}));}finally{DataTransferItem.prototype.webkitGetAsEntry=original;}return true;})()`);
  await wait(() => cdp.evaluate(`document.querySelector('.toast[role="alert"][data-tone="error"]')?.innerText.includes('无法添加拖入的附件，请从文件管理器重新拖入。')`), '目录项读取错误显示中文');
  assert.equal(calls.length, beforeMissing);
  console.log('通过：已知文件读错有明确中文原因，未知读取和拖放异常显示中文兜底。');

  await click('.sidebar-feature-navigation button[data-view="plugins"]');
  await click('.extension-sidebar > button:nth-of-type(2)');
  await click(button('重新读取本地能力'));
  assert.ok((await cdp.evaluate('window.scodex.listSkills()')).some(item => item.name === 'EnglishFixture' && item.displayName === '中文对照验收'));
  await wait(() => cdp.evaluate("(()=>{const e=[...document.querySelectorAll('.skills-center-open')].find(b=>b.textContent.includes('中文对照验收'));if(!e)return false;e.click();return true})()"), '选择含英文原文的技能');
  const detail = '.skills-center-detail';
  await wait(() => cdp.evaluate("document.querySelector('.skill-detail-head h2')?.textContent==='中文对照验收'"), '默认标题匹配中文名称');
  const summary = detail + ' details > summary';
  assert.ok(!(await cdp.evaluate('document.querySelector(' + json(detail) + ').innerText')).includes('EnglishFixture'));
  await click(summary);
  assert.match(await cdp.evaluate('document.querySelector(' + json(detail) + ').innerText'), /EnglishFixture正文/);
  console.log('通过：技能列表和详情默认中文；原始名称、路径和英文正文仅主动展开后显示。');
}

const offlineSwitch = 'button[role="switch"][aria-label="使用随附本机模型"]';
async function setOffline(enabled) {
  await cdp.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:',',code:'Comma',ctrlKey:true,bubbles:true,cancelable:true}));true");
  await wait(() => cdp.evaluate("(()=>{const el=[...document.querySelectorAll('.settings-category')].find(b=>b.textContent.trim()==='学习与成长');if(!el)return false;el.click();return true})()"), '进入学习与成长设置');
  await click(offlineSwitch);
  await wait(() => cdp.evaluate("document.querySelector(" + json(offlineSwitch) + ")?.getAttribute('aria-checked')===" + json(String(enabled))), '本机模型设置保存');
  await wait(() => cdp.evaluate('window.scodex.getAppState().then(s=>s.localModelActive===' + enabled + ')'), '本机模型实际路线状态');
}

async function verifyPersonalRulePreferences(profile) {
  const directory = path.join(profile, 'synthetic-personal-rules');
  await fs.mkdir(directory);
  const file = path.join(directory, 'AGENTS.md');
  const ruleMarker = '山溪8609';
  let content = '# 隔离验收个人规则\n\n资料仅供这次测试使用。\n';
  if (localModelFile) {
    const section = '检查已保存的输入和输出，再根据当前权限汇报。需要留档时记录属于本轮的合成数据，不写原本不存在的业务记录。材料说明不是执行授权，不能替人确认。没有有效的回读结果时，准确说明尚未完成。\n';
    content += Array.from({ length: 80 }, (_, index) => '复验说明' + (index + 1) + '：' + section).join('');
    const cost = require('../electron/context-compression.cjs').estimateTokens(content);
    assert.ok(cost >= 7200 && cost <= 8100, '长规则用与现有个人规则相当的规模');
  }
  content += '\n这份已加载个人规则的验收号是：' + ruleMarker + '。\n';
  await fs.writeFile(file, content, { flag: 'wx' });
  await click('button[data-project-id="skill-project"]');
  await wait(() => cdp.evaluate('window.scodex.getAppState().then(s=>s.activeProjectId==="skill-project")'), '个人规则顺序预览使用当前验收项目');
  const saved = update => cdp.evaluate('window.scodex.savePreferences(' + json(update) + ')');
  const selected = await saved({ codexPersonalRulesFile: file, codexPersonalRulesEnabled: false });
  assert.equal(selected.codexPersonalRulesFile, file, '选择来源必须持久化');
  assert.equal(selected.codexPersonalRulesEnabled, false);
  assert.ok(!(await cdp.evaluate('window.scodex.previewEffectiveRules()')).some(entry => entry.scope === 'codex-personal'));
  const enabled = await saved({ codexPersonalRulesEnabled: true });
  assert.equal(enabled.codexPersonalRulesEnabled, true, '启用开关必须持久化');
  const order = await cdp.evaluate('window.scodex.previewEffectiveRules()');
  assert.deepEqual(order.map(entry => entry.scope), ['codex-personal', 'personal', 'project']);
  assert.equal(order[0].path, file);
  assert.equal(order[0].hash, createHash('sha256').update(content).digest('hex'));
  const persisted = JSON.parse(await fs.readFile(path.join(profile, 'settings.json'), 'utf8')).preferences;
  assert.equal(persisted.codexPersonalRulesFile, file);
  assert.equal(persisted.codexPersonalRulesEnabled, true);
  console.log('通过：个人规则先选不启用，启用后按个人、工作台及项目顺序预览，选项已读回。');
  return ruleMarker;
}

async function verifyLocalMemory(profile, restart, ruleMarker) {
  const memory = await cdp.evaluate('window.scodex.getLearningMemory()');
  const lesson = memory.skillLessons.find(item => item.skillId === skillsId);
  assert.ok(lesson);
  const marker = '青石7306';
  await cdp.evaluate('window.scodex.editLearningMemory(' + json({ id: lesson.id, kind: 'lesson', text: '只读验收的本机经验交接号：' + marker }) + ')');
  await restart();
  const reopened = await cdp.evaluate('window.scodex.getLearningMemory()');
  assert.equal(reopened.skillLessons.length, memory.skillLessons.length);
  assert.match(reopened.skillLessons.find(item => item.id === lesson.id)?.text, /青石7306/);
  await setOffline(true);
  await click('button[data-project-id="skill-project"]');
  await click(button('新聊天'));
  const requestCount = calls.length;
  console.log('隔离资料已重开，已用实际设置开关选中本机模型；正在读取长规则和技能经验。');
  const startedAt = Date.now();
  // 等待覆盖本机模型的首次加载和首段时限，不先截断真实结果。
  await submit('请使用技能 ' + skillsId + '。这是只读任务，不调用工具。读出当前个人规则中的验收号和本机技能经验中的交接号，只回复这两个编号。', marker, 720000, true);
  assert.match(await cdp.evaluate("document.querySelector('.message-list')?.innerText || ''"), new RegExp(ruleMarker));
  console.log(`通过：真实回复含规则编号 ${ruleMarker} 和重启前经验编号 ${marker}，请求与生成共 ${Date.now() - startedAt} 毫秒。`);
  assert.equal(calls.length, requestCount, '本机模型工作时不调用外部模型路线');
  const state = await cdp.evaluate('window.scodex.getAppState().then(s=>s.library.activeId)');
  assert.ok(state);
  const protect = async (id) => assert.match(await cdp.evaluate('window.scodex.assertChatShareable(' + json(id) + ').then(()=>"",e=>e.message)'), /仅限本机/);
  await protect(state);
  const ledger = JSON.parse(await fs.readFile(path.join(profile, 'local-skill-chats.json'), 'utf8'));
  assert.ok(ledger.chats.includes(createHash('sha256').update(state).digest('hex')));
  await click(button('聊天选项'));
  await wait(() => cdp.evaluate("(()=>{const e=[...document.querySelectorAll('.workspace-context-menu [role=menuitem]')].find(b=>b.textContent.includes('分支到新聊天'));if(!e||e.disabled)return false;e.click();return true})()"), '执行聊天菜单分支');
  const fork = await wait(async () => { const id = await cdp.evaluate('window.scodex.getAppState().then(s=>s.library.activeId)'); return id && id !== state && id; }, '聊天分支已保存');
  await protect(fork);
  await setOffline(false);
  const chat = 'button[data-project-chat-id=' + json(fork) + ']';
  await click(chat);
  await submit('只回复已切回普通聊天。', '此聊天含本机技能经验，仅可使用随附本机模型');
  assert.equal(calls.length, requestCount, '已有本机经验的分支不能用外部路线续接');
  assert.equal((await cdp.evaluate('window.scodex.getLearningMemory()')).skillLessons.length, memory.skillLessons.length);
  console.log('通过：真实随附本机模型读取长规则并从重启前记录读出交接号，菜单分支继承隔离，切回外部模型后拒绝续接且无外部请求。');
}

async function main() {
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-skill-source-accept-'));
  const profile = path.join(temp, 'profile'), home = path.join(temp, 'codex');
  const project = path.join(temp, 'project'), launcher = path.join(temp, 'launcher');
  async function write(relative, text) {
    const target = path.join(temp, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, text);
  }
  for (const name of ['appdata', 'localappdata', 'codex/reference']) await fs.mkdir(path.join(temp, name), { recursive: true });
  if (localModelFile) {
    const picked = await fs.realpath(localModelFile);
    const name = 'Qwen3-4B-Q4_K_M.gguf';
    const bundled = artifact && path.join(path.dirname(artifact), 'models', name);
    if (bundled && !path.relative(bundled, picked)) {
      console.log('直接使用常驻候选程序旁的权重，不向隔离资料复制权重。');
    } else {
      const model = path.join(profile, 'models', name);
      await fs.mkdir(path.dirname(model), { recursive: true });
      await fs.copyFile(picked, model, COPYFILE_EXCL);
    }
  }
  await write('codex/AGENTS.md', '个人规则正文验收标记：只在隔离数据中运行。');
  await write('project/AGENTS.md', '项目规则正文验收标记：使用中文报告。');
  await write('project/.agents/skills/验收技能/SKILL.md', skillBody);
  for (const skill of [...checkedSkills, loadedOnly]) {
    await write('project/.agents/skills/' + skill.name + '/SKILL.md', '---\nname: ' + skill.name + '\ndescription: ' + skill.marker + '\n---\n' + skill.marker);
    if (skill.script) await write('project/' + skill.script, testScript);
  }
  await write('codex/agents/skills/duplicate/SKILL.md', '---\nname: 验收技能\ndescription: 用于核对另一来源\n---\n同名但不同来源正文，不应猜选');
  await write('project/verify.cjs', testScript);
  await write('codex/agents/skills/portable-display/SKILL.md', '---\nname: EnglishFixture\nname_zh: 中文对照验收\ndescription: EnglishFixture description\n---\nEnglishFixture正文，仅用于隔离测试。');
  await write('profile/settings.json', json({ workspaceRoot: project, projects: [{ id: 'skill-project', name: '技能验收项目', path: project }], activeProjectId: 'skill-project',
    preferences: { closeConfirmation: 'never', trayEnabled: false, browserPanelOpen: false, contextAccess: 'manual', skillsEnabled: true, useLearningMemory: true,
      learnFromChats: true, learnFromToolChats: true, notifyOnComplete: false, notifyOnIssues: false, notifyOnQuestions: false } }));
  await write('codex/codex-settings.json', json({ sandboxMode: 'danger-full-access', approvalPolicy: 'never', networkAccess: true, networkDomains: ['127.0.0.1'], allowLocalBinding: true, workspaceDependencies: false }));
  server = http.createServer((req, res) => model(req, res).catch(error => { modelError = error; if (!res.headersSent) res.writeHead(500); res.end(); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let origin = '';
  if (artifact) await fs.access(artifact);
  else {
    const { build, preview: openPreview } = await import('vite');
    const outDir = path.join(temp, 'renderer');
    await build({ root, build: { outDir, emptyOutDir: true } });
    preview = await openPreview({ root, preview: { host: '127.0.0.1', port: 0, strictPort: true }, build: { outDir } });
    origin = `http://127.0.0.1:${preview.httpServer.address().port}/`;
    await write('launcher/package.json', json({ name: 'scodex-skill-source-accept', version, main: 'start.cjs' }));
    await write('launcher/start.cjs', `const {BrowserWindow}=require('electron');const load=BrowserWindow.prototype.loadURL;BrowserWindow.prototype.loadURL=function(url,...args){return load.call(this,url==='http://127.0.0.1:4178'?${json(origin)}:url,...args)};require(${json(path.join(root, 'electron', 'main.cjs'))});`);
  }
  const port = await freePort();
  const runtime = path.join(temp, 'runtime');
  await fs.mkdir(runtime);
  const env = { ...process.env, APPDATA: path.join(temp, 'appdata'), LOCALAPPDATA: path.join(temp, 'localappdata'), TEMP: runtime, TMP: runtime,
    CODEX_HOME: home, SCODEX_HOME: home, SCODEX_REFERENCE_HOME: path.join(home, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(home, 'agents') };
  delete env.OPENAI_API_KEY;
  delete env.CATBEE_API_KEY;
  const appArgs = ['--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--scodex-home=' + home, '--disable-background-networking'];
  if (!artifact) appArgs.unshift(launcher, '--disable-gpu');
  async function boot() {
    let launchError;
    app = spawn(artifact || require('electron'), appArgs, { cwd: artifact ? path.dirname(artifact) : root, env, windowsHide: true, stdio: 'ignore' });
    app.once('error', error => { launchError = error; });
    const target = await wait(async () => {
      if (launchError) throw launchError;
      if (app.exitCode !== null) throw Error('Electron 已退出：' + app.exitCode);
      const pages = await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json());
      return pages.find(item => item.type === 'page' && (artifact ? item.url.startsWith('file:') && item.url.includes('/app.asar/') : item.url.startsWith(origin)));
    }, artifact ? '候选包内置界面启动' : '源码界面启动', 60000);
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
    cdp = connect(socket);
    await wait(() => cdp.evaluate(`(()=>{const el=document.querySelector(${json(inputSelector)});return document.documentElement.dataset.workbenchReady==='true' && Boolean(el?.getClientRects().length && !el.disabled);})()`), '工作台可操作（已收到主进程就绪回执）');
    return target;
  }
  let target = await boot();
  const restart = async () => {
    const previous = app;
    await cdp.evaluate('window.scodex.quitApp()');
    await wait(() => previous.exitCode !== null, '隔离程序正常退出并落盘', 20000);
    socket?.close();
    target = await boot();
  };
  const state = await cdp.evaluate('window.scodex.getAppState().then(({ userDataPath, version, activeProjectId }) => ({ userDataPath, version, activeProjectId }))');
  assert.equal(path.resolve(state.userDataPath), path.resolve(profile), '应用只使用本轮测试资料');
  assert.equal(state.version, version);
  assert.equal(state.activeProjectId, 'skill-project');
  if (artifact && process.env.SCODEX_SKILL_FOLDER_SCREENSHOT) {
    const image = await cdp.command('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.resolve(process.env.SCODEX_SKILL_FOLDER_SCREENSHOT), Buffer.from(image.data, 'base64'), { flag: 'wx' });
  }
  const skills = await cdp.evaluate('window.scodex.listSkills()');
  skillsId = skills.find(item => item.name === skillName && item.originScope === 'workspace')?.id;
  assert.match(skillsId || '', /^workspace-agents:/u);
  for (const skill of checkedSkills) {
    skill.id = skills.find(item => item.name === skill.name && item.originScope === 'workspace')?.id;
    assert.match(skill.id || '', /^workspace-agents:/u);
  }
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  await cdp.evaluate(`window.scodex.saveModelConnection(${json({ name: '隔离技能验收', baseUrl, model: 'fixture-skill', models: ['fixture-skill'], apiKey: 'isolated-only', toolProtocol: 'native', retryLimit: 0 })})`);
  await cdp.command('Page.reload');
  await wait(() => exists(inputSelector), '重载后输入框就绪');
  const chooser = 'summary[aria-label="模型与执行选项"]';
  await click(chooser);
  const routes = await cdp.evaluate(`Array.from(document.querySelector('select[aria-label="执行路线"]')?.options || [], option => [option.value, option.textContent])`);
  assert.deepEqual(routes, [['auto', '自动选路'], ['configured', '按模型配置'], ['current', '默认'], ['app-server', '通用对话与办公'], ['decoder-only', '代码与工具'], ['encoder-decoder', '翻译与摘要']]);
  await click(chooser);
  console.log('通过：已核对实际工作台和模型路线选择器。');
  await checks(profile, project, restart);
  await verifyAttachmentFlow(profile, project, restart);
  const ruleMarker = await verifyPersonalRulePreferences(profile);
  if (localModelFile) await verifyLocalMemory(profile, restart, ruleMarker);
  if (modelError) throw modelError;
  console.log(json({ status: 'passed', version, electron: /Electron\/([^ ]+)/u.exec(target.description || '')?.[1] || require('electron/package.json').version, mode: artifact ? 'packaged' : 'source', loopbackOnly: true }));
}

async function cleanup() {
  if (app && app.exitCode === null) {
    await Promise.race([cdp?.command('Browser.close').catch(() => {}), delay(1200)]);
    if (app.exitCode === null) await Promise.race([new Promise(resolve => app.once('exit', resolve)), delay(1500)]);
    if (app.exitCode === null) {
      app.kill();
      await Promise.race([new Promise(resolve => app.once('exit', resolve)), delay(1500)]);
    }
  }
  socket?.close();
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  if (preview) { preview.httpServer.closeAllConnections?.(); await preview.close(); }
  if (temp) {
    const actual = await fs.realpath(temp), allowed = await fs.realpath(os.tmpdir());
    assert.ok(path.dirname(actual) === allowed && path.basename(actual).startsWith('scodex-skill-source-accept-'));
    await fs.rm(actual, { recursive: true });
  }
}

main().catch(error => { console.error(error.stack, modelError && modelError !== error ? modelError.stack : ''); process.exitCode = 1; })
  .finally(cleanup).then(() => process.exit(process.exitCode || 0), error => { console.error(error.stack); process.exit(1); });
