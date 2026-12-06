param(
    [Parameter(Mandatory)] [string] $InstallerDirectory,
    [Parameter(Mandatory)] [string] $ReportsDirectory,
    [switch] $LocalRoles,
    [switch] $ExportSerial
)

$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$isAdmin = $identity.Groups.Value -contains 'S-1-5-32-544'
$adapters = @(Get-NetAdapter -ErrorAction SilentlyContinue | Select-Object Name, Status, InterfaceDescription)
$routes = @(Get-NetRoute -DestinationPrefix '0.0.0.0/0', '::/0' -ErrorAction SilentlyContinue | Select-Object InterfaceAlias, NextHop)
$tools = @(Get-Command codex, node, python, git -CommandType Application -ErrorAction SilentlyContinue |
    Where-Object Source -NotLike '*\Microsoft\WindowsApps\*' | Select-Object Name, Source)
if ($isAdmin -or $routes.Count -or @($adapters | Where-Object Status -EQ 'Up').Count -or $tools.Count) {
    throw 'Use a standard Windows account on a clean machine with the external network disconnected.'
}

$media = (Resolve-Path -LiteralPath $InstallerDirectory).Path
$installers = @(Get-ChildItem -LiteralPath $media -Filter 'Scodex-Workbench-Setup-*.exe' -File)
if ($installers.Count -ne 1) { throw 'Expected one Scodex offline setup executable.' }
$reports = [IO.Directory]::CreateDirectory($ReportsDirectory).FullName
$testId = [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss')
$source = Join-Path $reports ('Setup ' + [char]0x5B89 + [char]0x88C5 + ' ' + $testId)
[IO.Directory]::CreateDirectory($source) | Out-Null
Copy-Item -LiteralPath $installers[0].FullName, (Join-Path $media 'models') -Destination $source -Recurse
$installer = Join-Path $source $installers[0].Name
$proof = [ordered]@{
    os = Get-CimInstance Win32_OperatingSystem | Select-Object Caption, Version, BuildNumber, OSArchitecture
    cpu = Get-CimInstance Win32_Processor | Select-Object Name, NumberOfLogicalProcessors
    memoryBytes = (Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory
    standardUser = !$isAdmin
    adapters = $adapters
    defaultRoutes = $routes
    externalTools = $tools
    setup = $installer
    setupSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $installer).Hash
}

$proof.setupExit = (Start-Process -FilePath $installer -Wait -PassThru).ExitCode
if ($proof.setupExit -ne 0) { throw ('Scodex installer exited with ' + $proof.setupExit) }
$shortcut = @(Get-ChildItem -LiteralPath ([Environment]::GetFolderPath('Desktop')) -Filter 'Scodex*.lnk' -File)
if ($shortcut.Count -ne 1) { throw 'Expected one Scodex desktop shortcut.' }
$shell = New-Object -ComObject WScript.Shell
$program = Get-Item -LiteralPath $shell.CreateShortcut($shortcut[0].FullName).TargetPath
$proof.installedProgram = $program.FullName
$proof.installedSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $program.FullName).Hash
$proof.modelSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $program.DirectoryName 'models\Qwen3-4B-Q4_K_M.gguf')).Hash

$runner = Join-Path $reports 'harness-node'
if (!(Test-Path -LiteralPath $runner)) {
    Expand-Archive -LiteralPath (Join-Path $program.DirectoryName 'resources\workspace-tools\node.zip') -DestinationPath $runner
}
$node = @(Get-ChildItem -LiteralPath $runner -Filter 'node.exe' -Recurse -File)
if ($node.Count -ne 1) { throw 'Expected the Node binary from the Scodex installer.' }
$env:Path = $env:SystemRoot + '\System32;' + $env:SystemRoot
$output = Join-Path $reports ('project-' + $testId + '.json')
$outer = Join-Path $reports ('clean-windows-' + $testId + '.json')
$flags = @('--workspace-default', '--resume-after-edit', '--first-chat', '--discover-defect')
if ($LocalRoles) { $flags += '--local-roles' }
$harness = Join-Path $PSScriptRoot 'offline-project-ui.cjs'
& $node[0].FullName $harness $program.FullName $output @flags
$runExit = $LASTEXITCODE
$results = if (Test-Path -LiteralPath $output) { [IO.File]::ReadAllText($output) | ConvertFrom-Json }
$envelope = @{ exitCode = $runExit; environment = $proof; result = $results } | ConvertTo-Json -Depth 20 -Compress
$utf8 = [Text.UTF8Encoding]::new($false)
[IO.File]::WriteAllText($outer, $envelope, $utf8)

if ($ExportSerial) {
    $port = [IO.Ports.SerialPort]::new('COM1', 115200)
    $port.WriteTimeout = 10000
    try {
        $port.Open()
        $port.WriteLine('SCODEX-EVIDENCE ' + [Convert]::ToBase64String($utf8.GetBytes($envelope)))
    } finally { $port.Dispose() }
}
Write-Output ('Acceptance report: ' + $outer)
exit $runExit
