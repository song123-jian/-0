param([string]$OutputDirectory = $PSScriptRoot)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
[IO.Directory]::CreateDirectory($OutputDirectory) | Out-Null
function New-ScodexIconBitmap([int]$Size) {
    $bitmap = [Drawing.Bitmap]::new($Size, $Size, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    $graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $graphics.Clear([Drawing.Color]::Transparent)
    $graphics.ScaleTransform($Size / 256.0, $Size / 256.0)
    $tile = [Drawing.Drawing2D.GraphicsPath]::new()
    $tile.AddArc(12, 12, 104, 104, 180, 90)
    $tile.AddArc(140, 12, 104, 104, 270, 90)
    $tile.AddArc(140, 140, 104, 104, 0, 90)
    $tile.AddArc(12, 140, 104, 104, 90, 90)
    $tile.CloseFigure()
    $background = [Drawing.Drawing2D.LinearGradientBrush]::new([Drawing.PointF]::new(28, 20), [Drawing.PointF]::new(226, 242), [Drawing.ColorTranslator]::FromHtml('#20464B'), [Drawing.ColorTranslator]::FromHtml('#0E1B2B'))
    $edge = [Drawing.Pen]::new([Drawing.Color]::FromArgb(28, 255, 255, 255), 2)
    $letter = [Drawing.Drawing2D.GraphicsPath]::new()
    $letter.AddLine(163, 76, 112, 76)
    $letter.AddBezier(112, 76, 91, 76, 78, 89, 78, 106)
    $letter.AddBezier(78, 106, 78, 122, 90, 132, 109, 132)
    $letter.AddLine(109, 132, 145, 132)
    $letter.AddBezier(145, 132, 165, 132, 177, 144, 177, 161)
    $letter.AddBezier(177, 161, 177, 178, 163, 190, 143, 190)
    $letter.AddLine(143, 190, 84, 190)
    $ink = [Drawing.Drawing2D.LinearGradientBrush]::new([Drawing.PointF]::new(88, 74), [Drawing.PointF]::new(174, 192), [Drawing.ColorTranslator]::FromHtml('#E2FFF4'), [Drawing.ColorTranslator]::FromHtml('#66DDB8'))
    $stroke = [Drawing.Pen]::new($ink, 19)
    $stroke.StartCap = $stroke.EndCap = [Drawing.Drawing2D.LineCap]::Round
    $stroke.LineJoin = [Drawing.Drawing2D.LineJoin]::Round
    $spark = [Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#F5D298'))
    [Drawing.PointF[]]$points = @([Drawing.PointF]::new(191, 45), [Drawing.PointF]::new(196, 59), [Drawing.PointF]::new(210, 64), [Drawing.PointF]::new(196, 69), [Drawing.PointF]::new(191, 83), [Drawing.PointF]::new(186, 69), [Drawing.PointF]::new(172, 64), [Drawing.PointF]::new(186, 59))
    try {
        $graphics.FillPath($background, $tile)
        $graphics.DrawPath($edge, $tile)
        $graphics.DrawPath($stroke, $letter)
        $graphics.FillPolygon($spark, $points)
        return ,$bitmap
    } catch { $bitmap.Dispose(); throw }
    finally { $graphics.Dispose(); $tile.Dispose(); $background.Dispose(); $edge.Dispose(); $letter.Dispose(); $ink.Dispose(); $stroke.Dispose(); $spark.Dispose() }
}
$png = New-ScodexIconBitmap 512
try { $png.Save((Join-Path $OutputDirectory 'icon.png'), [Drawing.Imaging.ImageFormat]::Png) }
finally { $png.Dispose() }
$sizes = @(16, 20, 24, 32, 40, 48, 64, 128, 256)
$frames = [Collections.Generic.List[object]]::new()
foreach ($size in $sizes) {
    $bitmap = New-ScodexIconBitmap $size
    $memory = [IO.MemoryStream]::new()
    try { $bitmap.Save($memory, [Drawing.Imaging.ImageFormat]::Png); $frames.Add([pscustomobject]@{ Size = $size; Bytes = $memory.ToArray() }) }
    finally { $memory.Dispose(); $bitmap.Dispose() }
}
$writer = [IO.BinaryWriter]::new([IO.File]::Create((Join-Path $OutputDirectory 'icon.ico')))
try {
    $writer.Write([uint16]0); $writer.Write([uint16]1); $writer.Write([uint16]$frames.Count)
    $offset = 6 + 16 * $frames.Count
    foreach ($frame in $frames) {
        $dimension = if ($frame.Size -eq 256) { 0 } else { $frame.Size }
        $writer.Write([byte]$dimension); $writer.Write([byte]$dimension); $writer.Write([byte]0); $writer.Write([byte]0)
        $writer.Write([uint16]1); $writer.Write([uint16]32); $writer.Write([uint32]$frame.Bytes.Length); $writer.Write([uint32]$offset)
        $offset += $frame.Bytes.Length
    }
    foreach ($frame in $frames) { $writer.Write([byte[]]$frame.Bytes) }
} finally { $writer.Dispose() }
$svg = @"
<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="tile" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#20464B"/><stop offset="1" stop-color="#0E1B2B"/></linearGradient>
    <linearGradient id="ink" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#E2FFF4"/><stop offset="1" stop-color="#66DDB8"/></linearGradient>
  </defs>
  <rect x="12" y="12" width="232" height="232" rx="52" fill="url(#tile)" stroke="#FFFFFF" stroke-opacity=".11" stroke-width="2"/>
  <path d="M163 76H112C91 76 78 89 78 106S90 132 109 132H145C165 132 177 144 177 161S163 190 143 190H84" fill="none" stroke="url(#ink)" stroke-width="19" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M191 45L196 59L210 64L196 69L191 83L186 69L172 64L186 59Z" fill="#F5D298"/>
</svg>
"@
[IO.File]::WriteAllText((Join-Path $OutputDirectory 'icon.svg'), $svg + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
Write-Output ('Created Scodex S icon with PNG 512px and ICO sizes ' + ($sizes -join ', '))
