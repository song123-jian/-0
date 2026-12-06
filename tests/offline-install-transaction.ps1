param(
    [Parameter(Mandatory)] [string] $PreviousExecutable,
    [Parameter(Mandatory)] [string] $NextExecutable,
    [Parameter(Mandatory)] [string] $ReportPath
)

$ErrorActionPreference = 'Stop'
$previous = (Resolve-Path -LiteralPath $PreviousExecutable).Path
$next = (Resolve-Path -LiteralPath $NextExecutable).Path
$version = [Diagnostics.FileVersionInfo]::GetVersionInfo($next).ProductVersion -replace '\.0$', ''
$reportDirectory = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($ReportPath))
$id = [guid]::NewGuid()
$fixture = Join-Path $reportDirectory ('installer-test-' + $id.ToString('N'))
$target = Join-Path $fixture '安装 路径'
$stage = $target + '.scodex-stage'
$backup = $target + '.scodex-rollback'
$source = Join-Path $fixture '安装介质'
$script = Join-Path (Split-Path -Parent $PSScriptRoot) 'build\offline-install-transaction.ps1'
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$report = @{ fixture = $fixture; status = 'pending'; checks = [Collections.Generic.List[object]]::new() }
$registry = [Microsoft.Win32.RegistryKey]::OpenBaseKey('CurrentUser', 'Registry64')
$installKey = "Software\$id"
$uninstallKey = "Software\Microsoft\Windows\CurrentVersion\Uninstall\$id"
$utf8 = [Text.UTF8Encoding]::new($false)

function Assert-That([bool] $Condition, [string] $Message) {
    if (!$Condition) { throw $Message }
}

function Make-Program([string] $Directory, [string] $Executable) {
    $product = [Diagnostics.FileVersionInfo]::GetVersionInfo($Executable).ProductName
    Assert-That ($product -in @('Scodex', 'Scodex-Offline')) "Unexpected fixture product name: $product"
    $program = "$product.exe"
    $null = [IO.Directory]::CreateDirectory((Join-Path $Directory 'resources\local-model'))
    $null = [IO.Directory]::CreateDirectory((Join-Path $Directory 'models'))
    $binary = Join-Path $Directory $program
    if ([IO.Path]::GetPathRoot($Executable) -eq [IO.Path]::GetPathRoot($binary)) {
        $null = New-Item -ItemType HardLink -Path $binary -Target $Executable
    } else { [IO.File]::Copy($Executable, $binary, $false) }
    foreach ($file in @("Uninstall $product.exe",'resources\app.asar','resources\local-model\llama-server.exe',
        'models\Qwen3-4B-Q4_K_M.gguf','models\LICENSE-Qwen3.txt','models\Qwen3-4B-GGUF-README.md')) {
        [IO.File]::WriteAllText((Join-Path $Directory $file), 'Rollback test fixture', $utf8)
    }
    $asar = Get-Item -LiteralPath (Join-Path $Directory 'resources\app.asar')
    $entries = @(@{ name = $program; bytes = $null },
        @{ name = 'resources/app.asar'; bytes = $asar.Length; sha256 = (Get-FileHash -LiteralPath $asar.FullName).Hash },
        @{ name = 'resources/local-model/llama-server.exe'; bytes = $null })
    [IO.File]::WriteAllText((Join-Path $Directory 'scodex-offline-files.json'), (ConvertTo-Json -InputObject $entries), $utf8)
}

function Invoke-Transaction([string] $Phase, [int] $ExpectedExit) {
    $records = & $powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $script -Phase $Phase -InstallRoot $target -SourceRoot $source -Version $version -AppGuid $id -UninstallKey $id 2>&1
    $transactionExit = $LASTEXITCODE
    $report.checks.Add(@{ phase = $Phase; exitCode = $transactionExit; output = ($records | Out-String).Trim() })
    Assert-That ($transactionExit -eq $ExpectedExit) "$Phase returned $transactionExit, expected $ExpectedExit."
}

