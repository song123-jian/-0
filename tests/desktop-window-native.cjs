const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { runNative: callNative } = require('../electron/desktop-tools.cjs');
const { wait } = require('./agent-workflow-ui.cjs');
const execute = promisify(execFile);
const runNative = (input) => callNative({ ...input, allow_any_application: true });

async function main() {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'scodex-desktop-window-'));
  const ready = path.join(fixture, 'ready.json');
  const clicked = path.join(fixture, 'clicked.txt');
  const dragged = path.join(fixture, 'dragged.txt');
  const switched = path.join(fixture, 'switched.txt');
  const coverSignal = path.join(fixture, 'cover-request');
  const coverState = path.join(fixture, 'cover-state');
  const quote = value => value.replaceAll("'", "''");
  const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Windows.Forms;
    Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class FixtureWindow { [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr handle,int mode); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr handle); [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr handle,IntPtr after,int x,int y,int width,int height,uint flags); }';
    $form=New-Object System.Windows.Forms.Form; $form.Text='Scodex desktop window test'; $form.Width=450; $form.Height=220; $form.TopMost=$true; $form.BackColor=[System.Drawing.Color]::LimeGreen;
    $button=New-Object System.Windows.Forms.Button; $button.Text='Click target'; $button.SetBounds(20,30,140,32);
    $button.Add_Click({[IO.File]::WriteAllText('${quote(clicked)}','clicked')});
    $other=New-Object System.Windows.Forms.Form; $other.Text='Scodex follow-up window'; $other.Width=320; $other.Height=180; $other.TopMost=$true;
    $switch=New-Object System.Windows.Forms.Button; $switch.Text='Open next window'; $switch.SetBounds(20,70,140,32);
    $switch.Add_Click({$other.Show(); $other.Activate(); [void][FixtureWindow]::SetForegroundWindow($other.Handle); [IO.File]::WriteAllText('${quote(switched)}',$other.Handle.ToInt64())});
    $drag=New-Object System.Windows.Forms.Panel; $drag.SetBounds(200,95,180,36); $drag.BackColor=[System.Drawing.Color]::LightSteelBlue;
    $drag.Add_MouseDown({$form.Tag=$_.Location});
    $drag.Add_MouseUp({if($null -ne $form.Tag -and [Math]::Abs($_.Location.X-$form.Tag.X) -ge 40){[IO.File]::WriteAllText('${quote(dragged)}','dragged')}});
    $form.Controls.Add($button); $form.Controls.Add($switch); $form.Controls.Add($drag);
    $cover=New-Object System.Windows.Forms.Form; $cover.Text='Scodex occluding fixture'; $cover.FormBorderStyle='None'; $cover.StartPosition='Manual'; $cover.TopMost=$true; $cover.BackColor=[System.Drawing.Color]::Magenta;
    $timer=New-Object System.Windows.Forms.Timer; $timer.Interval=80; $script:covered=$false;
    $timer.Add_Tick({
      $requested=[IO.File]::Exists('${quote(coverSignal)}');
      if($requested -and -not $script:covered){$cover.Bounds=$form.Bounds; $cover.Show(); $cover.Activate(); [void][FixtureWindow]::SetForegroundWindow($cover.Handle); $script:covered=$true; [IO.File]::WriteAllText('${quote(coverState)}',$cover.Handle.ToInt64())}
      if(-not $requested -and $script:covered){$cover.Hide(); $form.Activate(); $script:covered=$false; [IO.File]::WriteAllText('${quote(coverState)}','closed')}
    }); $timer.Start()
    $form.Add_Shown({[FixtureWindow]::ShowWindow($form.Handle,9)|Out-Null; [void][FixtureWindow]::SetWindowPos($form.Handle,[IntPtr](-1),0,0,0,0,0x43); $form.BringToFront(); $form.Activate(); [void][FixtureWindow]::SetForegroundWindow($form.Handle); $a=$button.PointToScreen((New-Object System.Drawing.Point(70,16))); $s=$switch.PointToScreen((New-Object System.Drawing.Point(70,16))); $f=$form.PointToScreen((New-Object System.Drawing.Point(20,160))); $b=$drag.PointToScreen((New-Object System.Drawing.Point(15,18))); $c=$drag.PointToScreen((New-Object System.Drawing.Point(150,18))); [IO.File]::WriteAllText('${quote(ready)}',(@{handle=$form.Handle.ToInt64();button=@{x=$a.X;y=$a.Y};switch=@{x=$s.X;y=$s.Y};activate=@{x=$f.X;y=$f.Y};start=@{x=$b.X;y=$b.Y};end=@{x=$c.X;y=$c.Y}}|ConvertTo-Json -Compress))});
    [System.Windows.Forms.Application]::Run($form)`;
  const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, stdio: 'ignore' });
  let stage = 'window startup';
  try {
    const geometry = await wait(async () => { assert.equal(child.exitCode, null); return fs.readFile(ready, 'utf8').then(JSON.parse).catch(() => null); }, 'Controlled window ready', 20000);
    await execute('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'desktop-stop-input.ps1'), '-Action', 'Click', '-X', String(geometry.activate.x), '-Y', String(geometry.activate.y)], { windowsHide: true, timeout: 20000 });
    stage = 'initial screenshot';
    const shot = await runNative({ action: 'screenshot', window_handle: geometry.handle });
    assert.equal(shot.window.handle, geometry.handle);
    assert.equal(shot.window.process_id, child.pid);
    assert.ok(shot.desktop.width < 1000 && shot.desktop.height < 1000);
    const expected = { ...shot.desktop, ...shot.window };
    stage = 'window discovery and isolated capture while covered';
    const listed = await runNative({ action: 'list' });
    assert.ok(listed.windows.some(window => window.handle === geometry.handle && window.process_id === child.pid));
    await assert.rejects(runNative({ action: 'inspect', window_handle: 1, process_id: child.pid }), /window is unavailable/);
    await fs.writeFile(coverSignal, 'cover', { flag: 'wx' });
    const cover = await wait(async () => Number(await fs.readFile(coverState, 'utf8').catch(() => '')), 'Occluding fixture shown');
    assert.equal((await runNative({ action: 'resolve' })).window.handle, cover);
    const isolated = await runNative({ action: 'screenshot', window_handle: geometry.handle });
    assert.equal(isolated.window.handle, geometry.handle);
    assert.equal((await runNative({ action: 'resolve' })).window.handle, cover, 'Capture must preserve the foreground window');
    const image = path.join(fixture, 'isolated.jpg');
    await fs.writeFile(image, Buffer.from(isolated.image.dataUrl.split(',')[1], 'base64'), { flag: 'wx' });
    const pixelProbe = "Add-Type -AssemblyName System.Drawing; $i=New-Object System.Drawing.Bitmap('" + quote(image)
      + "'); try { $p=$i.GetPixel($i.Width-40,60); [Console]::Write(('{0},{1},{2}' -f $p.R,$p.G,$p.B)) } finally { $i.Dispose() }";
    const pixel = (await execute('powershell.exe', ['-NoProfile', '-EncodedCommand', Buffer.from(pixelProbe, 'utf16le').toString('base64')],
      { windowsHide: true, timeout: 10000 })).stdout.split(',').map(Number);
    assert.ok(pixel[1] > 140 && pixel[0] < 100 && pixel[2] < 100, 'A covered screenshot must show the green target, not the magenta overlay');
    await assert.rejects(runNative({ action: 'click', window_handle: geometry.handle, expected, ...geometry.button, button: 'left', clicks: 1 }), /离开前台/);
    await fs.unlink(coverSignal);
    await wait(async () => await fs.readFile(coverState, 'utf8') === 'closed', 'Occlusion removed');
    await execute('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'desktop-stop-input.ps1'), '-Action', 'Click', '-X', String(geometry.activate.x), '-Y', String(geometry.activate.y)], { windowsHide: true, timeout: 20000 });
    const activated = await runNative({ action: 'activate', window_handle: geometry.handle });
    assert.equal(activated.window.foreground, true);
    stage = 'stale target rejection';
    await assert.rejects(runNative({ action: 'click', expected: { ...expected, handle: expected.handle + 1 }, ...geometry.button, button: 'left', clicks: 1 }), /Target window changed/);
    stage = 'fixture click';
    const afterClick = await runNative({ action: 'click', expected, ...geometry.button, button: 'left', clicks: 1 });
    assert.equal(await fs.readFile(clicked, 'utf8'), 'clicked');
    stage = 'fixture drag';
    const afterDrag = await runNative({ action: 'drag', expected: { ...afterClick.desktop, ...afterClick.window }, ...geometry.start, to_x: geometry.end.x, to_y: geometry.end.y });
    assert.equal(await fs.readFile(dragged, 'utf8'), 'dragged');
    stage = 'fixture window switch';
    const next = await runNative({ action: 'click', expected: { ...afterDrag.desktop, ...afterDrag.window }, ...geometry.switch, button: 'left', clicks: 1 });
    assert.equal(next.window.handle, Number(await fs.readFile(switched, 'utf8')));
    assert.equal(next.window.name, 'Scodex follow-up window');
    assert.equal(next.window.process_id, child.pid);
    stage = 'follow-up window key';
    await runNative({ action: 'key', expected: { ...next.desktop, ...next.window }, keys: ['TAB'] });
    console.log(JSON.stringify({ status: '成功', scope: 'target-window-discovery-occlusion-activation-click-drag-switch', isolatedPixel: pixel, window: next.window.name }));
  } catch (error) {
    error.message = stage + ': ' + error.message;
    throw error;
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await wait(() => child.exitCode !== null || child.signalCode !== null, 'Controlled window exit', 10000);
    const resolved = path.resolve(fixture);
    assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep));
    await fs.rm(resolved, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
