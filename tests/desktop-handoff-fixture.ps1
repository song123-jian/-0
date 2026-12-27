param([Parameter(Mandatory=$true)][string]$Directory)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class HandoffFixtureWindow {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr handle, int command);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr handle);
}
'@
$script:original = $null
$script:privateBox = $null
$script:marker = $null
$script:commits = 0
$script:sequence = ''
function Write-HandoffFixtureState {
  $value = @{ original = $(if ($script:original -and -not $script:original.IsDisposed) { $script:original.Handle.ToInt64() });
    commits = $script:commits; seen = $script:sequence;
    visible = $(if ($script:original -and -not $script:original.IsDisposed) { [HandoffFixtureWindow]::IsWindowVisible($script:original.Handle) } else { $false }) }
  [IO.File]::WriteAllText((Join-Path $Directory 'window.json'), ($value | ConvertTo-Json -Compress))
}
function New-HandoffFixtureWindow([string]$Title) {
  $form = New-Object Windows.Forms.Form
  $form.Text = $Title
  $form.StartPosition = 'Manual'
  $form.SetBounds(80, 110, 490, 240)
  $label = New-Object Windows.Forms.Label
  $label.Text = 'Original draft'
  $label.AccessibleName = $label.Text
  $label.SetBounds(25, 20, 390, 30)
  $form.Controls.Add($label)
  $box = New-Object Windows.Forms.TextBox
  $box.UseSystemPasswordChar = $true
  $box.AccessibleName = 'Fixture private entry'
  $box.SetBounds(25, 60, 300, 26)
  $box.Visible = $false
  $form.Controls.Add($box)
  $button = New-Object Windows.Forms.Button
  $button.Text = 'Commit original'
  $button.SetBounds(25, 105, 190, 30)
  $button.Add_Click({
    $script:commits++
    $script:marker.Text = 'Committed once'
    $script:marker.AccessibleName = $script:marker.Text
    Write-HandoffFixtureState
  })
  $form.Controls.Add($button)
  $script:original = $form
  $script:privateBox = $box
  $script:marker = $label
  $form.Show()
  [void][HandoffFixtureWindow]::ShowWindow($form.Handle, 5)
  return $form
}
$null = New-HandoffFixtureWindow 'Scodex handoff original fixture'
Write-HandoffFixtureState
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 65
$timer.Add_Tick({
  $request = Join-Path $Directory 'window-command.json'
  try { $command = [IO.File]::ReadAllText($request) | ConvertFrom-Json } catch { return }
  if ($command.id -eq $script:sequence) { return }
  $script:sequence = $command.id
  switch ($command.action) {
    'private' { $script:privateBox.Visible = $true; $script:privateBox.Text = 'synthetic-window-protected-value' }
    'manual' {
      $script:privateBox.Clear(); $script:privateBox.Visible = $false
      $script:marker.Text = 'Human changed draft'; $script:marker.AccessibleName = $script:marker.Text
    }
    'replace' { $script:original.Close(); $null = New-HandoffFixtureWindow 'Scodex handoff replacement fixture' }
    'exit' { [Windows.Forms.Application]::Exit() }
  }
  Write-HandoffFixtureState
})
$timer.Start()
[Windows.Forms.Application]::Run()
