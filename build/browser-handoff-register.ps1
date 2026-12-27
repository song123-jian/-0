param(
  [ValidateSet('Register','Unregister')][string]$Action = 'Register',
  [ValidateSet('Chrome','Edge','Both')][string]$Browser = 'Both'
)
$ErrorActionPreference = 'Stop'
$hostName = 'com.scodex.browser_handoff'
$root = (Resolve-Path -LiteralPath $PSScriptRoot).Path
$manifest = Join-Path $root ($hostName + '.json')
$exe = Join-Path $root 'scodex-browser-handoff.exe'
$paths = @()
if ($Browser -in @('Chrome','Both')) { $paths += "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName" }
if ($Browser -in @('Edge','Both')) { $paths += "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$hostName" }
foreach ($key in $paths) {
  if ((Test-Path -LiteralPath $key) -and (Get-Item -LiteralPath $key).GetValue('') -ne $manifest) {
    throw "现有注册属于其他副本，保持原状。$key"
  }
}
if ($Action -eq 'Register') {
  if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw '未找到已生成的 Scodex 浏览器桥接程序。' }
  $value = [ordered]@{ name=$hostName; description='Scodex browser handoff'; path=$exe; type='stdio'; allowed_origins=@('chrome-extension://paanplaabmlfakhjniobjikgagapcfeh/') }
  $json = $value | ConvertTo-Json -Compress
  if (Test-Path -LiteralPath $manifest) {
    if ([IO.File]::ReadAllText($manifest) -ne $json) { throw '现有桥接清单与当前路径不一致。' }
  } else {
    $stream = [IO.File]::Open($manifest,[IO.FileMode]::CreateNew)
    try { $bytes = [Text.UTF8Encoding]::new($false).GetBytes($json); $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
  }
  foreach ($key in $paths) {
    if (-not (Test-Path -LiteralPath $key)) { New-Item -Path $key -Force | Out-Null }
    Set-Item -LiteralPath $key -Value $manifest
    if ((Get-Item -LiteralPath $key).GetValue('') -ne $manifest) { throw "浏览器桥接注册回读失败。$key" }
  }
} else {
  foreach ($key in $paths) {
    if (Test-Path -LiteralPath $key) { Remove-Item -LiteralPath $key }
    if (Test-Path -LiteralPath $key) { throw "浏览器桥接注销未生效。$key" }
  }
}
[pscustomobject]@{ action=$Action; browser=$Browser; registryKeys=$paths; manifest=$manifest } | ConvertTo-Json -Compress
