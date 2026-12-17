param(
  [Parameter(Mandatory)][int] $LauncherProcessId,
  [Parameter(Mandatory)][string] $Profile,
  [Parameter(Mandatory)][string] $Directory,
  [Parameter(Mandatory)][string] $ItemName,
  [Parameter(Mandatory)][string] $AdditionalItemName
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ScodexDragInput {
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hwnd, int x, int y, int width, int height, bool repaint);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int command);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extraInfo);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int X; public int Y; }
    [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    public static IntPtr RootAt(int x, int y) {
        return GetAncestor(WindowFromPoint(new Point { X = x, Y = y }), 2);
    }
}
"@
[void][ScodexDragInput]::SetProcessDPIAware()
$folder = (Get-Item -LiteralPath $Directory).FullName
$targetItem = Get-Item -LiteralPath (Join-Path $folder $ItemName)
if (-not $targetItem.PSIsContainer -or $targetItem.Parent.FullName -ne $folder) { throw 'Unexpected drag fixture.' }
$additionalItem = Get-Item -LiteralPath (Join-Path $folder $AdditionalItemName)
if ($additionalItem.PSIsContainer -or $additionalItem.DirectoryName -ne $folder -or $additionalItem.Extension -ne '.md') { throw 'Unexpected Markdown fixture.' }
$profileDirectory = Get-Item -LiteralPath $Profile
if ($profileDirectory.Name -ne 'profile' -or $profileDirectory.Parent.FullName -ne (Split-Path -Parent $folder) -or
    $profileDirectory.Parent.Name -notlike 'scodex-skill-source-accept-*') { throw 'Unexpected isolated profile.' }
$session = (Get-Process -Id $PID).SessionId
$profileArgument = '--user-data-dir=' + $profileDirectory.FullName
# Electron runs directly in source mode. In a portable package the NSIS launcher is its parent.
$instances = @(Get-CimInstance Win32_Process -Filter "SessionId = $session AND (ProcessId = $LauncherProcessId OR ParentProcessId = $LauncherProcessId)" |
  Where-Object { $_.CommandLine -and $_.CommandLine.Contains($profileArgument, [StringComparison]::OrdinalIgnoreCase) } |
  ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue } |
  Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero })
