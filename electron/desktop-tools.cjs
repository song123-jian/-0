const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { MAX_CHAT_IMAGE_BYTES, normalizeChatImages } = require('./chat-images.cjs');
const { startDesktopPowerShell } = require('./desktop-powershell.cjs');
const execFileAsync = promisify(execFile);

const str = description => ({ type: 'string', description });
const snapshot = { screenshot_id: str('本次任务最近截图返回的 screenshot_id；每次操作后使用新 ID') };
const point = { x: { type: 'integer', minimum: 0, description: '返回截图中的横坐标（不是桌面原始像素）' }, y: { type: 'integer', minimum: 0, description: '返回截图中的纵坐标' } };
const windowHandle = { window_handle: { type: 'integer', minimum: 1, description: 'desktop_list_windows 返回的目标窗口 handle' } };
const tool = (name, description, properties, required) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } });
const DEFINITIONS = [
  tool('desktop_list_windows', '列出正在运行的 Windows 应用窗口。未授权应用仅显示应用名和窗口标识；用返回的 handle 明确选择窗口。', {}, []),
  tool('desktop_inspect', '读取指定窗口的 UI Automation 控件树；仅检查明确要求的当前窗口时可省略目标。返回 snapshot_id 和控件引用，最多300项；没有坐标的控件仍可能支持语义操作。', { process_id: { type: 'integer', minimum: 1 }, ...windowHandle }, []),
  tool('desktop_element', '操作最近desktop_inspect返回的控件引用，支持点击、设置文字、焦点、选择、切换和展开收起。操作后返回新控件树，旧引用失效。', { snapshot_id: str('最近控件树的snapshot_id'), ref: str('控件ref'), operation: { type: 'string', enum: ['invoke','set_value','focus','select','toggle','expand','collapse'] }, text: str('set_value要设置的完整文字，最多4000字符') }, ['snapshot_id','ref','operation']),
  tool('desktop_screenshot', '截取所选窗口的画面，不切换前台。只有明确要求查看当前窗口时可省略窗口标识。返回图片和 screenshot_id。', { ...windowHandle }, []),
  tool('desktop_activate', '把指定目标窗口切到前台，成功后回读窗口截图。坐标、键盘等操作需要前台目标。', { ...windowHandle }, ['window_handle']),
  tool('desktop_click', '按最近目标窗口截图坐标点击。窗口或位置变化时须重新截图。', { ...snapshot, ...point, button: { type: 'string', enum: ['left', 'right', 'middle'] }, clicks: { type: 'integer', minimum: 1, maximum: 2 } }, ['screenshot_id', 'x', 'y']),
  tool('desktop_drag', '在最近目标窗口截图内从起点拖动到终点；操作后返回更新截图。', { ...snapshot, ...point, to_x: point.x, to_y: point.y }, ['screenshot_id', 'x', 'y', 'to_x', 'to_y']),
  tool('desktop_type', '向当前焦点输入 Unicode 文本，不改系统剪贴板。先用截图和点击确认焦点。文本最多4000字符。', { ...snapshot, text: str('要输入的原文') }, ['screenshot_id', 'text']),
  tool('desktop_key', '向当前目标窗口焦点发送按键，例如 CTRL+A、CTRL+S、ENTER、TAB、ESC。切换应用请用 desktop_activate。', { ...snapshot, key: str('组合键，以 + 分隔；最后一个是主键') }, ['screenshot_id', 'key']),
  tool('desktop_scroll', '在最近截图坐标处滚动，正数向上、负数向下，每格120单位，最多10格。返回新截图。', { ...snapshot, ...point, ticks: { type: 'integer', minimum: -10, maximum: 10 } }, ['screenshot_id', 'x', 'y', 'ticks']),
];
const KEYS = new Set(['ENTER', 'TAB', 'ESC', 'ESCAPE', 'SPACE', 'BACKSPACE', 'DELETE', 'INSERT', 'HOME', 'END', 'PAGEUP', 'PAGEDOWN', 'UP', 'DOWN', 'LEFT', 'RIGHT', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', ...Array.from({ length: 12 }, (_, i) => 'F' + (i + 1))]);
const MODIFIERS = new Set(['CTRL', 'ALT', 'SHIFT', 'WIN']);
const READ_ONLY_TOOLS = new Set(['desktop_list_windows', 'desktop_inspect', 'desktop_screenshot']);
const REQUEST_TAKEOVER = tool('desktop_request_takeover', '把所选原窗口归还用户，暂停所有窗口观察和操作。归还后重新观察。',
  { ...windowHandle, reason: { type: 'string', enum: ['private-input', 'manual'] } }, ['window_handle', 'reason']);
let queue = Promise.resolve();
let revision = 0;

function runPowerShell(input, signal) {
  if (process.platform !== 'win32') return Promise.reject(new Error('桌面操控当前仅支持 Windows。'));
  if (signal?.aborted) return Promise.reject(new Error('任务已停止。'));
  return new Promise((resolve, reject) => {
    const script = ['inspect', 'element'].includes(input.action) ? 'desktop-structured.ps1' : 'desktop-helper.ps1';
    const child = startDesktopPowerShell('desktop-window.ps1', ...(input.handoff_identity ? ['desktop-privacy.ps1'] : []), script);
    let output = ''; let errorOutput = ''; let failure;
    const stop = () => { failure = new Error('任务已停止。'); child.kill(); };
    const timer = setTimeout(() => { failure = new Error('Windows 桌面操作超时。'); child.kill(); }, 15000);
    signal?.addEventListener('abort', stop, { once: true });
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); };
    child.stdout.on('data', chunk => { output += chunk; if (output.length > 3_000_000) { failure = new Error('桌面返回结果超过大小限制。'); child.kill(); } });
    child.stderr.on('data', chunk => { errorOutput = (errorOutput + chunk).slice(-800); });
    child.once('error', error => { cleanup(); reject(error); });
    child.once('close', code => {
      cleanup();
      if (failure) return reject(failure);
      if (code !== 0) return reject(new Error('Windows 桌面操作失败：' + errorOutput.slice(-500)));
      let result;
      try { result = JSON.parse(output.trim()); } catch (error) { return reject(new Error('Windows 桌面结果无效：' + error.message)); }
      if (result?.private_input) return reject(Object.assign(new Error('目标包含受保护输入，请由用户处理。'), { code: 'DESKTOP_PRIVATE_INPUT' }));
      if (result?.error) return reject(new Error(result.input_sent ? '输入已发送，但未能回读目标窗口。请重新查看窗口：' + result.error : result.error));
      resolve(result);
    });
    child.stdin.end(JSON.stringify(input));
    if (signal?.aborted) stop();
  });
}

