param([Parameter(Mandatory=$true)][string]$RequestPath)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null
[Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null

function Await-Result($operation,[type]$resultType) {
    $method = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    } | Select-Object -First 1
    $task = $method.MakeGenericMethod($resultType).Invoke($null,@($operation))
    $task.GetAwaiter().GetResult()
}

$request = Get-Content -LiteralPath $RequestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$stream = $null
$bitmap = $null
try {
    $available = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object {$_.LanguageTag})
    if ($request.language) {
        $language = New-Object Windows.Globalization.Language ([string]$request.language)
        if (-not [Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($language)) {
            throw ('OCR language unavailable: ' + $request.language + '; available: ' + ($available -join ', '))
        }
        $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
    }
    else { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
    if ($null -eq $engine) {throw 'No installed Windows OCR language is available.'}
    $file = Await-Result ([Windows.Storage.StorageFile]::GetFileFromPathAsync([string]$request.image)) ([Windows.Storage.StorageFile])
    $stream = Await-Result ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decoder = Await-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await-Result ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $recognized = Await-Result ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $lines = @()
    foreach ($line in $recognized.Lines) {
        $words = @()
        foreach ($word in $line.Words) {
            $rect = $word.BoundingRect
            $words += [ordered]@{text=$word.Text; x=$rect.X; y=$rect.Y; width=$rect.Width; height=$rect.Height; confidence=$null}
        }
        $lines += [ordered]@{text=$line.Text; words=$words}
    }
    $result = [ordered]@{
        status='recognized'; engine='windows'; language=$engine.RecognizerLanguage.LanguageTag
        available_languages=$available; text=$recognized.Text; lines=$lines
        text_angle=$recognized.TextAngle; confidence=$null
        width=$bitmap.PixelWidth; height=$bitmap.PixelHeight
    }
}
catch { $result = [ordered]@{status='failed'; error=$_.Exception.Message} }
finally {
    if ($null -ne $bitmap) {$bitmap.Dispose()}
    if ($null -ne $stream) {$stream.Dispose()}
    [IO.File]::WriteAllText([string]$request.result,($result | ConvertTo-Json -Depth 8),[Text.UTF8Encoding]::new($false))
}
if ($result.status -eq 'failed') {exit 1}
