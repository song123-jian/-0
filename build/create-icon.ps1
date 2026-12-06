$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

function New-ScodexIconBitmap([int]$size) {
    $bitmap = [Drawing.Bitmap]::new($size, $size, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    $graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $graphics.Clear([Drawing.Color]::Transparent)
    $graphics.ScaleTransform($size / 256.0, $size / 256.0)
    $background = [Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#2D303B'))
    $orbit = [Drawing.Pen]::new([Drawing.ColorTranslator]::FromHtml('#D2E1E2'), 7)
    $orbit.StartCap = $orbit.EndCap = [Drawing.Drawing2D.LineCap]::Round
    $node = [Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#D2E1E2'))
    try {
        $graphics.FillEllipse($background, 8, 8, 240, 240)
        foreach ($angle in @(-24, 54, 122)) {
            $state = $graphics.Save()
            $graphics.TranslateTransform(128, 128)
            $graphics.RotateTransform($angle)
            $graphics.DrawEllipse($orbit, -92, -48, 184, 96)
            $graphics.Restore($state)
        }
        $graphics.FillEllipse($node, 122, 118, 12, 12)
        foreach ($point in @(@(119, 31), @(63, 166), @(185, 161))) {
            $graphics.FillEllipse($background, $point[0] - 12, $point[1] - 12, 24, 24)
            $graphics.DrawEllipse($orbit, $point[0] - 9, $point[1] - 9, 18, 18)
        }
        return ,$bitmap
    } catch {
        $bitmap.Dispose()
        throw
    } finally {
        $graphics.Dispose(); $background.Dispose(); $orbit.Dispose(); $node.Dispose()
    }
}

$png = New-ScodexIconBitmap 512
try { $png.Save((Join-Path $PSScriptRoot 'icon.png'), [Drawing.Imaging.ImageFormat]::Png) }
finally { $png.Dispose() }

$sizes = @(16, 20, 24, 32, 40, 48, 64, 128, 256)
$frames = [Collections.Generic.List[object]]::new()
foreach ($size in $sizes) {
    $bitmap = New-ScodexIconBitmap $size
    $memory = [IO.MemoryStream]::new()
    try {
        $bitmap.Save($memory, [Drawing.Imaging.ImageFormat]::Png)
        $frames.Add([pscustomobject]@{ Size = $size; Bytes = $memory.ToArray() })
    } finally { $memory.Dispose(); $bitmap.Dispose() }
}
$stream = [IO.File]::Create((Join-Path $PSScriptRoot 'icon.ico'))
$writer = [IO.BinaryWriter]::new($stream)
try {
    $writer.Write([uint16]0); $writer.Write([uint16]1); $writer.Write([uint16]$frames.Count)
    $offset = 6 + 16 * $frames.Count
    foreach ($frame in $frames) {
        $dimension = if ($frame.Size -eq 256) { 0 } else { $frame.Size }
        $writer.Write([byte]$dimension); $writer.Write([byte]$dimension)
        $writer.Write([byte]0); $writer.Write([byte]0)
        $writer.Write([uint16]1); $writer.Write([uint16]32)
        $writer.Write([uint32]$frame.Bytes.Length); $writer.Write([uint32]$offset)
        $offset += $frame.Bytes.Length
    }
    foreach ($frame in $frames) { $writer.Write([byte[]]$frame.Bytes) }
} finally { $writer.Dispose() }

$svg = @"
<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <circle cx="128" cy="128" r="120" fill="#2D303B"/>
  <g fill="none" stroke="#D2E1E2" stroke-width="7" stroke-linecap="round">
    <ellipse cx="128" cy="128" rx="92" ry="48" transform="rotate(-24 128 128)"/>
    <ellipse cx="128" cy="128" rx="92" ry="48" transform="rotate(54 128 128)"/>
    <ellipse cx="128" cy="128" rx="92" ry="48" transform="rotate(122 128 128)"/>
    <circle cx="119" cy="31" r="9" fill="#2D303B"/>
    <circle cx="63" cy="166" r="9" fill="#2D303B"/>
    <circle cx="185" cy="161" r="9" fill="#2D303B"/>
  </g>
  <circle cx="128" cy="124" r="6" fill="#D2E1E2"/>
</svg>
"@
[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'icon.svg'), $svg + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
Write-Output ('Created orbital app icon: PNG 512px; ICO sizes ' + ($sizes -join ', '))
