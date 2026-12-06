// Real UI Automation regression: a dedicated, disposable Windows Forms window.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { runNative: callNative } = require('../electron/desktop-tools.cjs');
const { wait } = require('./agent-workflow-ui.cjs');
const runNative = (input) => callNative({ ...input, allow_any_application: true });

async function main() {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-uia-regression-'));
  const ready = path.join(fixture, 'ready.txt');
  const result = path.join(fixture, 'result.txt');
  const quote = value => value.replaceAll("'", "''");
  const winForms = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Windows.Forms;
    Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class FixtureVisibility { [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr handle,int mode); }';
    $form=New-Object System.Windows.Forms.Form; $form.Text='Scodex UIA regression'; $form.Width=450; $form.Height=200; $form.TopMost=$true;
    $text=New-Object System.Windows.Forms.TextBox; $text.SetBounds(20,20,350,25);
    $button=New-Object System.Windows.Forms.Button; $button.Text='Save fixture'; $button.SetBounds(20,60,140,30);
    $button.Add_Click({[IO.File]::WriteAllText('${quote(result)}',$text.Text,(New-Object System.Text.UTF8Encoding($false)))});
    $form.Controls.Add($text); $form.Controls.Add($button);
    $form.Add_Shown({[FixtureVisibility]::ShowWindow($form.Handle,5)|Out-Null; $form.Activate(); [IO.File]::WriteAllText('${quote(ready)}','ready')});
    $form.ShowDialog()|Out-Null`;
  const wpf = `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false); Add-Type -AssemblyName PresentationFramework,System.Xaml,UIAutomationTypes,UIAutomationProvider;
    Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class FixtureVisibility { [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr handle,int mode); }';
    $refs=@([Windows.Controls.Button].Assembly.Location,[Windows.Automation.Peers.AutomationPeer].Assembly.Location,[Windows.Rect].Assembly.Location,[System.Xaml.XamlReader].Assembly.Location,[Windows.Automation.ControlType].Assembly.Location,[Windows.Automation.Provider.IInvokeProvider].Assembly.Location);
    Add-Type -ReferencedAssemblies $refs -TypeDefinition @'
