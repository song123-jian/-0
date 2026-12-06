param(
    [Parameter(Mandatory)] [string] $SourceRoot,
    [string] $InstallRoot
)

$ErrorActionPreference = 'Stop'
$modelName = 'Qwen3-4B-Q4_K_M.gguf'
$modelHash = '7485FE6F11AF29433BC51CAB58009521F205840F5B4AE3A32FA7F92E8534FDF5'
$modelSize = 2497280256
$source = [IO.Path]::GetFullPath((Join-Path $SourceRoot 'models'))
$assets = @('LICENSE-Qwen3.txt', 'Qwen3-4B-GGUF-README.md', $modelName)

function Get-OrdinaryItem([string] $Location, [bool] $Directory = $false) {
    $item = if ($Directory) { [IO.DirectoryInfo]::new($Location) } else { [IO.FileInfo]::new($Location) }
    if (!$item.Exists -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Expected a regular file or directory.'
    }
    return $item
}

function Get-Sha256([string] $Location) {
    $algorithm = [Security.Cryptography.SHA256]::Create()
    try {
        $stream = [IO.File]::OpenRead($Location)
        try { return [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-', '') }
        finally { $stream.Dispose() }
    } finally { $algorithm.Dispose() }
}

try {
    $null = Get-OrdinaryItem $source $true
    foreach ($asset in $assets) {
        $null = Get-OrdinaryItem (Join-Path $source $asset)
    }
    $model = Get-OrdinaryItem (Join-Path $source $modelName)
    if ($model.Length -ne $modelSize -or (Get-Sha256 $model.FullName) -cne $modelHash) {
        throw 'The bundled model failed verification.'
    }

    if (!$InstallRoot) { exit 0 }
    $install = [IO.Path]::GetFullPath($InstallRoot).TrimEnd('\')
    if ($source.StartsWith($install + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Install to a different folder from the offline setup files.'
    }
    $destination = Join-Path $install 'models'
    $null = [IO.Directory]::CreateDirectory($destination)
    $null = Get-OrdinaryItem $destination $true

    foreach ($asset in $assets) {
        $sourceFile = Join-Path $source $asset
        $destinationFile = Join-Path $destination $asset
        $hash = if ($asset -ceq $modelName) { $modelHash } else { (Get-Sha256 $sourceFile) }
        if ([IO.File]::Exists($destinationFile)) {
            $installed = Get-OrdinaryItem $destinationFile
            if ((Get-Sha256 $installed.FullName) -cne $hash) {
                throw 'A different file already exists at the model destination.'
            }
            continue
        }
        $staged = $destinationFile + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
        try {
            [IO.File]::Copy($sourceFile, $staged, $false)
            if ((Get-Sha256 $staged) -cne $hash) {
                throw 'The installed asset failed verification.'
            }
            [IO.File]::Move($staged, $destinationFile)
        } finally {
            [IO.File]::Delete($staged)
        }
    }
    exit 0
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 2
}