async function runNative(input, signal) {
  const result = await runPowerShell(input, signal);
  if (['list', 'resolve', 'inspect', 'element', 'privacy'].includes(input.action)) return result;
  const { window } = result;
  if (!Number.isSafeInteger(window?.handle) || !Number.isInteger(window.process_id)) throw new Error('未取得有效目标窗口。');
  if (input.handoff_identity && (window.handle !== input.window_handle || window.process_id !== input.process_id)) throw Error('原应用窗口已变化，请重新选择。');
  const executable = process.resourcesPath && __dirname.includes('app.asar')
    ? path.join(process.resourcesPath, 'desktop', 'scodex-desktop-capture.exe')
    : path.join(__dirname, '..', 'release', 'offline-installer-' + require('../package.json').version,
      'desktop-capture-build', 'scodex-desktop-capture.exe');
  try {
    const { stdout } = await execFileAsync(executable, [String(window.handle), String(window.process_id)],
      { windowsHide: true, timeout: 8000, maxBuffer: MAX_CHAT_IMAGE_BYTES + 128, encoding: 'buffer', signal });
    const newline = stdout.indexOf(10);
    const header = newline >= 0 && newline < 128 && /^(-?\d+) (-?\d+) (\d+) (\d+) (\d+) (\d+)$/.exec(stdout.subarray(0, newline).toString('ascii'));
    const jpeg = stdout.subarray(newline + 1);
    if (!header || jpeg.length < 4 || jpeg.readUInt16BE(0) !== 0xffd8 || jpeg.readUInt16BE(jpeg.length - 2) !== 0xffd9)
      throw new Error('窗口截图回执无效。');
    const [x, y, width, height, imageWidth, imageHeight] = header.slice(1).map(Number);
    return { window, desktop: { x, y, width, height },
      image: { width: imageWidth, height: imageHeight, dataUrl: 'data:image/jpeg;base64,' + jpeg.toString('base64') } };
  } catch (error) {
    if (signal?.aborted) throw new Error('任务已停止。');
    const detail = error.stderr?.toString('utf8').trim().slice(0, 300) || error.code || error.message;
    throw new Error((result.input_sent ? '输入已发送，但截图回读失败。请重新查看窗口：' : '无法捕获目标窗口：') + detail);
  }
}

