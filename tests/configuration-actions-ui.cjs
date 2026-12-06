const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { connect, wait } = require('./agent-workflow-ui.cjs');

const [candidate, cli] = process.argv.slice(2);
assert.ok(candidate && cli && path.isAbsolute(candidate) && path.isAbsolute(cli), 'Pass the absolute candidate EXE and CLI paths');
const executable = path.normalize(candidate);
const version = require('../package.json').version;
const round = path.resolve(__dirname, '../release/round-1.3.81');
const report = { executable, version, environment: `${os.platform()} ${os.release()} ${os.arch()}`, checks: [] };
const run = promisify(execFile);
const quote = JSON.stringify;
const ps = text => "'" + text.replaceAll("'", "''") + "'";
const json = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const scopeSelector = '[aria-label="配置范围"]';
let app, socket, page, profile, configHome, fixture;

function note(name, evidence) {
  report.checks.push({ name, status: '成功', evidence });
  console.log(`PASS ${name}`);
}

async function click(selector, title) {
  const clicked = await page.evaluate(`(() => {
    const button = [...document.querySelectorAll(${quote(selector)})].find(node => ${title ? `node.textContent.trim() === ${quote(title)}` : 'true'});
    if (!button?.getClientRects().length || button.disabled) return false;
    button.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    button.click();
    return true;
  })()`);
  assert.equal(clicked, true, `Interactive control unavailable: ${title || selector}`);
}

async function launch() {
  const portFile = path.join(profile, 'DevToolsActivePort');
  await fs.rm(portFile, { force: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(OPENAI|CODEX|SCODEX|CHATGPT|AZURE_OPENAI)_|KEY|TOKEN|COOKIE|SECRET|PASSWORD|AUTH|PROXY/i.test(key)));
  app = spawn(executable, ['--remote-debugging-port=0', `--user-data-dir=${profile}`, `--scodex-home=${configHome}`, '--disable-gpu'], {
    windowsHide: true, stdio: 'ignore', env: {
      ...env, SCODEX_REFERENCE_HOME: path.join(fixture, 'reference'), SCODEX_REFERENCE_AGENTS_HOME: path.join(fixture, 'rules'),
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', ALL_PROXY: 'http://127.0.0.1:1',
    },
  });
  await new Promise((resolve, reject) => { app.once('spawn', resolve); app.once('error', reject); });
  const port = await wait(async () => Number((await fs.readFile(portFile, 'utf8')).split(/\r?\n/, 1)[0]), 'Isolated Electron debug port');
  const target = await wait(async () => (await fetch(`http://127.0.0.1:${port}/json/list`).then(value => value.json()))
    .find(value => value.type === 'page' && value.url.startsWith('file:')), 'Actual main window', 120_000);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  page = connect(socket);
  await wait(() => page.evaluate('document.querySelectorAll("[data-project-id]").length === 2'), 'Two projects visible');
  assert.equal(await page.evaluate('window.scodex.getAppState().then(state => state.version)'), version);
}

async function stop() {
  const exited = () => app.exitCode !== null || app.signalCode !== null;
  try {
    if (app?.pid && !exited()) {
      if (page) await page.evaluate('window.scodex.quitApp()').catch(() => {});
      try { await wait(exited, 'Candidate exit', 12_000); }
      catch (error) { app.kill(); await wait(exited, 'Candidate stopped', 5_000); throw error; }
    }
  } finally { socket?.close(); socket = null; page = null; }
}

