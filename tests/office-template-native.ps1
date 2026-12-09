#Requires -Version 7.0
param([Parameter(Mandatory)][string]$EvidenceDirectory)

$ErrorActionPreference = 'Stop'
$oldText = '季度初稿'
$newText = '季度定稿'
$root = (Get-Item -LiteralPath $EvidenceDirectory).FullName

function Assert-Equal($Actual, $Expected, [string]$Label) {
    if ($Actual -cne $Expected) {
        throw "Expect [$Expected], observed [$Actual] for $Label"
    }
}

function Assert-Text([string]$Text, [string]$Expected) {
    $other = if ($Expected -eq $oldText) { $newText } else { $oldText }
    if (-not $Text.Contains($Expected) -or $Text.Contains($other)) {
        throw "Unexpected template text in native Office. Expected [$Expected]."
    }
}

function Open-TestApplication([string]$ProgId, [string]$ProcessName) {
    if (Get-Process -Name $ProcessName -ErrorAction SilentlyContinue) {
        throw "Close the existing $ProcessName session before running the isolated fixture."
    }
    $app = New-Object -ComObject $ProgId
    $process = @(Get-Process -Name $ProcessName)
    if ($process.Count -ne 1) {
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($app)
        throw "Could not identify the test process for $ProgId."
    }
    return [pscustomobject]@{
        application = $app
        process = $process[0]
        executable = $process[0].Path
        version = (Get-Item -LiteralPath $process[0].Path).VersionInfo.FileVersion
    }
}

function Close-TestApplication($Session) {
    try { $Session.application.Quit() }
    finally {
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($Session.application)
        [GC]::Collect()
        [GC]::WaitForPendingFinalizers()
    }
    if (-not $Session.process.WaitForExit(15000)) {
        throw 'The Office test process has not exited.'
    }
}

function Read-WordFixture($Application, [string]$Path, [string]$Expected, [string]$Pdf) {
    $document = $Application.Documents.Open($Path, $false, $true, $false)
    try {
        Assert-Equal $document.ReadOnly $true 'Word read-only open'
        $document.Repaginate()
        $text = $document.Content.Text
        Assert-Text $text $Expected
        if (-not $text.Contains('保留第二页')) { throw 'Missing Word second-page text.' }
        $title = $document.Paragraphs.Item(1).Range
        Assert-Equal $title.Characters.Item(1).Font.Bold -1 'Word first run bold'
        Assert-Equal $title.Characters.Item(3).Font.Bold 0 'Word second run regular'
        Assert-Equal $title.Characters.Item(3).Font.Color 0x7A6235 'Word second run color'
        $layout = [ordered]@{
            pages = $document.ComputeStatistics(2)
            pageWidth = $document.PageSetup.PageWidth
            pageHeight = $document.PageSetup.PageHeight
            tables = $document.Tables.Count
            tableValue = $document.Tables.Item(1).Cell(1, 1).Range.Text -replace '[\x07\r]+$', ''
            images = $document.InlineShapes.Count
            imageWidth = $document.InlineShapes.Item(1).Width
            imageHeight = $document.InlineShapes.Item(1).Height
            header = $document.Sections.Item(1).Headers.Item(1).Range.Text.Trim()
            titleSecondRunBgr = $title.Characters.Item(3).Font.Color
        }
        Assert-Equal $layout.pages 2 'Word pages'
        Assert-Equal $layout.tables 1 'Word tables'
        Assert-Equal $layout.tableValue '保留表格' 'Word table text'
        Assert-Equal $layout.images 1 'Word image count'
        Assert-Equal $layout.header '保留页眉' 'Word header'
        $document.ExportAsFixedFormat($Pdf, 17)
        return $layout
    }
    finally {
        try { $document.Close(0) }
        finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($document) }
    }
}

