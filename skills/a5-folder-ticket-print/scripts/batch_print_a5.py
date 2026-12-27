#!/usr/bin/env python3
"""Preflight and optionally batch-print a Windows folder of PDFs to A5."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

try:
    import pypdfium2 as pdfium
    from PIL import Image
    from pypdf import PdfReader
except ImportError as exc:
    raise SystemExit(
        "Missing PDF dependencies. Run this helper with the bundled workspace Python "
        "runtime that provides pypdf, pypdfium2, and Pillow."
    ) from exc


DEFAULT_PRINTER = "Canon Generic Plus PCL6"
RAIL_KEYWORDS = ("铁路电子客票", "铁路客票", "电子客票", "中国铁路", "12306")
NUMERIC_TICKET_NAME = re.compile(r"^\d{20}$")


POWERSHELL_PRINT = r'''
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

$PrinterName = $env:A5_PRINT_PRINTER
$ManifestPath = $env:A5_PRINT_MANIFEST
$ResultPath = $env:A5_PRINT_RESULT
$Manifest = Get-Content -LiteralPath $ManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json

$Probe = New-Object System.Drawing.Printing.PrinterSettings
$Probe.PrinterName = $PrinterName
if (-not $Probe.IsValid) { throw "Printer is invalid: $PrinterName" }
$A5 = @($Probe.PaperSizes | Where-Object { $_.Kind -eq [System.Drawing.Printing.PaperKind]::A5 } | Select-Object -First 1)
if ($A5.Count -ne 1) { throw "Printer driver has no A5 paper" }

$BeforeJobs = @(Get-PrintJob -PrinterName $PrinterName -ErrorAction SilentlyContinue)
$WpsBefore = @(Get-Process -Name wps,wpp,et -ErrorAction SilentlyContinue | Select-Object ProcessName,Id,StartTime)
$Results = @()
$JobCounter = 0
$FatalError = $null

:PrintLoop foreach ($Item in $Manifest.jobs) {
    for ($Copy = 1; $Copy -le [int]$Item.copies; $Copy++) {
        $JobCounter++
        $DocumentName = "A5Folder_" + $JobCounter.ToString("D3") + "_" + [string]$Item.document_stub + "_p" + $Item.page + "_c" + $Copy
        $ImagePath = [string]$Item.image
        $State = [hashtable]::Synchronized(@{ Seen = $false; JobIds = @(); Metrics = $null })

        $Document = New-Object System.Drawing.Printing.PrintDocument
        $Document.PrinterSettings.PrinterName = $PrinterName
        $Document.PrinterSettings.Copies = 1
        $Document.PrinterSettings.Duplex = [System.Drawing.Printing.Duplex]::Simplex
        $Document.PrintController = New-Object System.Drawing.Printing.StandardPrintController
        $Document.DocumentName = $DocumentName
        $Document.OriginAtMargins = $false
        $Document.DefaultPageSettings.PaperSize = $A5[0]
        $Document.DefaultPageSettings.Landscape = [bool]$Item.landscape
        $Document.DefaultPageSettings.Margins = New-Object System.Drawing.Printing.Margins(0, 0, 0, 0)

        $HandlerBlock = {
            param($Sender, $Event)
            if ($Event.PageSettings.PaperSize.Kind -ne [System.Drawing.Printing.PaperKind]::A5) {
                throw "Driver did not apply A5"
            }
            $Image = [System.Drawing.Image]::FromFile($ImagePath)
            try {
                $Raw = $Event.PageSettings.PrintableArea
                if ($Event.PageSettings.Landscape -and $Raw.Height -gt $Raw.Width) {
                    $AreaX = [single]$Raw.Y
                    $AreaY = [single]$Raw.X
                    $AreaWidth = [single]$Raw.Height
                    $AreaHeight = [single]$Raw.Width
                } else {
                    $AreaX = [single]$Raw.X
                    $AreaY = [single]$Raw.Y
                    $AreaWidth = [single]$Raw.Width
                    $AreaHeight = [single]$Raw.Height
                }

                $Scale = [Math]::Min(($AreaWidth / $Image.Width), ($AreaHeight / $Image.Height))
                $DrawWidth = [single]($Image.Width * $Scale)
                $DrawHeight = [single]($Image.Height * $Scale)
                $Left = [single]($AreaX + (($AreaWidth - $DrawWidth) / 2))
                $Top = [single]($AreaY + (($AreaHeight - $DrawHeight) / 2))
                if ($Left -lt 0 -or $Top -lt 0 -or ($Left + $DrawWidth) -gt ($AreaX + $AreaWidth + 0.1) -or ($Top + $DrawHeight) -gt ($AreaY + $AreaHeight + 0.1)) {
                    throw "Image rectangle exceeds printable area"
                }

                $Rectangle = New-Object System.Drawing.RectangleF($Left, $Top, $DrawWidth, $DrawHeight)
                $Event.Graphics.DrawImage($Image, $Rectangle)
                $Event.HasMorePages = $false
                $State.Metrics = [pscustomobject]@{
                    paper = $Event.PageSettings.PaperSize.PaperName
                    landscape = $Event.PageSettings.Landscape
                    driver_area_raw = @([Math]::Round($Raw.X, 2), [Math]::Round($Raw.Y, 2), [Math]::Round($Raw.Width, 2), [Math]::Round($Raw.Height, 2))
                    corrected_area = @([Math]::Round($AreaX, 2), [Math]::Round($AreaY, 2), [Math]::Round($AreaWidth, 2), [Math]::Round($AreaHeight, 2))
                    source_pixels = @($Image.Width, $Image.Height)
                    destination = @([Math]::Round($Left, 2), [Math]::Round($Top, 2), [Math]::Round($DrawWidth, 2), [Math]::Round($DrawHeight, 2))
                }
                $Observed = @(Get-PrintJob -PrinterName $PrinterName -ErrorAction SilentlyContinue | Where-Object { $_.DocumentName -eq $DocumentName })
                if ($Observed.Count -gt 0) {
                    $State.Seen = $true
                    $State.JobIds = @($Observed | Select-Object -ExpandProperty ID)
                }
            } finally {
                $Image.Dispose()
            }
        }.GetNewClosure()

        $Handler = [System.Drawing.Printing.PrintPageEventHandler]$HandlerBlock
        $Document.add_PrintPage($Handler)
        try {
            $Document.Print()
            Start-Sleep -Milliseconds 100
            $AfterOne = @(Get-PrintJob -PrinterName $PrinterName -ErrorAction SilentlyContinue | Where-Object { $_.DocumentName -eq $DocumentName })
            if ($AfterOne.Count -gt 0) {
                $State.Seen = $true
                $State.JobIds = @($AfterOne | Select-Object -ExpandProperty ID)
            }
            $Results += [pscustomobject]@{
                document = $DocumentName
                file = [string]$Item.file
                page = [int]$Item.page
                copy = $Copy
                rail = [bool]$Item.rail
                submitted = $true
                queue_observed = [bool]$State.Seen
                job_ids = @($State.JobIds)
                metrics = $State.Metrics
                error = $null
            }
            Write-Output ("SUBMIT {0}/{1}: {2}" -f $JobCounter, $Manifest.expected_jobs, $DocumentName)
        } catch {
            $FatalError = $_.Exception.Message
            $Results += [pscustomobject]@{
                document = $DocumentName
                file = [string]$Item.file
                page = [int]$Item.page
                copy = $Copy
                rail = [bool]$Item.rail
                submitted = $false
                queue_observed = [bool]$State.Seen
                job_ids = @($State.JobIds)
                metrics = $State.Metrics
                error = $FatalError
            }
        } finally {
            $Document.remove_PrintPage($Handler)
            $Document.Dispose()
        }
        if ($FatalError) { break PrintLoop }
    }
}

Start-Sleep -Milliseconds 300
$AfterJobs = @(Get-PrintJob -PrinterName $PrinterName -ErrorAction SilentlyContinue)
$Remaining = @($AfterJobs | Where-Object { $_.DocumentName -like "A5Folder_*" })
$WpsAfter = @(Get-Process -Name wps,wpp,et -ErrorAction SilentlyContinue | Select-Object ProcessName,Id,StartTime)
$Submitted = @($Results | Where-Object { $_.submitted }).Count
$ObservedCount = @($Results | Where-Object { $_.queue_observed }).Count
$Output = [ordered]@{
    success = ($Submitted -eq [int]$Manifest.expected_jobs -and -not $FatalError)
    printer = $PrinterName
    expected_jobs = [int]$Manifest.expected_jobs
    submitted_jobs = $Submitted
    jobs_observed_in_queue = $ObservedCount
    queue_before_count = $BeforeJobs.Count
    queue_remaining_with_prefix = $Remaining.Count
    printer_status = (Get-Printer -Name $PrinterName).PrinterStatus.ToString()
    wps_before = $WpsBefore
    wps_after = $WpsAfter
    fatal_error = $FatalError
    results = $Results
}
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[IO.File]::WriteAllText($ResultPath, ($Output | ConvertTo-Json -Depth 10), $Utf8NoBom)
Write-Output ("PRINT_RESULT=" + (($Output | Select-Object success,expected_jobs,submitted_jobs,jobs_observed_in_queue,queue_before_count,queue_remaining_with_prefix,printer_status,fatal_error) | ConvertTo-Json -Compress))
if ($FatalError) { exit 1 }
'''


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def ink_ratio(image: Image.Image) -> float:
    probe = image.convert("L")
    probe.thumbnail((700, 700), Image.Resampling.LANCZOS)
    histogram = probe.histogram()
    return sum(histogram[:250]) / max(1, probe.width * probe.height)


def classify(path: Path) -> dict[str, Any]:
    warnings: list[str] = []
    text_parts: list[str] = []
    extraction_error: str | None = None
    try:
        reader = PdfReader(str(path))
        if reader.is_encrypted and reader.decrypt("") == 0:
            raise RuntimeError("encrypted PDF cannot be opened")
        for page in reader.pages:
            text_parts.append(page.extract_text() or "")
    except Exception as exc:
        extraction_error = str(exc)
        warnings.append(f"text extraction failed: {exc}")

    compact = "".join("\n".join(text_parts).split())
    matched = [keyword for keyword in RAIL_KEYWORDS if keyword in compact]
    numeric_fallback = NUMERIC_TICKET_NAME.fullmatch(path.stem) is not None
    rail = bool(matched) or numeric_fallback
    reason = (
        "keywords:" + ",".join(matched)
        if matched
        else ("numeric ticket filename fallback" if numeric_fallback else "no railway indicator")
    )

    document = pdfium.PdfDocument(str(path))
    page_details: list[dict[str, Any]] = []
    for page_number in range(len(document)):
        image = document[page_number].render(scale=96 / 72.0, rotation=0).to_pil().convert("RGB")
        ratio = round(ink_ratio(image), 6)
        if ratio < 0.00005:
            warnings.append(f"page {page_number + 1} is nearly blank")
        page_details.append(
            {
                "page": page_number + 1,
                "preview_pixels": [image.width, image.height],
                "landscape": image.width > image.height,
                "ink_ratio": ratio,
            }
        )
        image.close()
    document.close()

    return {
        "name": path.name,
        "sha256": sha256(path),
        "pages": len(page_details),
        "rail": rail,
        "copies": 2 if rail else 1,
        "classification": reason,
        "text_extraction_error": extraction_error,
        "warnings": warnings,
        "page_details": page_details,
    }


def analyze_folder(folder: Path) -> dict[str, Any]:
    pdfs = sorted(
        (path for path in folder.iterdir() if path.is_file() and path.suffix.lower() == ".pdf"),
        key=lambda item: item.name.lower(),
    )
    zips = sorted(
        (path for path in folder.iterdir() if path.is_file() and path.suffix.lower() == ".zip"),
        key=lambda item: item.name.lower(),
    )
    records = [classify(path) for path in pdfs]
    hashes: dict[str, list[str]] = {}
    for record in records:
        hashes.setdefault(record["sha256"], []).append(record["name"])

    return {
        "folder": str(folder),
        "pdf_count": len(records),
        "zip_excluded_count": len(zips),
        "zip_excluded": [path.name for path in zips],
        "rail_count": sum(1 for record in records if record["rail"]),
        "regular_count": sum(1 for record in records if not record["rail"]),
        "source_pages": sum(record["pages"] for record in records),
        "expected_jobs": sum(record["pages"] * record["copies"] for record in records),
        "duplicate_groups": [names for names in hashes.values() if len(names) > 1],
        "warnings": [
            {"file": record["name"], "warnings": record["warnings"]}
            for record in records
            if record["warnings"]
        ],
        "files": records,
    }


def safe_stub(filename: str) -> str:
    stem = Path(filename).stem
    stub = re.sub(r"[^0-9A-Za-z_-]", "_", stem)[:24]
    return stub or "document"


def render_jobs(
    folder: Path,
    analysis: dict[str, Any],
    temp_dir: Path,
    dpi: int,
    sample_first_rail: bool,
) -> dict[str, Any]:
    records = analysis["files"]
    if sample_first_rail:
        selected = next((record for record in records if record["rail"]), records[0] if records else None)
        if selected is None:
            raise RuntimeError("folder contains no PDF files")
        selections = [(selected, [1], 1)]
    else:
        selections = [
            (record, list(range(1, record["pages"] + 1)), record["copies"])
            for record in records
        ]

    render_dir = temp_dir / "rendered"
    render_dir.mkdir(parents=True, exist_ok=True)
    jobs: list[dict[str, Any]] = []
    for file_index, (record, page_numbers, copies) in enumerate(selections, 1):
        source = folder / record["name"]
        document = pdfium.PdfDocument(str(source))
        try:
            for page_number in page_numbers:
                image = document[page_number - 1].render(scale=dpi / 72.0, rotation=0).to_pil().convert("RGB")
                output = render_dir / f"{file_index:03d}_{safe_stub(record['name'])}_p{page_number}.png"
                image.save(output, "PNG", optimize=True)
                jobs.append(
                    {
                        "file": record["name"],
                        "page": page_number,
                        "copies": copies,
                        "rail": record["rail"],
                        "image": str(output),
                        "width": image.width,
                        "height": image.height,
                        "landscape": image.width > image.height,
                        "document_stub": safe_stub(record["name"]),
                    }
                )
                image.close()
        finally:
            document.close()

    return {
        "expected_jobs": sum(job["copies"] for job in jobs),
        "sample_first_rail": sample_first_rail,
        "jobs": jobs,
    }


def find_powershell() -> str:
    executable = shutil.which("powershell.exe") or shutil.which("powershell")
    if not executable:
        raise RuntimeError("Windows PowerShell is required for local printing")
    return executable


def execute_print(manifest: dict[str, Any], printer: str, temp_dir: Path) -> dict[str, Any]:
    if os.name != "nt":
        raise RuntimeError("--execute is supported only on Windows")
    manifest_path = temp_dir / "print_manifest.json"
    result_path = temp_dir / "print_result.json"
    script_path = temp_dir / "print_a5.ps1"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    script_path.write_text(POWERSHELL_PRINT, encoding="utf-8-sig")

    environment = os.environ.copy()
    environment["A5_PRINT_PRINTER"] = printer
    environment["A5_PRINT_MANIFEST"] = str(manifest_path)
    environment["A5_PRINT_RESULT"] = str(result_path)
    completed = subprocess.run(
        [
            find_powershell(),
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(script_path),
        ],
        env=environment,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if completed.stdout:
        print(completed.stdout.rstrip(), file=sys.stderr)
    if completed.stderr:
        print(completed.stderr.rstrip(), file=sys.stderr)
    if not result_path.exists():
        raise RuntimeError(f"printing did not produce a result file (exit {completed.returncode})")
    result = json.loads(result_path.read_text(encoding="utf-8"))
    result["process_exit_code"] = completed.returncode
    return result


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Preflight and optionally batch-print a Windows PDF folder to A5."
    )
    parser.add_argument("folder", type=Path, help="Folder containing PDFs and optional ZIP files")
    parser.add_argument("--printer", default=DEFAULT_PRINTER, help="Installed Windows printer name")
    parser.add_argument("--execute", action="store_true", help="Submit print jobs after preflight")
    parser.add_argument(
        "--sample-first-rail",
        action="store_true",
        help="With --execute, print one page from the first railway ticket",
    )
    parser.add_argument("--dpi", type=int, default=600, help="Execution render DPI (default: 600)")
    parser.add_argument("--keep-temp", action="store_true", help="Keep render and result files")
    parser.add_argument("--output", type=Path, help="Write final JSON to this path")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    folder = args.folder.expanduser().resolve()
    if not folder.is_dir():
        raise SystemExit(f"Folder does not exist: {folder}")
    if args.sample_first_rail and not args.execute:
        raise SystemExit("--sample-first-rail requires --execute")
    if args.dpi < 150 or args.dpi > 1200:
        raise SystemExit("--dpi must be between 150 and 1200")

    analysis = analyze_folder(folder)
    if analysis["pdf_count"] == 0:
        raise SystemExit(f"No PDF files found in: {folder}")
    final: dict[str, Any] = {"mode": "preflight", "analysis": analysis}
    temp_dir: Path | None = None
    execution_succeeded = False
    try:
        if args.execute:
            temp_dir = Path(tempfile.mkdtemp(prefix="a5-folder-ticket-print-"))
            manifest = render_jobs(
                folder=folder,
                analysis=analysis,
                temp_dir=temp_dir,
                dpi=args.dpi,
                sample_first_rail=args.sample_first_rail,
            )
            print_result = execute_print(manifest, args.printer, temp_dir)
            final.update(
                {
                    "mode": "sample" if args.sample_first_rail else "execute",
                    "printer": args.printer,
                    "render_dpi": args.dpi,
                    "manifest": {
                        "expected_jobs": manifest["expected_jobs"],
                        "rendered_pages": len(manifest["jobs"]),
                        "sample_first_rail": manifest["sample_first_rail"],
                    },
                    "print_result": print_result,
                }
            )
            execution_succeeded = bool(print_result.get("success"))
        if args.output:
            args.output.parent.mkdir(parents=True, exist_ok=True)
            args.output.write_text(json.dumps(final, ensure_ascii=False, indent=2), encoding="utf-8")
        print(json.dumps(final, ensure_ascii=False, indent=2))
        return 0 if not args.execute or execution_succeeded else 1
    finally:
        if temp_dir and temp_dir.exists():
            if args.keep_temp or (args.execute and not execution_succeeded):
                print(f"TEMP_RETAINED={temp_dir}", file=sys.stderr)
            else:
                shutil.rmtree(temp_dir)


if __name__ == "__main__":
    raise SystemExit(main())