function executableKey(value) {
  if (typeof value !== 'string' || value.length > 4096 || /[\x00-\x1f]/.test(value) || !path.win32.isAbsolute(value)) return '';
  return path.win32.normalize(value).toLowerCase();
}

function createDesktopTools({ enabled = () => false, allowAnyApplication = () => false, authorizedExecutablePaths = async () => [],
  approveApplication = async () => { throw new Error('当前任务无法请求应用授权。'); },
  readOnly = false, guard = async () => {}, authorize = async () => {}, approveCommit = async () => {}, begin = async () => {}, native = runNative,
  interaction, isLeased = () => false, outsideHandoff = (_target, work) => work() } = {}) {
  let last, lastTree;
  const allowedForTask = new Set();
  const deniedForTask = new Set();
  async function check(signal) {
    await guard(signal);
    if (signal?.aborted) throw new Error('任务已停止。');
    if (!enabled()) throw new Error('请先在设置中启用电脑操控或授权至少一个应用。');
  }
  function isRestrictedGlobalShortcut(keys) {
    const pressed = new Set(keys);
    const has = key => pressed.has(key);
    return has('WIN')
      || (has('ALT') && (has('TAB') || has('ESC') || has('ESCAPE')))
      || (has('CTRL') && (has('ESC') || has('ESCAPE')))
      || (has('CTRL') && has('ALT') && has('DELETE'))
      || (has('CTRL') && has('SHIFT') && (has('ESC') || has('ESCAPE')));
  }
  async function authorizedApplications() {
    const persisted = new Set((await authorizedExecutablePaths()).map(executableKey).filter(Boolean));
    const canRequest = Boolean(await allowAnyApplication());
    return { persisted, canRequest, isAllowed: key => persisted.has(key) || (canRequest && allowedForTask.has(key)) };
  }
  function invalidateObservation() {
    revision++;
    last = null;
    lastTree = null;
  }
  async function listWindows(args, context) {
    if (Object.keys(args).length) throw new Error('列出窗口不需要参数。');
    await authorize('desktop-control', {}, context);
    await check(context.signal);
    context.onProgress?.({ title: '列出应用窗口', detail: 'Windows 目标窗口' });
    const result = await native({ action: 'list' }, context.signal);
    await check(context.signal);
    if (!Array.isArray(result.windows)) throw new Error('未取得有效窗口列表。');
    const { canRequest, isAllowed } = await authorizedApplications();
    const windows = result.windows.flatMap(({ executable, name, ...window }) => {
      const key = executableKey(executable);
      if (!key || isLeased({ ...window, executable }) || (!canRequest && !isAllowed(key))) return [];
      const authorized = isAllowed(key);
      return [{ ...window, app: path.win32.basename(executable), authorized, ...(authorized ? { name } : {}) }];
    });
    return { ok: true, windows, truncated: result.truncated === true,
      activity: { title: '列出应用窗口', detail: 'Windows 目标窗口', output: JSON.stringify(windows) } };
  }
  async function windowFor(input, existing, context) {
    const window = interaction?.target || existing || (await native({ action: 'resolve', window_handle: input.window_handle, process_id: input.process_id,
      allow_any_application: true }, context.signal)).window;
    if (!Number.isSafeInteger(window?.handle) || !Number.isInteger(window.process_id) || !executableKey(window.executable))
      throw new Error('无法确认目标窗口所属应用。');
    if (!interaction && isLeased(window)) throw Error('此窗口正在另一个人机接力任务中。');
    return window;
  }
  async function scopeApplication(target, fresh, context) {
    if (!interaction && isLeased(target)) throw Error('此窗口已交给另一个任务。');
    const key = executableKey(target.executable);
    let permission = await authorizedApplications();
    if (interaction && (permission.canRequest || permission.persisted.has(key))) return [target.executable];
    if (!permission.isAllowed(key)) {
      if (!permission.canRequest) throw new Error('目标应用未获授权。请先在电脑操控设置中授权。');
      if (!fresh) throw new Error('应用授权已变化，请重新查看窗口。');
      if (deniedForTask.has(key)) throw new Error('用户已拒绝本次任务访问此应用。');
      await check(context.signal);
      let decision;
      try {
        decision = await approveApplication({ executable: target.executable, name: path.win32.basename(target.executable) }, context.signal);
      } catch (error) {
        if (error.code === 'SCODEX_TOOL_APPROVAL_DENIED') deniedForTask.add(key);
        throw error;
      }
      await check(context.signal);
      permission = await authorizedApplications();
      if (permission.canRequest && decision !== 'always') allowedForTask.add(key);
      if (!permission.isAllowed(key)) throw new Error('目标应用授权已关闭。');
    }
    return [target.executable];
  }
  function operate(input, target, allowed, signal) {
    const run = () => native({ ...input, window_handle: target.handle, process_id: target.process_id,
      ...(interaction && { handoff_identity: target.process_started }), allow_any_application: false, authorized_executable_paths: allowed }, signal);
    return interaction ? run() : outsideHandoff(target, run);
  }
  async function structured(name, args, context) {
    await check(context.signal);
    const inspecting = name === 'desktop_inspect';
    if (readOnly && !inspecting) throw new Error('规划模式只读，不能操控桌面。');
    if (Object.keys(args).some(k => !(inspecting ? ['process_id', 'window_handle'] : ['snapshot_id','ref','operation','text']).includes(k))) throw new Error('未知控件参数。');
    if (args.process_id !== undefined && (!Number.isInteger(args.process_id) || args.process_id <= 0)) throw new Error('进程ID无效。');
    if (args.window_handle !== undefined && (!Number.isSafeInteger(args.window_handle) || args.window_handle <= 0)) throw new Error('窗口标识无效。');
    const input = { action: inspecting ? 'inspect' : 'element', process_id: args.process_id, window_handle: args.window_handle };
    let existingTarget;
    if (!inspecting) {
      if (!lastTree || lastTree.id !== args.snapshot_id || lastTree.revision !== revision || Date.now()-lastTree.time>120000) throw new Error('控件树已失效，请重新读取。');
      const element=lastTree.elements.get(args.ref);
      if (!element || !element.enabled || !['invoke','set_value','focus','select','toggle','expand','collapse'].includes(args.operation)) throw new Error('控件或操作无效。');
      if (args.operation==='set_value' && (typeof args.text!=='string' || args.text.length>4000 || /\0/.test(args.text))) throw new Error('控件文字应不超过4000字符且不含空字符。');
      Object.assign(input, { window_handle: lastTree.window.handle, expected: lastTree.window, element, operation: args.operation, text: args.text });
      existingTarget = lastTree.target;
    }
    await authorize('desktop-control', {}, context);
    const title = inspecting ? '读取桌面控件' : '操作桌面控件';
    context.onProgress?.({title,detail:'Windows UI Automation'});
    const target = await windowFor(input, existingTarget, context);
    await scopeApplication(target, inspecting, context);
    await begin();
    if (interaction && !inspecting) await approveCommit({ kind: 'desktop', title, allowLabel: '允许本次窗口操作',
      path: target.name, command: JSON.stringify(args), note: '仅操作此窗口。操作可能保存或提交内容。' }, context.signal);
    const allowed = await scopeApplication(target, false, context);
    await check(context.signal);
    invalidateObservation();
    const result = await operate(input, target, allowed, context.signal);
    await check(context.signal);
    if (!result.window || !Array.isArray(result.elements) || result.elements.length>300) throw new Error('桌面控件树无效。');
    const elements=result.elements.map((e,i)=>({...e,ref:'e'+(i+1)}));
    lastTree={id:crypto.randomUUID(),time:Date.now(),revision,window:result.window,
      target: { ...result.window, executable: target.executable }, elements:new Map(elements.map(e=>[e.ref,e]))};
    const output={snapshot_id:lastTree.id,...result,elements};
    return {ok:true,...output,activity:{title,detail:result.window.name,output:JSON.stringify(output)}};
  }
  async function perform(name, args, context) {
    await check(context.signal);
    if (name === 'desktop_list_windows') return listWindows(args, context);
    if (name==='desktop_inspect' || name==='desktop_element') return structured(name,args,context);
    if (!DEFINITIONS.some(t => t.function.name === name)) throw new Error('未知桌面工具。');
    const captureOnly = name === 'desktop_screenshot';
    const selecting = captureOnly || name === 'desktop_activate';
    if (readOnly && !captureOnly) throw new Error('规划模式只读，不能操控桌面。');
    const input = { action: name.slice('desktop_'.length) };
    let existingTarget;
    if (selecting) {
      if (Object.keys(args).some(key => key !== 'window_handle')) throw new Error('未知窗口参数。');
      if (!captureOnly && args.window_handle === undefined) throw new Error('请指定要激活的窗口。');
      if (args.window_handle !== undefined && (!Number.isSafeInteger(args.window_handle) || args.window_handle <= 0)) throw new Error('窗口标识无效。');
      input.window_handle = args.window_handle;
    }
    if (!selecting) {
      if (!last || args.screenshot_id !== last.id || last.revision !== revision || Date.now() - last.time > 120000) throw new Error('桌面截图已失效，请先重新截图再操作。');
      input.expected = { ...last.desktop, ...last.window };
      existingTarget = last.target;
      if (name === 'desktop_click' || name === 'desktop_scroll' || name === 'desktop_drag') {
        if (!Number.isInteger(args.x) || !Number.isInteger(args.y) || args.x < 0 || args.y < 0 || args.x >= last.image.width || args.y >= last.image.height) throw new Error('截图坐标超出范围。');
        input.x = last.desktop.x + Math.min(last.desktop.width - 1, Math.floor(args.x * last.desktop.width / last.image.width));
        input.y = last.desktop.y + Math.min(last.desktop.height - 1, Math.floor(args.y * last.desktop.height / last.image.height));
      }
      if (name === 'desktop_drag') {
        if (!Number.isInteger(args.to_x) || !Number.isInteger(args.to_y) || args.to_x < 0 || args.to_y < 0 || args.to_x >= last.image.width || args.to_y >= last.image.height) throw new Error('拖动终点超出范围。');
        input.to_x = last.desktop.x + Math.min(last.desktop.width - 1, Math.floor(args.to_x * last.desktop.width / last.image.width));
        input.to_y = last.desktop.y + Math.min(last.desktop.height - 1, Math.floor(args.to_y * last.desktop.height / last.image.height));
      }
      if (name === 'desktop_click') {
        input.button = args.button || 'left'; input.clicks = args.clicks ?? 1;
        if (!['left', 'right', 'middle'].includes(input.button) || ![1, 2].includes(input.clicks)) throw new Error('鼠标点击参数无效。');
      } else if (name === 'desktop_scroll') {
        if (!Number.isInteger(args.ticks) || !args.ticks || Math.abs(args.ticks) > 10) throw new Error('滚动格数应为 -10 到 10 的非零整数。');
        input.ticks = args.ticks;
      } else if (name === 'desktop_type') {
        if (typeof args.text !== 'string' || !args.text || args.text.length > 4000 || /\0/.test(args.text)) throw new Error('输入文本应为1–4000字符，且不含空字符。');
        input.text = args.text;
      } else if (name === 'desktop_key') {
        const keys = typeof args.key === 'string' ? args.key.toUpperCase().split('+') : [];
        if (!keys.length || keys.length > 5 || !KEYS.has(keys.at(-1)) || keys.slice(0, -1).some(k => !MODIFIERS.has(k)) || new Set(keys).size !== keys.length) throw new Error('按键组合无效。');
        input.keys = keys;
        if (isRestrictedGlobalShortcut(keys)) throw new Error('应用操控不能发送 Windows 系统级、窗口切换或启动快捷键。请明确选择目标窗口。');
      }
    }
    await authorize('desktop-control', {}, context);
    const title = { screenshot: '查看窗口', activate: '激活窗口', click: '点击窗口', drag: '拖动窗口内容',
      type: '输入窗口文字', key: '发送窗口按键', scroll: '滚动窗口' }[input.action];
    context.onProgress?.({ title, detail: 'Windows 目标窗口' });
    const target = await windowFor(input, existingTarget, context);
    await scopeApplication(target, selecting, context);
    await begin();
    if (interaction && !captureOnly) await approveCommit({ kind: 'desktop', title, allowLabel: '允许本次窗口操作',
      path: target.name, command: JSON.stringify(args), note: '仅操作此窗口。操作可能保存或提交内容。' }, context.signal);
    const allowed = await scopeApplication(target, false, context);
    await check(context.signal);
    invalidateObservation();
    const result = await operate(input, target, allowed, context.signal);
    await check(context.signal);
    const image = normalizeChatImages([{ name: 'desktop.jpg', dataUrl: result.image?.dataUrl }])[0];
    if (!image || !Number.isInteger(result.image.width) || !Number.isInteger(result.image.height) || result.image.width <= 0 || result.image.height <= 0
      || !result.desktop || !['x', 'y', 'width', 'height'].every(k => Number.isInteger(result.desktop[k])) || result.desktop.width <= 0 || result.desktop.height <= 0
      || !result.window || !Number.isSafeInteger(result.window.handle) || !Number.isInteger(result.window.process_id)) throw new Error('未取得有效目标窗口截图。');
    last = { id: crypto.randomUUID(), time: Date.now(), revision, desktop: result.desktop, window: result.window,
      target: { ...result.window, executable: target.executable }, image: { width: result.image.width, height: result.image.height } };
    return { ok: true, screenshot_id: last.id, screenshot: { ...last.image, desktop: last.desktop, window: last.window }, modelImages: [image],
      activity: { title, detail: result.window.name || 'Windows 目标窗口', output: '已取得目标窗口操作后的真实截图；后续操作使用新 screenshot_id。', ...(!interaction && { screenshot: { ...image, ...last.image } }) } };
  }
  interaction?.setReset(invalidateObservation);
  const definitions = [...DEFINITIONS.filter(t => !readOnly || READ_ONLY_TOOLS.has(t.function.name)), ...(interaction ? [REQUEST_TAKEOVER] : [])];
  return { definitions, execute(name, args = {}, context = {}) {
    if (!definitions.some(t => t.function.name === name)) return Promise.reject(Error(readOnly ? '规划模式只读，不能操控桌面。' : '未知桌面工具。'));
    const run = scoped => {
      const operation = queue.then(() => perform(name, args, scoped)); queue = operation.catch(() => {}); return operation;
    };
    return interaction ? interaction.execute(name, args, context, run) : run(context);
  } };
}

module.exports = { createDesktopTools, runNative, DEFINITIONS };
