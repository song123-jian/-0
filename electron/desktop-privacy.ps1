function Test-DesktopPrivateSurface($target) {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  $condition = New-Object System.Windows.Automation.PropertyCondition ([System.Windows.Automation.AutomationElement]::IsPasswordProperty), $true
  $selected = [IntPtr][long]$target.handle
  $related = @($selected) + @([ScodexWindow]::List() | Where-Object {
    $_ -ne $selected -and [ScodexWindow]::ProcessId($_) -eq $target.process_id -and [ScodexWindow]::HasSameRootOwner($selected, $_)
  })
  foreach ($handle in $related) {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
    if ($null -eq $root -or $root.Current.ProcessId -ne $target.process_id) { return $true }
    $protected = $root.FindAll([System.Windows.Automation.TreeScope]::Subtree, $condition)
    foreach ($element in $protected) { if (-not $element.Current.IsOffscreen) { return $true } }
  }
  return $false
}

function Assert-DesktopPublicSurface($target) {
  if (Test-DesktopPrivateSurface $target) { throw 'SCODEX_DESKTOP_PRIVATE_INPUT' }
}

if ($data.action -eq 'privacy') {
  try {
    $target = Select-DesktopWindow
    Assert-DesktopProcessAllowed $target.process_id
    [Console]::Write((@{restricted=(Test-DesktopPrivateSurface $target)} | ConvertTo-Json -Compress))
  } catch { [Console]::Write((@{error=$_.Exception.Message} | ConvertTo-Json -Compress)) }
  return
}
