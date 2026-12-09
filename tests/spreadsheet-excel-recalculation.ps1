#Requires -Version 7.0
param(
    [Parameter(Mandatory)][string]$SourceWorkbook,
    [Parameter(Mandatory)][string]$RecalculatedCopy
)

$ErrorActionPreference = 'Stop'

function Assert-Equal($Actual, $Expected, [string]$Label) {
    if ($Actual -cne $Expected) {
        throw "${Label}: expected [$Expected], observed [$Actual]"
    }
}

function Read-SavedFormulaCell([string]$Path) {
    $zip = [IO.Compression.ZipFile]::OpenRead($Path)
    try {
        $reader = [IO.StreamReader]::new($zip.GetEntry('xl/worksheets/sheet1.xml').Open())
        try { [xml]$sheet = $reader.ReadToEnd() }
        finally { $reader.Dispose() }

        $names = [Xml.XmlNamespaceManager]::new($sheet.NameTable)
        $names.AddNamespace('s', $sheet.DocumentElement.NamespaceURI)
        $cell = $sheet.SelectSingleNode('//s:c[@r="D2"]', $names)
        if ($null -eq $cell) { throw 'D2 is absent from the saved first worksheet.' }
        return [ordered]@{
            formula = $cell.SelectSingleNode('s:f', $names)?.InnerText
            cachedValue = $cell.SelectSingleNode('s:v', $names)?.InnerText
            type = $cell.GetAttribute('t')
        }
    }
    finally { $zip.Dispose() }
}

function Read-WorkbookFixture($Book) {
    $sheets = $Book.Worksheets
    $first = $sheets.Item(1)
    $formulaCell = $first.Range('D2')
    $heading = $first.Range('A1')
    $snapshot = [ordered]@{
        sheets = @(for ($index = 1; $index -le $sheets.Count; $index++) { $sheets.Item($index).Name })
        quantity = $first.Range('B2').Value2
        unitPrice = $first.Range('C2').Value2
        formula = $formulaCell.Formula
        result = $formulaCell.Value2
        format = $formulaCell.NumberFormat
        formulaBold = $formulaCell.Font.Bold
        headingBold = $heading.Font.Bold
        headingFill = $heading.Interior.Color
        retainedSheet = $sheets.Item('保留').Range('A1').Value2
        summarySheet = $sheets.Item('汇总').Range('A1').Value2
    }

    Assert-Equal ($snapshot.sheets -join '|') 'Sheet1|保留|汇总' 'Sheet order'
    Assert-Equal $snapshot.quantity 15 'B2'
    Assert-Equal $snapshot.unitPrice 7 'C2'
    Assert-Equal $snapshot.formula '=SUM(B2:C2)' 'D2 formula'
    Assert-Equal $snapshot.result 22 'D2 result'
    Assert-Equal $snapshot.format '0.00' 'D2 format'
    Assert-Equal $snapshot.formulaBold $true 'D2 bold'
    Assert-Equal $snapshot.headingBold $true 'A1 bold'
    Assert-Equal $snapshot.headingFill 0xFFEEDD 'A1 fill'
    Assert-Equal $snapshot.retainedSheet '未修改内容' 'Retained sheet A1'
    Assert-Equal $snapshot.summarySheet '中文汇总' 'Summary sheet A1'
    return $snapshot
}

if (-not $IsWindows) { throw 'This verification requires desktop Microsoft Excel on Windows.' }
$source = (Get-Item -LiteralPath $SourceWorkbook).FullName
$copy = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($RecalculatedCopy)
$sourceHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $source).Hash
$before = Read-SavedFormulaCell $source
Assert-Equal $before.formula 'SUM(B2:C2)' 'Saved Scodex formula'
[IO.File]::Copy($source, $copy)

Add-Type -Name ExcelWindow -Namespace SpreadsheetVerification -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern uint GetWindowThreadProcessId(System.IntPtr hwnd, out uint processId);
'@

$existingIds = @(Get-Process -Name EXCEL -ErrorAction SilentlyContinue | ForEach-Object Id)
$excel = $null
$book = $null
$books = $null
$ownedProcess = $null
try {
    $excel = New-Object -ComObject Excel.Application
    [uint32]$excelProcessId = 0
    $null = [SpreadsheetVerification.ExcelWindow]::GetWindowThreadProcessId($excel.Hwnd, [ref]$excelProcessId)
    if ($excelProcessId -eq 0 -or $excelProcessId -in $existingIds) {
        throw 'Excel COM activation did not provide a separate process for the fixture.'
    }
    $ownedProcess = Get-Process -Id $excelProcessId
    Assert-Equal $ownedProcess.ProcessName.ToUpperInvariant() 'EXCEL' 'Excel process'
    $excelPath = $ownedProcess.Path
    $excelVersion = (Get-Item -LiteralPath $excelPath).VersionInfo.FileVersion
    $books = $excel.Workbooks
    Assert-Equal $books.Count 0 'Workbooks initially open in the test process'
    $excel.DisplayAlerts = $false
    $excel.AutomationSecurity = 3
    $missing = [Type]::Missing
    $book = $books.Open($copy, 0, $false, $missing, $missing, $missing, $true, $missing, $missing, $missing, $false, $missing, $false)
    Assert-Equal $book.ReadOnly $false 'Writable Excel test copy'
    $excel.CalculateFullRebuild()
    $computed = Read-WorkbookFixture $book
    $book.Save()
    $book.Close($false)
    [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($book)
    $book = $null

    $saved = Read-SavedFormulaCell $copy
    Assert-Equal $saved.formula 'SUM(B2:C2)' 'Formula after save'
    Assert-Equal $saved.cachedValue '22' 'Cached value on disk before reopen'
    if ($saved.type -notin @('', 'n')) { throw "Unexpected cached value type: $($saved.type)" }
    $book = $books.Open($copy, 0, $true, $missing, $missing, $missing, $true, $missing, $missing, $missing, $false, $missing, $false)
    $reopened = Read-WorkbookFixture $book
    $finalSourceHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $source).Hash
    Assert-Equal $finalSourceHash $sourceHash 'Unmodified source workbook SHA-256'
}
finally {
    if ($book) {
        try { $book.Close($false) } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($book) }
    }
    if ($books) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($books) }
    if ($excel) {
        try { if ($ownedProcess) { $excel.Quit() } }
        finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($excel) }
    }
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
}

if (-not $ownedProcess.WaitForExit(15000)) { throw 'The Excel test process has not exited.' }
[ordered]@{
    status = 'passed'
    engine = [ordered]@{ name = 'Microsoft Excel'; version = $excelVersion; executable = $excelPath; processExited = $true }
    sourceWorkbook = $source
    sourceSha256 = $sourceHash
    sourceFormulaCell = $before
    recalculatedCopy = $copy
    recalculatedSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $copy).Hash
    steps = @('CalculateFullRebuild', 'Save', 'Close', 'Inspect cached value', 'Reopen read-only')
    calculated = $computed
    savedFormulaCell = $saved
    reopened = $reopened
} | ConvertTo-Json -Depth 6
