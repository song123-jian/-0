// Actual Windows recovery dialog and renderer, using only an isolated app profile.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { connect, wait, freePort } = require('./agent-workflow-ui.cjs');
const run = promisify(execFile);
const version = require('../package.json').version;

async function selectRecovery(pid, retry = true) {
  assert.ok(Number.isInteger(pid) && pid > 0);
  const command = [
    "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes",
    '$AE=[Windows.Automation.AutomationElement]; $PC=[Windows.Automation.PropertyCondition]; $tree=[Windows.Automation.TreeScope];',
    '$byPid=$PC::new($AE::ProcessIdProperty,[int]' + pid + '); $root=$AE::RootElement;',
    '$owned=$root.FindAll($tree::Children,$byPid);',
    "$name=$PC::new($AE::NameProperty,'工作台启动与恢复'); $retry=$PC::new($AE::NameProperty,'重新加载'); $quit=$PC::new($AE::NameProperty,'退出工作台');",
    "foreach($w in $owned){ $d=if($w.Current.Name -eq '工作台启动与恢复'){$w}else{$w.FindFirst($tree::Descendants,$name)}; if(!$d){continue};",
    '$r=$d.FindFirst($tree::Descendants,$retry); $q=$d.FindFirst($tree::Descendants,$quit); if(!$r -or !$q){continue};',
    '$b=' + (retry ? '$r' : '$q') + '; $invoke=$null;',
    'if($b.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$invoke)){$invoke.Invoke()}else{',
    "Add-Type -Name ScodexRecoveryUi -Namespace Fixture -MemberDefinition @'",
    '[System.Runtime.InteropServices.DllImport("user32.dll",SetLastError=true)] public static extern bool PostMessage(System.IntPtr h,uint m,System.IntPtr w,System.IntPtr l);',
    "'@",
    '$bh=[IntPtr]$b.Current.NativeWindowHandle;',
    'if($b.Current.ProcessId -ne '+pid+' -or $d.Current.ProcessId -ne '+pid+' -or $bh -eq [IntPtr]::Zero){throw "恢复窗口身份不符"};',
    'if(![Fixture.ScodexRecoveryUi]::PostMessage($bh,0x00F5,[IntPtr]::Zero,[IntPtr]::Zero)){throw "不能触发已确认的恢复按钮"} };',
    "'已从原生恢复对话框选择" + (retry ? '重新加载' : '退出工作台') + "'; exit 0 }; exit 3",
  ].join('\n');
  const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')];
  try { return (await run('powershell.exe', args, { windowsHide: true, timeout: 3500 })).stdout.trim(); }
  catch (error) { if (error.code === 3) return ''; throw error; }
}

async function main() {
  assert.equal(process.platform, 'win32');
  assert.equal(process.argv.length, 3, '提供已构建候选程序的绝对路径');
  const executable = await fs.realpath(process.argv[2]);
  assert.equal(path.extname(executable).toLowerCase(), '.exe');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-startup-recovery-'));
  const profile = path.join(dir, 'profile'), home = path.join(dir, 'home'), port = await freePort();
  await fs.mkdir(profile);
  await fs.mkdir(home);
  await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ preferences: { closeConfirmation: 'never', trayEnabled: false, browserPanelOpen: false } }));
  const env = { ...process.env, SCODEX_HOME: home, CODEX_HOME: home, SCODEX_REFERENCE_HOME: home, SCODEX_REFERENCE_AGENTS_HOME: home };
  delete env.OPENAI_API_KEY; delete env.CATBEE_API_KEY;
  const app = spawn(executable, ['--user-data-dir=' + profile, '--scodex-home=' + home, '--remote-debugging-port=' + port, '--disable-background-networking'],
    { cwd: path.dirname(executable), env, windowsHide: true, stdio: 'ignore' });
  let socket, cdp, launchError;
  app.once('error', error => { launchError = error; });
  async function attach() {
    const page = await wait(async () => {
      if (launchError) throw launchError;
      const pages = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(2000) }).then(r => r.json());
      return pages.find(p => p.type === 'page' && String(p.url).includes('/app.asar/') && p.webSocketDebuggerUrl);
    }, '候选程序页面未找到', 75000);
    socket?.close();
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
    cdp = connect(socket);
    await wait(() => cdp.evaluate("document.documentElement.dataset.workbenchReady==='true' && !document.querySelector('textarea[aria-label=\"输入工作内容\"]')?.disabled"), '输入区未通过工作台就绪检查');
  }
  const startupFile = path.join(profile, 'workbench-startup.json');
  const status = async () => JSON.parse(await fs.readFile(startupFile, 'utf8'));
  try {
    await attach();
    const initial = await wait(async () => { const s = await status(); return s.status === '工作台可操作' && s; }, '未记录冷启动就绪');
    assert.equal(initial.version, version);
    const actual = await cdp.evaluate('window.scodex.getAppState().then(s => s.userDataPath)');
    assert.equal(path.resolve(actual), path.resolve(profile));
    void cdp.command('Page.crash').catch(() => {});
    await wait(async () => (await status()).status.includes('页面意外停止'), '受控崩溃后未触发恢复');
    console.log(await wait(() => selectRecovery(initial.pid), '看不到候选自身的原生中文重试和退出按钮', 14000));
    await attach();
    const resumed = await wait(async () => { const s = await status(); return s.status === '工作台可操作' && s.time !== initial.time && s; }, '恢复后未再次记录就绪');
    assert.equal(resumed.pid, initial.pid);
    assert.equal(await cdp.evaluate('window.scodex.getAppState().then(s => s.version)'), version);
    console.log('通过：候选程序冷启动、受控界面崩溃、原生中文恢复入口、重新加载后界面可操作，资料目录未变。');
  } catch (error) {
    console.error(error.stack);
    throw error;
  } finally {
    if (app.exitCode === null) {
      const current = await status().catch(() => null);
      if (current?.status !== '工作台可操作' && current?.pid) await selectRecovery(current.pid, false).catch(() => {});
      await Promise.race([cdp?.command('Browser.close').catch(() => {}), delay(2000)]);
    }
    socket?.close();
    if (app.exitCode === null) await Promise.race([new Promise(resolve => app.once('exit', resolve)), delay(5000)]);
    if (app.exitCode === null) throw Error('隔离候选未退出，保留用于恢复的隔离资料：' + dir);
    const actual = await fs.realpath(dir), allowed = await fs.realpath(os.tmpdir());
    assert.ok(path.dirname(actual) === allowed && path.basename(actual).startsWith('scodex-startup-recovery-'));
    await fs.rm(actual, { recursive: true });
  }
}
main().then(() => process.exit(0), error => { console.error(error.stack); process.exit(1); });