if ($instances.Count -ne 1) { throw 'An unambiguous isolated Electron window was not found.' }
$app = $instances[0].MainWindowHandle
$display = [System.Windows.Forms.Screen]::FromHandle($app).WorkingArea
if ($display.Width -lt 1150 -or $display.Height -lt 550) { throw 'Windows desktop is too small for side-by-side drag.' }
$previousFocus = [ScodexDragInput]::GetForegroundWindow()
$cursor = [System.Windows.Forms.Cursor]::Position
$shell = New-Object -ComObject Shell.Application
$existing = @($shell.Windows() | ForEach-Object { $_.HWND })
[void][ScodexDragInput]::ShowWindow($app, 9)
$offset = [int]($display.Width * 0.38)
$appWidth = [int]($display.Width - $offset)
if (-not [ScodexDragInput]::MoveWindow($app, $display.Left + $offset, $display.Top, $appWidth, $display.Height, $true)) {
  throw 'Could not position the isolated Electron window.'
}
$explorer = [IntPtr]::Zero
$fixtureView = $null
try {
  Start-Process -FilePath "$env:WINDIR\explorer.exe" -ArgumentList ('/n,"' + $folder + '"')
  $deadline = [DateTime]::UtcNow.AddSeconds(12)
  do {
    foreach ($window in $shell.Windows()) {
      try {
        if ($window.HWND -notin $existing -and $window.Document.Folder.Self.Path -eq $folder) {
          $explorer = [IntPtr]::new([long]$window.HWND)
          $fixtureView = $window.Document
          break
        }
      } catch { }
    }
    if ($explorer -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 220 }
  } while ($explorer -eq [IntPtr]::Zero -and [DateTime]::UtcNow -lt $deadline)
  if ($explorer -eq [IntPtr]::Zero) { throw 'A separate Explorer window for the fixture did not open.' }
  if (-not [ScodexDragInput]::MoveWindow($explorer, $display.Left, $display.Top, $offset, $display.Height, $true)) {
    throw 'Could not position the fixture Explorer window.'
  }
  [void][ScodexDragInput]::SetForegroundWindow($explorer)
  if ([ScodexDragInput]::GetForegroundWindow() -ne $explorer) {
    if (-not [ScodexDragInput]::SetWindowPos($explorer, [IntPtr]::new(-1), 0, 0, 0, 0, 0x43)) {
      throw 'Could not make the isolated Explorer window visible.'
    }
    $titleX = $display.Left + 48
    $titleY = $display.Top + 24
    if ([ScodexDragInput]::RootAt($titleX, $titleY) -ne $explorer) { throw 'The Explorer title bar is occluded.' }
    [void][ScodexDragInput]::SetCursorPos($titleX, $titleY)
    [ScodexDragInput]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
    [ScodexDragInput]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
  }
  if ([ScodexDragInput]::GetForegroundWindow() -ne $explorer) { throw 'Explorer did not receive foreground input.' }
  $folderSelection = $fixtureView.Folder.ParseName($targetItem.Name)
  $fileSelection = $fixtureView.Folder.ParseName($additionalItem.Name)
  if (-not $folderSelection -or -not $fileSelection) { throw 'The isolated Explorer fixtures are missing.' }
  $fixtureView.SelectItem($folderSelection, 29)
  $fixtureView.SelectItem($fileSelection, 1)
  $selection = $fixtureView.SelectedItems()
  $selected = @(for ($index = 0; $index -lt $selection.Count; $index++) { $selection.Item($index).Path })
  if ($selected.Count -ne 2 -or $targetItem.FullName -notin $selected -or $additionalItem.FullName -notin $selected) { throw 'Explorer did not select both fixtures.' }
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($explorer)
  $name = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty, $ItemName)
  $deadline = [DateTime]::UtcNow.AddSeconds(8)
  $item = $null
  do {
    foreach ($candidate in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $name)) {
      if (-not $candidate.Current.IsOffscreen -and
          ($candidate.Current.ControlType -eq [System.Windows.Automation.ControlType]::ListItem -or
           $candidate.Current.ControlType -eq [System.Windows.Automation.ControlType]::DataItem)) { $item = $candidate; break }
    }
    if (-not $item) { Start-Sleep -Milliseconds 200 }
  } while (-not $item -and [DateTime]::UtcNow -lt $deadline)
  if (-not $item) { throw 'Explorer fixture directory tile was not found.' }
  $scroll = $null
  if ($item.TryGetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern, [ref]$scroll)) { $scroll.ScrollIntoView() }
  [System.Windows.Point] $point = [System.Windows.Point]::new(0, 0)
  if (-not $item.TryGetClickablePoint([ref]$point)) {
    $bounds = $item.Current.BoundingRectangle
    if ($bounds.IsEmpty -or $bounds.Width -lt 4 -or $bounds.Height -lt 4) { throw 'Explorer folder is outside the visible list.' }
    $point = [System.Windows.Point]::new($bounds.X + $bounds.Width / 2, $bounds.Y + $bounds.Height / 2)
  }
  if ([ScodexDragInput]::RootAt([int]$point.X, [int]$point.Y) -ne $explorer) { throw 'Explorer folder drag point is occluded.' }
  $targetX = [int]($display.Left + $offset + $appWidth * 0.73)
  $targetY = [int]($display.Top + $display.Height * 0.58)
  if ($point.X -ge $display.Left + $offset -or $targetX -le $display.Left + $offset) { throw 'Drag points overlap window bounds.' }
  [void][ScodexDragInput]::SetCursorPos([int]$point.X, [int]$point.Y)
  [ScodexDragInput]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
  try {
    Start-Sleep -Milliseconds 100
    [void][ScodexDragInput]::SetCursorPos([int]$point.X + 14, [int]$point.Y)
    Start-Sleep -Milliseconds 220
    for ($i=1; $i -le 22; $i++) {
      $x = [int]($point.X + ($targetX - $point.X) * $i / 22)
      $y = [int]($point.Y + ($targetY - $point.Y) * $i / 22)
      [void][ScodexDragInput]::SetCursorPos($x, $y)
      Start-Sleep -Milliseconds 40
    }
    Start-Sleep -Milliseconds 500
  } finally {
    [ScodexDragInput]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
  }
  Start-Sleep -Milliseconds 500
} finally {
  if ($explorer -ne [IntPtr]::Zero) { [void][ScodexDragInput]::PostMessage($explorer, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) }
  [void][ScodexDragInput]::SetCursorPos($cursor.X, $cursor.Y)
  if ($previousFocus -ne [IntPtr]::Zero) { [void][ScodexDragInput]::SetForegroundWindow($previousFocus) }
}