try {
    Assert-That (!(Test-Path -LiteralPath $ReportPath)) 'The report already exists.'
    $null = [IO.Directory]::CreateDirectory($source)
    $savedProfile = Join-Path $fixture 'profile.json'
    [IO.File]::WriteAllText($savedProfile, '{"checkpoint":true}', $utf8)
    $profileHash = (Get-FileHash -LiteralPath $savedProfile).Hash
    Make-Program $target $previous
    $oldProduct = [Diagnostics.FileVersionInfo]::GetVersionInfo($previous).ProductName
    $newProduct = [Diagnostics.FileVersionInfo]::GetVersionInfo($next).ProductName
    $oldBinary = Join-Path $target "$oldProduct.exe"
    $newBinary = Join-Path $target "$newProduct.exe"
    $oldHash = (Get-FileHash -LiteralPath $oldBinary).Hash
    $oldVersion = [Diagnostics.FileVersionInfo]::GetVersionInfo($oldBinary).ProductVersion -replace '\.0$', ''
    $install = $registry.CreateSubKey($installKey)
    try { $install.SetValue('InstallLocation', $target) } finally { $install.Dispose() }
    $uninstall = $registry.CreateSubKey($uninstallKey)
    try { $uninstall.SetValue('DisplayVersion', $oldVersion) } finally { $uninstall.Dispose() }

    Invoke-Transaction Prepare 0
    Make-Program $stage $next
    $lockedPath = Join-Path $stage 'resources\local-model\llama-server.exe'
    $stream = [IO.File]::Open($lockedPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try { Invoke-Transaction Publish 2 } finally { $stream.Dispose() }
    Assert-That ((Get-FileHash -LiteralPath $oldBinary).Hash -eq $oldHash) 'Publish failure did not restore the previous executable.'
    Assert-That (!(Test-Path -LiteralPath $backup)) 'Publish failure left the previous installation inactive.'
    Invoke-Transaction Recover 0
    Assert-That (!(Test-Path -LiteralPath $stage)) 'Failed staging files were not reclaimed.'

    Invoke-Transaction Prepare 0
    Make-Program $stage $next
    Invoke-Transaction Publish 0
    Assert-That (Test-Path -LiteralPath $backup) 'The old program was not retained before registration.'
    Assert-That ((Get-FileHash -LiteralPath $newBinary).Hash -ne $oldHash) 'Publish did not expose the new executable.'
    # Model abrupt installer termination after publishing the files, before updating registration.
    Invoke-Transaction Recover 0
    Assert-That ((Get-FileHash -LiteralPath $oldBinary).Hash -eq $oldHash) 'Recovery did not restore the registered executable.'
    Assert-That (!(Test-Path -LiteralPath $backup) -and !(Test-Path -LiteralPath $stage)) 'Recovery left transaction directories behind.'
    Assert-That ((Get-FileHash -LiteralPath $savedProfile).Hash -eq $profileHash) 'Recovery touched user data.'

    Invoke-Transaction Prepare 0
    Make-Program $stage $next
    Invoke-Transaction Publish 0
    $uninstall = $registry.OpenSubKey($uninstallKey, $true)
    try { $uninstall.SetValue('DisplayVersion', $version) } finally { $uninstall.Dispose() }
    Invoke-Transaction Complete 0
    Assert-That ((Get-FileHash -LiteralPath $newBinary).Hash -eq (Get-FileHash -LiteralPath $next).Hash) 'The new executable did not remain installed.'
    if ($oldProduct -ne $newProduct) {
        Assert-That (!(Test-Path -LiteralPath $oldBinary)) 'The legacy executable remained installed.'
        Assert-That (!(Test-Path -LiteralPath (Join-Path $target "Uninstall $oldProduct.exe"))) 'The legacy uninstaller remained installed.'
    }
    Assert-That (!(Test-Path -LiteralPath $backup) -and !(Test-Path -LiteralPath $stage)) 'Commit left transaction directories behind.'
    Assert-That ((Get-FileHash -LiteralPath $savedProfile).Hash -eq $profileHash) 'Commit touched user data.'
    $report.status = '成功'
} catch {
    $report.status = '未测试（已执行，尚未通过验收）'
    $report.error = $_.Exception.Message
    Write-Error -Message $report.error -ErrorAction Continue
} finally {
    $registry.DeleteSubKey($uninstallKey, $false)
    $registry.DeleteSubKey($installKey, $false)
    $registry.Dispose()
    $output = [IO.StreamWriter]::new([IO.File]::Open($ReportPath,'CreateNew','Write'), $utf8)
    try { $output.Write(($report | ConvertTo-Json -Depth 5) + [char]10) } finally { $output.Dispose() }
}
if ($report.status -ne '成功') { exit 1 }