using System.Windows;
using System.Windows.Automation.Peers;
using System.Windows.Controls;
public class BoundslessButton : Button {
  protected override AutomationPeer OnCreateAutomationPeer() { return new BoundslessPeer(this); }
}
public class BoundslessPeer : ButtonAutomationPeer {
  public BoundslessPeer(Button button) : base(button) {}
  protected override Rect GetBoundingRectangleCore() { return Rect.Empty; }
  protected override bool IsOffscreenCore() { return false; }
}
'@
    $window=New-Object System.Windows.Window; $window.Title='Scodex UIA regression'; $window.Width=450; $window.Height=200;
    $panel=New-Object System.Windows.Controls.StackPanel; $panel.Margin='20';
    $text=New-Object System.Windows.Controls.TextBox; $text.Height=30;
    $button=New-Object System.Windows.Controls.Button; $button.Content='Save fixture'; $button.Height=30;
    $button.Add_Click({[IO.File]::WriteAllText('${quote(result)}',$text.Text,(New-Object System.Text.UTF8Encoding($false)))});
    $boundsless=New-Object BoundslessButton; $boundsless.Content='Fixture without screen bounds'; $boundsless.Height=30;
    $panel.Children.Add($text)|Out-Null; $panel.Children.Add($button)|Out-Null; $panel.Children.Add($boundsless)|Out-Null; $window.Content=$panel;
    $window.Add_ContentRendered({$handle=(New-Object System.Windows.Interop.WindowInteropHelper($window)).Handle; [FixtureVisibility]::ShowWindow($handle,5)|Out-Null; [IO.File]::WriteAllText('${quote(ready)}','ready')});
    $window.ShowDialog()|Out-Null`;
  const command = process.env.SCODEX_UIA_FIXTURE === 'wpf' ? wpf : winForms;
  const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let fixtureError = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { fixtureError += chunk; });
  try {
    await wait(async () => { assert.equal(child.exitCode, null, fixtureError); return fs.stat(ready).catch(() => null); }, 'Controlled window ready', 20000);
    if (process.env.SCODEX_UIA_PROXY_DIAGNOSTIC === '1') {
      const files = await Promise.all(['desktop-window.ps1', 'desktop-structured.ps1']
        .map(name => fs.readFile(path.join(__dirname, '../electron', name), 'utf8')));
      const source = "$ErrorActionPreference='Stop'; [Console]::InputEncoding=New-Object Text.UTF8Encoding($false); [Console]::OutputEncoding=[Console]::InputEncoding;\n" + files.join('\n');
      const registration = "Add-Type -AssemblyName UIAutomationClient; $proxy=[Reflection.Assembly]::LoadWithPartialName('UIAutomationClientsideProviders'); [System.Windows.Automation.ClientSettings]::RegisterClientSideProviderAssembly($proxy.GetName());\n";
      for (const [name, prefix] of [['original', ''], ['registered-proxies', registration]]) {
        const process = execFile('powershell.exe', ['-NoProfile', '-EncodedCommand', Buffer.from(prefix + source, 'utf16le').toString('base64')], { windowsHide: true, timeout: 15000, maxBuffer: 3000000 }, () => {});
        process.stdin.end(JSON.stringify({ action: 'inspect', process_id: child.pid, allow_any_application: true }));
        const output = await new Promise((ok, no) => { let text=''; process.stdout.on('data', c => text+=c); process.once('error', no); process.once('close', code => code===0?ok(JSON.parse(text)):no(Error('Diagnostic exit '+code))); });
        console.log(JSON.stringify({ name, error: output.error, elements: output.elements?.map(e => ({ type: e.control_type, name: e.name, operations: e.operations })) }));
      }
      return;
    }
    const snapshot = await runNative({ action: 'inspect', process_id: child.pid });
    if (command === wpf) {
      const boundsless = snapshot.elements.find(element => element.name === 'Fixture without screen bounds');
      assert.ok(boundsless, 'A visible UIA element with empty bounds must remain addressable');
      assert.equal(boundsless.bounds, null);
      assert.ok(boundsless.operations.includes('invoke'));
    }
    const edit = snapshot.elements.find(e => e.control_type === 'ControlType.Edit' && e.operations.includes('set_value'));
    if (command === winForms && !edit) {
      assert.equal(snapshot.window.process_id, child.pid);
      assert.ok(snapshot.elements.some(element => element.name === 'Save fixture'));
      const shot = await runNative({ action: 'screenshot', window_handle: snapshot.window.handle });
      assert.match(shot.image.dataUrl, /^data:image\/jpeg;base64,/);
      console.log(JSON.stringify({ status: '成功', scope: 'legacy-winforms-inspection-to-visual-fallback' }));
      return;
    }
    assert.ok(edit, 'Native editable control must expose ValuePattern');
    const changed = await runNative({ action: 'element', window_handle: snapshot.window.handle, expected: snapshot.window, element: edit, operation: 'set_value', text: '真实中文 UIA 输入' });
    const button = changed.elements.find(e => e.name === 'Save fixture' && e.operations.includes('invoke'));
    assert.ok(button, 'Native button must expose InvokePattern');
    await runNative({ action: 'element', window_handle: changed.window.handle, expected: changed.window, element: button, operation: 'invoke' });
    assert.equal(await fs.readFile(result, 'utf8'), '真实中文 UIA 输入');
    console.log(JSON.stringify({ status: '成功', scope: 'real-native-inspect-set-value-invoke', readback: '真实中文 UIA 输入' }));
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await wait(() => Promise.resolve(child.exitCode !== null || child.signalCode !== null), 'Controlled window exit', 10000);
    const resolved = path.resolve(fixture);
    assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep));
    await fs.rm(resolved, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
