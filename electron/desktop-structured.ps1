$inputSent = $false
try {
  $target = Select-DesktopWindow
  Assert-DesktopProcessAllowed $target.process_id
  if ($data.handoff_identity) { Assert-DesktopPublicSurface $target }
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  $window = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr][long]$target.handle)
  if ($null -eq $window -or $window.Current.ProcessId -ne $target.process_id) { throw '无法读取该窗口的控件，请重新查看窗口。' }
  if ($target.minimized) { throw '目标窗口已最小化，请先激活窗口。' }
  if ($data.action -eq 'element') {
    if ($target.process_id -ne [int]$data.expected.process_id -or $target.handle -ne [long]$data.expected.handle) { throw 'Application window changed; inspect again.' }
    $all=$window.FindAll([System.Windows.Automation.TreeScope]::Subtree,[System.Windows.Automation.Condition]::TrueCondition)
    $element=$null
    for ($i=0;$i -lt [Math]::Min($all.Count,2000);$i++) {
      try { if (($all[$i].GetRuntimeId() -join ',') -eq ($data.element.runtime_id -join ',')) { $element=$all[$i]; break } } catch {}
    }
    if ($null -eq $element) { throw 'Element is unavailable; inspect again.' }
    $c=$element.Current
    Assert-DesktopProcessAllowed $c.ProcessId
    if ($c.IsPassword -or -not $c.IsEnabled -or $c.IsOffscreen -or $c.Name -ne [string]$data.element.name -or $c.ControlType.ProgrammaticName -ne [string]$data.element.control_type) { throw 'Element changed, is protected or unavailable; inspect again.' }
    if ($data.handoff_identity) { Assert-DesktopHandoffWindow $target; Assert-DesktopPublicSurface $target }
    switch ($data.operation) {
      'focus' { $element.SetFocus() }
      'invoke' { $p=$element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern); $p.Invoke() }
      'set_value' { $p=$element.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern); if($p.Current.IsReadOnly){throw 'Element is read only.'}; $p.SetValue([string]$data.text) }
      'select' { $p=$element.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern); $p.Select() }
      'toggle' { $p=$element.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern); $p.Toggle() }
      'expand' { $p=$element.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern); $p.Expand() }
      'collapse' { $p=$element.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern); $p.Collapse() }
      default { throw 'Unsupported structured operation.' }
    }
    $inputSent = $true
    Start-Sleep -Milliseconds 120
  }
  $nodes=@(); $queue=New-Object System.Collections.Queue
  $queue.Enqueue(@{ element=$window; depth=0 })
  $walker=[System.Windows.Automation.TreeWalker]::ControlViewWalker
  while ($queue.Count -gt 0 -and $nodes.Count -lt 300) {
    $entry=$queue.Dequeue(); $e=$entry.element
    try {
      $c=$e.Current
      if (-not $c.IsOffscreen -and -not $c.IsPassword -and (Test-DesktopProcessAllowed $c.ProcessId)) {
        $patterns=@(); foreach ($pair in @(@('invoke',[System.Windows.Automation.InvokePattern]::Pattern),@('set_value',[System.Windows.Automation.ValuePattern]::Pattern),@('select',[System.Windows.Automation.SelectionItemPattern]::Pattern),@('toggle',[System.Windows.Automation.TogglePattern]::Pattern),@('expand',[System.Windows.Automation.ExpandCollapsePattern]::Pattern))) {
          $p=$null; if ($e.TryGetCurrentPattern($pair[1],[ref]$p)) { $patterns += $pair[0] }
        }
        $rectangle = $null
        try { $rectangle = $c.BoundingRectangle } catch {}
        $bounds = $null
        if ($null -ne $rectangle -and -not $rectangle.IsEmpty -and $rectangle.Width -gt 0 -and $rectangle.Height -gt 0) {
          $numbers = @($rectangle.X, $rectangle.Y, $rectangle.Width, $rectangle.Height)
          if (-not ($numbers | Where-Object { [double]::IsNaN($_) -or [double]::IsInfinity($_) })) {
            $bounds = @{ x=$rectangle.X; y=$rectangle.Y; width=$rectangle.Width; height=$rectangle.Height }
          }
        }
        $nodes += @{ name=([string]$c.Name).Substring(0,[Math]::Min(500,([string]$c.Name).Length)); control_type=$c.ControlType.ProgrammaticName; automation_id=$c.AutomationId; process_id=$c.ProcessId; runtime_id=@($e.GetRuntimeId()); enabled=$c.IsEnabled; depth=$entry.depth; operations=$patterns; bounds=$bounds }
      }
      if ($entry.depth -lt 14 -and $queue.Count -lt 600) {
        $child=$walker.GetFirstChild($e); $count=0
        while ($null -ne $child -and $count -lt 300 -and $queue.Count -lt 600) { $queue.Enqueue(@{element=$child;depth=($entry.depth+1)}); $child=$walker.GetNextSibling($child); $count++ }
      }
    } catch {}
  }
  $after = Get-DesktopWindow ([IntPtr][long]$target.handle)
  Assert-DesktopHandoffWindow $after
  if ($data.handoff_identity) { Assert-DesktopPublicSurface $after }
  if ($after.process_id -ne $target.process_id) { throw 'Application window changed; inspect again.' }
  [Console]::Write((@{ window=$after; windows=@(if (-not $data.handoff_identity) { Get-DesktopWindowList | Select-Object -First 80 }); elements=$nodes; truncated=($queue.Count -gt 0) } | ConvertTo-Json -Depth 8 -Compress))
} catch { [Console]::Write((@{error=$_.Exception.Message;input_sent=$inputSent;private_input=($_.Exception.Message -eq 'SCODEX_DESKTOP_PRIVATE_INPUT')}|ConvertTo-Json -Compress)) }