function Read-PowerPointFixture($Application, [string]$Path, [string]$Expected, [string]$Png) {
    $deck = $Application.Presentations.Open($Path, -1, 0, 0)
    try {
        Assert-Equal $deck.ReadOnly -1 'PowerPoint read-only open'
        Assert-Equal $deck.Slides.Count 2 'PowerPoint slide count'
        $first = $deck.Slides.Item(1)
        $second = $deck.Slides.Item(2)
        $title = $first.Shapes.Item(1).TextFrame.TextRange
        Assert-Text $title.Text $Expected
        Assert-Equal $title.Characters(1, 2).Font.Bold -1 'PowerPoint first run bold'
        Assert-Equal $title.Characters(3, 2).Font.Bold 0 'PowerPoint second run regular'
        Assert-Equal $title.Characters(3, 2).Font.Color.RGB 0x7A6235 'PowerPoint second run color'
        Assert-Equal $second.Shapes.Item(1).TextFrame.TextRange.Text '保留第二页' 'PowerPoint second-slide text'
        $objects = @(for ($index = 1; $index -le $first.Shapes.Count; $index++) {
            $shape = $first.Shapes.Item($index)
            [ordered]@{
                type = $shape.Type
                chart = ($shape.HasChart -eq -1)
                left = $shape.Left
                top = $shape.Top
                width = $shape.Width
                height = $shape.Height
            }
        })
        Assert-Equal @($objects | Where-Object {$_.type -eq 13}).Count 1 'PowerPoint image count'
        Assert-Equal @($objects | Where-Object {$_.chart}).Count 1 'PowerPoint chart count'
        $first.Export($Png, 'PNG', 960, 540)
        return [ordered]@{
            slides = $deck.Slides.Count
            slideWidth = $deck.PageSetup.SlideWidth
            slideHeight = $deck.PageSetup.SlideHeight
            firstSlideObjects = $objects
            titleSecondRunBgr = $title.Characters(3, 2).Font.Color.RGB
        }
    }
    finally {
        try { $deck.Close() }
        finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($deck) }
    }
}

if (-not $IsWindows) { throw 'This verification requires desktop Microsoft Office on Windows.' }
$ui = Get-Content -LiteralPath (Join-Path $root 'results-ui.json') -Raw -Encoding utf8 | ConvertFrom-Json
Assert-Equal $ui.status 'passed' 'Formal Scodex template test'
Assert-Equal $ui.scope 'office-template' 'Formal Scodex test scope'
$renderPaths = @{
    beforeWord = Join-Path $root 'word-before.pdf'
    afterWord = Join-Path $root 'word-after.pdf'
    beforeSlides = Join-Path $root 'slides-before.png'
    afterSlides = Join-Path $root 'slides-after.png'
}
foreach ($path in $renderPaths.Values) {
    if (Test-Path -LiteralPath $path) { throw "Render output already exists: $path" }
}

$word = Open-TestApplication 'Word.Application' 'WINWORD'
try {
    Assert-Equal $word.application.Documents.Count 0 'Initial open Word documents'
    $word.application.AutomationSecurity = 3
    $word.application.DisplayAlerts = 0
    $beforeWord = Read-WordFixture $word.application (Join-Path $root 'before-经营模板.docx') $oldText $renderPaths.beforeWord
    $afterWord = Read-WordFixture $word.application (Join-Path $root 'after-经营模板.docx') $newText $renderPaths.afterWord
}
finally { Close-TestApplication $word }
Assert-Equal ($beforeWord | ConvertTo-Json -Compress) ($afterWord | ConvertTo-Json -Compress) 'Word native layout'

$slides = Open-TestApplication 'PowerPoint.Application' 'POWERPNT'
try {
    Assert-Equal $slides.application.Presentations.Count 0 'Initial open PowerPoint presentations'
    $slides.application.AutomationSecurity = 3
    $slides.application.DisplayAlerts = 1
    $beforeSlides = Read-PowerPointFixture $slides.application (Join-Path $root 'before-演示模板.pptx') $oldText $renderPaths.beforeSlides
    $afterSlides = Read-PowerPointFixture $slides.application (Join-Path $root 'after-演示模板.pptx') $newText $renderPaths.afterSlides
}
finally { Close-TestApplication $slides }
Assert-Equal ($beforeSlides | ConvertTo-Json -Compress -Depth 6) ($afterSlides | ConvertTo-Json -Compress -Depth 6) 'PowerPoint native layout'

foreach ($check in $ui.checks | Where-Object {$_.detail.file}) {
    $item = $check.detail
    Assert-Equal (Get-FileHash -LiteralPath (Join-Path $root ('before-' + $item.file))).Hash $item.beforeSha256.ToUpperInvariant() 'Original package hash after native read'
    Assert-Equal (Get-FileHash -LiteralPath (Join-Path $root ('after-' + $item.file))).Hash $item.afterSha256.ToUpperInvariant() 'Patched package hash after native read'
}

[ordered]@{
    status = 'passed'
    replacedText = $newText
    word = [ordered]@{ executable = $word.executable; version = $word.version; processExited = $true; layout = $afterWord }
    powerpoint = [ordered]@{ executable = $slides.executable; version = $slides.version; processExited = $true; layout = $afterSlides }
    renders = [ordered]@{ word = @('word-before.pdf', 'word-after.pdf'); firstSlide = @('slides-before.png', 'slides-after.png') }
} | ConvertTo-Json -Depth 8
