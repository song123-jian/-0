param(
    [Parameter(Mandatory)] [ValidateSet('Prepare', 'Publish', 'Complete', 'Recover')] [string] $Phase,
    [Parameter(Mandatory)] [string] $InstallRoot,
    [Parameter(Mandatory)] [string] $SourceRoot,
    [Parameter(Mandatory)] [version] $Version,
    [Parameter(Mandatory)] [guid] $AppGuid,
    [Parameter(Mandatory)] [string] $UninstallKey
)

$ErrorActionPreference = 'Stop'
$programName = 'Scodex.exe'
$uninstallerName = 'Uninstall Scodex.exe'
$legacyProgramName = 'Scodex-Offline.exe'
$legacyUninstallerName = 'Uninstall Scodex-Offline.exe'
$inventoryName = 'scodex-offline-files.json'
$markerName = '.scodex-install-transaction.json'
$modelPaths = @('models\Qwen3-4B-Q4_K_M.gguf', 'models\LICENSE-Qwen3.txt', 'models\Qwen3-4B-GGUF-README.md')

function Get-Entry([string] $Location) {
    try { $entry = Get-Item -LiteralPath $Location -Force }
    catch [System.Management.Automation.ItemNotFoundException] { return $null }
    if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "A link is not allowed in this installation: $Location" }
    return $entry
}

function Get-InstallFiles([string] $Directory) {
    $result = @{}
    $folders = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
    $folders.Push([IO.DirectoryInfo]::new($Directory))
    while ($folders.Count) {
        foreach ($entry in $folders.Pop().EnumerateFileSystemInfos()) {
            if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "A link is not allowed in the package: $($entry.FullName)" }
            if ($entry -is [IO.DirectoryInfo]) { $folders.Push($entry) }
            else { $result.Add($entry.FullName.Substring($Directory.Length + 1), $entry) }
        }
    }
    return $result
}

function Get-Registration {
    $hive = [Microsoft.Win32.RegistryKey]::OpenBaseKey('CurrentUser', 'Registry64')
    try {
        $installKey = $hive.OpenSubKey("Software\$AppGuid")
        $uninstall = $hive.OpenSubKey("Software\Microsoft\Windows\CurrentVersion\Uninstall\$UninstallKey")
        try {
            return @{
                root = $(if ($installKey) { $installKey.GetValue('InstallLocation') })
                version = $(if ($uninstall) { $uninstall.GetValue('DisplayVersion') })
            }
        } finally {
            if ($installKey) { $installKey.Dispose() }
            if ($uninstall) { $uninstall.Dispose() }
        }
    } finally { $hive.Dispose() }
}

