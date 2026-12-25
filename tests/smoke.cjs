const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const zlib = require('node:zlib');
const ExcelJS = require('exceljs');

const projectRoot = path.resolve(__dirname, '..');
const scodexRoot = path.resolve(projectRoot, '..');
const releaseRoot = path.join(projectRoot, 'release');
const smokeId = `scodex-smoke-${crypto.randomUUID()}`;
const workspaceRoot = path.join(projectRoot, 'workspace');
const fixtureRoot = path.join(workspaceRoot, smokeId);
const tempRoot = path.join(os.tmpdir(), smokeId);
const smokeScope = process.env.SCODEX_SMOKE_SCOPE || 'full';
const skipNativeClose = smokeScope === 'composer' && process.env.SCODEX_SMOKE_SKIP_NATIVE_CLOSE === '1';
const composer = 'textarea[aria-label="输入工作内容"]';
const startScreen = `Boolean(document.querySelector('.workspace-home-content h1') && document.querySelector(${JSON.stringify(composer)}))`;

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data = Buffer.alloc(0)) {
  const name = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}

function createPng(width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const rows = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y += 1) {
    const row = y * (1 + width * 4);
    rows[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const pixel = row + 1 + x * 4;
      rows[pixel] = x ? 46 : 36;
      rows[pixel + 1] = y ? 150 : 115;
      rows[pixel + 2] = x ? 207 : 87;
      rows[pixel + 3] = 255;
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(rows)),
    pngChunk('IEND'),
  ]);
}

async function reservePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitFor(predicate, description, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) { lastError = error; }
    await new Promise((resolve) => setTimeout(resolve, 180));
  }
  throw new Error(`Timed out waiting for ${description}${lastError ? `: ${lastError.message}` : ''}`);
}

function createCdp(socket) {
  let nextId = 0;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject, timer } = pending.get(message.id);
    clearTimeout(timer);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  });
  socket.addEventListener('close', () => {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(new Error('CDP connection closed before a response was received.'));
    }
    pending.clear();
  });
  return {
    command(method, params = {}) {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        if (socket.readyState !== WebSocket.OPEN) { reject(new Error('CDP connection is not open.')); return; }
        const timer = setTimeout(() => {
          if (!pending.has(id)) return;
          pending.delete(id);
          reject(new Error(`CDP command timed out: ${method}`));
        }, 10_000);
        pending.set(id, { resolve, reject, timer });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    async evaluate(expression) {
      const response = await this.command('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text || 'Renderer evaluation failed');
      return response.result?.value;
    },
  };
}

async function clickByText(cdp, selector, label) {
  const encodedLabel = JSON.stringify(label);
  await waitFor(() => cdp.evaluate(`(() => { const button = [...document.querySelectorAll(${JSON.stringify(selector)})].find((item) => item.textContent.includes(${encodedLabel})); if (!button || button.disabled) return false; button.click(); return true; })()`), `enabled ${label} control`);
}

async function clickControl(cdp, selector) {
  await waitFor(() => cdp.evaluate(`(() => { const control = document.querySelector(${JSON.stringify(selector)}); if (!control || control.disabled || !control.getClientRects().length) return false; control.click(); return true; })()`), `enabled ${selector}`);
}

async function menuAction(cdp, menu, action) {
  const trigger = '.app-menu-trigger[data-app-menu-id="' + menu + '"]';
  if (!await cdp.evaluate('document.querySelector(' + JSON.stringify(trigger) + ')?.getAttribute("aria-expanded") === "true"')) {
    await clickControl(cdp, trigger);
  }
  await clickControl(cdp, '.app-menu-popover [data-menu-action="' + action + '"]');
}

async function openView(cdp, label) {
  const tools = { '主页': 'assistant', '最近': 'recent', '设置': 'setting:general',
    '文件与代码': 'files', '图片': 'images', '表格': 'tables', '技能': 'skills', '插件': 'plugins', '定时任务': 'tasks' };
  assert.ok(tools[label], 'Known navigation target ' + label);
  if (!await cdp.evaluate('Boolean(document.querySelector("dialog.command-palette[open]"))')) {
    await menuAction(cdp, 'view', 'find');
  }
  await clickControl(cdp, '[id="command-tool-' + tools[label] + '"]');
  await waitFor(() => cdp.evaluate('!document.querySelector("dialog.command-palette[open]")'), 'closed tool search after ' + label);
}

async function newChat(cdp) {
  await menuAction(cdp, 'file', 'new-chat');
  await waitFor(() => cdp.evaluate(startScreen), 'new chat welcome and composer');
}

async function waitForHistorySaved(cdp, profileRoot, description) {
  await waitFor(async () => {
    const status = await cdp.evaluate('({ pending: Boolean(document.querySelector(".history-save-state")), draft: document.querySelector(' + JSON.stringify(composer) + ')?.value ?? null })');
    if (status.pending) return false;
    const library = JSON.parse(await fs.readFile(path.join(profileRoot, 'conversations.json'), 'utf8'));
    if (status.draft === null) return true;
    const persistedDraft = library.composerDraft?.text ?? library.conversations.find(chat => chat.id === library.activeId)?.draft ?? '';
    return persistedDraft === status.draft;
  }, description);
}

async function replaceFocusedText(cdp, selector, value) {
  const query = 'document.querySelector(' + JSON.stringify(selector) + ')';
  await cdp.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const point = await waitFor(() => cdp.evaluate('(() => { const element = ' + query + '; if (!element || element.disabled) return null; element.scrollIntoView({ block: "nearest" }); const rect = element.getBoundingClientRect(); if (!rect.width || !rect.height) { element.focus({ preventScroll: true }); return document.activeElement === element ? { focused: true } : null; } const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2; const hit = document.elementFromPoint(x, y); if (hit === element || element.contains(hit)) return { x, y }; element.focus({ preventScroll: true }); return document.activeElement === element ? { focused: true } : null; })()'), 'visible editable control ' + selector);
  if (!point.focused) {
    await cdp.command('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 });
    await cdp.command('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 });
  }
  await waitFor(() => cdp.evaluate('document.activeElement === ' + query), 'focus in ' + selector);
  await cdp.command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2, commands: ['selectAll'] });
  await cdp.command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2 });
  await cdp.command('Input.insertText', { text: value });
  await waitFor(() => cdp.evaluate('(() => { const element = ' + query + '; return (element?.value ?? element?.textContent) === ' + JSON.stringify(value) + '; })()'), 'exact field value in ' + selector);
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function stopProcessTree(pids) {
  for (const pid of [...new Set(pids)].filter(Boolean)) {
    if (!isAlive(pid)) continue;
    if (process.platform === 'win32') {
      await new Promise((resolve, reject) => {
        const killer = spawn('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        killer.once('close', (code) => code === 0 || !isAlive(pid) ? resolve() : reject(new Error(`Could not stop test process ${pid}`)));
        killer.once('error', reject);
      });
    } else process.kill(pid, 'SIGTERM');
    await waitFor(() => !isAlive(pid), `test process ${pid} exit`, 8000);
  }
}

async function prepareNativeCloser() {
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference = 'Stop'; [Console]::Out.WriteLine('READY'); $testPid = [Console]::ReadLine(); $testProcess = [Diagnostics.Process]::GetProcessById([int]$testPid); if (-not $testProcess.CloseMainWindow()) { throw 'Native window close was not delivered' }"], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let output = '';
  let errorText = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { errorText += chunk; });
  const completion = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => code === 0 ? resolve() : reject(new Error(errorText || `Native close failed: ${code}`)));
  });
  completion.catch(() => {});
  try { await waitFor(() => output.includes('READY'), 'prepared native-close helper', 8000); }
  catch (error) { child.kill(); throw error; }
  return { child, close(pid) { child.stdin.end(`${pid}\n`); return completion; } };
}

