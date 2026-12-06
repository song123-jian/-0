const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { connect, wait } = require('./agent-workflow-ui.cjs');

const executable = path.normalize(process.argv[2] || '.');
assert.equal(process.platform, 'win32');
assert.ok(path.isAbsolute(executable) && /[\\/]candidate-r\d+[\\/]win-unpacked[\\/][^\\/]+\.exe$/i.test(executable), 'Use an isolated packaged candidate');
const version = require('../package.json').version;
const report = { executable, version, environment: `${os.platform()} ${os.release()} ${os.arch()}`, checks: [] };
const run = promisify(execFile);
const quote = JSON.stringify;
const ps = text => "'" + text.replaceAll("'", "''") + "'";
const row = '[...document.querySelectorAll(".settings-row")].find(e=>e.querySelector("strong")?.textContent==="登录时启动")';
let fixture, profile, name, app, socket, page;

function note(scenario, evidence) {
  report.checks.push({ scenario, status: '成功', evidence });
  console.log(`PASS ${scenario}`);
}

async function windows(script, timeout = 8000) {
  const input = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)\n" + script;
  const { stdout } = await run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(input, 'utf16le').toString('base64')], { windowsHide: true, timeout });
  return stdout.trim();
}

async function registry(action = '') {
  return JSON.parse(await windows(String.raw`
$root=[Microsoft.Win32.Registry]::CurrentUser
$run=$root.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Run',$${Boolean(action)})
$approved=$root.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run',$${Boolean(action)})
$value=${ps(name)}
try {
  $command=if($run){$run.GetValue($value)}else{$null}
  if(${ps(action)} -ne '') {
    if($command -and (!$command.Contains(${ps(executable)}) -or !$command.Contains(${ps(profile)}))) { throw 'Startup entry does not target this test fixture' }
    if(${ps(action)} -eq 'disable') {
      if(!$command -or !$approved) { throw 'Test startup entry is unavailable' }
      $disabled=[byte[]]::new(12); $disabled[0]=3
      [BitConverter]::GetBytes([DateTime]::UtcNow.ToFileTimeUtc()).CopyTo($disabled,4)
      $approved.SetValue($value,$disabled,[Microsoft.Win32.RegistryValueKind]::Binary)
    } elseif(${ps(action)} -eq 'remove') {
      if($run){$run.DeleteValue($value,$false)}
      if($approved){$approved.DeleteValue($value,$false)}
    }
  }
  $state=if($approved){$approved.GetValue($value)}else{$null}
  @{ command=if($run){$run.GetValue($value)}else{$null}; approval=if($state){[int]$state[0]}else{$null} } | ConvertTo-Json -Compress
} finally { if($run){$run.Dispose()}; if($approved){$approved.Dispose()} }
`));
}

function button(label) {
  return `(${row}) && [...(${row}).querySelectorAll('button')].find(e=>e.textContent.trim()===${quote(label)})`;
}

async function click(expression) {
  const point = await wait(() => page.evaluate(`(() => {
    const target=${expression};
    if (!target?.getClientRects().length || target.disabled) return false;
    target.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r=target.getBoundingClientRect(), x=r.x+r.width/2,y=r.y+r.height/2;
    if (!target.contains(document.elementFromPoint(x,y))) return false;
    return {x,y};
  })()`), 'Visible clickable control');
  await page.command('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
  await page.command('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
}

async function launch(startupArgument) {
  const portFile = path.join(profile, 'DevToolsActivePort');
  await fs.rm(portFile, { force: true });
  const isolated = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(OPENAI|CODEX|SCODEX|CHATGPT|AZURE_OPENAI|PORTABLE_EXECUTABLE)_|KEY|TOKEN|COOKIE|SECRET|PASSWORD|AUTH|PROXY/i.test(key)));
  app = spawn(executable, [startupArgument, '--remote-debugging-port=0', '--disable-gpu'], {
    windowsHide: true, stdio: 'ignore', env: { ...isolated, SCODEX_REFERENCE_HOME: path.join(fixture, 'ref'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'rules'), HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1' },
  });
  await new Promise((resolve, reject) => { app.once('spawn', resolve); app.once('error', reject); });
  const port = await wait(async () => Number((await fs.readFile(portFile, 'utf8')).split(/\r?\n/, 1)[0]), 'Isolated DevTools port');
  const target = await wait(async () => (await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json()))
    .find(item => item.type === 'page' && item.url.startsWith('file:')), 'Actual packaged workbench');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket);
  await wait(() => page.evaluate('document.querySelectorAll("[data-project-id]").length === 2'), 'Two project fixtures');
  assert.equal(await page.evaluate('window.scodex.getAppState().then(state=>state.version)'), version);
}

async function stop() {
  const exited = () => app.exitCode !== null || app.signalCode !== null;
  try {
    if (app?.pid && !exited()) {
      if (page) await page.evaluate('window.scodex.quitApp()').catch(() => {});
      try { await wait(exited, 'Candidate exit', 9000); }
      catch (error) { app.kill(); await wait(exited, 'Isolated candidate stopped', 5000); throw error; }
    }
  } finally { socket?.close(); socket = null; page = null; }
}

async function settings(project) {
  if (await page.evaluate('Boolean(document.querySelector(".settings-category-list"))')) await click('document.querySelector(\'[aria-label="主页"]\')');
  const projectButton = `document.querySelector('[data-project-id="${project}"]')`;
  await click(projectButton);
  await wait(() => page.evaluate(`${projectButton}?.getAttribute('aria-current') === 'true'`), `Project ${project}`);
  await click('document.querySelector(".settings-activity")');
  await wait(() => page.evaluate(`Boolean(${row})`), 'General startup setting');
}

