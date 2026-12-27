param([Parameter(Mandatory=$true)][string]$RequestPath)

$ErrorActionPreference = 'Stop'
$request = Get-Content -LiteralPath $RequestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$result = [ordered]@{status='failed'; error=$null}
$word = $null
$document = $null
$reopened = $null
$ownedPid = $null
$ownedStartTicks = $null
$mutex = [Threading.Mutex]::new($false,'Local\CodexDocumentConversionWord')
$hasLock = $false

function Get-EditableText($targetDocument) {
    $imageRanges = @()
    for ($imageIndex=1; $imageIndex -le $targetDocument.InlineShapes.Count; $imageIndex++) {
        $image = $targetDocument.InlineShapes.Item($imageIndex)
        $imageRanges += [pscustomobject]@{Start=$image.Range.Start; End=$image.Range.End}
    }
    $imageRanges = @($imageRanges | Sort-Object Start)
    $text = [Text.StringBuilder]::new()
    $cursor = $targetDocument.Content.Start
    foreach ($range in $imageRanges) {
        if ($range.Start -ge $cursor) {
            [void]$text.Append($targetDocument.Range($cursor,$range.Start).Text)
            $cursor = $range.End
        }
    }
    [void]$text.Append($targetDocument.Range($cursor,$targetDocument.Content.End).Text)
    return $text.ToString()
}

try {
    try {$hasLock = $mutex.WaitOne([TimeSpan]::FromSeconds([double]$request.timeout))}
    catch [Threading.AbandonedMutexException] {$hasLock = $true}
    if (-not $hasLock) {throw 'Timed out waiting for the local Word conversion lock.'}
    if ([IO.Path]::GetExtension([string]$request.input).ToLowerInvariant() -eq '.pdf') {
        throw 'Native Word PDF import is disabled; extract or OCR first.'
    }
    if (Test-Path -LiteralPath ([string]$request.output)) { throw 'Output already exists.' }
    $existingPids = @(Get-Process -Name WINWORD -ErrorAction SilentlyContinue | ForEach-Object {$_.Id})
    $word = New-Object -ComObject Word.Application
    $newProcesses = @(Get-Process -Name WINWORD -ErrorAction SilentlyContinue | Where-Object {$existingPids -notcontains $_.Id})
    if ($newProcesses.Count -ne 1) {
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($word)
        $word = $null
        throw 'Cannot identify one new Word process; refusing to change user Word settings.'
    }
    $ownedPid = $newProcesses[0].Id
    $ownedStartTicks = $newProcesses[0].StartTime.Ticks.ToString()
    $ownership = @{pid=$ownedPid;start_ticks=$ownedStartTicks}
    [IO.File]::WriteAllText([string]$request.pid_file, ($ownership | ConvertTo-Json -Compress), [Text.UTF8Encoding]::new($false))
    $word.Visible = $false
    $word.DisplayAlerts = 0
    $word.AutomationSecurity = 3
    $word.Options.UpdateLinksAtOpen = $false
    $document = $word.Documents.Open([string]$request.input, $false, $true, $false)
    $document.Repaginate()
    $beforeText = $document.Content.Text
    $beforeEditableText = Get-EditableText $document
    $beforeImageCount = $document.InlineShapes.Count
    $beforeTables = @()
    foreach ($table in $document.Tables) {
        foreach ($cell in $table.Range.Cells) { $beforeTables += $cell.Range.Text }
    }
    $beforePages = $document.ComputeStatistics(2)
    $formatCode = switch ([string]$request.format) { 'doc' {0} 'docx' {16} 'pdf' {17} default {throw 'Unsupported Office output format.'} }
    if ($request.format -eq 'pdf') {
        $document.ExportAsFixedFormat([string]$request.output,17)
        $result = [ordered]@{status='passed'; version=$word.Version; source_pages=$beforePages; text=$beforeText; table_cells=$beforeTables; format='pdf'}
    }
    else {
        $document.SaveAs2([string]$request.output,[int]$formatCode)
        $document.Close(0)
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($document)
        $document = $null
        $reopened = $word.Documents.Open([string]$request.output,$false,$true,$false)
        $reopened.Repaginate()
        $afterCells = @()
        foreach ($table in $reopened.Tables) {
            foreach ($cell in $table.Range.Cells) { $afterCells += $cell.Range.Text }
        }
        $afterText = $reopened.Content.Text
        $sameText = $beforeEditableText -ceq (Get-EditableText $reopened)
        $sameImages = $beforeImageCount -eq $reopened.InlineShapes.Count
        $sameCells = ($beforeTables.Count -eq $afterCells.Count)
        for ($i=0; $sameCells -and $i -lt $beforeTables.Count; $i++) {
            $sameCells = $beforeTables[$i] -ceq $afterCells[$i]
        }
        $sameFormat = if ($request.format -eq 'docx') {$reopened.SaveFormat -in @(12,16)} else {$reopened.SaveFormat -eq $formatCode}
        if (-not $sameText -or -not $sameCells -or -not $sameImages -or -not $sameFormat) {
            $diagnostic = [ordered]@{before_text=$beforeText;after_text=$afterText;before_editable=$beforeEditableText;after_editable=(Get-EditableText $reopened);before_images=$beforeImageCount;after_images=$reopened.InlineShapes.Count;text_equal=$sameText;cells_equal=$sameCells;images_equal=$sameImages;before_cells=$beforeTables;after_cells=$afterCells;save_format=$reopened.SaveFormat;expected_format=$formatCode}
            [IO.File]::WriteAllText(([string]$request.result + '.diagnostic.json'),($diagnostic | ConvertTo-Json -Depth 5),[Text.UTF8Encoding]::new($false))
            throw 'Reopened document text, table cells, or format differs from the saved input.'
        }
        $reopened.ExportAsFixedFormat([string]$request.preview,17)
        $result = [ordered]@{
            status='passed'; version=$word.Version; save_format=$reopened.SaveFormat
            source_pages=$beforePages; output_pages=$reopened.ComputeStatistics(2)
            text_equal=$sameText; table_cells_equal=$sameCells
            inline_images_equal=$sameImages
            table_count=$reopened.Tables.Count; table_cells=$afterCells; text=$afterText
            preview=[string]$request.preview
        }
    }
}
catch { $result = [ordered]@{status='failed'; error=$_.Exception.Message} }
finally {
    foreach ($ownedDocument in @($reopened,$document)) {
        if ($null -ne $ownedDocument) {
            try {$ownedDocument.Close(0)} catch {}
            try {[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($ownedDocument)} catch {}
        }
    }
    if ($null -ne $word) {
        try {$word.Quit(0)} catch {}
        try {[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($word)} catch {}
    }
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
    if ($null -ne $ownedPid) {
        $ownedProcess = Get-Process -Id $ownedPid -ErrorAction SilentlyContinue
        if ($ownedProcess -and $ownedProcess.ProcessName -eq 'WINWORD' -and $ownedProcess.StartTime.Ticks.ToString() -eq $ownedStartTicks) {
            if (-not $ownedProcess.WaitForExit(2000)) {Stop-Process -Id $ownedPid -Force -ErrorAction SilentlyContinue}
        }
    }
    if ($hasLock) {$mutex.ReleaseMutex()}
    $mutex.Dispose()
    [IO.File]::WriteAllText([string]$request.result,($result | ConvertTo-Json -Depth 6),[Text.UTF8Encoding]::new($false))
}
if ($result.status -ne 'passed') {exit 1}