async function settings(scope) {
  if (!await page.evaluate('Boolean(document.querySelector(".settings-category-list"))')) await click('.settings-activity');
  await wait(() => page.evaluate('Boolean(document.querySelector(".settings-category-list"))'), 'Settings navigation');
  await click('.settings-category', '配置');
  await wait(() => page.evaluate(`Boolean(document.querySelector(${quote(scopeSelector)}))`), 'Configuration scope visible');
  await page.evaluate(`(() => {
    const select = document.querySelector(${quote(scopeSelector)});
    if (select.value === ${quote(scope)}) return;
    select.value = ${quote(scope)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await wait(() => page.evaluate(`document.querySelector(${quote(scopeSelector)})?.value === ${quote(scope)}`), `Scope ${scope}`);
}

async function selectProject(id) {
  if (await page.evaluate('Boolean(document.querySelector(".settings-category-list"))')) await click('[aria-label="主页"]');
  const selector = `[data-project-id=${quote(id)}]`;
  await click(selector);
  await wait(() => page.evaluate(`document.querySelector(${quote(selector)})?.getAttribute('aria-current') === 'true'`), `Selected project ${id}`);
}

function windowsProbe(body) {
  const command = `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue';
Add-Type -AssemblyName UIAutomationClient; Add-Type -AssemblyName UIAutomationTypes;
$root=[Windows.Automation.AutomationElement]::RootElement
$all=[Windows.Automation.Condition]::TrueCondition
$children=[Windows.Automation.TreeScope]::Children
$descendants=[Windows.Automation.TreeScope]::Descendants
${body}`;
  return run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], { windowsHide: true, timeout: 22_000 });
}

async function openInNotepad(marker) {
  // Match the content of the fresh synthetic config, which distinguishes a
  // shared config from two identically named project files in actual Notepad.
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-Process -Name notepad -ErrorAction SilentlyContinue).Id'], { windowsHide: true, timeout: 5000 });
  const prior = stdout.split(/\s+/).filter(part => /^\d+$/.test(part)).map(Number);
  await click('.settings-configuration-toolbar button', '打开 config.toml');
  await windowsProbe(`
$prior=@(${prior.join(',')})
$deadline=[DateTime]::UtcNow.AddSeconds(14)
do {
  $ids=@((Get-Process -Name notepad -ErrorAction SilentlyContinue).Id)
  foreach($window in $root.FindAll($children,$all)) {
    if($window.Current.ProcessId -notin $ids){continue}
    foreach($element in $window.FindAll($descendants,$all)) {
      $pattern=$null; $text=''
      if($element.TryGetCurrentPattern([Windows.Automation.TextPattern]::Pattern,[ref]$pattern)){ $text=$pattern.DocumentRange.GetText(2048) }
      elseif($element.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern,[ref]$pattern)){ $text=$pattern.Current.Value }
      if(!$text -or !$text.Contains(${ps(marker)})){continue}
      $proc=Get-Process -Id $window.Current.ProcessId
      if($proc.Id -notin $prior -and $proc.MainWindowHandle -eq $window.Current.NativeWindowHandle -and $proc.MainWindowTitle.StartsWith('config.toml')) {
        [void]$proc.CloseMainWindow()
      }
      'opened'; exit 0
    }
  }
  Start-Sleep -Milliseconds 150
} while([DateTime]::UtcNow -lt $deadline)
throw 'Notepad did not display this configuration fixture'`);
}

async function confirmRepair() {
  await windowsProbe(`
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class RepairDialog { [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam); }'
$ownerId=${app.pid}
$dialogName=New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty,'重装工作空间工具')
$buttonName=New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty,'重新安装')
$deadline=[DateTime]::UtcNow.AddSeconds(14)
do {
  foreach($window in $root.FindAll($children,$all)) {
    if($window.Current.ProcessId -ne $ownerId){continue}
    $dialog=if($window.Current.Name -eq '重装工作空间工具'){$window}else{$window.FindFirst($descendants,$dialogName)}
    if(!$dialog -or $dialog.Current.ClassName -ne '#32770' -or !$dialog.Current.NativeWindowHandle){continue}
    $button=$dialog.FindFirst($descendants,$buttonName)
    if(!$button -or $button.Current.AutomationId -notmatch '^CommandButton_([0-9]+)$'){continue}
    [void][RepairDialog]::SendMessage([IntPtr]$dialog.Current.NativeWindowHandle,1126,[IntPtr]([int]$Matches[1]),[IntPtr]::Zero)
    'confirmed'; exit 0
  }
  Start-Sleep -Milliseconds 150
} while([DateTime]::UtcNow -lt $deadline)
throw 'Actual repair dialog not found for isolated candidate'`);
}

async function action(name, finish) {
  await click('.settings-row button', name);
  if (finish) await finish();
  return wait(() => page.evaluate(`(() => {
    const heading = document.querySelector('.settings-diagnostic-heading');
    return heading && /执行完成|未完成|已取消/.test(heading.textContent) && heading.closest('section').textContent;
  })()`), `${name} action completion`, 75_000);
}

async function main() {
  await Promise.all([fs.access(executable), fs.access(cli)]);
  const tempRoot = await fs.realpath(os.tmpdir());
  fixture = await fs.mkdtemp(path.join(tempRoot, 'scodex-config-actions-'));
  profile = path.join(fixture, 'profile'); configHome = path.join(fixture, 'shared profile');
  const projects = ['alpha', 'beta'].map(id => ({ id, name: id, path: path.join(fixture, 'project ' + id) }));
  const [alpha, beta] = projects;
  const config = id => id ? path.join(projects.find(project => project.id === id).path, '.codex', 'config.toml') : path.join(configHome, 'config.toml');
  const contents = id => `# Configuration fixture: ${path.basename(fixture)} ${id || 'shared'}\n`;
  const manifest = path.join(configHome, 'workspace-tools', 'active.json');
  const diagnostic = path.join(profile, 'codex-diagnostic.txt');
  const exe = path.join(configHome, 'bin', 'codex.exe');
  try {
    await Promise.all([profile, path.dirname(exe), ...projects.map(project => path.dirname(config(project.id)))].map(directory => fs.mkdir(directory, { recursive: true })));
    await fs.writeFile(path.join(profile, 'settings.json'), quote({ workspaceRoot: alpha.path, activeProjectId: alpha.id, projects, preferences: { browserPanelOpen: false, trayEnabled: false, closeConfirmation: 'keyboardOnly' } }));
    await fs.writeFile(config(), contents(), { flag: 'wx' });
    await fs.writeFile(config(alpha.id), contents(alpha.id), { flag: 'wx' });
    await launch();
    await settings('shared'); await openInNotepad(contents().trim());
    await settings('workspace'); await openInNotepad(contents(alpha.id).trim());
    await selectProject(beta.id); await settings('workspace');
    await click('.settings-configuration-toolbar button', '打开 config.toml');
    await wait(() => page.evaluate('document.querySelector(".toast")?.textContent.includes("尚无 config.toml")'), 'Missing project config feedback');
    await assert.rejects(fs.access(config(beta.id)), { code: 'ENOENT' });
    await fs.writeFile(config(beta.id), contents(beta.id), { flag: 'wx' });
    await openInNotepad(contents(beta.id).trim());
    note('记事本打开共享及两个项目的实际文件；缺少配置时不自动建档', { scopes: ['shared', 'alpha', 'beta'] });

    const unavailable = await action('诊断');
    assert.match(unavailable, /未完成/); assert.match(unavailable, /发现问题/);
    const missingReport = await fs.readFile(diagnostic, 'utf8');
    assert.ok(missingReport.includes(`诊断目录：${beta.path}`));
    assert.match(missingReport, /无法启动 Codex CLI/);
    assert.match(missingReport, /Node\.js: v24\.11\.0/); assert.match(missingReport, /pip: pip 25\.3/);
    note('乙项目 CLI 缺失时仍检查工具、报告问题并写出诊断', { project: beta.id, bundledToolsInspected: true });

    const before = await json(manifest);
    const repair = await action('重新安装', confirmRepair);
    assert.match(repair, /执行完成/); assert.match(repair, /pip: pip 25\.3/);
    const after = await json(manifest);
    assert.equal(after.source, 'application-bundle'); assert.notEqual(after.directory, before.directory);
    assert.equal(after.previousDirectory, before.directory);
    await fs.access(path.join(path.dirname(manifest), before.directory, 'python', 'python.exe'));
    note('真实确认后离线重装启用新工具，上一版保留', { source: after.source, previousRuntimeKept: true });

    await fs.copyFile(cli, exe);
    await stop(); await launch();
    assert.equal((await json(manifest)).directory, after.directory);
    assert.equal((await page.evaluate('window.scodex.getWorkspaceTools()')).installed, true);
    await selectProject(alpha.id); await settings('workspace');
    await openInNotepad(contents(alpha.id).trim());
    const completed = await action('诊断');
    assert.match(completed, /执行完成/);
    const actual = await fs.readFile(diagnostic, 'utf8');
    assert.ok(actual.includes(`诊断目录：${alpha.path}`));
    assert.match(actual, /"schemaVersion"/); assert.match(actual, /"overallStatus"/);
    assert.match(actual, /Python: Python 3\.13\.9/);
    assert.equal(await fs.readFile(config(), 'utf8'), contents());
    for (const project of projects) assert.equal(await fs.readFile(config(project.id), 'utf8'), contents(project.id));
    note('重启后保留新工具；甲项目真实 CLI 诊断保存项目归属，三份配置原文不变', { project: alpha.id, cliDoctorJson: true, bundledToolsPersisted: true });
  } finally {
    try { await stop(); }
    finally {
      if (!app?.pid || app.exitCode !== null || app.signalCode !== null) {
        const resolved = await fs.realpath(fixture);
        assert.equal(path.dirname(resolved), tempRoot);
        assert.ok(path.basename(resolved).startsWith('scodex-config-actions-'));
        await fs.rm(resolved, { recursive: true });
        report.fixtureCleaned = true;
      }
    }
  }
  async function hash(file) {
    const sha = createHash('sha256');
    for await (const chunk of createReadStream(file)) sha.update(chunk);
    return sha.digest('hex');
  }
  report.hashes = { exe: await hash(executable), asar: await hash(path.join(path.dirname(executable), 'resources', 'app.asar')), cli: await hash(cli) };
  report.status = '成功';
  const output = await fs.mkdtemp(path.join(round, 'configuration-actions-ui-'));
  const evidence = path.join(output, 'actual-ui.json');
  await fs.writeFile(evidence, quote(report, null, 2) + '\n', { flag: 'wx' });
  console.log(evidence);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
