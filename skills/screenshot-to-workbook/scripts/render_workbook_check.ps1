[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$WorkbookPath,
    [string]$OutputDirectory
)

$resolvedWorkbook = [System.IO.Path]::GetFullPath((Resolve-Path -LiteralPath $WorkbookPath -ErrorAction Stop).Path)
$cleanupOutput = [string]::IsNullOrWhiteSpace($OutputDirectory)
if ($cleanupOutput) {
    $OutputDirectory = Join-Path ([System.IO.Path]::GetTempPath()) ("screenshot-to-workbook-" + [Guid]::NewGuid().ToString("N"))
} else {
    $OutputDirectory = [System.IO.Path]::GetFullPath($OutputDirectory)
}
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null

$excel = $null
$workbook = $null
$pdfPath = Join-Path $OutputDirectory (([System.IO.Path]::GetFileNameWithoutExtension($resolvedWorkbook)) + ".pdf")
$sheetNames = @()
$errors = @()
$excelOpened = $false
$pdfExported = $false

try {
    $excel = New-Object -ComObject Excel.Application
    $excel.Visible = $false
    $excel.DisplayAlerts = $false
    $workbook = $excel.Workbooks.Open($resolvedWorkbook, 0, $true)
    $excelOpened = $true
    foreach ($sheet in $workbook.Worksheets) {
        $sheetNames += [string]$sheet.Name
    }
    $workbook.ExportAsFixedFormat(0, $pdfPath)
    $pdfExported = Test-Path -LiteralPath $pdfPath
} catch {
    $errors += $_.Exception.Message
} finally {
    if ($workbook) {
        $workbook.Close($false)
        [void][Runtime.InteropServices.Marshal]::ReleaseComObject($workbook)
    }
    if ($excel) {
        $excel.Quit()
        [void][Runtime.InteropServices.Marshal]::ReleaseComObject($excel)
    }
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
}

$pages = $null
$renderedPages = @()
$visualStatus = "UNAVAILABLE"
$pdfInfo = Get-Command pdfinfo -ErrorAction SilentlyContinue
$pdfRenderer = Get-Command pdftoppm -ErrorAction SilentlyContinue
if ($pdfExported -and $pdfInfo -and $pdfRenderer) {
    try {
        $infoLines = & $pdfInfo.Source $pdfPath 2>$null
        foreach ($line in $infoLines) {
            if ($line -match '^Pages:\s+(\d+)') {
                $pages = [int]$Matches[1]
                break
            }
        }
        if ($pages -gt 0) {
            $pageNumbers = @(1)
            if ($pages -gt 1) {
                $pageNumbers += $pages
            }
            foreach ($pageNumber in ($pageNumbers | Select-Object -Unique)) {
                $base = Join-Path $OutputDirectory (([System.IO.Path]::GetFileNameWithoutExtension($resolvedWorkbook)) + "-page-$pageNumber")
                & $pdfRenderer.Source -f $pageNumber -l $pageNumber -singlefile -png -r 150 $pdfPath $base 2>$null
                $imagePath = $base + ".png"
                if (Test-Path -LiteralPath $imagePath) {
                    $renderedPages += $pageNumber
                }
            }
            $visualStatus = if ($renderedPages.Count -eq $pageNumbers.Count) { "PASS" } else { "FAIL" }
        } else {
            $visualStatus = "FAIL"
            $errors += "pdfinfo did not return a page count"
        }
    } catch {
        $visualStatus = "FAIL"
        $errors += $_.Exception.Message
    }
} elseif ($pdfExported) {
    $visualStatus = "UNAVAILABLE"
}

$result = [ordered]@{
    status = if ($excelOpened -and $pdfExported) { "PASS" } else { "FAIL" }
    workbook = $resolvedWorkbook
    output_directory = $OutputDirectory
    pdf = if ($pdfExported) { $pdfPath } else { $null }
    sheets = @($sheetNames)
    excel_open = $excelOpened
    pdf_export = $pdfExported
    pages = $pages
    visual_status = $visualStatus
    rendered_pages = @($renderedPages)
    errors = @($errors)
    cleanup_after_output = $cleanupOutput
}
$json = $result | ConvertTo-Json -Depth 6
Write-Output $json

if ($cleanupOutput -and (Test-Path -LiteralPath $OutputDirectory)) {
    Remove-Item -LiteralPath $OutputDirectory -Recurse -Force
}

if ($result.status -eq "PASS") { exit 0 }
exit 1
