$inputSent = $false
try {
  if ($data.action -eq 'list') {
    $windows = @(Get-DesktopWindowList -IncludeExecutable | Select-Object -First 81)
    [Console]::Write((@{windows=@($windows | Select-Object -First 80);truncated=($windows.Count -gt 80)} | ConvertTo-Json -Depth 4 -Compress))
    return
  }
  $target = Select-DesktopWindow
  if ($data.action -eq 'resolve') {
    $target.executable = Get-DesktopProcessExecutablePath $target.process_id
    if (-not $target.executable) { throw '无法确认目标应用的可执行文件。' }
    $target.process_started = Get-DesktopProcessStarted $target.process_id
    [Console]::Write((@{window=$target} | ConvertTo-Json -Depth 4 -Compress))
    return
  }
  Assert-DesktopProcessAllowed $target.process_id
  if ($data.handoff_identity) { Assert-DesktopPublicSurface $target }
  if ($data.action -eq 'screenshot') {
    if ($target.minimized) { throw '目标窗口已最小化，请先激活窗口。' }
    [Console]::Write((@{window=$target} | ConvertTo-Json -Depth 4 -Compress))
    return
  }
  $window = [IntPtr][long]$target.handle
  if ($data.action -eq 'activate') {
    if ($target.minimized) { [void][ScodexWindow]::ShowWindowAsync($window, 9) }
    [void][ScodexWindow]::SetForegroundWindow($window)
    Start-Sleep -Milliseconds 120
    $target = Get-DesktopWindow $window
    if (-not $target.foreground) { throw 'Windows 未允许激活目标窗口，请将它切到前台后重新查看。' }
    [Console]::Write((@{window=$target} | ConvertTo-Json -Depth 4 -Compress))
    return
  }

  if ($null -eq $data.expected -or [long]$data.expected.handle -ne $target.handle -or [int]$data.expected.process_id -ne $target.process_id) {
    throw 'Target window changed; take a new screenshot.'
  }
  if (-not $target.foreground) { throw '目标窗口已离开前台，请激活并重新截图。' }

  function Test-RestrictedDesktopGlobalShortcut([string[]]$keys) {
    if ($data.allow_any_application -eq $true) { return $false }
    $keySet = @($keys | ForEach-Object { ([string]$_).ToUpperInvariant() })
    if ($keySet -contains 'WIN') { return $true }
    $hasAlt = $keySet -contains 'ALT'
    $hasCtrl = $keySet -contains 'CTRL'
    $hasShift = $keySet -contains 'SHIFT'
    $hasTab = $keySet -contains 'TAB'
    $hasEsc = ($keySet -contains 'ESC') -or ($keySet -contains 'ESCAPE')
    $hasDelete = $keySet -contains 'DELETE'
    return (($hasAlt -and ($hasTab -or $hasEsc)) -or
      ($hasCtrl -and $hasEsc) -or
      ($hasCtrl -and $hasAlt -and $hasDelete) -or
      ($hasCtrl -and $hasShift -and $hasEsc))
  }
  Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class ScodexDesktop {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx,dy; public uint mouseData,dwFlags,time; public UIntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk,wScan; public uint dwFlags,time; public UIntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION u; }
  [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint n, INPUT[] input, int size);
  [DllImport("user32.dll", SetLastError=true)] static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int n);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out RECT rect);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out RECT rect, int bytes);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
  public static void Init() { try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) {} }
  static void Send(List<INPUT> input) { var a=input.ToArray(); if (SendInput((uint)a.Length,a,Marshal.SizeOf(typeof(INPUT)))!=(uint)a.Length) throw new Exception("Windows input rejected (UIPI or desktop unavailable)."); }
  static INPUT Key(ushort key,ushort scan,uint flags) { return new INPUT { type=1, u=new INPUTUNION { ki=new KEYBDINPUT { wVk=key,wScan=scan,dwFlags=flags,dwExtraInfo=new UIntPtr(0x53434458u) } } }; }
  static INPUT Mouse(uint flags,uint data=0) { return new INPUT { type=0,u=new INPUTUNION { mi=new MOUSEINPUT { dwFlags=flags,mouseData=data } } }; }
  static INPUT Move(int x,int y,int left,int top,int width,int height) {
    return new INPUT { type=0,u=new INPUTUNION { mi=new MOUSEINPUT {
      dx=(int)Math.Round((x-left)*65535.0/Math.Max(1,width-1)), dy=(int)Math.Round((y-top)*65535.0/Math.Max(1,height-1)), dwFlags=0xC001u } } };
  }
  public static void Click(int x,int y,string button,int count) {
    if (!SetCursorPos(x,y)) throw new Exception("Cannot move cursor.");
    uint down=button=="right" ? 8u : button=="middle" ? 32u : 2u; var a=new List<INPUT>();
    for(int i=0;i<count;i++) { a.Add(Mouse(down)); a.Add(Mouse(down*2)); } Send(a);
  }
  public static void Scroll(int x,int y,int ticks) { if(!SetCursorPos(x,y)) throw new Exception("Cannot move cursor."); Send(new List<INPUT> { Mouse(0x0800,unchecked((uint)(ticks*120))) }); }
  public static void Drag(int x,int y,int toX,int toY,int left,int top,int width,int height) {
    var actions=new List<INPUT> { Move(x,y,left,top,width,height), Mouse(2) };
    for(int step=1;step<=12;step++) actions.Add(Move(x+(toX-x)*step/12,y+(toY-y)*step/12,left,top,width,height));
    actions.Add(Mouse(4)); Send(actions);
  }
  public static void Text(string text) { var a=new List<INPUT>(); foreach(char c in text) { a.Add(Key(0,c,4)); a.Add(Key(0,c,6)); } Send(a); }
  static ushort Vk(string k) {
    if(k.Length==1) return (ushort)k[0];
    if(k.StartsWith("F") && k.Length<=3) return (ushort)(111+int.Parse(k.Substring(1)));
    switch(k) {
      case "CTRL": return 17; case "ALT": return 18; case "SHIFT": return 16; case "WIN": return 91;
      case "ENTER": return 13; case "TAB": return 9; case "ESC": case "ESCAPE": return 27; case "SPACE": return 32;
      case "BACKSPACE": return 8; case "DELETE": return 46; case "INSERT": return 45; case "HOME": return 36; case "END": return 35;
      case "PAGEUP": return 33; case "PAGEDOWN": return 34; case "UP": return 38; case "DOWN": return 40; case "LEFT": return 37; case "RIGHT": return 39;
      default: throw new Exception("Unknown key.");
    }
  }
  public static void Press(string[] keys) { var a=new List<INPUT>(); foreach(string k in keys) a.Add(Key(Vk(k),0,0)); for(int i=keys.Length-1;i>=0;i--) a.Add(Key(Vk(keys[i]),0,2)); Send(a); }
}
'@
  [ScodexDesktop]::Init()
  $x = [ScodexDesktop]::GetSystemMetrics(76); $y = [ScodexDesktop]::GetSystemMetrics(77)
  $width = [ScodexDesktop]::GetSystemMetrics(78); $height = [ScodexDesktop]::GetSystemMetrics(79)
  if ($width -le 0 -or $height -le 0) { throw 'Interactive desktop is unavailable.' }
  function Test-SnapshotBounds($rect) {
    return ($data.expected.x -eq $rect.Left -and $data.expected.y -eq $rect.Top -and
      $data.expected.width -eq ($rect.Right-$rect.Left) -and $data.expected.height -eq ($rect.Bottom-$rect.Top))
  }
  $frame = New-Object ScodexDesktop+RECT
  $matched = ([ScodexDesktop]::DwmGetWindowAttribute($window, 9, [ref]$frame, 16) -eq 0) -and (Test-SnapshotBounds $frame)
  if (-not $matched) { $matched = [ScodexDesktop]::GetWindowRect($window, [ref]$frame) -and (Test-SnapshotBounds $frame) }
  if (-not $matched) { throw 'Target window changed; take a new screenshot.' }

  function Assert-DesktopPoint([int]$px, [int]$py) {
    if ($px -lt $frame.Left -or $px -ge $frame.Right -or $py -lt $frame.Top -or $py -ge $frame.Bottom -or
        -not [ScodexWindow]::IsPointInWindow($window, $px, $py)) {
      throw '目标坐标被遮挡或超出可操作区域，请重新查看窗口。'
    }
  }
  if ($data.action -in @('click','scroll','drag')) { Assert-DesktopPoint $data.x $data.y }
  if ($data.action -eq 'drag') { Assert-DesktopPoint $data.to_x $data.to_y }
  if ($data.action -eq 'key' -and (Test-RestrictedDesktopGlobalShortcut -keys ([string[]]$data.keys))) {
    throw '当前应用授权不允许发送 Windows 系统级、窗口切换或启动快捷键。'
  }
  if ($data.handoff_identity) { Assert-DesktopHandoffWindow $target; Assert-DesktopPublicSurface $target }
  if ($window -ne [ScodexWindow]::GetForegroundWindow() -or $target.process_id -ne [ScodexWindow]::ProcessId($window)) {
    throw '目标窗口已离开前台，请激活并重新截图。'
  }
  switch ($data.action) {
    'click' { [ScodexDesktop]::Click([int]$data.x,[int]$data.y,[string]$data.button,[int]$data.clicks) }
    'scroll' { [ScodexDesktop]::Scroll([int]$data.x,[int]$data.y,[int]$data.ticks) }
    'drag' { [ScodexDesktop]::Drag([int]$data.x,[int]$data.y,[int]$data.to_x,[int]$data.to_y,$x,$y,$width,$height) }
    'type' { [ScodexDesktop]::Text([string]$data.text) }
    'key' { [ScodexDesktop]::Press([string[]]$data.keys) }
    default { throw 'Unknown desktop action.' }
  }
  $inputSent = $true
  Start-Sleep -Milliseconds 120
  $after = Get-DesktopWindow ([ScodexWindow]::GetForegroundWindow())
  Assert-DesktopHandoffWindow $after
  if ($data.handoff_identity) { Assert-DesktopPublicSurface $after }
  Assert-DesktopProcessAllowed $after.process_id
  [Console]::Write((@{window=$after;input_sent=$true} | ConvertTo-Json -Depth 4 -Compress))
} catch {
  [Console]::Write((@{error=$_.Exception.Message;input_sent=$inputSent;private_input=($_.Exception.Message -eq 'SCODEX_DESKTOP_PRIVATE_INPUT')} | ConvertTo-Json -Compress))
}