async function status(label) {
  await wait(async () => {
    const actual = await page.evaluate(`(${row})?.textContent`);
    if (!actual?.includes(label)) throw new Error(actual || 'Setting unavailable');
    return page.evaluate(`(${row})?.querySelector('[role="status"]')?.textContent===${quote(label)}`);
  }, `Startup UI should show ${label}`, 7000);
  assert.equal(await page.evaluate(`Boolean(${button('启用登录启动')})`), label === '尚未登记');
}

async function openSystemSettings() {
  await click(button('打开“启动应用”'));
  const pageSeen = await windows(`
Add-Type -AssemblyName UIAutomationClient; Add-Type -AssemblyName UIAutomationTypes
$root=[Windows.Automation.AutomationElement]::RootElement
$all=[Windows.Automation.Condition]::TrueCondition
$deadline=[DateTime]::UtcNow.AddSeconds(12)
do {
  $ids=@((Get-Process -Name SystemSettings,ApplicationFrameHost -ErrorAction SilentlyContinue).Id)
  foreach($window in $root.FindAll([Windows.Automation.TreeScope]::Children,$all)) {
    if($window.Current.ProcessId -notin $ids -or $window.Current.IsOffscreen) { continue }
    foreach($element in $window.FindAll([Windows.Automation.TreeScope]::Descendants,$all)) {
      if($element.Current.Name -in @('启动','启动应用','Startup','Startup apps') -and !$element.Current.IsOffscreen) { 'startup'; exit 0 }
    }
  }
  Start-Sleep -Milliseconds 175
} while([DateTime]::UtcNow -lt $deadline)
throw 'The native Windows Startup Apps page was not observed'
`, 18000);
  assert.equal(pageSeen, 'startup');
}

async function hash(file) {
  const sha = createHash('sha256');
  for await (const chunk of createReadStream(file)) sha.update(chunk);
  return sha.digest('hex');
}

async function main() {
  await fs.access(executable);
  const tempRoot = await fs.realpath(os.tmpdir());
  fixture = await fs.mkdtemp(path.join(tempRoot, 'sdx-login-'));
  profile = path.join(fixture, 'p 甲');
  const argument = '--user-data-dir=' + profile;
  name = 'Scodex-Workbench-' + createHash('sha256').update([executable, argument].join('\0').toLowerCase()).digest('hex').slice(0, 24);
  const projects = ['alpha', 'beta'].map(id => ({ id, name: id, path: path.join(fixture, id) }));
  let ownsRegistration = false;
  try {
    await Promise.all([profile, ...projects.map(project => project.path)].map(directory => fs.mkdir(directory, { recursive: true })));
    await fs.writeFile(path.join(profile, 'settings.json'), quote({ workspaceRoot: projects[0].path, activeProjectId: 'alpha', projects, preferences: { browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'keyboardOnly' } }));
    assert.deepEqual(await registry(), { command: null, approval: null });
    ownsRegistration = true;
    await launch(argument);
    await settings('alpha'); await status('尚未登记');
    assert.deepEqual(await registry(), { command: null, approval: null });
    await click(button('启用登录启动')); await status('开启');
    const enabled = await registry();
    assert.ok(enabled.approval === null || (enabled.approval & 1) === 0);
    const parts = enabled.command.match(/^"([^"]+)" "([^"]+)"$/);
    assert.deepEqual(parts?.slice(1), [executable, argument], 'Registered command must preserve the executable and spaced profile path');
    note('首次显式启用，Windows 登记候选程序和带空格的数据目录', { optIn: true, registeredByApplication: true, correctExecutable: true, quotedProfile: true });

    await stop(); await launch(parts[2]);
    await settings('beta'); await status('开启');
    assert.deepEqual(await registry(), enabled);
    note('重启后另一项目显示同一 Windows 启动状态', { projects: ['alpha', 'beta'], registeredArgumentUsed: true, registryUnchanged: true });

    await openSystemSettings();
    note('原按钮打开 Windows 的启动应用页', { nativePageObserved: true });
    const disabled = await registry('disable');
    assert.equal(disabled.command, enabled.command); assert.equal(disabled.approval, 3);
    await page.command('Page.bringToFront');
    // The system-side approval is real; send a renderer focus event to make the return deterministic.
    await page.evaluate('window.dispatchEvent(new Event("focus"))'); await status('关闭');
    await stop(); await launch(argument);
    await settings('alpha'); await status('关闭');
    assert.deepEqual(await registry(), disabled);
    note('Windows 关闭后返回设置及重启均显示关闭', { actualStartupApproval: true, rendererFocusEvent: true, registryUnchangedAfterRestart: true });
  } finally {
    try { await stop(); }
    finally {
      if (ownsRegistration) {
        assert.deepEqual(await registry('remove'), { command: null, approval: null });
        report.startupEntryCleaned = true;
      }
      if (!app?.pid || app.exitCode !== null || app.signalCode !== null) {
        const resolved = await fs.realpath(fixture);
        assert.equal(path.dirname(resolved), tempRoot); assert.ok(path.basename(resolved).startsWith('sdx-login-'));
        await fs.rm(resolved, { recursive: true });
        report.fixtureCleaned = true;
      }
    }
  }
  report.hashes = { exe: await hash(executable), asar: await hash(path.join(path.dirname(executable), 'resources', 'app.asar')) };
  report.status = '成功';
  const output = await fs.mkdtemp(path.resolve(__dirname, '../release/round-1.3.81/login-startup-ui-'));
  const evidence = path.join(output, 'actual-ui.json');
  await fs.writeFile(evidence, quote(report, null, 2) + '\n', { flag: 'wx' });
  console.log(evidence);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