async function confirmCreateFileDialog(pid, target) {
  assert.ok(Number.isInteger(pid) && pid > 0);
  const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class SmokeSaveDialog {
    private const uint WmSetText = 0x000C, WmGetText = 0x000D, WmCommand = 0x0111, AbortIfHung = 0x0002;
    private delegate bool WindowCallback(IntPtr window, IntPtr data);
    [DllImport("user32.dll")] private static extern bool EnumWindows(WindowCallback callback, IntPtr data);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, WindowCallback callback, IntPtr data);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr window, uint command);
    [DllImport("user32.dll")] private static extern IntPtr GetParent(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] private static extern int GetDlgCtrlID(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);
    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode)]
    private static extern IntPtr SetText(IntPtr window, uint message, UIntPtr wParam, string text, uint flags, uint timeout, out UIntPtr result);
    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode)]
    private static extern IntPtr GetText(IntPtr window, uint message, UIntPtr wParam, StringBuilder text, uint flags, uint timeout, out UIntPtr result);
    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW")]
    private static extern IntPtr Send(IntPtr window, uint message, UIntPtr wParam, IntPtr lParam, uint flags, uint timeout, out UIntPtr result);
    private static string ClassName(IntPtr window) {
        var name = new StringBuilder(64);
        GetClassName(window, name, name.Capacity);
        return name.ToString();
    }
    public static IntPtr[] Find(uint expectedPid) {
        var matches = new List<IntPtr>();
        EnumWindows((window, data) => {
            uint pid;
            GetWindowThreadProcessId(window, out pid);
            if (pid != expectedPid || !IsWindowVisible(window)) return true;
            IntPtr owner = GetWindow(window, 4); // GW_OWNER
            if (owner == IntPtr.Zero) return true;
            GetWindowThreadProcessId(owner, out pid);
            if (pid != expectedPid) return true;
            if (ClassName(window) == "#32770") matches.Add(window);
            return true;
        }, IntPtr.Zero);
        return matches.ToArray();
    }
    public static IntPtr FindControl(IntPtr dialog, uint expectedPid, int controlId, string className) {
        IntPtr match = IntPtr.Zero;
        EnumChildWindows(dialog, (window, data) => {
            uint pid;
            GetWindowThreadProcessId(window, out pid);
            if (pid != expectedPid || !IsWindowVisible(window) || !IsWindowEnabled(window) || GetDlgCtrlID(window) != controlId || ClassName(window) != className) return true;
            match = window;
            return false;
        }, IntPtr.Zero);
        return match;
    }
    public static string ReadLabel(IntPtr control, int capacity) {
        UIntPtr result;
        var text = new StringBuilder(capacity);
        if (GetText(control, WmGetText, new UIntPtr((uint)capacity), text, AbortIfHung, 2000, out result) == IntPtr.Zero) {
            throw new InvalidOperationException("Could not read the native dialog control");
        }
        return text.ToString();
    }
    public static void FillFileName(IntPtr control, string target) {
        UIntPtr result;
        if (SetText(control, WmSetText, UIntPtr.Zero, target, AbortIfHung, 2000, out result) == IntPtr.Zero || result.Equals(UIntPtr.Zero) ||
            !String.Equals(ReadLabel(control, target.Length + 2), target, StringComparison.Ordinal)) {
            throw new InvalidOperationException("Could not set and verify the isolated filename");
        }
    }
    public static void Confirm(IntPtr dialog, IntPtr button, uint expectedPid) {
        IntPtr parent = GetParent(button);
        uint pid;
        GetWindowThreadProcessId(parent, out pid);
        if (parent == IntPtr.Zero || pid != expectedPid || GetAncestor(button, 2) != dialog || GetDlgCtrlID(button) != 1) {
            throw new InvalidOperationException("Unexpected owner of the isolated Create File button");
        }
        UIntPtr result;
        if (Send(parent, WmCommand, new UIntPtr(1), button, AbortIfHung, 4000, out result) == IntPtr.Zero) {
            throw new InvalidOperationException("Could not notify the isolated dialog of the Create File command");
        }
    }
}
"@
$target = '${target.replaceAll("'", "''")}'
$deadline = [datetime]::UtcNow.AddSeconds(12)
$lastState = 'no matching window'
do {
  # Owned dialogs are not direct children in the desktop UI Automation tree.
  foreach ($handle in [SmokeSaveDialog]::Find(${pid})) {
    # Native control IDs remain stable when the accessibility provider changes roles.
    $button = [SmokeSaveDialog]::FindControl($handle, ${pid}, 1, 'Button')
    $file = [SmokeSaveDialog]::FindControl($handle, ${pid}, 1001, 'Edit')
    $lastState = "button=$($button -ne [IntPtr]::Zero) filename=$($file -ne [IntPtr]::Zero)"
    if ($button -eq [IntPtr]::Zero -or $file -eq [IntPtr]::Zero) {continue}
    if ([SmokeSaveDialog]::ReadLabel($button, 32) -cne '创建文件') {continue}
    [SmokeSaveDialog]::FillFileName($file, $target)
    [SmokeSaveDialog]::Confirm($handle, $button, ${pid})
    exit 0
  }
  Start-Sleep -Milliseconds 150
} while ([datetime]::UtcNow -lt $deadline)
throw "The test process did not expose its Create File controls: $lastState"`;
  try {
    await promisify(execFile)('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, timeout: 25_000 });
  } catch (error) {
    throw new Error(error.stderr?.trim() || 'Create File dialog automation failed');
  }
}

async function main() {
  const expectedVersion = JSON.parse(await fs.readFile(path.join(projectRoot, 'package.json'), 'utf8')).version;
  const executable = process.env.SCODEX_SMOKE_EXE
    ? path.resolve(process.env.SCODEX_SMOKE_EXE)
    : path.join(releaseRoot, 'Scodex-Workbench-' + expectedVersion + '-x64.exe');
  const executableRoot = path.dirname(executable);
  await fs.access(executable);
  const codeFile = path.join(fixtureRoot, 'editor-check.txt');
  const csvFile = path.join(fixtureRoot, 'table-check.csv');
  const xlsxFile = path.join(fixtureRoot, 'table-check.xlsx');
  const imageFile = path.join(fixtureRoot, 'image-check.png');
  const originalCode = `smoke source ${smokeId}`;
  const updatedCode = `saved from editor ${smokeId}`;
  const updatedCell = `csv saved ${smokeId}`;
  let child;
  let socket;
  let cdp;
  let browserSocket;
  let browserCdp;
  let applicationPid;
  let primaryError;
  let nativeCloser;
  let port;
  let processOutput = '';
  const profileRoot = path.join(tempRoot, 'profile');
  const codexHomeRoot = path.join(tempRoot, 'codex-home');
  const smokeSkillName = '本地工作台验收技能';
  const smokeSkillId = 'skills/workbench-smoke/SKILL.md';
  const smokeProjectName = '工作台验收项目';
  const smokeProjectPath = path.join(fixtureRoot, 'second-project');
  const launchEnvironment = { ...process.env, SCODEX_HOME: codexHomeRoot, SCODEX_REFERENCE_HOME: codexHomeRoot,
    SCODEX_REFERENCE_AGENTS_HOME: path.join(tempRoot, 'agents-home') };
  delete launchEnvironment.CATBEE_API_KEY;
  delete launchEnvironment.OPENAI_API_KEY;
  const readLibrary = async () => JSON.parse(await fs.readFile(path.join(profileRoot, 'conversations.json'), 'utf8'));
  const readPreferences = async () => JSON.parse(await fs.readFile(path.join(profileRoot, 'settings.json'), 'utf8')).preferences;
  const evidenceRoot = process.env.SCODEX_SMOKE_EVIDENCE_DIR ? path.resolve(process.env.SCODEX_SMOKE_EVIDENCE_DIR) : executableRoot;
  let screenshotPath = path.join(evidenceRoot, smokeScope === 'workbench-changes' ? 'workbench-home.png' : smokeScope.startsWith('composer') ? 'workbench-composer.png' : 'workbench-smoke.png');

  await fs.mkdir(fixtureRoot, { recursive: true });
  await fs.mkdir(tempRoot, { recursive: true });
  await fs.mkdir(profileRoot, { recursive: true });
  await fs.mkdir(path.join(codexHomeRoot, 'skills', 'workbench-smoke'), { recursive: true });
  await fs.writeFile(path.join(codexHomeRoot, 'skills', 'workbench-smoke', 'SKILL.md'), `---\nname: ${smokeSkillName}\ndescription: Isolated packaged-workbench verification\n---\n\nOnly used by the isolated Scodex Smoke test.\n`, 'utf8');
  await fs.mkdir(evidenceRoot, { recursive: true });
  if (smokeScope === 'workbench-changes') {
    await fs.mkdir(smokeProjectPath, { recursive: true });
  }
  await fs.writeFile(path.join(profileRoot, 'settings.json'), JSON.stringify({ workspaceRoot: fixtureRoot, preferences: { trayEnabled: false, closeConfirmation: 'never' } }));
  const legacyHistory = JSON.stringify([{ role: 'user', content: '旧版中文对话' }, { role: 'assistant', content: '历史回答已保留。' }]);
  await fs.writeFile(path.join(profileRoot, 'conversation.json'), legacyHistory);
  await fs.writeFile(codeFile, originalCode, 'utf8');
  await fs.writeFile(csvFile, 'name,value\r\nalpha,1\r\n', 'utf8');
  await fs.writeFile(imageFile, createPng(2, 1));
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Smoke');
  sheet.addRow(['name', 'value']);
  sheet.addRow(['alpha', 1]);
  await workbook.xlsx.writeFile(xlsxFile);

  try {
    const launchApplication = async () => {
      port = await reservePort();
      processOutput = '';
      child = spawn(executable, [`--remote-debugging-port=${port}`, `--user-data-dir=${profileRoot}`, '--disable-gpu'], {
        cwd: executableRoot,
        env: launchEnvironment,
        windowsHide: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stdout.on('data', (chunk) => { processOutput = `${processOutput}${chunk}`.slice(-4000); });
      child.stderr.on('data', (chunk) => { processOutput = `${processOutput}${chunk}`.slice(-4000); });

      const page = await waitFor(async () => {
        if (child.exitCode !== null) throw new Error(`App exited (${child.exitCode}): ${processOutput}`);
        const response = await fetch(`http://127.0.0.1:${port}/json/list`);
        if (!response.ok) return null;
        const targets = await response.json();
        return targets.find((target) => target.type === 'page' && target.webSocketDebuggerUrl);
      }, 'Electron remote debugging target');
      const browserTarget = await fetch(`http://127.0.0.1:${port}/json/version`).then((response) => response.json());
      browserSocket = new WebSocket(browserTarget.webSocketDebuggerUrl);
      await new Promise((resolve, reject) => {
        browserSocket.addEventListener('open', resolve, { once: true });
        browserSocket.addEventListener('error', reject, { once: true });
      });
      browserCdp = createCdp(browserSocket);
      const processes = await browserCdp.command('SystemInfo.getProcessInfo');
      applicationPid = processes.processInfo.find((item) => item.type === 'browser')?.id;
      assert.ok(applicationPid, 'Expected the real portable app process PID for cleanup.');
      socket = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', reject, { once: true });
      });
      cdp = createCdp(socket);
      await cdp.command('Runtime.enable');
      await cdp.command('Page.enable');
      if (smokeScope.startsWith('composer')) await cdp.command('Page.bringToFront');
      await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.app-shell .rail'))"), 'workbench UI render');
    };
    const restartApplication = async () => {
      if (browserSocket?.readyState === WebSocket.OPEN) await browserCdp.command('Browser.close').catch(() => {});
      if (socket?.readyState === WebSocket.OPEN) socket.close();
      if (browserSocket?.readyState === WebSocket.OPEN) browserSocket.close();
      await stopProcessTree([applicationPid, child?.pid]);
      socket = null;
      cdp = null;
      browserSocket = null;
      browserCdp = null;
      child = null;
      applicationPid = null;
      await launchApplication();
    };
    await launchApplication();
    const state = await cdp.evaluate('window.scodex.getAppState()');
    assert.equal(state.version, expectedVersion, 'Test must run the new package version');
    const expectedRenderer = (await fs.readFile(path.join(projectRoot, 'dist', 'index.html'), 'utf8')).match(/assets\/index-[^"\s]+\.js/)?.[0];
    assert.ok(expectedRenderer, 'Expected an exact renderer build identity');
    assert.equal(await cdp.evaluate(`[...document.scripts].some(script=>script.src.endsWith(${JSON.stringify(expectedRenderer)}))`), true, 'The EXE must contain the final renderer, even when rebuilding the same version');
    console.log('Verified renderer:', expectedRenderer);
    if (smokeScope === 'full' && process.platform === 'win32') {
      const titleBar = await cdp.evaluate(`(() => {
        const menu = document.querySelector('.app-menu-bar');
        const controls = [...menu.querySelectorAll('button')];
        const bounds = menu.getBoundingClientRect();
        const overlay = navigator.windowControlsOverlay;
        const caption = overlay?.visible ? overlay.getTitlebarAreaRect() : null;
        return { controls: controls.map(button => button.getAttribute('aria-label') || button.textContent),
          singleRow: bounds.top === 0 && controls.every(button => button.offsetHeight > 0 && button.getBoundingClientRect().top === controls[0].getBoundingClientRect().top),
          captionFits: Boolean(caption && bounds.bottom >= caption.bottom && controls.every(button => button.getBoundingClientRect().right < caption.right)),
          railBelow: document.querySelector('.reference-shell > .rail').getBoundingClientRect().top === bounds.bottom,
          duplicateHistory: Boolean(document.querySelector('.rail .activity-history-controls')) };
      })()`);
      assert.deepEqual(titleBar, { controls: ['收起侧栏', '后退', '前进', '文件', '编辑', '视图', '帮助'],
        singleRow: true, captionFits: true, railBelow: true, duplicateHistory: false }, 'The Windows native buttons and workbench navigation must share one top row');
      console.log('Verified Windows single-row title bar and navigation.');
    }
    assert.equal(Boolean(state.cloudConnection?.hasCredential), false, 'Smoke must not depend on real cloud model credentials.');
    assert.equal(await cdp.evaluate(`window.scodex.listSkills().then(items => items.some(skill => skill.name === ${JSON.stringify(smokeSkillName)}))`), true, 'Expected the fixture SKILL.md to be discoverable.');
    await waitFor(() => cdp.evaluate("document.querySelector('.message-list')?.textContent.includes('旧版中文对话')"), 'legacy conversation migration');
    if (smokeScope === 'workbench-changes') {
      const navigation = await cdp.evaluate("[...document.querySelectorAll('.nav-item')].map((item) => item.textContent.trim())");
      assert.ok(navigation.some((label) => label.includes('定时任务')), 'Scheduled tasks must replace the old navigation entry.');
      assert.ok(!navigation.some((label) => label.includes('对话记录')), 'Conversation history must not remain as a navigation item.');
      await newChat(cdp);

      const checkWelcomeLayout = async (width, height) => {
        await cdp.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await waitFor(() => cdp.evaluate(`innerWidth === ${width} && innerHeight === ${height}`), `${width} x ${height} renderer viewport`);
        await cdp.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        const layout = await cdp.evaluate("(() => { const title = document.querySelector('.workspace-home-content h1'); const subtitle = document.querySelector('.workspace-home-content p'); const composer = document.querySelector('.composer-box'); const items = [title, subtitle, document.querySelector('.workspace-home-content'), composer].filter(Boolean).map((element) => ({ text: element.textContent.trim().slice(0, 32), left: element.getBoundingClientRect().left, right: element.getBoundingClientRect().right, top: element.getBoundingClientRect().top, bottom: element.getBoundingClientRect().bottom })); return { title: title?.textContent.trim(), subtitle: subtitle?.textContent.trim(), documentWidth: document.documentElement.scrollWidth, items }; })()");
        assert.match(layout.title || '', /GDP/);
        assert.equal(layout.subtitle, '你的本地 AI 工作空间');
        assert.ok(layout.documentWidth <= width + 1, `Welcome screen has horizontal overflow at ${width} x ${height}.`);
        for (const item of layout.items) assert.ok(item.left >= -1 && item.right <= width + 1 && item.top >= -1 && item.bottom <= height + 1, `${item.text} is outside the ${width} x ${height} viewport.`);
        return layout;
      };

      await cdp.evaluate("document.querySelector('button[aria-label=\"工作台首页\"]').click()");
      await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.workspace-home-content h1'))"), 'screenshot-inspired assistant start screen');
      await checkWelcomeLayout(1440, 900);
      await checkWelcomeLayout(1064, 660);

      await cdp.evaluate("document.querySelector('button[aria-label=\"定时任务\"]').click()");
      await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.scheduled-view'))"), 'scheduled task workspace');
      await clickByText(cdp, '.scheduled-new-button', '新建任务');
      await replaceFocusedText(cdp, '.task-editor textarea', '隔离验收任务：验证失败记录与重启持久化');
      await replaceFocusedText(cdp, '.task-editor input', '隔离验收任务');
      await clickByText(cdp, '.task-editor-actions .primary-button', '创建任务');
      const taskFile = path.join(profileRoot, 'scheduled-tasks.json');
      await waitFor(async () => JSON.parse(await fs.readFile(taskFile, 'utf8')).tasks.some((task) => task.name === '隔离验收任务' && task.enabled), 'task creation persisted');
      await waitFor(() => cdp.evaluate("document.querySelector('.scheduled-detail-heading h2')?.textContent === '隔离验收任务'"), 'created task selected');
      await clickByText(cdp, '.scheduled-detail-actions button', '暂停');
      await waitFor(async () => JSON.parse(await fs.readFile(taskFile, 'utf8')).tasks.some((task) => task.name === '隔离验收任务' && !task.enabled && !task.nextRunAt), 'task pause persisted');
      await clickByText(cdp, '.scheduled-detail-actions button', '立即运行');
      await waitFor(async () => JSON.parse(await fs.readFile(taskFile, 'utf8')).runs.some((run) => run.taskName === '隔离验收任务' && run.status === 'failed' && run.output), 'controlled missing-credential failure persisted');
      const failedRun = JSON.parse(await fs.readFile(taskFile, 'utf8')).runs.find((run) => run.taskName === '隔离验收任务');
      assert.ok(failedRun.completedAt, 'Failed task run must have a completion time.');
      assert.match(await cdp.evaluate("document.querySelector('.task-run-status.failed')?.nextElementSibling?.textContent || ''"), /执行失败/);

      await openView(cdp, '插件');
      await waitFor(() => cdp.evaluate("document.querySelector('.extension-center h1')?.textContent === '插件'"), 'plugin center');
      await waitFor(() => cdp.evaluate("document.querySelector('.extension-empty strong')?.textContent === '当前没有已发现的插件包'"), 'honest local plugin inventory');
      await clickByText(cdp, '.extension-segment button', '公开目录');
      await waitFor(() => cdp.evaluate("document.querySelector('.extension-public-empty strong')?.textContent === '公开插件目录尚未配置'"), 'unconfigured marketplace state');
      await clickByText(cdp, '.extension-sidebar > button', '技能');
      await waitFor(() => cdp.evaluate("document.querySelector('.extension-center h1')?.textContent === '技能'"), 'Skills center');
      const smokeSkill = (await cdp.evaluate('window.scodex.listSkills()')).find((skill) => skill.id === smokeSkillId);
      assert.ok(smokeSkill, 'The isolated local SKILL.md must appear in the Skills center.');
      await cdp.evaluate(`([...document.querySelectorAll('.skill-enable-toggle')].find((button) => button.getAttribute('aria-label') === ${JSON.stringify(`停用技能 ${smokeSkillName}`)})?.click())`);
      await waitFor(async () => (JSON.parse(await fs.readFile(path.join(profileRoot, 'settings.json'), 'utf8')).preferences?.disabledSkillIds || []).includes(smokeSkillId), 'skill disable state persisted');
      await cdp.evaluate(`([...document.querySelectorAll('.skill-enable-toggle')].find((button) => button.getAttribute('aria-label') === ${JSON.stringify(`启用技能 ${smokeSkillName}`)})?.click())`);
      await waitFor(async () => !(JSON.parse(await fs.readFile(path.join(profileRoot, 'settings.json'), 'utf8')).preferences?.disabledSkillIds || []).includes(smokeSkillId), 'skill enable state persisted');

      await cdp.evaluate("document.querySelector('.workspace-switch').click()");
      await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.project-menu'))"), 'project switcher');
      await clickByText(cdp, '.project-menu button', '创建项目');
      await replaceFocusedText(cdp, 'input[aria-label="项目名称"]', smokeProjectName);
      await replaceFocusedText(cdp, 'input[aria-label="项目文件夹"]', smokeProjectPath);
      await clickByText(cdp, '.project-editor-actions .primary-button', '创建项目');
      await waitFor(() => cdp.evaluate(`window.scodex.getAppState().then((appState) => appState.workspaceRoot === ${JSON.stringify(smokeProjectPath)})`), 'new project selected');
      await waitFor(() => cdp.evaluate("!document.querySelector('.project-editor') && !document.querySelector('.project-menu')"), 'project creation dialog and menu close before switching folders');
      await cdp.evaluate("document.querySelector('.workspace-switch').click()");
      await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.project-menu'))"), 'project switch back to original folder');
      await waitFor(() => cdp.evaluate(`[...document.querySelectorAll('.project-menu [role="menuitem"]')].some((button) => button.title === ${JSON.stringify(fixtureRoot)})`), 'original project menu entry');
      assert.equal(await cdp.evaluate(`(() => { const button = [...document.querySelectorAll('.project-menu [role="menuitem"]')].find((item) => item.title === ${JSON.stringify(fixtureRoot)}); if (!button) return false; button.click(); return true; })()`), true, 'Original project menu entry must be clickable.');
      await waitFor(() => cdp.evaluate("!document.querySelector('.project-menu')"), 'project menu closes after switching back');
      await waitFor(() => cdp.evaluate(`window.scodex.getAppState().then((appState) => appState.workspaceRoot === ${JSON.stringify(fixtureRoot)})`), 'original project reselected');
      await cdp.evaluate("document.querySelector('.workspace-switch').click()");
      await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.project-menu'))"), 'project switch to new folder');
      await waitFor(() => cdp.evaluate(`[...document.querySelectorAll('.project-menu [role="menuitem"]')].some((button) => button.title === ${JSON.stringify(smokeProjectPath)})`), 'new project menu entry');
      await waitFor(() => cdp.evaluate(`[...document.querySelectorAll('.project-menu [role="menuitem"]')].some((button) => button.title === ${JSON.stringify(fixtureRoot)} && button.classList.contains('selected'))`), 'original project selected marker');
      assert.equal(await cdp.evaluate(`(() => { const button = [...document.querySelectorAll('.project-menu [role="menuitem"]')].find((item) => item.title === ${JSON.stringify(smokeProjectPath)}); if (!button) return false; button.click(); return true; })()`), true, 'New project menu entry must be clickable.');
      await waitFor(() => cdp.evaluate("!document.querySelector('.project-menu')"), 'project menu closes after selecting new project');
      await waitFor(() => cdp.evaluate(`window.scodex.getAppState().then((appState) => appState.workspaceRoot === ${JSON.stringify(smokeProjectPath)})`), 'new project reselected');
      await cdp.evaluate("document.querySelector('.workspace-switch').click()");
      await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.project-menu'))"), 'new project selection confirmation');
      await waitFor(() => cdp.evaluate(`[...document.querySelectorAll('.project-menu [role="menuitem"]')].some((button) => button.title === ${JSON.stringify(smokeProjectPath)} && button.classList.contains('selected'))`), 'new project selected marker');
      await cdp.evaluate("document.querySelector('.workspace-switch').click()");
      const savedSettings = JSON.parse(await fs.readFile(path.join(profileRoot, 'settings.json'), 'utf8'));
      assert.ok(savedSettings.projects.some((project) => project.path === smokeProjectPath), 'Project registry must be written to settings.');
      assert.equal(savedSettings.workspaceRoot, smokeProjectPath);

      await restartApplication();
      const restartedState = await cdp.evaluate('window.scodex.getAppState()');
      assert.equal(restartedState.hasCredential, false, 'The restarted acceptance profile must remain credential-free.');
      assert.equal(restartedState.workspaceRoot, smokeProjectPath, 'The selected project must survive a full app restart.');
      assert.ok(restartedState.scheduledTasks.tasks.some((task) => task.name === '隔离验收任务' && !task.enabled), 'Paused task must survive a full app restart.');
      assert.ok(restartedState.scheduledTasks.runs.some((run) => run.taskName === '隔离验收任务' && run.status === 'failed'), 'Failed run history must survive a full app restart.');
      assert.equal(await fs.readFile(path.join(profileRoot, 'conversation.json'), 'utf8'), legacyHistory, 'Conversation history source must remain intact.');
      await cdp.evaluate("document.querySelector('button[aria-label=\"定时任务\"]').click()");
      await waitFor(() => cdp.evaluate("document.querySelector('.scheduled-detail-heading h2')?.textContent === '隔离验收任务' && Boolean(document.querySelector('.task-run-status.failed'))"), 'task and failure visible after restart');
      await openView(cdp, '技能');
      await waitFor(() => cdp.evaluate(`[...document.querySelectorAll('.skill-enable-toggle')].some((button) => button.getAttribute('aria-label') === ${JSON.stringify(`停用技能 ${smokeSkillName}`)} && button.getAttribute('aria-checked') === 'true')`), 'enabled local skill visible after restart');
      await cdp.evaluate("document.querySelector('button[aria-label=\"工作台首页\"]').click()");
      await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.workspace-home-content h1'))"), 'assistant start screen after restart');
      await checkWelcomeLayout(1440, 900);
      await cdp.command('Emulation.clearDeviceMetricsOverride');
      console.log('Workbench-change scope passed: scheduled task create/pause/failure history, plugin/Skills status and toggle, project creation/switch/restart, preserved conversation data, and welcome layout at 1440 x 900 and 1064 x 660.');
    }
    if (['full', 'conversations'].includes(smokeScope)) {
    const defaultMode = 'select[aria-label="新对话默认模式"]';
    const pickDefaultMode = async (mode) => {
      await cdp.evaluate(`(() => { const control = document.querySelector(${JSON.stringify(defaultMode)}); control.value = ${JSON.stringify(mode)}; control.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await waitFor(async () => (await readPreferences()).defaultMode === mode, `saved ${mode} mode preference`);
    };
    const chatAction = async (selector, action) => {
      await cdp.evaluate(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }))`);
      await clickControl(cdp, `.workspace-context-menu [data-action="${action}"]`);
    };
    await openView(cdp, '设置');
    await clickByText(cdp, '.settings-category', '常规');
    await waitFor(() => cdp.evaluate(`Boolean(document.querySelector(${JSON.stringify(defaultMode)}))`), 'default work mode setting');
    assert.deepEqual(await cdp.evaluate(`[...document.querySelector(${JSON.stringify(defaultMode)}).options].map(option => [option.value, option.textContent.trim()])`),
      [['answer', '问答'], ['plan', '规划'], ['code', '编程'], ['office', '办公']]);
    for (const mode of ['code', 'office', 'answer', 'plan']) await pickDefaultMode(mode);
    const imported = (await readLibrary()).conversations.find(chat => chat.title === '导入的历史对话');
    assert.ok(imported, 'The legacy migration must produce a stored conversation.');
    const importedCard = `.history-card[data-chat-id=${JSON.stringify(imported.id)}]`;
    const importedTitle = `${importedCard} .history-open strong`;
    const titles = () => cdp.evaluate("[...document.querySelectorAll('.history-open strong')].map(title => title.textContent.trim())");
    const draft = '规划草稿：中文与 emoji 🚀';
    await newChat(cdp);
    await waitFor(() => cdp.evaluate(startScreen), 'new chat welcome and composer');
    await replaceFocusedText(cdp, composer, draft);
    await openView(cdp, '最近');
    await waitFor(() => cdp.evaluate(`Boolean(document.querySelector(${JSON.stringify(importedCard)}))`), 'imported conversation visible');
    assert.deepEqual(await titles(), [imported.title], 'An unsent draft must stay out of the recent list.');
    assert.deepEqual((await readLibrary()).conversations.map(chat => chat.id), [imported.id]);
    await openView(cdp, '主页');
    await waitFor(() => cdp.evaluate(`document.querySelector(${JSON.stringify(composer)})?.value === ${JSON.stringify(draft)}`), 'unsent draft after navigation');
    await openView(cdp, '最近');
    await chatAction(importedCard, 'rename');
    await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.workspace-action-dialog'))"), 'rename dialog');
    await replaceFocusedText(cdp, '.workspace-action-dialog [aria-label="新名称"]', '测试规划记录');
    await clickControl(cdp, '.workspace-action-dialog .primary-button');
    await waitFor(() => cdp.evaluate(`!document.querySelector('.workspace-action-dialog') && document.querySelector(${JSON.stringify(importedTitle)})?.textContent === '测试规划记录'`), 'conversation rename');
    await chatAction(importedCard, 'pin');
    await waitFor(async () => (await readLibrary()).conversations.some(chat => chat.id === imported.id && chat.title === '测试规划记录' && chat.pinned), 'conversation pin');
    await replaceFocusedText(cdp, 'input[aria-label="搜索对话"]', '不存在的关键词');
    await waitFor(() => cdp.evaluate("document.querySelectorAll('.history-card').length === 0 && Boolean(document.querySelector('.history-empty'))"), 'empty conversation search');
    await replaceFocusedText(cdp, 'input[aria-label="搜索对话"]', '测试规划');
    await waitFor(async () => (await titles()).join() === '测试规划记录', 'filtered conversation search result');
    await clickControl(cdp, `${importedCard} .history-open`);
    await waitFor(() => cdp.evaluate("document.querySelector('.message-list')?.textContent.includes('旧版中文对话')"), 'reopen filtered conversation');
    await openView(cdp, '设置');
    await clickByText(cdp, '.settings-category', '常规');
    await pickDefaultMode('office');
    await clickByText(cdp, '.settings-category', '工作台与标签');
    await clickControl(cdp, '[role="switch"][aria-label="收起左侧导航"][aria-checked="false"]');
    await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.app-shell.rail-collapsed'))"), 'collapsed navigation');
    await clickControl(cdp, '[role="switch"][aria-label="收起左侧导航"][aria-checked="true"]');
    await waitFor(() => cdp.evaluate("!document.querySelector('.app-shell.rail-collapsed')"), 'expanded navigation');
    await newChat(cdp);
    await waitFor(() => cdp.evaluate(startScreen), 'office chat welcome and composer');
    assert.equal(await fs.readFile(path.join(profileRoot, 'conversation.json'), 'utf8'), legacyHistory, 'Legacy source must remain intact.');
    await cdp.command('Page.reload');
    await waitFor(() => cdp.evaluate("document.querySelector('.message-list')?.textContent.includes('旧版中文对话')"), 'stored conversation after reload');
    await openView(cdp, '设置');
    await clickByText(cdp, '.settings-category', '常规');
    await waitFor(() => cdp.evaluate(`document.querySelector(${JSON.stringify(defaultMode)})?.value === 'office'`), 'office default preference after reload');
    await openView(cdp, '最近');
    await waitFor(async () => (await titles()).join() === '测试规划记录', 'renamed conversation after reload');
    assert.ok((await readLibrary()).conversations.some(chat => chat.id === imported.id && chat.pinned));
    await chatAction(importedCard, 'delete');
    await clickControl(cdp, '.workspace-action-dialog .danger-button');
    await waitFor(async () => (await titles()).length === 0 && (await readLibrary()).conversations.length === 0, 'confirmed deletion persisted');
    assert.equal(await fs.readFile(path.join(profileRoot, 'conversation.json'), 'utf8'), legacyHistory, 'Deleting a migrated record must leave the original data intact.');
    console.log('Verified recent-list isolation for unsent drafts, migrated conversation actions and preference reload.');

    if (smokeScope === 'full') {
    await clickByText(cdp, '.project-item', path.basename(fixtureRoot));
    const fixturePath = await fs.realpath(fixtureRoot);
    await waitFor(async () => {
      const state = await cdp.evaluate('window.scodex.getAppState()');
      return state.workspaceRoot === fixturePath && Boolean(state.activeProjectId);
    }, 'test project selected for file operations');
    await openView(cdp, '文件与代码');
    await waitFor(() => cdp.evaluate("document.querySelector('.file-workspace')?.textContent.includes('文件')"), 'file workspace');

    const createdFile = path.join(fixtureRoot, 'untitled.js');
    await clickByText(cdp, '.file-view .heading-actions .primary-button', '新建文件');
    let fileNotice = '';
    try {
      await confirmCreateFileDialog(applicationPid, createdFile);
      await waitFor(async () => {
        const state = await cdp.evaluate("({ editor: Boolean(document.querySelector('.file-view .cm-content')), label: document.querySelector('.editor-file-label')?.textContent.trim(), notice: document.querySelector('.toast')?.textContent })");
        if (state.notice) fileNotice = state.notice;
        return state.editor && state.label === path.basename(createdFile);
      }, 'new file in built-in editor');
    } catch (error) {
      const files = await fs.readdir(fixtureRoot);
      const audit = await fs.readFile(path.join(profileRoot, 'permission-audit.jsonl'), 'utf8').catch(() => '');
      const decisions = audit.trim().split('\n').filter(line => line.includes('"operation":"file-write"'));
      console.error('Create File diagnostics:', JSON.stringify({ fileNotice, files, decisions }));
      throw error;
    }
    assert.equal(await fs.readFile(createdFile, 'utf8'), '');
    await replaceFocusedText(cdp, '.cm-content', updatedCode);
    await clickByText(cdp, '.file-view .save-button', '保存');
    await waitFor(async () => (await fs.readFile(createdFile, 'utf8')) === updatedCode, 'saved editor file');
    assert.equal(await fs.readFile(codeFile, 'utf8'), originalCode, 'Existing fixture file was not changed.');

    await clickByText(cdp, '.file-tree-item', 'table-check.csv');
    await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.spreadsheet input[aria-label=\"B2\"]'))"), 'CSV table grid');
    await replaceFocusedText(cdp, '.spreadsheet input[aria-label="B2"]', updatedCell);
    await clickByText(cdp, '.table-view .tool-heading .primary-button', '保存');
    await waitFor(() => cdp.evaluate("document.querySelector('.toast')?.textContent.includes('表格已保存') && !document.querySelector('.table-dimensions .dirty-dot')"), 'CSV save completion in UI');
    await waitFor(async () => (await fs.readFile(csvFile, 'utf8')).includes(updatedCell), 'saved CSV cell');
    await clickByText(cdp, '.attach-table', '附加到对话');
    await waitFor(() => cdp.evaluate("document.querySelector('.composer-attachment-list .chat-file-card strong')?.textContent === 'table-check.csv'"), 'table context attachment');
    assert.equal(await cdp.evaluate("Boolean(document.querySelector('.composer-attachment-list .chat-file-card')?.textContent.includes('表格快照'))"), true);
    await clickControl(cdp, '.composer-attachment-list [aria-label="移除附件 table-check.csv"]');
    await waitFor(() => cdp.evaluate("!document.querySelector('.composer-attachment-list')"), 'table context removed');

    await openView(cdp, '文件与代码');
    await clickByText(cdp, '.file-tree-item', 'table-check.xlsx');
    await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.spreadsheet input[aria-label=\"B2\"]'))"), 'XLSX table grid');
    await replaceFocusedText(cdp, '.spreadsheet input[aria-label="B2"]', '42');
    await clickByText(cdp, '.table-view .tool-heading .primary-button', '保存');
    await waitFor(async () => {
      const savedWorkbook = new ExcelJS.Workbook();
      await savedWorkbook.xlsx.readFile(xlsxFile);
      return savedWorkbook.getWorksheet('Smoke').getCell('B2').value === 42;
    }, 'saved XLSX cell');

    await openView(cdp, '文件与代码');
    await clickByText(cdp, '.file-tree-item', 'image-check.png');
    await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.image-canvas')?.width === 2 && document.querySelector('.image-canvas')?.height === 1)"), 'image canvas render');
    await clickByText(cdp, '.image-controls button', '右转');
    await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.image-canvas')?.width === 1 && document.querySelector('.image-canvas')?.height === 2)"), 'image rotation');
    await openView(cdp, '主页');
    await openView(cdp, '图片');
    await waitFor(() => cdp.evaluate("document.querySelector('.image-canvas')?.width === 1 && document.querySelector('.image-canvas')?.height === 2"), 'image canvas restoration after navigation');
    const exportedImage = path.join(fixtureRoot, 'exported.png');
    await cdp.evaluate(`(async () => { const canvas = document.querySelector('.image-canvas'); const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png')); return window.scodex.saveBinaryFile(${JSON.stringify(exportedImage)}, new Uint8Array(await blob.arrayBuffer())); })()`);
    const imageBytes = await fs.readFile(exportedImage);
    assert.equal(imageBytes.readUInt32BE(16), 1);
    assert.equal(imageBytes.readUInt32BE(20), 2);

    await openView(cdp, '技能');
    await clickByText(cdp, '.skills-center-open', smokeSkillName);
    await waitFor(() => cdp.evaluate(`document.querySelector('.skill-detail-head h2')?.textContent === ${JSON.stringify(smokeSkillName)}`), 'skill detail');
    await clickByText(cdp, '.skill-detail-actions .primary-button', '设为本轮技能');
    await openView(cdp, '主页');
    await clickControl(cdp, 'button[aria-label="添加工具和上下文"]');
    await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.composer-installed-skill .composer-item-check'))"), 'active skill in composer menu');
    await clickByText(cdp, '.composer-installed-skill', smokeSkillName);
    await clickControl(cdp, 'button[aria-label="添加工具和上下文"]');
    assert.equal(await cdp.evaluate("Boolean(document.querySelector('.composer-installed-skill .composer-item-check'))"), false, 'Skill can be deselected');
    await clickControl(cdp, 'button[aria-label="添加工具和上下文"]');
    }
    } else if (!['workbench-changes', 'shell', 'polish', 'composer', 'composer-finish'].includes(smokeScope)) {
      await newChat(cdp);
      await waitFor(() => cdp.evaluate(startScreen), 'new chat welcome after startup');
      await openView(cdp, '设置');
      await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.settings-detail'))"), 'settings after review fixes');
    }

    if (!['layout', 'workbench-changes', 'shell', 'polish', 'composer', 'composer-finish'].includes(smokeScope)) {
    await cdp.evaluate("Promise.all([window.scodex.savePreferences({ defaultMode: 'code' }), window.scodex.savePreferences({ railCollapsed: true })])");
    const concurrentPreferences = JSON.parse(await fs.readFile(path.join(profileRoot, 'settings.json'), 'utf8')).preferences;
    assert.equal(concurrentPreferences.defaultMode, 'code');
    assert.equal(concurrentPreferences.railCollapsed, true);
    await cdp.evaluate("window.scodex.savePreferences({ defaultMode: 'answer', railCollapsed: false })");
    await waitForHistorySaved(cdp, profileRoot, 'new conversation saved before intentional renderer reload');
    await cdp.command('Page.reload');
    await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.assistant-view') && !document.querySelector('.app-shell.rail-collapsed'))"), 'expanded navigation reloaded');
    await newChat(cdp);
    await waitFor(() => cdp.evaluate(startScreen), 'fresh unsent conversation after reload');
    assert.equal((await readPreferences()).defaultMode, 'answer', 'Default answer mode must survive reload.');
    }

    if (smokeScope === 'layout') {
      await cdp.command('Emulation.setDeviceMetricsOverride', { width: 1064, height: 660, deviceScaleFactor: 1, mobile: false });
      await waitFor(() => cdp.evaluate('innerWidth === 1064 && innerHeight === 660'), 'minimum desktop renderer viewport');
      for (const label of ['主页', '文件与代码', '图片', '表格', '技能', '最近', '设置']) {
        await openView(cdp, label);
        await cdp.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        const overflow = await cdp.evaluate("[...document.querySelectorAll('.tool-heading button, .composer-box, .dashboard, .settings-detail, .history-search')].map(element => ({ label: element.textContent.slice(0, 24), right: element.getBoundingClientRect().right, left: element.getBoundingClientRect().left })).filter(item => item.right > innerWidth + 1 || item.left < -1)");
        assert.deepEqual(overflow, [], `Controls outside the minimum desktop viewport in ${label}`);
      }
      await cdp.command('Emulation.clearDeviceMetricsOverride');
      await openView(cdp, '主页');
      console.log('Renderer viewport layout checks passed for all seven views at 1064 x 660 (native window resize was not available).');
    }

    if (['full', 'shell'].includes(smokeScope)) {
      await require('./shell-checks.cjs')({ cdp, createCdp, clickByText, clickControl, openView, newChat, waitForHistorySaved, startScreen, replaceFocusedText, waitFor, profileRoot, releaseRoot: evidenceRoot, port, stopProcessTree, applicationPid });
    }

    const captureEvidence = async (name) => {
      await cdp.evaluate("document.querySelector('button[aria-label=\"关闭提示\"]')?.click()");
      await cdp.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
      const screenshot = await cdp.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      await fs.writeFile(name ? path.join(evidenceRoot, name) : screenshotPath, Buffer.from(screenshot.data, 'base64'));
    };
    if (smokeScope === 'polish') await require('./finish-checks.cjs')({ cdp, clickByText, replaceFocusedText, waitFor, profileRoot, stopProcessTree });
    if (smokeScope === 'composer') await require('./composer-checks.cjs')({ cdp, socket, clickControl, openView, newChat, clickByText, replaceFocusedText, waitFor, profileRoot, fixtureRoot, codeFile, originalCode, captureEvidence });
    if (smokeScope === 'composer-finish') {
      await newChat(cdp);
      await clickControl(cdp, 'button[aria-label="添加工具和上下文"]');
      await clickControl(cdp, '.composer-goal-entry');
      await replaceFocusedText(cdp, '#composer-goal', '收尾验证：目标与中文草稿保存 🚀');
      await clickByText(cdp, '.composer-goal-form button', '保存目标');
      await waitFor(async () => (await readLibrary()).composerDraft?.goal === '收尾验证：目标与中文草稿保存 🚀', 'goal persisted in final package');
      await cdp.evaluate("document.querySelector('button[aria-label=\"添加工具和上下文\"]').click()");
      await waitFor(() => cdp.evaluate("Boolean(document.querySelector('.composer-popover'))"), 'final package menu');
    }

    const boundaryError = await cdp.evaluate(`window.scodex.readTextFile(${JSON.stringify(path.join(projectRoot, 'package.json'))}).then(() => '', error => error.message)`);
    assert.match(boundaryError, /工作区/, 'Files outside the chosen workspace must be rejected.');
    await waitForHistorySaved(cdp, profileRoot, 'final history save');
    if (smokeScope !== 'composer') await captureEvidence();

    if (skipNativeClose) {
      console.log('Native close and close-time draft flush skipped: the candidate has no native window handle; scoped cleanup will stop this test process.');
    } else {
      const closingDraft = '关闭前的草稿需要完整保存 🚀';
      const closeSignalFile = path.join(fixtureRoot, 'close-signal.json');
      await cdp.evaluate(`window.scodex.onPrepareClose(() => { window.scodex.saveTextFile(${JSON.stringify(closeSignalFile)}, JSON.stringify({ prepareClose: true, draft: document.querySelector('textarea')?.value, saveState: document.querySelector('.history-save-state')?.textContent })); })`);
      nativeCloser = await prepareNativeCloser();
      await replaceFocusedText(cdp, 'textarea[aria-label="输入工作内容"]', closingDraft);
      await nativeCloser.close(applicationPid);
      await waitFor(() => !isAlive(applicationPid), 'native app close after history flush', 10_000).catch(async (error) => {
        console.error('Native-close diagnostic signal:', await fs.readFile(closeSignalFile, 'utf8').catch(() => 'not recorded'));
        const diagnosticLibrary = JSON.parse(await fs.readFile(path.join(profileRoot, 'conversations.json'), 'utf8'));
        console.error('Native-close persisted draft:', JSON.stringify(diagnosticLibrary.composerDraft?.text ?? diagnosticLibrary.conversations.find(chat => chat.id === diagnosticLibrary.activeId)?.draft));
        const { execFileSync } = require('node:child_process');
        console.error('Native-close windows:', execFileSync('powershell.exe', ['-NoLogo','-NoProfile','-NonInteractive','-Command', `$testProcess=Get-Process -Id ${applicationPid}; $testProcess | Select-Object Id,MainWindowTitle,MainWindowHandle,Responding | ConvertTo-Json -Compress`], {windowsHide:true,encoding:'utf8'}).trim());
        throw error;
      });
      console.log('Native-close signal:', await fs.readFile(closeSignalFile, 'utf8').catch(() => 'prepare-close signal not recorded'));
      const closedLibrary = JSON.parse(await fs.readFile(path.join(profileRoot, 'conversations.json'), 'utf8'));
      if (smokeScope === 'composer-finish') assert.equal(closedLibrary.composerDraft?.goal, '收尾验证：目标与中文草稿保存 🚀');
      if (['full', 'conversations'].includes(smokeScope)) {
        assert.equal(closedLibrary.composerDraft?.text, closingDraft, 'The unsent draft must be saved by native close.');
        assert.equal(closedLibrary.composerDraft?.mode, 'answer');
        assert.equal(closedLibrary.conversations.length, 0, 'Closing the unsent draft must not create a history entry.');
      } else {
        assert.equal(closedLibrary.composerDraft?.text ?? closedLibrary.conversations.find(chat => chat.id === closedLibrary.activeId)?.draft, closingDraft);
      }
    }

    console.log(smokeScope === 'workbench-changes'
      ? 'Workbench changes passed on the packaged 1.0.4 executable: scheduled task state and failed-run persistence, local plugin/Skills inventory and toggle, project switching after full restart, legacy conversation preservation, and assistant start-screen viewport checks.'
      : smokeScope === 'composer-finish'
      ? 'Composer finish passed: goal persistence, menu, workspace boundary, native close and Unicode draft readback.'
      : smokeScope === 'composer'
      ? `Composer scope passed: actual EXE tools, files/folders/search, skills, plan/goal persistence, permission enforcement, keyboard/outside dismissal and viewport/font checks. ${skipNativeClose ? 'Native close/draft flush skipped; scoped cleanup follows.' : 'Native close/draft flush and cleanup complete.'}`
      : smokeScope === 'layout'
      ? 'Layout scope passed: seven renderer views at 1064 x 660, startup, workspace boundary and native close/draft flush. Preference and file/table/image/skill results are reused from their accepted scopes.'
      : smokeScope === 'polish'
      ? 'Final polish scope passed: real interactive terminal process and cleanup, actual Microsoft YaHei glyphs, 20px settings viewport, workspace boundary, native close/draft flush and final screenshot. Other accepted shell and local workflow results are reused.'
      : smokeScope === 'shell'
      ? 'Shell scope passed: activity rail, tab lifecycle and real isolated web content, categorized settings/search/preferences, single settings entry, Microsoft YaHei and desktop layout.'
      : smokeScope === 'full'
      ? 'Electron portable EXE checks passed: legacy migration, conversation CRUD/search/pin/drafts, four modes, settings/reload, code/CSV/XLSX save with readback, table context, image rotation/canvas export, skills, workspace boundary, concurrent preferences and native close/draft flush.'
      : `${smokeScope === 'conversations' ? 'Conversation regression and refinement' : 'Refinement'} checks passed: legacy load, dashboard/settings, concurrent preference merge/readback/reload, workspace boundary and native close/draft flush. Previous unchanged file/table/image/skill results remain valid.`);
    console.log('External file-open dialogs and real model generation are not exercised by this smoke.');
    console.log(`Executable: ${executable}`);
    console.log(`Visual QA screenshot: ${screenshotPath}`);
  } catch (error) {
    primaryError = error;
    if (socket?.readyState === WebSocket.OPEN) {
      const diagnostic = await cdp.evaluate("({ activeView: document.querySelector('.breadcrumb')?.textContent, search: document.querySelector('input[aria-label=\"搜索对话\"]')?.value, titles: [...document.querySelectorAll('.history-open strong')].map(item => item.textContent), focus: document.activeElement?.outerHTML.slice(0, 500), buttons: [...document.querySelectorAll('.tool-heading button')].map(item => ({ label: item.textContent, disabled: item.disabled })), notice: document.querySelector('.toast')?.textContent })").catch(() => null);
      if (smokeScope.startsWith('composer')) {
        const details = await cdp.evaluate(`({ panel: document.querySelector('.composer-popover, .settings-detail-heading, dialog[open]')?.innerText.slice(0,1500),
          activeChat: document.querySelector('button[data-chat-id][aria-current=true]')?.dataset.chatId,
          goal: document.querySelector('.composer-goal-run-bar')?.innerText, composer: document.querySelector('.composer-box')?.innerText.slice(-400),
          error: document.querySelector('.toast, .composer-menu-error')?.innerText })`).catch(() => null);
        console.error('Composer diagnostic:', JSON.stringify(details));
        const image = await cdp.command('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false}).catch(() => null);
        if (image?.data) await fs.writeFile(path.join(evidenceRoot, 'composer-failure.png'), Buffer.from(image.data, 'base64'));
      }
      console.error('Failure UI state:', JSON.stringify(diagnostic));
    }
    throw error;
  } finally {
    const cleanupErrors = [];
    if (browserSocket?.readyState === WebSocket.OPEN) await browserCdp.command('Browser.close').catch(() => {});
    if (socket?.readyState === WebSocket.OPEN) socket.close();
    if (browserSocket?.readyState === WebSocket.OPEN) browserSocket.close();
    try { await stopProcessTree([applicationPid, child?.pid, nativeCloser?.child.pid]); } catch (error) { cleanupErrors.push(error); }
    for (const [directory, parent] of [[fixtureRoot, workspaceRoot], [tempRoot, os.tmpdir()]]) {
      try {
        const resolved = await fs.realpath(directory).catch(error => { if (error.code !== 'ENOENT') throw error; });
        if (!resolved) continue;
        assert.equal(resolved, path.join(await fs.realpath(parent), smokeId), 'Only remove this run\'s fixture directory');
        await fs.rm(resolved, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
      }
      catch (error) { cleanupErrors.push(error); }
    }
    if (cleanupErrors.length) {
      const cleanupError = new AggregateError(cleanupErrors, 'Smoke-test cleanup failed.');
      if (primaryError) console.error(cleanupError);
      else throw cleanupError;
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