function Assert-AppClosed {
    foreach ($process in (Get-Process -Name 'Scodex','Scodex-Offline','llama-server','Uninstall Scodex','Uninstall Scodex-Offline' -ErrorAction SilentlyContinue)) {
        $exe = $process.Path
        if ($exe -and $exe.StartsWith($target + '\', [StringComparison]::OrdinalIgnoreCase)) {
            throw 'Close Scodex before placing or replacing the installed files.'
        }
    }
}

function Read-Marker([string] $Directory) {
    $entry = Get-Entry (Join-Path $Directory $markerName)
    if (!$entry) { return $null }
    $marker = Get-Content -LiteralPath $entry.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
    $markerVersion = [version]::Parse($marker.version)
    if ($marker.kind -cne 'ScodexOfflineSetup' -or $marker.target -ne $target -or $markerVersion.Major -lt 1) {
        throw 'The saved installation transaction does not match this installation directory.'
    }
    return $marker
}

function Write-Marker {
    $file = Join-Path $stage $markerName
    $marker = @{ kind = 'ScodexOfflineSetup'; target = $target; version = $Version.ToString() } | ConvertTo-Json -Compress
    $stream = [IO.File]::Open($file, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($marker)
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush($true)
    } finally { $stream.Dispose() }
}

function Assert-OfflineProgram([hashtable] $Files, [switch] $AllowLegacy) {
    $executable = $programName
    $uninstaller = $uninstallerName
    $product = 'Scodex'
    if ($AllowLegacy -and !$Files.ContainsKey($programName)) {
        $executable = $legacyProgramName
        $uninstaller = $legacyUninstallerName
        $product = 'Scodex-Offline'
    }
    foreach ($name in @($executable, $uninstaller, 'resources\app.asar') + $modelPaths) {
        if (!$Files.ContainsKey($name) -or $Files[$name].Length -eq 0) { throw "The program is incomplete: $name" }
    }
    if ([Diagnostics.FileVersionInfo]::GetVersionInfo($Files[$executable].FullName).ProductName -cne $product) {
        throw 'The executable is not the Scodex offline edition.'
    }
}

function Read-Inventory([IO.FileInfo] $File) {
    return (Get-Content -LiteralPath $File.FullName -Raw -Encoding UTF8 | ConvertFrom-Json)
}

function Get-Sha256([string] $Location) {
    $algorithm = [Security.Cryptography.SHA256]::Create()
    try {
        $stream = [IO.File]::OpenRead($Location)
        try { return [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-', '') }
        finally { $stream.Dispose() }
    } finally { $algorithm.Dispose() }
}

function Assert-StagedProgram([hashtable] $Files) {
    Assert-OfflineProgram $Files
    $fileVersion = [Diagnostics.FileVersionInfo]::GetVersionInfo($Files[$programName].FullName)
    if ($fileVersion.ProductVersion -ne ($Version.ToString() + '.0') -or !$Files.ContainsKey($inventoryName)) {
        throw 'The staged executable does not match this package version.'
    }
    $entries = Read-Inventory $Files[$inventoryName]
    $verified = @{}
    foreach ($entry in $entries) {
        $name = $entry.name.Replace('/', '\')
        if (!$Files.ContainsKey($name) -or ($null -ne $entry.bytes -and $Files[$name].Length -ne $entry.bytes) -or
            ($null -eq $entry.bytes -and $Files[$name].Length -eq 0)) {
            throw "A packaged file is missing or incomplete: $name"
        }
        if ($entry.sha256 -and (Get-Sha256 $Files[$name].FullName) -ne $entry.sha256) {
            throw "A packaged file failed integrity verification: $name"
        }
        $verified.Add($name, $entry.sha256)
    }
    if (!$verified['resources\app.asar'] -or !$verified.ContainsKey($programName) -or
        !$verified.ContainsKey('resources\local-model\llama-server.exe')) {
        throw 'The package is missing a required integrity record.'
    }
}

function Assert-ReplacementIsOwned([hashtable] $OldFiles, [hashtable] $NewFiles) {
    $oldNames = @{}
    if ($OldFiles.ContainsKey($inventoryName)) {
        foreach ($entry in (Read-Inventory $OldFiles[$inventoryName])) {
            $oldNames.Add($entry.name.Replace('/', '\'), $true)
        }
        # NSIS writes the old uninstaller after the package inventory is created.
        if ($oldNames.ContainsKey($legacyProgramName)) {
            $oldNames[$legacyUninstallerName] = $true
        }
    }
    foreach ($name in $OldFiles.Keys) {
        if (!$NewFiles.ContainsKey($name) -and !$oldNames.ContainsKey($name)) {
            throw "Move the file that did not come from the installer to another location first: $name"
        }
    }
}

function Remove-OwnedStage {
    if (!(Get-Entry $stage)) { return }
    if (!(Read-Marker $stage)) { throw 'The staging directory belongs to another operation.' }
    $null = Get-InstallFiles $stage
    [IO.Directory]::Delete($stage, $true)
}

function Complete-Installation {
    $marker = Read-Marker $target
    $registration = Get-Registration
    if (!$marker -or $registration.root -ne $target -or $registration.version -ne $marker.version) {
        throw 'The executable and uninstall registration are not committed to the same installation.'
    }
    if (Get-Entry $backup) {
        Assert-ReplacementIsOwned (Get-InstallFiles $backup) (Get-InstallFiles $target)
        [IO.Directory]::Delete($backup, $true)
    }
    [IO.File]::Delete((Join-Path $target $markerName))
}

function Restore-Installation {
    $pending = if (Get-Entry $target) { Read-Marker $target }
    if (Get-Entry $backup) {
        $registration = Get-Registration
        if ($pending -and $registration.root -eq $target -and $registration.version -eq $pending.version) {
            Complete-Installation
        } else {
            if (!$pending -and !(Read-Marker $stage)) { throw 'The rollback directory could not be linked to this installation.' }
            Assert-OfflineProgram (Get-InstallFiles $backup) -AllowLegacy
            if ($pending) {
                if (Get-Entry $stage) { throw 'Both installation staging locations are occupied.' }
                [IO.Directory]::Move($target, $stage)
            } elseif (Get-Entry $target) {
                throw 'The installation path was occupied during recovery. The rollback directory is intact.'
            }
            [IO.Directory]::Move($backup, $target)
        }
    } elseif ($pending) {
        $registration = Get-Registration
        if ($registration.root -eq $target -and $registration.version -eq $pending.version) {
            Complete-Installation
        } else {
            if (Get-Entry $stage) { throw 'Both installation staging locations are occupied.' }
            [IO.Directory]::Move($target, $stage)
        }
    }
    Remove-OwnedStage
}

try {
    if ($InstallRoot -notmatch '^[A-Za-z]:\\') { throw 'Choose a local installation path with a drive letter.' }
    if ($UninstallKey -notmatch '^[A-Za-z0-9_.{}-]+$') { throw 'Invalid uninstall registration key.' }
    $target = [IO.Path]::GetFullPath($InstallRoot).TrimEnd('\')
    $parent = [IO.Path]::GetDirectoryName($target)
    if (!$parent) { throw 'Select a folder rather than the drive root.' }
    $stage = $target + '.scodex-stage'
    $backup = $target + '.scodex-rollback'
    $source = [IO.Path]::GetFullPath($SourceRoot).TrimEnd('\')
    foreach ($location in @($target, $stage, $backup)) {
        if ($source -eq $location -or $source.StartsWith($location + '\', [StringComparison]::OrdinalIgnoreCase)) {
            throw 'Keep the installation media outside the installed application folder.'
        }
    }
    for ($directory = [IO.DirectoryInfo]::new($parent); $directory; $directory = $directory.Parent) {
        $null = Get-Entry $directory.FullName
    }
    Assert-AppClosed

    switch ($Phase) {
        'Prepare' {
            Restore-Installation
            $registration = Get-Registration
            if ($registration.root -and [IO.Path]::GetFullPath($registration.root).TrimEnd('\') -ne $target) {
                throw 'Install the upgrade in the currently registered Scodex folder.'
            }
            if (Get-Entry $target) {
                $files = Get-InstallFiles $target
                if ($registration.root) { Assert-OfflineProgram $files -AllowLegacy }
                elseif ($files.Count -or [IO.Directory]::GetFileSystemEntries($target).Length) { throw 'Select an empty directory for a new installation.' }
            }
            $null = [IO.Directory]::CreateDirectory($stage)
            Write-Marker
        }
        'Publish' {
            if ((Read-Marker $stage).version -ne $Version.ToString() -or (Get-Entry $backup)) {
                throw 'No matching staged installation is available.'
            }
            $files = Get-InstallFiles $stage
            Assert-StagedProgram $files
            if (Get-Entry $target) {
                $registration = Get-Registration
                if ($registration.root -eq $target) {
                    $previous = Get-InstallFiles $target
                    Assert-OfflineProgram $previous -AllowLegacy
                    Assert-ReplacementIsOwned $previous $files
                    [IO.Directory]::Move($target, $backup)
                } else {
                    [IO.Directory]::Delete($target, $false)
                }
            }
            try { [IO.Directory]::Move($stage, $target) }
            catch {
                if ((Get-Entry $backup) -and !(Get-Entry $target)) { [IO.Directory]::Move($backup, $target) }
                throw
            }
        }
        'Complete' { Complete-Installation }
        'Recover' { Restore-Installation }
    }
    exit 0
} catch {
    $message = $_.Exception.Message
    [Console]::Error.WriteLine($message)
    if ($env:SCODEX_OFFLINE_SETUP_LOG) {
        try {
            $diagnostic = [ordered]@{ phase = $Phase; target = $target; version = $Version.ToString(); error = $message }
            $diagnostic | ConvertTo-Json -Compress | Add-Content -LiteralPath $env:SCODEX_OFFLINE_SETUP_LOG -Encoding UTF8
        } catch {
            [Console]::Error.WriteLine('Unable to record the installation diagnostic.')
        }
    }
    exit 2
}
