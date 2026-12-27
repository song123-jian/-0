$data = [Console]::In.ReadToEnd() | ConvertFrom-Json
$script:desktopApplicationPaths = @{}

function Get-DesktopProcessExecutablePath([int]$processId) {
  if ($processId -le 0) { return $null }
  if (-not $script:desktopApplicationPaths.ContainsKey($processId)) {
    $process = $null
    try {
      $process = [System.Diagnostics.Process]::GetProcessById($processId)
      $script:desktopApplicationPaths[$processId] = [IO.Path]::GetFullPath($process.MainModule.FileName)
    } catch { $script:desktopApplicationPaths[$processId] = $null }
    finally { if ($null -ne $process) { $process.Dispose() } }
  }
  return $script:desktopApplicationPaths[$processId]
}

function Get-DesktopProcessStarted([int]$processId) {
  $process = [System.Diagnostics.Process]::GetProcessById($processId)
  try { return $process.StartTime.ToUniversalTime().Ticks.ToString([Globalization.CultureInfo]::InvariantCulture) }
  finally { $process.Dispose() }
}

function Assert-DesktopHandoffWindow($window) {
  if (-not $data.handoff_identity) { return }
  if ($window.handle -ne [long]$data.window_handle -or $window.process_id -ne [int]$data.process_id -or
      (Get-DesktopProcessStarted $window.process_id) -ne [string]$data.handoff_identity) { throw '原应用窗口已变化，请重新选择。' }
}

function Test-DesktopProcessAllowed([int]$processId) {
  if ($processId -le 0) { return $false }
  if ($data.allow_any_application -eq $true) { return $true }
  $actual = Get-DesktopProcessExecutablePath $processId
  foreach ($expected in @($data.authorized_executable_paths)) {
    if ($actual -and [StringComparer]::OrdinalIgnoreCase.Equals($actual, [string]$expected)) { return $true }
  }
  return $false
}

function Assert-DesktopProcessAllowed([int]$processId) {
  if (-not (Test-DesktopProcessAllowed $processId)) { throw '当前窗口不在电脑操控允许名单中，或无法确认其可执行文件路径。' }
}

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class ScodexWindow {
  delegate bool WindowCallback(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback callback, IntPtr data);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr window, int command);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int length);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int bytes);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT point);
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }

  public static bool Visible(IntPtr window) {
    int cloaked;
    return window != IntPtr.Zero && IsWindowVisible(window) && GetAncestor(window, 2) == window &&
      (DwmGetWindowAttribute(window, 14, out cloaked, 4) != 0 || cloaked == 0);
  }
  public static string Title(IntPtr window) {
    var title = new StringBuilder(512);
    GetWindowText(window, title, title.Capacity);
    return title.ToString();
  }
  public static int ProcessId(IntPtr window) {
    uint process;
    GetWindowThreadProcessId(window, out process);
    return (int)process;
  }
  public static IntPtr[] List() {
    var windows = new List<IntPtr>();
    EnumWindows((window, data) => { if (Visible(window)) windows.Add(window); return true; }, IntPtr.Zero);
    return windows.ToArray();
  }
  public static bool IsPointInWindow(IntPtr window, int x, int y) {
    var hit = WindowFromPoint(new POINT { X = x, Y = y });
    return hit != IntPtr.Zero && GetAncestor(hit, 2) == window;
  }
  public static bool HasSameRootOwner(IntPtr first, IntPtr second) {
    var owner = GetAncestor(first, 3);
    return owner != IntPtr.Zero && owner == GetAncestor(second, 3);
  }
}
'@

function Get-DesktopWindow([IntPtr]$window) {
  if (-not [ScodexWindow]::Visible($window)) { throw 'Requested application window is unavailable.' }
  $processId = [ScodexWindow]::ProcessId($window)
  if ($processId -le 0) { throw 'Requested application window has no process.' }
  return @{
    handle = $window.ToInt64()
    process_id = $processId
    name = [ScodexWindow]::Title($window)
    foreground = ($window -eq [ScodexWindow]::GetForegroundWindow())
    minimized = [ScodexWindow]::IsIconic($window)
  }
}

function Get-DesktopWindowList([switch]$IncludeExecutable) {
  foreach ($handle in [ScodexWindow]::List()) {
    try {
      $window = Get-DesktopWindow $handle
      if (-not $window.name -and -not $window.foreground) { continue }
      if ($IncludeExecutable) {
        $window.executable = Get-DesktopProcessExecutablePath $window.process_id
        if (-not $window.executable) { continue }
        $window.process_started = Get-DesktopProcessStarted $window.process_id
      } elseif (-not (Test-DesktopProcessAllowed $window.process_id)) { continue }
      $window
    } catch {}
  }
}

function Select-DesktopWindow {
  if ($data.window_handle) {
    $window = Get-DesktopWindow ([IntPtr][long]$data.window_handle)
  } elseif ($data.process_id) {
    $candidates = @(Get-DesktopWindowList | Where-Object { $_.process_id -eq [int]$data.process_id })
    if ($candidates.Count -ne 1) { throw '进程没有唯一可选窗口，请列出窗口并指定 window_handle。' }
    $window = $candidates[0]
  } else {
    $window = Get-DesktopWindow ([ScodexWindow]::GetForegroundWindow())
  }
  if ($data.process_id -and $window.process_id -ne [int]$data.process_id) { throw 'Requested process does not own the selected window.' }
  Assert-DesktopHandoffWindow $window
  return $window
}
